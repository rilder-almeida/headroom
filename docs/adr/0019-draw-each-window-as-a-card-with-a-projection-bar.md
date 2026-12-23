# 0019: Draw each window as a card with a projection bar

Status: accepted

## Context

The full view lists numbers; it does not show how far the window will go or where an even spread would stand.

## Decision

Each window card has a bold heading, a bar (`▰` used in the level color, `▰` projection dim or red past 100%, `▱`
empty, `◆` time gone) with its percent, then `level`, `at reset`, `runs out`, `gone` and `resets` rows; a reset window
(empty dim bar, no `◆`) and a warming-up window keep the six rows. Cards sit side by side where wide and stack in the side pane.

## Rejected

Distinct glyphs for used and projection: they share one, and the `→NN%` beside the bar keeps the projection readable without color.

## Consequences

The `level` row says the level and the pace that set it; the help legend maps every glyph.
