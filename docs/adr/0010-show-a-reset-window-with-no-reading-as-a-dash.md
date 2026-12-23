# 0010: Show a reset window with no reading as a dash

Status: accepted

## Context

When a window resets while the session is idle, headroom keeps the old reading until the next response: the compact
row shows `5h n/a` and the full view shows the old `now` as current.

## Decision

Past its reset time with no reading since, a window shows `--` for `now` and `pace`, `reset` for `level`, `·` for
`out`, and `5h --` on the compact row. The rule sits in the one per-window reading.

## Rejected

`n/a` (today): it means no figure exists yet. The old value: it reads as current when it is not.

## Consequences

Every surface shows the same reset state; `n/a` keeps one meaning.
