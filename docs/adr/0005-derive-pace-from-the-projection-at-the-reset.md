# 0005: Derive pace from the projection at the reset

Status: accepted

## Context

The level comes from the average spend since the window started, the run-out from a smoothed recent rate, so they
contradict: 50% used in 2h of 5h with no spend in the last hour shows warm while the summary says the window lasts.

## Decision

Each window has one projected use at its reset, `P`. Pace is `round(100 * (P - used) / (100 - used)) - 100`; the
run-out is when `P`'s projection reaches 100 before the reset; `→NN%`, level, action and summary read the same `P`.
Thresholds and margins stay; 100% used is `over`; in the first 10% of a window pace, level and actions wait.

## Rejected

Two sources (today, `paceOf` for the level and `step`/`outIn` for the run-out): they disagree for hours.

## Consequences

Pace is above 0 exactly when the window runs out before its reset. During warm-up `P` shows only with history; in the shared file `pace` and `level` are `null` then, and `atReset` and `outAt` are `null` without history.
