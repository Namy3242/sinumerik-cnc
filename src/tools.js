'use strict';

// Tool list (setup sheet) extraction for SINUMERIK programs.
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/tools.test.js).
//
// A tool selection is a T word: "T12" or, for named tools,
// 'T="DRILL_10"'. The edge (offset) that belongs to a selection is
// the D word programmed in the same block; when the block carries
// no D, the edge most recently programmed before it is still the
// active one, so each entry records the D in effect at that point
// (same-block D wins regardless of word order, as it does on the
// control).
//
// Care is taken about what is NOT a tool word:
// - T must stand alone as an address: a letter or an underscore
//   before it makes it part of a longer identifier (TRANS,
//   TRAVERSE, XT1, MY_T1, ...).
// - Comments are stripped first (src/parser.js), and string
//   contents are skipped — except the string that is a named
//   tool's own T="..." operand.
// - The same letter-boundary rule keeps D from matching DEFINE,
//   DIAMETER and the like.

const { stripComments } = require('./parser');

const isDigit = (ch) => /[0-9]/.test(ch);

/**
 * Scan one block (line) for T and D events, in order of appearance.
 * Returns [{ kind: 'T', tool, name } | { kind: 'D', d }].
 */
function scanBlock(line) {
	const events = [];
	let i = 0;
	while (i < line.length) {
		const ch = line[i];
		if (ch === '"') {
			// A string that is not a T="..." operand: skip it.
			const close = line.indexOf('"', i + 1);
			i = close === -1 ? line.length : close + 1;
			continue;
		}
		const upper = ch.toUpperCase();
		if ((upper === 'T' || upper === 'D') &&
			(i === 0 || !/[A-Za-z_]/.test(line[i - 1]))) {
			// Numeric form: T12 / D1.
			if (i + 1 < line.length && isDigit(line[i + 1])) {
				let j = i + 1;
				while (j < line.length && isDigit(line[j])) {
					j++;
				}
				const num = parseInt(line.slice(i + 1, j), 10);
				if (upper === 'T') {
					events.push({ kind: 'T', tool: `T${num}`, name: null });
				} else {
					events.push({ kind: 'D', d: `D${num}` });
				}
				i = j;
				continue;
			}
			// Named form: T="DRILL_10".
			if (upper === 'T' && line[i + 1] === '=' && line[i + 2] === '"') {
				const close = line.indexOf('"', i + 3);
				if (close !== -1) {
					events.push({
						kind: 'T',
						tool: `T="${line.slice(i + 3, close)}"`,
						name: line.slice(i + 3, close)
					});
					i = close + 1;
					continue;
				}
			}
		}
		i++;
	}
	return events;
}

/**
 * The tool selections of a program, in order of appearance.
 * Each entry: { tool, name, d, line, block } where `tool` is the
 * display form ("T1" or 'T="DRILL_10"'), `name` the tool name or
 * null, `d` the edge in effect ("D1") or null when the program
 * never programmed one, `line` the 1-based line number and
 * `block` the block number of that line ("N10") or null.
 */
function extractToolList(text) {
	const clean = stripComments(text);
	const lines = clean.split('\n');
	const entries = [];
	let currentD = null;
	lines.forEach((line, index) => {
		// A DEFINE statement names a macro and gives its expansion;
		// the words in it are not selections made by the program.
		// The statement may carry a block number (N10 DEFINE ...).
		if (/^[ \t]*(N[0-9]+[ \t]+)?DEFINE\b/i.test(line)) {
			return;
		}
		const events = scanBlock(line);
		if (events.length === 0) {
			return;
		}
		const blockMatch = /^[ \t]*N([0-9]+)/.exec(line);
		// "N10:" is a label, not a block number.
		const block = blockMatch && !/^[ \t]*:/.test(line.slice(blockMatch[0].length))
			? `N${parseInt(blockMatch[1], 10)}`
			: null;
		const lineD = events.filter((e) => e.kind === 'D');
		const ownD = lineD.length > 0 ? lineD[lineD.length - 1].d : null;
		for (const event of events) {
			if (event.kind === 'T') {
				entries.push({
					tool: event.tool,
					name: event.name,
					d: ownD !== null ? ownD : currentD,
					line: index + 1,
					block
				});
			}
		}
		if (ownD !== null) {
			currentD = ownD;
		}
	});
	return entries;
}

/**
 * The tool list as a markdown setup sheet.
 */
function formatToolReport(entries, sourceName) {
	const out = [];
	out.push(`# Tool list — ${sourceName}`);
	out.push('');
	if (entries.length === 0) {
		out.push('No tool selections (T…) found in this file.');
		return out.join('\n');
	}
	const unique = new Set(entries.map((e) => e.tool));
	out.push(
		`${entries.length} tool selection${entries.length === 1 ? '' : 's'}, ` +
		`${unique.size} unique tool${unique.size === 1 ? '' : 's'}.`
	);
	out.push('');
	out.push('| # | Block | Line | Tool | Edge |');
	out.push('|---|-------|------|------|------|');
	entries.forEach((entry, i) => {
		const tool = entry.tool === 'T0' ? 'T0 (no tool)' : entry.tool;
		out.push(
			`| ${i + 1} | ${entry.block || '—'} | ${entry.line} | ` +
			`${tool} | ${entry.d || '—'} |`
		);
	});
	out.push('');
	return out.join('\n');
}

module.exports = { extractToolList, formatToolReport };
