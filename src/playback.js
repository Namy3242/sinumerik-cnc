'use strict';

// Playback timeline for SINUMERIK programs — the interpolation
// layer between the position interpreter (src/interpreter.js) and
// any axis-position display (a DRO panel, a backplot, ...).
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/playback.test.js).
//
// buildTimeline runs the interpreter with segment recording on and
// lays the segments end to end on a time axis, using the very
// seconds the interpreter priced each block at — so the playback
// duration always agrees with the machining-time estimate
// (feed + rapid + dwell; tool-change allowances of the estimate
// are not part of the timeline). Blocks the interpreter cannot
// interpret are not in the timeline at all: their absence is
// reported through `uninterpreted` / `coverage`, exactly as the
// estimate reports them, never silently bridged.
//
// Positions are the programmed values the interpreter tracks.
// An axis that has not been positioned yet samples as null (a
// display shows "—"); the interpreter's segment snapshots
// already carry an axis's last value across segments that do
// not move it. A coordinate the interpreter has invalidated
// (null — a cycle, a call, an expression moved it somewhere
// unknown) stays null in the timeline: playback never
// resurrects a last-known value across an invalidation, and
// interpolation never invents one either — a segment endpoint
// that is unknown samples as unknown. Arcs interpolate by
// angle around the recorded center in their plane, with the
// out-of-plane axis moving linearly (helical arcs). Under
// diameter programming an arc's programmed-space path is an
// ellipse while the machine moves a circle; the segment is then
// flagged `arc.approx` and playback still interpolates a circle
// in programmed space (endpoints and timing stay exact).

const { interpretProgram } = require('./interpreter');
const { materializeProgram } = require('./materialize');

const AXES = ['X', 'Y', 'Z'];

/**
 * Build the playback timeline for a program text. `options` are
 * the interpreter's options (rapidRate), plus:
 * - evaluateVariables: run the program's variable layer first
 *   (src/materialize.js) — DEF declarations, assignments and
 *   address expressions are resolved through the variable store,
 *   so blocks that use R parameters / DEF variables join the
 *   timeline. The result then carries a `materialization` report
 *   (counts, unresolved lines, final variable values).
 * - definitions / store (with evaluateVariables): GUD definition
 *   files loaded into the store before the program runs, so
 *   global user variables resolve too.
 */
function buildTimeline(text, options) {
	let source = text;
	let materialization = null;
	if (options && options.evaluateVariables) {
		const m = materializeProgram(text, {
			store: options.store,
			definitions: options.definitions
		});
		source = m.text;
		materialization = {
			definitions: m.definitions,
			assignments: m.assignments,
			substitutions: m.substitutions,
			unresolved: m.unresolved,
			definitionReport: m.definitionReport,
			variables: m.variables
		};
	}
	const result = interpretProgram(source, {
		...(options || {}),
		collectSegments: true
	});
	let t = 0;
	const segments = (result.segments || []).map((seg) => {
		// Copy the interpreter's snapshots verbatim: a null
		// coordinate means the position is unknown there, and
		// filling it with the last known value would undo the
		// interpreter's invalidation.
		const from = {};
		const to = {};
		for (const a of AXES) {
			from[a] = seg.from[a] === undefined ? null : seg.from[a];
			to[a] = seg.to[a] === undefined ? null : seg.to[a];
		}
		const start = t;
		t += seg.secs;
		return { ...seg, from, to, start, end: t };
	});
	return {
		totalSeconds: t,
		segments,
		materialization,
		feedSeconds: result.feedSeconds,
		rapidSeconds: result.rapidSeconds,
		dwellSeconds: result.dwellSeconds,
		interpretedBlocks: result.interpretedBlocks,
		uninterpreted: result.uninterpreted,
		uninterpretedByKind: result.uninterpretedByKind,
		controlFlowBlocks: result.controlFlowBlocks,
		coverage: result.coverage,
		assumptions: result.assumptions,
		endPosition: result.endPosition
	};
}

function sampleSegment(seg, t) {
	const pos = { X: null, Y: null, Z: null };
	if (seg.kind === 'arc' && seg.arc && seg.secs > 0) {
		if (t >= seg.end) {
			return { ...seg.to };
		}
		const frac = Math.min(1, Math.max(0, (t - seg.start) / seg.secs));
		const { u, v, w, center } = seg.arc;
		if (seg.from[u] === null || seg.from[v] === null) {
			// The arc's start in its plane is unknown: no
			// position on the arc can be shown.
			pos[u] = null;
			pos[v] = null;
		} else {
			const ru = seg.from[u] - center.u;
			const rv = seg.from[v] - center.v;
			const radius = Math.hypot(ru, rv);
			const a0 = Math.atan2(rv, ru);
			const signed = (seg.motion === 'G3' ? 1 : -1) * seg.arc.sweep;
			const a = a0 + signed * frac;
			pos[u] = center.u + radius * Math.cos(a);
			pos[v] = center.v + radius * Math.sin(a);
		}
		pos[w] = seg.from[w] === null || seg.to[w] === null
			? null
			: seg.from[w] + (seg.to[w] - seg.from[w]) * frac;
		const rest = AXES.filter((axis) => axis !== u && axis !== v && axis !== w);
		for (const axis of rest) {
			pos[axis] = seg.to[axis];
		}
		return pos;
	}
	if (seg.kind === 'dwell' || seg.secs <= 0) {
		return { ...seg.to };
	}
	if (t >= seg.end) {
		return { ...seg.to };
	}
	if (t <= seg.start) {
		return { ...seg.from };
	}
	const frac = (t - seg.start) / seg.secs;
	for (const a of AXES) {
		// An unknown endpoint stays unknown: interpolating
		// from null would silently coerce it to 0 and invent
		// a position the machine never reported.
		pos[a] = seg.from[a] === null || seg.to[a] === null
			? null
			: seg.from[a] + (seg.to[a] - seg.from[a]) * frac;
	}
	return pos;
}

/**
 * The axis positions at time `t` (seconds) of the timeline, with
 * the segment being executed: { X, Y, Z, line, motion, kind,
 * feed, segmentIndex, done }. Before the first positioned axis a
 * coordinate is null. Past the end, the final position is
 * returned with done = true.
 */
function sampleAt(timeline, t) {
	const segs = timeline.segments;
	if (segs.length === 0) {
		return {
			X: null, Y: null, Z: null,
			line: null, motion: null, kind: null, feed: null,
			segmentIndex: -1, done: true
		};
	}
	const time = Math.min(Math.max(t, 0), timeline.totalSeconds);
	// The active segment is the last one that starts at or before
	// the sample time (zero-length segments apply instantly).
	let lo = 0;
	let hi = segs.length - 1;
	let idx = 0;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (segs[mid].start <= time) {
			idx = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	const seg = segs[idx];
	const pos = sampleSegment(seg, time);
	return {
		...pos,
		line: seg.line,
		motion: seg.motion,
		kind: seg.kind,
		feed: seg.feed,
		segmentIndex: idx,
		done: time >= timeline.totalSeconds
	};
}

/**
 * Sample the whole timeline every `dt` seconds (plus the final
 * instant), as an array of sampleAt results with their `t`.
 */
function sampleFrames(timeline, dt) {
	const frames = [];
	if (!(dt > 0)) {
		return frames;
	}
	for (let t = 0; t < timeline.totalSeconds; t += dt) {
		frames.push({ t, ...sampleAt(timeline, t) });
	}
	frames.push({ t: timeline.totalSeconds, ...sampleAt(timeline, timeline.totalSeconds) });
	return frames;
}

module.exports = { buildTimeline, sampleAt, sampleFrames };
