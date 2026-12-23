# 0004: Check configuration ranges

Status: accepted

## Context

The level thresholds and `wake_at` have no range check, and `burst_release_factor` accepts 0, so a lit usage burst
never goes out. The README and `llms.txt` already say an out-of-range value stops headroom and names the field.

## Decision

Context thresholds 1 to 100; pace thresholds at least 1, no maximum; `wake_at` 0 to 100 (0 turns the timer off);
the release factor above 0, through an exclusive minimum on the knob type. Errors keep the existing style.

## Rejected

An inclusive minimum of 0.1 for the release factor: an arbitrary number. A maximum for pace: no value can be justified.

## Consequences

A bad value stops loading with a message naming the field. The README configuration table names the ranges.
