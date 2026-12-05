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
	// A synchronized action keyword (p.563). WHENEVER's desc is
	// one of the body-corrected entries (see the OVERRIDES test
	// below); the table's own text has it swapped with WHEN.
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
	// Aliases are alternate written forms, not entries: the
	// 828D spelling _TCA and the body-named keyword EXTERN.
	const { OPERATION_ALIASES } = require('../src/operations');
	for (const [alias, target] of Object.entries(OPERATION_ALIASES)) {
		assert.match(alias, /^_?[A-Z][A-Z0-9_]*$/, alias);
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

test('assignment-form names do not match address-plus-value tokens', () => {
	// I1 here is the arc center offset (address I, value 1.5),
	// A2 a rotary-axis position: neither is the language element.
	assert.strictEqual(operationAtOffset('N10 G3 X20 I1.5', 12), null);
	assert.strictEqual(operationAtOffset('N10 G3 X20 J1', 12), null);
	assert.strictEqual(operationAtOffset('N10 G1 X10 A2', 12), null);
	// The assignment forms are the language elements.
	assert.strictEqual(
		operationAtOffset('N10 CIP X30 I1=15', 13).entry.name, 'I1');
	assert.strictEqual(
		operationAtOffset('N10 ORIEULER A2 = 10', 13).entry.name, 'A2');
	// A bare D0 is itself the operation and still matches.
	assert.strictEqual(operationAtOffset('N10 D0', 5).entry.name, 'D0');
});

test('manual tokens are not buried in the section field', () => {
	for (const [name, entry] of Object.entries(OPERATIONS)) {
		if (entry.section) {
			assert.ok(entry.manual, `${name}: section without manual`);
			assert.ok(
				!/^(PGAsl|PGsl|FB[A-Za-z0-9])/.test(entry.section),
				`${name}: section starts with a manual token`);
		}
	}
	assert.strictEqual(OPERATIONS.CRPL.manual, 'FB1(K2)');
	assert.strictEqual(OPERATIONS.ADDFRAME.manual, 'PGAsl / FB1(K2)');
	assert.strictEqual(
		OPERATIONS.ADDFRAME.section,
		'Frame calculation from three measuring points in space (MEAFRAME)');
	assert.strictEqual(OPERATIONS.POLF.manual, 'PGsl / PGAsl');
});

test('a row with two references keeps both pages (PL)', () => {
	assert.strictEqual(OPERATIONS.PL.page, '246, 262');
	assert.strictEqual(OPERATIONS.PL.manual, 'PGAsl');
});

test('entries the body chapters correct (the body wins over the table)', () => {
	// WHEN / WHENEVER: the table swaps them; Job Planning
	// 10.1.2 and the SINUMERIK ONE manual agree with the body.
	assert.strictEqual(OPERATIONS.WHEN.desc,
		'The action is executed once when the condition is fulfilled.');
	assert.strictEqual(OPERATIONS.WHENEVER.desc,
		'The action is executed in each interpolation cycle while ' +
		'the condition is fulfilled.');
	// SUBSTR extracts a substring (body 1.9.7); the table
	// repeats INDEX's meaning.
	assert.strictEqual(OPERATIONS.SUBSTR.desc,
		'Extracts a substring from a string');
	// AXSTRING converts an axis identifier INTO a string
	// (body 14.1); ISAXIS takes any geometry axis number.
	assert.strictEqual(OPERATIONS.AXSTRING.desc,
		'Converts an axis identifier into a string');
	assert.strictEqual(OPERATIONS.ISAXIS.desc,
		'Checks whether the specified geometry axis exists');
	// IDS acts modally in all modes (body 10.1.1).
	assert.strictEqual(OPERATIONS.IDS.w, 'm');
	// UNTIL belongs to the REPEAT chapter (1.12.5), EXTERNAL
	// to the with-parameter-transfer chapter (1.25.3.2).
	assert.strictEqual(OPERATIONS.UNTIL.section,
		'Program loop with condition at the end of the loop (REPEAT, UNTIL)');
	assert.strictEqual(OPERATIONS.UNTIL.page, 113);
	assert.strictEqual(OPERATIONS.EXTERNAL.section,
		'Subprogram call with parameter transfer (EXTERN)');
	assert.strictEqual(OPERATIONS.EXTERNAL.page, 195);
	// The keyword the body chapter names resolves as an alias.
	assert.strictEqual(lookupOperation('EXTERN').name, 'EXTERNAL');
});

test('the $ guard rejects operation names inside system variables', () => {
	assert.strictEqual(operationAtOffset('N10 $SIN', 6), null);
	assert.strictEqual(operationAtOffset('N10 $$SIN', 7), null);
	assert.strictEqual(operationAtOffset('R1=$AA_IW[X]', 6), null);
});

test('the assignment-form lookahead contract', () => {
	// A tab before "=" still counts as the assignment form.
	assert.strictEqual(operationAtOffset('N10 I1\t=15', 5).entry.name, 'I1');
	// A comment or a line break between the word and "=" does not.
	assert.strictEqual(operationAtOffset('N10 I1 ;c =15', 5), null);
	assert.strictEqual(operationAtOffset('N10 I1\n=15', 5), null);
});

test('lookup is safe for prototype keys and odd inputs', () => {
	assert.strictEqual(lookupOperation('__proto__'), null);
	assert.strictEqual(lookupOperation('constructor'), null);
	assert.strictEqual(lookupOperation(''), null);
	assert.strictEqual(lookupOperation(null), null);
});

test('string edges: doubled quotes, unterminated, word after string', () => {
	assert.strictEqual(operationAtOffset('MSG("A ""SIN"" B")', 10), null);
	assert.strictEqual(operationAtOffset('MSG("SIN', 6), null);
	const hit = operationAtOffset('MSG("X") SIN(1)', 10);
	assert.strictEqual(hit.entry.name, 'SIN');
});

test('the word-end boundary is exclusive', () => {
	assert.strictEqual(operationAtOffset('SIN', 3), null);
	assert.strictEqual(operationAtOffset('SIN', 0).entry.name, 'SIN');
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
