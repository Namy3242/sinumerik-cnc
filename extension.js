'use strict';

// Editor assistance for SINUMERIK programs.
//
// - Cycle parameter-name hints: shows the name of each cycle argument
//   as an inlay hint, explains cycles and arguments on hover, offers
//   signature help while a call is being typed (the parameter the
//   cursor is on stays highlighted), and warns when a call passes
//   more arguments than the cycle takes.
//   Only the cycles listed in src/cycles.js (verified against the
//   Siemens programming manual) are supported.
// - G-code hover: explains the codes listed in src/gcodes.js
// - M-function hover and spindle/coolant state: the predefined
//   M functions of src/mcodes.js are explained on hover, and the
//   modal status bar also shows the spindle (M3/M4/M5/M70) and
//   coolant (M7/M8/M9) state selected up to the cursor line
//   (see src/modal.js mStateAt).
//   (meaning, G group, modal or non-modal).
// - Modal state tracker: the status bar shows the modal codes the
//   file itself has selected up to the cursor line. Groups the file
//   never sets are not shown: their power-on defaults come from
//   machine data ($MC_GCODE_RESET_VALUES), not from the program.
// - Structural diagnostics: unmatched control structures
//   (IF/LOOP/WHILE/FOR/REPEAT/CASE), duplicate block numbers and
//   blocks longer than 512 characters are flagged as warnings
//   (see src/structure.js).
// - Go to definition / find references for DEF variables, block
//   labels and PROC subprograms (see src/symbols.js). Subprogram
//   definitions are also found across the files of the workspace:
//   an index of every PROC definition and program file is kept up
//   to date (see src/workspaceIndex.js).
// - MCALL warning: a modal call (MCALL ...) that is still active at
//   the program end was probably meant to be cancelled with a bare
//   MCALL block (see src/mcall.js).
// - Frame state: the status bar also shows the programmable frame
//   ($P_PFRAME) the file builds up to the cursor line — translation,
//   rotation, scaling and mirroring with their actual values — and
//   the command "SINUMERIK: Show Frame State at Cursor" opens a
//   report of how the frame was built. The replay follows the
//   manual (section 2.12): a substituting command (TRANS/ROT/
//   SCALE/MIRROR) deletes all previously programmed frame
//   statements, only the additive forms (A…) accumulate
//   (see src/frames.js).
// - Formatter: document and range formatting with the
//   conservative formatter of src/format.js (word spacing and
//   comment spacing; optional keyword uppercasing via the
//   sinumerik.format.uppercaseKeywords setting).
// - Show Tool List command: opens a setup sheet of the program's
//   tool selections (T…, with the D edge in effect, in order of
//   appearance; see src/tools.js).
// - Renumber Block Numbers command: renumbers the block-leading
//   N numbers in document order (start/step from the
//   sinumerik.renumber settings). Label definitions — including
//   "N10:" — are never touched, and jump references to renumbered
//   numbers (block numbers are valid jump destinations, manual
//   3.1.5.2) are updated throughout the document
//   (see src/renumber.js).
// - Undefined subprogram warning: a subprogram that is called but
//   defined nowhere — no PROC in the file or the workspace, no
//   like-named file, no EXTERN declaration — is flagged, because on
//   the control that call stops the machine with an alarm. Standard
//   cycles (CYCLE…) live on the control and are never flagged.
//   Only checked for files inside a workspace folder, where the
//   index covers the neighbouring files (see src/undefinedCalls.js).
// - NC variable hover: explains the system variables and machine
//   data listed in src/variables-data.js (extracted from the
//   SINUMERIK 840D sl "NC Variables" list manual, 06/2019) —
//   meaning, data type, unit and read/write access
//   (see src/variables.js).
// - NC language element hover: explains the functions and
//   keywords of the NC language listed in
//   src/operations-data.js (extracted from the SINUMERIK
//   840D sl "Job Planning" manual, section 17.1 "Operations",
//   09/2011) — meaning, modal effectiveness where the table
//   states it, and the manual reference
//   (see src/operations.js).

const vscode = require('vscode');
const { CYCLES } = require('./src/cycles');
const { parseCycleCalls, signature } = require('./src/parser');
const { GROUP_NAMES } = require('./src/gcodes');
const {
	modalStateAt,
	formatModalState,
	gcodeAtOffset,
	mcodeAtOffset,
	mStateAt,
	formatMState
} = require('./src/modal');
const {
	frameStateAt,
	frameCommandAt,
	formatFrameSummary,
	formatFrameReport
} = require('./src/frames');
const { checkStructure } = require('./src/structure');
const { collectDefinitions, collectOccurrences } = require('./src/symbols');
const { checkMcall } = require('./src/mcall');
const { variableAtOffset } = require('./src/variables');
const { operationAtOffset } = require('./src/operations');
const { signatureHelpAt, signatureInfo } = require('./src/signature');
const { renumberBlocks } = require('./src/renumber');
const { extractToolList, formatToolReport } = require('./src/tools');
const { estimateMachiningTime, formatEstimateReport } = require('./src/estimate');
const { formatProgram } = require('./src/format');
const { checkUndefinedSubprograms } = require('./src/undefinedCalls');
const {
	createIndex,
	buildIndex,
	indexFile,
	removeFile,
	resolveSubprogram,
	resolveVariable,
	subprogramReferenceAt
} = require('./src/workspaceIndex');

const SELECTOR = { language: 'sinumerik' };

function mcodeMarkdown(entry) {
	const md = new vscode.MarkdownString();
	md.appendMarkdown(`**${entry.code}** — ${entry.desc}\n\n`);
	if (entry.conventional) {
		md.appendMarkdown(
			'Conventional assignment (not one of the predefined M ' +
			'functions): the manual\'s examples use this number for ' +
			'coolant throughout, but formally the free M numbers are ' +
			'defined by the machine manufacturer.'
		);
	} else {
		md.appendMarkdown('Predefined M function (manual §2.13.1)');
	}
	return md;
}

function variableMarkdown(entry) {
	const md = new vscode.MarkdownString();
	const headline = entry.short || entry.desc || '';
	md.appendMarkdown(`**${entry.name}**${headline ? ` — ${headline}` : ''}\n\n`);
	if (entry.desc && entry.desc !== entry.short) {
		md.appendMarkdown(`${entry.desc}\n\n`);
	}
	const facts = [];
	if (entry.type) {
		facts.push(`Type ${entry.type}`);
	}
	if (entry.unit) {
		facts.push(`Unit ${entry.unit}`);
	}
	if (entry.access) {
		facts.push(entry.access);
	}
	if (entry.md) {
		facts.push(entry.md);
	}
	if (facts.length > 0) {
		md.appendMarkdown(`${facts.join(' · ')}\n\n`);
	}
	md.appendMarkdown('NC variable (840D sl NC Variables list manual, 06/2019)');
	return md;
}

function operationMarkdown(entry) {
	const md = new vscode.MarkdownString();
	md.appendMarkdown(`**${entry.name}** — ${entry.desc}\n\n`);
	const facts = [];
	if (entry.w === 'm') {
		facts.push('Modal');
	} else if (entry.w === 's') {
		facts.push('Non-modal');
	} else if (entry.w === 'm/s') {
		facts.push('Modal or non-modal (m/s)');
	} else if (entry.w) {
		facts.push(`Effectiveness ${entry.w}`);
	}
	if (entry.note) {
		facts.push(entry.note);
	}
	if (facts.length > 0) {
		md.appendMarkdown(`${facts.join(' · ')}\n\n`);
	}
	if (entry.manual || entry.section) {
		const ref = [entry.manual, entry.section].filter(Boolean).join(' — ');
		md.appendMarkdown(
			`See: ${ref}${entry.page ? `, p.${entry.page}` : ''}\n\n`
		);
	}
	md.appendMarkdown(
		'NC language element (Job Planning manual §17.1 "Operations", 09/2011)'
	);
	return md;
}

function gcodeMarkdown(entry) {
	const md = new vscode.MarkdownString();
	const groupName = GROUP_NAMES[entry.group] || '';
	md.appendMarkdown(`**${entry.code}** — ${entry.desc}\n\n`);
	md.appendMarkdown(
		`G group ${entry.group}${groupName ? ` (${groupName})` : ''} · ` +
		(entry.modal ? 'Modal' : 'Non-modal (effective in its block only)')
	);
	if (entry.group === 3) {
		md.appendMarkdown(
			'\n\nFrame commands of different components ' +
			'(translation / rotation / scaling / mirroring) combine; ' +
			'the absolute form replaces, the additive form (A…) adds.'
		);
	}
	return md;
}

const ABSOLUTE_FRAME_WORDS = new Set(['TRANS', 'ROT', 'SCALE', 'MIRROR']);

function frameMarkdown(document, frameHit) {
	const md = new vscode.MarkdownString();
	const line = document.positionAt(frameHit.start).line;
	const lineEndOffset = document.offsetAt(document.lineAt(line).range.end);
	const state = frameStateAt(document.getText(), lineEndOffset);
	const summary = formatFrameSummary(state);
	if (ABSOLUTE_FRAME_WORDS.has(frameHit.command)) {
		md.appendMarkdown(
			`**${frameHit.command}** — substituting (absolute) frame command\n\n` +
				'It deletes **all** previously programmed frame statements: ' +
				'only this command takes effect, and everything built before ' +
				'it (translation, rotation, scaling, mirroring) is discarded ' +
				'(Programming Manual, section 2.12.2). Use the additive form ' +
				'(A…) to build on the current frame.\n\n'
		);
	} else if (frameHit.command === 'G58' || frameHit.command === 'G59') {
		md.appendMarkdown(
			`**${frameHit.command}** — programmable work offset: replaces the ` +
				(frameHit.command === 'G58' ? 'coarse' : 'fine') +
				' translation component for the specified axes; the other ' +
				'frame components are not affected (section 2.12.4).\n\n'
		);
	} else {
		md.appendMarkdown(
			`**${frameHit.command}** — additive frame command: it builds on ` +
				'the current programmable frame.\n\n'
		);
	}
	md.appendMarkdown(`Frame after this block: ${summary || '(identity)'}`);
	return md;
}

function cycleNote(name) {
	return (
		`SINUMERIK cycle with ${CYCLES[name].length} parameters. ` +
		'Trailing arguments may be omitted; an empty argument (`,,`) keeps its default.'
	);
}

function signatureMarkdown(name) {
	const md = new vscode.MarkdownString();
	md.appendCodeblock(signature(name, CYCLES), 'sinumerik');
	md.appendMarkdown(cycleNote(name));
	return md;
}

function activate(context) {
	// --- Inlay hints: "RTP:" in front of every argument ---------------
	context.subscriptions.push(
		vscode.languages.registerInlayHintsProvider(SELECTOR, {
			provideInlayHints(document, range) {
				const rangeStart = document.offsetAt(range.start);
				const rangeEnd = document.offsetAt(range.end);
				const hints = [];
				for (const call of parseCycleCalls(document.getText(), CYCLES)) {
					for (const arg of call.args) {
						if (!arg.param) {
							continue;
						}
						if (arg.textStart < rangeStart || arg.textStart > rangeEnd) {
							continue;
						}
						const hint = new vscode.InlayHint(
							document.positionAt(arg.textStart),
							`${arg.param}:`
						);
						hint.kind = vscode.InlayHintKind.Parameter;
						hint.paddingRight = true;
						hints.push(hint);
					}
				}
				return hints;
			}
		})
	);

	// --- Hover: signature on the cycle name, parameter on arguments ---
	context.subscriptions.push(
		vscode.languages.registerHoverProvider(SELECTOR, {
			provideHover(document, position) {
				const offset = document.offsetAt(position);
				const calls = parseCycleCalls(document.getText(), CYCLES);
				for (const call of calls) {
					if (offset >= call.nameStart && offset <= call.nameEnd) {
						return new vscode.Hover(
							signatureMarkdown(call.name),
							new vscode.Range(
								document.positionAt(call.nameStart),
								document.positionAt(call.nameEnd)
							)
						);
					}
					if (call.closeParen > 0 && offset > call.openParen && offset < call.closeParen) {
						// An NC variable used as an argument (e.g.
						// $P_TOOLR as the RTP of CYCLE81) gets its
						// own dictionary hover, not the argument's.
						const vHit = variableAtOffset(document.getText(), offset);
						if (vHit) {
							return new vscode.Hover(
								variableMarkdown(vHit.entry),
								new vscode.Range(
									document.positionAt(vHit.start),
									document.positionAt(vHit.end)
								)
							);
						}
						// A language element used inside an argument
						// (SIN in CYCLE81(SIN(30), ...)) has its own
						// dictionary entry and wins over the argument
						// description below.
						const oHit = operationAtOffset(document.getText(), offset);
						if (oHit) {
							return new vscode.Hover(
								operationMarkdown(oHit.entry),
								new vscode.Range(
									document.positionAt(oHit.start),
									document.positionAt(oHit.end)
								)
							);
						}
						const arg = call.args.find((a) => offset >= a.start && offset <= a.end);
						if (!arg) {
							return undefined;
						}
						if (arg.param) {
							const md = new vscode.MarkdownString();
							md.appendMarkdown(
								`**${arg.param}** — argument ${arg.index + 1} of ${call.name}\n\n`
							);
							md.appendCodeblock(signature(call.name, CYCLES), 'sinumerik');
							return new vscode.Hover(md);
						}
						const md = new vscode.MarkdownString();
						md.appendMarkdown(
							`Argument ${arg.index + 1} of ${call.name}: ` +
							`this cycle takes only ${CYCLES[call.name].length} arguments.`
						);
						return new vscode.Hover(md);
					}
				}
				// A known cycle name without a call (e.g. after MCALL).
				const wordRange = document.getWordRangeAtPosition(
					position,
					/[A-Za-z_][A-Za-z0-9_]*/
				);
				if (wordRange) {
					const word = document.getText(wordRange);
					if (Object.prototype.hasOwnProperty.call(CYCLES, word)) {
						return new vscode.Hover(signatureMarkdown(word), wordRange);
					}
				}
				// A frame command (TRANS, AROT, G58, ...): show the
				// frame this block leaves behind.
				const frameHit = frameCommandAt(document.getText(), offset);
				if (frameHit) {
					return new vscode.Hover(
						frameMarkdown(document, frameHit),
						new vscode.Range(
							document.positionAt(frameHit.start),
							document.positionAt(frameHit.end)
						)
					);
				}
				// A G code or modal program word from the dictionary.
				const hit = gcodeAtOffset(document.getText(), offset);
				if (hit) {
					return new vscode.Hover(
						gcodeMarkdown(hit.entry),
						new vscode.Range(
							document.positionAt(hit.start),
							document.positionAt(hit.end)
						)
					);
				}
				// A predefined M function from the dictionary.
				const mHit = mcodeAtOffset(document.getText(), offset);
				if (mHit) {
					return new vscode.Hover(
						mcodeMarkdown(mHit.entry),
						new vscode.Range(
							document.positionAt(mHit.start),
							document.positionAt(mHit.end)
						)
					);
				}
				// An NC variable ($AA_..., $P_..., $TC_..., machine
				// data, ...) from the list manual dictionary.
				const vHit = variableAtOffset(document.getText(), offset);
				if (vHit) {
					return new vscode.Hover(
						variableMarkdown(vHit.entry),
						new vscode.Range(
							document.positionAt(vHit.start),
							document.positionAt(vHit.end)
						)
					);
				}
				// An NC language element (function, keyword, ...)
				// from the Job Planning operations table. Asked
				// last, so the dedicated dictionaries above win
				// for words they cover.
				const oHit = operationAtOffset(document.getText(), offset);
				if (oHit) {
					return new vscode.Hover(
						operationMarkdown(oHit.entry),
						new vscode.Range(
							document.positionAt(oHit.start),
							document.positionAt(oHit.end)
						)
					);
				}
				return undefined;
			}
		})
	);

	// --- Signature help: the call being typed -----------------------
	// While the cursor is inside a known cycle call, show its
	// signature with the argument being typed highlighted. The
	// parameter labels carry their exact ranges in the signature
	// (see src/signature.js) so prefix names (DP vs DPR) highlight
	// correctly. Calls of anything else get no signature.
	context.subscriptions.push(
		vscode.languages.registerSignatureHelpProvider(
			SELECTOR,
			{
				provideSignatureHelp(document, position) {
					const hit = signatureHelpAt(
						document.getText(),
						document.offsetAt(position),
						CYCLES
					);
					if (!hit) {
						return undefined;
					}
					const info = signatureInfo(hit.name, CYCLES);
					const sig = new vscode.SignatureInformation(
						info.label,
						new vscode.MarkdownString(cycleNote(hit.name))
					);
					sig.parameters = info.parameters.map(
						(param, index) =>
							new vscode.ParameterInformation(
								[param.start, param.end],
								`Argument ${index + 1} of ${hit.name}`
							)
					);
					const help = new vscode.SignatureHelp();
					help.signatures = [sig];
					help.activeSignature = 0;
					help.activeParameter = hit.activeIndex;
					return help;
				}
			},
			'(',
			','
		)
	);

	// --- Workspace index of subprogram definitions ------------------
	// Keys are URI strings, so an open document and the same file on
	// disk share one entry; the in-memory text of an open document
	// wins over the disk copy.
	let workspaceIndex = createIndex();
	const TARGET_GLOB = '**/*.{mpf,spf,def}';
	const indexKey = (uri) => uri.toString();
	// Assigned in the diagnostics section below: when the index
	// changes, open documents are re-checked (a subprogram that was
	// undefined may have just been defined in another file, or the
	// reverse). A no-op until diagnostics are set up.
	let onIndexChanged = () => {};

	const indexDocument = (document) => {
		indexFile(workspaceIndex, indexKey(document.uri), document.getText());
		onIndexChanged();
	};

	const indexFromDisk = async (uri) => {
		try {
			const bytes = await vscode.workspace.fs.readFile(uri);
			indexFile(
				workspaceIndex,
				indexKey(uri),
				new TextDecoder().decode(bytes)
			);
		} catch {
			removeFile(workspaceIndex, indexKey(uri));
		}
		onIndexChanged();
	};

	const rebuildWorkspaceIndex = async () => {
		const openDocs = new Map();
		for (const doc of vscode.workspace.textDocuments) {
			if (doc.languageId === 'sinumerik') {
				openDocs.set(indexKey(doc.uri), doc);
			}
		}
		const entries = [];
		const handled = new Set();
		for (const uri of await vscode.workspace.findFiles(TARGET_GLOB)) {
			const key = indexKey(uri);
			handled.add(key);
			const open = openDocs.get(key);
			if (open) {
				entries.push({ path: key, text: open.getText() });
				continue;
			}
			try {
				const bytes = await vscode.workspace.fs.readFile(uri);
				entries.push({
					path: key,
					text: new TextDecoder().decode(bytes)
				});
			} catch {
				// An unreadable file contributes nothing to the index.
			}
		}
		workspaceIndex = buildIndex(entries);
		// Open documents findFiles did not return (e.g. untitled
		// buffers) still index their PROC definitions.
		for (const [key, doc] of openDocs) {
			if (!handled.has(key)) {
				indexDocument(doc);
			}
		}
	};
	// Refresh the diagnostics once the initial build lands: when
	// every open document came from findFiles, no file event fires
	// for them, so without this the first diagnostics pass would
	// keep its (index-less) warnings until the next edit.
	void rebuildWorkspaceIndex().then(() => onIndexChanged());

	const indexWatcher = vscode.workspace.createFileSystemWatcher(TARGET_GLOB);
	indexWatcher.onDidCreate((uri) => void indexFromDisk(uri));
	indexWatcher.onDidChange((uri) => {
		const open = vscode.workspace.textDocuments.find(
			(doc) => indexKey(doc.uri) === indexKey(uri)
		);
		if (open) {
			indexDocument(open);
		} else {
			void indexFromDisk(uri);
		}
	});
	indexWatcher.onDidDelete((uri) => {
		removeFile(workspaceIndex, indexKey(uri));
		onIndexChanged();
	});
	context.subscriptions.push(
		indexWatcher,
		vscode.workspace.onDidOpenTextDocument((doc) => {
			if (doc.languageId === 'sinumerik') {
				indexDocument(doc);
			}
		}),
		vscode.workspace.onDidChangeTextDocument((e) => {
			if (e.document.languageId === 'sinumerik') {
				indexDocument(e.document);
			}
		}),
		vscode.workspace.onDidCloseTextDocument((doc) => {
			if (doc.languageId === 'sinumerik') {
				// Keep the file's on-disk definitions, if any.
				void indexFromDisk(doc.uri);
			}
		})
	);

	// --- Go to definition / find references ---------------------------
	const wordAt = (document, position) => {
		const wordRange = document.getWordRangeAtPosition(
			position,
			/[A-Za-z_][A-Za-z0-9_]*/
		);
		return wordRange ? document.getText(wordRange) : undefined;
	};
	const toLocation = (document, span) =>
		new vscode.Location(
			document.uri,
			new vscode.Range(
				document.positionAt(span.start),
				document.positionAt(span.end)
			)
		);

	context.subscriptions.push(
		vscode.languages.registerDefinitionProvider(SELECTOR, {
			async provideDefinition(document, position) {
				const word = wordAt(document, position);
				if (!word) {
					return undefined;
				}
				const upper = word.toUpperCase();
				const definitions = collectDefinitions(document.getText())
					.filter((def) => def.upper === upper);
				if (definitions.length > 0) {
					return definitions.map((def) => toLocation(document, def));
				}
				// Cross-file lookups through the workspace index. A
				// name used as a subprogram call resolves to its PROC
				// definition (or the like-named file); any other name
				// resolves to a DEF variable definition in another
				// file, e.g. a GUD definition file. Block labels stay
				// within the file: a label is a jump target inside its
				// own program.
				const selfKey = indexKey(document.uri);
				const toIndexLocations = async (candidates) => {
					const locations = [];
					for (const candidate of candidates) {
						if (candidate.path === selfKey) {
							continue;
						}
						const uri = vscode.Uri.parse(candidate.path);
						try {
							const target =
								await vscode.workspace.openTextDocument(uri);
							locations.push(
								new vscode.Location(
									uri,
									new vscode.Range(
										target.positionAt(candidate.start),
										target.positionAt(candidate.end)
									)
								)
							);
						} catch {
							// The indexed file disappeared in the meantime.
						}
					}
					return locations;
				};
				const reference = subprogramReferenceAt(
					document.getText(),
					document.offsetAt(position)
				);
				if (reference && reference.name.toUpperCase() === upper) {
					const locations = await toIndexLocations(
						resolveSubprogram(workspaceIndex, word)
					);
					if (locations.length > 0) {
						return locations;
					}
				}
				const varLocations = await toIndexLocations(
					resolveVariable(workspaceIndex, word)
				);
				return varLocations.length > 0 ? varLocations : undefined;
			}
		}),
		vscode.languages.registerReferenceProvider(SELECTOR, {
			provideReferences(document, position, context) {
				const word = wordAt(document, position);
				if (!word) {
					return undefined;
				}
				const text = document.getText();
				let occurrences = collectOccurrences(text, word);
				if (!context.includeDeclaration) {
					const upper = word.toUpperCase();
					const definitionStarts = new Set(
						collectDefinitions(text)
							.filter((def) => def.upper === upper)
							.map((def) => def.start)
					);
					occurrences = occurrences.filter(
						(occ) => !definitionStarts.has(occ.start)
					);
				}
				return occurrences.map((occ) => toLocation(document, occ));
			}
		})
	);

	// --- Diagnostics: cycle arguments, structure, modal calls ---------
	const diagnostics = vscode.languages.createDiagnosticCollection('sinumerik');
	context.subscriptions.push(diagnostics);

	const refreshDiagnostics = (document) => {
		if (document.languageId !== 'sinumerik') {
			return;
		}
		const text = document.getText();
		const found = [];
		for (const call of parseCycleCalls(text, CYCLES)) {
			if (call.excess === 0) {
				continue;
			}
			const max = CYCLES[call.name].length;
			const first = call.args[max];
			const last = call.args[call.args.length - 1];
			const range = new vscode.Range(
				document.positionAt(first.start),
				document.positionAt(last.end)
			);
			const diagnostic = new vscode.Diagnostic(
				range,
				`${call.name} takes at most ${max} arguments, but ${call.args.length} were given.`,
				vscode.DiagnosticSeverity.Warning
			);
			diagnostic.source = 'sinumerik';
			found.push(diagnostic);
		}
		for (const issue of checkStructure(text)) {
			const diagnostic = new vscode.Diagnostic(
				new vscode.Range(
					document.positionAt(issue.start),
					document.positionAt(issue.end)
				),
				issue.message,
				vscode.DiagnosticSeverity.Warning
			);
			diagnostic.source = 'sinumerik';
			found.push(diagnostic);
		}
		for (const issue of checkMcall(text)) {
			const diagnostic = new vscode.Diagnostic(
				new vscode.Range(
					document.positionAt(issue.start),
					document.positionAt(issue.end)
				),
				issue.message,
				vscode.DiagnosticSeverity.Warning
			);
			diagnostic.source = 'sinumerik';
			found.push(diagnostic);
		}
		// Undefined subprogram calls. Only inside a workspace folder:
		// without one the index cannot cover the neighbouring files,
		// and a subprogram that simply was not opened would be
		// reported missing.
		if (vscode.workspace.getWorkspaceFolder(document.uri)) {
			for (const issue of checkUndefinedSubprograms(
				text,
				(upper) => resolveSubprogram(workspaceIndex, upper).length > 0
			)) {
				const diagnostic = new vscode.Diagnostic(
					new vscode.Range(
						document.positionAt(issue.start),
						document.positionAt(issue.end)
					),
					issue.message,
					vscode.DiagnosticSeverity.Warning
				);
				diagnostic.source = 'sinumerik';
				found.push(diagnostic);
			}
		}
		diagnostics.set(document.uri, found);
	};

	// When the workspace index changes, a call that was undefined
	// may have become defined (or the reverse): re-check everything.
	onIndexChanged = () => {
		for (const doc of vscode.workspace.textDocuments) {
			refreshDiagnostics(doc);
		}
	};

	context.subscriptions.push(
		vscode.workspace.onDidOpenTextDocument(refreshDiagnostics),
		vscode.workspace.onDidChangeTextDocument((e) => refreshDiagnostics(e.document)),
		vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.delete(doc.uri))
	);
	for (const document of vscode.workspace.textDocuments) {
		refreshDiagnostics(document);
	}

	// --- Status bar: modal state up to the cursor line ----------------
	const statusBar = vscode.window.createStatusBarItem(
		vscode.StatusBarAlignment.Left,
		100
	);
	statusBar.name = 'SINUMERIK modal state';
	context.subscriptions.push(statusBar);

	// --- Status bar: programmable frame up to the cursor line ---------
	const frameStatusBar = vscode.window.createStatusBarItem(
		vscode.StatusBarAlignment.Left,
		99
	);
	frameStatusBar.name = 'SINUMERIK frame state';
	frameStatusBar.command = 'sinumerik.showFrameState';
	context.subscriptions.push(frameStatusBar);

	// --- Command: full frame report for the cursor line ---------------
	context.subscriptions.push(
		vscode.commands.registerCommand('sinumerik.showFrameState', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.languageId !== 'sinumerik') {
				return;
			}
			const line = editor.selection.active.line;
			const lineEnd = editor.document.lineAt(line).range.end;
			const state = frameStateAt(
				editor.document.getText(),
				editor.document.offsetAt(lineEnd)
			);
			const report = await vscode.workspace.openTextDocument({
				language: 'markdown',
				content: formatFrameReport(state, line + 1)
			});
			await vscode.window.showTextDocument(report, { preview: true });
		})
	);

	// --- Renumber block numbers ------------------------------------
	context.subscriptions.push(
		vscode.commands.registerCommand('sinumerik.renumberBlocks', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.languageId !== 'sinumerik') {
				return;
			}
			const document = editor.document;
			// A non-empty selection limits renumbering to the lines
			// it covers; jump references are still updated in the
			// whole document (see src/renumber.js). A selection that
			// ends at column 0 of a line does not cover that line.
			let fromLine = 0;
			let toLine = document.lineCount - 1;
			if (!editor.selection.isEmpty) {
				fromLine = editor.selection.start.line;
				toLine = editor.selection.end.line;
				if (editor.selection.end.character === 0 && toLine > fromLine) {
					toLine--;
				}
			}
			const config = vscode.workspace.getConfiguration('sinumerik');
			const start = config.get('renumber.startNumber', 10);
			const step = config.get('renumber.step', 10);
			const text = document.getText();
			const result = renumberBlocks(text, { start, step, fromLine, toLine });
			if (result.count === 0) {
				void vscode.window.showInformationMessage(
					'SINUMERIK: No block numbers found to renumber.'
				);
				return;
			}
			if (result.text !== text) {
				const range = new vscode.Range(0, 0, document.lineCount - 1,
					document.lineAt(document.lineCount - 1).range.end.character);
				await editor.edit((editBuilder) => {
					editBuilder.replace(range, result.text);
				});
			}
			void vscode.window.showInformationMessage(
				`SINUMERIK: Renumbered ${result.count} block numbers ` +
				`(start ${start}, step ${step})` +
				(result.references > 0
					? ` and updated ${result.references} jump reference` +
						(result.references === 1 ? '' : 's') + '.'
					: '.')
			);
		})
	);

	// --- Tool list (setup sheet) -----------------------------------
	context.subscriptions.push(
		vscode.commands.registerCommand('sinumerik.showToolList', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.languageId !== 'sinumerik') {
				return;
			}
			const entries = extractToolList(editor.document.getText());
			const sourceName = editor.document.fileName.split(/[\\/]/).pop();
			const report = await vscode.workspace.openTextDocument({
				language: 'markdown',
				content: formatToolReport(entries, sourceName)
			});
			await vscode.window.showTextDocument(report, { preview: true });
		})
	);

	// --- Machining time estimate -----------------------------------
	context.subscriptions.push(
		vscode.commands.registerCommand('sinumerik.estimateMachiningTime', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.languageId !== 'sinumerik') {
				return;
			}
			const config = vscode.workspace.getConfiguration('sinumerik');
			const result = estimateMachiningTime(editor.document.getText(), {
				rapidRate: config.get('estimate.rapidRate', 30000),
				toolChangeSeconds: config.get('estimate.toolChangeSeconds', 8)
			});
			const sourceName = editor.document.fileName.split(/[\\/]/).pop();
			const report = await vscode.workspace.openTextDocument({
				language: 'markdown',
				content: formatEstimateReport(result, sourceName)
			});
			await vscode.window.showTextDocument(report, { preview: true });
		})
	);

	// --- Formatter ---------------------------------------------------
	// Conservative by design (see src/format.js): word spacing,
	// comment spacing and trailing blanks only; strings,
	// expressions and cycle argument lists are never touched.
	const formatOptions = () => ({
		uppercase: vscode.workspace
			.getConfiguration('sinumerik')
			.get('format.uppercaseKeywords', false)
	});
	const fullRange = (document) => new vscode.Range(
		0, 0, document.lineCount - 1,
		document.lineAt(document.lineCount - 1).range.end.character
	);
	context.subscriptions.push(
		vscode.languages.registerDocumentFormattingEditProvider(SELECTOR, {
			provideDocumentFormattingEdits(document) {
				const text = document.getText();
				const formatted = formatProgram(text, formatOptions());
				if (formatted === text) {
					return [];
				}
				return [vscode.TextEdit.replace(fullRange(document), formatted)];
			}
		}),
		vscode.languages.registerDocumentRangeFormattingEditProvider(SELECTOR, {
			provideDocumentRangeFormattingEdits(document, range) {
				// A range ending at column 0 of a line does not
				// cover that line.
				let endLine = range.end.line;
				if (range.end.character === 0 && endLine > range.start.line) {
					endLine--;
				}
				const lines = new vscode.Range(
					range.start.line, 0, endLine,
					document.lineAt(endLine).range.end.character
				);
				const text = document.getText(lines);
				const formatted = formatProgram(text, formatOptions());
				if (formatted === text) {
					return [];
				}
				return [vscode.TextEdit.replace(lines, formatted)];
			}
		})
	);

	const updateStatusBar = () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.languageId !== 'sinumerik') {
			statusBar.hide();
			frameStatusBar.hide();
			return;
		}
		// Scan through the end of the cursor line: the state shown is
		// the state in effect on that line.
		const lineEnd = editor.document.lineAt(editor.selection.active.line).range.end;
		const offset = editor.document.offsetAt(lineEnd);
		const text = editor.document.getText();
		const state = modalStateAt(text, offset);
		const mText = formatMState(mStateAt(text, offset));
		if (state.length === 0 && mText === '') {
			statusBar.hide();
		} else {
			const parts = [];
			if (state.length > 0) {
				parts.push(formatModalState(state));
			}
			if (mText !== '') {
				parts.push(mText);
			}
			statusBar.text = `Modal: ${parts.join(' · ')}`;
			statusBar.tooltip =
				'Modal G-code state and spindle/coolant M state selected in ' +
				'this file up to the cursor line.\n' +
				'Groups the file has not set are not shown — their defaults ' +
				'depend on machine data ($MC_GCODE_RESET_VALUES).';
			statusBar.show();
		}
		const frameSummary = formatFrameSummary(frameStateAt(text, offset));
		if (frameSummary === '') {
			frameStatusBar.hide();
		} else {
			frameStatusBar.text = `Frame: ${frameSummary}`;
			frameStatusBar.tooltip =
				'Programmable frame ($P_PFRAME) built by this file up to the ' +
				'cursor line, on top of the settable work offset.\n' +
				'A substituting command (TRANS/ROT/SCALE/MIRROR) deletes all ' +
				'previously programmed frame statements.\n' +
				'Click for the full report of how the frame was built.';
			frameStatusBar.show();
		}
	};

	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(updateStatusBar),
		vscode.window.onDidChangeTextEditorSelection(updateStatusBar),
		vscode.workspace.onDidChangeTextDocument((e) => {
			if (
				vscode.window.activeTextEditor &&
				e.document === vscode.window.activeTextEditor.document
			) {
				updateStatusBar();
			}
		})
	);
	updateStatusBar();
}

function deactivate() {}

module.exports = { activate, deactivate };
