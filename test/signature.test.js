'use strict';

// Unit tests for signature help (which cycle call is the cursor
// in, and on which argument). Run with:
//   node --test test/signature.test.js

const test = require('node:test');
const assert = require('node:assert');
const { CYCLES } = require('../src/cycles');
const { signatureHelpAt, signatureInfo } = require('../src/signature');

test('just after the opening paren: first argument', () => {
	const text = 'CYCLE81(';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.name, 'CYCLE81');
	assert.strictEqual(hit.activeIndex, 0);
	assert.strictEqual(hit.closeParen, -1);
});

test('each comma advances the active argument', () => {
	const text = 'CYCLE81(100, 0, 1';
	assert.strictEqual(signatureHelpAt(text, text.indexOf(','), CYCLES).activeIndex, 0);
	assert.strictEqual(
		signatureHelpAt(text, text.indexOf(',') + 1, CYCLES).activeIndex,
		1
	);
	assert.strictEqual(
		signatureHelpAt(text, text.lastIndexOf(','), CYCLES).activeIndex,
		1
	);
	assert.strictEqual(
		signatureHelpAt(text, text.length, CYCLES).activeIndex,
		2
	);
});

test('a trailing comma already opens the next argument', () => {
	// The exact moment signature help is triggered by typing ",":
	// the next argument has not been typed, so the parser has no
	// segment for it yet, but the active index must have advanced.
	const text = 'CYCLE81(100,';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.activeIndex, 1);
});

test('cursor inside an argument stays on that argument', () => {
	const text = 'CYCLE82(2, 0, 1, -2.6, 0, 0)';
	assert.strictEqual(signatureHelpAt(text, text.indexOf('-2.6') + 2, CYCLES).activeIndex, 3);
	// Just before the closing paren: still the last argument.
	assert.strictEqual(signatureHelpAt(text, text.indexOf(')'), CYCLES).activeIndex, 5);
});

test('empty argument (,,) counts as an argument', () => {
	const text = 'CYCLE81(100,, 5, ';
	assert.strictEqual(signatureHelpAt(text, text.length, CYCLES).activeIndex, 3);
});

test('commas nested in parentheses do not advance the argument', () => {
	const text = 'CYCLE81(SIN(30), 5, ';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.activeIndex, 2);
	// Inside the nested call the outer first argument is active.
	assert.strictEqual(
		signatureHelpAt(text, text.indexOf('30'), CYCLES).activeIndex,
		0
	);
});

test('commas inside a string do not advance the argument', () => {
	const text = 'CYCLE801("A,B", ';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.activeIndex, 1);
});

test('an empty call has its first argument active', () => {
	const text = 'CYCLE82()';
	const hit = signatureHelpAt(text, text.indexOf(')'), CYCLES);
	assert.strictEqual(hit.name, 'CYCLE82');
	assert.strictEqual(hit.activeIndex, 0);
});

test('arguments past the definition keep counting', () => {
	// CYCLE81 takes 9 parameters; the cursor on the 10th argument
	// reports index 9 (the diagnostic flags the excess separately).
	const text = 'CYCLE81(1,2,3,4,5,6,7,8,9,10)';
	const hit = signatureHelpAt(text, text.indexOf('10'), CYCLES);
	assert.strictEqual(hit.activeIndex, 9);
});

test('an MCALL-prefixed cycle call is found', () => {
	const text = 'MCALL CYCLE82(2, 0, ';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.name, 'CYCLE82');
	assert.strictEqual(hit.activeIndex, 2);
});

test('the second of two calls is found', () => {
	const text = 'CYCLE81(1, 2)\nCYCLE83(3, 4, ';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.name, 'CYCLE83');
	assert.strictEqual(hit.activeIndex, 2);
});

test('no signature outside a call', () => {
	const text = 'CYCLE81(1, 2)';
	assert.strictEqual(signatureHelpAt(text, 3, CYCLES), null); // on the name
	assert.strictEqual(signatureHelpAt(text, text.indexOf('('), CYCLES), null);
	assert.strictEqual(signatureHelpAt(text, text.length, CYCLES), null); // past ")"
	assert.strictEqual(signatureHelpAt('G1 X10', 4, CYCLES), null);
});

test('no signature for unknown cycles or inside comments', () => {
	assert.strictEqual(signatureHelpAt('CYCLE123(1,', 10, CYCLES), null);
	const commented = 'CYCLE81(1, 2) ; CYCLE82(3,';
	assert.strictEqual(signatureHelpAt(commented, commented.length, CYCLES), null);
	assert.strictEqual(signatureHelpAt('; CYCLE81(1,', 11, CYCLES), null);
});

test('no signature with the cursor inside a comment after an unfinished call', () => {
	// Regression (Copilot review, PR #23): the parser blanks the
	// comment before parsing, so the unfinished call looked open
	// and commas typed in the comment triggered signature help.
	const text = 'CYCLE81(1, ; note,';
	assert.strictEqual(signatureHelpAt(text, text.length, CYCLES), null);
	assert.strictEqual(signatureHelpAt(text, text.indexOf('note'), CYCLES), null);
	// But the code before the ";" is still in the call.
	assert.strictEqual(signatureHelpAt(text, text.indexOf('(') + 1, CYCLES).activeIndex, 0);
});

test('a semicolon inside a string argument is not a comment', () => {
	const text = 'CYCLE801("A;B", ';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.name, 'CYCLE801');
	assert.strictEqual(hit.activeIndex, 1);
});

test('an earlier unclosed call does not capture a later call', () => {
	// Regression (Copilot review, PR #23): the first call has no
	// closing paren, so it "contains" the rest of the document;
	// the call actually being edited is the later one.
	const text = 'CYCLE81(1,\nCYCLE83(2,';
	const hit = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(hit.name, 'CYCLE83');
	assert.strictEqual(hit.activeIndex, 1);
	// The cursor in the first call still reports the first call.
	assert.strictEqual(signatureHelpAt(text, text.indexOf('(') + 1, CYCLES).name, 'CYCLE81');
});

test('an omitted first argument still advances past the comma', () => {
	// Regression (Copilot review, PR #23): the parser drops the
	// sole empty segment, so `CYCLE81(,` reported argument 0 even
	// though the comma already opened argument 1.
	assert.strictEqual(signatureHelpAt('CYCLE81(,', 9, CYCLES).activeIndex, 1);
	assert.strictEqual(signatureHelpAt('CYCLE81(   ,', 12, CYCLES).activeIndex, 1);
	const text = 'CYCLE81(,5';
	assert.strictEqual(signatureHelpAt(text, text.length, CYCLES).activeIndex, 1);
	// Right after the paren, before the comma: still argument 0.
	assert.strictEqual(signatureHelpAt('CYCLE81(,', 8, CYCLES).activeIndex, 0);
});

test('signatureInfo labels every parameter at its exact range', () => {
	for (const name of Object.keys(CYCLES)) {
		const info = signatureInfo(name, CYCLES);
		assert.strictEqual(info.parameters.length, CYCLES[name].length, name);
		for (const param of info.parameters) {
			assert.strictEqual(
				info.label.slice(param.start, param.end),
				param.name,
				`${name}: ${param.name}`
			);
		}
	}
});

test('signatureInfo ranges are exact even for prefix names (DP/DPR)', () => {
	const info = signatureInfo('CYCLE81', CYCLES);
	assert.strictEqual(
		info.label,
		'CYCLE81(RTP, RFP, SDIS, DP, DPR, DTB, _GMODE, _DMODE, _AMODE)'
	);
	const dp = info.parameters[3];
	const dpr = info.parameters[4];
	assert.strictEqual(dp.name, 'DP');
	assert.strictEqual(info.label.slice(dp.start, dp.end), 'DP');
	assert.strictEqual(info.label.slice(dpr.start, dpr.end), 'DPR');
	assert.ok(dpr.start > dp.start);
});

test('signatureInfo returns null for an unknown cycle', () => {
	assert.strictEqual(signatureInfo('CYCLE123', CYCLES), null);
});

test('commas are counted correctly in a string-heavy document', () => {
	// Regression (PR #25 review): activeArgumentAt walked the
	// string spans with a per-character search; the span walk is
	// now linear. The visible behavior must be unchanged: commas
	// inside strings never advance the argument, however many
	// strings the document holds.
	const lines = [];
	for (let i = 0; i < 50; i++) {
		lines.push(`MSG("a,b,c ${i}")`);
	}
	lines.push('CYCLE81(1, "x,y", 3');
	const text = lines.join('\n');
	const r = signatureHelpAt(text, text.length, CYCLES);
	assert.strictEqual(r.name, 'CYCLE81');
	assert.strictEqual(r.activeIndex, 2);
});
