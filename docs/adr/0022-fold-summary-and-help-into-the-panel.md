# 0022: Fold summary and help into the panel

Status: accepted

## Context

The panel needs the summary sentence and a legend for its glyphs without taking room by default.

## Decision

A fixed footer holds `[s]` and `[h]` Button hotkeys that open and close the summary and the help; each choice persists
in `$.store`. The cards scroll between the title and the footer; the help lines are at most 34 columns.

## Rejected

A drawn scroll bar: the terminal has none; the API's row under the cards counts what is hidden.

## Consequences

The help lists the glyphs from the code's list, and a test keeps the two in step.
