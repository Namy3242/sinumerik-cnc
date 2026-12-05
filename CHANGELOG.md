# Change Log

All notable changes to the "sinumerik" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

## [0.16.0]

- Go to definition now resolves DEF variables across files —
  restricted to GUD definition files (file names containing GUD
  and ending in _DEF, e.g. _N_UGUD_DEF.DEF), the only variables
  visible from every program (Job Planning §1.1.5). A use of a
  GUD variable in a program jumps to its definition file; DEFs
  in program files are local (LUD) or program-global (PUD) and
  stay same-file, as do block labels. A definition in the same
  file still wins, a name used as a subprogram call never
  resolves to a variable, and when several GUD files define the
  name all of them are offered.
- DEF parsing now understands the full attribute form of
  §1.1.5: attributes between the type and the names (SYNR /
  SYNW / SYNRW, INIPO / INIRE / INICF / PRLOC, PHU, LLI, ULI and
  the APR/APW access rights, each with its value) are skipped,
  so a manufacturer GUD line such as "DEF CHAN REAL PHU 24
  LLI 0 ULI 10 STROM_1, STROM_2" yields STROM_1 and STROM_2 —
  previously the first name was lost and PHU itself was indexed
  as a variable. This also fixes same-file jumps and references
  for such definitions.

## [0.15.0]

- Playback groundwork: the position interpreter can now record
  motion segments (opt-in `collectSegments`), and a new pure
  module `src/playback.js` builds a timeline from them —
  `sampleAt` interpolates the axis positions at any time
  (linear moves lerped, arcs interpolated by angle around
  their center, the helical out-of-plane axis lerped, dwell
  held). A standalone DRO player page under `player/` plays a
  program back with play/pause, speed control, seek and
  current-line highlight.
- Variable store: `src/varstore.js` implements DEF user
  variables, R parameters and NC expression evaluation with
  the Job Planning manual's semantics (chapter 1: §1.7
  operator priority, §1.3 arithmetic functions in degrees,
  §1.8 type conversions), and `src/materialize.js` runs a
  program's variable layer and rewrites address expressions
  (`X=R1*2`, `F=...`) to literals, so the interpreter and the
  timeline can read them. System variables and control flow
  (IF/WHILE/FOR) stay unresolved and are reported, never
  guessed. `buildTimeline` exposes this as the
  `evaluateVariables` option.
- GUD definition files: `loadDefinitions` reads any number of
  definition files (DEF NCK / DEF CHAN with attributes,
  initial values and arrays; REDEF counted, not applied) into
  the store, so programs using global user variables resolve
  against them. Duplicate names and unreadable DEF lines are
  reported as diagnostics, never silently dropped.
- Playback review fixes (Copilot review of 0.15.0): the
  interpreter treats NC word operators (DIV, MOD, …) as
  expression continuations and EX exponents as part of a
  literal, and marks the G90/G91 mode unknown after an
  unexpanded call until a block restates it; the materializer
  recognizes combined block-number tokens (N10 DEF …),
  refuses to partially materialize lines containing indirect
  programming (G[8]=…), normalizes EX literals, and
  invalidates a variable whose assignment cannot be resolved
  instead of keeping its stale value; the variable store
  accepts CRLF input, parses both operands of OR / AND,
  validates function argument counts, and no longer publishes
  a DEF whose initializer fails to convert; playback keeps
  interpreter-invalidated (null) coordinates null instead of
  resurrecting the last known value or interpolating from 0,
  and reports the control-flow blocks the interpreter
  counted; the DRO player escapes definition-file diagnostics
  before inserting them as HTML, labels its editor and seek
  slider, and resets its highlight and timestamp state on
  rebuild and at natural completion; the TEST_SUB sample's
  rounded corners are G3 (90°), not G2 (270°).

## [0.14.0]

- NC language element hover: hovering a function or keyword of
  the NC language (SIN, SPRINT, WHILE, WHENEVER, DEF, REDEF,
  MCALL, ...) shows its meaning, its modal/non-modal
  effectiveness and the manual section that describes it. The
  dictionary holds 819 operations extracted from section 17.1
  "Operations" of the official Siemens "SINUMERIK 840D sl Job
  Planning" programming manual (09/2011, 6FC5398-2BP40-2BA0).
  The dedicated cycle/frame/G/M dictionaries take precedence;
  operators, ranges and single-letter axis names are excluded,
  and unlisted words are not guessed.
- Hover review fixes (self-review of 0.14.0): an operation used
  inside a cycle call's arguments (SIN in CYCLE81(SIN(30), ...))
  now shows its own entry instead of the argument description;
  the dotted range rows of the table (H..., R...) no longer
  become dictionary keys; the table's "m/s" effectiveness
  marker is spelled out as "Modal or non-modal". A second
  review pass fixed the two control-variant entries (G58,
  G59): their 840D sl and 828D meanings are now kept as two
  labelled forms instead of one garbled merged string, and
  the 828D spelling _TCA resolves to the TCA entry through a
  generated alias table.
- Hover review fixes (third self-review pass, with independent
  code and data audits): the assignment-form names (A2..A5,
  B2..B5, C2..C5, I1, J1, K1) no longer match address-plus-value
  tokens — the I1 of "G3 X20 I1.5" is a center offset, not the
  intermediate-point coordinate; they match only in "I1=..."
  form (bare D0 still matches: it is itself the operation).
  Reference parsing in the extractor now recognizes combined
  manual tokens (FB1(K2), "PGAsl, FB1(K2)", "PGsl/PGAsl"), so
  23 entries show their manual instead of burying the token in
  the section text, and the PL entry keeps both pages of its
  two references (p.246, 262).
- Hover review fixes (fourth pass, with a SINUMERIK domain
  audit): where the operations table contradicts the manual's
  own body chapters, the body now wins. WHEN and WHENEVER had
  their meanings swapped in the table (WHEN executes once,
  WHENEVER executes in every interpolation cycle — Job
  Planning 10.1.2); SUBSTR carried INDEX's meaning (it
  extracts a substring, 1.9.7); AXSTRING's conversion ran the
  wrong way and ISAXIS is not specific to geometry axis 1
  (14.1); IDS is modal like ID (10.1.1); UNTIL references the
  REPEAT chapter (1.12.5, p. 113) and EXTERNAL the
  with-parameter-transfer chapter (1.25.3.2, p. 195); the
  keyword that chapter names, EXTERN, resolves as an alias.
  The corrections live in the generator as documented
  overrides, so regeneration keeps them. The pass also pinned
  previously untested behaviour with regression tests (the $
  guard, the assignment-form lookahead contract, string and
  boundary edges) and qualified the README's modal wording:
  effectiveness is shown where the table states it.

## [0.13.0]

- NC variable hover: hovering a system variable or machine datum
  ($AA_..., $P_..., $TC_..., $MN_/$MC_/$MA_/$SC_/$SA_...) shows
  its meaning, data type, physical unit and read/write access.
  The dictionary holds 1,851 variables extracted from the
  official Siemens "SINUMERIK 840D sl NC Variables" list manual
  (06/2019); every name was verified against the manual text.
  Names the manual does not list — user variables, R parameters,
  and the cutting-edge data $TC_DP.. (covered by the tool
  management manual, not this one) — are not guessed.
- Dictionary corrections (from Copilot review of 0.13.0):
  page-broken listings no longer leak the units/type table
  into descriptions (85 entries, e.g. $AA_DTEW now reads
  "Axial distance to the end of block in the WCS" with unit
  "mm, inch, degree, user defined"); units that only appeared
  inside prose are now unit fields ($MA_POSITIONING_TIME:
  "s, user defined"); value-table continuations no longer
  replace the real description ($AN_LANGUAGE_ON_HMI);
  $MN_MM_NUM_TOOL_ADAPTER lost the stray comma in its key.
  A variable used as a cycle argument (e.g. $P_TOOLR in
  CYCLE81) now shows its own hover instead of the argument's.

## [0.12.2]

- Machining time estimate correctness fixes (from Copilot
  review of 0.12.0), all in the position interpreter:
  - Expressions are consumed whole and recognized across
    spaces: `X=OFFSET_X10` no longer leaks a literal `X10`,
    and `X=10 + 5` / `F=600 / 2` are expressions, not literals.
  - `DIAM90` / `DIAM90A` are scanned as complete keywords
    (absolute diameter programming was never enabled before),
    and switching diameter mode converts the stored X
    position (diameter 100 ↔ radius 50).
  - Frame checkpoints now trigger on lowercase frame
    commands and the G058/G059 aliases; a frame change rebases
    the stored position into the new frame (after
    `TRANS X100`, reaching X0 is 100 mm of travel, not zero);
    G53 no longer suppresses the programmable frame — only
    SUPA does.
  - Unexpanded motion invalidates the state it may have
    changed: after a cycle, a subprogram call, or an
    expression-valued axis, later moves are excluded
    (`no-start-position`) instead of priced from stale values.
  - MCALL is modal: it is counted once at its definition and
    once per execution after a traversing block, and a bare
    MCALL cancels it without being counted itself.
  - G94/G95 after G96 end constant cutting speed, and a
    cutting-speed S value is no longer reused as an rpm;
    G74/G75 are unpriced special motion instead of inheriting
    the previous interpolation mode; CT is modal, so
    continuations stay excluded; a helical arc whose normal
    axis starts unknown is excluded.
  - Compact blocks (`G0X0Y0`, `G1X10F600`) are interpreted as
    motion instead of being mistaken for subprogram calls.
- Signature help: counting the active argument now walks the
  document's string spans linearly instead of restarting the
  span search for every character (no behavior change).
- Further interpreter fixes (from Copilot review of the
  0.12.2 changes themselves):
  - Function calls and indexed system variables are consumed
    as part of the expression: `X=SIN(X10)` and `X=$AA_IM[X10]`
    no longer leak a literal `X10`.
  - A frame rebase now propagates unknowns through each axis's
    actual dependencies: an unknown `SCALE` factor only loses
    the axes it touches, and after a rotation an axis can be
    derived from a known perpendicular axis.
  - A modal call (MCALL) execution pending at end of program
    is counted and invalidates state, exactly as if another
    block followed; a center-only full circle (`G2 I… J…`)
    counts as a traversing block for MCALL.
  - Under DIAM90, a G91 radius increment now updates the
    diameter-valued stored X position (a radius increment of
    10 moves the stored diameter by 20).
- Still further interpreter fixes (from Copilot re-review of
  0.12.2):
  - Tabs count as whitespace in expression consumption and in
    the numeric lookahead: `X=R1<TAB>+<TAB>X10` stays one
    expression, and `F=600<TAB>/<TAB>2` is no longer accepted
    as the literal 600.
  - Lowercase `diam90a` is the DIAM90A keyword (the suffix
    check no longer depends on the source case).
  - A standalone `CT` block is the tangential-transition arc
    mode, not a subprogram call, so its continuations are
    excluded as CT.
  - An unexpanded subprogram call also leaves the feed mode
    (G93/G94/G95) and constant cutting speed (G96) unknown:
    later moves stay excluded (`no-feed`) until a block names
    the group again, instead of being priced with stale modes.
  - The quoted-name CALL / MCALL fallbacks match
    case-insensitively and against comment-stripped lines, so
    `mcall "HELPER"` registers and an MCALL mentioned in a
    trailing comment no longer reactivates a call.
  - G74/G75 clear their traversed axes after the stored
    position is rebased into the current frame, so a retained
    perpendicular axis cannot resurrect them.
  - Frame checkpoints with unknown components are compared
    by identity, not by value: `TRANS X=R1` and `TRANS X=R2`
    are different frames, and the move after the second is
    excluded instead of priced from the first's origin.

## [0.12.1]

- Signature help fixes (from Copilot review of 0.11.0): no
  signature is shown with the cursor inside a comment after an
  unfinished call; when an earlier call is still unclosed, the
  later call actually being edited wins instead of the first
  one; and an omitted first argument (`CYCLE81(,`) now reports
  the second argument as active — the active argument is
  counted from the top-level commas directly, so a leading
  empty argument is no longer lost.

## [0.12.0]

- Machining time estimate: the new command **SINUMERIK:
  Estimate Machining Time** interprets the program's explicit
  moves (G0/G1/G2/G3 incl. helical arcs, G90/G91, G17/G18/G19,
  G94/G95, programmable frames via the existing frame engine,
  DIAMON/DIAM90 diameter programming) and reports a Tier 1
  estimate — distance ÷ feed, plus G4 dwell and tool changes
  (settings `sinumerik.estimate.rapidRate`,
  `sinumerik.estimate.toolChangeSeconds`) — with a per-tool
  breakdown. No acceleration model in this tier. Blocks that
  cannot be interpreted statically (technology cycles,
  subprogram calls, R-parameter/variable expressions,
  unsupported motion commands, arcs without a resolvable
  center, moves under unknown frame transforms) are counted
  by kind with line numbers and excluded from the estimate;
  the report states the coverage percentage and declares any
  assumed defaults (G90/G17/G94).

## [0.11.0]

- Signature help for cycle calls: while a call is being typed,
  the cycle's signature is shown with the argument under the
  cursor highlighted (triggered by `(` and `,`). The active
  argument follows top-level commas only — nested parentheses
  and string contents never advance it — and works for
  `MCALL`-prefixed calls and for calls still being typed
  (unclosed, or ending right after a comma). Parameter
  highlights use exact ranges, so a name that prefixes another
  (DP in DPR) is highlighted correctly. Non-cycle calls get
  no signature.

## [0.10.4]

Fixes from code review (Copilot reviews of PRs #11, #12, #18
and #20, which arrived after those PRs had merged):

- Formatter: label definitions are collected from the whole
  document and protected, and a jump (GOTOF/GOTOB/GOTO/GOTOC)
  or REPEAT operand is always one word, so short or
  keyword-shaped labels (`N1A:`, `N1A2`, `N1TRANS:`) keep
  their spelling; a lone letter after an address value now
  splits only when a value follows it.
- Renumber: new block numbers are never assigned a value that
  spells a defined label (`N10:`), which would capture jumps
  rewritten to it. An N-form jump target binds only to its
  exact label spelling (`N0100` is not `N100`); a bare number
  is always a block number.
- Parser: an unterminated string (a line still being typed)
  now counts as a string span to the end of its line, so its
  contents are not mistaken for code by the cycle hints or
  the renumber masking.
- Undefined-subprogram warnings: built-in commands verified
  against the manual (DIAMON/DIAMOF/DIAM90 and axis forms,
  DIAMCYCOF, TRAORI, TRAFOOF, DISPLOF/DISPLON, SBLOF/SBLON)
  no longer warn, program header lines (`%_N_MAIN_MPF`) are
  skipped, and the first diagnostics pass now re-runs when
  the initial workspace index build completes.
- Frame state: ATRANS displacements are composed through
  the current rotation, scaling and mirroring (ROT Z90 then
  ATRANS X10 moves the origin in +Y; the manual's mirrored
  example now totals Z480, not Z720). Compact G58/G59
  (`G58X20`, `N10G59X5`) are recognized. Frame assignment
  parsing no longer mistakes identifiers or bracketed
  expressions for axis addresses (`TRANS X=OFFSET_X10`,
  `TRANS X=$AA_IM[Y]`). The frame report now mentions
  G53/SUPA suppression also when no frame was programmed.

## [0.10.3]

Fix from code review (Copilot review of PR #19):

- Formatter: identifiers that begin with a single letter and
  digits — the label `N1END:` and jump targets such as
  `GOTOB N1END` — were still split (`N1 END`) by the
  address-spacing rule, after which the label definition was
  no longer recognized. The rule now looks at the whole
  following letter run: a lone letter or a known keyword
  (GOTOF, TRANS, ...) starts a new word after an address
  value, a longer run keeps the identifier whole.

## [0.10.2]

Fixes from code review (Copilot review of PR #17):

- Formatter: the digit-to-letter spacing rule now applies only
  at single-letter address boundaries (X10, G54, ...).
  Identifiers that contain digits — `PART1LEN`, the label
  `PASS1END:`, the header `%_N_PART1A_MPF`, names inside cycle
  arguments — are single words and are no longer split apart.
- Formatter: transfer-header directive lines (`;$PATH=...`) are
  machine-readable metadata and are now preserved verbatim
  instead of being normalized as comments.
- Format Selection: a selection ending at column 0 of a line no
  longer reformats that line.

## [0.10.1]

Fixes from code review (Copilot review of PRs #13–#16):

- Renumber: block numbers ARE valid jump destinations on
  SINUMERIK (manual 3.1.5.2) — the 0.8.0 claim that renumbering
  cannot break a jump was wrong. Jump references (GOTOF / GOTOB /
  GOTO / GOTOC, `N…` and bare-number forms) to renumbered numbers
  are now rewritten throughout the document; a reference that
  names a defined label still binds to the label. Also fixed:
  labels such as `N123_START:` are recognized as labels, a
  selection ending at column 0 no longer pulls in the next line,
  and a negative start number is clamped to 0.
- Cycle hints no longer fire inside string literals
  (`MSG("POCKET3(...)")` is not a call).
- M functions: the hover for the conventional coolant functions
  M7/M8/M9 no longer also claims them as predefined; identifier
  tails (`PART_M3`) are not M functions anymore; DEFINE statement
  bodies no longer set the modal or spindle/coolant state.
- Tool list: identifiers ending in `_T`/`_D` (`MY_T1`) are not
  tool words, a DEFINE carrying a block number is skipped, and a
  label line (`N10:`) no longer reports a block number.

## [0.10.0]

- Document and range formatting for SINUMERIK files, deliberately
  conservative: word spacing in compact blocks is normalized
  ("G1X10Y20" becomes "G1 X10 Y20"), comments are written
  "; text" with one space before them, and trailing blanks are
  trimmed. Indentation, blank lines and line endings are
  preserved; expressions, cycle argument lists, labels and
  string contents (messages, tool names) are never touched.
  New setting `sinumerik.format.uppercaseKeywords` (default off)
  uppercases code — never strings or comments. Formatting is
  idempotent, so format-on-save is safe to enable.

## [0.9.0]

- New command "SINUMERIK: Show Tool List": opens a setup sheet of
  the program's tool selections in order of appearance — tool
  (numbered or named, T="…"), the edge (D) in effect for it, its
  block number and line. A D in the same block belongs to that
  block's tool; otherwise the most recently programmed edge is
  carried over. Mentions in comments, message strings and DEFINE
  statements are not selections and are ignored.

## [0.8.0]

- New command "SINUMERIK: Renumber Block Numbers": renumbers the
  block-leading N numbers in document order, or within the lines
  covered by the selection. Start number and step are settings
  (`sinumerik.renumber.startNumber` / `sinumerik.renumber.step`,
  both default 10). Everything else on the line is preserved,
  unnumbered lines stay unnumbered, and label definitions
  (including `N10:`) are never touched. (The claim originally
  printed here — that block numbers cannot be jump targets — was
  wrong; see the correction in 0.10.1.)

## [0.7.0]

- M-function hover: the predefined M functions of the manual
  (section 2.13.1) — M0, M1, M2, M3, M4, M5, M6, M17, M19, M30,
  M40–M45, M70 — plus the coolant functions M7/M8/M9, flagged as
  the conventional assignment the manual's examples use
  (formally machine-manufacturer defined, like all free M
  numbers, which are therefore not guessed).
- The modal status bar now also shows the spindle state
  (M3/M4/M5/M70) and coolant state (M7/M8/M9) selected in the
  file up to the cursor line.

## [0.6.0]

- Cycle parameter hints expanded from 3 to 49 cycles: all
  technology cycles of section 3.23 of the SINUMERIK ONE
  "NC Programming" manual (06/2019), verified against the
  manual's Syntax — drilling (CYCLE78–CYCLE86, CYCLE830/840),
  position patterns (CYCLE801/802, HOLES1, HOLES2), milling
  (CYCLE60–CYCLE899, POCKET3/4, SLOT1/2, LONGHOLE), turning
  (CYCLE62–CYCLE952) and grinding (CYCLE435/495, CYCLE4071–4079).
  The parser now also recognizes the named cycles (HOLES…,
  POCKET…, SLOT…, LONGHOLE). CYCLE81/82/83 follow the manual's
  full interface form (leading parameters unchanged; CYCLE83's
  seventh parameter is spelled _DAM).
- The undefined-subprogram warning also exempts the named
  standard cycles of the dictionary.

## [0.5.0]

- Undefined subprogram warning: a called subprogram that is
  defined nowhere (no PROC in the file or workspace, no like-named
  file, no EXTERN declaration, not a CYCLE… standard cycle) is
  flagged as a warning, for files inside a workspace folder.
  Re-checked whenever the workspace index changes.

## [0.4.0]

- Frame state visualization: status bar item with the programmable
  frame at the cursor line (translation, RPY rotation, scaling,
  mirroring), hover on frame commands showing the resulting frame,
  and the "SINUMERIK: Show Frame State at Cursor" report command.
  Semantics verified against the Programming Manual, section 2.12
  (substituting commands delete all previous frame statements;
  G58/G59 coarse/fine translation; RPL plane rotation).