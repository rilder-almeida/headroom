# 0020: Show cache and fresh start on the session card

Status: accepted

## Context

The context reading, the main session's cache and where a new session would start belong to one session.

## Decision

A `this session` card holds the context bar and `level`, `fresh` (every `$.session.usage({ breakdown: 'summary' })`
category but `Messages`), `cache` (`warm <Nm (lifetime)`, `cold` or `active`) and `if cold` rows, beside a
`subagents` card with up to three idle implementers, newest first.

## Rejected

Session cost in dollars: for a subscription it is the API-price estimate, not what the person pays. Help with
auto-compact: levels already reset after a compaction, and a "Compact" answer would pull against a handoff-first workflow.

## Consequences

The full per-category list stays with `/context`. `summary` estimates locally and sends no request.
