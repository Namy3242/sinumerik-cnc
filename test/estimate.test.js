'use strict';

// Unit tests for the machining-time estimate and its report.
// Run with: node --test test/estimate.test.js

const test = require('node:test');
const assert = require('node:assert');
const {
	estimateMachiningTime,
	formatEstimateReport,
	formatDuration
} = require('../src/estimate');

const approx = (actual, expected, eps = 1e-6) =>
	assert.ok(
		Math.abs(actual - expected) <= eps,
		`expected ${actual} ≈ ${expected}`
	);

const SAMPLE = [
	'G90 G94 G17',
	'T1 D1',
	'G0 X0 Y0 Z10',
	'G1 Z-5 F300', // 15 mm at 300 mm/min = 3 s
	'G1 X100 F600', // 100 mm at 600 mm/min = 10 s
	'G4 F2', // dwell 2 s
	'T2 D1',
	'G0 X0', // rapid 100 mm at 30000 mm/min = 0.2 s
	'M30'
].join('\n');

test('total combines feed, rapid, dwell and tool changes', () => {
	const r = estimateMachiningTime(SAMPLE);
	approx(r.feedSeconds, 13);
	approx(r.rapidSeconds, 0.2);
	approx(r.dwellSeconds, 2);
	assert.strictEqual(r.toolChanges, 2);
	approx(r.toolChangeSecondsTotal, 16); // 2 x 8 s default
	approx(r.totalSeconds, 13 + 0.2 + 2 + 16);
});

test('settings override the defaults', () => {
	const r = estimateMachiningTime(SAMPLE, {
		rapidRate: 60000,
		toolChangeSeconds: 5
	});
	approx(r.rapidSeconds, 0.1);
	approx(r.toolChangeSecondsTotal, 10);
	assert.strictEqual(r.settings.rapidRate, 60000);
	assert.strictEqual(r.settings.toolChangeSeconds, 5);
});

test('formatDuration renders M:SS and H:MM:SS', () => {
	assert.strictEqual(formatDuration(0), '0:00');
	assert.strictEqual(formatDuration(65), '1:05');
	assert.strictEqual(formatDuration(754.4), '12:34');
	assert.strictEqual(formatDuration(3661), '1:01:01');
});

test('the report shows the total, the breakdown and full coverage', () => {
	const md = formatEstimateReport(estimateMachiningTime(SAMPLE), 'TEST.MPF');
	assert.match(md, /# Machining time estimate — TEST\.MPF/);
	assert.match(md, /Estimated total: 0:31 \(31\.2 s\)/);
	assert.match(md, /Cutting \(feed moves\)/);
	assert.match(md, /Tool changes/);
	assert.match(md, /Interpreted 5 of 5 motion-relevant blocks \(100%\)/);
	assert.match(md, /## Per tool/);
});

test('the report lists uninterpreted blocks as excluded', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0 Z10',
		'CYCLE81(110, 100, 2, -15, )',
		'G1 X10 F500'
	].join('\n');
	const r = estimateMachiningTime(text);
	const md = formatEstimateReport(r, 'DRILL.MPF');
	// The G1 after the cycle has no known start position (the
	// cycle is not expanded), so only 1 of 3 blocks is priced.
	assert.match(md, /Interpreted 1 of 3 motion-relevant blocks \(33%\)/);
	assert.match(md, /Technology cycles \(not expanded\)/);
	assert.match(md, /excluded/);
	assert.match(md, /CYCLE81/);
});

test('the report declares assumed defaults', () => {
	const md = formatEstimateReport(
		estimateMachiningTime('G0 X0 Y0\nG1 X10 F100'),
		'BARE.MPF'
	);
	assert.match(md, /## Assumptions/);
	assert.match(md, /G90 \(absolute dimensions\) assumed/);
});

test('a file without motion reports no motion-relevant blocks', () => {
	const r = estimateMachiningTime('M30');
	assert.strictEqual(r.coverage, null);
	const md = formatEstimateReport(r, 'EMPTY.MPF');
	assert.match(md, /No motion-relevant blocks found/);
	approx(r.totalSeconds, 0);
});
