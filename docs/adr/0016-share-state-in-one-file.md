# 0016: Share state in one file

Status: accepted

## Context

Outside tools (tmux, waybar, a herdr plugin, scripts) need headroom's state without computing it again, and the
pace estimator needs the last window rates across sessions.

## Decision

`$CLAUDE_CONFIG_DIR/headroom/headroom.json` (else `~/.claude/headroom/headroom.json`) holds `version` 1, `writer`,
`account`, `sessions` and `history`; times are ISO 8601 UTC, a field with no value is `null`, and the version changes only on a breaking change.
Writes go through `$.fs.write` with `ifVersion` and a retry; a bad or foreign-version file is set aside as `headroom.json.bad`. A session writes on change and on a heartbeat every 5 minutes; it removes its entry at `session.end`; a resumed session replaces its entry's `pid`, `procStart` and `startedAt`; a cleared one appears under its new id at its first write. History keeps at most 4 entries per kind, deduplicated by `resetsAt`.

## Rejected

Each outside tool recomputing the state: it repeats the pace model. One file per session: the account windows would repeat in each. SQLite: the module has no native access, and `$.fs.write` rewrites the whole file, which cancels its gain. The gateway `spend_limit` window: the API gives
no window length, and it comes only behind a gateway the user does not use, so nothing could be checked.

## Consequences

Burst samples, latches and held levels stay in `$.store`. The history rebuilds over the next resets after a set-aside.
