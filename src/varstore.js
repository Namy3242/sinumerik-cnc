'use strict';

// Variable store and expression evaluator for SINUMERIK NC
// programs — DEF user variables, R parameters and assignments,
// with the arithmetic of the Job Planning manual (chapter 1:
// §1.3 arithmetic functions, §1.6 MINVAL/MAXVAL/BOUND, §1.7
// operator priority, §1.8 type conversions).
//
// This module deliberately has no VS Code API dependency so it can
// be unit-tested with plain node (see test/varstore.test.js).
//
// Scope, deliberately: numeric (INT/REAL/DOUBLE), BOOL, CHAR and
// STRING values and arrays of them. AXIS variables hold an axis
// name and cannot be used arithmetically; FRAME variables can be
// declared but not valued. System variables ($AA_IW, ...) are the
// machine's state, not the store's — reading one is an error the
// caller reports as unresolved, never a guessed value. R
// parameters are predefined REAL variables and read as 0 before
// their first assignment (their power-on value).

class VarError extends Error {}

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------
// Tokenizer (tokens carry source spans for the materializer)
// ---------------------------------------------------------------------

function tokenize(text) {
	const tokens = [];
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
			i++;
			continue;
		}
		if (ch === '"') {
			let j = i + 1;
			let value = '';
			while (j < text.length) {
				if (text[j] === '"') {
					if (text[j + 1] === '"') {
						value += '"';
						j += 2;
						continue;
					}
					break;
				}
				value += text[j];
				j++;
			}
			if (j >= text.length) {
				throw new VarError('unterminated string');
			}
			tokens.push({ kind: 'string', value, start: i, end: j + 1 });
			i = j + 1;
			continue;
		}
		if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] || ''))) {
			const m = /^(\d+\.?\d*|\.\d+)(EX[+-]?\d+)?/i.exec(text.slice(i));
			let value = parseFloat(m[1]);
			if (m[2]) {
				value *= Math.pow(10, parseInt(m[2].slice(2), 10));
			}
			tokens.push({ kind: 'number', value, start: i, end: i + m[0].length });
			i += m[0].length;
			continue;
		}
		if (/[A-Za-z_]/.test(ch)) {
			const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
			tokens.push({ kind: 'ident', value: m[0].toUpperCase(), start: i, end: i + m[0].length });
			i += m[0].length;
			continue;
		}
		if (ch === '$') {
			tokens.push({ kind: 'dollar', value: '$', start: i, end: i + 1 });
			i++;
			continue;
		}
		const two = text.slice(i, i + 2);
		if (['==', '<>', '>=', '<=', '<<'].includes(two)) {
			tokens.push({ kind: 'op', value: two, start: i, end: i + 2 });
			i += 2;
			continue;
		}
		if ('+-*/()[],=<>;:'.includes(ch)) {
			tokens.push({ kind: 'op', value: ch, start: i, end: i + 1 });
			i++;
			continue;
		}
		throw new VarError(`unexpected character '${ch}'`);
	}
	return tokens;
}

// ---------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------

const NUMERIC_TYPES = new Set(['INT', 'REAL', 'DOUBLE']);
const ALL_TYPES = new Set([
	'INT', 'REAL', 'DOUBLE', 'BOOL', 'CHAR', 'STRING', 'AXIS', 'FRAME'
]);

function defaultFor(type) {
	if (NUMERIC_TYPES.has(type) || type === 'CHAR') {
		return 0;
	}
	if (type === 'BOOL') {
		return false;
	}
	if (type === 'STRING') {
		return '';
	}
	return undefined; // AXIS, FRAME: no value until assigned
}

function isRParam(name) {
	return /^R\d+$/.test(name);
}

function createStore() {
	const vars = new Map(); // name -> { type, dims|null, values: flat array }
	let strictDefine = false; // definition-file loading: no redefinition

	function entryFor(name) {
		const key = String(name).toUpperCase();
		if (vars.has(key)) {
			return vars.get(key);
		}
		if (isRParam(key)) {
			const e = { type: 'REAL', dims: null, values: [0] };
			vars.set(key, e);
			return e;
		}
		return null;
	}

	function flatIndex(entry, indices) {
		if (!entry.dims) {
			if (indices && indices.length > 0) {
				throw new VarError('index on a scalar variable');
			}
			return 0;
		}
		if (!indices || indices.length !== entry.dims.length) {
			throw new VarError(
				`array needs ${entry.dims.length} indices`
			);
		}
		let flat = 0;
		for (let d = 0; d < entry.dims.length; d++) {
			const idx = indices[d];
			if (!Number.isInteger(idx) || idx < 0 || idx >= entry.dims[d]) {
				throw new VarError(`array index ${idx} out of range`);
			}
			flat = flat * entry.dims[d] + idx;
		}
		return flat;
	}

	function convert(entry, value) {
		// Type conversion on assignment (manual §1.8).
		switch (entry.type) {
			case 'INT':
				if (typeof value === 'boolean') {
					return value ? 1 : 0;
				}
				if (typeof value !== 'number') {
					throw new VarError('cannot assign a non-number to INT');
				}
				return value >= 0
					? Math.floor(value + 0.5)
					: Math.ceil(value - 0.5);
			case 'REAL':
			case 'DOUBLE':
				if (typeof value === 'boolean') {
					return value ? 1 : 0;
				}
				if (typeof value !== 'number') {
					throw new VarError('cannot assign a non-number to REAL');
				}
				return value;
			case 'BOOL':
				if (typeof value === 'boolean') {
					return value;
				}
				if (typeof value === 'number') {
					return value !== 0;
				}
				if (typeof value === 'string') {
					return value.length > 0;
				}
				throw new VarError('cannot assign this value to BOOL');
			case 'CHAR':
				if (typeof value === 'number') {
					return value;
				}
				if (typeof value === 'string' && value.length === 1) {
					return value.charCodeAt(0);
				}
				throw new VarError('cannot assign this value to CHAR');
			case 'STRING':
				if (typeof value === 'string') {
					return value;
				}
				if (typeof value === 'boolean') {
					return value ? 'TRUE' : 'FALSE';
				}
				throw new VarError('cannot assign this value to STRING');
			case 'AXIS':
				if (typeof value === 'string' && /^[A-Za-z]$/.test(value)) {
					return value.toUpperCase();
				}
				throw new VarError('an AXIS variable takes an axis name');
			default:
				throw new VarError(`variables of type ${entry.type} hold no value here`);
		}
	}

	return {
		/** Declare a variable (DEF). dims: array of sizes or null. */
		define(name, type, dims, initValues) {
			const key = String(name).toUpperCase();
			if (!ALL_TYPES.has(type)) {
				throw new VarError(`unknown type ${type}`);
			}
			if (strictDefine && vars.has(key)) {
				throw new VarError(`${key} is already defined`);
			}
			if (isRParam(key)) {
				throw new VarError('R parameters are predefined and cannot be DEF-defined');
			}
			const count = dims ? dims.reduce((a, b) => a * b, 1) : 1;
			const entry = {
				type,
				dims: dims || null,
				values: new Array(count).fill(defaultFor(type))
			};
			// Convert the initializers BEFORE publishing the
			// entry: if one fails to convert, the name must stay
			// undefined rather than defined with default values
			// a later expression would silently read.
			if (initValues) {
				for (let k = 0; k < Math.min(initValues.length, count); k++) {
					entry.values[k] = convert(entry, initValues[k]);
				}
			}
			vars.set(key, entry);
			return entry;
		},
		/** Whether a name is usable (declared, or an R parameter). */
		has(name) {
			return entryFor(name) !== null;
		},
		/** Definition-file mode: DEF of an existing name errors. */
		setStrictDefine(value) {
			strictDefine = !!value;
		},
		/** The entry for a name, or null. */
		entry(name) {
			return entryFor(name);
		},
		/** Read a value; indices for arrays. Throws VarError. */
		get(name, indices) {
			const entry = entryFor(name);
			if (!entry) {
				throw new VarError(`unknown variable ${name}`);
			}
			const value = entry.values[flatIndex(entry, indices)];
			if (value === undefined) {
				throw new VarError(`${name} has no value`);
			}
			return value;
		},
		/** Assign a value with the manual's type conversion. */
		set(name, value, indices) {
			const entry = entryFor(name);
			if (!entry) {
				throw new VarError(`unknown variable ${name}`);
			}
			entry.values[flatIndex(entry, indices)] = convert(entry, value);
		},
		/** Mark a value unknown — after an assignment whose
		 *  right-hand side could not be resolved, later reads
		 *  must fail instead of returning the stale old value.
		 *  With indices, only that element; otherwise the
		 *  whole variable. Unknown names are ignored. */
		invalidate(name, indices) {
			const entry = entryFor(name);
			if (!entry) {
				return;
			}
			if (indices) {
				try {
					entry.values[flatIndex(entry, indices)] = undefined;
					return;
				} catch (e) {
					// fall through: invalidate the whole entry
				}
			}
			entry.values.fill(undefined);
		},
		/** Plain-object snapshot: scalars as values, arrays nested. */
		snapshot() {
			const out = {};
			for (const [name, entry] of vars) {
				if (!entry.dims) {
					out[name] = entry.values[0];
					continue;
				}
				const build = (dim, offset) => {
					if (dim === entry.dims.length - 1) {
						return entry.values.slice(offset, offset + entry.dims[dim]);
					}
					const step = entry.dims
						.slice(dim + 1)
						.reduce((a, b) => a * b, 1);
					const arr = [];
					for (let k = 0; k < entry.dims[dim]; k++) {
						arr.push(build(dim + 1, offset + k * step));
					}
					return arr;
				};
				out[name] = build(0, 0);
			}
			return out;
		}
	};
}

// ---------------------------------------------------------------------
// Expression evaluator (recursive descent, manual §1.7 priority:
// comparisons lowest, then <<, OR, XOR, AND, B_OR, B_XOR, B_AND,
// + -, * / DIV MOD, unary NOT / B_NOT / -, primary)
// ---------------------------------------------------------------------

const FUNCTIONS = {
	SIN: (a) => Math.sin(a[0] * DEG),
	COS: (a) => Math.cos(a[0] * DEG),
	TAN: (a) => Math.tan(a[0] * DEG),
	ASIN: (a) => Math.asin(a[0]) / DEG,
	ACOS: (a) => Math.acos(a[0]) / DEG,
	ATAN2: (a) => Math.atan2(a[0], a[1]) / DEG,
	SQRT: (a) => {
		if (a[0] < 0) throw new VarError('SQRT of a negative value');
		return Math.sqrt(a[0]);
	},
	ABS: (a) => Math.abs(a[0]),
	POT: (a) => a[0] * a[0],
	TRUNC: (a) => Math.trunc(a[0]),
	ROUND: (a) => (a[0] >= 0 ? Math.floor(a[0] + 0.5) : Math.ceil(a[0] - 0.5)),
	LN: (a) => {
		if (a[0] <= 0) throw new VarError('LN of a non-positive value');
		return Math.log(a[0]);
	},
	EXP: (a) => Math.exp(a[0]),
	MINVAL: (a) => Math.min(a[0], a[1]),
	MAXVAL: (a) => Math.max(a[0], a[1]),
	BOUND: (a) => (a[2] >= a[0] && a[2] <= a[1] ? a[2] : 0)
};

// Argument counts (manual §1.3 / §1.6): a call with missing or
// extra arguments is an error, never a silent default — an
// unchecked BOUND(0,10) would otherwise "evaluate" to 0 and
// materialize into a real axis move to 0.
const FUNCTION_ARITY = {
	SIN: 1, COS: 1, TAN: 1, ASIN: 1, ACOS: 1, ATAN2: 2,
	SQRT: 1, ABS: 1, POT: 1, TRUNC: 1, ROUND: 1, LN: 1, EXP: 1,
	MINVAL: 2, MAXVAL: 2, BOUND: 3
};

function asNumber(value) {
	if (typeof value === 'number') {
		return value;
	}
	if (typeof value === 'boolean') {
		return value ? 1 : 0;
	}
	throw new VarError('a number is required here');
}

function asBool(value) {
	if (typeof value === 'boolean') {
		return value;
	}
	if (typeof value === 'number') {
		return value !== 0;
	}
	if (typeof value === 'string') {
		return value.length > 0;
	}
	throw new VarError('a logical value is required here');
}

class Evaluator {
	constructor(store, tokens, pos) {
		this.store = store;
		this.tokens = tokens;
		this.pos = pos || 0;
	}

	peek() {
		return this.tokens[this.pos];
	}

	next() {
		return this.tokens[this.pos++];
	}

	isOp(value) {
		const t = this.peek();
		return t && t.kind === 'op' && t.value === value;
	}

	isWord(word) {
		const t = this.peek();
		return t && t.kind === 'ident' && t.value === word;
	}

	expectOp(value) {
		if (!this.isOp(value)) {
			throw new VarError(`expected '${value}'`);
		}
		this.next();
	}

	/** Parse and evaluate one expression; stops at the first token
	 *  that cannot continue it. Returns the value. */
	parseExpression() {
		return this.parseComparison();
	}

	parseComparison() {
		let left = this.parseConcat();
		for (;;) {
			const t = this.peek();
			if (!t || t.kind !== 'op' ||
				!['==', '<>', '>', '<', '>=', '<='].includes(t.value)) {
				return left;
			}
			const op = this.next().value;
			const right = this.parseConcat();
			if (typeof left === 'string' || typeof right === 'string') {
				if (op === '==') left = left === right;
				else if (op === '<>') left = left !== right;
				else throw new VarError(`operator ${op} is not defined for strings`);
				continue;
			}
			const a = asNumber(left);
			const b = asNumber(right);
			switch (op) {
				case '==': left = a === b; break;
				case '<>': left = a !== b; break;
				case '>': left = a > b; break;
				case '<': left = a < b; break;
				case '>=': left = a >= b; break;
				case '<=': left = a <= b; break;
			}
		}
	}

	parseConcat() {
		let left = this.parseOr();
		while (this.isOp('<<')) {
			this.next();
			const right = this.parseOr();
			if (typeof left !== 'string' || typeof right !== 'string') {
				throw new VarError('<< concatenates strings');
			}
			left = left + right;
		}
		return left;
	}

	parseOr() {
		let left = this.parseXor();
		while (this.isWord('OR')) {
			this.next();
			// Parse the right operand BEFORE combining: JS
			// short-circuiting must not leave its tokens unread.
			const right = this.parseXor();
			left = asBool(left) || asBool(right);
		}
		return left;
	}

	parseXor() {
		let left = this.parseAnd();
		while (this.isWord('XOR')) {
			this.next();
			left = asBool(left) !== asBool(this.parseAnd());
		}
		return left;
	}

	parseAnd() {
		let left = this.parseBOr();
		while (this.isWord('AND')) {
			this.next();
			// Parse the right operand BEFORE combining: JS
			// short-circuiting must not leave its tokens unread.
			const right = this.parseBOr();
			left = asBool(left) && asBool(right);
		}
		return left;
	}

	parseBOr() {
		let left = this.parseBXor();
		while (this.isWord('B_OR')) {
			this.next();
			left = (asNumber(left) | asNumber(this.parseBXor())) | 0;
		}
		return left;
	}

	parseBXor() {
		let left = this.parseBAnd();
		while (this.isWord('B_XOR')) {
			this.next();
			left = (asNumber(left) ^ asNumber(this.parseBAnd())) | 0;
		}
		return left;
	}

	parseBAnd() {
		let left = this.parseAdd();
		while (this.isWord('B_AND')) {
			this.next();
			left = (asNumber(left) & asNumber(this.parseAdd())) | 0;
		}
		return left;
	}

	parseAdd() {
		let left = this.parseMul();
		for (;;) {
			if (this.isOp('+')) {
				this.next();
				left = asNumber(left) + asNumber(this.parseMul());
			} else if (this.isOp('-')) {
				this.next();
				left = asNumber(left) - asNumber(this.parseMul());
			} else {
				return left;
			}
		}
	}

	parseMul() {
		let left = this.parseUnary();
		for (;;) {
			if (this.isOp('*')) {
				this.next();
				left = asNumber(left) * asNumber(this.parseUnary());
			} else if (this.isOp('/')) {
				this.next();
				const b = asNumber(this.parseUnary());
				if (b === 0) throw new VarError('division by zero');
				left = asNumber(left) / b;
			} else if (this.isWord('DIV')) {
				this.next();
				const b = asNumber(this.parseUnary());
				if (b === 0) throw new VarError('division by zero');
				const a = asNumber(left);
				left = Number.isInteger(a) && Number.isInteger(b)
					? Math.trunc(a / b)
					: a / b;
			} else if (this.isWord('MOD')) {
				this.next();
				const b = asNumber(this.parseUnary());
				if (b === 0) throw new VarError('division by zero');
				left = Math.trunc(asNumber(left)) % Math.trunc(b);
			} else {
				return left;
			}
		}
	}

	parseUnary() {
		if (this.isWord('NOT')) {
			this.next();
			return !asBool(this.parseUnary());
		}
		if (this.isWord('B_NOT')) {
			this.next();
			return ~asNumber(this.parseUnary());
		}
		if (this.isOp('-')) {
			this.next();
			return -asNumber(this.parseUnary());
		}
		if (this.isOp('+')) {
			this.next();
			return asNumber(this.parseUnary());
		}
		return this.parsePrimary();
	}

	parsePrimary() {
		const t = this.next();
		if (!t) {
			throw new VarError('unexpected end of expression');
		}
		if (t.kind === 'number') {
			return t.value;
		}
		if (t.kind === 'string') {
			return t.value;
		}
		if (t.kind === 'op' && t.value === '(') {
			const value = this.parseExpression();
			this.expectOp(')');
			return value;
		}
		if (t.kind === 'dollar') {
			const nameTok = this.next();
			if (!nameTok || nameTok.kind !== 'ident') {
				throw new VarError('expected a variable name after $');
			}
			if (isRParam(nameTok.value)) {
				return this.store.get(nameTok.value, this.parseIndices());
			}
			throw new VarError(
				`$${nameTok.value} is a system variable and has no value in the store`
			);
		}
		if (t.kind === 'ident') {
			const name = t.value;
			if (this.isOp('(') && FUNCTIONS[name]) {
				this.next();
				const args = [];
				if (!this.isOp(')')) {
					args.push(asNumber(this.parseExpression()));
					while (this.isOp(',')) {
						this.next();
						args.push(asNumber(this.parseExpression()));
					}
				}
				this.expectOp(')');
				if (args.length !== FUNCTION_ARITY[name]) {
					throw new VarError(
						`${name} takes ${FUNCTION_ARITY[name]} argument(s), got ${args.length}`
					);
				}
				return FUNCTIONS[name](args);
			}
			if (name === 'TRUE') return true;
			if (name === 'FALSE') return false;
			return this.store.get(name, this.parseIndices());
		}
		throw new VarError(`unexpected token '${t.value}'`);
	}

	parseIndices() {
		if (!this.isOp('[')) {
			return undefined;
		}
		this.next();
		const indices = [asNumber(this.parseExpression())];
		while (this.isOp(',')) {
			this.next();
			indices.push(asNumber(this.parseExpression()));
		}
		this.expectOp(']');
		return indices.map((v) => Math.trunc(v));
	}
}

/** Evaluate an expression text against a store. Throws VarError. */
function evaluate(store, text) {
	const tokens = tokenize(text);
	const ev = new Evaluator(store, tokens, 0);
	const value = ev.parseExpression();
	if (ev.pos !== tokens.length) {
		throw new VarError('the expression does not end here');
	}
	return value;
}

module.exports = {
	VarError,
	tokenize,
	createStore,
	Evaluator,
	evaluate,
	isRParam,
	NUMERIC_TYPES,
	ALL_TYPES
};
