# 0024: Give the model a read-only status tool

Status: accepted

## Context

The user's dispatch rules ask the model for a current reading, but `/headroom` speaks to the person, not the model.

## Decision

`headroom_status`, registered with `$.tool.register`, `isDeferred`, no input, answers from a live `$.session.usage()`:
context, windows, session cache and idle implementers with their verdict, as text rendered from the one per-window reading the panel also draws. Its
description says to call it before dispatching, at each stop point above `ok`, and before a resume-or-fresh choice.

## Rejected

Turns or calls until the context fills: growth per call varies too much. Subagent spawn control: rewriting a spawn
overrides a choice of Claude, the person or their routing, and the guard already asks or refuses.

## Consequences

The user's dispatch rules can call the tool once the release that ships it is installed.
