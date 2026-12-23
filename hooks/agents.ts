import type { AgentInfo, AgentRequest } from 'claude-code'

import type { Implementer, Implementers } from '../types'
import type { Span } from './band'
import { duration } from './forecast'

const SHOWN = 3

const HEADER = ['agents', 'context', 'began at', 'cache']

const WIDTHS = [16, 10, 11]

/** The tools whose first call makes a subagent an implementer. */
export const EDITS: readonly string[] = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

/** An agent's context in tokens: its token count less all its output, never below 0. */
export const contextOf = (info: Pick<AgentInfo, 'tokenCount' | 'usage'>): number =>
  Math.max(0, info.tokenCount - (info.usage ?? []).reduce((sum, one) => sum + one.output_tokens, 0))

/** The cache lifetime of a request in milliseconds: one hour for `1h`, else five minutes. */
export const ttlOf = (request: AgentRequest | undefined): number => (request?.cacheTtl === '1h' ? 3_600_000 : 300_000)

/** When an implementer's cache goes cold, or null with no request seen. */
export const deadlineOf = (one: Implementer): number | null => (one.lastAt === null ? null : one.lastAt + one.ttlMs)

/** An implementer with the numbers of its latest agent reading, reported now. */
export const refresh = (prev: Implementer, info: AgentInfo, now: number): Implementer => ({
  ...prev,
  label: info.name ?? info.description,
  context: contextOf(info),
  lastAt: info.lastRequest?.at ?? null,
  ttlMs: ttlOf(info.lastRequest),
  reportedAt: now,
})

const isWarm = (deadline: number | null, now: number): deadline is number => deadline !== null && deadline > now

const thousands = (tokens: number): string => `${Math.round(tokens / 1000)}k`

/** The two-line resume note of one idle implementer. */
export const noteOf = (one: Implementer, now: number, at: (ms: number) => string): string => {
  const deadline = deadlineOf(one)
  const began = thousands(one.began)
  const isUnder = one.context <= one.began
  const head = `headroom: ${one.label} (${one.id.slice(0, 7)}) is idle at ${thousands(one.context)} context; it began editing at ${began}.`

  if (!isWarm(deadline, now)) {
    const cache = deadline === null ? 'Its cache is cold.' : `Its cache went cold at ${at(deadline)}.`
    const advice = isUnder
      ? `Resuming it still costs no more than a fresh agent while it stays under ${began}.`
      : `A fresh agent costs less: this one is past the ${began} it needed to start editing.`

    return `${head} ${cache}\n${advice}`
  }

  const time = at(deadline)
  const advice = isUnder
    ? `Resume before ${time}: it re-reads from cache. After that, resuming still costs no more than a fresh agent while it stays under ${began}.`
    : `Resume before ${time} only. After that, a fresh agent costs less: this one is past the ${began} it needed to start editing.`

  return `${head} Its cache stays warm until ${time}.\n${advice}`
}

const recent = (all: Implementers): Implementer[] =>
  Object.values(all)
    .filter((one): one is Implementer => one !== undefined)
    .sort((a, b) => b.reportedAt - a.reportedAt)
    .slice(0, SHOWN)

/** The notes of the three most recently reported implementers, newest first; empty with none. */
export const notesOf = (all: Implementers, now: number, at: (ms: number) => string): string =>
  recent(all)
    .map(one => noteOf(one, now, at))
    .join('\n')

const cells = (texts: string[]): string[] => texts.map((text, i) => text.padEnd(WIDTHS[i] ?? 0))

const cacheOf = (one: Implementer, now: number): string => {
  const deadline = deadlineOf(one)

  return isWarm(deadline, now) ? `warm ${duration(deadline - now)}` : 'cold'
}

/** The full-view rows: a header, then one row per implementer in the notes' order. */
export const agentRows = (all: Implementers, now: number): Span[][] => [
  cells(HEADER).map(text => ({ text, color: 'subtle' })),
  ...recent(all).map(one =>
    cells([one.label.slice(0, 15), thousands(one.context), thousands(one.began), cacheOf(one, now)]).map(text => ({ text })),
  ),
]
