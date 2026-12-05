'use strict';

// Lookup and hover support for the SINUMERIK NC variables of
// src/variables-data.js (system variables $AA_..., $P_..., $TC_...,
// machine and setting data $MN_/$MC_/$MA_/$SC_/$SA_..., ...).
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/variables.test.js).
//
// The dictionary is extracted from the official Siemens list
// manual for the 840D sl (see the header of variables-data.js for
// the exact source). Names the manual does not list — user
// variables, R parameters ($R0, ...), machine-specific additions —
// are never guessed here: lookup returns null for them.

const { VARIABLES } = require('./variables-data');
const { stripComments, stringSpans } = require('./parser');

/**
 * The dictionary entry for a variable name ("$AA_IW", "$aa_iw[2]",
 * "P_TOOLR"), or null when the manual does not list it. Case and a
 * trailing index are normalized away; a leading '$' is optional.
 * The returned entry carries its canonical `name`.
 */
function lookupVariable(word) {
	if (!word) {
		return null;
	}
	let name = String(word).toUpperCase().split('[')[0].trim();
	if (!name.startsWith('$')) {
		name = `$${name}`;
	}
	if (Object.prototype.hasOwnProperty.call(VARIABLES, name)) {
		return { name, ...VARIABLES[name] };
	}
	return null;
}

/**
 * Return a copy of `text` in which the contents of double-quoted
 * strings are replaced by spaces. Same length as the input, so
 * offsets stay valid.
 */
function blankStrings(text) {
	const chars = text.split('');
	for (const [start, end] of stringSpans(text)) {
		for (let i = start; i < end; i++) {
			if (chars[i] !== '\n') {
				chars[i] = ' ';
			}
		}
	}
	return chars.join('');
}

/**
 * The dictionary entry for the variable at `offset`, or null when
 * the offset is not on a listed variable. Returns
 * { entry, start, end } with the name's range (an index in brackets
 * after the name is not part of the range). Variables inside
 * comments and strings never match.
 */
function variableAtOffset(text, offset) {
	const code = blankStrings(stripComments(text));
	const re = /\$[A-Za-z][A-Za-z0-9_]*/g;
	let m;
	while ((m = re.exec(code)) !== null) {
		const start = m.index;
		const end = start + m[0].length;
		if (offset < start) {
			break;
		}
		if (offset >= start && offset < end) {
			const entry = lookupVariable(m[0]);
			if (entry) {
				return { entry, start, end };
			}
		}
	}
	return null;
}

module.exports = { VARIABLES, lookupVariable, variableAtOffset };
