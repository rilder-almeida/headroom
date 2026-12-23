# 0008: Build one reading per window

Status: accepted

## Context

`windows()` in `band.tsx`, `window()` in `register.tsx` and `part()` in `summary.ts` each build the same per-window
reading; the context reading is built twice. A change to pace would have to touch every copy.

## Decision

One pure function in `band.tsx` builds a window's reading and one the context reading; the compact row, full view,
text report and summary read them. `report()` and `window()` move to `band.tsx`; one helper replaces `loadSamples` and `loadForecasts`.

## Rejected

Keeping the copies: the pace change, the reset rule and the status tool would each touch three places.

## Consequences

Every surface's text stays the same, guarded by the existing report and summary tests; this lands before the pace change.
