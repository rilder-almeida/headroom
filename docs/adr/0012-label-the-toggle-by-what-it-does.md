# 0012: Label the toggle by what it does

Status: accepted

## Context

Since 1.1.3 the details toggle reads `[-]` in both the collapsed and the open view.

## Decision

The toggle reads `[+]` while collapsed and `[-]` while open. Once the detail panel exists, `[+]` opens the pane and the
band expands, showing `[-]`, only where no pane can be placed. This supersedes the 1.1.3 choice.

## Rejected

`[-]` in both views (1.1.3): the label does not say whether a press opens or closes.

## Consequences

The README and `llms.txt` examples change to `[+]`.
