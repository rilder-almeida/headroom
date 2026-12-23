# 0017: Decide liveness by process start time

Status: accepted

## Context

A session entry outlives a crashed process, and a pid can be reused by another process.

## Decision

An entry is alive if and only if process `pid` exists with start time `procStart`. Where `/proc` cannot be read, an
entry whose `aliveAt` is more than 12 minutes behind the newest `aliveAt` in the file is suspect, marked, never removed.

## Rejected

The pid alone: a reused pid looks alive. The heartbeat alone against the clock: a machine waking from sleep would mark every session.

## Consequences

Any writer removes entries the process check finds dead. Whether `$.fs.read` reads `/proc/<pid>/stat` is proved at build time.
