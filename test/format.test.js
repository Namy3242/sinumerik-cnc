'use strict';

// Unit tests for the conservative formatter.
// Run with: node --test test/format.test.js

const test = require('node:test');
const assert = require('node:assert');
const { formatProgram } = require('../src/format');

test('compact blocks gain word spacing', () => {
	assert.strictEqual(formatProgram('N10G54G90G1X10Y20'), 'N10 G54 G90 G1 X10 Y20');
	assert.strictEqual(formatProgram('S2000M3M8'), 'S2000 M3 M8');
	assert.strictEqual(formatProgram('G4F2'), 'G4 F2');
	assert.strictEqual(formatProgram('T1D1'), 'T1 D1');
});

test('runs of blanks and tabs collapse, trailing blanks go', () => {
	assert.strictEqual(formatProgram('G1   X10\t\tY20  '), 'G1 X10 Y20');
});

test('expressions, cycle calls and labels stay glued', () => {
	assert.strictEqual(formatProgram('X=R1+2'), 'X=R1+2');
	assert.strictEqual(formatProgram('CYCLE81(10,5,3)'), 'CYCLE81(10,5,3)');
	assert.strictEqual(formatProgram('N10: G1 X10'), 'N10: G1 X10');
	assert.strictEqual(formatProgram('IF R1>0 GOTOF END'), 'IF R1>0 GOTOF END');
	assert.strictEqual(formatProgram('X-10.5Y-3'), 'X-10.5 Y-3');
});

test('string contents are preserved exactly', () => {
	assert.strictEqual(
		formatProgram('MSG("HELLO   WORLD  ")'),
		'MSG("HELLO   WORLD  ")'
	);
	assert.strictEqual(formatProgram('T="my  tool"'), 'T="my  tool"');
	assert.strictEqual(
		formatProgram('MSG("A;B") ; real comment'),
		'MSG("A;B") ; real comment'
	);
});

test('comments are normalized to "; text"', () => {
	assert.strictEqual(formatProgram('G1 X10;note'), 'G1 X10 ; note');
	assert.strictEqual(formatProgram('G1 X10   ;   note  '), 'G1 X10 ; note');
	assert.strictEqual(formatProgram(';note'), '; note');
	assert.strictEqual(formatProgram('G1 X10 ;'), 'G1 X10 ;');
});

test('indentation and blank lines are preserved', () => {
	const input = '  G1 X10\n\n\tG1 X20\n';
	assert.strictEqual(formatProgram(input), '  G1 X10\n\n\tG1 X20\n');
});

test('CRLF line endings are preserved', () => {
	assert.strictEqual(formatProgram('G1X10\r\nG1X20\r\n'), 'G1 X10\r\nG1 X20\r\n');
});

test('uppercase is off by default and never touches strings or comments', () => {
	assert.strictEqual(formatProgram('g1x10 ; keep'), 'g1 x10 ; keep');
	assert.strictEqual(
		formatProgram('g1x10 t="abc" ; keep Case', { uppercase: true }),
		'G1 X10 T="abc" ; keep Case'
	);
});

test('the program header line survives', () => {
	assert.strictEqual(
		formatProgram('%_N_PROOF_MPF\n;$PATH=/_N_WKS_DIR\nN10G54'),
		'%_N_PROOF_MPF\n;$PATH=/_N_WKS_DIR\nN10 G54'
	);
});

test('identifiers containing digits are never split', () => {
	assert.strictEqual(formatProgram('DEF REAL PART1LEN=10'), 'DEF REAL PART1LEN=10');
	assert.strictEqual(formatProgram('PASS1END: G1 X10'), 'PASS1END: G1 X10');
	assert.strictEqual(formatProgram('%_N_PART1A_MPF'), '%_N_PART1A_MPF');
	assert.strictEqual(
		formatProgram('CYCLE81(10,PART1LEN,3)'),
		'CYCLE81(10,PART1LEN,3)'
	);
	// ... while single-letter addresses still split as before.
	assert.strictEqual(formatProgram('X10Y20Z30'), 'X10 Y20 Z30');
});

test('labels starting with one letter and digits are never split', () => {
	assert.strictEqual(formatProgram('N1END: G1 X10'), 'N1END: G1 X10');
	assert.strictEqual(formatProgram('GOTOB N1END'), 'GOTOB N1END');
	// A glued keyword still splits, and the label stays whole.
	assert.strictEqual(formatProgram('N10GOTOF N1END'), 'N10 GOTOF N1END');
});

test('short and keyword-shaped labels keep their spelling', () => {
	assert.strictEqual(
		formatProgram('N1A: G1X10\nGOTOB N1A'),
		'N1A: G1 X10\nGOTOB N1A'
	);
	assert.strictEqual(formatProgram('N1A2: G1 X10'), 'N1A2: G1 X10');
	assert.strictEqual(formatProgram('N1A_END: G1 X10'), 'N1A_END: G1 X10');
	// The definition protects the name against the keyword rule.
	assert.strictEqual(formatProgram('N1TRANS: G1 X10'), 'N1TRANS: G1 X10');
	// A jump operand is one word even when its label is defined
	// in another file (no definition in this document).
	assert.strictEqual(formatProgram('GOTOB N1A2'), 'GOTOB N1A2');
	// ... while compact addresses and glued keywords still split.
	assert.strictEqual(
		formatProgram('N10GOTOF N1A\nN1A: X10Y20'),
		'N10 GOTOF N1A\nN1A: X10 Y20'
	);
});

test('transfer-header directives are preserved verbatim', () => {
	assert.strictEqual(formatProgram(';$PATH=/_N_WKS_DIR  '), ';$PATH=/_N_WKS_DIR  ');
});

test('formatting is idempotent', () => {
	const messy = 'N10G54  G90\nG1X=R1+2;go\nMSG("A  B")\n\nT="t  1"D1';
	const once = formatProgram(messy, { uppercase: true });
	assert.strictEqual(formatProgram(once, { uppercase: true }), once);
});
