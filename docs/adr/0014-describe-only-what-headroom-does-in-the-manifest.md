# 0014: Describe only what headroom does in the manifest

Status: accepted

## Context

The six `*_action` descriptions in `.claude-plugin/plugin.json` name a toast headroom does not show, and the
`agents_note` description omits that the field also controls the band.

## Decision

The action descriptions read `none, alert (band and a note to Claude), ask (...) or block (...)`; `agents_note` says
it adds the resume note to each subagent report and shows idle implementers on the band.

## Rejected

No alternative: the current texts are wrong, and `/config` shows them to the person.

## Consequences

`/config` describes the real behavior; no key or default changes.
