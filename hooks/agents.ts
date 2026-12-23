import type { AgentInfo, AgentRequest } from 'claude-code'

import type { Implementer, Implementers } from '../types'
import type { Span } from './band'

const SHOWN = 3

const MINUTE = 60_000

const HEADER = ['agents', 'context', 'began at', 'cache']

const WIDTHS = [16, 10, 11]

/** The tools whose first call makes a subagent an implementer. */
export const EDITS: readonly string[] = ['Edit', 'Write', 'NotebookEdit']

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

const thousands = (tokens: number): string => `${Math.round(tokens / 1000)}k`

const warmUntil = (deadline: number | null, now: number): number | null =>
  deadline !== null && deadline > now ? deadline : null

/** Whether a cache deadline is still ahead of now. */
export const isWarm = (deadline: number | null, now: number): boolean => warmUntil(deadline, now) !== null

/** The one-line resume verdict on one idle implementer. */
export const noteOf = (one: Implementer, now: number, at: (ms: number) => string): string => {
  const deadline = warmUntil(deadlineOf(one), now)
  const name = `${one.label} (${one.id.slice(0, 7)})`
  const context = `${thousands(one.context)} context`
  const began = thousands(one.began)
  const isUnder = one.context <= one.began

  if (deadline === null) {
    return isUnder
      ? `headroom: resume ${name}: no dearer than a fresh agent (${context}, under the ${began} it began editing at; cache cold).`
      : `headroom: start a fresh agent instead of resuming ${name}: cheaper (${context}, past the ${began} it began editing at; cache cold).`
  }

  return isUnder
    ? `headroom: resume ${name}: cheaper than a fresh agent (${context}, under the ${began} it began editing at; cache warm until ${at(deadline)}).`
    : `headroom: resume ${name} before ${at(deadline)} only: after that a fresh agent is cheaper (${context}, past the ${began} it began editing at).`
}

/** The time left on a warm deadline as an upper bound in whole minutes, `<Nm`; null when not warm. */
export const boundOf = (deadline: number | null, now: number): string | null => {
  const warm = warmUntil(deadline, now)

  return warm === null ? null : `<${Math.floor((warm - now) / MINUTE) + 1}m`
}

const newestFirst = (all: Implementers): Implementer[] =>
  Object.values(all)
    .filter((one): one is Implementer => one !== undefined)
    .sort((a, b) => b.reportedAt - a.reportedAt)

const isIdle = (one: Implementer): boolean => one.reportedAt > 0 && one.calledAt <= one.reportedAt

/** The implementers idle on screen: reported, with no tool call since that report. */
export const idleOf = (all: Implementers): Implementers =>
  Object.fromEntries(Object.entries(all).filter(([, one]) => one !== undefined && isIdle(one)))

/** The most recently reported idle implementer, or undefined with none. */
export const newestIdle = (all: Implementers): Implementer | undefined => newestFirst(idleOf(all))[0]

/** The resume lines of the given idle implementers: the most recently reported always, each older one only while its cache is warm, newest first, at most three; empty with none. */
export const notesOf = (all: Implementers, now: number, at: (ms: number) => string): string =>
  newestFirst(all)
    .filter((one, i) => i === 0 || isWarm(deadlineOf(one), now))
    .slice(0, SHOWN)
    .map(one => noteOf(one, now, at))
    .join('\n')

const cells = (texts: string[]): string[] => texts.map((text, i) => text.padEnd(WIDTHS[i] ?? 0))

const cacheOf = (one: Implementer, now: number): string => {
  const bound = boundOf(deadlineOf(one), now)

  return bound === null ? 'cold' : `warm ${bound}`
}

/** The full-view rows: a header, then the three most recently reported implementers, warm or cold, newest first. */
export const agentRows = (all: Implementers, now: number): Span[][] => [
  cells(HEADER).map(text => ({ text, color: 'subtle' })),
  ...newestFirst(all)
    .slice(0, SHOWN)
    .map(one => cells([one.label.slice(0, 15), thousands(one.context), thousands(one.began), cacheOf(one, now)]).map(text => ({ text }))),
]
