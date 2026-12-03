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

const { parseCycleCalls, signature } = require('./parser');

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
	for (const call of parseCycleCalls(text, cycles)) {
		if (offset <= call.openParen) {
			continue;
		}
		if (call.closeParen !== -1 && offset > call.closeParen) {
			continue;
		}
		// The cursor is inside this call's parentheses. The argument
		// segments tile the whole list, so the first segment whose
		// end is at or past the cursor is the active one. When the
		// cursor sits past every segment, the text ends right after
		// a comma (the parser does not invent the not-yet-typed
		// segment) and the active argument is the one that comma
		// opened: one past the last known segment.
		let activeIndex = call.args.length;
		for (const arg of call.args) {
			if (offset <= arg.end) {
				activeIndex = arg.index;
				break;
			}
		}
		return {
			name: call.name,
			nameStart: call.nameStart,
			nameEnd: call.nameEnd,
			openParen: call.openParen,
			closeParen: call.closeParen,
			activeIndex
		};
	}
	return null;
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
