# 0003: Retry a failed first load

Status: accepted

## Context

`loading ??= load($)` keeps a rejected promise, so one failed load of the stored state stops levels and alerts for
the rest of the session.

## Decision

On rejection, `loading` goes back to `null` and the error goes to the debug log, so the next call loads again.

## Rejected

Keeping the rejected promise (today): one transient failure disables headroom silently until the session ends.

## Consequences

A transient store failure costs one reading, not the session; a lasting one logs on every call.
