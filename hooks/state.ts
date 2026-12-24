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
  procStart: string | null
  cwd: string
  startedAt: string
  aliveAt: string
  updatedAt: string
  state: 'busy' | 'waiting' | 'idle'
  context: {
    percent: number | null
    tokens: number | null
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
export type Paths = { root: string; state: string; published: string; bad: string }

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

/** What a commit needs of the engine: the files it keeps and the debug log. */
export type Disk = {
  fs: {
    exists: (path: string) => Promise<boolean>
    stat: (path: string) => Promise<{ version?: number }>
    read: (path: string) => Promise<string>
    write: (path: string, data: string, options: { ifVersion: number }) => Promise<{ isSet: boolean; version: number }>
    copy: (from: string, to: string) => Promise<void>
    rename: (from: string, to: string) => Promise<void>
  }
  ui: { log: (text: string, options: { to: 'debug' }) => unknown }
}

const EMPTY: Shared = { version: 1, writer: '', account: { windows: {} }, sessions: {}, history: {} }
const NOTE = 'headroom: the shared file'

async function versionOf($: Disk, path: string): Promise<number> {
  const { version } = await $.fs.stat(path)

  if (version === undefined) {
    throw new Error(`${path} has no version`)
  }

  return version
}

async function readState($: Disk, paths: Paths): Promise<{ version: number; parsed: Parsed } | null> {
  if (!(await $.fs.exists(paths.state))) {
    return { version: 0, parsed: { kind: 'ok', doc: EMPTY } }
  }

  const version = await versionOf($, paths.state)
  const parsed = parseShared(await $.fs.read(paths.state))

  return parsed.kind === 'unparsable' && (await versionOf($, paths.state)) !== version ? null : { version, parsed }
}

async function baseOf($: Disk, paths: Paths): Promise<{ version: number; doc: Shared } | null> {
  const read = await readState($, paths)

  if (read === null) {
    return null
  }

  if (read.parsed.kind === 'ok') {
    return { version: read.version, doc: read.parsed.doc }
  }

  await $.fs.copy(paths.state, paths.bad)
  $.ui.log(`${NOTE} was set aside as ${paths.bad}: it was ${read.parsed.kind === 'foreign' ? 'of another version' : 'unreadable'}`, {
    to: 'debug',
  })

  return { version: read.version, doc: EMPTY }
}

async function staleIds($: Disk, paths: Paths, change: Change, stale: (entry: SessionEntry, id: string) => Promise<boolean>) {
  const first = await readState($, paths)
  const entries = first?.parsed.kind === 'ok' ? Object.entries(first.parsed.doc.sessions) : []
  const ids = new Set<string>()

  for (const [id, entry] of change.isBeat ? entries : []) {
    const isStale = await stale(entry, id).catch((error: unknown) => {
      $.ui.log(`${NOTE} could not judge the entry of ${id}: ${String(error)}`, { to: 'debug' })

      return false
    })

    if (isStale) {
      ids.add(id)
    }
  }

  return { ids, count: entries.length }
}

async function publish($: Disk, paths: Paths, id: string, landed: { version: number; text: string }, bound: number) {
  const temporary = `${paths.published}.tmp-${id}`
  let candidate: { version: number; text: string } | null = landed
  let published = -1

  for (let tries = 0; tries <= bound; tries += 1) {
    if (candidate !== null) {
      await $.fs.write(temporary, candidate.text, { ifVersion: (await $.fs.exists(temporary)) ? await versionOf($, temporary) : 0 })
      await $.fs.rename(temporary, paths.published)
      published = candidate.version
      candidate = null
    }

    const version = await versionOf($, paths.state)

    if (version === published) {
      return
    }

    const text = await $.fs.read(paths.state)

    if ((await versionOf($, paths.state)) === version && parseShared(text).kind === 'ok') {
      candidate = { version, text }
    }
  }

  $.ui.log(`${NOTE} gave up publishing: ${paths.state} kept changing`, { to: 'debug' })
}

/** Commits one session's change to the internal file, then publishes it by rename; it never rejects and logs each failure at debug. */
export async function commitShared(
  $: Disk,
  paths: Paths,
  change: Change,
  stale: (entry: SessionEntry, id: string) => Promise<boolean>,
  writer: string,
  tuning: Tuning,
): Promise<void> {
  try {
    const facts = await staleIds($, paths, change, stale)
    const bound = facts.count + 1

    for (let misses = 0; misses <= bound; misses += 1) {
      const base = await baseOf($, paths)

      if (base === null) {
        continue
      }

      const text = JSON.stringify(applyChange(base.doc, change, (_, id) => facts.ids.has(id), writer, tuning), null, 2)
      const result = await $.fs.write(paths.state, text, { ifVersion: base.version })

      if (result.isSet) {
        await publish($, paths, change.id, { version: result.version, text }, bound)

        return
      }
    }

    $.ui.log(`${NOTE} gave up writing: ${paths.state} kept changing`, { to: 'debug' })
  } catch (error) {
    $.ui.log(`${NOTE} could not be written: ${String(error)}`, { to: 'debug' })
  }
}

/** Where the shared files live, or null when no folder variable is set. */
export const pathsOf = (env: PathEnv): Paths | null => {
  const folder = [env.configDir, env.home && `${env.home}/.claude`, env.userProfile && `${env.userProfile}/.claude`].find(
    one => one !== undefined && one !== '',
  )

  return folder === undefined
    ? null
    : { root: folder, state: `${folder}/headroom/state.json`, published: `${folder}/headroom/headroom.json`, bad: `${folder}/headroom/state.json.bad` }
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
    !orNull(value.procStart, isText) ||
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
    !orNull(context.percent, isNumber) ||
    !orNull(context.tokens, isNumber) ||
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
    procStart: nullable(value.procStart),
    cwd: value.cwd,
    startedAt: value.startedAt,
    aliveAt: value.aliveAt,
    updatedAt: value.updatedAt,
    state: value.state as SessionEntry['state'],
    context: {
      percent: nullable(context.percent),
      tokens: nullable(context.tokens),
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
