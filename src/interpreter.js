'use strict';

// Position interpreter for SINUMERIK programs — the shared core
// for time estimation (and, later, backplotting).
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/interpreter.test.js).
//
// The interpreter walks the blocks of one program linearly and
// tracks the programmed axis positions (X/Y/Z), the dimension mode
// (G90/G91), the active plane (G17/G18/G19), the feed mode
// (G94/G95, G96 constant cutting speed) and the modal feed and
// spindle values, so it can measure the distance of every explicit
// G0/G1/G2/G3 move and price feed moves with the active feed.
// Programmed distances are converted to machine distances through
// the composed programmable frame (src/frames.js: rotation and
// mirroring are isometries, scaling is applied exactly) and
// through diameter programming for the transverse axis X
// (DIAMON / DIAM90, manual §2.8.4.6).
//
// HONEST COVERAGE is the point of the design: anything that
// cannot be interpreted statically — technology cycles, subprogram
// calls, R-parameter / variable expressions, unsupported motion
// commands, arcs without a resolvable center, moves under an
// unknown frame transform, … — is COUNTED by kind in
// `uninterpreted` and excluded from the totals, never silently
// skipped. Only simple numeric literals are evaluated; there is
// deliberately no expression evaluator here.
//
// Power-on defaults are machine data and differ per machine, so
// where the program never sets a mode the interpreter assumes
// G90 / G17 / G94 (the usual milling defaults) and RECORDS the
// assumption in `assumptions` for the report to declare. Axis
// positions start unknown: until some axis has been positioned,
// a block establishes the program's start point and counts as
// interpreted with no measured travel for the unknown axes (a
// G91 increment is always measurable). Once the start is partly
// known, a move whose travel cannot be measured is honestly
// counted as uninterpreted ('no-start-position').

const { stripComments, stringSpans, parseCycleCalls } = require('./parser');
const { CYCLES } = require('./cycles');
const { collectSubprogramCalls } = require('./undefinedCalls');
const { extractToolList } = require('./tools');
const { frameStateAt } = require('./frames');

const AXES = ['X', 'Y', 'Z'];
const EPS = 1e-9;

// ---------------------------------------------------------------------
// Block word scanner
// ---------------------------------------------------------------------

// Two-letter addresses whose value follows immediately. They are
// only treated as addresses when a value really follows, so a
// keyword that happens to start with the same letters is safe.
const MULTI_ADDR = new Set(['CR', 'AR', 'AP', 'RP']);

/**
 * Parse the value after an address letter, starting at `pos`.
 * Returns { hasValue, literal, value, next }:
 * - a simple numeric literal (sign, digits, one decimal point)
 *   directly after the letter (or after `=`) is a literal;
 * - `=` followed by a letter / parenthesis, or an arithmetic
 *   operator right after a number, marks an expression — the
 *   value is not evaluated (literal: false);
 * - no `=` and a letter (or end of block) next means the address
 *   carries no value at all (e.g. the axes in "MIRROR X").
 */
function parseValue(line, pos) {
	let k = pos;
	while (k < line.length && line[k] === ' ') {
		k++;
	}
	let hadEquals = false;
	if (line[k] === '=') {
		hadEquals = true;
		k++;
		while (k < line.length && line[k] === ' ') {
			k++;
		}
	}
	const ch = line[k];
	if (ch === undefined || /[A-Za-z]/.test(ch) || ch === '(' || ch === '[') {
		if (!hadEquals) {
			return { hasValue: false, literal: false, value: null, next: pos };
		}
		return { hasValue: true, literal: false, value: null, next: k };
	}
	const m = /^[+-]?(\d+\.?\d*|\.\d+)/.exec(line.slice(k));
	if (!m) {
		return { hasValue: false, literal: false, value: null, next: pos };
	}
	const endNum = k + m[0].length;
	const nextCh = line[endNum];
	if (nextCh !== undefined && /[+\-*/%^(\[]/.test(nextCh)) {
		// An expression that starts with a number, e.g. X10+5.
		return { hasValue: true, literal: false, value: null, next: endNum };
	}
	return { hasValue: true, literal: true, value: parseFloat(m[0]), next: endNum };
}

/**
 * Scan one block (a comment-stripped, string-blanked line) into
 * word tokens:
 *   { type: 'g' | 'm', value, code }      G1, M30, …
 *   { type: 'addr', letter, hasValue, literal, value }
 *   { type: 'keyword', word }             TRANS, GOTOF, DIAMON, …
 */
function scanBlockWords(line) {
	const tokens = [];
	let i = 0;
	while (i < line.length) {
		const ch = line[i];
		if (!/[A-Za-z]/.test(ch)) {
			i++;
			continue;
		}
		let j = i;
		while (j < line.length && /[A-Za-z]/.test(line[j])) {
			j++;
		}
		const run = line.slice(i, j).toUpperCase();
		if (run.length === 1) {
			if (run === 'G' || run === 'M') {
				let k = j;
				while (k < line.length && /[0-9]/.test(line[k])) {
					k++;
				}
				if (k > j) {
					const value = parseInt(line.slice(j, k), 10);
					tokens.push({
						type: run === 'G' ? 'g' : 'm',
						value,
						code: `${run}${value}`
					});
					i = k;
					continue;
				}
			}
			const v = parseValue(line, j);
			tokens.push({ type: 'addr', letter: run, ...v });
			i = v.next;
			continue;
		}
		if (run.length >= 2 && MULTI_ADDR.has(run.slice(0, 2))) {
			const after = line[i + 2];
			if (after !== undefined && /[=0-9+\-.]/.test(after)) {
				const v = parseValue(line, i + 2);
				tokens.push({ type: 'addr', letter: run.slice(0, 2), ...v });
				i = v.next;
				continue;
			}
		}
		tokens.push({ type: 'keyword', word: run });
		i = j;
	}
	return tokens;
}

/** Blank the contents of double-quoted strings (offsets preserved). */
function blankStrings(text) {
	const chars = text.split('');
	for (const [s, e] of stringSpans(text)) {
		for (let i = s; i < e; i++) {
			if (chars[i] !== '\n') {
				chars[i] = ' ';
			}
		}
	}
	return chars.join('');
}

// ---------------------------------------------------------------------
// Frame helpers
// ---------------------------------------------------------------------

const DEG = Math.PI / 180;

// Rotation matrix for RPY angles in degrees, R = Rz·Ry·Rx — the
// same convention src/frames.js composes frames with.
function rpyToMatrix(rx, ry, rz) {
	const cx = Math.cos(rx * DEG);
	const sx = Math.sin(rx * DEG);
	const cy = Math.cos(ry * DEG);
	const sy = Math.sin(ry * DEG);
	const cz = Math.cos(rz * DEG);
	const sz = Math.sin(rz * DEG);
	// Rz * Ry * Rx, written out.
	return [
		[cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
		[sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
		[-sy, cy * sx, cy * cx]
	];
}

const IDENTITY_FRAME = {
	touched: false,
	isIdentity: true,
	rotationKnown: true,
	rotation: { x: 0, y: 0, z: 0 },
	scale: { X: 1, Y: 1, Z: 1 },
	mirror: { X: false, Y: false, Z: false }
};

// Lines that may carry a programmable-frame command and therefore
// need a frameStateAt checkpoint (frames.js itself is the
// authority on what the command does; this only decides where the
// state can change).
const FRAME_TRIGGER =
	/(?:\bA?TRANS|\bA?ROT|\bA?SCALE|\bA?MIRROR|G5[89](?![0-9]))/;

/**
 * Apply the frame in `state` to a machine-space delta vector.
 * Returns the transformed delta, or null when the transform
 * cannot be resolved (unknown rotation or scale).
 */
function transformDelta(state, d) {
	if (!state || state.isIdentity) {
		return d;
	}
	if (!state.rotationKnown) {
		return null;
	}
	const s = state.scale;
	if (s.X === null || s.Y === null || s.Z === null) {
		return null;
	}
	const scaled = {
		X: s.X * (state.mirror.X ? -1 : 1) * d.X,
		Y: s.Y * (state.mirror.Y ? -1 : 1) * d.Y,
		Z: s.Z * (state.mirror.Z ? -1 : 1) * d.Z
	};
	const r = state.rotation || { x: 0, y: 0, z: 0 };
	if (r.x === 0 && r.y === 0 && r.z === 0) {
		return scaled;
	}
	const m = rpyToMatrix(r.x, r.y, r.z);
	return {
		X: m[0][0] * scaled.X + m[0][1] * scaled.Y + m[0][2] * scaled.Z,
		Y: m[1][0] * scaled.X + m[1][1] * scaled.Y + m[1][2] * scaled.Z,
		Z: m[2][0] * scaled.X + m[2][1] * scaled.Y + m[2][2] * scaled.Z
	};
}

/**
 * The factor an arc's length picks up under the frame in `state`,
 * for a plane whose two axes are `u` and `v` and whose normal axis
 * is `w`: { plane, w } factors, or null when the frame distorts
 * the arc (non-uniform scaling combined with rotation, or an
 * unknown transform). A pure rotation / mirror / uniform scale
 * keeps the arc a circle; without rotation the two in-plane scale
 * factors must agree.
 */
function arcFrameFactors(state, u, v, w) {
	if (!state || state.isIdentity) {
		return { plane: 1, w: 1 };
	}
	if (!state.rotationKnown) {
		return null;
	}
	const s = state.scale;
	if (s.X === null || s.Y === null || s.Z === null) {
		return null;
	}
	const r = state.rotation || { x: 0, y: 0, z: 0 };
	const rotated = !(r.x === 0 && r.y === 0 && r.z === 0);
	if (rotated) {
		if (s.X === s.Y && s.Y === s.Z) {
			return { plane: Math.abs(s.X), w: Math.abs(s.X) };
		}
		return null;
	}
	if (Math.abs(s[u] - s[v]) > EPS) {
		return null;
	}
	return { plane: Math.abs(s[u]), w: Math.abs(s[w]) };
}

// ---------------------------------------------------------------------
// Interpreter
// ---------------------------------------------------------------------

// Plane definitions: the two in-plane axes (u, v — right-handed
// with the plane normal) and the normal axis w, plus the center
// offset letters for u and v (manual §2.9.6.2: I/J/K belong to
// X/Y/Z; G18's plane axes are Z and X).
const PLANES = {
	G17: { u: 'X', v: 'Y', w: 'Z', iu: 'I', iv: 'J' },
	G18: { u: 'Z', v: 'X', w: 'Y', iu: 'K', iv: 'I' },
	G19: { u: 'Y', v: 'Z', w: 'X', iu: 'J', iv: 'K' }
};

const FRAME_COMMAND_WORDS = new Set([
	'TRANS', 'ATRANS', 'ROT', 'AROT', 'SCALE', 'ASCALE',
	'MIRROR', 'AMIRROR'
]);

const CONTROL_KEYWORDS = new Set([
	'IF', 'ENDIF', 'WHILE', 'ENDWHILE', 'FOR', 'ENDFOR', 'LOOP',
	'ENDLOOP', 'GOTOF', 'GOTOB', 'GOTO', 'GOTOC', 'REPEAT', 'CASE',
	'WHEN', 'SELECT'
]);

const CYCLE_NAME_RE = /\b(CYCLE[0-9]+|HOLES[0-9]+|POCKET[0-9]+|SLOT[0-9]+|LONGHOLE)\b/;

/**
 * Interpret `text` linearly. `options.rapidRate` is the rapid
 * traverse rate in mm/min used to price G0 moves (default
 * 30000). Returns:
 * {
 *   feedDistance, rapidDistance,      // mm, machine space
 *   feedSeconds, rapidSeconds,        // priced move times
 *   dwellSeconds, dwellCount,         // G4 F… dwells
 *   interpretedBlocks,                // moves + dwells measured
 *   uninterpreted,                    // [{ kind, line, detail }]
 *   uninterpretedByKind,              // { kind: count }
 *   coverage,                         // interpreted / (interp + uninterp), or null
 *   perTool,                          // [{ tool, seconds, feedDistance, rapidDistance }]
 *   toolChanges,                      // tool selections that change the tool
 *   assumptions,                      // [string] defaults that had to be assumed
 *   controlFlowBlocks,                // blocks with IF/GOTO/loop keywords
 *   endPosition                       // { X, Y, Z } programmed values or null
 * }
 */
function interpretProgram(text, options) {
	const rapidRate =
		options && options.rapidRate > 0 ? options.rapidRate : 30000;
	// Optional segment recording (used by src/playback.js): when
	// options.collectSegments is set, every interpreted motion or
	// dwell block also appends a segment record — line, kind,
	// programmed from/to positions, the seconds the block was
	// priced at, and for arcs the programmed-space center — to
	// result.segments. Pricing is identical either way.
	const segments =
		options && options.collectSegments ? [] : null;

	const code = blankStrings(stripComments(text));
	const lines = code.split('\n');
	const origLines = text.split('\n');
	const lineStarts = [];
	{
		let pos = 0;
		for (const line of lines) {
			lineStarts.push(pos);
			pos += line.length + 1;
		}
	}
	const lineOfOffset = (offset) => {
		let lo = 0;
		let hi = lineStarts.length - 1;
		let ans = 0;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (lineStarts[mid] <= offset) {
				ans = mid;
				lo = mid + 1;
			} else {
				hi = mid - 1;
			}
		}
		return ans;
	};

	// Cycle calls (known cycles from the dictionary) and any
	// cycle-shaped name the dictionary does not know.
	const cycleLines = new Map(); // lineIndex -> name
	for (const call of parseCycleCalls(text, CYCLES)) {
		const li = lineOfOffset(call.nameStart);
		if (!cycleLines.has(li)) {
			cycleLines.set(li, call.name);
		}
	}
	lines.forEach((line, li) => {
		if (cycleLines.has(li)) {
			return;
		}
		const m = CYCLE_NAME_RE.exec(line);
		if (m) {
			cycleLines.set(li, m[1]);
		}
	});

	// Subprogram calls (block-start, CALL, MCALL), by line.
	const subprogramLines = new Map(); // lineIndex -> name
	for (const call of collectSubprogramCalls(text)) {
		const li = lineOfOffset(call.start);
		if (!subprogramLines.has(li)) {
			subprogramLines.set(li, call.name);
		}
	}

	// Tool entries by line, for the per-tool breakdown and the
	// tool-change count (same extraction as the tool list).
	const toolEntries = extractToolList(text);
	let toolChanges = 0;
	{
		let prev = null;
		for (const entry of toolEntries) {
			if (entry.tool !== prev) {
				toolChanges++;
				prev = entry.tool;
			}
		}
	}
	const toolAtLine = (li) => {
		let current = null;
		for (const entry of toolEntries) {
			if (entry.line <= li + 1) {
				current = entry.tool;
			} else {
				break;
			}
		}
		return current;
	};

	// Frame checkpoints: the frame state after each line that can
	// change it. Programs without frame commands keep the identity
	// frame throughout and never pay for frameStateAt.
	const frameCheckpoints = []; // [{ line, state }]
	lines.forEach((line, li) => {
		if (FRAME_TRIGGER.test(line)) {
			frameCheckpoints.push({
				line: li,
				state: frameStateAt(text, lineStarts[li] + line.length)
			});
		}
	});
	const frameAtLine = (li) => {
		let state = IDENTITY_FRAME;
		for (const cp of frameCheckpoints) {
			if (cp.line <= li) {
				state = cp.state;
			} else {
				break;
			}
		}
		return state;
	};

	// --- Modal state -------------------------------------------------
	const pos = { X: null, Y: null, Z: null }; // programmed values
	let motion = null; // 'G0' | 'G1' | 'G2' | 'G3' | 'CIP' | 'G33' | null
	let dimMode = 'G90';
	let dimSet = false;
	let plane = 'G17';
	let planeSet = false;
	let feedMode = 'G94'; // 'G94' | 'G95' | 'G93'
	let feedModeSet = false;
	let css = false; // G96 constant cutting speed
	let feed = null; // mm/min under G94, mm/rev under G95
	let feedKnown = false;
	let spindle = null; // rpm from an S literal
	let spindleKnown = false;
	let diamMode = 'off'; // 'off' | 'on' (DIAMON) | '90' (DIAM90)
	let diamAxisSpecific = false; // DIAMONA family seen

	// --- Totals ------------------------------------------------------
	let feedDistance = 0;
	let rapidDistance = 0;
	let feedSeconds = 0;
	let rapidSeconds = 0;
	let dwellSeconds = 0;
	let dwellCount = 0;
	let interpretedBlocks = 0;
	const uninterpreted = [];
	const uninterpretedByKind = {};
	let controlFlowBlocks = 0;
	const toolBuckets = new Map(); // tool display | null -> bucket
	const bucketFor = (tool) => {
		if (!toolBuckets.has(tool)) {
			toolBuckets.set(tool, { tool, seconds: 0, feedDistance: 0, rapidDistance: 0 });
		}
		return toolBuckets.get(tool);
	};
	const markUninterpreted = (kind, li, detail) => {
		uninterpreted.push({ kind, line: li + 1, detail: detail || null });
		uninterpretedByKind[kind] = (uninterpretedByKind[kind] || 0) + 1;
	};

	// Diameter factors for the transverse axis X (manual §2.8.4.6):
	// programmed absolute positions are diameter values whenever
	// DIAMON or DIAM90 is active; a G91 increment is a diameter
	// under DIAMON and a radius under DIAM90.
	const posFactorX = () => (diamMode === 'off' ? 1 : 0.5);
	const deltaFactorX = (mode) =>
		mode === 'G91' ? (diamMode === 'on' ? 0.5 : 1) : posFactorX();
	const axisDeltaFactor = (axis, mode) =>
		axis === 'X' ? deltaFactorX(mode) : 1;

	// Effective feed in mm/min, or null when it cannot be known.
	const effectiveFeed = () => {
		if (!feedKnown || feed === null) {
			return null;
		}
		if (css) {
			return null; // rpm follows the diameter — not static
		}
		if (feedMode === 'G95') {
			return spindleKnown && spindle !== null ? feed * spindle : null;
		}
		return feed;
	};

	for (let li = 0; li < lines.length; li++) {
		const rawLine = lines[li];
		const trimmed = rawLine.trim();
		if (trimmed === '' || trimmed.startsWith('%')) {
			continue;
		}
		if (/^[ \t]*(N[0-9]+[ \t]+)?(DEFINE|PROC)\b/i.test(rawLine)) {
			continue;
		}

		// Whole-block exclusions first: a cycle call or a
		// subprogram call produces motion this interpreter does
		// not expand.
		if (cycleLines.has(li)) {
			markUninterpreted('cycle', li, cycleLines.get(li));
			continue;
		}
		if (subprogramLines.has(li)) {
			markUninterpreted('subprogram', li, subprogramLines.get(li));
			continue;
		}

		const tokens = scanBlockWords(rawLine);
		const gCodes = tokens.filter((t) => t.type === 'g').map((t) => t.value);
		const addr = new Map(); // letter -> token (last one wins)
		for (const t of tokens) {
			if (t.type === 'addr') {
				addr.set(t.letter, t);
			}
		}
		const keywords = new Set(
			tokens.filter((t) => t.type === 'keyword').map((t) => t.word)
		);

		// A programmable-frame command block: its axis words are
		// frame parameters, not motion. The frame itself is
		// applied through the frameStateAt checkpoints.
		if (
			[...keywords].some((w) => FRAME_COMMAND_WORDS.has(w)) ||
			gCodes.includes(58) ||
			gCodes.includes(59)
		) {
			continue;
		}

		// A CALL / MCALL whose name the call collector could not
		// see (a quoted name is blanked as a string there) still
		// runs an unknown subprogram: count it, with the name
		// taken from the original line.
		if (keywords.has('CALL') || keywords.has('MCALL')) {
			const m = /\b(?:CALL|MCALL)\b[ \t]*"?([A-Za-z_][A-Za-z0-9_]*)/.exec(
				origLines[li] || ''
			);
			markUninterpreted('subprogram', li, m ? m[1] : 'CALL');
			continue;
		}
		if ([...keywords].some((w) => CONTROL_KEYWORDS.has(w))) {
			controlFlowBlocks++;
		}
		if (keywords.has('DIAMON')) {
			diamMode = 'on';
		} else if (keywords.has('DIAM90')) {
			diamMode = '90';
		} else if (keywords.has('DIAMOF')) {
			diamMode = 'off';
		}
		if (
			keywords.has('DIAMONA') ||
			keywords.has('DIAM90A') ||
			keywords.has('DIAMOFA')
		) {
			diamAxisSpecific = true;
		}

		// Modal updates that also govern this block.
		let blockMotion = null;
		for (const g of gCodes) {
			if (g === 0 || g === 1 || g === 2 || g === 3) {
				blockMotion = `G${g}`;
			} else if (g === 90 || g === 91) {
				dimMode = `G${g}`;
				dimSet = true;
			} else if (g === 17 || g === 18 || g === 19) {
				plane = `G${g}`;
				planeSet = true;
			} else if (g === 93 || g === 94 || g === 95) {
				feedMode = `G${g}`;
				feedModeSet = true;
			} else if (g === 96) {
				css = true;
				feedModeSet = true;
			} else if (g === 97) {
				css = false;
				feedModeSet = true;
			}
		}
		if (tokens.some((t) => t.type === 'keyword' && (t.word === 'CIP'))) {
			blockMotion = 'CIP';
		}
		if (gCodes.includes(33)) {
			blockMotion = 'G33';
		}
		const effectiveMotion = blockMotion || motion;
		if (blockMotion) {
			motion = blockMotion;
		}
		const suppressed =
			gCodes.includes(53) || keywords.has('SUPA');

		// --- Dwell (G4): F is seconds, S is spindle revolutions,
		// and neither touches the modal feed / spindle (manual
		// §2.14.7). -----------------------------------------------
		if (gCodes.includes(4)) {
			const fTok = addr.get('F');
			const sTok = addr.get('S');
			if (fTok && fTok.literal) {
				dwellSeconds += fTok.value;
				dwellCount++;
				interpretedBlocks++;
				bucketFor(toolAtLine(li)).seconds += fTok.value;
				if (segments) {
					segments.push({
						line: li,
						kind: 'dwell',
						motion: 'G4',
						from: { ...pos },
						to: { ...pos },
						feed: null,
						secs: fTok.value,
						arc: null
					});
				}
			} else if (sTok) {
				markUninterpreted('dwell-revolutions', li, 'G4 S…');
			} else if (fTok) {
				markUninterpreted('expression', li, 'G4 F…');
			} else {
				markUninterpreted('dwell', li, 'G4');
			}
			continue;
		}

		// Feed / spindle updates (a feed word in the same block
		// governs that block's move).
		const fTok = addr.get('F');
		if (fTok && fTok.hasValue) {
			if (fTok.literal) {
				feed = fTok.value;
				feedKnown = true;
			} else {
				feedKnown = false;
			}
		}
		const sTok = addr.get('S');
		if (sTok && sTok.hasValue) {
			if (sTok.literal) {
				spindle = sTok.value;
				spindleKnown = true;
			} else {
				spindleKnown = false;
			}
		}

		// Does the block move anything?
		const axisToks = AXES.filter((a) => addr.has(a) && addr.get(a).hasValue);
		const hasCenter =
			addr.has('I') || addr.has('J') || addr.has('K') || addr.has('CR');
		const isArc = effectiveMotion === 'G2' || effectiveMotion === 'G3';
		if (axisToks.length === 0 && !(isArc && hasCenter)) {
			continue; // modal-only block: not motion-relevant
		}

		const bucket = bucketFor(toolAtLine(li));
		const frame = suppressed ? IDENTITY_FRAME : frameAtLine(li);

		// Position targets in programmed values, per axis.
		// Returns { target, deltaKnown } — target is the new
		// programmed position (null when it stays unknown).
		const axisTarget = (axis) => {
			const tok = addr.get(axis);
			if (!tok) {
				return { present: false, target: pos[axis], delta: 0 };
			}
			if (!tok.literal) {
				return { present: true, expression: true };
			}
			if (dimMode === 'G91') {
				return {
					present: true,
					target: pos[axis] === null ? null : pos[axis] + tok.value,
					delta: tok.value
				};
			}
			return {
				present: true,
				target: tok.value,
				delta: pos[axis] === null ? null : tok.value - pos[axis]
			};
		};
		const targets = {};
		let hasExpression = false;
		for (const a of AXES) {
			targets[a] = axisTarget(a);
			if (targets[a].expression) {
				hasExpression = true;
			}
		}
		const applyTargets = () => {
			for (const a of AXES) {
				if (targets[a].present && !targets[a].expression) {
					pos[a] = targets[a].target;
				}
			}
		};

		if (hasExpression) {
			markUninterpreted('expression', li, 'axis value');
			applyTargets();
			continue;
		}
		if (diamAxisSpecific && axisToks.includes('X')) {
			markUninterpreted('diameter-programming', li, 'DIAMONA…');
			applyTargets();
			continue;
		}

		// --- Unsupported or unknown motion modes ------------------
		if (effectiveMotion === 'CIP' || effectiveMotion === 'G33') {
			markUninterpreted('unsupported-motion', li, effectiveMotion);
			applyTargets();
			continue;
		}
		if (keywords.has('CT')) {
			markUninterpreted('unsupported-motion', li, 'CT');
			applyTargets();
			continue;
		}
		if (!effectiveMotion) {
			markUninterpreted('no-motion-mode', li, null);
			applyTargets();
			continue;
		}

		// --- Linear moves (G0 / G1) --------------------------------
		if (effectiveMotion === 'G0' || effectiveMotion === 'G1') {
			// Machine-space delta. An axis whose start position is
			// not yet known contributes no measurable travel; when
			// NO axis has been positioned yet, the block simply
			// establishes the program's start point (the usual
			// convention) and counts as interpreted with zero
			// travel for the unknown axes. Once some axis is
			// known, an unknown delta means real travel is being
			// missed, and the block is honestly uninterpreted.
			const virgin = AXES.every((a) => pos[a] === null);
			const d = { X: 0, Y: 0, Z: 0 };
			let unknownDelta = false;
			for (const a of AXES) {
				if (!targets[a].present) {
					continue;
				}
				if (targets[a].delta === null || targets[a].delta === undefined) {
					if (!virgin) {
						unknownDelta = true;
					}
					continue;
				}
				d[a] = targets[a].delta * axisDeltaFactor(a, dimMode);
			}
			if (unknownDelta) {
				markUninterpreted('no-start-position', li, null);
				applyTargets();
				continue;
			}
			const machine = transformDelta(frame, d);
			if (machine === null) {
				markUninterpreted('frame', li, null);
				applyTargets();
				continue;
			}
			const dist = Math.hypot(machine.X, machine.Y, machine.Z);
			const fromPos = { ...pos };
			applyTargets();
			if (effectiveMotion === 'G0') {
				const secs = (dist / rapidRate) * 60;
				rapidDistance += dist;
				rapidSeconds += secs;
				bucket.seconds += secs;
				bucket.rapidDistance += dist;
				interpretedBlocks++;
				if (segments) {
					segments.push({
						line: li,
						kind: 'rapid',
						motion: 'G0',
						from: fromPos,
						to: { ...pos },
						feed: null,
						secs,
						arc: null
					});
				}
				continue;
			}
			// G1: a feed move is only priced when its feed is known.
			if (feedMode === 'G93') {
				markUninterpreted('inverse-time-feed', li, 'G93');
				continue;
			}
			const eff = effectiveFeed();
			if (eff === null || eff <= 0) {
				markUninterpreted('no-feed', li, css ? 'G96' : feedMode);
				continue;
			}
			const secs = (dist / eff) * 60;
			feedDistance += dist;
			feedSeconds += secs;
			bucket.seconds += secs;
			bucket.feedDistance += dist;
			interpretedBlocks++;
			if (segments) {
				segments.push({
					line: li,
					kind: 'feed',
					motion: 'G1',
					from: fromPos,
					to: { ...pos },
					feed: eff,
					secs,
					arc: null
				});
			}
			continue;
		}

		// --- Arcs (G2 / G3) -----------------------------------------
		const P = PLANES[plane];
		const startM = {}; // machine-space start, per axis
		for (const a of AXES) {
			startM[a] =
				pos[a] === null ? null : pos[a] * (a === 'X' ? posFactorX() : 1);
		}
		if (startM[P.u] === null || startM[P.v] === null) {
			markUninterpreted('no-start-position', li, null);
			applyTargets();
			continue;
		}
		if (keywords.has('TURN')) {
			markUninterpreted('arc-turns', li, 'TURN');
			applyTargets();
			continue;
		}
		if (addr.has('AR')) {
			markUninterpreted('arc-opening-angle', li, 'AR');
			applyTargets();
			continue;
		}
		if (addr.has('AP') || addr.has('RP')) {
			markUninterpreted('arc-polar', li, 'AP/RP');
			applyTargets();
			continue;
		}
		// End point in machine space.
		const endM = {};
		let endUnknown = false;
		for (const a of AXES) {
			if (!targets[a].present) {
				endM[a] = startM[a];
				continue;
			}
			if (dimMode === 'G91') {
				endM[a] =
					startM[a] === null
						? null
						: startM[a] + targets[a].delta * axisDeltaFactor(a, dimMode);
			} else {
				endM[a] = targets[a].target * (a === 'X' ? posFactorX() : 1);
			}
			if (endM[a] === null) {
				endUnknown = true;
			}
		}
		if (endUnknown) {
			markUninterpreted('no-start-position', li, null);
			applyTargets();
			continue;
		}

		// Center: from I/J/K offsets (incremental from the start,
		// radius-valued — manual §2.9.6.2) or from CR (manual
		// §2.9.6.3: CR>0 → sweep ≤ 180°, CR<0 → sweep > 180°).
		const su = startM[P.u];
		const sv = startM[P.v];
		const eu = endM[P.u];
		const ev = endM[P.v];
		let center = null;
		let radius = null;
		const iuTok = addr.get(P.iu);
		const ivTok = addr.get(P.iv);
		const crTok = addr.get('CR');
		if (iuTok || ivTok) {
			if ((iuTok && !iuTok.literal) || (ivTok && !ivTok.literal)) {
				markUninterpreted('expression', li, 'arc center');
				applyTargets();
				continue;
			}
			center = {
				u: su + (iuTok ? iuTok.value : 0),
				v: sv + (ivTok ? ivTok.value : 0)
			};
			radius = Math.hypot(su - center.u, sv - center.v);
			if (radius <= EPS) {
				markUninterpreted('invalid-arc', li, 'zero radius');
				applyTargets();
				continue;
			}
		} else if (crTok) {
			if (!crTok.literal) {
				markUninterpreted('expression', li, 'CR');
				applyTargets();
				continue;
			}
			const R = crTok.value;
			const chord = Math.hypot(eu - su, ev - sv);
			if (chord <= EPS || chord > 2 * Math.abs(R) + 1e-9) {
				markUninterpreted('invalid-arc', li, 'CR');
				applyTargets();
				continue;
			}
			const mx = (su + eu) / 2;
			const mz = (sv + ev) / 2;
			const h = Math.sqrt(Math.max(0, R * R - (chord / 2) * (chord / 2)));
			const ux = (eu - su) / chord;
			const uv = (ev - sv) / chord;
			// The two candidate centers; exactly one gives a
			// sweep on the side of 180° that the sign of CR asks
			// for (for the direction G2/G3 prescribes).
			const candidates = [
				{ u: mx - uv * h, v: mz + ux * h },
				{ u: mx + uv * h, v: mz - ux * h }
			];
			const sweepFor = (c) => {
				const a0 = Math.atan2(sv - c.v, su - c.u);
				const a1 = Math.atan2(ev - c.v, eu - c.u);
				let raw = a1 - a0;
				while (raw <= -Math.PI) {
					raw += 2 * Math.PI;
				}
				while (raw > Math.PI) {
					raw -= 2 * Math.PI;
				}
				if (effectiveMotion === 'G3') {
					return raw <= 0 ? raw + 2 * Math.PI : raw;
				}
				return raw >= 0 ? 2 * Math.PI - raw : -raw;
			};
			const wantMajor = R < 0;
			center =
				candidates.find((c) => (sweepFor(c) > Math.PI) === wantMajor) ||
				candidates[0];
			radius = Math.abs(R);
		} else {
			markUninterpreted('arc-no-center', li, null);
			applyTargets();
			continue;
		}

		// Sweep angle in the (u, v) plane. (u, v) is right-handed
		// about the plane normal, so G3 is counter-clockwise and
		// G2 clockwise, as programmed.
		const fullCircle =
			Math.abs(eu - su) <= EPS && Math.abs(ev - sv) <= EPS;
		let sweep;
		if (fullCircle) {
			sweep = 2 * Math.PI;
		} else {
			const a0 = Math.atan2(sv - center.v, su - center.u);
			const a1 = Math.atan2(ev - center.v, eu - center.u);
			let raw = a1 - a0;
			while (raw <= -Math.PI) {
				raw += 2 * Math.PI;
			}
			while (raw > Math.PI) {
				raw -= 2 * Math.PI;
			}
			if (effectiveMotion === 'G3') {
				sweep = raw <= 0 ? raw + 2 * Math.PI : raw;
			} else {
				sweep = raw >= 0 ? 2 * Math.PI - raw : -raw;
			}
		}
		const arcLen = radius * sweep;
		const helical = endM[P.w] !== null && startM[P.w] !== null
			? endM[P.w] - startM[P.w]
			: 0;
		const factors = arcFrameFactors(frame, P.u, P.v, P.w);
		if (factors === null) {
			markUninterpreted('scaled-frame', li, null);
			applyTargets();
			continue;
		}
		const dist = Math.hypot(arcLen * factors.plane, helical * factors.w);
		const fromPos = { ...pos };
		applyTargets();
		if (feedMode === 'G93') {
			markUninterpreted('inverse-time-feed', li, 'G93');
			continue;
		}
		const eff = effectiveFeed();
		if (eff === null || eff <= 0) {
			markUninterpreted('no-feed', li, css ? 'G96' : feedMode);
			continue;
		}
		const secs = (dist / eff) * 60;
		feedDistance += dist;
		feedSeconds += secs;
		bucket.seconds += secs;
		bucket.feedDistance += dist;
		interpretedBlocks++;
		if (segments) {
			// The center was computed in machine space; convert it
			// back to programmed values (only the diameter factor
			// on X differs) so playback interpolates in the same
			// coordinates as the from/to positions.
			const fu = P.u === 'X' ? posFactorX() : 1;
			const fv = P.v === 'X' ? posFactorX() : 1;
			segments.push({
				line: li,
				kind: 'arc',
				motion: effectiveMotion,
				from: fromPos,
				to: { ...pos },
				feed: eff,
				secs,
				arc: {
					plane,
					u: P.u,
					v: P.v,
					w: P.w,
					center: { u: center.u / fu, v: center.v / fv },
					sweep,
					// Under diameter programming the machine-space
					// circle is an ellipse in programmed values;
					// interpolating it as a circle in programmed
					// space is approximate (endpoints stay exact).
					approx: fu !== 1 || fv !== 1
				}
			});
		}
	}

	const totalMotionBlocks =
		interpretedBlocks + uninterpreted.length;
	const assumptions = [];
	if (!dimSet) {
		assumptions.push(
			'G90 (absolute dimensions) assumed — the program never sets G90/G91.'
		);
	}
	if (!planeSet) {
		assumptions.push(
			'G17 (XY plane) assumed — the program never sets G17/G18/G19.'
		);
	}
	if (!feedModeSet) {
		assumptions.push(
			'G94 (feed in mm/min) assumed — the program never sets a feed mode.'
		);
	}

	return {
		feedDistance,
		rapidDistance,
		feedSeconds,
		rapidSeconds,
		dwellSeconds,
		dwellCount,
		interpretedBlocks,
		uninterpreted,
		uninterpretedByKind,
		coverage:
			totalMotionBlocks === 0
				? null
				: interpretedBlocks / totalMotionBlocks,
		perTool: [...toolBuckets.values()].filter(
			(b) => b.seconds > 0 || b.feedDistance > 0 || b.rapidDistance > 0
		),
		toolChanges,
		assumptions,
		controlFlowBlocks,
		endPosition: { X: pos.X, Y: pos.Y, Z: pos.Z },
		...(segments ? { segments } : {})
	};
}

module.exports = { interpretProgram, scanBlockWords };
