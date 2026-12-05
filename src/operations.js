'use strict';

// Lookup and hover support for the SINUMERIK NC language elements
// (operations) of src/operations-data.js: arithmetic and string
// functions (SIN, SPRINT, STRLEN, ...), program control (WHILE,
// REPEAT, CASE, ...), synchronized actions (WHEN, WHENEVER, ...),
// definitions (DEF, REDEF, DEFINE, ...) and the other keywords of
// the programming language.
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/operations.test.js).
//
// The dictionary is extracted from the official Siemens "Job
// Planning" programming manual, section 17.1 "Operations" (see the
// header of operations-data.js for the exact source). Words the
// table does not list — user subprogram names, DEF variables —
// are never guessed here: lookup returns null for them. The hover
// provider asks the dedicated dictionaries first (cycles, frames,
// G codes, M functions), so an operation entry only surfaces for
// words those dictionaries do not cover.

const { OPERATIONS, OPERATION_ALIASES } = require('./operations-data');
const { stripComments, stringSpans } = require('./parser');

/**
 * The dictionary entry for an operation name ("SIN", "whenever"),
 * or null when the manual's table does not list it. Case is
 * normalized away, and an alternate written form the table
 * names (the 828D's _TCA) resolves to its entry. The returned
 * entry carries its canonical `name`.
 */
function lookupOperation(word) {
	if (!word) {
		return null;
	}
	let name = String(word).toUpperCase().trim();
	if (OPERATION_ALIASES &&
		Object.prototype.hasOwnProperty.call(OPERATION_ALIASES, name)) {
		name = OPERATION_ALIASES[name];
	}
	if (Object.prototype.hasOwnProperty.call(OPERATIONS, name)) {
		return { name, ...OPERATIONS[name] };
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
 * Names that are NC language elements only in assignment form:
 * the orientation components A2..A5 / B2..B5 / C2..C5 and the
 * intermediate-point coordinates I1 / J1 / K1 are programmed as
 * "A2=..." / "I1=...". The same token without "=" is an address
 * with a value (the A axis at 2 degrees, the I center offset
 * 1.5), and the dictionary description would misdescribe it.
 * D0 is deliberately not in this set: a bare D0 is itself the
 * operation the table describes.
 */
const ASSIGNMENT_FORM_RE = /^(?:[ABC][2-5]|[IJK]1)$/;

/**
 * The dictionary entry for the operation at `offset`, or null when
 * the offset is not on a listed operation. Returns
 * { entry, start, end } with the word's range. Words inside
 * comments and strings never match, and neither does the name
 * part of a system variable ($AA_IW and the like).
 */
function operationAtOffset(text, offset) {
	const code = blankStrings(stripComments(text));
	const re = /[A-Za-z_][A-Za-z0-9_]*/g;
	let m;
	while ((m = re.exec(code)) !== null) {
		const start = m.index;
		const end = start + m[0].length;
		if (offset < start) {
			break;
		}
		if (offset >= start && offset < end) {
			if (start > 0 && code[start - 1] === '$') {
				return null;
			}
			const entry = lookupOperation(m[0]);
			if (entry) {
				if (ASSIGNMENT_FORM_RE.test(entry.name)) {
					// Only an assignment ("I1=15") is the
					// language element; a bare token is an
					// address with a value. The lookahead
					// reads the original text, so a comment
					// between the word and "=" also rejects.
					let j = end;
					while (text[j] === ' ' || text[j] === '\t') {
						j++;
					}
					if (text[j] !== '=') {
						return null;
					}
				}
				return { entry, start, end };
			}
		}
	}
	return null;
}

module.exports = { OPERATIONS, OPERATION_ALIASES, lookupOperation, operationAtOffset };
