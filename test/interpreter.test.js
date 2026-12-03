'use strict';

// Unit tests for the position interpreter.
// Run with: node --test test/interpreter.test.js

const test = require('node:test');
const assert = require('node:assert');
const { interpretProgram, scanBlockWords } = require('../src/interpreter');

const approx = (actual, expected, eps = 1e-6) =>
	assert.ok(
		Math.abs(actual - expected) <= eps,
		`expected ${actual} ≈ ${expected}`
	);

// --- Scanner ---------------------------------------------------------

test('scanner: compact blocks split into words', () => {
	const toks = scanBlockWords('G54G90G1X10Y20');
	assert.deepStrictEqual(
		toks.map((t) => (t.type === 'addr' ? t.letter : t.code || t.word)),
		['G54', 'G90', 'G1', 'X', 'Y']
	);
	const x = toks.find((t) => t.letter === 'X');
	assert.strictEqual(x.literal, true);
	assert.strictEqual(x.value, 10);
});

test('scanner: expressions are flagged, not evaluated', () => {
	const [x] = scanBlockWords('X=R10+5').filter((t) => t.letter === 'X');
	assert.strictEqual(x.literal, false);
	const [y] = scanBlockWords('Y10+5').filter((t) => t.letter === 'Y');
	assert.strictEqual(y.literal, false);
	const [z] = scanBlockWords('Z-5.5').filter((t) => t.letter === 'Z');
	assert.strictEqual(z.literal, true);
	assert.strictEqual(z.value, -5.5);
});

test('scanner: a valueless address carries no value', () => {
	const toks = scanBlockWords('MIRROR X');
	const x = toks.find((t) => t.letter === 'X');
	assert.strictEqual(x.hasValue, false);
});

// --- Linear moves ------------------------------------------------------

test('straight-line feed distance and time (G90)', () => {
	const text = [
		'G90 G94 G17',
		'G0 X0 Y0 Z0',
		'G1 X100 F600' // 100 mm at 600 mm/min = 10 s
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 100);
	approx(r.feedSeconds, 10);
	approx(r.rapidDistance, 0); // first positioning: no start known
	assert.strictEqual(r.interpretedBlocks, 2);
	assert.strictEqual(r.uninterpreted.length, 0);
	assert.strictEqual(r.coverage, 1);
});

test('rapid moves are priced with the configured rapid rate', () => {
	const text = ['G90', 'G0 X0 Y0', 'G0 X30000'].join('\n');
	const r = interpretProgram(text, { rapidRate: 30000 });
	approx(r.rapidDistance, 30000);
	approx(r.rapidSeconds, 60);
});

test('3D distance combines all axes', () => {
	const text = ['G90 G94', 'G0 X0 Y0 Z0', 'G1 X30 Y40 Z0 F1000'].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 50);
	approx(r.feedSeconds, 3);
});

test('G91 increments accumulate and are always measurable', () => {
	const text = ['G91 G94', 'G1 X10 F600', 'G1 X10', 'G1 Y-20'].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 40);
	assert.deepStrictEqual(r.endPosition, { X: null, Y: null, Z: null });
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('the first G90 positioning establishes the start without travel', () => {
	const text = ['G90 G94', 'G1 X50 F600', 'G1 X100'].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 50); // only the second move is measurable
	assert.strictEqual(r.interpretedBlocks, 2);
	assert.deepStrictEqual(r.endPosition, { X: 100, Y: null, Z: null });
});

test('a feed move without any feed is uninterpreted (no-feed)', () => {
	const text = ['G90', 'G0 X0 Y0', 'G1 X10'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind['no-feed'], 1);
	approx(r.feedDistance, 0);
});

test('an R-expression axis value is uninterpreted (expression)', () => {
	const text = ['G90 G94', 'G0 X0 Y0', 'G1 X=R10+5 F500'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.expression, 1);
	approx(r.feedDistance, 0);
});

test('G95 feed uses the spindle speed; unknown speed is no-feed', () => {
	const ok = interpretProgram(
		['G90 G95', 'G0 X0 Z0', 'M3 S1000', 'G1 Z-10 F0.1'].join('\n')
	);
	approx(ok.feedDistance, 10);
	approx(ok.feedSeconds, (10 / (0.1 * 1000)) * 60); // 0.1 mm/rev * 1000 rpm
	const bad = interpretProgram(['G90 G95', 'G0 X0 Z0', 'G1 Z-10 F0.1'].join('\n'));
	assert.strictEqual(bad.uninterpretedByKind['no-feed'], 1);
});

// --- Arcs ---------------------------------------------------------------

test('quarter arc length from I/J center offsets', () => {
	const text = [
		'G90 G94 G17',
		'G0 X10 Y0',
		'G3 X0 Y10 I-10 J0 F600' // radius 10, 90 degrees
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, (Math.PI / 2) * 10, 1e-9);
	approx(r.feedSeconds, ((Math.PI / 2) * 10) / 600 * 60, 1e-9);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('clockwise arc sweeps the long way when the end is past 180 degrees', () => {
	// Start at (10,0), center (0,0): G2 to (0,10) goes clockwise
	// the long way around (270 degrees).
	const text = [
		'G90 G94 G17',
		'G0 X10 Y0',
		'G2 X0 Y10 I-10 J0 F600'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, (3 * Math.PI) / 2 * 10, 1e-9);
});

test('full circle when the end point equals the start', () => {
	const text = [
		'G90 G94 G17',
		'G0 X10 Y0',
		'G2 I-10 J0 F600'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 2 * Math.PI * 10, 1e-9);
});

test('arc from CR: positive CR takes the short sweep', () => {
	// Chord from (0,0) to (10,0) with CR=10: centers at (5, ±√75);
	// G3 (CCW) with sweep <= 180 picks center (5,-√75), sweep 60°.
	const text = [
		'G90 G94 G17',
		'G0 X0 Y0',
		'G3 X10 Y0 CR=10 F600'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, (Math.PI / 3) * 10, 1e-9);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('arc from CR: negative CR takes the long sweep', () => {
	const text = [
		'G90 G94 G17',
		'G0 X0 Y0',
		'G3 X10 Y0 CR=-10 F600'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, (2 * Math.PI - Math.PI / 3) * 10, 1e-9);
});

test('helical arc adds the out-of-plane travel', () => {
	const text = [
		'G90 G94 G17',
		'G0 X10 Y0 Z0',
		'G3 X0 Y10 Z10 I-10 J0 F600'
	].join('\n');
	const r = interpretProgram(text);
	const arc = (Math.PI / 2) * 10;
	approx(r.feedDistance, Math.hypot(arc, 10), 1e-9);
});

test('G18 arcs use the Z/X plane and K/I offsets', () => {
	const text = [
		'G90 G94 G18',
		'G0 X0 Z10',
		'G3 X10 Z0 I0 K-10 F600' // center (X0,Z0), radius 10, quarter
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, (Math.PI / 2) * 10, 1e-9);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('an arc without center or radius is uninterpreted', () => {
	const text = ['G90 G94', 'G0 X10 Y0', 'G2 X0 Y10 F500'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind['arc-no-center'], 1);
});

// --- Dwell ----------------------------------------------------------------

test('G4 F adds dwell seconds and does not touch the modal feed', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0',
		'G1 X10 F600',
		'G4 F2.5',
		'G1 X20' // still F600: 10 mm in 1 s
	].join('\n');
	const r = interpretProgram(text);
	approx(r.dwellSeconds, 2.5);
	assert.strictEqual(r.dwellCount, 1);
	approx(r.feedSeconds, 1 + 1);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('G4 S (spindle revolutions) is uninterpreted', () => {
	const r = interpretProgram('G4 S30');
	assert.strictEqual(r.uninterpretedByKind['dwell-revolutions'], 1);
	approx(r.dwellSeconds, 0);
});

// --- Uninterpreted counting -------------------------------------------------

test('a cycle call is counted as uninterpreted, by name', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0 Z10',
		'CYCLE81(110, 100, 2, -15, )',
		'G0 X50'
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.cycle, 1);
	assert.strictEqual(r.uninterpreted[0].detail, 'CYCLE81');
	assert.strictEqual(r.uninterpreted[0].line, 3);
	approx(r.coverage, 2 / 3);
});

test('a subprogram call is counted as uninterpreted, by name', () => {
	const text = ['G90 G94', 'G0 X0 Y0', 'MY_SUB(1, 2)', 'G0 X10'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.subprogram, 1);
	assert.strictEqual(r.uninterpreted[0].detail, 'MY_SUB');
});

test('a CALL subprogram is counted as uninterpreted', () => {
	const r = interpretProgram('CALL "HELPER"');
	assert.strictEqual(r.uninterpretedByKind.subprogram, 1);
});

test('CIP and G33 moves are unsupported-motion', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0 Z0',
		'CIP X10 Y10 Z0 I1=5 J1=5 K1=0 F500',
		'G33 X20 K1 F500'
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind['unsupported-motion'], 2);
});

test('assumptions are recorded when modes are never set', () => {
	const r = interpretProgram('G0 X0 Y0\nG1 X10 F100');
	assert.strictEqual(r.assumptions.length, 3); // G90, G17, G94
	const r2 = interpretProgram('G90 G17 G94\nG0 X0 Y0\nG1 X10 F100');
	assert.strictEqual(r2.assumptions.length, 0);
});

test('control-flow blocks are noted, not counted as uninterpreted', () => {
	const text = ['G90 G94', 'G0 X0 Y0', 'IF 1', 'G1 X10 F100', 'ENDIF'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.controlFlowBlocks, 2);
	assert.strictEqual(r.uninterpreted.length, 0);
	approx(r.coverage, 1);
});

// --- Frames -----------------------------------------------------------------

test('a uniform SCALE factor scales distances', () => {
	const text = [
		'G90 G94',
		'SCALE X2 Y2 Z2',
		'G0 X0 Y0',
		'G1 X10 F600' // 10 mm programmed = 20 mm on the machine
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 20);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('a substituting TRANS clears a previous SCALE', () => {
	const text = [
		'G90 G94',
		'SCALE X2 Y2 Z2',
		'TRANS X0 Y0',
		'G0 X0 Y0',
		'G1 X10 F600'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 10);
});

test('rotation alone does not change distances', () => {
	const text = [
		'G90 G94',
		'ROT Z90',
		'G0 X0 Y0',
		'G1 X10 F600'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 10);
	assert.strictEqual(r.uninterpreted.length, 0);
});

// --- Diameter programming -----------------------------------------------------

test('DIAMON halves X travel (turning)', () => {
	const text = [
		'G90 G94 G18',
		'DIAMON',
		'G0 X100 Z0',
		'G1 X80 F1000' // diameter 100 -> 80: 20 diameter = 10 mm travel
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 10);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('DIAM90: G91 increments stay radius values', () => {
	const text = [
		'G90 G94 G18',
		'DIAM90',
		'G0 X100 Z0',
		'G91',
		'G1 X-10 F1000' // radius increment: 10 mm travel
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 10);
});

// --- Tools ---------------------------------------------------------------------

test('tool changes are counted and time is bucketed per tool', () => {
	const text = [
		'G90 G94',
		'T1 D1',
		'G0 X0 Y0',
		'G1 X100 F600', // 10 s under T1
		'T2 D1',
		'G1 X200' // 10 s under T2
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.toolChanges, 2);
	assert.strictEqual(r.perTool.length, 2);
	const t1 = r.perTool.find((b) => b.tool === 'T1');
	const t2 = r.perTool.find((b) => b.tool === 'T2');
	approx(t1.seconds, 10);
	approx(t2.seconds, 10);
});
