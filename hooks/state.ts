import type { Tuning } from '../types'
import { isSameReset } from './forecast'

/** A window kind the shared file carries. */
export type Kind = 'five_hour' | 'seven_day'

/** One rate-limit window of the account, as the shared file holds it. */
export type WindowEntry = {
  updatedAt: string
  used: number
  resetsAt: string
  atReset: number | null
  rate: number | null
  pace: number | null
  level: string | null
  outAt: string | null
  burst: { rate: number; since: string } | null
}

/** One open session, as the shared file holds it. */
export type SessionEntry = {
  pid: number
  procStart: string
  cwd: string
  startedAt: string
  aliveAt: string
  updatedAt: string
  state: 'busy' | 'waiting' | 'idle'
  context: {
    percent: number
    tokens: number
    window: number
    level: string
    fresh: { percent: number; tokens: number } | null
    burst: boolean
  }
  cache: { state: string | null; expiresAt: string | null; lifetime: string | null; rewrites: number | null }
}

/** A window that ended: when it was due to reset and the last use seen. */
export type HistoryEntry = { resetsAt: string; final: number }

/** The whole shared file. */
export type Shared = {
  version: 1
  writer: string
  account: { windows: Partial<Record<Kind, WindowEntry>> }
  sessions: Record<string, SessionEntry>
  history: Partial<Record<Kind, HistoryEntry[]>>
}

/** The three files of the shared folder. */
export type Paths = { state: string; published: string; bad: string }

/** The answer of reading the internal file. */
export type Parsed = { kind: 'ok'; doc: Shared } | { kind: 'unparsable' } | { kind: 'foreign' }

/** The folder variables the paths come from. */
export type PathEnv = { configDir?: string; home?: string; userProfile?: string }

const KINDS: readonly Kind[] = ['five_hour', 'seven_day']
const STATES: readonly string[] = ['busy', 'waiting', 'idle']
const HISTORY_LIMIT = 4

/** One session's change: its entry (null removes it), the windows it read and when, and whether it is the heartbeat. */
export type Change = {
  id: string
  session: SessionEntry | null
  windows: Record<string, { used: number; resetsAt: string }>
  readAt: number
  isBeat: boolean
}

const BEHIND_MS = 150_000

/** Whether an entry's last heartbeat is more than 2 minutes 30 seconds behind the newest one among the entries. */
export const isBehind = (entry: SessionEntry, all: readonly SessionEntry[]): boolean => {
  const own = Date.parse(entry.aliveAt)

  if (Number.isNaN(own)) {
    return true
  }

  const newest = Math.max(own, ...all.map(one => Date.parse(one.aliveAt)).filter(Number.isFinite))

  return newest - own > BEHIND_MS
}

const tenth = (percent: number): number => Math.round(percent * 10) / 10

const isListed = (list: readonly HistoryEntry[], resetsAt: string, tuning: Tuning): boolean =>
  list.some(one => isSameReset(Date.parse(one.resetsAt), Date.parse(resetsAt), tuning))

const windowsAfter = (
  doc: Shared,
  change: Change,
  tuning: Tuning,
): { windows: Shared['account']['windows']; history: Shared['history'] } => {
  const windows = { ...doc.account.windows }
  const history = { ...doc.history }

  for (const kind of KINDS) {
    const read = change.windows[kind]
    const reset = read === undefined ? NaN : Date.parse(read.resetsAt)
    const old = windows[kind]

    if (read === undefined || Number.isNaN(reset) || (old !== undefined && change.readAt <= Date.parse(old.updatedAt))) {
      continue
    }

    const before = history[kind] ?? []
    const isEnded = old !== undefined && reset > Date.parse(old.resetsAt) && !isSameReset(reset, Date.parse(old.resetsAt), tuning)

    if (isEnded && !isListed(before, old.resetsAt, tuning)) {
      history[kind] = [...before, { resetsAt: old.resetsAt, final: old.used }].slice(-HISTORY_LIMIT)
    }

    windows[kind] = {
      updatedAt: new Date(change.readAt).toISOString(),
      used: tenth(read.used),
      resetsAt: new Date(reset).toISOString(),
      atReset: null,
      rate: null,
      pace: null,
      level: null,
      outAt: null,
      burst: null,
    }
  }

  return { windows, history }
}

/** The file after one session's change, with the entries the heartbeat finds stale removed. */
export const applyChange = (
  doc: Shared,
  change: Change,
  stale: (entry: SessionEntry, id: string) => boolean,
  writer: string,
  tuning: Tuning,
): Shared => {
  const read = Object.values(doc.sessions)
  const sessions = Object.fromEntries(
    Object.entries(doc.sessions).filter(([id, entry]) => id !== change.id && !(change.isBeat && (isBehind(entry, read) || stale(entry, id)))),
  )
  const own = doc.sessions[change.id]

  if (change.session !== null) {
    sessions[change.id] = {
      ...change.session,
      aliveAt: change.isBeat || own === undefined ? change.session.aliveAt : own.aliveAt,
    }
  }

  const { windows, history } = windowsAfter(doc, change, tuning)

  return { ...doc, writer, sessions, account: { windows }, history }
}

/** Where the shared files live, or null when no folder variable is set. */
export const pathsOf = (env: PathEnv): Paths | null => {
  const folder = [env.configDir, env.home && `${env.home}/.claude`, env.userProfile && `${env.userProfile}/.claude`].find(
    one => one !== undefined && one !== '',
  )

  return folder === undefined
    ? null
    : { state: `${folder}/headroom/state.json`, published: `${folder}/headroom/headroom.json`, bad: `${folder}/headroom/state.json.bad` }
}

type Json = Record<string, unknown>

const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const orNull = (value: unknown, isType: (value: unknown) => boolean): boolean => value === undefined || value === null || isType(value)
const nullable = <T,>(value: unknown): T | null => (value === undefined ? null : (value as T | null))

const windowOf = (value: unknown): WindowEntry | null => {
  if (!isJson(value) || !isText(value.updatedAt) || !isNumber(value.used) || !isText(value.resetsAt)) {
    return null
  }

  const burst = value.burst
  const isBurst = burst === undefined || burst === null || (isJson(burst) && isNumber(burst.rate) && isText(burst.since))

  if (!orNull(value.atReset, isNumber) || !orNull(value.rate, isNumber) || !orNull(value.pace, isNumber) || !orNull(value.level, isText) || !orNull(value.outAt, isText) || !isBurst) {
    return null
  }

  return {
    updatedAt: value.updatedAt,
    used: value.used,
    resetsAt: value.resetsAt,
    atReset: nullable(value.atReset),
    rate: nullable(value.rate),
    pace: nullable(value.pace),
    level: nullable(value.level),
    outAt: nullable(value.outAt),
    burst: nullable(burst),
  }
}

const isFresh = (value: unknown): boolean => isJson(value) && isNumber(value.percent) && isNumber(value.tokens)

const sessionOf = (value: unknown): SessionEntry | null => {
  if (
    !isJson(value) ||
    !Number.isInteger(value.pid) ||
    !isText(value.procStart) ||
    !isText(value.cwd) ||
    !isText(value.startedAt) ||
    !isText(value.aliveAt) ||
    !isText(value.updatedAt) ||
    !isText(value.state) ||
    !STATES.includes(value.state)
  ) {
    return null
  }

  const { context, cache } = value

  if (
    !isJson(context) ||
    !isNumber(context.percent) ||
    !isNumber(context.tokens) ||
    !isNumber(context.window) ||
    !isText(context.level) ||
    typeof context.burst !== 'boolean' ||
    !orNull(context.fresh, isFresh)
  ) {
    return null
  }

  if (!isJson(cache) || !orNull(cache.state, isText) || !orNull(cache.expiresAt, isText) || !orNull(cache.lifetime, isText) || !orNull(cache.rewrites, isNumber)) {
    return null
  }

  return {
    pid: value.pid as number,
    procStart: value.procStart,
    cwd: value.cwd,
    startedAt: value.startedAt,
    aliveAt: value.aliveAt,
    updatedAt: value.updatedAt,
    state: value.state as SessionEntry['state'],
    context: {
      percent: context.percent,
      tokens: context.tokens,
      window: context.window,
      level: context.level,
      fresh: nullable(context.fresh),
      burst: context.burst,
    },
    cache: {
      state: nullable(cache.state),
      expiresAt: nullable(cache.expiresAt),
      lifetime: nullable(cache.lifetime),
      rewrites: nullable(cache.rewrites),
    },
  }
}

const historyOf = (value: unknown): HistoryEntry | null =>
  isJson(value) && isText(value.resetsAt) && isNumber(value.final) ? { resetsAt: value.resetsAt, final: value.final } : null

const kept = <T,>(value: unknown, read: (part: unknown) => T | null): T[] =>
  Array.isArray(value) ? value.map(read).filter((part): part is T => part !== null) : []

const byKind = <T,>(value: unknown, read: (part: unknown) => T | null): Partial<Record<Kind, T>> =>
  Object.fromEntries(
    KINDS.flatMap(kind => {
      const part = isJson(value) ? read(value[kind]) : null

      return part === null ? [] : [[kind, part]]
    }),
  )

/** Reads the internal file part by part: a part that fails its check is left out alone. */
export const parseShared = (text: string): Parsed => {
  let raw: unknown

  try {
    raw = JSON.parse(text)
  } catch {
    return { kind: 'unparsable' }
  }

  if (!isJson(raw)) {
    return { kind: 'unparsable' }
  }

  if (raw.version !== 1) {
    return { kind: 'foreign' }
  }

  const sessions = isJson(raw.sessions) ? raw.sessions : {}
  const account = isJson(raw.account) ? raw.account : {}
  const history = isJson(raw.history) ? raw.history : {}

  return {
    kind: 'ok',
    doc: {
      version: 1,
      writer: isText(raw.writer) ? raw.writer : '',
      account: { windows: byKind(account.windows, windowOf) },
      sessions: Object.fromEntries(
        Object.entries(sessions).flatMap(([id, part]) => {
          const one = sessionOf(part)

          return one === null ? [] : [[id, one]]
        }),
      ),
      history: Object.fromEntries(
        KINDS.flatMap(kind => {
          const list = kept(history[kind], historyOf)

          return Array.isArray(history[kind]) ? [[kind, list.slice(-HISTORY_LIMIT)]] : []
        }),
      ),
    },
  }
}
