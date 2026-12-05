'use strict';

// Tests for GUD definition-file loading (src/materialize.js
// loadDefinitions) and its use from programs and the playback
// timeline. The definition syntax follows the Job Planning
// manual §1.1.5 examples (DEF NCK / DEF CHAN with attributes).

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { loadDefinitions, materializeProgram } = require('../src/materialize');
const { buildTimeline } = require('../src/playback');

const SGUD = [
	'%_N_SGUD_DEF',
	'; Siemens GUD',
	'DEF NCK REAL PHU 13 LLI 10 APWP 3 APRP 3 ZEIT_1=12, ZEIT_2=45',
	'DEF NCK APWP 3 APRP 3 APWB 0 APRB 2 STRING[5] GUD_NAME = "COUNT"',
	'DEF NCK INT FELD[3]=SET(1,2,3)',
	'M17'
].join('\n');

const UGUD = [
	'%_N_UGUD_DEF',
	'DEF CHAN REAL PHU 24 LLI 0 ULI 10 STROM_1, STROM_2',
	'DEF CHAN REAL WEG=25.5',
	'REDEF STROM_1 PHU 30',
	'M17'
].join('\n');

test('loadDefinitions reads scopes, attributes and initial values', () => {
	const { store, defined, redefinitions, diagnostics } =
		loadDefinitions([{ name: '_N_SGUD_DEF', text: SGUD }, { name: '_N_UGUD_DEF', text: UGUD }]);
	assert.equal(diagnostics.length, 0);
	assert.equal(defined, 7);
	assert.equal(redefinitions, 1);
	assert.equal(store.get('ZEIT_1'), 12);
	assert.equal(store.get('ZEIT_2'), 45);
	assert.equal(store.get('GUD_NAME'), 'COUNT');
	assert.deepEqual(store.snapshot().FELD, [1, 2, 3]);
	assert.equal(store.get('STROM_1'), 0);
	assert.equal(store.get('WEG'), 25.5);
});

test('a program resolves GUD variables through the loaded store', () => {
	const { store } = loadDefinitions([SGUD, UGUD]);
	const m = materializeProgram('G90 G94\nG0 X0\nG1 X=WEG F=ZEIT_1*10', { store });
	assert.equal(m.unresolved.length, 0);
	assert.equal(m.text.split('\n')[2], 'G1 X=25.5 F=120');
});

test('definitions can be passed as texts; duplicates are diagnosed, first wins', () => {
	const a = 'DEF CHAN REAL DUP=1';
	const b = 'DEF CHAN REAL DUP=2\nDEF CHAN REAL OTHER=3';
	const { store, diagnostics } = loadDefinitions([
		{ name: 'A_DEF', text: a },
		{ name: 'B_DEF', text: b }
	]);
	assert.equal(diagnostics.length, 1);
	assert.equal(diagnostics[0].file, 'B_DEF');
	assert.equal(store.get('DUP'), 1, 'the first definition is kept');
	assert.equal(store.get('OTHER'), 3, 'the rest of the file still loads');
});

test('a broken DEF line is a diagnostic, not a failure', () => {
	const bad = 'DEF CHAN REAL OK=1\nDEF NCK FROB X\nDEF CHAN REAL OK2=2';
	const { store, diagnostics } = loadDefinitions([{ name: 'BAD_DEF', text: bad }]);
	assert.equal(diagnostics.length, 1);
	assert.equal(diagnostics[0].line, 1);
	assert.equal(store.get('OK'), 1);
	assert.equal(store.get('OK2'), 2);
});

test('playback: GUD variables join the timeline via definitions', () => {
	const program = 'G90 G94\nG0 X0 Y0 Z10\nG1 X=WEG F600\nM30';
	const tl = buildTimeline(program, {
		evaluateVariables: true,
		definitions: [{ name: '_N_UGUD_DEF', text: UGUD }]
	});
	assert.equal(tl.segments.length, 2);
	assert.equal(tl.segments[1].to.X, 25.5);
	assert.equal(tl.materialization.definitionReport.defined, 3);
	assert.equal(tl.materialization.definitionReport.diagnostics.length, 0);
});
