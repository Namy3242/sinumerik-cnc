'use strict';

// Unit tests for the NC variable dictionary and hover lookup.
// Run with: node --test test/variables.test.js
//
// The expected values are taken from the Siemens "SINUMERIK 840D sl
// NC Variables" list manual (06/2019, A5E40870419B AC), the source
// the dictionary in src/variables-data.js was extracted from.

const test = require('node:test');
const assert = require('node:assert');
const { VARIABLES, lookupVariable, variableAtOffset } = require('../src/variables');

test('the dictionary covers the manual variables', () => {
	assert.strictEqual(Object.keys(VARIABLES).length, 1851);
	// A WCS axis setpoint variable (channel, SEGA block).
	assert.strictEqual(
		VARIABLES.$AA_IW_CORR.short,
		'WCS setpoint value including override components'
	);
	assert.strictEqual(VARIABLES.$AA_IW_CORR.type, 'DOUBLE');
	assert.strictEqual(VARIABLES.$AA_IW_CORR.access, 'Read only');
	// The active tool radius (channel, S block).
	assert.strictEqual(VARIABLES.$P_TOOLR.short, 'Active tool radius');
	// A settable frame component is writable from the program.
	assert.strictEqual(VARIABLES.$P_UIFR.access, 'Read / write');
});

test('machine data entries carry their MD number', () => {
	assert.strictEqual(VARIABLES.$MN_INDEX_AX_POS_TAB_1.md, 'MD 10910');
	assert.strictEqual(VARIABLES.$MN_INDEX_AX_POS_TAB_1.type, 'DOUBLE');
	assert.strictEqual(VARIABLES.$MC_GCODE_RESET_VALUES.md, 'MD 20150');
});

test('lookup normalizes case, index and the leading $', () => {
	assert.strictEqual(lookupVariable('$aa_iw_corr').name, '$AA_IW_CORR');
	assert.strictEqual(lookupVariable('$P_UIFR[1]').name, '$P_UIFR');
	assert.strictEqual(lookupVariable('P_TOOLR').name, '$P_TOOLR');
	assert.strictEqual(lookupVariable('$P_TOOLR').short, 'Active tool radius');
});

test('names the manual does not list are not guessed', () => {
	assert.strictEqual(lookupVariable('$MY_USER_VAR'), null);
	assert.strictEqual(lookupVariable('$R0'), null);
	// The cutting-edge data $TC_DP.. is only referenced by this
	// manual; its entries live in the tool management manual, so
	// there is deliberately no entry yet.
	assert.strictEqual(lookupVariable('$TC_DP3'), null);
	assert.strictEqual(lookupVariable(''), null);
	assert.strictEqual(lookupVariable(null), null);
});

test('variableAtOffset finds the variable and its name range', () => {
	const text = 'N10 R1=$AA_IW[X1]+$P_TOOLR';
	const iw = variableAtOffset(text, text.indexOf('$AA_IW') + 2);
	assert.strictEqual(iw.entry.name, '$AA_IW');
	assert.strictEqual(text.slice(iw.start, iw.end), '$AA_IW');
	const tr = variableAtOffset(text, text.indexOf('$P_TOOLR') + 3);
	assert.strictEqual(tr.entry.name, '$P_TOOLR');
	assert.strictEqual(tr.entry.short, 'Active tool radius');
});

test('variableAtOffset is case-insensitive and skips unknown names', () => {
	const text = 'N10 R1=$aa_iw+$my_var';
	const hit = variableAtOffset(text, text.indexOf('$aa_iw') + 2);
	assert.strictEqual(hit.entry.name, '$AA_IW');
	assert.strictEqual(variableAtOffset(text, text.indexOf('$my_var') + 2), null);
	assert.strictEqual(variableAtOffset(text, 0), null);
});

test('variables in comments and strings never match', () => {
	const comment = 'N10 G1 X10 ; setpoint was $AA_IW';
	assert.strictEqual(
		variableAtOffset(comment, comment.indexOf('$AA_IW') + 2),
		null
	);
	const msg = 'N10 MSG("$AA_IW")';
	assert.strictEqual(variableAtOffset(msg, msg.indexOf('$AA_IW') + 2), null);
});

test('no dictionary key carries punctuation from the manual layout', () => {
	for (const key of Object.keys(VARIABLES)) {
		assert.match(key, /^\$[A-Z0-9_x]+$/, key);
	}
	// The headword wraps as "$MN_MM_NUM_TOOL_ADAPT-" / "ER, ...":
	// the comma of the variant list is not part of the name.
	assert.ok(VARIABLES.$MN_MM_NUM_TOOL_ADAPTER);
	assert.strictEqual(
		lookupVariable('$MN_MM_NUM_TOOL_ADAPTER').short,
		'Max. No. avail. tool adapt. data sets'
	);
});

test('descriptions and units come from the complete manual entries', () => {
	for (const [key, e] of Object.entries(VARIABLES)) {
		assert.ok(!/TYPE_/.test(e.short || ''), key);
		assert.ok(!/TYPE_/.test(e.desc || ''), key);
	}
	// Page-broken entry: description on one page, units row on
	// the next — both halves are recovered.
	assert.strictEqual(
		VARIABLES.$AA_DTEW.short,
		'Axial distance to the end of block in the WCS'
	);
	assert.strictEqual(
		VARIABLES.$AA_DTEW.unit,
		'mm, inch, degree, user defined'
	);
	// A machine-data variable whose listing carries a units row
	// but no prose: the unit is a field, not the description.
	assert.strictEqual(VARIABLES.$MA_POSITIONING_TIME.unit, 's, user defined');
	assert.strictEqual(VARIABLES.$MA_POSITIONING_TIME.short, undefined);
	// A value-table variable: the first listing's description
	// wins over the enumeration continuations.
	assert.strictEqual(
		VARIABLES.$AN_LANGUAGE_ON_HMI.short,
		'Current language set on HMI'
	);
});

test('a variable used as a cycle argument is found at its offset', () => {
	const text = 'CYCLE81($P_TOOLR, 0, 2, -10)';
	const hit = variableAtOffset(text, text.indexOf('$P_TOOLR') + 2);
	assert.ok(hit);
	assert.strictEqual(hit.entry.name, '$P_TOOLR');
	assert.strictEqual(hit.entry.short, 'Active tool radius');
});
