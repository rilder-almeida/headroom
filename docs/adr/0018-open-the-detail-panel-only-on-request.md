# 0018: Open the detail panel only on request

Status: accepted

## Context

The band's full view is cramped, and the person wants nothing intrusive.

## Decision

`[+]` on the compact row or `/headroom` opens a pane beside the conversation with `$.ui.open`, at most 45% of the
width; Escape closes it. Where no pane can be placed (`isPlaced: false`), the band expands with the same cards.

## Rejected

A standing monitor, or native notifications: both intrude. Changing settings from `/headroom`: `/config` does it, and the help points there.

## Consequences

The compact row does not change. A dialog that shows takes the keys over the pane.
