# 0021: Keep every line within the width

Status: accepted

## Context

The person asked for a guarantee that no line of the band or the panel breaks the width.

## Decision

One width function measures every drawn string, every layout reads `bodyColumns`, every `Text` but the summary uses
`truncate-end`, and every glyph comes from one list. Tests render every surface at 24 to 200 columns and check the glyph list.

## Rejected

Support for two-column ambiguous glyphs in CJK locales: Claude Code's own layout assumes one column.

## Consequences

A new glyph or an over-wide row fails a test; a bar is the width less six columns, from 8 to 24 cells.
