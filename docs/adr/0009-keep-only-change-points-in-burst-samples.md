# 0009: Keep only change points in burst samples

Status: accepted

## Context

`record` appends one sample per main-session tool call: 101 samples with 2 distinct values in 30 minutes, about
2,900 samples (125 KB) over the 3-hour 7d lookback, written whole at every 5h point change.

## Decision

A trail keeps the first sample of each new `used` value plus the newest reading. `usageRate` is the rise since the
`used` standing at the lookback's start over the time since then; the half-lookback span rule and the thresholds stay.

## Rejected

One sample per tool call (today): the store grows with call rate, and the rate covers only the span calls happened to leave.

## Consequences

A trail holds about 101 samples per window; stored trails keep their shape and shrink at the next write.
