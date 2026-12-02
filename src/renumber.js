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
// number) and the line ending (LF or CRLF). Lines without a block
// number stay unnumbered; this command renumbers, it does not
// number.
//
// Label definitions are never renumbered: a line that starts with
// an identifier followed by a colon ("START:", "N10:",
// "N123_START:") defines a jump label, whatever the identifier
// looks like.
//
// Jump references need care, because block numbers CAN be jump
// destinations on SINUMERIK: the manual (section 3.1.5.2) allows
// GOTOF/GOTOB/GOTO/GOTOC to target "main block or sub-block
// number (e.g.: 200, N300)" as well as labels. Renumbering
// therefore rewrites every jump reference to a renumbered number,
// throughout the whole document (references may live outside a
// renumbered selection):
//
// - The reference keeps its form: "GOTOB N100" becomes
//   "GOTOB N<new>", a bare "GOTOB 100" becomes "GOTOB <new>".
// - An N-form reference whose exact spelling is also defined
//   as a label ("N100:" exists) binds to the label and is left
//   alone; a bare number is always a block number. New numbers
//   are never assigned a value that spells a label, so a
//   rewritten reference cannot be captured by a label either.
// - References in comments and strings are not references and
//   are left alone.
// - If the same old number appears on several blocks (already a
//   program error — the structure diagnostics flag duplicate
//   block numbers), references are rewritten to the first block's
//   new number.
//
// With a line range (fromLine/toLine, 0-based, inclusive) only the
// block numbers in that range are renumbered; reference rewriting
// still covers the whole document, so a partial renumber cannot
// strand a jump. Renumbering a selection can in principle assign
// a number that an unselected block already has; the duplicate
// block-number diagnostic makes such a clash visible.

const { stripComments, stringSpans } = require('./parser');

const LABEL_DEF = /^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*:/;
const BLOCK_NUMBER = /^([ \t]*)N([0-9]+)/;
const JUMP_REF = /\b(GOTOF|GOTOB|GOTOC|GOTO)([ \t]+)(N[0-9]+|[0-9]+)\b/gi;

/**
 * A copy of `text` with comments and string contents blanked out
 * (same length; offsets stay valid), for finding jump references
 * without matching inside comments or MSG texts.
 */
function maskText(text) {
	const chars = stripComments(text).split('');
	for (const [start, end] of stringSpans(chars.join(''))) {
		for (let i = start; i < end; i++) {
			if (chars[i] !== '\n') {
				chars[i] = ' ';
			}
		}
	}
	return chars.join('');
}

/**
 * Renumber the block numbers of `text`.
 * Options: { start = 10, step = 10, fromLine = 0, toLine = Infinity }
 * (start is clamped to >= 0, step to >= 1; the line range is
 * 0-based and inclusive).
 * Returns { text, count, references } — the new text, the number
 * of blocks renumbered, and the number of jump references updated.
 */
function renumberBlocks(text, options) {
	const opts = options || {};
	let next = Number.isFinite(opts.start)
		? Math.max(0, Math.trunc(opts.start))
		: 10;
	const step = Number.isFinite(opts.step) ? Math.max(1, Math.trunc(opts.step)) : 10;
	const fromLine = Number.isFinite(opts.fromLine) ? opts.fromLine : 0;
	const toLine = Number.isFinite(opts.toLine) ? opts.toLine : Infinity;

	const source = String(text);
	// Split into lines, keeping each line's ending.
	const parts = source.split(/(?<=\n)/);
	const bodies = parts.map((part) => {
		const ending = part.endsWith('\r\n') ? '\r\n' : part.endsWith('\n') ? '\n' : '';
		return ending ? part.slice(0, -ending.length) : part;
	});
	const endings = parts.map((part, i) => part.slice(bodies[i].length));

	// Label definitions anywhere in the document: a jump reference
	// that names one of these binds to the label, not to a block
	// number.
	const labels = new Set();
	for (const body of bodies) {
		const labelMatch = LABEL_DEF.exec(body);
		if (labelMatch) {
			labels.add(labelMatch[1].toUpperCase());
		}
	}
	// Numbers that spell a label ("N100" for the label "N100:")
	// are reserved: assigning one to a block would capture every
	// reference that is rewritten to it, because a reference
	// naming a label binds to the label (see the header comment).
	const labelNumbers = new Set();
	for (const label of labels) {
		const lm = /^N([0-9]+)$/.exec(label);
		if (lm) {
			labelNumbers.add(parseInt(lm[1], 10));
		}
	}

	// Scan: decide each in-range block's new number and build the
	// old -> new mapping (for duplicates the mapping keeps the
	// first block's number, which is where references point; every
	// block still gets its own fresh number).
	const mapping = new Map();
	const newNumbers = bodies.map((body, index) => {
		if (index < fromLine || index > toLine) {
			return null;
		}
		if (LABEL_DEF.test(body)) {
			return null;
		}
		const m = BLOCK_NUMBER.exec(body);
		if (!m) {
			return null;
		}
		const oldNum = parseInt(m[2], 10);
		while (labelNumbers.has(next)) {
			next += step;
		}
		const newNum = next;
		if (!mapping.has(oldNum)) {
			mapping.set(oldNum, newNum);
		}
		next += step;
		return newNum;
	});
	const count = newNumbers.filter((n) => n !== null).length;

	// Rewrite jump references to renumbered numbers, in the whole
	// document. Matches are located in the masked text (no
	// comments, no strings) and applied to the original bodies —
	// before the numbers themselves are replaced, so the offsets
	// are the original ones.
	let references = 0;
	const out = bodies.slice();
	if (mapping.size > 0) {
		const maskedBodies = maskText(source).split(/(?<=\n)/)
			.map((part, i) => part.slice(0, bodies[i].length));
		for (let index = 0; index < out.length; index++) {
			const masked = maskedBodies[index];
			JUMP_REF.lastIndex = 0;
			let m;
			let rebuilt = '';
			let cursor = 0;
			let touched = false;
			while ((m = JUMP_REF.exec(masked)) !== null) {
				const target = m[3];
				const hasN = /^[Nn]/.test(target);
				// An N-form target names a label when its exact
				// spelling (case aside) is defined as one — label
				// names are identifiers, so "N0100" and "N100"
				// are different names. A bare number is always a
				// block number, never an N-prefixed label.
				if (hasN && labels.has(target.toUpperCase())) {
					continue;
				}
				const num = parseInt(hasN ? target.slice(1) : target, 10);
				if (!mapping.has(num)) {
					continue;
				}
				const replacement = hasN
					? `${target[0]}${mapping.get(num)}`
					: `${mapping.get(num)}`;
				const start = m.index + m[1].length + m[2].length;
				rebuilt += out[index].slice(cursor, start) + replacement;
				cursor = start + target.length;
				touched = true;
				references++;
			}
			if (touched) {
				out[index] = rebuilt + out[index].slice(cursor);
			}
		}
	}

	// Finally replace the block numbers themselves (anchored at
	// the line start, so the reference edits above cannot disturb
	// them).
	for (let index = 0; index < out.length; index++) {
		if (newNumbers[index] === null) {
			continue;
		}
		const m = BLOCK_NUMBER.exec(out[index]);
		out[index] = `${m[1]}N${newNumbers[index]}${out[index].slice(m[0].length)}`;
	}

	return {
		text: out.map((body, i) => body + endings[i]).join(''),
		count,
		references
	};
}

module.exports = { renumberBlocks };
