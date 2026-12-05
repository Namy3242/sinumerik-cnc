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
	// The cycle leaves the tool at its retraction plane, so the
	// following move has no known start and is excluded too.
	assert.strictEqual(r.uninterpretedByKind['no-start-position'], 1);
	approx(r.coverage, 1 / 3);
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

// --- Regression tests: Copilot review of PR #24 (v0.12.2) -------------

test('scanner: an identifier value is consumed whole (X=OFFSET_X10)', () => {
	const toks = scanBlockWords('X=OFFSET_X10');
	const addrs = toks.filter((t) => t.type === 'addr');
	assert.strictEqual(addrs.length, 1);
	assert.strictEqual(addrs[0].letter, 'X');
	assert.strictEqual(addrs[0].literal, false);
	const r = interpretProgram('G90 G94\nG0 X0 Y0\nG1 X=OFFSET_X10 F600');
	assert.strictEqual(r.uninterpretedByKind.expression, 1);
	approx(r.feedDistance, 0);
});

test('spaced arithmetic is an expression, not a literal (X=10 + 5)', () => {
	const [x] = scanBlockWords('X=10 + 5').filter((t) => t.letter === 'X');
	assert.strictEqual(x.literal, false);
	const r = interpretProgram('G90 G94\nG0 X0 Y0\nG1 X10 F=600 / 2');
	assert.strictEqual(r.feedSeconds, 0);
	assert.strictEqual(r.uninterpretedByKind['no-feed'], 1);
});

test('scanner: DIAM90 and DIAM90A are complete keywords', () => {
	assert.deepStrictEqual(
		scanBlockWords('DIAM90').map((t) => t.word),
		['DIAM90']
	);
	assert.deepStrictEqual(
		scanBlockWords('DIAM90A').map((t) => t.word),
		['DIAM90A']
	);
});

test('DIAM90: absolute X values are diameter values', () => {
	const text = [
		'G90 G94 G18',
		'DIAM90',
		'G0 X100 Z0',
		'G1 X80 F1000' // diameter 100 -> 80: 20 diameter = 10 mm travel
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 10);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('lowercase frame commands still checkpoint the frame', () => {
	const text = [
		'G90 G94',
		'scale x2 y2 z2',
		'G0 X0 Y0',
		'G1 X10 F600'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 20);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('compact blocks are motion, not subprogram calls', () => {
	const r = interpretProgram('G0X0Y0\nG1X10F600');
	assert.strictEqual(r.uninterpretedByKind.subprogram, undefined);
	approx(r.feedDistance, 10);
	approx(r.feedSeconds, 1);
});

test('a subprogram call invalidates position and feed', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0',
		'MY_SUB',
		'G0 X0', // cannot re-establish: G90/G91 is unknown after the call
		'G1 X10'
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.subprogram, 1);
	assert.strictEqual(r.uninterpretedByKind['unknown-mode'], 2);
	approx(r.feedDistance, 0);
});

test('MCALL re-runs after traversing blocks; a bare MCALL cancels silently', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0',
		'MCALL HELPER', // definition: 1 call
		'G1 X10 F600', // priced, then HELPER runs: +1
		'G1 X20', // start unknown after HELPER, then HELPER runs: +1
		'MCALL', // cancellation: no count
		'G1 X30' // position still unknown
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.subprogram, 3);
	approx(r.feedDistance, 10);
	assert.strictEqual(r.uninterpretedByKind['unknown-mode'], 2);
});

test('a modal cycle (MCALL CYCLE…) re-runs after traversing blocks', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0 Z10',
		'MCALL CYCLE81(110, 100, 2, -15, )', // definition: 1
		'G0 X50', // priced, then the cycle runs: +1
		'G0 X60', // start unknown, then the cycle runs: +1
		'MCALL',
		'G0 X70'
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.cycle, 3);
	approx(r.rapidDistance, 50);
});

test('switching diameter mode converts the stored X position', () => {
	const off = interpretProgram(
		['G90 G94 G18', 'DIAMON', 'G0 X100 Z0', 'DIAMOF', 'G1 X40 F600'].join('\n')
	);
	approx(off.feedDistance, 10); // radius 50 -> 40
	const on = interpretProgram(
		['G90 G94 G18', 'G0 X50 Z0', 'DIAMON', 'G1 X80 F600'].join('\n')
	);
	approx(on.feedDistance, 10); // radius 50 = diameter 100 -> 80
});

test('G94 after G96 ends constant cutting speed', () => {
	const r = interpretProgram(
		['G90 G96', 'G0 X0 Z0', 'S200', 'G94', 'G1 X10 F600'].join('\n')
	);
	approx(r.feedSeconds, 1);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('a cutting-speed S is not reused as rpm after G97 + G95', () => {
	const r = interpretProgram(
		['G90 G96 S200', 'G0 X0 Z0', 'G97', 'G95', 'G1 Z-10 F0.1'].join('\n')
	);
	assert.strictEqual(r.uninterpretedByKind['no-feed'], 1);
	approx(r.feedSeconds, 0);
});

test('G74 is unpriced special motion and loses the axis position', () => {
	const text = [
		'G90 G94',
		'G0 X0 Y0',
		'G1 X100 F600',
		'G74 X1', // reference point: not a 99 mm feed move to X1
		'G1 X10 F600'
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind['unsupported-motion'], 1);
	assert.strictEqual(r.uninterpretedByKind['no-start-position'], 1);
	approx(r.feedDistance, 100);
});

test('G53 keeps the programmable frame; SUPA bypasses it', () => {
	const g53 = interpretProgram(
		['G90 G94', 'SCALE X2 Y2 Z2', 'G0 X0 Y0', 'G53 G91 G1 X10 F600'].join('\n')
	);
	approx(g53.feedDistance, 20);
	const supa = interpretProgram(
		['G90 G94', 'SCALE X2 Y2 Z2', 'G0 X0 Y0', 'SUPA G91 G1 X10 F600'].join('\n')
	);
	approx(supa.feedDistance, 10);
});

test('a frame change rebases the stored position (TRANS)', () => {
	const text = ['G90 G94', 'G0 X0 Y0', 'TRANS X100', 'G1 X0 F600'].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 100); // X0 in the shifted frame is 100 mm away
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('a frame change rebases the stored position (ROT)', () => {
	const text = ['G90 G94', 'G0 X10 Y0', 'ROT Z90', 'G1 X10 Y0 F600'].join('\n');
	const r = interpretProgram(text);
	// (10,0) in the rotated frame is (0,-10); the target (10,0)
	// is the machine point (0,10): distance sqrt(200).
	approx(r.feedDistance, Math.hypot(10, 10));
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('an expression axis value invalidates that axis position', () => {
	const text = ['G90 G94', 'G0 X0 Y0', 'G1 X=R10 F600', 'G1 X10'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.expression, 1);
	assert.strictEqual(r.uninterpretedByKind['no-start-position'], 1);
	approx(r.feedDistance, 0);
});

test('CT is modal: axis-only continuations stay unsupported', () => {
	const text = ['G90 G94', 'G0 X0 Y0', 'G1 X10 F600', 'CT X20', 'X30'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind['unsupported-motion'], 2);
	approx(r.feedDistance, 10);
});

test('a helical arc with an unknown normal-axis start is uninterpreted', () => {
	const text = ['G90 G94 G17', 'G0 X10 Y0', 'G3 X0 Y10 Z10 I-10 J0 F600'].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind['no-start-position'], 1);
	approx(r.feedDistance, 0);
});

// --- Regression tests: Copilot review of PR #26 (v0.12.2) -------------

test('scanner: a function-call suffix belongs to the expression (SIN(X10))', () => {
	const addrs = scanBlockWords('G1 X=SIN(X10) F600').filter(
		(t) => t.type === 'addr'
	);
	assert.deepStrictEqual(
		addrs.map((t) => t.letter),
		['X', 'F']
	);
	assert.strictEqual(addrs[0].literal, false);
	const r = interpretProgram('G90 G94\nG0 X0 Y0\nG1 X=SIN(X10) F600');
	assert.strictEqual(r.uninterpretedByKind.expression, 1);
	approx(r.feedDistance, 0);
});

test('scanner: an indexed system variable is one expression ($AA_IM[X10])', () => {
	const addrs = scanBlockWords('G1 X=$AA_IM[X10] F600').filter(
		(t) => t.type === 'addr'
	);
	assert.deepStrictEqual(
		addrs.map((t) => t.letter),
		['X', 'F']
	);
	assert.strictEqual(addrs[0].literal, false);
	const r = interpretProgram('G90 G94\nG0 X0 Y0\nG1 X=$AA_IM[X10] F600');
	assert.strictEqual(r.uninterpretedByKind.expression, 1);
	approx(r.feedDistance, 0);
});

test('an unknown SCALE on one axis leaves independent axes rebased', () => {
	const text = [
		'G0 X0 Y0',
		'SCALE X=R1', // X scale unknown; Y is not touched by it
		'G1 X10 F600', // unmeasurable under the unknown scale
		'SCALE', // frame reset: Y must still know its start
		'G1 Y10'
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 10);
	assert.strictEqual(r.endPosition.Y, 10);
	assert.strictEqual(r.endPosition.X, null); // 10 × unknown scale
});

test('a rotation rebase derives an axis from a known perpendicular axis', () => {
	const text = ['G0 X10', 'ROT Z90', 'G1 Y10 F600'].join('\n');
	const r = interpretProgram(text);
	// Old Y was never established, but new Y is -10 from old X
	// alone, so the move to Y10 measures 20 mm.
	approx(r.feedDistance, 20);
	assert.strictEqual(r.uninterpreted.length, 0);
});

test('an MCALL execution pending at end of program is counted', () => {
	const body = ['G0 X0 Y0', 'MCALL HELPER', 'G1 X10 F600'];
	const eof = interpretProgram(body.join('\n'));
	const m30 = interpretProgram([...body, 'M30'].join('\n'));
	const blank = interpretProgram([...body, '', ''].join('\n'));
	assert.strictEqual(eof.uninterpretedByKind.subprogram, 2);
	assert.strictEqual(m30.uninterpretedByKind.subprogram, 2);
	assert.strictEqual(blank.uninterpretedByKind.subprogram, 2);
	// The execution invalidates the position even at EOF.
	assert.strictEqual(eof.endPosition.X, null);
});

test('a center-only full circle re-runs a modal call (MCALL)', () => {
	const text = [
		'G0 X10 Y0',
		'MCALL HELPER', // definition: 1 call
		'G2 I-10 J0 F600', // full circle: traverses, HELPER runs: +1
		'MCALL'
	].join('\n');
	const r = interpretProgram(text);
	assert.strictEqual(r.uninterpretedByKind.subprogram, 2);
	approx(r.feedDistance, 2 * Math.PI * 10);
});

test('DIAM90: a G91 radius increment updates the diameter-stored X', () => {
	const text = [
		'G90 G94 G18',
		'DIAM90',
		'G0 X100 Z0',
		'G91 G1 X10 F600', // radius increment: 10 mm travel, stored X -> 120
		'G90 X100' // diameter 120 -> 100: another 10 mm
	].join('\n');
	const r = interpretProgram(text);
	approx(r.feedDistance, 20);
	assert.strictEqual(r.endPosition.X, 100);
});

test('scanner: tabs inside an expression do not split it', () => {
	const toks = scanBlockWords('G1 X=R1\t+\tX10 F600');
	const xs = toks.filter((t) => t.letter === 'X');
	assert.strictEqual(xs.length, 1);
	assert.strictEqual(xs[0].literal, false);
	const r = interpretProgram('G90 G94\nG0 X0 Y0\nG1 X=R1\t+\tX10 F600');
	assert.strictEqual(r.feedSeconds, 0);
	assert.strictEqual(r.uninterpretedByKind.expression, 1);
});

test('scanner: a tab before an operator keeps F= an expression', () => {
	const [f] = scanBlockWords('F=600\t/\t2').filter((t) => t.letter === 'F');
	assert.strictEqual(f.literal, false);
	const r = interpretProgram('G90 G94\nG0 X0 Y0\nG1 X10 F=600\t/\t2');
	assert.strictEqual(r.feedSeconds, 0);
	assert.strictEqual(r.uninterpretedByKind['no-feed'], 1);
});

test('scanner: lowercase diam90a is the DIAM90A keyword', () => {
	const toks = scanBlockWords('diam90a(X)');
	assert.strictEqual(toks[0].word, 'DIAM90A');
	assert.ok(!toks.some((t) => t.letter === 'A'));
	const r = interpretProgram('G90 G94\nG0 X0 Y0\ndiam90a(X)\nG1 X10 F600');
	assert.strictEqual(r.feedSeconds, 0);
	assert.strictEqual(r.uninterpretedByKind['diameter-programming'], 1);
});

test('a standalone CT block selects CT motion, not a subprogram', () => {
	const r = interpretProgram('G0 X0 Y0\nG1 X10 F600\nCT\nX20 F600\nX30 F600');
	assert.strictEqual(r.uninterpretedByKind.subprogram || 0, 0);
	assert.strictEqual(r.uninterpretedByKind['unsupported-motion'], 2);
	approx(r.feedDistance, 10);
});

test('an unexpanded call leaves the feed mode unknown until restated', () => {
	// G90 is restated (so the dimension mode is known again)
	// but the feed group is not.
	const text = 'G90 G94\nG0 X0 Y0\nHELPER\nG90 G0 X0\nG1 X10 F0.1 S1000';
	const r = interpretProgram(text);
	assert.strictEqual(r.feedSeconds, 0);
	assert.strictEqual(r.uninterpretedByKind['no-feed'], 1);
	assert.strictEqual(
		r.uninterpreted.find((u) => u.kind === 'no-feed').detail,
		'unknown-mode'
	);
	// Restating the group restores pricing: G95 with F0.1 at
	// S1000 is 100 mm/min, so 10 mm takes 6 seconds.
	const r2 = interpretProgram(text + '\nG95 G1 X20 F0.1 S1000');
	approx(r2.feedSeconds, 6);
});

test('G74 clears its axes in the current frame, not the old one', () => {
	const r = interpretProgram('ROT Z90\nG0 X0 Y10\nROT\nG74 X1\nG1 X0 F600');
	assert.strictEqual(r.feedSeconds, 0);
	assert.strictEqual(r.uninterpretedByKind['no-start-position'], 1);
});

test('two different unknown frames are not interchangeable', () => {
	const r = interpretProgram('TRANS X=R1\nG0 X0 Y0\nTRANS X=R2\nG1 X10 F600');
	assert.strictEqual(r.feedSeconds, 0);
	assert.strictEqual(r.uninterpretedByKind['no-start-position'], 1);
	// The same known frame twice stays interchangeable.
	const r2 = interpretProgram('TRANS X10\nG0 X0 Y0\nTRANS X10\nG1 X10 F600');
	approx(r2.feedSeconds, 1);
});

test('a lowercase quoted MCALL definition still registers', () => {
	const r = interpretProgram('G0 X0 Y0\nmcall "HELPER"\nG1 X10 F600\nG1 X20');
	// Definition + one execution per traversing block after it.
	assert.strictEqual(r.uninterpretedByKind.subprogram, 3);
});

test('an MCALL mentioned in a trailing comment does not reactivate', () => {
	const r = interpretProgram('G0 X0 Y0\nMCALL ; cancel MCALL HELPER\nG1 X10 F600');
	assert.strictEqual(r.uninterpretedByKind.subprogram || 0, 0);
	approx(r.feedDistance, 10);
});

test('word operators continue an expression (DIV / MOD)', () => {
	// X=10 DIV 2 is an expression, not the literal 10.
	const r = interpretProgram('G90 G94\nG0 X0\nG1 X=10 DIV 2 F600');
	assert.strictEqual(r.uninterpretedByKind.expression, 1);
	approx(r.feedDistance, 0);
	// The trailing X10 of X=R1 DIV X10 must not be scanned as
	// a fresh literal address replacing the expression.
	const r2 = interpretProgram('G90 G94\nG0 X0\nG1 X=R1 DIV X10 F600');
	assert.strictEqual(r2.uninterpretedByKind.expression, 1);
	approx(r2.endPosition.X, 0);
	// A plain literal followed by another address is unaffected.
	const r3 = interpretProgram('G90 G94\nG0 X0 Y0\nG1 X10 Y20 F600');
	assert.strictEqual(r3.uninterpretedByKind.expression, undefined);
	approx(r3.feedDistance, Math.hypot(10, 20));
});

test('an EX exponent belongs to the literal', () => {
	const r = interpretProgram('G90 G94\nG0 X0\nG1 X=10EX-2 F600');
	assert.strictEqual(r.uninterpretedByKind.expression, undefined);
	approx(r.feedDistance, 0.1);
});

test('restating G90 after a call restores absolute positioning', () => {
	const r = interpretProgram(
		'G90 G94\nG0 X0 Y0\nHELPER\nG90 G0 X0\nG94 G1 X10 F600'
	);
	assert.strictEqual(r.uninterpretedByKind['unknown-mode'], undefined);
	approx(r.feedDistance, 10);
	approx(r.feedSeconds, 1);
});

test('a G3 corner of the sample contour sweeps 90 degrees, G2 sweeps 270', () => {
	const corner = (g) =>
		interpretProgram(
			`G90 G17 G94\nG0 X35 Y0 Z5\nG1 Z-2.5 F120\n${g} X40 Y5 I0 J5 F500`,
			{ collectSegments: true }
		).segments.find((s) => s.kind === 'arc');
	approx(corner('G3').arc.sweep, Math.PI / 2);
	approx(corner('G2').arc.sweep, (3 * Math.PI) / 2);
});
