'use strict';

// Block-number renumbering for SINUMERIK programs.
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/renumber.test.js).
//
// What is renumbered: the block number — "N<digits>" at the very
// start of a block (line), after optional indentation. Everything
// else on the line is preserved byte for byte, including the
// compact form ("N10G1X10" keeps its G1 attached to the new
// number) and the line ending (LF or CRLF).
//
// What is never touched:
//
// - Labels. Jump targets in SINUMERIK are labels, not block
//   numbers, and a label may itself look like a block number:
//   "N10:" (with colon) is a label definition, as "NAME:" is.
//   Lines whose leading N-word is followed by a colon are label
//   definitions and are skipped. (This is also why renumbering is
//   safe at all: no program jump can reference a block number, so
//   renumbering cannot break a GOTOF/GOTOB target.)
// - Lines without a block number. They stay unnumbered; this
//   command renumbers, it does not number.
// - Anything after the first word: an N-word later in a block is
//   not a block number.
//
// Numbers are assigned in document order: the first numbered block
// gets `start`, each following one `start + step`, `start + 2*step`,
// and so on.

/**
 * Renumber the block numbers of `text`.
 * Options: { start = 10, step = 10 } (step is clamped to >= 1).
 * Returns { text, count } with the new text and the number of
 * blocks that were renumbered.
 */
function renumberBlocks(text, options) {
	const opts = options || {};
	let next = Number.isFinite(opts.start) ? Math.trunc(opts.start) : 10;
	const step = Number.isFinite(opts.step) ? Math.max(1, Math.trunc(opts.step)) : 10;
	let count = 0;
	// Split into lines, keeping each line's ending.
	const parts = String(text).split(/(?<=\n)/);
	const out = parts.map((part) => {
		const ending = part.endsWith('\r\n') ? '\r\n' : part.endsWith('\n') ? '\n' : '';
		const body = ending ? part.slice(0, -ending.length) : part;
		const m = /^([ \t]*)N([0-9]+)/.exec(body);
		if (!m) {
			return part;
		}
		// "N10:" (possibly with blanks before the colon) is a label
		// definition, not a block number.
		const rest = body.slice(m[0].length);
		if (/^[ \t]*:/.test(rest)) {
			return part;
		}
		const renumbered = `${m[1]}N${next}${rest}`;
		next += step;
		count++;
		return renumbered + ending;
	});
	return { text: out.join(''), count };
}

module.exports = { renumberBlocks };
