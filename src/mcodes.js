'use strict';

// Dictionary of the predefined SINUMERIK M functions, for hover
// information and the spindle/coolant state tracker (see
// src/modal.js).
//
// The titles are the meanings of the "Predefined M functions" table
// in the official Siemens programming manual (SINUMERIK ONE
// "NC Programming", 06/2019, section 2.13.1). Do not add a code from
// memory: check the manual first, then append the entry.
//
// The manual is explicit that all M numbers outside the predefined
// list are assigned by the machine manufacturer, so unknown numbers
// (M100, M789, ...) are never guessed here.
//
// Coolant is the one deliberate exception: M7/M8/M9 are not in the
// predefined table, but the manual's own examples use M7 and M8 for
// "coolant on" and M9 for "coolant off" throughout (e.g. the macro
// examples "DEFINE M13 AS M3 M7 — coolant on" and "DEFINE M15 AS
// M5 M9 — coolant off" in the language-elements chapter, and
// "M3 M8" / "M5 M9" in the worked examples). They are therefore
// listed as the conventional assignment and flagged
// `conventional: true`, so the hover can say exactly that.
//
// Entry fields:
//   desc       Short meaning of the function.
//   spindle    When present, this function sets the spindle state;
//              the value is the state it selects ('M3', 'M4', 'M5'
//              or 'M70').
//   coolant    When present, this function sets the coolant state;
//              the value is the function itself ('M7', 'M8', 'M9').
//   conventional  True for the coolant functions above: widespread
//              convention (and the manual's examples), but formally
//              machine-manufacturer defined.
const MCODES = {
	M0: { desc: 'Programmed stop' },
	M1: { desc: 'Optional stop' },
	M2: { desc: 'End of program, main program (as M30)' },
	M3: { desc: 'Spindle clockwise', spindle: 'M3' },
	M4: { desc: 'Spindle counter-clockwise', spindle: 'M4' },
	M5: { desc: 'Spindle stop', spindle: 'M5' },
	M6: { desc: 'Tool change (default setting)' },
	M7: { desc: 'Coolant on', coolant: 'M7', conventional: true },
	M8: { desc: 'Coolant on', coolant: 'M8', conventional: true },
	M9: { desc: 'Coolant off', coolant: 'M9', conventional: true },
	M17: { desc: 'End of subprogram' },
	M19: { desc: 'Spindle positioning' },
	M30: { desc: 'End of program, main program (as M2)' },
	M40: { desc: 'Automatic gear change' },
	M41: { desc: 'Gear stage 1' },
	M42: { desc: 'Gear stage 2' },
	M43: { desc: 'Gear stage 3' },
	M44: { desc: 'Gear stage 4' },
	M45: { desc: 'Gear stage 5' },
	M70: { desc: 'Spindle is switched to axis mode', spindle: 'M70' }
};

/**
 * The dictionary entry for an M word ("M3", "M03", "m30"), or null
 * when the word is not a known M function. Leading zeros are
 * normalized, as in lookupGCode. The returned entry carries its
 * canonical `code` ("M3").
 */
function lookupMCode(word) {
	if (!word) {
		return null;
	}
	const mMatch = /^M(\d+)$/.exec(String(word).toUpperCase());
	if (!mMatch) {
		return null;
	}
	const code = `M${parseInt(mMatch[1], 10)}`;
	if (Object.prototype.hasOwnProperty.call(MCODES, code)) {
		return { code, ...MCODES[code] };
	}
	return null;
}

module.exports = { MCODES, lookupMCode };
