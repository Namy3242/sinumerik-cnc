'use strict';

// Undefined-subprogram warnings.
//
// This module deliberately has no VS Code API dependency so it can be
// unit-tested with plain node (see test/undefinedCalls.test.js). All
// positions are character offsets into the original document text.
//
// A subprogram that is called but does not exist stops the real
// machine with an alarm — usually discovered at the worst possible
// moment, with the workpiece already clamped. This module finds the
// call sites of one file and reports the names that resolve nowhere:
//
// - not defined by a PROC in the same file,
// - not declared with EXTERN (an EXTERN declaration states that the
//   subprogram lives outside the user programs, e.g. in the
//   manufacturer's area of the control — that is a definition for
//   the purposes of this check),
// - not a Siemens standard cycle (CYCLE followed by digits, and
//   the named cycles of src/cycles.js — HOLES1, POCKET3, ... —
//   live in the control's cycle area, never in the workspace),
// - and not resolvable through the workspace index (a PROC in
//   another file, or a like-named file — "FOO" in FOO.SPF), which
//   the caller supplies as the `isResolved` callback.
//
// Call sites are the uses the go-to-definition provider also
// recognizes (see subprogramReferenceAt in src/workspaceIndex.js):
// a name after CALL or MCALL, or a name in call position at the
// start of a block. Because this check runs unprompted on every
// program, it additionally excludes words that can stand at the
// start of a block without ever being subprogram names — language
// keywords (ENDIF, MSG, GOTOF, ...), G/M codes (G54, M30) and the
// frame commands (a bare TRANS clears the frame; it calls nothing).
// The L<number> form ("L10") is kept: it is the classic subprogram
// call by program number and resolves through the file-name rule.
//
// The caller should only enable the warning for files inside a
// workspace: without a folder there is no index of the neighbouring
// files, and a subprogram that simply was not opened would be
// reported missing.

const { stripComments } = require('./parser');
const { collectDefinitions } = require('./symbols');
const { CYCLES } = require('./cycles');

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

/** Split `text` into lines: [{ start, content }] (no line ending). */
function splitLines(text) {
	const lines = [];
	let start = 0;
	for (let i = 0; i <= text.length; i++) {
		if (i === text.length || text[i] === '\n') {
			let content = text.slice(start, i);
			if (content.endsWith('\r')) {
				content = content.slice(0, -1);
			}
			lines.push({ start, content });
			start = i + 1;
		}
	}
	return lines;
}

/** Word tokens of one line: [{ word, raw, start, end }]. */
function lineWords(line) {
	const words = [];
	const re = /[A-Za-z_][A-Za-z0-9_]*/g;
	let m;
	while ((m = re.exec(line.content)) !== null) {
		words.push({
			word: m[0].toUpperCase(),
			raw: m[0],
			start: line.start + m.index,
			end: line.start + m.index + m[0].length
		});
	}
	return words;
}

// Words that may stand at the start of a block but never name a
// subprogram: control structures, declarations, jumps, messages and
// the frame commands. (CALL/MCALL/EXTERN/PROC are handled by the
// caller logic and are listed only for completeness of the rule
// "the keyword itself is never a call".)
const NEVER_SUBPROGRAM = new Set([
	'IF', 'ELSE', 'ENDIF', 'ELIF',
	'WHILE', 'ENDWHILE',
	'FOR', 'ENDFOR',
	'LOOP', 'ENDLOOP',
	'REPEAT', 'UNTIL',
	'CASE', 'ENDCASE',
	'GOTOF', 'GOTOB', 'GOTOS', 'GOTO',
	'DEF', 'PROC', 'EXTERN', 'CALL', 'MCALL',
	'MSG', 'STOPRE', 'RET',
	'TRANS', 'ATRANS', 'ROT', 'AROT',
	'SCALE', 'ASCALE', 'MIRROR', 'AMIRROR',
	'SUPA',
	// Built-in commands verified against the manual: diameter
	// programming (2.8.4.6/2.8.4.7), transformations (3.9.1.3,
	// 3.9.11) and block display/suppression control (3.2.2.5,
	// 3.2.2.6).
	'DIAMON', 'DIAMOF', 'DIAM90', 'DIAMONA', 'DIAMOFA', 'DIAM90A',
	'DIAMCYCOF', 'TRAORI', 'TRAFOOF',
	'DISPLOF', 'DISPLON', 'SBLOF', 'SBLON'
]);

/**
 * True when `word` (uppercased) can never be a subprogram name:
 * a keyword from NEVER_SUBPROGRAM, a G or M code ("G54", "M30"),
 * or a single-letter address with a number ("T1", "D2", "S1000").
 * The one exception is L<number>, the subprogram call by number.
 */
function neverSubprogram(word) {
	if (NEVER_SUBPROGRAM.has(word)) {
		return true;
	}
	if (/^[GM][0-9]+$/.test(word)) {
		return true;
	}
	if (/^[A-Z][0-9]+$/.test(word) && !/^L[0-9]+$/.test(word)) {
		return true;
	}
	return false;
}

/**
 * Find every subprogram call site in `text`:
 * [{ name, upper, start, end, via }] where `via` is 'CALL', 'MCALL'
 * or 'block' (call position at the start of a block). EXTERN
 * declarations are not call sites; the names they declare are
 * returned separately by collectExternNames. Comments and strings
 * never produce call sites.
 */
function collectSubprogramCalls(text) {
	const code = blankStrings(stripComments(text));
	const calls = [];
	for (const line of splitLines(code)) {
		// A program header line ("%_N_MAIN_MPF") names the file
		// itself; it is not a call.
		if (/^[ \t]*%/.test(line.content)) {
			continue;
		}
		const words = lineWords(line);
		for (let i = 0; i < words.length; i++) {
			const w = words[i];
			const prev = i > 0 ? words[i - 1].word : null;
			if (prev === 'CALL' || prev === 'MCALL') {
				calls.push({
					name: w.raw,
					upper: w.word,
					start: w.start,
					end: w.end,
					via: prev
				});
				continue;
			}
			if (prev === 'EXTERN' || prev === 'PROC') {
				continue;
			}
			if (neverSubprogram(w.word)) {
				continue;
			}
			// Call position: only a block number may precede the name,
			// and the name is followed by its argument list or by
			// nothing — the same rule as subprogramReferenceAt.
			const before = words.slice(0, i);
			if (!before.every((t) => /^N[0-9]+$/.test(t.word))) {
				continue;
			}
			const rest = line.content.slice(w.end - line.start).trimStart();
			if (rest === '' || rest.startsWith('(')) {
				calls.push({
					name: w.raw,
					upper: w.word,
					start: w.start,
					end: w.end,
					via: 'block'
				});
			}
		}
	}
	return calls;
}

/**
 * The names a file declares with EXTERN (uppercased). An EXTERN
 * declaration states that the subprogram is defined outside the
 * user programs, so calls of these names are never reported.
 */
function collectExternNames(text) {
	const code = blankStrings(stripComments(text));
	const names = new Set();
	for (const line of splitLines(code)) {
		const words = lineWords(line);
		for (let i = 1; i < words.length; i++) {
			if (words[i - 1].word === 'EXTERN') {
				names.add(words[i].word);
			}
		}
	}
	return names;
}

/**
 * Report the call sites of `text` whose subprogram resolves
 * nowhere. `isResolved(upper)` is the caller's workspace lookup
 * (PROC in another file, or a like-named file). Returns
 * [{ name, start, end, message }] in document order.
 */
function checkUndefinedSubprograms(text, isResolved) {
	const localDefs = new Set(
		collectDefinitions(text)
			.filter((def) => def.kind === 'subprogram')
			.map((def) => def.upper)
	);
	const externs = collectExternNames(text);
	const resolve = typeof isResolved === 'function' ? isResolved : () => false;
	const issues = [];
	for (const call of collectSubprogramCalls(text)) {
		if (localDefs.has(call.upper)) {
			continue;
		}
		if (externs.has(call.upper)) {
			continue;
		}
		if (/^CYCLE[0-9]+$/.test(call.upper) || call.upper in CYCLES) {
			continue;
		}
		if (resolve(call.upper)) {
			continue;
		}
		issues.push({
			name: call.name,
			start: call.start,
			end: call.end,
			message:
				`Subprogram '${call.name}' is called here, but it is not defined ` +
				`in this file or anywhere in the workspace (no PROC ${call.name} ` +
				`and no ${call.name}.spf). If it is a manufacturer subprogram on ` +
				'the control, declare it with EXTERN to silence this warning.'
		});
	}
	return issues;
}

module.exports = {
	collectSubprogramCalls,
	collectExternNames,
	checkUndefinedSubprograms
};
