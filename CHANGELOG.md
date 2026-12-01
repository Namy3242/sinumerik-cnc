# Change Log

All notable changes to the "sinumerik" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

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
  (including `N10:`) are never touched — labels are the jump
  targets, block numbers are not.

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