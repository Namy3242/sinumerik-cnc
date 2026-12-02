'use strict';

// Programmable-frame state calculation for SINUMERIK programs.
//
// This module deliberately has no VS Code API dependency so it can be
// unit-tested with plain node (see test/frames.test.js). All positions
// are character offsets into the original document text.
//
// The module answers the question every SINUMERIK programmer asks
// while reading a program: "what does the workpiece coordinate system
// look like at this line?" It replays the frame commands of the file
// up to a given offset and computes the resulting programmable frame
// ($P_PFRAME) on top of the selected settable work offset.
//
// Semantics follow the Siemens Programming Manual (NC Programming,
// 06/2019), section 2.12 "Coordinate transformations (frames)":
//
//   - A substituting (absolute) frame command — TRANS, ROT, SCALE or
//     MIRROR — deletes ALL previously programmed frame statements
//     (section 2.12.2; the NOTICEs in 2.12.3 / 2.12.7 / 2.12.8 say the
//     same for each command). Only the additive forms (ATRANS, AROT,
//     ASCALE, AMIRROR) build on the existing frame. This is the
//     classic SINUMERIK trap: a ROT after a TRANS silently throws
//     the translation away.
//   - The translation is the sum of a coarse component (set by TRANS
//     and G58) and a fine component (set by ATRANS and G59), see
//     section 2.12.4. G58 replaces the coarse value of the specified
//     axes only, G59 replaces the fine value; neither touches the
//     other frame components. ATRANS is the exception: its values
//     are offsets along the axes of the frame as it stands, so the
//     stored fine translation changes by R · S · M · d — after
//     ROT Z90, ATRANS X10 moves the origin in +Y, and after
//     AMIRROR Z, ATRANS Z120 subtracts 120.
//   - ASCALE multiplies the current scale factor (2.12.7).
//   - AMIRROR toggles the mirroring of the specified axes (2.12.8);
//     MIRROR without an axis deactivates mirroring (and, being a
//     substituting command, resets the whole frame).
//   - Rotations use RPY notation with the sequence Z, Y', X''
//     (section 2.12.2), i.e. the rotation matrix is R = Rz·Ry·Rx.
//     An additive rotation is appended to the existing rotation,
//     R := R · Radd. RPL rotates around the axis perpendicular to
//     the active plane (G17 → Z, G18 → Y, G19 → X, section 2.12.5).
//
// Values that are not plain numeric literals (R parameters,
// expressions such as X=R10 or X=10+5) cannot be resolved from the
// program text alone. They are tracked as null ("unknown") and shown
// as "?" instead of being guessed; an unknown component stays
// unknown under additive commands until a substituting command sets
// it again with a literal. The same honesty applies to RPL when the
// file never selects a plane: the power-on plane comes from machine
// data, so the rotation is reported as unknown.
//
// Out of scope: frame variables ($P_PFRAME[...] assignments, CTRANS,
// CFINE), solid-angle rotations (ROTS/AROTS/CROTS), G153, and frames
// set by a called subprogram — like the modal tracker, this module
// only reads the current file.

const { stripComments } = require('./parser');
const { tokenize } = require('./modal');

const AXES = ['X', 'Y', 'Z'];
const FRAME_WORDS = [
	'TRANS',
	'ATRANS',
	'ROT',
	'AROT',
	'SCALE',
	'ASCALE',
	'MIRROR',
	'AMIRROR'
];
const ABSOLUTE_WORDS = new Set(['TRANS', 'ROT', 'SCALE', 'MIRROR']);

/**
 * Return a copy of `text` in which the contents of double-quoted
 * strings are replaced by spaces. Same length as the input, so
 * offsets stay valid. (Same helper as in src/modal.js.)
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

// --- 3x3 rotation matrices (row-major arrays of 9 numbers) -----------

const DEG = Math.PI / 180;

function matIdentity() {
	return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

function matMul(a, b) {
	const out = new Array(9);
	for (let r = 0; r < 3; r++) {
		for (let c = 0; c < 3; c++) {
			out[r * 3 + c] =
				a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
		}
	}
	return out;
}

function matRotAxis(axis, deg) {
	const t = deg * DEG;
	const c = Math.cos(t);
	const s = Math.sin(t);
	if (axis === 'X') {
		return [1, 0, 0, 0, c, -s, 0, s, c];
	}
	if (axis === 'Y') {
		return [c, 0, s, 0, 1, 0, -s, 0, c];
	}
	return [c, -s, 0, s, c, 0, 0, 0, 1]; // Z
}

/** Rotation matrix for RPY angles (degrees): R = Rz·Ry·Rx. */
function rpyToMatrix(rx, ry, rz) {
	return matMul(
		matMul(matRotAxis('Z', rz), matRotAxis('Y', ry)),
		matRotAxis('X', rx)
	);
}

/**
 * Inverse of rpyToMatrix. Returns { x, y, z } in degrees with y in
 * [-90, 90]. At the gimbal singularity (|y| = 90) z is reported as 0
 * and the combined angle lands on x.
 */
function matrixToRpy(m) {
	const clamp = (v) => Math.max(-1, Math.min(1, v));
	const sinY = clamp(-m[6]);
	let x;
	let z;
	const y = Math.asin(sinY) / DEG;
	if (m[6] <= -1 + 1e-9) {
		// y = +90
		x = Math.atan2(m[1], m[2]) / DEG;
		z = 0;
	} else if (m[6] >= 1 - 1e-9) {
		// y = -90
		x = Math.atan2(-m[1], -m[2]) / DEG;
		z = 0;
	} else {
		x = Math.atan2(m[7], m[8]) / DEG;
		z = Math.atan2(m[3], m[0]) / DEG;
	}
	return { x: normAngle(x), y: normAngle(y), z: normAngle(z) };
}

function normAngle(deg) {
	let d = deg;
	while (d > 180) {
		d -= 360;
	}
	while (d <= -180) {
		d += 360;
	}
	return d;
}

function isIdentityMatrix(m) {
	const id = matIdentity();
	return m.every((v, i) => Math.abs(v - id[i]) < 1e-9);
}

// --- Frame command parsing -------------------------------------------

const COMMAND_RE =
	/\b(ATRANS|TRANS|AROT|ROT|ASCALE|SCALE|AMIRROR|MIRROR)\b/gi;
const G58_RE = /G0*(58|59)(?![0-9_])/g;

/**
 * True when the G58/G59 match at `index` in `codeLine` is a real
 * command and not part of an identifier or a label definition.
 * A real G58/G59 stands at the start of the block, after
 * whitespace, or glued to the block number ("N10G59X5"); glued
 * to anything else ("P1G58:", "X=PART1G58X20") it belongs to
 * that identifier or expression. A word that is immediately
 * followed by a colon is a label definition ("G58_LOOP:").
 */
function isG58Command(codeLine, index) {
	if (index > 0) {
		const before = codeLine.slice(0, index);
		if (!/[ \t]$/.test(before) && !/(?:^|[ \t])N[0-9]+$/.test(before)) {
			return false;
		}
	}
	let end = index;
	while (end < codeLine.length && /[A-Za-z0-9_]/.test(codeLine[end])) {
		end++;
	}
	return codeLine[end] !== ':';
}

/**
 * Find the frame commands in one block (one line of code with
 * comments and strings already blanked). Returns a list of
 * { command, start, end, segment } in order of appearance, where
 * `segment` is the text after the command word up to the next frame
 * command or the end of the block — the region its axis assignments
 * are read from.
 */
function findCommands(codeLine) {
	const found = [];
	COMMAND_RE.lastIndex = 0;
	let m;
	while ((m = COMMAND_RE.exec(codeLine)) !== null) {
		found.push({
			command: m[1].toUpperCase(),
			start: m.index,
			end: m.index + m[0].length,
			segStart: m.index + m[0].length
		});
	}
	G58_RE.lastIndex = 0;
	while ((m = G58_RE.exec(codeLine)) !== null) {
		if (!isG58Command(codeLine, m.index)) {
			continue;
		}
		found.push({
			command: `G${m[1]}`,
			start: m.index,
			end: m.index + m[0].length,
			segStart: m.index + m[0].length
		});
	}
	found.sort((a, b) => a.start - b.start);
	for (let i = 0; i < found.length; i++) {
		const segEnd = i + 1 < found.length ? found[i + 1].start : codeLine.length;
		found[i].segment = codeLine.slice(found[i].segStart, segEnd);
		delete found[i].segStart;
	}
	return found;
}

const NUMERIC_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/**
 * Parse the axis assignments of a frame command segment, e.g.
 * " X10 Y=R5 " -> [{ axis: 'X', value: 10 }, { axis: 'Y', value: null }].
 * A value is the number itself for a plain numeric literal, or null
 * when it is an expression or variable that the program text alone
 * cannot resolve. RPL is reported with axis 'RPL'.
 *
 * Only top-level addresses count: an axis letter that belongs to
 * an identifier or a bracketed expression is part of the current
 * value, never a new assignment — "X=OFFSET_X10" and
 * "X=OFFSET1Y20" are each one unknown X, and the Y of
 * "X=$AA_IM[Y]" does not touch the Y component. A value is
 * consumed as a whole: a plain numeric literal may be followed
 * directly by the next address (compact form "X10Y20",
 * "X10.Y20"), while an identifier or expression runs to the
 * next whitespace — its letters are never addresses.
 */
function parseAssignments(segment) {
	const result = [];
	const n = segment.length;
	/** { axis, len } when an address (X/Y/Z/RPL) starts at `i`. */
	const axisAt = (i) => {
		if (
			segment.slice(i, i + 3).toUpperCase() === 'RPL' &&
			!/[A-Za-z_]/.test(segment[i + 3] || '')
		) {
			return { axis: 'RPL', len: 3 };
		}
		const ch = segment[i];
		if (
			(ch === 'X' || ch === 'Y' || ch === 'Z' ||
				ch === 'x' || ch === 'y' || ch === 'z') &&
			!/[A-Za-z_]/.test(segment[i + 1] || '')
		) {
			return { axis: ch.toUpperCase(), len: 1 };
		}
		return null;
	};
	let i = 0;
	let forceAddr = false;
	while (i < n) {
		const prevOk =
			i === 0 || segment[i - 1] === ' ' || segment[i - 1] === '\t' ||
			segment[i - 1] === ')';
		const addr = prevOk || forceAddr ? axisAt(i) : null;
		forceAddr = false;
		if (!addr) {
			i++;
			continue;
		}
		const addrEnd = i + addr.len;
		let j = addrEnd;
		while (segment[j] === ' ' || segment[j] === '\t') {
			j++;
		}
		let hasEq = false;
		if (segment[j] === '=') {
			hasEq = true;
			j++;
			while (segment[j] === ' ' || segment[j] === '\t') {
				j++;
			}
		}
		const valueStart = j;
		// No value of its own: the next address follows at once
		// ("MIRROR X Y" — both axes are valueless).
		if (!hasEq && j > addrEnd && axisAt(j)) {
			result.push({ axis: addr.axis, value: null, raw: '' });
			i = j;
			continue;
		}
		// Consume the value. It ends at whitespace, at the end of
		// the segment, or — while it is still a plain numeric
		// literal — directly at the next address.
		let depth = 0;
		let numeric = true;
		let seenDigit = false;
		let seenDot = false;
		let k = valueStart;
		while (k < n) {
			const ch = segment[k];
			if (ch === '[' || ch === '(') {
				depth++;
				numeric = false;
				k++;
				continue;
			}
			if (ch === ']' || ch === ')') {
				depth = Math.max(0, depth - 1);
				k++;
				continue;
			}
			if (depth > 0) {
				k++;
				continue;
			}
			if (ch === ' ' || ch === '\t') {
				break;
			}
			if (numeric) {
				if (/[0-9]/.test(ch)) {
					seenDigit = true;
					k++;
					continue;
				}
				if (ch === '.' && !seenDot) {
					seenDot = true;
					k++;
					continue;
				}
				if ((ch === '+' || ch === '-') && k === valueStart) {
					k++;
					continue;
				}
				if (seenDigit && axisAt(k)) {
					forceAddr = true;
					break;
				}
				numeric = false;
			}
			k++;
		}
		const raw = segment.slice(valueStart, k).trim();
		result.push({
			axis: addr.axis,
			value: NUMERIC_RE.test(raw) ? parseFloat(raw) : null,
			raw
		});
		i = k;
	}
	return result;
}

// --- State replay ------------------------------------------------------

function zeroVec() {
	return { X: 0, Y: 0, Z: 0 };
}

function identityFrame() {
	return {
		coarse: zeroVec(),
		fine: zeroVec(),
		rotation: matIdentity(),
		rotationKnown: true,
		scale: { X: 1, Y: 1, Z: 1 },
		mirror: { X: false, Y: false, Z: false }
	};
}

function addValue(a, b) {
	return a === null || b === null ? null : a + b;
}

/**
 * Express a displacement programmed with ATRANS in base-frame
 * coordinates. ATRANS values are offsets along the axes of the
 * frame as it stands at that point — rotated, scaled and
 * mirrored — so the stored (fine) translation changes by
 * R · S · M · d (manual 2.12: after a SCALE, an ATRANS offset is
 * scaled as well; after ROT Z90, ATRANS X10 moves the origin in
 * +Y). A component that depends on an unknown rotation or scale
 * becomes unknown (null).
 */
function transformDisplacement(frame, d) {
	const zero = { X: 0, Y: 0, Z: 0 };
	if (AXES.every((a) => d[a] === 0)) {
		return zero;
	}
	if (!frame.rotationKnown) {
		// An unknown rotation mixes every axis into every other.
		return { X: null, Y: null, Z: null };
	}
	const out = {};
	for (let r = 0; r < 3; r++) {
		const axis = AXES[r];
		let sum = 0;
		for (let c = 0; c < 3; c++) {
			const rot = frame.rotation[r * 3 + c];
			if (rot === 0) {
				continue;
			}
			const v = d[AXES[c]];
			if (v === 0) {
				// A zero displacement contributes nothing, however
				// unknown that axis's scale may be.
				continue;
			}
			const scale = frame.scale[AXES[c]];
			if (scale === null || v === null) {
				sum = null;
				break;
			}
			sum += rot * scale * (frame.mirror[AXES[c]] ? -1 : 1) * v;
		}
		out[axis] = sum;
	}
	return out;
}

function mulValue(a, b) {
	return a === null || b === null ? null : a * b;
}

/**
 * The rotation matrix described by a ROT/AROT command's assignments,
 * or null when it cannot be resolved (expression angle, or RPL with
 * no plane selected in the file so far). `plane` is 'G17' | 'G18' |
 * 'G19' | null.
 */
function rotationFromAssignments(assigns, plane) {
	const rpl = assigns.find((a) => a.axis === 'RPL');
	if (rpl) {
		if (rpl.value === null) {
			return null;
		}
		const axis =
			plane === 'G17' ? 'Z' : plane === 'G18' ? 'Y' : plane === 'G19' ? 'X' : null;
		if (!axis) {
			return null;
		}
		return matRotAxis(axis, rpl.value);
	}
	const angle = { X: 0, Y: 0, Z: 0 };
	for (const a of assigns) {
		if (a.axis === 'RPL') {
			continue;
		}
		if (a.value === null) {
			return null;
		}
		angle[a.axis] = a.value;
	}
	return rpyToMatrix(angle.X, angle.Y, angle.Z);
}

/**
 * Apply one frame command to `frame` (mutated). `plane` is the plane
 * selected at that point of the program.
 */
function applyCommand(frame, command, assigns, plane) {
	if (ABSOLUTE_WORDS.has(command)) {
		// A substituting frame command deletes all previously
		// programmed frame statements (manual, section 2.12.2).
		Object.assign(frame, identityFrame());
	}
	switch (command) {
		case 'TRANS':
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					frame.coarse[a.axis] = a.value;
				}
			}
			break;
		case 'ATRANS': {
			const d = { X: 0, Y: 0, Z: 0 };
			let any = false;
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					d[a.axis] = a.value;
					any = true;
				}
			}
			if (any) {
				const t = transformDisplacement(frame, d);
				for (const axis of AXES) {
					frame.fine[axis] = addValue(frame.fine[axis], t[axis]);
				}
			}
			break;
		}
		case 'G58':
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					frame.coarse[a.axis] = a.value;
				}
			}
			break;
		case 'G59':
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					frame.fine[a.axis] = a.value;
				}
			}
			break;
		case 'ROT': {
			const rot = rotationFromAssignments(assigns, plane);
			if (rot) {
				frame.rotation = rot;
				frame.rotationKnown = true;
			} else {
				frame.rotationKnown = false;
			}
			break;
		}
		case 'AROT': {
			const rot = rotationFromAssignments(assigns, plane);
			if (rot && frame.rotationKnown) {
				frame.rotation = matMul(frame.rotation, rot);
			} else {
				frame.rotationKnown = false;
			}
			break;
		}
		case 'SCALE':
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					frame.scale[a.axis] = a.value;
				}
			}
			break;
		case 'ASCALE':
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					frame.scale[a.axis] = mulValue(frame.scale[a.axis], a.value);
				}
			}
			break;
		case 'MIRROR':
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					frame.mirror[a.axis] = true;
				}
			}
			break;
		case 'AMIRROR':
			for (const a of assigns) {
				if (a.axis !== 'RPL') {
					frame.mirror[a.axis] = !frame.mirror[a.axis];
				}
			}
			break;
	}
}

/**
 * Compute the frame state in effect on the block that contains
 * `offset`. Like the modal tracker, the scan runs through the end of
 * that block, so the result is the state the block itself leaves
 * behind. Returns:
 * {
 *   workOffset,        // 'G54' | ... | null (group 8, latest in file)
 *   plane,             // 'G17' | 'G18' | 'G19' | null (group 6)
 *   touched,           // any frame command seen up to the block
 *   translation,       // { X, Y, Z } totals (coarse + fine), null = unknown
 *   coarse, fine,      // translation components, null = unknown
 *   rotationKnown,     // false when an angle could not be resolved
 *   rotation,          // { x, y, z } RPY angles in degrees, or null
 *   scale,             // { X, Y, Z }, null = unknown
 *   mirror,            // { X, Y, Z } booleans
 *   isIdentity,        // the programmable frame changes nothing
 *   suppressedHere,    // the block contains G53 or SUPA
 *   history            // [{ line, command, kind, text }] frame events
 * }
 */
function frameStateAt(text, offset) {
	const limit = Math.max(0, Math.min(offset, text.length));
	const code = blankStrings(stripComments(text));

	// Modal context (settable work offset, plane) from the G-code
	// tokens, independent of the frame replay below.
	let workOffset = null;
	let plane = null;
	for (const token of tokenize(text.slice(0, limit))) {
		if (!token.entry || !token.entry.modal) {
			continue;
		}
		if (token.entry.group === 8) {
			workOffset = token.entry.code;
		} else if (token.entry.group === 6) {
			plane = token.entry.code;
		}
	}

	// Split into blocks, keeping each block's start offset. The scan
	// covers every block up to and including the one containing the
	// offset, in full (the state shown is the state on that line).
	const lines = code.split('\n');
	const originalLines = text.split('\n');
	const starts = [];
	{
		let pos = 0;
		for (const line of lines) {
			starts.push(pos);
			pos += line.length + 1;
		}
	}
	let lastLine = 0;
	for (let i = 0; i < lines.length; i++) {
		if (starts[i] <= limit) {
			lastLine = i;
		} else {
			break;
		}
	}

	const frame = identityFrame();
	const history = [];
	let touched = false;
	let planeSoFar = null;
	for (let i = 0; i <= lastLine; i++) {
		// The plane in effect for this block (an RPL in the same
		// block as its G17 would be unusual; the manual wants frame
		// commands alone in their block anyway).
		for (const token of tokenize(lines[i])) {
			if (token.entry && token.entry.modal && token.entry.group === 6) {
				planeSoFar = token.entry.code;
			}
		}
		for (const cmd of findCommands(lines[i])) {
			const assigns = parseAssignments(cmd.segment);
			applyCommand(frame, cmd.command, assigns, planeSoFar);
			touched = true;
			history.push({
				line: i + 1,
				command: cmd.command,
				kind: ABSOLUTE_WORDS.has(cmd.command)
					? 'absolute'
					: cmd.command === 'G58'
						? 'coarse'
						: cmd.command === 'G59'
							? 'fine'
							: 'additive',
				text: (originalLines[i] || '').trim()
			});
		}
	}

	// One-block frame suppression on the cursor block itself.
	let suppressedHere = false;
	for (const token of tokenize(lines[lastLine] || '')) {
		if (token.entry && token.entry.group === 9 && !token.entry.modal) {
			suppressedHere = true;
		}
	}

	const translation = {};
	for (const axis of AXES) {
		translation[axis] = addValue(frame.coarse[axis], frame.fine[axis]);
	}
	const rotation = frame.rotationKnown ? matrixToRpy(frame.rotation) : null;
	const isIdentity =
		AXES.every((a) => translation[a] === 0) &&
		frame.rotationKnown &&
		isIdentityMatrix(frame.rotation) &&
		AXES.every((a) => frame.scale[a] === 1) &&
		AXES.every((a) => !frame.mirror[a]);

	return {
		workOffset,
		plane,
		touched,
		translation,
		coarse: frame.coarse,
		fine: frame.fine,
		rotationKnown: frame.rotationKnown,
		rotation,
		scale: frame.scale,
		mirror: frame.mirror,
		isIdentity,
		suppressedHere,
		history
	};
}

/**
 * The frame command whose word contains `offset`, or null. Used for
 * hover: returns { command, start, end } with offsets into `text`.
 * Covers G58/G59 as well, which the G-code dictionary does not list.
 */
function frameCommandAt(text, offset) {
	const code = blankStrings(stripComments(text));
	const lineStart = code.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
	let lineEnd = code.indexOf('\n', offset);
	if (lineEnd === -1) {
		lineEnd = code.length;
	}
	const line = code.slice(lineStart, lineEnd);
	const local = offset - lineStart;
	for (const cmd of findCommands(line)) {
		if (local >= cmd.start && local < cmd.end) {
			return {
				command: cmd.command,
				start: lineStart + cmd.start,
				end: lineStart + cmd.end
			};
		}
	}
	return null;
}

// --- Formatting --------------------------------------------------------

/** Compact number: 6-decimal rounding, no trailing zeros, no "-0". */
function fmt(value) {
	if (value === null || value === undefined) {
		return '?';
	}
	const rounded = Math.round(value * 1e6) / 1e6;
	return String(Object.is(rounded, -0) ? 0 : rounded);
}

function translationPart(values) {
	const parts = AXES.filter((a) => values[a] === null || values[a] !== 0).map(
		(a) => `${a}${fmt(values[a])}`
	);
	return parts.length > 0 ? `Trans ${parts.join(' ')}` : '';
}

function rotationPart(state) {
	if (!state.rotationKnown) {
		return 'Rot ?';
	}
	const r = state.rotation;
	const parts = [
		['X', r.x],
		['Y', r.y],
		['Z', r.z]
	]
		.filter(([, v]) => Math.abs(v) > 1e-9)
		.map(([a, v]) => `${a}${fmt(v)}°`);
	return parts.length > 0 ? `Rot ${parts.join(' ')}` : '';
}

function scalePart(values) {
	const parts = AXES.filter((a) => values[a] === null || values[a] !== 1).map(
		(a) => `${a}${fmt(values[a])}`
	);
	return parts.length > 0 ? `Scale ${parts.join(' ')}` : '';
}

function mirrorPart(values) {
	const parts = AXES.filter((a) => values[a]);
	return parts.length > 0 ? `Mirror ${parts.join(' ')}` : '';
}

/**
 * One-line summary of a frame state, e.g.
 * "G54 · Trans X55 Y35 · Rot Z45°". Returns '' when the file has not
 * programmed any frame up to the scanned block.
 */
function formatFrameSummary(state) {
	if (!state.touched) {
		return '';
	}
	const parts = [
		translationPart(state.translation),
		rotationPart(state),
		scalePart(state.scale),
		mirrorPart(state.mirror)
	].filter(Boolean);
	const head = state.workOffset ? `${state.workOffset} · ` : '';
	if (parts.length === 0) {
		return `${head}programmable frame cleared`;
	}
	return head + parts.join(' · ');
}

const KIND_TEXT = {
	absolute: 'substituting — deletes all previously programmed frame statements',
	additive: 'additive',
	coarse: 'replaces the coarse translation (G58)',
	fine: 'replaces the fine translation (G59)'
};

/**
 * Multi-line report of the frame state, for the
 * "Show Frame State at Cursor" command. `line` is the 1-based line
 * number of the block the state was computed for.
 */
function formatFrameReport(state, line) {
	const out = [];
	out.push(`# Frame state at line ${line}`);
	out.push('');
	out.push(
		`Settable work offset: ${state.workOffset || '(not selected in this file — machine default applies)'}`
	);
	out.push(`Working plane: ${state.plane || '(not selected in this file)'}`);
	out.push('');
	if (!state.touched) {
		out.push('No programmable frame command (TRANS/ROT/SCALE/MIRROR …) appears up to this line.');
		out.push('The workpiece coordinate system is the settable work offset as-is.');
		if (state.suppressedHere) {
			out.push('');
			out.push('Note: this block contains G53/SUPA — the settable work offset is suppressed for this block only, so no offset applies here.');
		}
		return out.join('\n');
	}
	out.push('## Programmable frame ($P_PFRAME)');
	out.push('');
	const trans = AXES.map((a) => `${a} ${fmt(state.translation[a])}`).join(' · ');
	out.push(`- Translation (total): ${trans}`);
	const fineUsed = AXES.some((a) => state.fine[a] === null || state.fine[a] !== 0);
	if (fineUsed) {
		const coarse = AXES.map((a) => `${a} ${fmt(state.coarse[a])}`).join(' · ');
		const fine = AXES.map((a) => `${a} ${fmt(state.fine[a])}`).join(' · ');
		out.push(`  - coarse (TRANS/G58): ${coarse}`);
		out.push(`  - fine (ATRANS/G59): ${fine}`);
	}
	if (!state.rotationKnown) {
		out.push('- Rotation: unknown (an angle is an expression/variable, or RPL was used without a plane selected in this file)');
	} else {
		const r = state.rotation;
		out.push(`- Rotation (RPY, Z·Y'·X''): X ${fmt(r.x)}° · Y ${fmt(r.y)}° · Z ${fmt(r.z)}°`);
	}
	out.push(`- Scaling: ${AXES.map((a) => `${a} ${fmt(state.scale[a])}`).join(' · ')}`);
	const mirrored = AXES.filter((a) => state.mirror[a]);
	out.push(`- Mirroring: ${mirrored.length > 0 ? mirrored.join(' ') : 'none'}`);
	if (state.isIdentity) {
		out.push('');
		out.push('The programmable frame is the identity: it changes nothing.');
	}
	if (state.suppressedHere) {
		out.push('');
		out.push('Note: this block contains G53/SUPA — settable offset and frames are suppressed for this block only.');
	}
	out.push('');
	out.push('## How the frame was built');
	out.push('');
	for (const event of state.history) {
		out.push(`- Line ${event.line}: \`${event.text}\` — ${event.command}, ${KIND_TEXT[event.kind]}`);
	}
	out.push('');
	out.push('Values shown as ? are expressions or variables the program text alone cannot resolve.');
	return out.join('\n');
}

module.exports = {
	frameStateAt,
	frameCommandAt,
	formatFrameSummary,
	formatFrameReport,
	// Exported for tests.
	_rpyToMatrix: rpyToMatrix,
	_matrixToRpy: matrixToRpy
};
