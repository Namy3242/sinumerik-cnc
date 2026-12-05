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
// counted as uninterpreted ('no-start-position'). Motion that is
// counted but not expanded — a cycle, a subprogram call, every
// execution of a modal MCALL — invalidates the state it may
// have changed (positions always; feed and spindle for
// subprogram calls), so later blocks are never priced from
// values the call could have replaced.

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

/** The end of the balanced bracket group that starts at `pos`. */
function bracketEnd(line, pos) {
	const open = line[pos];
	const close = open === '(' ? ')' : ']';
	let depth = 0;
	let k = pos;
	while (k < line.length) {
		if (line[k] === open) {
			depth++;
		} else if (line[k] === close) {
			depth--;
			if (depth === 0) {
				return k + 1;
			}
		}
		k++;
	}
	return k;
}

/**
 * The end of the expression that starts at `pos`: a sequence of
 * terms (identifiers, numbers, balanced parenthesised groups)
 * joined by arithmetic operators. Consuming the WHOLE expression
 * matters: if the scanner resumed inside it, the tail of an
 * identifier such as the "X10" in "OFFSET_X10" would be read as
 * a fresh literal address and silently replace the expression.
 * Two term shapes need care for the same reason:
 * - a function call or index directly after an identifier —
 *   SIN(X10), $AA_IM[X10] — is a suffix of that term, not a new
 *   term: the bracketed contents belong to the expression even
 *   though a term was just completed;
 * - a system variable starts with "$" ($AA_IM, $TC_DP…), which
 *   is part of the term that follows it, not a term of its own.
 */
// NC word operators (Job Planning §1.7): they continue an
// expression exactly like symbolic operators do. A scanner
// that does not know them stops mid-expression — X=10 DIV 2
// reads as the literal 10, and X=R1 DIV X10 lets the trailing
// X10 be scanned as a fresh literal address.
const WORD_OPERATORS = new Set([
	'DIV', 'MOD', 'AND', 'OR', 'XOR', 'B_AND', 'B_OR', 'B_XOR'
]);

function expressionEnd(line, pos) {
	let k = pos;
	let needOperator = false;
	let canSuffix = false; // the last term can take a (…)/[…] suffix
	for (;;) {
		while (k < line.length && (line[k] === ' ' || line[k] === '\t')) {
			k++;
		}
		const ch = line[k];
		if (ch === undefined) {
			break;
		}
		if (/[+\-*/%^]/.test(ch)) {
			k++;
			needOperator = false;
			canSuffix = false;
			continue;
		}
		if ((ch === '(' || ch === '[') && canSuffix) {
			// Function-call / index suffix of the preceding
			// identifier (suffixes can chain: $A[1][2]).
			k = bracketEnd(line, k);
			needOperator = true;
			continue;
		}
		if (needOperator && /[A-Za-z_]/.test(ch)) {
			// A word operator continues the expression; any
			// other word after a completed term is a new word
			// and ends it (handled by the break below).
			const wm = /^[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(k));
			if (wm && WORD_OPERATORS.has(wm[0].toUpperCase())) {
				k += wm[0].length;
				needOperator = false;
				canSuffix = false;
				continue;
			}
		}
		if (needOperator) {
			break;
		}
		if (ch === '$') {
			k++;
			continue;
		}
		if (/[A-Za-z_]/.test(ch)) {
			while (k < line.length && /[A-Za-z0-9_]/.test(line[k])) {
				k++;
			}
			needOperator = true;
			canSuffix = true;
			continue;
		}
		if (/[0-9.]/.test(ch)) {
			while (k < line.length && /[0-9.]/.test(line[k])) {
				k++;
			}
			needOperator = true;
			canSuffix = false;
			continue;
		}
		if (ch === '(' || ch === '[') {
			k = bracketEnd(line, k);
			needOperator = true;
			canSuffix = false;
			continue;
		}
		break;
	}
	return k;
}

/**
 * Parse the value after an address letter, starting at `pos`.
 * Returns { hasValue, literal, value, next }:
 * - a simple numeric literal (sign, digits, one decimal point)
 *   directly after the letter (or after `=`) is a literal;
 * - `=` followed by a letter / parenthesis, or an arithmetic
 *   operator after a number (immediately, or after spaces —
 *   "X=10 + 5" is an expression, not the literal 10), marks an
 *   expression: the value is not evaluated (literal: false) and
 *   the whole expression is consumed, so the scanner never
 *   resumes inside it;
 * - no `=` and a letter (or end of block) next means the address
 *   carries no value at all (e.g. the axes in "MIRROR X").
 */
function parseValue(line, pos) {
	let k = pos;
	while (k < line.length && (line[k] === ' ' || line[k] === '\t')) {
		k++;
	}
	let hadEquals = false;
	if (line[k] === '=') {
		hadEquals = true;
		k++;
		while (k < line.length && (line[k] === ' ' || line[k] === '\t')) {
			k++;
		}
	}
	const ch = line[k];
	if (ch === undefined || /[A-Za-z]/.test(ch) || ch === '(' || ch === '[') {
		if (!hadEquals) {
			return { hasValue: false, literal: false, value: null, next: pos };
		}
		return { hasValue: true, literal: false, value: null, next: expressionEnd(line, k) };
	}
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(EX[+-]?\d+)?/i.exec(line.slice(k));
	if (!m) {
		if (hadEquals) {
			// e.g. X=-R1: an expression starting with an operator.
			return { hasValue: true, literal: false, value: null, next: expressionEnd(line, k) };
		}
		return { hasValue: false, literal: false, value: null, next: pos };
	}
	const endNum = k + m[0].length;
	const nextCh = line[endNum];
	let look = endNum;
	while (line[look] === ' ' || line[look] === '\t') {
		look++;
	}
	const spacedCh = line[look];
	const wordAt = (p) => {
		const wm = /^[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(p));
		return wm ? wm[0].toUpperCase() : null;
	};
	if (
		(nextCh !== undefined &&
			(/[+\-*/%^(\[]/.test(nextCh) || WORD_OPERATORS.has(wordAt(endNum)))) ||
		(look > endNum && spacedCh !== undefined &&
			(/[+\-*/%^]/.test(spacedCh) || WORD_OPERATORS.has(wordAt(look))))
	) {
		// An expression that starts with a number, e.g. X10+5 or
		// X=10 + 5 or X=10 DIV 2. Consume it whole (see
		// expressionEnd).
		return { hasValue: true, literal: false, value: null, next: expressionEnd(line, endNum) };
	}
	// An EX exponent belongs to the literal (X=10EX-2 is 0.1,
	// not 10 followed by a word).
	const value = m[2]
		? parseFloat(m[1]) * Math.pow(10, parseInt(m[2].slice(2), 10))
		: parseFloat(m[1]);
	return { hasValue: true, literal: true, value, next: endNum };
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
		if (run === 'DIAM' && line.slice(j, j + 2) === '90' && !/[0-9]/.test(line[j + 2] || '')) {
			// DIAM90 / DIAM90A are single keywords whose name ends
			// in digits; the letter run alone would reduce them
			// to a meaningless "DIAM" and drop the mode entirely.
			let end = j + 2;
			let word = 'DIAM90';
			if (
				(line[end] || '').toUpperCase() === 'A' &&
				!/[0-9]/.test(line[end + 1] || '')
			) {
				word = 'DIAM90A';
				end++;
			}
			tokens.push({ type: 'keyword', word });
			i = end;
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
	mirror: { X: false, Y: false, Z: false },
	translation: { X: 0, Y: 0, Z: 0 }
};

// Lines that may carry a programmable-frame command and therefore
// need a frameStateAt checkpoint (frames.js itself is the
// authority on what the command does; this only decides where the
// state can change). The match must be at least as permissive as
// the frame parser: case-insensitive, and G58/G59 with the
// zero-padded aliases (G058/G059) the parser accepts — a missed
// trigger means no checkpoint and silently unscaled distances.
const FRAME_TRIGGER =
	/(?:\bA?TRANS|\bA?ROT|\bA?SCALE|\bA?MIRROR|G0*5[89](?![0-9]))/i;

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

// Frame states whose components are partly unknown cannot be
// compared by value: TRANS X=R1 and TRANS X=R2 both serialize
// their X translation as null, yet they are different frames
// and the travel between them depends on R2-R1. Such a state is
// therefore identified by identity (a per-state uid) instead of
// by its values, so a checkpoint change between two unknown
// frames still triggers a rebase — whose null-aware arithmetic
// then invalidates exactly the coordinates that depend on the
// unknown components.
const frameUids = new WeakMap();
let nextFrameUid = 1;

/** A comparable signature of everything that defines a frame. */
function frameSignature(state) {
	const r = state.rotation || { x: 0, y: 0, z: 0 };
	const t = state.translation || { X: 0, Y: 0, Z: 0 };
	const values = [
		state.isIdentity,
		state.rotationKnown,
		r.x, r.y, r.z,
		state.scale.X, state.scale.Y, state.scale.Z,
		state.mirror.X, state.mirror.Y, state.mirror.Z,
		t.X, t.Y, t.Z
	];
	const hasUnknown =
		state.rotationKnown === false ||
		values.some((v) => v === null || v === undefined);
	if (hasUnknown) {
		if (!frameUids.has(state)) {
			frameUids.set(state, nextFrameUid++);
		}
		return `unknown-frame-${frameUids.get(state)}`;
	}
	return values.join('|');
}

/**
 * Re-express `pos` (programmed values in the `oldF` frame, X
 * possibly a diameter value) in the `newF` frame, in place.
 * Transforming only the programmed DELTA of the next move is
 * valid while the frame stays unchanged; once the frame changes,
 * the stored position belongs to the old frame's coordinates —
 * e.g. after TRANS X100, reaching X0 takes 100 mm of travel, not
 * zero. The rebase is the affine map p' = A·p + c with
 * A = Lnew^-1 · Lold and c = Lnew^-1 · (told − tnew), applied
 * per axis: an axis is rebased when every old coordinate it
 * actually depends on (nonzero entries of its A row, and of its
 * c row) is known, and becomes unknown (null) otherwise —
 * never silently wrong.
 */
function rebasePosition(pos, oldF, newF, posFactorX) {
	if (frameSignature(oldF) === frameSignature(newF)) {
		return;
	}
	const fxOf = (a) => (a === 'X' ? posFactorX : 1);
	const fail = () => {
		for (const a of AXES) {
			pos[a] = null;
		}
	};
	// An unknown ROTATION mixes every axis into every other, and
	// a zero scale in the new frame has no inverse: then nothing
	// can be said. An unknown SCALE, by contrast, only poisons
	// the matrix entries it actually multiplies. Those entries
	// are carried as null below, and each output axis is
	// evaluated against its real dependencies, so an axis the
	// unknown scale never touches keeps its position.
	if (
		!oldF.rotationKnown ||
		!newF.rotationKnown ||
		AXES.some((a) => newF.scale[a] === 0)
	) {
		fail();
		return;
	}
	// Null-aware arithmetic: an unknown factor times a
	// (numerically) exact zero is an exact zero; any other
	// product with an unknown factor stays unknown.
	const mulN = (a, b) => {
		if (a !== null && b !== null) {
			return a * b;
		}
		const other = a === null ? b : a;
		return other !== null && Math.abs(other) <= EPS ? 0 : null;
	};
	const sumN = (terms) => {
		let v = 0;
		for (const t of terms) {
			if (t === null) {
				return null;
			}
			v += t;
		}
		return v;
	};
	// L(f) = R · S · M as a 3x3 (S and M are diagonal, so they
	// scale the columns of R); L(f)^-1 = M · S^-1 · R^T. Where a
	// scale factor is unknown, an entry is null — except where
	// the rotation factor is (numerically) zero, because there
	// the entry is zero whatever the scale turns out to be.
	const lin = (f) => {
		const r = f.rotation || { x: 0, y: 0, z: 0 };
		const R = rpyToMatrix(r.x, r.y, r.z);
		return AXES.map((_, i) =>
			AXES.map((a, j) =>
				f.scale[a] === null
					? Math.abs(R[i][j]) <= EPS
						? 0
						: null
					: R[i][j] * f.scale[a] * (f.mirror[a] ? -1 : 1)
			)
		);
	};
	const linInv = (f) => {
		const r = f.rotation || { x: 0, y: 0, z: 0 };
		const R = rpyToMatrix(r.x, r.y, r.z);
		return AXES.map((a, i) =>
			AXES.map((_, j) =>
				f.scale[a] === null
					? Math.abs(R[j][i]) <= EPS
						? 0
						: null
					: (f.mirror[a] ? -1 : 1) * (1 / f.scale[a]) * R[j][i]
			)
		);
	};
	const Lo = lin(oldF);
	const LnInv = linInv(newF);
	const A = AXES.map((_, i) =>
		AXES.map((_, j) => sumN([0, 1, 2].map((k) => mulN(LnInv[i][k], Lo[k][j]))))
	);
	const tO = oldF.translation || { X: 0, Y: 0, Z: 0 };
	const tN = newF.translation || { X: 0, Y: 0, Z: 0 };
	const dt = AXES.map((a) =>
		tO[a] === null || tN[a] === null ? null : tO[a] - tN[a]
	);
	const c = AXES.map((_, i) =>
		sumN([0, 1, 2].map((k) => mulN(LnInv[i][k], dt[k])))
	);
	const phys = AXES.map((a) => (pos[a] === null ? null : pos[a] * fxOf(a)));
	// Evaluate each output axis against the inputs it actually
	// depends on: a (numerically) zero entry is no dependency,
	// and any entry — known or unknown — times a coordinate that
	// is exactly zero contributes nothing. An axis whose own old
	// coordinate is unknown can therefore still be rebased when
	// the frame maps a KNOWN axis onto it, and an axis is only
	// lost when a real dependency of it is unknown.
	AXES.forEach((a, i) => {
		if (c[i] === null) {
			pos[a] = null;
			return;
		}
		let v = c[i];
		for (let j = 0; j < 3; j++) {
			const aij = A[i][j];
			if (aij !== null && Math.abs(aij) <= EPS) {
				continue;
			}
			if (phys[j] === 0) {
				continue;
			}
			if (aij === null || phys[j] === null) {
				pos[a] = null;
				return;
			}
			v += aij * phys[j];
		}
		pos[a] = v / fxOf(a);
	});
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
	// Comment-stripped lines with string contents intact: the
	// CALL / MCALL fallbacks below match against these, so a
	// quoted subprogram name survives while a call mentioned
	// inside a trailing comment cannot reactivate anything.
	const codeLines = stripComments(text).split('\n');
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

	// Subprogram calls, by line. MCALL is kept separate: it is
	// modal (it re-runs after every traversing block until a
	// bare MCALL cancels it), so the main loop tracks it as
	// state instead of counting the definition line once.
	// A block-position "call" whose name is really a compact NC
	// block — letter+value groups glued together, "G0X0Y0",
	// "G1X10F600", "X10Y20" — is motion, not a call: the word
	// tokenizer of collectSubprogramCalls cannot split it, but
	// scanBlockWords can, and the motion sections below would
	// never see the block if it were swallowed here.
	const isCompactBlockName = (name) =>
		/^([A-Z][0-9]+){2,}$/.test(name.toUpperCase());
	const subprogramLines = new Map(); // lineIndex -> name
	const mcallLines = new Map(); // lineIndex -> name
	for (const call of collectSubprogramCalls(text)) {
		const li = lineOfOffset(call.start);
		if (call.via === 'MCALL') {
			if (!mcallLines.has(li)) {
				mcallLines.set(li, call.name);
			}
			continue;
		}
		if (call.via === 'block' && isCompactBlockName(call.name)) {
			continue;
		}
		if (call.via === 'block' && call.name.toUpperCase() === 'CT') {
			// A standalone CT block selects the tangential-
			// transition arc mode; it is an NC word, not a
			// subprogram call, and must reach the motion-state
			// handling below.
			continue;
		}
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
	let dimModeKnown = true; // false after an unexpanded call
	let plane = 'G17';
	let planeSet = false;
	let feedMode = 'G94'; // 'G94' | 'G95' | 'G93'
	let feedModeSet = false;
	let feedModeKnown = true; // false after an unexpanded call
	let css = false; // G96 constant cutting speed
	let cssKnown = true; // false after an unexpanded call
	let feed = null; // mm/min under G94, mm/rev under G95
	let feedKnown = false;
	let spindle = null; // rpm from an S literal
	let spindleKnown = false;
	let diamMode = 'off'; // 'off' | 'on' (DIAMON) | '90' (DIAM90)
	let diamAxisSpecific = false; // DIAMONA family seen
	// The frame `pos` is expressed in. When a motion block runs
	// under a different frame, the stored position is rebased
	// into it first (see rebasePosition).
	let posFrame = IDENTITY_FRAME;
	// True once any position has been established or invalidated:
	// distinguishes "nothing has moved yet" (a first positioning
	// block establishes the start, zero travel) from "the position
	// was lost" (later travel is honestly unmeasurable).
	let positionKnownOnce = false;
	// The active modal call from MCALL: { kind, name,
	// definedLine } — it re-runs after every traversing block
	// until a bare MCALL cancels it.
	let activeModalCall = null;
	let prevTraversed = false; // previous block moved the tool
	let prevLineIndex = -1;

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

	// State invalidation for motion this interpreter does not
	// expand. A cycle leaves the tool at a position of its own
	// (retraction plane, next pattern hole, …), so positions are
	// unknown afterwards — but the modal feed and spindle survive
	// a cycle, so they are kept. A subprogram call can change
	// anything modal, so the feed and spindle go too. Positions
	// stay unknown until a block re-establishes them; this is
	// NOT the initial state (positionKnownOnce stays true), so
	// the next move is counted 'no-start-position' rather than
	// treated as a zero-travel start establishment.
	const invalidatePositions = () => {
		pos.X = null;
		pos.Y = null;
		pos.Z = null;
		positionKnownOnce = true;
	};
	const invalidateCallState = () => {
		invalidatePositions();
		feedKnown = false;
		spindleKnown = false;
		// An unexpanded subprogram can also switch modal groups:
		// it may leave G95 active, or G96, behind. The stored
		// feedMode / css values are therefore untrusted until a
		// block names the group again — an F or S word alone
		// does not restore them.
		feedModeKnown = false;
		cssKnown = false;
		// The same holds for G90/G91: the stored dimMode is
		// untrusted until a block names the group again.
		dimModeKnown = false;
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
		if (!feedModeKnown || !cssKnown) {
			return null;
		}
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

	// Why a feed cannot be priced, for the coverage report.
	const noFeedDetail = () =>
		!feedModeKnown || !cssKnown
			? 'unknown-mode'
			: css
				? 'G96'
				: feedMode;

	// A modal call (MCALL) re-runs after every traversing
	// block: once a block has traversed, the call has executed
	// — count that execution against the traversing block and
	// invalidate what it may have changed. This runs at the top
	// of the next block (before that block is priced with stale
	// state) and once more after the loop: an execution pending
	// at end of program counts exactly like one followed by
	// another block, so a trailing M30 or blank line cannot
	// change coverage or the final state. (On the block that
	// DEFINED the modal call the execution is the definition
	// line's own count, so only the invalidation applies there.)
	const flushModalExecution = () => {
		if (activeModalCall && prevTraversed) {
			if (prevLineIndex !== activeModalCall.definedLine) {
				markUninterpreted(
					activeModalCall.kind,
					prevLineIndex,
					activeModalCall.name
				);
			}
			if (activeModalCall.kind === 'cycle') {
				invalidatePositions();
			} else {
				invalidateCallState();
			}
		}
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

		flushModalExecution();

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
		const isFrameBlock =
			[...keywords].some((w) => FRAME_COMMAND_WORDS.has(w)) ||
			gCodes.includes(58) ||
			gCodes.includes(59);
		// For the modal-call bookkeeping above: did this block
		// move the tool? (Frame-command blocks carry axis words
		// but traverse nothing.) A center-only arc — a full
		// circle programmed with just I/J/K — carries no axis
		// word at all, yet the tool traverses the whole circle,
		// so it counts too, under the effective (this block's or
		// the modal) motion mode.
		let earlyMotion = motion;
		for (const g of gCodes) {
			if (g === 0 || g === 1 || g === 2 || g === 3) {
				earlyMotion = `G${g}`;
			}
		}
		const traversesArc =
			(earlyMotion === 'G2' || earlyMotion === 'G3') &&
			(addr.has('I') || addr.has('J') || addr.has('K'));
		prevTraversed =
			!isFrameBlock &&
			(AXES.some((a) => addr.has(a) && addr.get(a).hasValue) ||
				traversesArc);
		prevLineIndex = li;

		// Whole-block exclusions: a cycle call or a subprogram
		// call produces motion this interpreter does not expand.
		// Either way the tool ends up somewhere unknown.
		if (cycleLines.has(li)) {
			markUninterpreted('cycle', li, cycleLines.get(li));
			if (/\bMCALL\b/i.test(rawLine)) {
				// A modal cycle definition: the cycle becomes
				// modal and runs after traversing blocks (the
				// pre-hook counts and invalidates then) — it
				// does not execute on its own block.
				activeModalCall = {
					kind: 'cycle',
					name: cycleLines.get(li),
					definedLine: li
				};
			} else {
				invalidatePositions();
			}
			continue;
		}
		if (mcallLines.has(li)) {
			// MCALL definition: the call becomes modal. It is
			// counted once here and once per later traversing
			// block (above); nothing is invalidated yet, because
			// the call only runs after a traversing block.
			activeModalCall = {
				kind: 'subprogram',
				name: mcallLines.get(li),
				definedLine: li
			};
			markUninterpreted('subprogram', li, mcallLines.get(li));
			continue;
		}
		if (subprogramLines.has(li)) {
			markUninterpreted('subprogram', li, subprogramLines.get(li));
			invalidateCallState();
			continue;
		}

		// A programmable-frame command block: its axis words are
		// frame parameters, not motion. The frame itself is
		// applied through the frameStateAt checkpoints.
		if (isFrameBlock) {
			continue;
		}

		// A CALL / MCALL whose name the call collector could not
		// see (a quoted name is blanked as a string there) still
		// runs an unknown subprogram. A bare MCALL is the modal
		// cancellation: it runs nothing and counts nothing.
		if (keywords.has('MCALL')) {
			const m = /\bMCALL\b[ \t]*"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(
				codeLines[li] || ''
			);
			if (m) {
				activeModalCall = {
					kind: 'subprogram',
					name: m[1],
					definedLine: li
				};
				markUninterpreted('subprogram', li, m[1]);
			} else {
				activeModalCall = null;
			}
			continue;
		}
		if (keywords.has('CALL')) {
			const m = /\bCALL\b[ \t]*"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(
				codeLines[li] || ''
			);
			markUninterpreted('subprogram', li, m ? m[1] : 'CALL');
			invalidateCallState();
			continue;
		}
		if ([...keywords].some((w) => CONTROL_KEYWORDS.has(w))) {
			controlFlowBlocks++;
		}
		{
			const newDiamMode = keywords.has('DIAMON')
				? 'on'
				: keywords.has('DIAM90')
					? '90'
					: keywords.has('DIAMOF')
						? 'off'
						: diamMode;
			if (newDiamMode !== diamMode) {
				// Switching between diameter and radius
				// programming changes the unit of the stored X
				// position: the physical point stays, its
				// programmed value does not (a diameter 100 is
				// the radius 50). DIAMON <-> DIAM90 share the
				// absolute factor, so only a change across the
				// 'off' boundary rescales.
				if (pos.X !== null) {
					const oldFactor = diamMode === 'off' ? 1 : 0.5;
					const newFactor = newDiamMode === 'off' ? 1 : 0.5;
					if (oldFactor !== newFactor) {
						pos.X = (pos.X * oldFactor) / newFactor;
					}
				}
				diamMode = newDiamMode;
			}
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
				dimModeKnown = true;
			} else if (g === 17 || g === 18 || g === 19) {
				plane = `G${g}`;
				planeSet = true;
			} else if (g === 93 || g === 94 || g === 95) {
				feedMode = `G${g}`;
				feedModeSet = true;
				feedModeKnown = true;
				if (g !== 93) {
					// G94/G95 replace G96 in group 15: constant
					// cutting speed is off once either is named,
					// whether or not it was on. The stored S was
					// a cutting speed (m/min), not an rpm, only
					// while css was actually on — drop it then so
					// it is never reused as an rpm. (An S word
					// later in this same block is applied after
					// this loop and wins, as it should.)
					if (css) {
						spindle = null;
						spindleKnown = false;
					}
					css = false;
					cssKnown = true;
				}
			} else if (g === 96) {
				css = true;
				cssKnown = true;
				feedModeSet = true;
			} else if (g === 97) {
				if (css) {
					spindle = null;
					spindleKnown = false;
				}
				css = false;
				cssKnown = true;
				feedModeSet = true;
			}
		}
		if (tokens.some((t) => t.type === 'keyword' && (t.word === 'CIP'))) {
			blockMotion = 'CIP';
		}
		if (keywords.has('CT')) {
			blockMotion = 'CT';
		}
		if (gCodes.includes(33)) {
			blockMotion = 'G33';
		}
		const effectiveMotion = blockMotion || motion;
		if (blockMotion) {
			motion = blockMotion;
		}
		// Only SUPA suppresses the programmable frame for this
		// block. G53 suppresses just the settable work offset,
		// which this interpreter never applies — the programmable
		// frame (e.g. an active SCALE) still acts on a G53 block.
		const suppressed = keywords.has('SUPA');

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
		// The stored position is expressed in the frame of the
		// block that established it. Under a different frame the
		// same physical point has different coordinates, so
		// rebase before any delta is taken from it — and before
		// the G74 / G75 handling below clears axes, so the axes
		// are cleared in the CURRENT frame's coordinates rather
		// than the old frame's (where a cleared X would leave a
		// retained Y to resurrect it at the next rebase).
		if (frameSignature(frame) !== frameSignature(posFrame)) {
			rebasePosition(pos, posFrame, frame, posFactorX());
			posFrame = frame;
		}

		// G74 / G75 (approach reference point / fixed point) are
		// non-modal special motion (G group 2): their axis words
		// do not name the endpoint — the machine's reference
		// point does — so the travel cannot be priced, and the
		// traversed axes end up at a statically unknown position
		// instead of inheriting the previous interpolation mode.
		if (gCodes.includes(74) || gCodes.includes(75)) {
			markUninterpreted(
				'unsupported-motion',
				li,
				gCodes.includes(74) ? 'G74' : 'G75'
			);
			for (const a of axisToks) {
				pos[a] = null;
			}
			positionKnownOnce = true;
			continue;
		}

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
				// The stored position is kept in absolute-mode
				// units — for X, diameter values whenever a
				// diameter mode is active — but a G91 increment
				// is not necessarily in those units: under
				// DIAM90 it is a radius value while the stored
				// X is a diameter value. Convert the increment
				// through the physical travel it makes (delta ×
				// axisDeltaFactor) back into stored units. The
				// travel delta itself is unchanged.
				const storedFactor = axis === 'X' ? posFactorX() : 1;
				const storedIncrement =
					(tok.value * axisDeltaFactor(axis, 'G91')) / storedFactor;
				return {
					present: true,
					target:
						pos[axis] === null ? null : pos[axis] + storedIncrement,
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
					positionKnownOnce = true;
				}
			}
		};

		if (hasExpression) {
			markUninterpreted('expression', li, 'axis value');
			// The expression axis really moved — to a value this
			// interpreter cannot know. Leaving its previous
			// position in place would price the NEXT move from
			// a start it does not have.
			for (const a of AXES) {
				if (targets[a].expression) {
					pos[a] = null;
				}
			}
			positionKnownOnce = true;
			applyTargets();
			continue;
		}
		if (!dimModeKnown) {
			// An unexpanded call may have switched G90/G91, so
			// until a block names the group again an axis word
			// can be read neither as an absolute target nor as
			// an increment — and the axes it names end up at
			// unknown positions either way.
			markUninterpreted('unknown-mode', li, 'G90/G91');
			for (const a of AXES) {
				if (targets[a].present && !targets[a].expression) {
					pos[a] = null;
				}
			}
			positionKnownOnce = true;
			continue;
		}
		if (diamAxisSpecific && axisToks.includes('X')) {
			markUninterpreted('diameter-programming', li, 'DIAMONA…');
			applyTargets();
			continue;
		}

		// --- Unsupported or unknown motion modes ------------------
		// CT is modal like CIP and G33: once selected it governs
		// later axis-only blocks too, so it is part of the motion
		// state (set above), not a per-block keyword check.
		if (
			effectiveMotion === 'CIP' ||
			effectiveMotion === 'G33' ||
			effectiveMotion === 'CT'
		) {
			markUninterpreted('unsupported-motion', li, effectiveMotion);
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
			const virgin =
				!positionKnownOnce && AXES.every((a) => pos[a] === null);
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
			if (feedModeKnown && feedMode === 'G93') {
				markUninterpreted('inverse-time-feed', li, 'G93');
				continue;
			}
			const eff = effectiveFeed();
			if (eff === null || eff <= 0) {
				markUninterpreted('no-feed', li, noFeedDetail());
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
		// A known endpoint does not make the move measurable
		// when an explicitly moved axis starts from an unknown
		// position — the helical rise along the plane normal is
		// the usual case, and its start is checked nowhere else.
		if (targets[P.w].present && startM[P.w] === null) {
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
		if (feedModeKnown && feedMode === 'G93') {
			markUninterpreted('inverse-time-feed', li, 'G93');
			continue;
		}
		const eff = effectiveFeed();
		if (eff === null || eff <= 0) {
			markUninterpreted('no-feed', li, noFeedDetail());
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

	// An MCALL execution still pending at end of program.
	flushModalExecution();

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
