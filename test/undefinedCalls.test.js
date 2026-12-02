'use strict';

// Unit tests for the undefined-subprogram check.
// Run with: node --test test/undefinedCalls.test.js

const test = require('node:test');
const assert = require('node:assert');
const {
	collectSubprogramCalls,
	collectExternNames,
	checkUndefinedSubprograms
} = require('../src/undefinedCalls');

const none = () => false;
const names = (issues) => issues.map((i) => i.name);

test('block-start call of an unknown subprogram is reported', () => {
	const issues = checkUndefinedSubprograms('G54\nFOO(3)\nM30', none);
	assert.deepStrictEqual(names(issues), ['FOO']);
	assert.ok(issues[0].message.includes('EXTERN'));
});

test('CALL and MCALL forms are call sites', () => {
	const text = 'CALL BAR\nMCALL BAZ(1)\nM30';
	assert.deepStrictEqual(names(checkUndefinedSubprograms(text, none)), ['BAR', 'BAZ']);
	assert.deepStrictEqual(
		collectSubprogramCalls(text).map((c) => c.via),
		['CALL', 'MCALL']
	);
});

test('a PROC definition in the same file resolves the call', () => {
	const text = 'FOO(3)\nPROC FOO(REAL X)\nRET';
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
});

test('name matching is case-insensitive, as on the control', () => {
	const text = 'foo(3)\nPROC FOO()\nRET';
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
});

test('the workspace resolver decides cross-file definitions', () => {
	const text = 'SHARED(1)\nMISSING(2)';
	const issues = checkUndefinedSubprograms(text, (upper) => upper === 'SHARED');
	assert.deepStrictEqual(names(issues), ['MISSING']);
});

test('EXTERN declares a name as externally defined', () => {
	const text = 'EXTERN VENDOR_SUB(REAL)\nVENDOR_SUB(5)\nCALL VENDOR_SUB';
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
	assert.deepStrictEqual([...collectExternNames(text)], ['VENDOR_SUB']);
});

test('standard cycles (CYCLE + digits) are never reported', () => {
	const text = 'CYCLE81(110, 100, 2, 80)\nCYCLE95(1,2)\nMCALL CYCLE84(1)';
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
});

test('named standard cycles from the dictionary are never reported', () => {
	const text = 'HOLES1(0,0,45,5,30,6)\nPOCKET3(100,0,2,-10)\nLONGHOLE(100,0,2,-5,,4)';
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
});

test('L<number> is a subprogram call by number', () => {
	assert.deepStrictEqual(names(checkUndefinedSubprograms('L10\nL20', none)), ['L10', 'L20']);
	// ... and it resolves when the like-named file exists (the
	// caller\'s resolver implements the file-name rule).
	assert.deepStrictEqual(
		checkUndefinedSubprograms('L10', (upper) => upper === 'L10'),
		[]
	);
});

test('block-start keywords and codes are not subprogram calls', () => {
	const text = [
		'G54',
		'G1 X10',
		'IF (R1>0) GOTOF SKIP',
		'ENDIF',
		'WHILE R1<3',
		'ENDWHILE',
		'MSG("HELLO")',
		'TRANS',
		'TRANS X10',
		'T1 M6',
		'M30',
		'SKIP:',
		'REPEAT SKIP P=2'
	].join('\n');
	assert.deepStrictEqual(collectSubprogramCalls(text), []);
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
});

test('built-in commands are not subprogram calls (manual)', () => {
	const text = [
		'DIAMON',
		'DIAMOF',
		'DIAM90',
		'TRAORI(1)',
		'TRAFOOF',
		'DISPLOF',
		'DISPLON',
		'SBLOF',
		'SBLON'
	].join('\n');
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
});

test('a program header line is not a call', () => {
	const text = '%_N_MAIN_MPF\nN10 FOO';
	assert.deepStrictEqual(
		names(checkUndefinedSubprograms(text, none)),
		['FOO']
	);
});

test('jump targets and assignments are not calls', () => {
	const text = 'GOTOF TARGET\nMYVAR=5\nTARGET:\nM30';
	assert.deepStrictEqual(checkUndefinedSubprograms(text, none), []);
});

test('comments and strings never produce calls', () => {
	const text = '; CALL GHOST\nMSG("CALL GHOST")\nREALCALL(1)';
	assert.deepStrictEqual(names(checkUndefinedSubprograms(text, none)), ['REALCALL']);
});

test('every call site of an unknown name is reported', () => {
	const text = 'FOO(1)\nFOO(2)';
	const issues = checkUndefinedSubprograms(text, none);
	assert.strictEqual(issues.length, 2);
	assert.ok(issues[0].start < issues[1].start);
});

test('the reported range covers exactly the called name', () => {
	const text = 'N10 FOO(3)';
	const [issue] = checkUndefinedSubprograms(text, none);
	assert.strictEqual(text.slice(issue.start, issue.end), 'FOO');
});

test('a name after PROC is a definition, not a call', () => {
	assert.deepStrictEqual(collectSubprogramCalls('PROC ONLYDEF(REAL X)'), []);
});

test('block number before the name still counts as a call', () => {
	assert.deepStrictEqual(
		names(checkUndefinedSubprograms('N100 MYPROG', none)),
		['MYPROG']
	);
});
