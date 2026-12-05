'use strict';

// Unit tests for the playback timeline (interpolation layer).
// Run with: node --test test/playback.test.js
//
// The sample program below is priced by hand:
//   N20 G0 establishes the start point (no travel, 0 s)
//   N30 G1 Z0 F100:   10 mm at 100 mm/min  = 6 s
//   N40 G1 X20 F600:  20 mm at 600 mm/min  = 2 s
//   N50 G3 arc R20, 90 deg: 31.416 mm at 600 mm/min = pi s
//   N60 G4 F2:        dwell 2 s
//   N70 G0 Z10:       10 mm at 30000 mm/min rapid = 0.02 s

const test = require('node:test');
const assert = require('node:assert');
const { interpretProgram } = require('../src/interpreter');
const { buildTimeline, sampleAt, sampleFrames } = require('../src/playback');

const PROGRAM = [
	'N10 G90 G17 G94',
	'N20 G0 X0 Y0 Z10',
	'N30 G1 Z0 F100',
	'N40 G1 X20 Y0 F600',
	'N50 G3 X0 Y20 I-20 J0 F600',
	'N60 G4 F2',
	'N70 G0 Z10',
	'M30'
].join('\n');

const EPS = 1e-6;
function close(actual, expected, label) {
	assert.ok(
		Math.abs(actual - expected) < 1e-4,
		`${label}: expected ${expected}, got ${actual}`
	);
}

test('the interpreter records segments only when asked', () => {
	const plain = interpretProgram(PROGRAM);
	assert.strictEqual('segments' in plain, false);
	const withSegs = interpretProgram(PROGRAM, { collectSegments: true });
	assert.strictEqual(withSegs.segments.length, withSegs.interpretedBlocks);
	assert.deepStrictEqual(
		withSegs.segments.map((s) => s.kind),
		['rapid', 'feed', 'feed', 'arc', 'dwell', 'rapid']
	);
	// Pricing is unchanged by segment recording.
	assert.strictEqual(withSegs.feedSeconds, plain.feedSeconds);
	assert.strictEqual(withSegs.rapidSeconds, plain.rapidSeconds);
	assert.strictEqual(withSegs.dwellSeconds, plain.dwellSeconds);
});

test('buildTimeline lays the segments end to end', () => {
	const tl = buildTimeline(PROGRAM);
	assert.strictEqual(tl.coverage, 1);
	close(tl.totalSeconds, 6 + 2 + Math.PI + 2 + 0.02, 'totalSeconds');
	close(tl.segments[3].secs, Math.PI, 'arc seconds');
	assert.strictEqual(tl.segments[0].start, 0);
	for (let i = 1; i < tl.segments.length; i++) {
		close(tl.segments[i].start, tl.segments[i - 1].end, `segment ${i} start`);
	}
	assert.deepStrictEqual(tl.endPosition, { X: 0, Y: 20, Z: 10 });
});

test('sampleAt interpolates linear moves', () => {
	const tl = buildTimeline(PROGRAM);
	// Start point established by the zero-length rapid.
	let s = sampleAt(tl, 0);
	assert.deepStrictEqual([s.X, s.Y, s.Z], [0, 0, 10]);
	// Middle of N40 (t = 6 + 1): X halfway to 20.
	s = sampleAt(tl, 7);
	close(s.X, 10, 'X mid feed');
	close(s.Z, 0, 'Z mid feed');
	assert.strictEqual(s.motion, 'G1');
	assert.strictEqual(s.line, 3);
});

test('sampleAt interpolates arcs by angle', () => {
	const tl = buildTimeline(PROGRAM);
	const arc = tl.segments[3];
	assert.strictEqual(arc.arc.plane, 'G17');
	assert.deepStrictEqual(arc.arc.center, { u: 0, v: 0 });
	// Midpoint of the 90-degree arc: 45 degrees on R20.
	const s = sampleAt(tl, arc.start + arc.secs / 2);
	close(s.X, 20 * Math.SQRT1_2, 'arc mid X');
	close(s.Y, 20 * Math.SQRT1_2, 'arc mid Y');
	close(s.Z, 0, 'arc mid Z');
	// End of the arc is the programmed end point.
	const e = sampleAt(tl, arc.end);
	close(e.X, 0, 'arc end X');
	close(e.Y, 20, 'arc end Y');
});

test('sampleAt holds position during dwell and finishes at the end', () => {
	const tl = buildTimeline(PROGRAM);
	const dwell = tl.segments[4];
	const s = sampleAt(tl, dwell.start + 1);
	assert.strictEqual(s.kind, 'dwell');
	assert.deepStrictEqual([s.X, s.Y, s.Z], [0, 20, 0]);
	const end = sampleAt(tl, tl.totalSeconds + 100);
	assert.strictEqual(end.done, true);
	assert.deepStrictEqual([end.X, end.Y, end.Z], [0, 20, 10]);
});

test('uninterpreted blocks stay out of the timeline', () => {
	const tl = buildTimeline('G90 G94\nG1 X=R5 F100\nG1 X10 F100\nM30');
	assert.ok(tl.uninterpreted.length > 0);
	assert.ok(tl.coverage < 1);
	assert.strictEqual(
		tl.segments.filter((s) => s.line === 1).length,
		0,
		'the expression move has no segment'
	);
});

test('sampleFrames covers the timeline monotonically', () => {
	const tl = buildTimeline(PROGRAM);
	const frames = sampleFrames(tl, 0.5);
	assert.ok(frames.length > 20);
	assert.strictEqual(frames[0].t, 0);
	assert.strictEqual(frames[frames.length - 1].t, tl.totalSeconds);
	for (let i = 1; i < frames.length; i++) {
		assert.ok(frames[i].t >= frames[i - 1].t);
	}
	assert.deepStrictEqual(sampleFrames(tl, 0), []);
});

test('an axis that was never positioned samples as null, not as 0', () => {
	const tl = buildTimeline('G90 G94\nG0 X0 Y0\nG1 X10 F600');
	const mid = sampleAt(tl, tl.totalSeconds / 2);
	assert.strictEqual(mid.Z, null);
	assert.ok(Math.abs(mid.X - 5) < 1e-9);
});

test('positions invalidated by a cycle stay null in the timeline', () => {
	const tl = buildTimeline(
		'G90 G0 X0 Y20\nCYCLE81(110, 100, 2, -15)\nG4 F2'
	);
	const dwell = tl.segments.find((s) => s.kind === 'dwell');
	assert.ok(dwell);
	assert.strictEqual(dwell.from.X, null);
	assert.strictEqual(dwell.from.Y, null);
	const s = sampleAt(tl, dwell.start + 1);
	assert.strictEqual(s.X, null);
	assert.strictEqual(s.Y, null);
});

test('control-flow blocks are propagated to the timeline report', () => {
	const tl = buildTimeline('G90\nIF 0\nG0 X0\nENDIF\nG0 X10');
	assert.ok(tl.controlFlowBlocks >= 1);
});
