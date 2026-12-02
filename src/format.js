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
//    and are never split. Label definitions are collected from
//    the whole document first and protected wherever they start
//    a word, and the operand of a jump (GOTOF/GOTOB/GOTO/GOTOC)
//    or REPEAT is always one word, so labels such as N1A keep
//    their spelling.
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

// Keywords whose next word is a jump target or label name. That
// word is an identifier, never a sequence of addresses, so it is
// consumed whole: "GOTOB N1A" must not become "GOTOB N1 A".
const JUMP_WORDS = new Set(['GOTO', 'GOTOF', 'GOTOB', 'GOTOC', 'REPEAT']);

const isWordChar = (ch) => /[A-Za-z0-9_]/.test(ch);

/**
 * Split a block (one line, comment already removed) into atoms.
 * Strings are consumed whole into the current atom.
 *
 * `protectedNames` (optional) lists the label names defined in
 * the document (uppercase, longest first): wherever one of them
 * starts an atom it is consumed whole, so a label definition
 * ("N1A:") and its uses keep their exact spelling.
 */
function splitAtoms(code, protectedNames) {
	const atoms = [];
	let current = '';
	let protectOperand = false;
	const flush = () => {
		if (current !== '') {
			atoms.push(current);
			protectOperand = JUMP_WORDS.has(current.toUpperCase());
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
		if (current === '' && protectOperand) {
			protectOperand = false;
			if (isWordChar(ch)) {
				// The jump target / label operand: one identifier,
				// consumed without any address splitting.
				let end = i;
				while (end < code.length && isWordChar(code[end])) {
					end++;
				}
				current = code.slice(i, end);
				i = end;
				continue;
			}
		}
		if (current === '' && protectedNames) {
			let consumed = false;
			for (const name of protectedNames) {
				if (code.slice(i, i + name.length).toUpperCase() !== name) {
					continue;
				}
				const after = code[i + name.length];
				if (after !== undefined && isWordChar(after)) {
					continue;
				}
				current = code.slice(i, i + name.length);
				i += name.length;
				consumed = true;
				break;
			}
			if (consumed) {
				continue;
			}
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
				// letter followed by a value starts the next
				// address (X10Y20), and a known keyword may be
				// glued on (N10GOTOF). Anything else — a longer
				// letter run (the label N1END, PART1LEN), or a
				// lone letter with no value after it (the label
				// N1A) — means the digits belong to an identifier,
				// which is one word and is never split.
				let runEnd = i;
				while (runEnd < code.length && isLetter(code[runEnd])) {
					runEnd++;
				}
				const run = code.slice(i, runEnd);
				const after = code[runEnd];
				const valueFollows =
					after !== undefined && /[0-9.+\-(]/.test(after);
				if ((run.length === 1 && valueFollows) ||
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
	let atoms = splitAtoms(
		codePart.replace(/[ \t]+$/, ''),
		options.protectedNames
	);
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
	// Label definitions anywhere in the document ("N1A:", "LOOP:")
	// protect their name everywhere it starts a word, so neither
	// the definition nor a jump to it is ever split apart.
	const labelNames = new Set();
	for (const line of lines) {
		const semi = commentStart(line);
		const codePart = semi === -1 ? line : line.slice(0, semi);
		const m = /^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*:/.exec(codePart);
		if (m) {
			labelNames.add(m[1].toUpperCase());
		}
	}
	if (labelNames.size > 0) {
		formatOptions.protectedNames = [...labelNames].sort(
			(a, b) => b.length - a.length
		);
	}
	const formatted = lines.map((line) => formatLine(line, formatOptions));
	return formatted.join(eol) + (trailingEol ? eol : '');
}

module.exports = { formatProgram, formatLine, splitAtoms };
