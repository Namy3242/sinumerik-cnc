# Change Log

All notable changes to the "sinumerik" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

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