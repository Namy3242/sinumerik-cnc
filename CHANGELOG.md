# Change Log

All notable changes to the "sinumerik" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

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