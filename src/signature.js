'use strict';

// Signature help for SINUMERIK cycle calls: while a call is being
// typed, which cycle is it and which argument is the cursor on?
//
// This module deliberately has no VS Code API dependency so it can be
// unit-tested with plain node (see test/signature.test.js). All
// positions are character offsets into the original document text.
//
// The heavy lifting — finding the calls of known cycles and
// splitting their argument lists without being fooled by nested
// parentheses, strings or comments — is parseCycleCalls from
// src/parser.js, the same parser the inlay hints, hover and the
// argument-count diagnostic use. This module only adds the cursor
// question on top: is the offset inside a call's parentheses, and
// if so, in which argument?

const { parseCycleCalls, signature, stripComments, stringSpans } = require('./parser');

/**
 * Is `offset` inside a comment? A comment runs from an unquoted
 * `;` to the end of its line, so only the cursor's own line, up to
 * the cursor, decides. Strings do not span lines, so the scan can
 * start at the line start with a clean string state. (The parser
 * blanks comments before looking for calls, so without this check
 * a cursor inside the comment after an unfinished call — typing
 * `CYCLE81(1, ; note,` — still looks like it is in the call.)
 */
function cursorInComment(text, offset) {
	const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
	let inString = false;
	for (let i = lineStart; i < offset; i++) {
		const ch = text[i];
		if (inString) {
			if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
		} else if (ch === ';') {
			return true;
		}
	}
	return false;
}

/**
 * The index of the argument the cursor is on inside `call`: the
 * number of top-level commas before the cursor. Counting the
 * separators directly (instead of reusing the parser's argument
 * segments) keeps the information the segment list throws away —
 * the parser drops the sole empty segment of `CYCLE82()`, which
 * would also erase the comma of `CYCLE81(,` and report argument 0
 * where the comma already opened argument 1. `code` is the
 * comment-stripped text, so commas inside comments never count;
 * string spans are skipped for the same reason.
 */
function activeArgumentAt(code, call, offset) {
	const spans = stringSpans(code); // ascending, non-overlapping
	const end = call.closeParen === -1
		? Math.min(offset, code.length)
		: Math.min(offset, call.closeParen);
	let depth = 0;
	let commas = 0;
	// Signature help runs synchronously on the extension host,
	// so this scan must stay linear: walk a pointer through the
	// sorted spans instead of restarting the span search for
	// every character (O(call length × span count) — a long,
	// unfinished call in a string-heavy program could stall).
	let spanIdx = 0;
	for (let i = call.openParen; i < end; i++) {
		while (spanIdx < spans.length && i >= spans[spanIdx][1]) {
			spanIdx++;
		}
		if (
			spanIdx < spans.length &&
			i >= spans[spanIdx][0] &&
			i < spans[spanIdx][1]
		) {
			continue;
		}
		const ch = code[i];
		if (ch === '(') {
			depth++;
		} else if (ch === ')') {
			depth--;
		} else if (ch === ',' && depth === 1) {
			commas++;
		}
	}
	return commas;
}

/**
 * The signature-help state at `offset` in `text`, or null when the
 * offset is not inside the argument list of a known cycle call.
 *
 * Returns { name, nameStart, nameEnd, openParen, closeParen,
 * activeIndex }. `activeIndex` is the 0-based index of the argument
 * the cursor is on; it counts top-level commas, so nested calls and
 * string contents never advance it. It may run past the cycle's
 * last parameter (the call then passes more arguments than the
 * cycle takes — the argument-count diagnostic flags that) and it
 * also advances past a trailing comma whose argument has not been
 * typed yet, which is exactly the moment signature help is asked
 * for. `closeParen` is -1 while the call is still unclosed.
 *
 * A call written modally, `MCALL CYCLE82(...)`, is found like any
 * other call: the MCALL prefix is not part of the call itself.
 */
function signatureHelpAt(text, offset, cycles) {
	if (cursorInComment(text, offset)) {
		return null;
	}
	// Several calls can contain the cursor at once: an unclosed
	// call never ends, so everything after it — including a later
	// call that is actually being edited — is inside it too. The
	// call that starts latest is the one being edited.
	let best = null;
	for (const call of parseCycleCalls(text, cycles)) {
		if (offset <= call.openParen) {
			continue;
		}
		if (call.closeParen !== -1 && offset > call.closeParen) {
			continue;
		}
		if (!best || call.openParen > best.openParen) {
			best = call;
		}
	}
	if (!best) {
		return null;
	}
	return {
		name: best.name,
		nameStart: best.nameStart,
		nameEnd: best.nameEnd,
		openParen: best.openParen,
		closeParen: best.closeParen,
		activeIndex: activeArgumentAt(stripComments(text), best, offset)
	};
}

/**
 * The display form of a cycle's signature: the label (the same
 * string parser.signature builds) and, for every parameter, the
 * [start, end) range of its name inside the label. VS Code matches
 * a parameter given as a plain string by searching the label, which
 * misfires when one name is a prefix of another (DP in DPR); the
 * explicit ranges keep every parameter's highlight exact.
 */
function signatureInfo(name, cycles) {
	const params = cycles[name];
	if (!params) {
		return null;
	}
	const parameters = [];
	let start = name.length + 1; // past "NAME("
	for (const param of params) {
		parameters.push({ name: param, start, end: start + param.length });
		start += param.length + 2; // past ", "
	}
	return { label: signature(name, cycles), parameters };
}

module.exports = { signatureHelpAt, signatureInfo };
