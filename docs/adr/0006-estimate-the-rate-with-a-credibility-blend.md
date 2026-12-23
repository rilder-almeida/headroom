# 0006: Estimate the rate with a credibility blend

Status: accepted

## Context

Backtests on 49 days of the user's logs, stressed and synthetic data compared estimators for `P`: the smoothed recent
rate erred most on 7d (18.4 points) and raised 20/121 false alarms on stressed 5h data.

## Decision

`rate = (used + b0 * r0) / (elapsed + b0)`, `r0` the median rate of the last 4 completed windows of the kind (else
the window's own average), `b0` 30% of the window; while the usage burst is lit, the larger of this and the burst
rate; plain time. The smoothed rate, its `forecast` store key and both half-life keys go, with no migration.

## Rejected

Hour-of-day clock (5h error 4.8 to 13.7), a 168-hour weekly profile (week-to-week correlation -0.08 to 0.31), a tail-risk alert (it flagged almost every window under 80%), weekly habit (-16% bias), Croston/TSB, a conformal bound, a start-up split,
an estimated Bühlmann weight, a cautious prior, phase shift and damped trend: none beat the blend without false alarms.

## Consequences

History comes from the shared state file, never seeded from logs; without it `r0` falls back to the window average.
