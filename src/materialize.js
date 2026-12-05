'use strict';

// Program materialization: run a SINUMERIK program's variable
// layer — DEF declarations, assignments and address expressions —
// through the variable store (src/varstore.js) and rewrite the
// program into an equivalent one that only uses numeric literals,
// so the position interpreter (which deliberately evaluates no
// expressions) can read it.
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/materialize.test.js).
//
// What is processed, per line (the line count never changes, so
// line numbers still refer to the original program):
// - DEF lines: the declarations are registered in the store and
//   the line is blanked. SET(...) / REP(v, n) array initializers
//   and scalar initial values are evaluated.
// - Assignments to store variables (DEF names, R parameters),
//   standalone or mixed into a motion block: executed against the
//   store and blanked out of the line.
// - Address expressions (X=R1*2, F=SQRT(...), I=..., CR=...):
//   evaluated and replaced in place by the numeric literal.
// What is NOT processed (the line passes through unchanged and
// the interpreter keeps counting it as uninterpreted, as before):
// - control flow (IF / WHILE / FOR / GOTO ... lines are skipped
//   wholesale — there is no execution engine here),
// - indirect programming (G[8]=..., $ variables other than $R),
// - anything whose expression cannot be resolved (unknown
//   variable, system variable, type error): the line is reported
//   in `unresolved` with the reason and left untouched.

const {
	VarError,
	tokenize,
	createStore,
	Evaluator,
	isRParam
} = require('./varstore');

const ADDRESS_NAMES = new Set(['CR', 'AR', 'AP', 'RP']);
const CONTROL_WORDS = new Set([
	'IF', 'ENDIF', 'WHILE', 'ENDWHILE', 'FOR', 'ENDFOR', 'LOOP',
	'ENDLOOP', 'REPEAT', 'CASE', 'GOTOF', 'GOTOB', 'GOTO', 'GOTOC',
	'GOTOS', 'WHEN', 'WHENEVER', 'MCALL'
]);
const DEF_ATTRIBUTES_VALUE = new Set(['LLI', 'ULI', 'PHU']);
const DEF_ATTRIBUTES_FLAG = new Set(['APR', 'APW', 'APRP', 'APWP', 'APRB', 'APWB']);
const DEF_TYPES = new Set([
	'INT', 'REAL', 'DOUBLE', 'BOOL', 'CHAR', 'STRING', 'AXIS', 'FRAME'
]);

function formatNumber(value) {
	if (!Number.isFinite(value)) {
		throw new VarError('the value is not finite');
	}
	if (Number.isInteger(value)) {
		return String(value);
	}
	let s = value.toFixed(10);
	s = s.replace(/0+$/, '').replace(/\.$/, '');
	return s === '-0' ? '0' : s;
}

/** Cut a line at the first ';' outside of a string literal. */
function cutComment(line) {
	let inString = false;
	for (let i = 0; i < line.length; i++) {
		if (line[i] === '"') {
			inString = !inString;
		} else if (line[i] === ';' && !inString) {
			return line.slice(0, i);
		}
	}
	return line;
}

/** Parse an assignment left-hand side at tokens[i]; returns
 *  { name, indices, eqIndex } or null. */
function matchLhs(store, tokens, i) {
	let j = i;
	let name = null;
	const t = tokens[j];
	if (!t) {
		return null;
	}
	if (t.kind === 'dollar') {
		const nameTok = tokens[j + 1];
		if (!nameTok || nameTok.kind !== 'ident' || !isRParam(nameTok.value)) {
			return null;
		}
		name = nameTok.value;
		j += 2;
	} else if (t.kind === 'ident') {
		name = t.value;
		j += 1;
	} else {
		return null;
	}
	let indices;
	const ev = new Evaluator(store, tokens, j);
	if (ev.isOp('[')) {
		indices = ev.parseIndices();
		j = ev.pos;
	}
	const eq = tokens[j];
	if (!eq || eq.kind !== 'op' || eq.value !== '=') {
		return null;
	}
	return { name, indices, eqIndex: j };
}

/** Parse a DEF line (tokens, with tokens[0] === 'DEF'). */
function parseDef(store, tokens) {
	let i = 1;
	let typeTok = tokens[i];
	if (!typeTok || typeTok.kind !== 'ident') {
		throw new VarError('DEF without a type');
	}
	const type = typeTok.value;
	if (!DEF_TYPES.has(type)) {
		throw new VarError(`DEF type ${type} is not supported here`);
	}
	i++;
	// STRING[12]: the length belongs to the type.
	if (type === 'STRING' && tokens[i] && tokens[i].kind === 'op' && tokens[i].value === '[') {
		const ev = new Evaluator(store, tokens, i);
		ev.parseIndices();
		i = ev.pos;
	}
	let defined = 0;
	while (i < tokens.length) {
		const tok = tokens[i];
		if (tok.kind === 'op' && tok.value === ',') {
			i++;
			continue;
		}
		if (tok.kind === 'ident' && DEF_ATTRIBUTES_VALUE.has(tok.value)) {
			i++;
			if (tokens[i] && tokens[i].kind === 'op' &&
				(tokens[i].value === '-' || tokens[i].value === '+')) {
				i++;
			}
			if (tokens[i] && tokens[i].kind === 'number') {
				i++;
			}
			continue;
		}
		if (tok.kind === 'ident' && DEF_ATTRIBUTES_FLAG.has(tok.value)) {
			i++;
			continue;
		}
		if (tok.kind !== 'ident') {
			throw new VarError('unexpected token in a DEF line');
		}
		const name = tok.value;
		i++;
		let dims = null;
		const evDims = new Evaluator(store, tokens, i);
		if (evDims.isOp('[')) {
			dims = evDims.parseIndices().map((v) => {
				if (!Number.isInteger(v) || v <= 0) {
					throw new VarError('array dimensions must be positive integers');
				}
				return v;
			});
			i = evDims.pos;
		}
		let initValues;
		const eq = tokens[i];
		if (eq && eq.kind === 'op' && eq.value === '=') {
			i++;
			const head = tokens[i];
			if (head && head.kind === 'ident' && head.value === 'SET' &&
				tokens[i + 1] && tokens[i + 1].value === '(') {
				const ev = new Evaluator(store, tokens, i + 1);
				ev.expectOp('(');
				initValues = [];
				if (!ev.isOp(')')) {
					initValues.push(ev.parseExpression());
					while (ev.isOp(',')) {
						ev.next();
						if (ev.isOp(')')) break;
						initValues.push(ev.parseExpression());
					}
				}
				ev.expectOp(')');
				i = ev.pos;
			} else if (head && head.kind === 'ident' && head.value === 'REP' &&
				tokens[i + 1] && tokens[i + 1].value === '(') {
				const ev = new Evaluator(store, tokens, i + 1);
				ev.expectOp('(');
				const value = ev.parseExpression();
				ev.expectOp(',');
				const count = ev.parseExpression();
				ev.expectOp(')');
				if (!Number.isInteger(count) || count < 0) {
					throw new VarError('REP count must be a non-negative integer');
				}
				initValues = new Array(count).fill(value);
				i = ev.pos;
			} else if (type === 'AXIS' && head && head.kind === 'ident' &&
				!(tokens[i + 1] && tokens[i + 1].kind === 'op' &&
					['+', '-', '*', '/'].includes(tokens[i + 1].value))) {
				initValues = [head.value];
				i++;
			} else {
				const ev = new Evaluator(store, tokens, i);
				initValues = [ev.parseExpression()];
				i = ev.pos;
			}
		}
		store.define(name, type, dims, initValues);
		defined++;
	}
	if (defined === 0) {
		throw new VarError('DEF line without a variable');
	}
	return defined;
}

/** Process one line; returns { text, definitions, assignments,
 *  substitutions } and fills `unresolved` on failure. */
function processLine(store, rawLine, lineIndex, unresolved) {
	const analysis = cutComment(rawLine);
	if (!analysis.trim()) {
		return { text: rawLine, definitions: 0, assignments: 0, substitutions: 0 };
	}
	let tokens;
	try {
		tokens = tokenize(analysis);
	} catch (e) {
		// Not a line the variable layer can even read (e.g. a '%'
		// program header): leave it entirely alone.
		return { text: rawLine, definitions: 0, assignments: 0, substitutions: 0 };
	}
	if (tokens.length === 0) {
		return { text: rawLine, definitions: 0, assignments: 0, substitutions: 0 };
	}
	// Skip a block number (N…) or a label (NAME:) prefix.
	let start = 0;
	if (tokens[0].kind === 'ident' && tokens[0].value === 'N' &&
		tokens[1] && tokens[1].kind === 'number') {
		start = 2;
	} else if (tokens[0].kind === 'ident' &&
		tokens[1] && tokens[1].kind === 'op' && tokens[1].value === ':') {
		start = 2;
	}
	const first = tokens[start];
	if (!first) {
		return { text: rawLine, definitions: 0, assignments: 0, substitutions: 0 };
	}
	try {
		if (first.kind === 'ident' && first.value === 'DEF') {
			const defined = parseDef(store, tokens.slice(start));
			return { text: '', definitions: defined, assignments: 0, substitutions: 0 };
		}
		if (first.kind === 'ident' && CONTROL_WORDS.has(first.value)) {
			return { text: rawLine, definitions: 0, assignments: 0, substitutions: 0 };
		}
		const edits = [];
		let assignments = 0;
		let substitutions = 0;
		let i = start;
		while (i < tokens.length) {
			const tok = tokens[i];
			// Assignment to a store variable?
			if (tok.kind === 'ident' || tok.kind === 'dollar') {
				const lhs = matchLhs(store, tokens, i);
				if (lhs && store.has(lhs.name)) {
					const entry = store.entry(lhs.name);
					const ev = new Evaluator(store, tokens, lhs.eqIndex + 1);
					let value;
					const rhsTok = tokens[lhs.eqIndex + 1];
					const afterRhs = tokens[lhs.eqIndex + 2];
					if (entry && entry.type === 'AXIS' && rhsTok &&
						rhsTok.kind === 'ident' &&
						!(afterRhs && afterRhs.kind === 'op')) {
						// AXIS variables take an axis name, not a
						// variable reference (AXVAR=Y).
						value = rhsTok.value;
						ev.pos = lhs.eqIndex + 2;
					} else {
						value = ev.parseExpression();
					}
					store.set(lhs.name, value, lhs.indices);
					const endTok = tokens[ev.pos - 1];
					edits.push({ start: tok.start, end: endTok.end, replace: '' });
					assignments++;
					i = ev.pos;
					continue;
				}
			}
			// Address with an expression value (X=..., F=..., CR=...)?
			if (tok.kind === 'ident' &&
				(/^[A-Z]$/.test(tok.value) || ADDRESS_NAMES.has(tok.value))) {
				const eq = tokens[i + 1];
				if (eq && eq.kind === 'op' && eq.value === '=') {
					const ev = new Evaluator(store, tokens, i + 2);
					const firstTok = tokens[i + 2];
					const value = ev.parseExpression();
					const endTok = tokens[ev.pos - 1];
					const singleNumber =
						ev.pos === i + 3 && firstTok && firstTok.kind === 'number';
					if (!singleNumber) {
						if (typeof value !== 'number') {
							throw new VarError(`${tok.value}= needs a numeric value`);
						}
						const replacement = formatNumber(value);
						const original = analysis.slice(firstTok.start, endTok.end);
						if (replacement !== original) {
							edits.push({
								start: firstTok.start,
								end: endTok.end,
								replace: replacement
							});
							substitutions++;
						}
					}
					i = ev.pos;
					continue;
				}
			}
			i++;
		}
		if (edits.length === 0) {
			return { text: rawLine, definitions: 0, assignments, substitutions };
		}
		edits.sort((a, b) => a.start - b.start);
		let out = '';
		let pos = 0;
		for (const edit of edits) {
			out += rawLine.slice(pos, edit.start) + edit.replace;
			pos = edit.end;
		}
		out += rawLine.slice(pos);
		// A line whose whole content was assignments becomes blank.
		if (assignments > 0 && cutComment(out).trim() === '') {
			out = '';
		} else if (assignments > 0) {
			out = out.replace(/\s+$/, '');
		}
		return { text: out, definitions: 0, assignments, substitutions };
	} catch (e) {
		if (e instanceof VarError) {
			unresolved.push({ line: lineIndex, reason: e.message });
			return { text: rawLine, definitions: 0, assignments: 0, substitutions: 0 };
		}
		throw e;
	}
}

/**
 * Materialize a whole program. Returns the rewritten text (same
 * line count), the processing counts, the lines that could not be
 * resolved, and the store's final snapshot.
 */
function materializeProgram(text) {
	const store = createStore();
	const unresolved = [];
	let definitions = 0;
	let assignments = 0;
	let substitutions = 0;
	const outLines = text.split('\n').map((line, li) => {
		const r = processLine(store, line, li, unresolved);
		definitions += r.definitions;
		assignments += r.assignments;
		substitutions += r.substitutions;
		return r.text;
	});
	return {
		text: outLines.join('\n'),
		definitions,
		assignments,
		substitutions,
		unresolved,
		variables: store.snapshot()
	};
}

module.exports = { materializeProgram, formatNumber };
