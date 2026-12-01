'use strict';

// Integrity tests for the cycle dictionary. The parameter lists
// themselves are verified against the manual (SINUMERIK ONE
// "NC Programming", 06/2019, section 3.23) when they are entered;
// these tests guard the data against editing accidents.
// Run with: node --test test/cycles.test.js

const test = require('node:test');
const assert = require('node:assert');
const { CYCLES } = require('../src/cycles');

test('every cycle has a non-empty parameter list', () => {
	for (const [name, params] of Object.entries(CYCLES)) {
		assert.ok(Array.isArray(params) && params.length >= 2, name);
		for (const param of params) {
			assert.match(param, /^[A-Za-z_][A-Za-z0-9_]*$/, `${name}: ${param}`);
		}
	}
});

test('no parameter name repeats within one cycle', () => {
	for (const [name, params] of Object.entries(CYCLES)) {
		assert.strictEqual(new Set(params).size, params.length, name);
	}
});

test('the dictionary covers all technology groups of the manual', () => {
	const names = Object.keys(CYCLES);
	// Drilling and tapping
	for (const n of ['CYCLE78', 'CYCLE81', 'CYCLE82', 'CYCLE83', 'CYCLE830', 'CYCLE84', 'CYCLE840', 'CYCLE85', 'CYCLE86']) {
		assert.ok(names.includes(n), n);
	}
	// Position patterns
	for (const n of ['CYCLE801', 'CYCLE802', 'HOLES1', 'HOLES2']) {
		assert.ok(names.includes(n), n);
	}
	// Milling
	for (const n of ['CYCLE60', 'CYCLE61', 'CYCLE70', 'CYCLE72', 'CYCLE76', 'CYCLE77', 'CYCLE79', 'CYCLE800', 'CYCLE832', 'CYCLE899', 'POCKET3', 'POCKET4', 'SLOT1', 'SLOT2', 'LONGHOLE']) {
		assert.ok(names.includes(n), n);
	}
	// Turning
	for (const n of ['CYCLE62', 'CYCLE63', 'CYCLE64', 'CYCLE92', 'CYCLE95', 'CYCLE98', 'CYCLE99', 'CYCLE930', 'CYCLE940', 'CYCLE951', 'CYCLE952']) {
		assert.ok(names.includes(n), n);
	}
	// Grinding
	for (const n of ['CYCLE435', 'CYCLE495', 'CYCLE4071', 'CYCLE4072', 'CYCLE4073', 'CYCLE4074', 'CYCLE4075', 'CYCLE4077', 'CYCLE4078', 'CYCLE4079']) {
		assert.ok(names.includes(n), n);
	}
	assert.strictEqual(names.length, 49);
});
