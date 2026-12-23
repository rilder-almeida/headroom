# 0007: Split the burst factors per window

Status: accepted

## Context

The projection and the burst symbol read the same factor, so a burst means one thing. On 5h a factor of 2 caught all
105 synthetic run-outs and warned earlier; on 7d it raised real false alarms from 1 to 4 of 7 weeks.

## Decision

`burst_5h_factor` 2, `burst_7d_factor` 3, `burst_5h_release_factor` 1.3, `burst_7d_release_factor` 2; each pair keeps
a factor of at least 1 and a release factor above 0 and not above its factor. `burst_factor` and
`burst_release_factor` are removed, with no migration.

## Rejected

One shared factor: 2 over-warns on 7d, 3 under-warns on 5h. One shared release factor of 2: on 5h it lights and goes out at the same rate.

## Consequences

Four keys replace two; a user who set the old keys loses them silently. The README documents the four keys.
