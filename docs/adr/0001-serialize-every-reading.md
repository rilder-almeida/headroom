# 0001: Serialize every reading

Status: accepted

## Context

`measure` reads the latches, samples, forecast and held levels, awaits several calls, and writes them back.
Parallel tool results interleave, so one burst gives two lines with different counts, and a sample or held level is lost.

## Decision

A module-level promise chain runs each `measure` call after the one before it. The existing error handling stays.

## Rejected

A fix for each read-then-write pair: it leaves the cause in place, and the next new state would race again.

## Consequences

One burst gives one line with the right count. Readings run one at a time, so a slow one delays the next.
