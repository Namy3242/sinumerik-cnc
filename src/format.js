'use strict';

// Conservative formatter for SINUMERIK programs.
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/format.test.js).
//
// A formatter for NC code must above all not change the program's
// meaning, so this one does exactly three things:
//
// 1. Word spacing: words glued together in compact blocks are
//    separated with a single space ("G1X10Y20" -> "G1 X10 Y20",
//    "N10G54" -> "N10 G54"), and runs of blanks/tabs between words
//    collapse to one space. A new word starts where a letter
//    follows a closing parenthesis or quote, or where it follows
//    the numeric value of a single-letter address (X10, G54) —
//    identifiers that contain digits (PART1LEN) are single words
//    and are never split.
//    Everything else stays glued: expressions ("X=R1+2"), cycle
//    calls with their argument lists ("CYCLE81(10,5,3)"), labels
//    ("N10:", "START:") and assignments are single atoms.
// 2. Comments: a ";" comment is written "; text" — one space
//    after the semicolon, and one space between code and comment.
//    The comment text itself is never touched.
// 3. Trailing whitespace is trimmed. Indentation, blank lines and
//    the file's line-ending style (LF or CRLF) are preserved.
//
// String contents are sacred: MSG texts and tool names keep their
// exact characters, including inner spaces and lowercase letters.
//
// Option: uppercase (default false) uppercases the code outside
// strings — address letters and keywords — for shops that write
// NC in uppercase. It never applies to strings or comments.
//
// Formatting is idempotent: formatting a formatted program changes
// nothing.

const isLetter = (ch) => /[A-Za-z]/.test(ch);
const isDigit = (ch) => /[0-9]/.test(ch);

// Keywords that may be glued directly onto an address value
// ("N10GOTOF ..."): a letter run equal to one of these still
// starts a new word after a single-letter address.
const ADDRESS_FOLLOW_KEYWORDS = new Set([
	'GOTO', 'GOTOF', 'GOTOB', 'GOTOC',
	'TRANS', 'ATRANS', 'ROT', 'AROT',
	'SCALE', 'ASCALE', 'MIRROR', 'AMIRROR'
]);

/**
 * Split a block (one line, comment already removed) into atoms.
 * Strings are consumed whole into the current atom.
 */
function splitAtoms(code) {
	const atoms = [];
	let current = '';
	const flush = () => {
		if (current !== '') {
			atoms.push(current);
			current = '';
		}
	};
	let i = 0;
	while (i < code.length) {
		const ch = code[i];
		if (ch === ' ' || ch === '\t') {
			flush();
			i++;
			continue;
		}
		if (ch === '"') {
			const close = code.indexOf('"', i + 1);
			const end = close === -1 ? code.length : close + 1;
			current += code.slice(i, end);
			i = end;
			continue;
		}
		if (isLetter(ch) && current !== '') {
			const last = current[current.length - 1];
			if (last === ')' || last === '"') {
				flush();
			} else if ((isDigit(last) || last === '.') &&
				/^[A-Za-z][+-]?[0-9.]*$/.test(current)) {
				// The atom so far is a single-letter address with
				// a numeric value (X10, G54, S2000). What follows
				// decides whether the value ends here: a lone
				// letter starts the next address (X10Y20) and a
				// known keyword may be glued on (N10GOTOF), but a
				// longer letter run means the digits belong to an
				// identifier — the label N1END, PART1LEN — which
				// is one word and is never split.
				let runEnd = i;
				while (runEnd < code.length && isLetter(code[runEnd])) {
					runEnd++;
				}
				const run = code.slice(i, runEnd);
				if (run.length === 1 ||
					ADDRESS_FOLLOW_KEYWORDS.has(run.toUpperCase())) {
					flush();
				}
			}
		}
		current += ch;
		i++;
	}
	flush();
	return atoms;
}

/**
 * Uppercase the parts of an atom that lie outside string literals.
 */
function uppercaseAtom(atom) {
	let out = '';
	let i = 0;
	while (i < atom.length) {
		if (atom[i] === '"') {
			const close = atom.indexOf('"', i + 1);
			const end = close === -1 ? atom.length : close + 1;
			out += atom.slice(i, end);
			i = end;
		} else {
			out += atom[i].toUpperCase();
			i++;
		}
	}
	return out;
}

/**
 * Find the ";" that starts a comment, skipping string contents.
 * Returns -1 when the line has no comment.
 */
function commentStart(line) {
	let i = 0;
	while (i < line.length) {
		if (line[i] === '"') {
			const close = line.indexOf('"', i + 1);
			i = close === -1 ? line.length : close + 1;
			continue;
		}
		if (line[i] === ';') {
			return i;
		}
		i++;
	}
	return -1;
}

/**
 * Format one line (without its line ending).
 */
function formatLine(line, options) {
	const indentMatch = /^[ \t]*/.exec(line);
	const indent = indentMatch ? indentMatch[0] : '';
	const body = line.slice(indent.length);
	if (body === '') {
		return '';
	}
	// Transfer-header directives (";$PATH=/_N_WKS_DIR") are
	// machine-readable destination metadata, not comments: the
	// loader expects the exact prefix, so the line is preserved
	// verbatim.
	if (body.startsWith(';$')) {
		return line;
	}
	const semi = commentStart(body);
	const codePart = semi === -1 ? body : body.slice(0, semi);
	const commentPart = semi === -1 ? null : body.slice(semi + 1);
	let atoms = splitAtoms(codePart.replace(/[ \t]+$/, ''));
	if (options.uppercase) {
		atoms = atoms.map(uppercaseAtom);
	}
	const code = atoms.join(' ');
	if (commentPart === null) {
		return indent + code;
	}
	const commentText = commentPart.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
	const comment = commentText === '' ? ';' : `; ${commentText}`;
	if (code === '') {
		return indent + comment;
	}
	return `${indent}${code} ${comment}`;
}

/**
 * Format a whole program. Options: { uppercase = false }.
 * Line endings: the first ending found in the input is used for
 * the whole output (LF when the input has none).
 */
function formatProgram(text, options) {
	const opts = options || {};
	const formatOptions = { uppercase: opts.uppercase === true };
	const source = String(text);
	const eolMatch = /\r\n|\n/.exec(source);
	const eol = eolMatch ? eolMatch[0] : '\n';
	const trailingEol = source.endsWith('\n');
	const lines = source.split(/\r\n|\n/);
	if (trailingEol) {
		lines.pop();
	}
	const formatted = lines.map((line) => formatLine(line, formatOptions));
	return formatted.join(eol) + (trailingEol ? eol : '');
}

module.exports = { formatProgram, formatLine, splitAtoms };
