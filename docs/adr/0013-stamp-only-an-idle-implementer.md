# 0013: Stamp only an idle implementer

Status: accepted

## Context

`stamp` runs on every subagent tool call: it writes `calledAt` and runs `track`, which cancels and re-arms the redraw
timer. Only `isIdle` reads `calledAt`, so the write matters only while the implementer is idle.

## Decision

`stamp` writes and calls `track` only when the implementer is idle at that moment. `resumed` still calls `stamp` after the send runs.

## Rejected

Stamping every call (today): a store write and a timer re-arm per tool call, with the same result.

## Consequences

The result is the same in every case, with far fewer writes during a busy subagent.
