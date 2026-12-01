'use strict';

// Unit tests for the M-function dictionary and the spindle/coolant
// state tracker. Run with: node --test test/mcodes.test.js

const test = require('node:test');
const assert = require('node:assert');
const { MCODES, lookupMCode } = require('../src/mcodes');
const { tokenize, mStateAt, formatMState, mcodeAtOffset } = require('../src/modal');

test('the predefined M functions of the manual are listed', () => {
	// Section 2.13.1 of the SINUMERIK ONE "NC Programming" manual.
	const expected = [
		'M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M17', 'M19', 'M30',
		'M40', 'M41', 'M42', 'M43', 'M44', 'M45', 'M70'
	];
	for (const code of expected) {
		assert.ok(MCODES[code], code);
	}
	assert.strictEqual(MCODES.M3.desc, 'Spindle clockwise');
	assert.strictEqual(MCODES.M30.desc, 'End of program, main program (as M2)');
	assert.strictEqual(MCODES.M41.desc, 'Gear stage 1');
	assert.strictEqual(MCODES.M45.desc, 'Gear stage 5');
});

test('coolant functions are the conventional assignment, flagged as such', () => {
	assert.strictEqual(MCODES.M7.coolant, 'M7');
	assert.strictEqual(MCODES.M8.coolant, 'M8');
	assert.strictEqual(MCODES.M9.coolant, 'M9');
	assert.strictEqual(MCODES.M8.conventional, true);
});

test('lookup normalizes leading zeros and case', () => {
	assert.strictEqual(lookupMCode('M03').code, 'M3');
	assert.strictEqual(lookupMCode('m30').code, 'M30');
	assert.strictEqual(lookupMCode('M5').desc, 'Spindle stop');
});

test('manufacturer-defined numbers are not guessed', () => {
	assert.strictEqual(lookupMCode('M100'), null);
	assert.strictEqual(lookupMCode('M13'), null);
	assert.strictEqual(lookupMCode('MSG'), null);
	assert.strictEqual(lookupMCode('M'), null);
	assert.strictEqual(lookupMCode(''), null);
});

test('tokenizer keeps M words whole but not multi-letter words', () => {
	const words = tokenize('N10 M3 M8 MCALL MSG M100').map((t) => t.word);
	// Only G and M absorb their digits; N10 stays 'N' (+ skipped digits).
	assert.deepStrictEqual(words, ['N', 'M3', 'M8', 'MCALL', 'MSG', 'M100']);
	const compact = tokenize('M3M8').map((t) => t.word);
	assert.deepStrictEqual(compact, ['M3', 'M8']);
});

test('spindle state is last-one-wins, coolant is independent', () => {
	const text = 'M3 M8\nG1 X10\nM5\nM9';
	assert.deepStrictEqual(mStateAt(text, text.length), [
		{ kind: 'spindle', code: 'M5' },
		{ kind: 'coolant', code: 'M9' }
	]);
	assert.strictEqual(formatMState(mStateAt(text, text.length)), 'Spindle M5 · Coolant M9');
});

test('state up to an offset only sees what came before', () => {
	const text = 'M3 M8\nM5';
	const at = text.indexOf('M5');
	assert.deepStrictEqual(mStateAt(text, at), [
		{ kind: 'spindle', code: 'M3' },
		{ kind: 'coolant', code: 'M8' }
	]);
});

test('unset components are absent, other M functions set nothing', () => {
	assert.deepStrictEqual(mStateAt('M6\nM0\nM30', 9), []);
	assert.strictEqual(formatMState([]), '');
	assert.deepStrictEqual(mStateAt('M4', 2), [{ kind: 'spindle', code: 'M4' }]);
	assert.deepStrictEqual(mStateAt('M70', 3), [{ kind: 'spindle', code: 'M70' }]);
});

test('M functions in comments do not set the state', () => {
	const text = '; M3 M8\nM5';
	assert.deepStrictEqual(mStateAt(text, text.length), [
		{ kind: 'spindle', code: 'M5' }
	]);
});

test('an M word that tails an identifier is not an M function', () => {
	const tokens = tokenize('DEF INT PART_M3=0');
	const frag = tokens.find((t) => t.word === 'M3');
	assert.strictEqual(frag.mEntry, null);
	assert.deepStrictEqual(mStateAt('DEF INT PART_M3=0', 17), []);
	// ... while the compact form still works.
	assert.deepStrictEqual(mStateAt('M3M8', 4), [
		{ kind: 'spindle', code: 'M3' },
		{ kind: 'coolant', code: 'M8' }
	]);
});

test('DEFINE statements declare macros; their words set no state', () => {
	assert.deepStrictEqual(mStateAt('DEFINE M13 AS M3 M7', 19), []);
	assert.deepStrictEqual(mStateAt('N10 DEFINE X AS M3', 18), []);
});

test('mcodeAtOffset finds the M function under the cursor', () => {
	const text = 'N10 M3 S2000';
	const hit = mcodeAtOffset(text, 5);
	assert.strictEqual(hit.entry.code, 'M3');
	assert.strictEqual(text.slice(hit.start, hit.end), 'M3');
	assert.strictEqual(mcodeAtOffset(text, 8), null);
	assert.strictEqual(mcodeAtOffset('M100', 1), null);
});
