import type { Tuning } from '../types'
import { isSameReset } from './forecast'
import { isKind, KINDS } from './levels'
import type { Kind } from './levels'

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

/** The whole shared file. `history.<kind>` holds at most 4 entries, oldest first. */
export type Shared = {
  version: 1
  writer: string
  account: { windows: Partial<Record<Kind, WindowEntry>> }
  sessions: Record<string, SessionEntry>
  history: Partial<Record<Kind, HistoryEntry[]>>
}

/** The configuration folder, and the internal, published and set-aside files of its shared folder. */
export type Paths = { root: string; state: string; published: string; bad: string }

/** The answer of reading the internal file. */
export type Parsed = { kind: 'ok'; doc: Shared } | { kind: 'unparsable' } | { kind: 'foreign' }

/** The folder variables the paths come from. */
export type PathEnv = { configDir?: string; home?: string; userProfile?: string }

const STATES: readonly string[] = ['busy', 'waiting', 'idle']
const HISTORY_LIMIT = 4

/** The fields of a window that come from its projection, pace, run-out and burst. */
export type Derived = Pick<WindowEntry, 'atReset' | 'rate' | 'pace' | 'level' | 'outAt' | 'burst'>

/** One session's change: its entry (null removes it), the windows it measured with what was derived from them, the writer's clock, and whether it is the heartbeat. */
export type Change = {
  id: string
  session: SessionEntry | null
  windows: Record<string, { used: number; resetsAt: string; derived: Derived }>
  now: number
  isBeat: boolean
}

const BEHIND_MS = 150_000

/** Whether an entry's last heartbeat is more than 2 minutes 30 seconds behind the newest one among the entries. */
export const isBehind = (entry: SessionEntry, all: readonly SessionEntry[]): boolean => {
  const own = Date.parse(entry.aliveAt)

  if (Number.isNaN(own)) {
    return true
  }

  const newest = Math.max(...all.map(one => Date.parse(one.aliveAt)).filter(Number.isFinite))

  return newest - own > BEHIND_MS
}

/** A number rounded to one decimal. */
export const tenth = (percent: number): number => Math.round(percent * 10) / 10

const isListed = (list: readonly HistoryEntry[], resetsAt: string, tuning: Tuning): boolean =>
  list.some(one => isSameReset(Date.parse(one.resetsAt), Date.parse(resetsAt), tuning))

const isNewer = (old: WindowEntry, reset: number, used: number, now: number, tuning: Tuning): boolean => {
  const oldReset = Date.parse(old.resetsAt)

  if (isSameReset(reset, oldReset, tuning)) {
    return used > old.used
  }

  return reset > oldReset || oldReset <= now
}

const windowsAfter = (
  doc: Shared,
  change: Change,
  tuning: Tuning,
): { windows: Shared['account']['windows']; history: Shared['history'] } => {
  const windows = { ...doc.account.windows }
  const history = { ...doc.history }

  for (const kind of KINDS) {
    const read = change.windows[kind]

    if (read === undefined) {
      continue
    }

    const reset = Date.parse(read.resetsAt)
    const old = windows[kind]
    const used = tenth(read.used)
    const updatedAt = new Date(change.now).toISOString()

    if (old !== undefined && isSameReset(reset, Date.parse(old.resetsAt), tuning) && used === old.used) {
      windows[kind] = { ...old, updatedAt, ...read.derived }
      continue
    }

    if (Number.isNaN(reset) || (old !== undefined && !isNewer(old, reset, used, change.now, tuning))) {
      continue
    }

    const before = history[kind] ?? []
    const isEnded = old !== undefined && reset > Date.parse(old.resetsAt) && !isSameReset(reset, Date.parse(old.resetsAt), tuning)

    if (isEnded && !isListed(before, old.resetsAt, tuning)) {
      history[kind] = [...before, { resetsAt: old.resetsAt, final: old.used }].slice(-HISTORY_LIMIT)
    }

    windows[kind] = { updatedAt, used, resetsAt: new Date(reset).toISOString(), ...read.derived }
  }

  return { windows, history }
}

const isUnchanged = (before: SessionEntry, after: SessionEntry): boolean =>
  JSON.stringify({ ...before, aliveAt: '', updatedAt: '' }) === JSON.stringify({ ...after, aliveAt: '', updatedAt: '' })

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
      updatedAt: own !== undefined && isUnchanged(own, change.session) ? own.updatedAt : change.session.updatedAt,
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

  return (await versionOf($, paths.state)) === version ? { version, parsed } : null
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
  $.ui.log(`${NOTE} was set aside as ${paths.bad}: it was ${read.parsed.kind}`, { to: 'debug' })

  return { version: read.version, doc: EMPTY }
}

async function staleIds($: Disk, paths: Paths, change: Change, stale: (entry: SessionEntry, id: string) => Promise<boolean>) {
  const first = await readState($, paths)
  const entries = first?.parsed.kind === 'ok' ? Object.entries(first.parsed.doc.sessions) : []
  const ids = new Set<string>()

  for (const [id, entry] of change.isBeat ? entries.filter(([other]) => other !== change.id) : []) {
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

    if (parseShared(text).kind === 'ok') {
      candidate = { version, text }
    }
  }

  $.ui.log(`${NOTE} gave up publishing: ${paths.state} kept changing`, { to: 'debug' })
}

/** Commits one session's change to the internal file, then publishes it by rename, and resolves the history of the file it wrote, or null when nothing landed; it never rejects and logs each failure at debug. */
export async function commitShared(
  $: Disk,
  paths: Paths,
  change: Change,
  stale: (entry: SessionEntry, id: string) => Promise<boolean>,
  writer: string,
  tuning: Tuning,
): Promise<Shared['history'] | null> {
  try {
    const facts = await staleIds($, paths, change, stale)
    const bound = facts.count + 1

    for (let misses = 0; misses <= bound; misses += 1) {
      const base = await baseOf($, paths)

      if (base === null) {
        continue
      }

      const next = applyChange(base.doc, change, (_, id) => facts.ids.has(id), writer, tuning)
      const text = JSON.stringify(next, null, 2)
      const result = await $.fs.write(paths.state, text, { ifVersion: base.version })

      if (result.isSet) {
        await publish($, paths, change.id, { version: result.version, text }, bound).catch((error: unknown) => {
          $.ui.log(`${NOTE} could not be written: ${String(error)}`, { to: 'debug' })
        })

        return next.history
      }
    }

    $.ui.log(`${NOTE} gave up writing: ${paths.state} kept changing`, { to: 'debug' })
  } catch (error) {
    $.ui.log(`${NOTE} could not be written: ${String(error)}`, { to: 'debug' })
  }

  return null
}

/** The history of the internal file: empty when the file is missing; it rejects on a failed read, a file that does not parse or has another version, and a file that changed during the read. */
export async function readHistory($: Disk, paths: Paths): Promise<Shared['history']> {
  const read = await readState($, paths)

  if (read === null) {
    throw new Error(`${paths.state} changed during the read`)
  }

  if (read.parsed.kind !== 'ok') {
    throw new Error(`${paths.state} is ${read.parsed.kind}`)
  }

  return read.parsed.doc.history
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
type Check = (value: unknown) => boolean

const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber: Check = value => typeof value === 'number' && Number.isFinite(value)
const isText: Check = value => typeof value === 'string'
const orNull =
  (check: Check): Check =>
  value =>
    value === null || check(value)
const shapeOf =
  (shape: Record<string, Check>): Check =>
  value =>
    isJson(value) && Object.entries(shape).every(([key, check]) => check(value[key]))

const isWindow = shapeOf({
  updatedAt: isText,
  used: isNumber,
  resetsAt: isText,
  atReset: orNull(isNumber),
  rate: orNull(isNumber),
  pace: orNull(isNumber),
  level: orNull(isText),
  outAt: orNull(isText),
  burst: orNull(shapeOf({ rate: isNumber, since: isText })),
})

const isSession = shapeOf({
  pid: Number.isInteger,
  procStart: orNull(isText),
  cwd: isText,
  startedAt: isText,
  aliveAt: isText,
  updatedAt: isText,
  state: value => typeof value === 'string' && STATES.includes(value),
  context: shapeOf({
    percent: orNull(isNumber),
    tokens: orNull(isNumber),
    window: isNumber,
    level: isText,
    fresh: orNull(shapeOf({ percent: isNumber, tokens: isNumber })),
    burst: value => typeof value === 'boolean',
  }),
  cache: shapeOf({ state: orNull(isText), expiresAt: orNull(isText), lifetime: orNull(isText), rewrites: orNull(isNumber) }),
})

const isHistory = shapeOf({ resetsAt: isText, final: isNumber })

const fieldsOf = (value: unknown): Json => (isJson(value) ? value : {})

const partsOf = <T,>(value: unknown, check: Check, isKey: (key: string) => boolean = () => true): Record<string, T> =>
  Object.fromEntries(Object.entries(fieldsOf(value)).filter(([key, part]) => isKey(key) && check(part))) as Record<string, T>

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

  return {
    kind: 'ok',
    doc: {
      version: 1,
      writer: typeof raw.writer === 'string' ? raw.writer : '',
      account: { windows: partsOf(fieldsOf(raw.account).windows, isWindow, isKind) },
      sessions: partsOf(raw.sessions, isSession),
      history: Object.fromEntries(
        Object.entries(fieldsOf(raw.history)).flatMap(([kind, list]) =>
          isKind(kind) && Array.isArray(list) ? [[kind, list.filter(isHistory).slice(-HISTORY_LIMIT)]] : [],
        ),
      ),
    },
  }
}
