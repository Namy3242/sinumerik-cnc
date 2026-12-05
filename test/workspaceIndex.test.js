'use strict';

// Unit tests for the cross-file subprogram index. Run with:
//   node --test test/workspaceIndex.test.js

const test = require('node:test');
const assert = require('node:assert');
const {
	buildIndex,
	createIndex,
	indexFile,
	removeFile,
	resolveSubprogram,
	resolveVariable,
	crossFileDefinitions,
	isGudDefinitionFile,
	subprogramNameForFile,
	subprogramReferenceAt
} = require('../src/workspaceIndex');

const MAIN = {
	path: '/ws/MAIN.mpf',
	text: 'N10 CALL DRILL_AUX\nN20 FINISH\nM30'
};
const DRILL = {
	path: '/ws/DRILL_AUX.spf',
	text: 'PROC DRILL_AUX(REAL DEPTH)\nG1 Z=-DEPTH\nRET'
};
const FINISH = {
	path: '/ws/FINISH.spf',
	// No PROC header: on the control the file itself is the
	// subprogram, found by its name.
	text: 'G1 X10\nRET'
};

test('a call resolves to the PROC definition in another file', () => {
	const index = buildIndex([MAIN, DRILL, FINISH]);
	const found = resolveSubprogram(index, 'DRILL_AUX');
	assert.strictEqual(found.length, 1);
	assert.strictEqual(found[0].path, DRILL.path);
	assert.strictEqual(found[0].via, 'proc');
	assert.strictEqual(
		DRILL.text.slice(found[0].start, found[0].end),
		'DRILL_AUX'
	);
});

test('resolution is case-insensitive', () => {
	const index = buildIndex([DRILL]);
	const found = resolveSubprogram(index, 'drill_aux');
	assert.strictEqual(found.length, 1);
	assert.strictEqual(found[0].via, 'proc');
});

test('a name without a PROC falls back to the like-named file', () => {
	const index = buildIndex([MAIN, DRILL, FINISH]);
	const found = resolveSubprogram(index, 'FINISH');
	assert.strictEqual(found.length, 1);
	assert.strictEqual(found[0].path, FINISH.path);
	assert.strictEqual(found[0].via, 'file');
	assert.strictEqual(found[0].start, 0);
	assert.strictEqual(found[0].end, 0);
});

test('a PROC definition wins over the file-name fallback', () => {
	const named = { path: '/ws/BOTH.spf', text: 'G1 X0\nRET' };
	const defining = { path: '/ws/HELPER.spf', text: 'PROC BOTH()\nRET' };
	const index = buildIndex([named, defining]);
	const found = resolveSubprogram(index, 'BOTH');
	assert.strictEqual(found.length, 1);
	assert.strictEqual(found[0].path, defining.path);
	assert.strictEqual(found[0].via, 'proc');
});

test('several definitions of one name are all returned', () => {
	const a = { path: '/ws/A_DIR/UTIL.spf', text: 'PROC SHARED()\nRET' };
	const b = { path: '/ws/B_DIR/UTIL.spf', text: 'PROC SHARED()\nRET' };
	const index = buildIndex([b, a]);
	const found = resolveSubprogram(index, 'SHARED');
	assert.strictEqual(found.length, 2);
	// Sorted by path, so the order does not depend on indexing order.
	assert.deepStrictEqual(
		found.map((f) => f.path),
		[a.path, b.path]
	);
	assert.ok(found.every((f) => f.via === 'proc'));
});

test('an unknown name resolves to nothing', () => {
	const index = buildIndex([MAIN, DRILL]);
	assert.deepStrictEqual(resolveSubprogram(index, 'NO_SUCH'), []);
});

test('re-indexing a changed file moves its definition', () => {
	const index = createIndex();
	indexFile(index, '/ws/MOVING.spf', 'PROC PROG_A()\nRET');
	const before = resolveSubprogram(index, 'PROG_A');
	assert.strictEqual(before.length, 1);

	indexFile(index, '/ws/MOVING.spf', '\n\nPROC PROG_A()\nRET');
	const after = resolveSubprogram(index, 'PROG_A');
	assert.strictEqual(after.length, 1);
	assert.strictEqual(after[0].start, before[0].start + 2);
});

test('re-indexing a changed file replaces the old definition', () => {
	const index = createIndex();
	indexFile(index, '/ws/MOVING.spf', 'PROC PROG_A()\nRET');
	indexFile(index, '/ws/MOVING.spf', 'PROC PROG_B()\nRET');
	// MOVING is not named PROG_A either, so nothing is left.
	assert.deepStrictEqual(resolveSubprogram(index, 'PROG_A'), []);
	assert.strictEqual(resolveSubprogram(index, 'PROG_B').length, 1);
});

test('removing a file removes its definitions and its name', () => {
	const index = buildIndex([DRILL]);
	removeFile(index, DRILL.path);
	assert.deepStrictEqual(resolveSubprogram(index, 'DRILL_AUX'), []);
});

test('the file-name table maps base names, uppercased', () => {
	assert.strictEqual(subprogramNameForFile('/a/b/MAIN.mpf'), 'MAIN');
	assert.strictEqual(subprogramNameForFile('C:\\prg\\Mill.SPF'), 'MILL');
	assert.strictEqual(
		subprogramNameForFile('file:///ws/Part_1.spf'),
		'PART_1'
	);
});

// --- subprogramReferenceAt -------------------------------------------

const refAt = (text, name) =>
	subprogramReferenceAt(text, text.indexOf(name));

test('a name after CALL is a subprogram reference', () => {
	const ref = refAt('N10 CALL SUB1', 'SUB1');
	assert.strictEqual(ref.name, 'SUB1');
});

test('a name after MCALL is a subprogram reference', () => {
	const ref = refAt('MCALL SUB2(1, 2)', 'SUB2');
	assert.strictEqual(ref.name, 'SUB2');
});

test('a name after EXTERN is a subprogram reference', () => {
	const ref = refAt('EXTERN SUB3(INT, REAL)', 'SUB3');
	assert.strictEqual(ref.name, 'SUB3');
});

test('a call at the start of a block is a subprogram reference', () => {
	assert.strictEqual(refAt('SUB4(3)', 'SUB4').name, 'SUB4');
	assert.strictEqual(refAt('N10 SUB5', 'SUB5').name, 'SUB5');
	assert.strictEqual(refAt('N10 SUB6(3) ; a comment', 'SUB6').name, 'SUB6');
});

test('a jump target is not a subprogram reference', () => {
	assert.strictEqual(refAt('IF R1>0 GOTOF LABEL1', 'LABEL1'), undefined);
});

test('a DEF variable is not a subprogram reference', () => {
	assert.strictEqual(refAt('DEF INT MYVAR', 'MYVAR'), undefined);
});

test('an assigned name is not a subprogram reference', () => {
	assert.strictEqual(refAt('X=SUB7', 'SUB7'), undefined);
});

test('the name in a PROC header is a definition, not a reference', () => {
	assert.strictEqual(refAt('PROC SUB8()', 'SUB8'), undefined);
});

test('a name inside a comment is not a reference', () => {
	assert.strictEqual(refAt('; CALL SUB9', 'SUB9'), undefined);
});

test('a label definition is not a subprogram reference', () => {
	assert.strictEqual(refAt('SUB10: G1 X0', 'SUB10'), undefined);
});

test('a reference in one file resolves through the index', () => {
	const index = buildIndex([MAIN, DRILL, FINISH]);
	const ref = subprogramReferenceAt(MAIN.text, MAIN.text.indexOf('DRILL_AUX'));
	assert.strictEqual(ref.name, 'DRILL_AUX');
	const found = resolveSubprogram(index, ref.name);
	assert.strictEqual(found.length, 1);
	assert.strictEqual(found[0].path, DRILL.path);
});

// --- DEF variables across files ------------------------------------

const GUD = {
	path: '/ws/_N_UGUD_DEF.def',
	text: 'DEF NCK REAL TOOL_RADIUS=12.5\nDEF CHAN INT POCKET_COUNT, SPARE_COUNT\nM17'
};
const GUD2 = {
	path: '/ws/_N_MGUD_DEF.def',
	text: 'DEF REAL TOOL_RADIUS\nDEF BOOL MACHINE_READY'
};
const PROG = {
	path: '/ws/PART.mpf',
	text: 'G1 X=TOOL_RADIUS F100\nIF POCKET_COUNT>0 GOTOF END\nEND: M30'
};

test('a DEF variable resolves to its definition file', () => {
	const index = buildIndex([PROG, GUD]);
	const found = resolveVariable(index, 'TOOL_RADIUS');
	assert.strictEqual(found.length, 1);
	assert.strictEqual(found[0].path, GUD.path);
	assert.strictEqual(
		GUD.text.slice(found[0].start, found[0].end),
		'TOOL_RADIUS'
	);
});

test('variable resolution is case-insensitive', () => {
	const index = buildIndex([GUD]);
	assert.strictEqual(resolveVariable(index, 'tool_radius').length, 1);
	assert.strictEqual(resolveVariable(index, 'pocket_count').length, 1);
});

test('scoped DEF statements index every name they define', () => {
	const index = buildIndex([GUD]);
	assert.strictEqual(resolveVariable(index, 'SPARE_COUNT').length, 1);
});

test('every defining file is returned, sorted by path', () => {
	const index = buildIndex([GUD, GUD2]);
	const found = resolveVariable(index, 'TOOL_RADIUS');
	assert.strictEqual(found.length, 2);
	assert.strictEqual(found[0].path, GUD2.path);
	assert.strictEqual(found[1].path, GUD.path);
});

test('an unknown variable resolves to nothing', () => {
	const index = buildIndex([GUD]);
	assert.deepStrictEqual(resolveVariable(index, 'NOPE'), []);
});

test('variables and subprograms resolve independently', () => {
	const index = buildIndex([MAIN, DRILL, GUD]);
	assert.deepStrictEqual(resolveVariable(index, 'DRILL_AUX'), []);
	assert.deepStrictEqual(resolveSubprogram(index, 'TOOL_RADIUS'), []);
	assert.strictEqual(resolveSubprogram(index, 'DRILL_AUX').length, 1);
});

test('re-indexing a file replaces its variable definitions', () => {
	const index = buildIndex([GUD]);
	indexFile(index, GUD.path, 'DEF REAL OTHER_VAR\nM17');
	assert.deepStrictEqual(resolveVariable(index, 'TOOL_RADIUS'), []);
	assert.strictEqual(resolveVariable(index, 'OTHER_VAR').length, 1);
});

test('removing a file drops its variable definitions', () => {
	const index = buildIndex([GUD, GUD2]);
	removeFile(index, GUD.path);
	const found = resolveVariable(index, 'TOOL_RADIUS');
	assert.strictEqual(found.length, 1);
	assert.strictEqual(found[0].path, GUD2.path);
	assert.deepStrictEqual(resolveVariable(index, 'POCKET_COUNT'), []);
});

// --- GUD-only cross-file variables (Job Planning §1.1.5) -----------

test('GUD definition files are recognized by name', () => {
	for (const path of [
		'/ws/_N_SGUD_DEF.def',
		'/ws/_N_MGUD_DEF.def',
		'/ws/_N_UGUD_DEF.def',
		'/ws/_N_GUD4_DEF.def',
		'C:\\PRG\\_n_ugud_def.DEF'
	]) {
		assert.strictEqual(isGudDefinitionFile(path), true, path);
	}
	for (const path of ['/ws/MAIN.mpf', '/ws/SUB.spf', '/ws/GUDRUN.mpf', '/ws/_N_UGUD.def']) {
		assert.strictEqual(isGudDefinitionFile(path), false, path);
	}
});

test('a DEF inside a subprogram (LUD) does not resolve across files', () => {
	const sub = {
		path: '/ws/SUB2.spf',
		text: 'PROC SUB2\nDEF INT VAR2\nVAR2=1\nRET'
	};
	const index = buildIndex([sub]);
	assert.deepStrictEqual(resolveVariable(index, 'VAR2'), []);
});

test('a DEF in a plain program file does not resolve across files', () => {
	const prog = { path: '/ws/MAIN.mpf', text: 'DEF REAL TEMP\nG1 X=TEMP\nM30' };
	const index = buildIndex([prog]);
	assert.deepStrictEqual(resolveVariable(index, 'TEMP'), []);
});

test('SGUD and GUD4 definition files resolve like UGUD', () => {
	const sgud = { path: '/ws/_N_SGUD_DEF.def', text: 'DEF NCK INT SYS_VAR' };
	const g4 = { path: '/ws/_N_GUD4_DEF.def', text: 'DEF CHAN REAL CHAN_VAR' };
	const index = buildIndex([sgud, g4]);
	assert.strictEqual(resolveVariable(index, 'SYS_VAR').length, 1);
	assert.strictEqual(resolveVariable(index, 'CHAN_VAR').length, 1);
});

test('a GUD file can hold a PROC and a variable of the same name', () => {
	const mixed = {
		path: '/ws/_N_UGUD_DEF.def',
		text: 'DEF INT SHARED\nPROC SHARED()\nRET'
	};
	const index = buildIndex([mixed]);
	const vars = resolveVariable(index, 'SHARED');
	assert.strictEqual(vars.length, 1);
	assert.strictEqual(mixed.text.slice(vars[0].start, vars[0].end), 'SHARED');
	assert.strictEqual(vars[0].start, 8);
	const procs = resolveSubprogram(index, 'SHARED');
	assert.strictEqual(procs.length, 1);
	assert.strictEqual(procs[0].via, 'proc');
});

test('duplicate DEFs in one GUD file are all returned, once', () => {
	const dup = { path: '/ws/_N_UGUD_DEF.def', text: 'DEF INT DUP\nDEF REAL DUP\nM17' };
	const index = buildIndex([dup]);
	indexFile(index, dup.path, dup.text);
	const found = resolveVariable(index, 'DUP');
	assert.strictEqual(found.length, 2);
	assert.strictEqual(found[0].start, 8);
	assert.strictEqual(found[1].start, 21);
});

test('re-indexing a GUD file drops only the removed variables', () => {
	const file = { path: '/ws/_N_UGUD_DEF.def', text: 'DEF INT KEEP, DROP' };
	const index = buildIndex([file]);
	indexFile(index, file.path, 'DEF INT KEEP');
	assert.strictEqual(resolveVariable(index, 'KEEP').length, 1);
	assert.deepStrictEqual(resolveVariable(index, 'DROP'), []);
});

// --- crossFileDefinitions: the provider's decision -----------------

const crossAt = (index, text, name, selfPath) =>
	crossFileDefinitions(index, text, text.indexOf(name), selfPath);

test('a call resolves cross-file as a subprogram (PROC)', () => {
	const index = buildIndex([MAIN, DRILL, GUD]);
	const cross = crossAt(index, MAIN.text, 'DRILL_AUX', MAIN.path);
	assert.strictEqual(cross.kind, 'subprogram');
	assert.strictEqual(cross.candidates.length, 1);
	assert.strictEqual(cross.candidates[0].path, DRILL.path);
});

test('a call falls back to the like-named file, not to a variable', () => {
	const index = buildIndex([MAIN, FINISH, GUD]);
	const cross = crossAt(index, MAIN.text, 'FINISH', MAIN.path);
	assert.strictEqual(cross.kind, 'subprogram');
	assert.strictEqual(cross.candidates[0].via, 'file');
});

test('a call with no subprogram target never lands on a variable', () => {
	// TOOL_RADIUS is a GUD variable, but here it is used as a call.
	const text = 'N10 TOOL_RADIUS\nM30';
	const index = buildIndex([GUD]);
	const cross = crossAt(index, text, 'TOOL_RADIUS', PROG.path);
	assert.strictEqual(cross.kind, 'subprogram');
	assert.deepStrictEqual(cross.candidates, []);
});

test('an ordinary variable use resolves to the GUD definition', () => {
	const index = buildIndex([PROG, GUD]);
	const cross = crossAt(index, PROG.text, 'TOOL_RADIUS', PROG.path);
	assert.strictEqual(cross.kind, 'variable');
	assert.strictEqual(cross.candidates.length, 1);
	assert.strictEqual(cross.candidates[0].path, GUD.path);
});

test('candidates from the current file are excluded', () => {
	const index = buildIndex([GUD]);
	const cross = crossAt(index, GUD.text, 'TOOL_RADIUS', GUD.path);
	assert.strictEqual(cross.kind, 'variable');
	assert.deepStrictEqual(cross.candidates, []);
});

test('a GOTOF target does not resolve to a GUD variable', () => {
	const text = 'GOTOF TOOL_RADIUS\nM30';
	const index = buildIndex([GUD]);
	assert.strictEqual(crossAt(index, text, 'TOOL_RADIUS', PROG.path), null);
});

test('a name inside a comment does not resolve', () => {
	const text = '; setup uses TOOL_RADIUS here\nM30';
	const index = buildIndex([GUD]);
	assert.strictEqual(crossAt(index, text, 'TOOL_RADIUS', PROG.path), null);
});
