'use strict';

// Unit tests for the tool list extraction.
// Run with: node --test test/tools.test.js

const test = require('node:test');
const assert = require('node:assert');
const { extractToolList, formatToolReport } = require('../src/tools');

test('tools are listed in order of selection with their edge', () => {
	const text = 'N10 T1 D1\nN20 M6\nN30 T2 D2\nN40 M6';
	assert.deepStrictEqual(extractToolList(text), [
		{ tool: 'T1', name: null, d: 'D1', line: 1, block: 'N10' },
		{ tool: 'T2', name: null, d: 'D2', line: 3, block: 'N30' }
	]);
});

test('a D in the same block wins regardless of word order', () => {
	assert.strictEqual(extractToolList('D2 T3')[0].d, 'D2');
	assert.strictEqual(extractToolList('T3 D2')[0].d, 'D2');
});

test('without a D in the block, the edge in effect is carried over', () => {
	const entries = extractToolList('T1 D1\nT2');
	assert.strictEqual(entries[1].d, 'D1');
	assert.strictEqual(extractToolList('T7')[0].d, null);
});

test('named tools are supported', () => {
	const entries = extractToolList('N5 T="DRILL_10" D1');
	assert.deepStrictEqual(entries, [
		{ tool: 'T="DRILL_10"', name: 'DRILL_10', d: 'D1', line: 1, block: 'N5' }
	]);
});

test('T0 is a selection of no tool', () => {
	const entries = extractToolList('T0');
	assert.strictEqual(entries.length, 1);
	assert.ok(formatToolReport(entries, 'X.MPF').includes('T0 (no tool)'));
});

test('words that merely contain T or D are not tools', () => {
	const text = 'TRANS X10\nDEFINE T99 AS G1\nDIAMETER D5';
	assert.deepStrictEqual(extractToolList(text), []);
});

test('tools in comments and message strings are ignored', () => {
	const text = '; T9 D9\nMSG("T5 READY")\nT1 D1 ; T8';
	const entries = extractToolList(text);
	assert.strictEqual(entries.length, 1);
	assert.strictEqual(entries[0].tool, 'T1');
});

test('repeated selections stay in the list, unique count is separate', () => {
	const entries = extractToolList('T1 D1\nT2 D1\nT1 D2');
	assert.strictEqual(entries.length, 3);
	const report = formatToolReport(entries, 'P.MPF');
	assert.ok(report.includes('3 tool selections, 2 unique tools.'));
	assert.ok(report.includes('| 3 | — | 3 | T1 | D2 |'));
});

test('the compact form and unnumbered blocks work', () => {
	const entries = extractToolList('T1D1\nN20T2D2');
	assert.deepStrictEqual(
		entries.map((e) => [e.tool, e.d, e.block]),
		[['T1', 'D1', null], ['T2', 'D2', 'N20']]
	);
});

test('identifiers ending in _T or _D are not tool words', () => {
	const entries = extractToolList('DEF INT MY_T1, MY_D9\nMY_D9=7\nT2');
	assert.deepStrictEqual(entries, [
		{ tool: 'T2', name: null, d: null, line: 3, block: null }
	]);
});

test('a DEFINE with a block number is skipped as well', () => {
	const entries = extractToolList('N10 DEFINE CHANGE AS T99 D9\nT1');
	assert.deepStrictEqual(entries, [
		{ tool: 'T1', name: null, d: null, line: 2, block: null }
	]);
});

test('a label line reports no block number', () => {
	const entries = extractToolList('N10: T2 D1');
	assert.strictEqual(entries.length, 1);
	assert.strictEqual(entries[0].block, null);
	assert.strictEqual(entries[0].d, 'D1');
});

test('an empty program yields an empty list and a clear report', () => {
	assert.deepStrictEqual(extractToolList('G54\nM30'), []);
	assert.ok(
		formatToolReport([], 'E.MPF').includes('No tool selections')
	);
});
