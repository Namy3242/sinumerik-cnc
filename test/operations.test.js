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
	// Aliases are alternate written forms, not entries.
	const { OPERATION_ALIASES } = require('../src/operations');
	for (const [alias, target] of Object.entries(OPERATION_ALIASES)) {
		assert.match(alias, /^_[A-Z][A-Z0-9_]*$/, alias);
		assert.ok(OPERATIONS[target], alias);
	}
});

test('control variants keep both labelled forms (G58 / G59)', () => {
	assert.strictEqual(
		OPERATIONS.G58.desc,
		'(840D sl): Axial programmable work offset, absolute, coarse offset' +
		' / (828D): 5. Adjustable work offset'
	);
	assert.strictEqual(
		OPERATIONS.G59.desc,
		'(840D sl): Axial programmable work offset, additive, fine offset' +
		' / (828D): 6. Adjustable work offset'
	);
	// The forms disagree on effectiveness (s vs m), so the
	// merged entry carries no single marker.
	assert.strictEqual(OPERATIONS.G58.w, undefined);
	assert.strictEqual(OPERATIONS.G59.w, undefined);
});

test('the 828D spelling _TCA resolves to the TCA entry', () => {
	assert.strictEqual(lookupOperation('_TCA').name, 'TCA');
	assert.strictEqual(lookupOperation('_tca').name, 'TCA');
	const hit = operationAtOffset('N10 _TCA', 5);
	assert.strictEqual(hit.entry.name, 'TCA');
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
