# 0023: Extend the summary with projection and cache

Status: accepted

## Context

The summary must say the new facts: the projection, a reset with no reading, the session cache and warm-up.

## Decision

Order: context, session cache, 5h, 7d. A lasting window adds `ending near NN%`; a reset one says `reset at HH:MM,
with no reading since`; the cache gets a sentence while warm and waiting or cold, none during a turn; warm-up says so.

## Rejected

The burst sentence's own run-out time: the projection already uses the burst's rate, so the window has one run-out time.

## Consequences

Subagents get no sentence. The README and `llms.txt` examples follow.
