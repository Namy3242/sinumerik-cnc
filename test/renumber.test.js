'use strict';

// Unit tests for block-number renumbering.
// Run with: node --test test/renumber.test.js

const test = require('node:test');
const assert = require('node:assert');
const { renumberBlocks } = require('../src/renumber');

test('block numbers are renumbered in order, 10/10 by default', () => {
	const input = 'N10 G1 X10\nN15 G1 X20\nN100 M30';
	const { text, count } = renumberBlocks(input);
	assert.strictEqual(text, 'N10 G1 X10\nN20 G1 X20\nN30 M30');
	assert.strictEqual(count, 3);
});

test('custom start and step are honored', () => {
	const { text } = renumberBlocks('N1 A\nN2 B', { start: 100, step: 5 });
	assert.strictEqual(text, 'N100 A\nN105 B');
});

test('lines without a block number stay unnumbered and do not consume a number', () => {
	const input = 'G54\nN7 G1 X1\n; comment\nN9 M30';
	const { text, count } = renumberBlocks(input);
	assert.strictEqual(text, 'G54\nN10 G1 X1\n; comment\nN20 M30');
	assert.strictEqual(count, 2);
});

test('indentation and the rest of the line are preserved byte for byte', () => {
	const { text } = renumberBlocks('  N42   G1 X10 ; keep  me ');
	assert.strictEqual(text, '  N10   G1 X10 ; keep  me ');
});

test('the compact form keeps the code attached to the new number', () => {
	const { text } = renumberBlocks('N10G1X10\nN20G1X20');
	assert.strictEqual(text, 'N10G1X10\nN20G1X20');
});

test('an N-label definition is a jump target, not a block number', () => {
	const input = 'N5 G1 X1\nN10: G1 X2\nGOTOB N10';
	const { text, count } = renumberBlocks(input);
	assert.strictEqual(text, 'N10 G1 X1\nN10: G1 X2\nGOTOB N10');
	assert.strictEqual(count, 1);
});

test('named labels and N-words later in a block are untouched', () => {
	const input = 'START: G1 X0\nN3 GOTOF START';
	const { text } = renumberBlocks(input);
	assert.strictEqual(text, 'START: G1 X0\nN10 GOTOF START');
});

test('CRLF line endings are preserved', () => {
	const { text } = renumberBlocks('N1 A\r\nN2 B\r\n');
	assert.strictEqual(text, 'N10 A\r\nN20 B\r\n');
});

test('a step below 1 is clamped, and empty input is a no-op', () => {
	const { text } = renumberBlocks('N1 A\nN2 B', { start: 0, step: 0 });
	assert.strictEqual(text, 'N0 A\nN1 B');
	assert.deepStrictEqual(renumberBlocks(''), { text: '', count: 0 });
});

test('header lines and comment lines are untouched', () => {
	const input = '%_N_PROOF_MPF\n;$PATH=/_N_WKS_DIR\nN1 G54';
	const { text, count } = renumberBlocks(input);
	assert.strictEqual(text, '%_N_PROOF_MPF\n;$PATH=/_N_WKS_DIR\nN10 G54');
	assert.strictEqual(count, 1);
});
