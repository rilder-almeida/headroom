# 0002: Match reset times within the jitter

Status: accepted

## Context

The reset timer re-arms when the stored reset time is not the exact string of the new one, at each reading and at
session start. The forecast and the bursts already compare reset times with `isSameReset` and `reset_jitter_minutes`.

## Decision

Both timer checks use `isSameReset`: a reset time within the jitter keeps the timer already armed.

## Rejected

Exact string equality (today): a reset time that moves by a few seconds between readings re-arms the timer.

## Consequences

The timer survives jitter in reported reset times; a reset that moves more than the jitter still re-arms it.
