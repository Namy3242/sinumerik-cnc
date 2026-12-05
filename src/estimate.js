'use strict';

// Machining-time estimation (Tier 1+) for SINUMERIK programs.
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/estimate.test.js).
//
// Tier 1+ means: feed moves are priced as programmed distance ÷
// feed, rapid moves as distance ÷ a configured rapid rate, plus
// G4 dwell times and a configured time per tool change. There is
// deliberately NO acceleration / jerk model in this tier (that is
// the Tier 2 step; the control's velocity planning and the
// machine data it needs are not in the NC program). Blocks the
// position interpreter (src/interpreter.js) cannot interpret are
// excluded from the estimate and reported by kind — the estimate
// never silently pretends to cover them.

const { interpretProgram } = require('./interpreter');

const DEFAULT_RAPID_RATE = 30000; // mm/min
const DEFAULT_TOOL_CHANGE_SECONDS = 8;

// Human-readable labels for the interpreter's uninterpreted kinds.
const KIND_LABELS = {
	cycle: 'Technology cycles (not expanded)',
	subprogram: 'Subprogram calls (not expanded)',
	expression: 'Blocks with R-parameter / variable expressions',
	'unsupported-motion': 'Unsupported motion commands (CIP, G33, CT, …)',
	'no-feed': 'Feed moves without a known feed rate',
	'no-start-position': 'Moves before the start position is known',
	'unknown-mode': 'Moves while the G90/G91 mode is unknown (after an unexpanded call)',
	'no-motion-mode': 'Axis words without a motion command (G0/G1/G2/G3)',
	'inverse-time-feed': 'Inverse-time feed (G93)',
	'dwell-revolutions': 'Dwell in spindle revolutions (G4 S…)',
	dwell: 'Dwell without an F/S value (G4)',
	'arc-no-center': 'Arcs without a center or radius',
	'arc-opening-angle': 'Arcs with an opening angle (AR)',
	'arc-polar': 'Polar arcs (AP/RP)',
	'arc-turns': 'Helical arcs with TURN',
	'invalid-arc': 'Arcs with inconsistent geometry',
	frame: 'Moves under a frame with unknown rotation/scale',
	'scaled-frame': 'Arcs under non-uniform scaling',
	'diameter-programming': 'Moves under axis-specific diameter programming (DIAMONA…)'
};

/**
 * Estimate the machining time of a program. Options:
 *   rapidRate          mm/min for G0 moves (default 30000)
 *   toolChangeSeconds  seconds per tool change (default 8)
 * Returns the interpreter result plus:
 *   settings, toolChangeSecondsTotal, totalSeconds
 */
function estimateMachiningTime(text, options) {
	const rapidRate =
		options && options.rapidRate > 0
			? options.rapidRate
			: DEFAULT_RAPID_RATE;
	const toolChangeSeconds =
		options && options.toolChangeSeconds >= 0
			? options.toolChangeSeconds
			: DEFAULT_TOOL_CHANGE_SECONDS;
	const run = interpretProgram(text, { rapidRate });
	const toolChangeSecondsTotal = run.toolChanges * toolChangeSeconds;
	const totalSeconds =
		run.feedSeconds + run.rapidSeconds + run.dwellSeconds + toolChangeSecondsTotal;
	return {
		...run,
		settings: { rapidRate, toolChangeSeconds },
		toolChangeSecondsTotal,
		totalSeconds
	};
}

/** Seconds as M:SS (or H:MM:SS from one hour up). */
function formatDuration(totalSeconds) {
	const s = Math.round(totalSeconds);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
	const ss = String(sec).padStart(2, '0');
	return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const fmtDist = (mm) =>
	mm >= 1000 ? `${(mm / 1000).toFixed(2)} m` : `${mm.toFixed(1)} mm`;

/**
 * The estimate as a markdown report.
 */
function formatEstimateReport(result, sourceName) {
	const out = [];
	out.push(`# Machining time estimate — ${sourceName}`);
	out.push('');
	out.push(
		`**Estimated total: ${formatDuration(result.totalSeconds)} ` +
			`(${result.totalSeconds.toFixed(1)} s)**`
	);
	out.push('');
	out.push(
		'Tier 1 estimate: programmed distance ÷ feed rate. ' +
			'Acceleration and deceleration are not modeled, so short ' +
			'moves and rapid-heavy programs will run longer in reality.'
	);
	out.push('');
	out.push('| Component | Time | Distance / count |');
	out.push('|-----------|------|------------------|');
	out.push(
		`| Cutting (feed moves) | ${formatDuration(result.feedSeconds)} | ` +
			`${fmtDist(result.feedDistance)} |`
	);
	out.push(
		`| Rapid traverse (G0) | ${formatDuration(result.rapidSeconds)} | ` +
			`${fmtDist(result.rapidDistance)} |`
	);
	out.push(
		`| Dwell (G4) | ${formatDuration(result.dwellSeconds)} | ` +
			`${result.dwellCount} block${result.dwellCount === 1 ? '' : 's'} |`
	);
	out.push(
		`| Tool changes | ${formatDuration(result.toolChangeSecondsTotal)} | ` +
			`${result.toolChanges} × ${result.settings.toolChangeSeconds} s (setting) |`
	);
	out.push('');
	out.push(
		`Settings: rapid rate ${result.settings.rapidRate} mm/min, ` +
			`tool change ${result.settings.toolChangeSeconds} s — both are ` +
			'configured values, not read from the program.'
	);

	if (result.perTool.length > 0) {
		out.push('');
		out.push('## Per tool');
		out.push('');
		out.push('| Tool | Time | Feed distance | Rapid distance |');
		out.push('|------|------|---------------|----------------|');
		for (const b of result.perTool) {
			out.push(
				`| ${b.tool === null ? '(no tool)' : b.tool} | ` +
					`${formatDuration(b.seconds)} | ${fmtDist(b.feedDistance)} | ` +
					`${fmtDist(b.rapidDistance)} |`
			);
		}
		out.push('');
		out.push('Per-tool times exclude tool changes.');
	}

	out.push('');
	out.push('## Coverage');
	out.push('');
	const totalBlocks =
		result.interpretedBlocks + result.uninterpreted.length;
	if (totalBlocks === 0) {
		out.push('No motion-relevant blocks found in this file.');
	} else {
		out.push(
			`Interpreted ${result.interpretedBlocks} of ${totalBlocks} ` +
				`motion-relevant blocks ` +
				`(${(result.coverage * 100).toFixed(0)}%).`
		);
		if (result.uninterpreted.length > 0) {
			out.push('');
			out.push(
				'The following blocks were **not** interpreted and are ' +
					'**excluded** from the estimate:'
			);
			out.push('');
			out.push('| Kind | Count | Lines |');
			out.push('|------|-------|-------|');
			const byKind = new Map();
			for (const u of result.uninterpreted) {
				if (!byKind.has(u.kind)) {
					byKind.set(u.kind, []);
				}
				byKind.get(u.kind).push(u);
			}
			for (const [kind, items] of byKind) {
				const label = KIND_LABELS[kind] || kind;
				const detail = items[0].detail ? ` — e.g. ${items[0].detail}` : '';
				const lineList = items
					.slice(0, 10)
					.map((u) => u.line)
					.join(', ');
				const more = items.length > 10 ? ', …' : '';
				out.push(
					`| ${label}${detail} | ${items.length} | ${lineList}${more} |`
				);
			}
		}
	}

	const notes = [...result.assumptions];
	if (result.controlFlowBlocks > 0) {
		notes.push(
			`The program contains ${result.controlFlowBlocks} block` +
				`${result.controlFlowBlocks === 1 ? '' : 's'} with control-flow ` +
				'keywords (IF / GOTO / loops …). The path is interpreted ' +
				'linearly, top to bottom; branches and repetitions are ' +
				'not simulated.'
		);
	}
	if (notes.length > 0) {
		out.push('');
		out.push('## Assumptions');
		out.push('');
		for (const note of notes) {
			out.push(`- ${note}`);
		}
	}
	out.push('');
	return out.join('\n');
}

module.exports = {
	estimateMachiningTime,
	formatEstimateReport,
	formatDuration,
	KIND_LABELS
};
