# 0015: Show the main session cache on the compact row

Status: accepted

## Context

While the main session waits for the person its prompt cache stays warm 5 minutes or 1 hour; a message after that
writes the whole context again (150k on Opus 5.5: about 7.5k warm against 187k or 300k cold). headroom shows this only for implementers.

## Decision

A gray `↵ <Nm` from `$.session.usage().promptCache` shows while `SessionState.status` is `idle` or `waiting` and the
cache is warm, with no level or action. Row order: context, windows, `↵`, `⟲`, burst symbol, toggle; `+N` counts other warm idle implementers.

## Rejected

Showing it while `busy`: during a turn the cache is renewing, and with only a background agent the next request comes from the agent, not the person.

## Consequences

The person sees how long a reply stays cheap. The `this session` card still shows `cold` if the cache cools meanwhile.
