'use strict';

// Tests for src/varstore.js (the variable store and expression
// evaluator) and src/materialize.js (running a program's variable
// layer and rewriting it to literals). The semantics follow the
// Job Planning manual, chapter 1 (§1.3 functions, §1.6 MINVAL /
// MAXVAL / BOUND, §1.7 operator priority, §1.8 conversions).

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createStore, evaluate, VarError } = require('../src/varstore');
const { materializeProgram } = require('../src/materialize');
const { buildTimeline } = require('../src/playback');

test('evaluator follows the manual priority (comparisons lowest)', () => {
	const s = createStore();
	assert.equal(evaluate(s, '2+3*4'), 14);
	assert.equal(evaluate(s, '(2+3)*4'), 20);
	assert.equal(evaluate(s, '1+2==3'), true);
	assert.equal(evaluate(s, '1+2==4'), false);
	assert.equal(evaluate(s, 'NOT (1==2)'), true);
	assert.equal(evaluate(s, '1<2 AND 2<3'), true);
	assert.equal(evaluate(s, '-3+5'), 2);
});

test('DIV / MOD are integer operations, / is real division', () => {
	const s = createStore();
	assert.equal(evaluate(s, '3/4'), 0.75); // manual §1.3 note
	assert.equal(evaluate(s, '7 DIV 2'), 3);
	assert.equal(evaluate(s, '7 MOD 2'), 1);
	assert.equal(evaluate(s, '3 MOD 4'), 3); // manual §1.3 example
	assert.equal(evaluate(s, '6 B_AND 3'), 2);
	assert.equal(evaluate(s, 'B_NOT 0'), -1);
});

test('arithmetic functions, angles in degrees', () => {
	const s = createStore();
	assert.equal(evaluate(s, 'SIN(90)'), 1);
	assert.ok(Math.abs(evaluate(s, 'COS(60)') - 0.5) < 1e-12);
	assert.ok(Math.abs(evaluate(s, 'ASIN(1)') - 90) < 1e-9);
	assert.ok(Math.abs(evaluate(s, 'ATAN2(1,1)') - 45) < 1e-9);
	assert.equal(evaluate(s, 'SQRT(POT(3)+POT(4))'), 5);
	assert.equal(evaluate(s, 'POT(7)'), 49);
	assert.equal(evaluate(s, 'TRUNC(2.9)'), 2);
	assert.equal(evaluate(s, 'ROUND(2.5)'), 3);
	assert.equal(evaluate(s, 'ABS(-4)'), 4);
	assert.equal(evaluate(s, 'MINVAL(3,7)'), 3);
	assert.equal(evaluate(s, 'MAXVAL(3,7)'), 7);
	assert.equal(evaluate(s, 'BOUND(0,10,5)'), 5);
	assert.equal(evaluate(s, 'BOUND(0,10,15)'), 0);
	assert.equal(evaluate(s, '10EX-2'), 0.1);
});

test('R parameters default to 0 and keep their values', () => {
	const s = createStore();
	assert.equal(evaluate(s, 'R5'), 0);
	s.set('R5', 12.5);
	assert.equal(evaluate(s, 'R5*2'), 25);
	assert.equal(evaluate(s, '$R5+1'), 13.5);
});

test('DEF types: INT assignment rounds (§1.8), BOOL from <> 0', () => {
	const s = createStore();
	s.define('N', 'INT');
	s.set('N', 2.4);
	assert.equal(s.get('N'), 2);
	s.set('N', 2.5);
	assert.equal(s.get('N'), 3);
	s.define('F', 'BOOL');
	s.set('F', 3);
	assert.equal(s.get('F'), true);
	s.set('F', 0);
	assert.equal(s.get('F'), false);
});

test('BOOL results convert to numbers on assignment (§1.8)', () => {
	const s = createStore();
	s.define('FLAG', 'BOOL');
	s.set('FLAG', 5 > 3);
	assert.equal(s.get('FLAG'), true);
	s.set('R7', evaluate(s, 'FLAG'));
	assert.equal(s.get('R7'), 1);
	s.define('N2', 'INT');
	s.set('N2', 1 < 0);
	assert.equal(s.get('N2'), 0);
});

test('arrays: define, index, out-of-range is an error', () => {
	const s = createStore();
	s.define('A', 'REAL', [3], [10, 20, 30]);
	assert.equal(evaluate(s, 'A[1]'), 20);
	s.set('A', 99, [2]);
	assert.equal(evaluate(s, 'A[2]'), 99);
	assert.throws(() => evaluate(s, 'A[3]'), VarError);
	assert.throws(() => evaluate(s, 'UNKNOWN+1'), VarError);
	assert.throws(() => evaluate(s, '$AA_IW'), VarError);
});

test('strings: literals and << concatenation', () => {
	const s = createStore();
	s.define('MSG', 'STRING');
	s.set('MSG', 'AB');
	assert.equal(evaluate(s, 'MSG<<"CD"'), 'ABCD');
	assert.equal(evaluate(s, 'MSG=="AB"'), true);
});

test('materialize: DEF + assignments + address substitution', () => {
	const program = [
		'DEF REAL RADIUS=10',
		'DEF INT COUNT',
		'COUNT=3',
		'R5=RADIUS*2',
		'G90 G94',
		'G0 X0 Y0 Z5',
		'G1 X=R5 F=COUNT*100',
		'G1 Y=RADIUS',
		'M30'
	].join('\n');
	const m = materializeProgram(program);
	assert.equal(m.definitions, 2);
	assert.equal(m.assignments, 2);
	assert.equal(m.substitutions, 3);
	assert.equal(m.unresolved.length, 0);
	assert.equal(m.variables.RADIUS, 10);
	assert.equal(m.variables.COUNT, 3);
	assert.equal(m.variables.R5, 20);
	const lines = m.text.split('\n');
	assert.equal(lines.length, 9, 'line count is preserved');
	assert.equal(lines[0], '');
	assert.equal(lines[6], 'G1 X=20 F=300');
	assert.equal(lines[7], 'G1 Y=10');
});

test('materialize: assignments mixed into a motion block', () => {
	const m = materializeProgram('DEF REAL D\nG1 X10 D=2.5\nG1 X=D');
	assert.equal(m.assignments, 1);
	assert.equal(m.text.split('\n')[1], 'G1 X10');
	assert.equal(m.text.split('\n')[2], 'G1 X=2.5');
});

test('materialize: arrays via SET and REP', () => {
	const m = materializeProgram(
		'DEF INT A[3]=SET(1,2,3)\nDEF REAL B[4]=REP(2.5,2)\nR1=A[0]+A[2]+B[1]'
	);
	assert.equal(m.unresolved.length, 0);
	assert.deepEqual(m.variables.A, [1, 2, 3]);
	assert.deepEqual(m.variables.B, [2.5, 2.5, 0, 0]);
	assert.equal(m.variables.R1, 6.5);
});

test('materialize: unresolvable lines pass through and are reported', () => {
	const program = 'G1 X=$AA_IW\nG1 X=FOO+1\nIF R1>0 GOTOF END\nG1 X10';
	const m = materializeProgram(program);
	assert.equal(m.unresolved.length, 2);
	assert.equal(m.unresolved[0].line, 0);
	const lines = m.text.split('\n');
	assert.equal(lines[0], 'G1 X=$AA_IW');
	assert.equal(lines[2], 'IF R1>0 GOTOF END');
	assert.equal(lines[3], 'G1 X10');
});

test('materialize: the manual INT_VAR example stays honest (G[8] is indirect)', () => {
	const program = 'DEF INT INT_VAR\nINT_VAR=2\nG[8]=INT_VAR G1 X0 Y0';
	const m = materializeProgram(program);
	assert.equal(m.variables.INT_VAR, 2);
	assert.equal(m.text.split('\n')[2], 'G[8]=INT_VAR G1 X0 Y0');
});

test('playback: variables join the timeline only when requested', () => {
	const program = [
		'DEF REAL LEN=20',
		'G90 G94',
		'G0 X0 Y0 Z10',
		'G1 X=LEN F600',
		'M30'
	].join('\n');
	const plain = buildTimeline(program);
	assert.equal(plain.materialization, null);
	assert.equal(plain.segments.length, 1, 'only the rapid move');
	const withVars = buildTimeline(program, { evaluateVariables: true });
	assert.equal(withVars.segments.length, 2);
	const feed = withVars.segments[1];
	assert.equal(feed.kind, 'feed');
	assert.equal(feed.to.X, 20);
	assert.ok(Math.abs(feed.secs - 2) < 1e-9);
	assert.equal(withVars.materialization.variables.LEN, 20);
	assert.equal(withVars.materialization.unresolved.length, 0);
});
