'use strict';

// Unit tests for the programmable-frame state calculator.
// Run with: node --test test/frames.test.js
//
// The worked examples of the Siemens Programming Manual (NC
// Programming, 06/2019), section 2.12, are used as test cases: the
// expected states are the ones the manual itself states in its
// example comments.

const test = require('node:test');
const assert = require('node:assert');
const {
	frameStateAt,
	frameCommandAt,
	formatFrameSummary,
	formatFrameReport,
	_rpyToMatrix,
	_matrixToRpy
} = require('../src/frames');

const at = (text, offset) =>
	frameStateAt(text, offset === undefined ? text.length : offset);

function assertVec(actual, x, y, z) {
	assert.deepStrictEqual([actual.X, actual.Y, actual.Z], [x, y, z]);
}

function assertRot(state, x, y, z) {
	assert.strictEqual(state.rotationKnown, true);
	assert.ok(Math.abs(state.rotation.x - x) < 1e-6, `rx ${state.rotation.x} != ${x}`);
	assert.ok(Math.abs(state.rotation.y - y) < 1e-6, `ry ${state.rotation.y} != ${y}`);
	assert.ok(Math.abs(state.rotation.z - z) < 1e-6, `rz ${state.rotation.z} != ${z}`);
}

// --- Manual 2.12.3, example 1: TRANS replaces TRANS -------------------

test('manual TRANS example: absolute offset, then replaced', () => {
	const text = ['N10 G1 G54', 'N30 TRANS X10 Y10', 'N50 TRANS X50 Y10'].join('\n');
	const s = at(text);
	assertVec(s.translation, 50, 10, 0);
	assert.strictEqual(s.workOffset, 'G54');
	assert.strictEqual(s.touched, true);
	assert.strictEqual(s.isIdentity, false);
});

// --- Manual 2.12.5, example 1: TRANS resets a previous AROT -----------

test('manual ROT example 1: AROT RPL adds, TRANS resets everything', () => {
	const text = [
		'N10 G17 G54',
		'N20 TRANS X20 Y10',
		'N40 TRANS X55 Y35',
		'N50 AROT RPL=45',
		'N70 TRANS X20 Y40',
		'N80 AROT RPL=60'
	].join('\n');
	const lines = text.split('\n');
	// Start offset of the 0-based line n; frameStateAt scans the
	// whole block, so this yields the state after that line.
	const offsetOfLine = (n) => lines.slice(0, n).join('\n').length + 1;

	// After N50 (line index 3): offset from N40 plus 45 degrees in
	// the G17 plane.
	let s = at(text, offsetOfLine(3));
	assertVec(s.translation, 55, 35, 0);
	assertRot(s, 0, 0, 45);

	// After N70 (line index 4): the manual comments "resets all
	// previous offsets" — the rotation is gone too.
	s = at(text, offsetOfLine(4));
	assertVec(s.translation, 20, 40, 0);
	assertRot(s, 0, 0, 0);

	// After N80.
	s = at(text);
	assertVec(s.translation, 20, 40, 0);
	assertRot(s, 0, 0, 60);
});

// --- Manual 2.12.5, example 2: additive chain -------------------------

test('manual ROT example 2: ATRANS / AROT accumulate', () => {
	const text = [
		'N10 G17 G54',
		'N20 TRANS X10 Y10',
		'N40 ATRANS X35',
		'N50 AROT Y30',
		'N60 ATRANS X5'
	].join('\n');
	const s = at(text);
	// The final ATRANS X5 displaces along the rotated axes
	// (frame chaining): +5 in X of the Y30-rotated frame is
	// (5·cos30, 0, −5·sin30) in base coordinates.
	assert.ok(Math.abs(s.translation.X - 49.33012701892219) < 1e-6);
	assert.strictEqual(s.translation.Y, 10);
	assert.ok(Math.abs(s.translation.Z - -2.5) < 1e-6);
	assertRot(s, 0, 30, 0);
});

// --- Manual 2.12.7 example: ASCALE multiplies -------------------------

test('manual SCALE example: AROT then ASCALE X0.7 Y0.7', () => {
	const text = [
		'N10 G17 G54',
		'N20 TRANS X15 Y15',
		'N40 TRANS X40 Y20',
		'N50 AROT RPL=35',
		'N60 ASCALE X0.7 Y0.7'
	].join('\n');
	const s = at(text);
	assertVec(s.translation, 40, 20, 0);
	assertRot(s, 0, 0, 35);
	assertVec(s.scale, 0.7, 0.7, 1);
});

// --- Manual 2.12.8, example 1: MIRROR / AMIRROR ------------------------

test('manual MIRROR example 1: absolute mirror resets, AMIRROR toggles on', () => {
	const text = [
		'N10 G17 G54',
		'N30 MIRROR X0',
		'N50 AMIRROR Y0',
		'N70 MIRROR Y0',
		'N90 MIRROR'
	].join('\n');
	const lines = text.split('\n');
	const offsetOfLine = (n) => lines.slice(0, n).join('\n').length + 1;

	let s = at(text, offsetOfLine(2));
	assert.deepStrictEqual(
		[s.mirror.X, s.mirror.Y, s.mirror.Z],
		[true, true, false]
	);

	// N70 MIRROR Y0: "MIRROR resets previous frames" — X is gone.
	s = at(text, offsetOfLine(3));
	assert.deepStrictEqual(
		[s.mirror.X, s.mirror.Y, s.mirror.Z],
		[false, true, false]
	);

	// N90 bare MIRROR: mirroring deactivated, frame is identity.
	s = at(text);
	assert.strictEqual(s.touched, true);
	assert.strictEqual(s.isIdentity, true);
});

// --- Manual 2.12.8, example 2 (turning) --------------------------------

test('manual MIRROR example 2: TRANS Z600, AMIRROR Z, ATRANS Z120', () => {
	const text = [
		'N10 TRANS X0 Z140',
		'N30 TRANS X0 Z600',
		'N40 AMIRROR Z0',
		'N50 ATRANS Z120'
	].join('\n');
	const s = at(text);
	// ATRANS Z120 displaces along the mirrored Z axis: 600 − 120.
	assertVec(s.translation, 0, 0, 480);
	assert.strictEqual(s.mirror.Z, true);
});

// --- Manual 2.12.4 example: coarse / fine translation ------------------

test('manual G58/G59 example: totals X30 Y20 Z10', () => {
	const text = [
		'N50 TRANS X10 Y10 Z10',
		'N60 ATRANS X5 Y5',
		'N70 G58 X20',
		'N80 G59 X10 Y10'
	].join('\n');
	const s = at(text);
	assertVec(s.coarse, 20, 10, 10);
	assertVec(s.fine, 10, 10, 0);
	assertVec(s.translation, 30, 20, 10);
});

test('ATRANS displaces along the rotated axes', () => {
	const text = ['G17', 'ROT Z90', 'ATRANS X10'].join('\n');
	const s = at(text);
	assert.ok(Math.abs(s.translation.X) < 1e-6);
	assert.ok(Math.abs(s.translation.Y - 10) < 1e-6);
	assert.strictEqual(s.translation.Z, 0);
});

test('compact G58/G59 are recognized, G580 is not', () => {
	const s = at('TRANS X1\nG58X20\nN10G59X5');
	assertVec(s.coarse, 20, 0, 0);
	assertVec(s.fine, 5, 0, 0);
	assert.strictEqual(at('G580 X5').touched, false);
});

test('identifiers and bracketed expressions are values, not axes', () => {
	const s1 = at('TRANS X=OFFSET_X10');
	assert.strictEqual(s1.translation.X, null);
	const s2 = at('TRANS X=$AA_IM[Y]');
	assert.strictEqual(s2.translation.X, null);
	assert.strictEqual(s2.translation.Y, 0);
});

test('G58/G59 inside labels and expressions are not commands', () => {
	assert.strictEqual(at('P1G58: G0 X20').touched, false);
	assert.strictEqual(at('G58_LOOP: G1 X20').touched, false);
	const s = at('TRANS X=PART1G58X20');
	// The X value is the (unknown) expression; no G58 command
	// invents a coarse offset of 20.
	assert.strictEqual(s.translation.X, null);
	assert.strictEqual(s.coarse.X, null);
});

test('identifiers ending in digits hide no axis letters', () => {
	const s = at('TRANS X=OFFSET1Y20');
	assert.strictEqual(s.translation.X, null);
	assert.strictEqual(s.translation.Y, 0);
	// A trailing decimal point still ends a numeric literal.
	const s2 = at('TRANS X10.Y20');
	assertVec(s2.translation, 10, 20, 0);
});

test('an unknown scale only poisons axes it contributes to', () => {
	const s = at('SCALE X=R1\nATRANS Y10');
	assertVec(s.translation, 0, 10, 0);
});

test('the no-frame report still honors G53 suppression', () => {
	const text = 'G54\nG53 G0 X0';
	const report = formatFrameReport(at(text), 2);
	assert.ok(report.includes('settable work offset as-is'));
	assert.ok(report.includes('suppressed for this block only'));
});

test('G58/G59 do not touch rotation, scaling or mirroring', () => {
	const text = ['G17 G54', 'TRANS X10', 'AROT RPL=30', 'G58 X99', 'G59 X1'].join('\n');
	const s = at(text);
	assertVec(s.translation, 100, 0, 0);
	assertRot(s, 0, 0, 30);
});

// --- The substituting-command trap --------------------------------------

test('ROT after TRANS deletes the translation (manual 2.12.2)', () => {
	const s = at('G17 G54\nTRANS X10 Y10\nROT Z30');
	assertVec(s.translation, 0, 0, 0);
	assertRot(s, 0, 0, 30);
});

test('SCALE after AROT deletes the rotation', () => {
	const s = at('G17 G54\nTRANS X10\nAROT RPL=30\nSCALE X2');
	assertVec(s.translation, 0, 0, 0);
	assertRot(s, 0, 0, 0);
	assertVec(s.scale, 2, 1, 1);
});

test('bare TRANS clears the whole programmable frame', () => {
	const s = at('G17 G54\nTRANS X10\nAROT RPL=30\nTRANS');
	assert.strictEqual(s.isIdentity, true);
});

// --- Rotation composition ------------------------------------------------

test('rotation composition: ROT Z90 then AROT X90', () => {
	const s = at('G17\nROT Z90\nAROT X90');
	// Rz90 · Rx90 expressed as RPY is (X90, Y0, Z90).
	assertRot(s, 90, 0, 90);
});

test('RPY round trip through matrix form', () => {
	const cases = [
		[0, 0, 0],
		[10, 20, 30],
		[-45, 10, 170],
		[0, 90, 0],
		[25, -90, 40],
		[180, 0, -180 + 1] // near the wrap-around, not exactly on it
	];
	for (const [x, y, z] of cases) {
		const m = _rpyToMatrix(x, y, z);
		const back = _matrixToRpy(m);
		const m2 = _rpyToMatrix(back.x, back.y, back.z);
		for (let i = 0; i < 9; i++) {
			assert.ok(Math.abs(m[i] - m2[i]) < 1e-9, `case ${x},${y},${z} index ${i}`);
		}
	}
});

test('ROT with several axes reports the same RPY angles', () => {
	assertRot(at('ROT X10 Y20 Z30'), 10, 20, 30);
});

test('RPL follows the active plane: G18 -> Y axis, G19 -> X axis', () => {
	assertRot(at('G18\nROT RPL=30'), 0, 30, 0);
	assertRot(at('G19\nROT RPL=30'), 30, 0, 0);
});

test('RPL without a plane selected in the file is unknown, not guessed', () => {
	const s = at('AROT RPL=30');
	assert.strictEqual(s.rotationKnown, false);
	assert.strictEqual(s.rotation, null);
});

// --- Scaling / mirroring arithmetic --------------------------------------

test('ASCALE multiplies the current factor', () => {
	assertVec(at('ASCALE X2\nASCALE X3').scale, 6, 1, 1);
});

test('AMIRROR toggles an axis off again', () => {
	const s = at('MIRROR X0\nAMIRROR X0');
	assert.strictEqual(s.mirror.X, false);
	assert.strictEqual(s.isIdentity, true);
});

test('ATRANS accumulates in the fine component', () => {
	const s = at('TRANS X10\nATRANS X5\nATRANS X5');
	assertVec(s.fine, 10, 0, 0);
	assertVec(s.translation, 20, 0, 0);
});

// --- Unresolvable values ---------------------------------------------------

test('expression values are unknown and stay unknown under ATRANS', () => {
	let s = at('TRANS X=R10 Y10');
	assert.strictEqual(s.translation.X, null);
	assert.strictEqual(s.translation.Y, 10);
	s = at('TRANS X=R10 Y10\nATRANS X5');
	assert.strictEqual(s.translation.X, null);
	// A substituting command with a literal resolves it again.
	s = at('TRANS X=R10 Y10\nTRANS X5');
	assert.strictEqual(s.translation.X, 5);
});

test('expression angle makes the rotation unknown until the next ROT', () => {
	let s = at('G17\nROT Z=R5');
	assert.strictEqual(s.rotationKnown, false);
	s = at('G17\nROT Z=R5\nAROT RPL=10');
	assert.strictEqual(s.rotationKnown, false);
	s = at('G17\nROT Z=R5\nROT Z10');
	assertRot(s, 0, 0, 10);
});

// --- Lexical robustness ------------------------------------------------------

test('comments and message strings do not program frames', () => {
	const s = at('G54\n; TRANS X99\nMSG("TRANS X88")\nTRANS X1 ; ROT Z45');
	assertVec(s.translation, 1, 0, 0);
	assertRot(s, 0, 0, 0);
});

test('frame commands are case-insensitive', () => {
	const s = at('g17 g54\ntrans x10 y20\narot rpl=15');
	assertVec(s.translation, 10, 20, 0);
	assertRot(s, 0, 0, 15);
});

test('compact values: negative, fractional, trailing dot', () => {
	const s = at('TRANS X-10.5 Y.25 Z3.');
	assertVec(s.translation, -10.5, 0.25, 3);
});

test('only blocks up to the cursor line are replayed', () => {
	const text = 'TRANS X10\nROT Z30\nTRANS X99';
	const firstLineEnd = text.indexOf('\n');
	const s = at(text, firstLineEnd - 1);
	assertVec(s.translation, 10, 0, 0);
	assertRot(s, 0, 0, 0);
	assert.strictEqual(s.history.length, 1);
});

// --- Suppression note ---------------------------------------------------------

test('G53 / SUPA on the cursor block are flagged', () => {
	const text = 'G54\nTRANS X10\nG53 G0 X0';
	assert.strictEqual(at(text).suppressedHere, true);
	const text2 = 'G54\nTRANS X10\nSUPA G0 X0';
	assert.strictEqual(at(text2).suppressedHere, true);
	const text3 = 'G54\nTRANS X10\nG0 X0';
	assert.strictEqual(at(text3).suppressedHere, false);
});

// --- frameCommandAt -------------------------------------------------------------

test('frameCommandAt finds frame words including G58/G59', () => {
	const text = 'N10 ATRANS X5\nN20 G58 X20';
	assert.strictEqual(frameCommandAt(text, text.indexOf('ATRANS') + 2).command, 'ATRANS');
	assert.strictEqual(frameCommandAt(text, text.indexOf('G58') + 1).command, 'G58');
	assert.strictEqual(frameCommandAt(text, text.indexOf('X5')), null);
	assert.strictEqual(frameCommandAt('G1 X10', 1), null);
});

// --- Formatting -------------------------------------------------------------------

test('formatFrameSummary: one line with offset, translation, rotation', () => {
	const s = at('G17 G54\nTRANS X55 Y35\nAROT RPL=45');
	assert.strictEqual(formatFrameSummary(s), 'G54 · Trans X55 Y35 · Rot Z45°');
});

test('formatFrameSummary: empty before any frame command, note after clearing', () => {
	assert.strictEqual(formatFrameSummary(at('G54\nG1 X10')), '');
	const cleared = at('G54\nTRANS X10\nMIRROR');
	assert.strictEqual(formatFrameSummary(cleared), 'G54 · programmable frame cleared');
});

test('formatFrameReport: history marks substituting commands', () => {
	const s = at('G17 G54\nTRANS X55 Y35\nAROT RPL=45');
	const report = formatFrameReport(s, 3);
	assert.ok(report.includes('Settable work offset: G54'));
	assert.ok(report.includes('Translation (total): X 55 · Y 35 · Z 0'));
	assert.ok(report.includes('Z 45°'));
	assert.ok(report.includes('TRANS, substituting'));
	assert.ok(report.includes('AROT, additive'));
});

test('history records kinds for G58/G59', () => {
	const s = at('TRANS X10\nG58 X20\nG59 X1');
	assert.deepStrictEqual(
		s.history.map((h) => h.kind),
		['absolute', 'coarse', 'fine']
	);
});
