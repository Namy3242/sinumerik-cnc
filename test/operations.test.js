'use strict';

// Unit tests for the NC language element (operations) dictionary
// and hover lookup. Run with: node --test test/operations.test.js
//
// The expected values are taken from the Siemens "SINUMERIK 840D sl
// Job Planning" programming manual (09/2011, 6FC5398-2BP40-2BA0),
// section 17.1 "Operations", the source the dictionary in
// src/operations-data.js was extracted from.

const test = require('node:test');
const assert = require('node:assert');
const { OPERATIONS, lookupOperation, operationAtOffset } = require('../src/operations');

test('the dictionary covers the manual operations table', () => {
	assert.strictEqual(Object.keys(OPERATIONS).length, 819);
	// An arithmetic function (Job Planning p.64).
	assert.strictEqual(OPERATIONS.SIN.desc, 'Sine (trigon. function)');
	assert.strictEqual(OPERATIONS.SIN.page, 64);
	// A synchronized action keyword (p.563).
	assert.match(OPERATIONS.WHENEVER.desc, /^The action is executed once whenever/);
	assert.strictEqual(OPERATIONS.WHENEVER.page, 563);
	// A string function (p.84).
	assert.strictEqual(OPERATIONS.SPRINT.desc, 'Returns an input string formatted');
	// Modal markers come from the table's W column.
	assert.strictEqual(OPERATIONS.ACC.w, 'm');
	assert.strictEqual(OPERATIONS.A2.w, 's');
});

test('operators, ranges and single letters are not in the dictionary', () => {
	for (const name of ['=', '>=', '/', 'A', 'B', 'X', 'G505 TO G599', 'M41 ... M45', 'H...', 'R...']) {
		assert.strictEqual(lookupOperation(name), null, name);
	}
});

test('every dictionary key is a plain hoverable word', () => {
	for (const key of Object.keys(OPERATIONS)) {
		assert.match(key, /^[A-Z][A-Z0-9_]*$/, key);
		const entry = OPERATIONS[key];
		assert.ok(entry.desc && entry.desc.length >= 3, key);
		assert.ok(!/TYPE_|Physical unit:/.test(entry.desc), key);
	}
});

test('an operation inside cycle arguments is found at its own offset', () => {
	// The hover provider asks operationAtOffset before the
	// cycle-argument description, so SIN here must resolve.
	const text = 'CYCLE81(SIN(30), 0, 2, -10)';
	const hit = operationAtOffset(text, text.indexOf('SIN') + 1);
	assert.strictEqual(hit.entry.name, 'SIN');
});

test('SETMS keeps both written forms of the manual table', () => {
	assert.match(OPERATIONS.SETMS.desc, /^written SETMS\(n\): Set spindle n as master spindle/);
	assert.match(OPERATIONS.SETMS.desc, /bare SETMS: Reset to the master spindle/);
	// TCA carries its 828D alias as a note.
	assert.strictEqual(OPERATIONS.TCA.note, '828D: _TCA');
});

test('lookup normalizes case and rejects unknown words', () => {
	assert.strictEqual(lookupOperation('sin').name, 'SIN');
	assert.strictEqual(lookupOperation('Whenever').name, 'WHENEVER');
	assert.strictEqual(lookupOperation('MY_SUBPROGRAM'), null);
	assert.strictEqual(lookupOperation(''), null);
});

test('operationAtOffset finds functions and keywords', () => {
	const text = 'R1=SIN(30)+COS(60)';
	const hit = operationAtOffset(text, 4);
	assert.strictEqual(hit.entry.name, 'SIN');
	assert.strictEqual(hit.start, 3);
	assert.strictEqual(hit.end, 6);
	const loop = 'WHILE R1<10';
	assert.strictEqual(operationAtOffset(loop, 2).entry.name, 'WHILE');
	// An offset on a number or an unknown word finds nothing.
	assert.strictEqual(operationAtOffset(text, 7), null);
	assert.strictEqual(operationAtOffset('FOOBAR(X)', 2), null);
});

test('operationAtOffset ignores comments, strings and variable names', () => {
	assert.strictEqual(operationAtOffset('; SIN(30)', 3), null);
	assert.strictEqual(operationAtOffset('MSG("SIN")', 6), null);
	// The name part of a system variable is not an operation.
	assert.strictEqual(operationAtOffset('R1=$AA_IW[X]', 6), null);
});
