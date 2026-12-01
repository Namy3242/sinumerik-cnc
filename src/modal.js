'use strict';

// Modal G-code state tracking for SINUMERIK programs.
//
// This module deliberately has no VS Code API dependency so it can be
// unit-tested with plain node (see test/modal.test.js). All positions
// are character offsets into the original document text.
//
// The tracker answers "which modal codes has this file selected so
// far?" by scanning the program text. It deliberately does NOT know
// the state at the start of the file: the power-on defaults come from
// machine data ($MC_GCODE_RESET_VALUES) and differ per machine, so
// groups the file never sets are reported as unknown, never guessed.

const { stripComments } = require('./parser');
const { lookupGCode } = require('./gcodes');
const { lookupMCode } = require('./mcodes');

// Display order of the group-3 frame components.
const FRAME_COMPONENT_ORDER = ['translation', 'rotation', 'scaling', 'mirroring'];

/**
 * Return a copy of `text` in which the contents of double-quoted
 * strings are replaced by spaces. Same length as the input, so
 * offsets stay valid.
 */
function blankStrings(text) {
	const chars = text.split('');
	let inString = false;
	for (let i = 0; i < chars.length; i++) {
		const ch = chars[i];
		if (ch === '\n') {
			inString = false;
			continue;
		}
		if (inString) {
			chars[i] = ' ';
			if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			chars[i] = ' ';
		}
	}
	return chars.join('');
}

/**
 * Split program text into word tokens. A token is a run of letters
 * plus, for the letters G and M, the digits that follow them (so
 * "G54" and "M3" are single tokens and the compact block
 * "G54G90G1X10" still tokenizes into G54 / G90 / G1 / X10). Words
 * of several letters (TRANS, MCALL, MSG, ...) never absorb digits.
 * Comments and string contents never produce tokens. Each token is
 * { word, start, end, entry, mEntry } where `entry` is the
 * dictionary entry from src/gcodes.js (or null) and `mEntry` the
 * one from src/mcodes.js (or null).
 */
function tokenize(text) {
	const code = blankStrings(stripComments(text));
	const tokens = [];
	let i = 0;
	while (i < code.length) {
		const ch = code[i];
		if (!/[A-Za-z]/.test(ch)) {
			i++;
			continue;
		}
		let j = i;
		while (j < code.length && /[A-Za-z]/.test(code[j])) {
			j++;
		}
		const letters = code.slice(i, j).toUpperCase();
		let word = letters;
		let end = j;
		if (letters === 'G' || letters === 'M') {
			let k = j;
			while (k < code.length && /[0-9]/.test(code[k])) {
				k++;
			}
			if (k > j) {
				word = `${letters}${code.slice(j, k)}`;
				end = k;
			}
		}
		// A G/M word that directly follows a letter or an underscore
		// is the tail of a longer identifier (PART_M3, MY_G54), not
		// an address: it gets no dictionary entry. (A digit before
		// it is fine — compact blocks like M3M8 rely on that.)
		const fragment = i > 0 && /[A-Za-z_]/.test(code[i - 1]);
		tokens.push({
			word,
			start: i,
			end,
			entry: fragment ? null : lookupGCode(word),
			mEntry: fragment ? null : lookupMCode(word)
		});
		i = end;
	}
	return tokens;
}

/**
 * Replace every DEFINE statement line with blanks (same length, so
 * offsets stay valid). A DEFINE only declares a macro; the words
 * in its body are not executed, so they must not contribute to the
 * modal or spindle/coolant state. (Hover on those words is
 * unaffected — this is applied by the state trackers only.)
 */
function blankDefineLines(text) {
	return text
		.split('\n')
		.map((line) =>
			/^[ \t]*(N[0-9]+[ \t]+)?DEFINE\b/i.test(line)
				? ' '.repeat(line.length)
				: line
		)
		.join('\n');
}

/**
 * The modal state established by `text` up to (not including)
 * `offset`: for every modal G group, the code most recently selected
 * in the scanned range. Returns an array of { group, code } ordered
 * by group number. Group 3 (programmable frame) may appear several
 * times, once per frame component, because frame commands of
 * different components combine. Non-modal codes (G4, G53, SUPA, ...)
 * never appear: they do not change the modal state. Groups the
 * scanned text never sets are absent from the result.
 */
function modalStateAt(text, offset) {
	const limit = Math.max(0, Math.min(offset, text.length));
	const tokens = tokenize(blankDefineLines(text.slice(0, limit)));
	const single = new Map(); // group -> code
	const frames = new Map(); // component -> code
	for (const token of tokens) {
		const entry = token.entry;
		if (!entry || !entry.modal) {
			continue;
		}
		if (entry.group === 3) {
			frames.set(entry.component, entry.code);
		} else {
			single.set(entry.group, entry.code);
		}
	}
	const byGroup = new Map();
	for (const [group, code] of single) {
		byGroup.set(group, [code]);
	}
	if (frames.size > 0) {
		byGroup.set(
			3,
			FRAME_COMPONENT_ORDER.filter((c) => frames.has(c)).map((c) => frames.get(c))
		);
	}
	return [...byGroup.keys()]
		.sort((a, b) => a - b)
		.flatMap((group) => byGroup.get(group).map((code) => ({ group, code })));
}

/**
 * One-line summary of a modal state, e.g. "G1 | G17 | G54 | G90".
 * Returns '' for an empty state.
 */
function formatModalState(state) {
	return state.map((s) => s.code).join(' | ');
}

/**
 * The dictionary entry for the code token at `offset`, or null when
 * the offset is not on a known code. Returns
 * { entry, start, end } with the token's range.
 */
function gcodeAtOffset(text, offset) {
	for (const token of tokenize(text)) {
		if (offset >= token.start && offset < token.end && token.entry) {
			return { entry: token.entry, start: token.start, end: token.end };
		}
	}
	return null;
}

/**
 * The M-function entry for the token at `offset`, or null when the
 * offset is not on a known M function. Returns
 * { entry, start, end } with the token's range.
 */
function mcodeAtOffset(text, offset) {
	for (const token of tokenize(text)) {
		if (offset >= token.start && offset < token.end && token.mEntry) {
			return { entry: token.mEntry, start: token.start, end: token.end };
		}
	}
	return null;
}

// Display order of the M-state components.
const M_STATE_ORDER = ['spindle', 'coolant'];

/**
 * The spindle and coolant state established by `text` up to (not
 * including) `offset`: the M function that most recently set each
 * component, as [{ kind, code }] in display order ('spindle'
 * before 'coolant'). Components the scanned text never sets are
 * absent — like the G tracker, this module does not guess power-on
 * defaults. M functions that set neither component (M0, M6, ...)
 * never appear.
 */
function mStateAt(text, offset) {
	const limit = Math.max(0, Math.min(offset, text.length));
	const tokens = tokenize(blankDefineLines(text.slice(0, limit)));
	const latest = new Map(); // kind -> code
	for (const token of tokens) {
		const entry = token.mEntry;
		if (!entry) {
			continue;
		}
		if (entry.spindle) {
			latest.set('spindle', entry.spindle);
		}
		if (entry.coolant) {
			latest.set('coolant', entry.coolant);
		}
	}
	return M_STATE_ORDER
		.filter((kind) => latest.has(kind))
		.map((kind) => ({ kind, code: latest.get(kind) }));
}

/**
 * One-line summary of an M state, e.g. "Spindle M3 · Coolant M8".
 * Returns '' for an empty state.
 */
function formatMState(state) {
	const label = { spindle: 'Spindle', coolant: 'Coolant' };
	return state.map((s) => `${label[s.kind]} ${s.code}`).join(' · ');
}

module.exports = {
	tokenize,
	modalStateAt,
	formatModalState,
	gcodeAtOffset,
	mcodeAtOffset,
	mStateAt,
	formatMState
};
