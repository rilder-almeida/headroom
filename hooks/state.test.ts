import { expect, test } from 'claude-code/testing'

import { ladders } from './config'
import { applyChange, commitShared, isBehind, parseShared, pathsOf, readHistory } from './state'
import type { Change, Derived, Parsed, SessionEntry, Shared, WindowEntry } from './state'
import type { HistoryEntry } from '../types'

const window5: WindowEntry = {
  updatedAt: '2026-12-23T12:00:00.000Z',
  used: 30.5,
  resetsAt: '2026-12-23T15:00:00.000Z',
  atReset: null,
  rate: null,
  pace: null,
  level: null,
  outAt: null,
  burst: null,
}

const session: SessionEntry = {
  pid: 4242,
  procStart: '98765',
  cwd: '/work',
  startedAt: '2026-12-23T11:00:00.000Z',
  aliveAt: '2026-12-23T12:00:00.000Z',
  updatedAt: '2026-12-23T12:00:00.000Z',
  state: 'busy',
  context: { percent: 41.2, tokens: 412_000, window: 1_000_000, level: 'ok', fresh: null, burst: false },
  cache: { state: null, expiresAt: null, lifetime: null, rewrites: null },
}

const entry = (n: number): HistoryEntry => ({ resetsAt: `2026-12-2${n}T00:00:00.000Z`, final: 10 * n })

const doc = (extra: Partial<Shared> = {}): Shared => ({
  version: 1,
  writer: '1.2.0',
  account: { windows: { five_hour: window5 } },
  sessions: { a: session },
  history: { five_hour: [entry(1)] },
  ...extra,
})

const without = <T extends object>(value: T, key: string): unknown =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key))

const ok = (value: Shared): Parsed => ({ kind: 'ok', doc: value })

test('pathsOf names the three files from the folder variables', () => {
  for (const [name, env, expected] of [
    [
      '[Success] When: CLAUDE_CONFIG_DIR is set ; Should: use it before the others',
      { configDir: '/cfg', home: '/home/u', userProfile: 'C:/u' },
      { root: '/cfg', state: '/cfg/headroom/state.json', published: '/cfg/headroom/headroom.json', bad: '/cfg/headroom/state.json.bad' },
    ],
    [
      '[Success] When: only HOME is set ; Should: use its .claude folder',
      { home: '/home/u' },
      {
        root: '/home/u/.claude',
        state: '/home/u/.claude/headroom/state.json',
        published: '/home/u/.claude/headroom/headroom.json',
        bad: '/home/u/.claude/headroom/state.json.bad',
      },
    ],
    [
      '[Success] When: only USERPROFILE is set ; Should: use its .claude folder',
      { userProfile: 'C:/u' },
      {
        root: 'C:/u/.claude',
        state: 'C:/u/.claude/headroom/state.json',
        published: 'C:/u/.claude/headroom/headroom.json',
        bad: 'C:/u/.claude/headroom/state.json.bad',
      },
    ],
    ['[Fail] When: no variable is set ; Should: answer null', {}, null],
    ['[Fail] When: every variable is empty ; Should: answer null', { configDir: '', home: '', userProfile: '' }, null],
  ] as const) {
    expect(pathsOf(env), name).toEqual(expected)
  }
})

const two = (): Shared =>
  doc({
    sessions: { a: session, b: { ...session, pid: 4343 } },
    account: { windows: { five_hour: window5, seven_day: { ...window5, used: 7 } } },
    history: { five_hour: [entry(1), entry(2)] },
  })

type Part = 'session a' | 'window five_hour' | 'history entry 1'

const dropped = (part: Part): Shared => {
  const full = two()

  if (part === 'session a') {
    return { ...full, sessions: { b: full.sessions.b as SessionEntry } }
  }

  if (part === 'window five_hour') {
    return { ...full, account: { windows: { seven_day: full.account.windows.seven_day } } }
  }

  return { ...full, history: { five_hour: [entry(2)] } }
}

const set = (path: readonly string[], value: unknown): string => {
  const copy = JSON.parse(JSON.stringify(two())) as Record<string, unknown>
  const parent = path.slice(0, -1).reduce<Record<string, unknown>>((node, key) => node[key] as Record<string, unknown>, copy)
  const last = path[path.length - 1] ?? ''

  if (value === undefined) {
    delete parent[last]
  } else {
    parent[last] = value
  }

  return JSON.stringify(copy)
}

const SESSION_A = ['sessions', 'a'] as const
const WINDOW_5 = ['account', 'windows', 'five_hour'] as const
const HISTORY_1 = ['history', 'five_hour', '0'] as const

test('parseShared checks each part alone', () => {
  for (const [name, text, expected] of [
    ['[Success] When: the file is whole ; Should: answer the same parts', JSON.stringify(two()), ok(two())],
    ['[Fail] When: the text is not JSON ; Should: answer unparsable', '{"version":1,', { kind: 'unparsable' }],
    ['[Fail] When: the text is a JSON array ; Should: answer unparsable', '[]', { kind: 'unparsable' }],
    ['[Fail] When: the text is JSON null ; Should: answer unparsable', 'null', { kind: 'unparsable' }],
    ['[Fail] When: the version is 2 ; Should: answer foreign', set(['version'], 2), { kind: 'foreign' }],
    ['[Fail] When: the version is missing ; Should: answer foreign', set(['version'], undefined), { kind: 'foreign' }],
    [
      '[Success] When: every part is missing ; Should: read each as empty',
      JSON.stringify({ version: 1 }),
      ok({ version: 1, writer: '', account: { windows: {} }, sessions: {}, history: {} }),
    ],
    [
      '[Success] When: the parts have the wrong type ; Should: read each as empty',
      JSON.stringify({ version: 1, writer: 7, account: 7, sessions: [], history: 'x' }),
      ok({ version: 1, writer: '', account: { windows: {} }, sessions: {}, history: {} }),
    ],
    [
      '[Success] When: the windows are not an object ; Should: read them as empty',
      set(['account', 'windows'], []),
      ok({ ...two(), account: { windows: {} } }),
    ],
    [
      '[Success] When: a window kind is unknown ; Should: drop it',
      set(['account', 'windows', 'spend_limit'], window5),
      ok(two()),
    ],
    ['[Success] When: a history kind is unknown ; Should: drop it', set(['history', 'spend_limit'], [entry(1)]), ok(two())],
    ['[Success] When: a history kind is not a list ; Should: drop it', set(['history', 'five_hour'], 'x'), ok({ ...two(), history: {} })],
    [
      '[Success] When: there are six history entries ; Should: keep the newest four, oldest first',
      set(['history', 'five_hour'], [1, 2, 3, 4, 5, 6].map(entry)),
      ok({ ...two(), history: { five_hour: [3, 4, 5, 6].map(entry) } }),
    ],
    ['[Success] When: the writer is text ; Should: keep it', set(['writer'], '9.9.9'), ok({ ...two(), writer: '9.9.9' })],
    [
      '[Success] When: a window used is too large to be finite ; Should: lose that window alone',
      JSON.stringify(two()).replace('"used":30.5', '"used":1e999'),
      ok(dropped('window five_hour')),
    ],
    ['[Success] When: a session is a string ; Should: lose that session alone', set(SESSION_A, 'x'), ok(dropped('session a'))],
    ['[Success] When: a session pid is a string ; Should: lose that session alone', set([...SESSION_A, 'pid'], '4242'), ok(dropped('session a'))],
    ['[Success] When: a session pid is not whole ; Should: lose that session alone', set([...SESSION_A, 'pid'], 1.5), ok(dropped('session a'))],
    ['[Success] When: a session has no pid ; Should: lose that session alone', set([...SESSION_A, 'pid'], undefined), ok(dropped('session a'))],
    ['[Success] When: a session procStart is a number ; Should: lose that session alone', set([...SESSION_A, 'procStart'], 5), ok(dropped('session a'))],
    ['[Success] When: a session cwd is a number ; Should: lose that session alone', set([...SESSION_A, 'cwd'], 5), ok(dropped('session a'))],
    ['[Success] When: a session startedAt is a number ; Should: lose that session alone', set([...SESSION_A, 'startedAt'], 5), ok(dropped('session a'))],
    ['[Success] When: a session aliveAt is a number ; Should: lose that session alone', set([...SESSION_A, 'aliveAt'], 5), ok(dropped('session a'))],
    ['[Success] When: a session updatedAt is a number ; Should: lose that session alone', set([...SESSION_A, 'updatedAt'], 5), ok(dropped('session a'))],
    ['[Success] When: a session state is unknown ; Should: lose that session alone', set([...SESSION_A, 'state'], 'asleep'), ok(dropped('session a'))],
    ['[Success] When: a session state is a number ; Should: lose that session alone', set([...SESSION_A, 'state'], 5), ok(dropped('session a'))],
    ['[Success] When: a session context is a string ; Should: lose that session alone', set([...SESSION_A, 'context'], 'x'), ok(dropped('session a'))],
    ['[Success] When: a context percent is a string ; Should: lose that session alone', set([...SESSION_A, 'context', 'percent'], '5'), ok(dropped('session a'))],
    ['[Success] When: a context tokens is a string ; Should: lose that session alone', set([...SESSION_A, 'context', 'tokens'], '5'), ok(dropped('session a'))],
    ['[Success] When: a context window is null ; Should: lose that session alone', set([...SESSION_A, 'context', 'window'], null), ok(dropped('session a'))],
    ['[Success] When: a context level is a number ; Should: lose that session alone', set([...SESSION_A, 'context', 'level'], 5), ok(dropped('session a'))],
    ['[Success] When: a context burst is text ; Should: lose that session alone', set([...SESSION_A, 'context', 'burst'], 'yes'), ok(dropped('session a'))],
    ['[Success] When: a context fresh lacks tokens ; Should: lose that session alone', set([...SESSION_A, 'context', 'fresh'], { percent: 5 }), ok(dropped('session a'))],
    ['[Success] When: a context fresh lacks percent ; Should: lose that session alone', set([...SESSION_A, 'context', 'fresh'], { tokens: 5 }), ok(dropped('session a'))],
    ['[Success] When: a context is missing a field ; Should: lose that session alone', set([...SESSION_A, 'context', 'fresh'], undefined), ok(dropped('session a'))],
    ['[Success] When: a session cache is a string ; Should: lose that session alone', set([...SESSION_A, 'cache'], 'x'), ok(dropped('session a'))],
    ['[Success] When: a cache state is a number ; Should: lose that session alone', set([...SESSION_A, 'cache', 'state'], 5), ok(dropped('session a'))],
    ['[Success] When: a cache expiresAt is a number ; Should: lose that session alone', set([...SESSION_A, 'cache', 'expiresAt'], 5), ok(dropped('session a'))],
    ['[Success] When: a cache lifetime is a number ; Should: lose that session alone', set([...SESSION_A, 'cache', 'lifetime'], 5), ok(dropped('session a'))],
    ['[Success] When: a cache rewrites is a string ; Should: lose that session alone', set([...SESSION_A, 'cache', 'rewrites'], '5'), ok(dropped('session a'))],
    ['[Success] When: a window is a string ; Should: lose that window alone', set(WINDOW_5, 'x'), ok(dropped('window five_hour'))],
    ['[Success] When: a window used is a string ; Should: lose that window alone', set([...WINDOW_5, 'used'], '30'), ok(dropped('window five_hour'))],
    ['[Success] When: a window updatedAt is a number ; Should: lose that window alone', set([...WINDOW_5, 'updatedAt'], 5), ok(dropped('window five_hour'))],
    ['[Success] When: a window resetsAt is a number ; Should: lose that window alone', set([...WINDOW_5, 'resetsAt'], 5), ok(dropped('window five_hour'))],
    ['[Success] When: a window atReset is a string ; Should: lose that window alone', set([...WINDOW_5, 'atReset'], '5'), ok(dropped('window five_hour'))],
    ['[Success] When: a window rate is a string ; Should: lose that window alone', set([...WINDOW_5, 'rate'], '5'), ok(dropped('window five_hour'))],
    ['[Success] When: a window pace is a string ; Should: lose that window alone', set([...WINDOW_5, 'pace'], '5'), ok(dropped('window five_hour'))],
    ['[Success] When: a window level is a number ; Should: lose that window alone', set([...WINDOW_5, 'level'], 5), ok(dropped('window five_hour'))],
    ['[Success] When: a window outAt is a number ; Should: lose that window alone', set([...WINDOW_5, 'outAt'], 5), ok(dropped('window five_hour'))],
    ['[Success] When: a window burst lacks since ; Should: lose that window alone', set([...WINDOW_5, 'burst'], { rate: 1 }), ok(dropped('window five_hour'))],
    ['[Success] When: a window burst lacks rate ; Should: lose that window alone', set([...WINDOW_5, 'burst'], { since: 'now' }), ok(dropped('window five_hour'))],
    ['[Success] When: a window lacks a later field ; Should: lose that window alone', set([...WINDOW_5, 'burst'], undefined), ok(dropped('window five_hour'))],
    ['[Success] When: a history entry is a string ; Should: lose that entry alone', set(HISTORY_1, 'x'), ok(dropped('history entry 1'))],
    ['[Success] When: a history entry has no final ; Should: lose that entry alone', set([...HISTORY_1, 'final'], undefined), ok(dropped('history entry 1'))],
    ['[Success] When: a history entry resetsAt is a number ; Should: lose that entry alone', set([...HISTORY_1, 'resetsAt'], 5), ok(dropped('history entry 1'))],
  ] as const) {
    expect(parseShared(text), name).toEqual(expected)
  }
})

const T = ladders({}).tuning
const SEC = 1000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 23, 12)
const at = (ms: number): string => new Date(NOW + ms).toISOString()

const alive = (ms: number, extra: Partial<SessionEntry> = {}): SessionEntry => ({
  ...session,
  startedAt: at(-HOUR),
  aliveAt: at(ms),
  updatedAt: at(ms),
  ...extra,
})

const win = (used: number, resetsIn: number, updatedAt: number): WindowEntry => ({ ...window5, used, resetsAt: at(resetsIn), updatedAt: at(updatedAt) })

const NULLS: Derived = { atReset: null, rate: null, pace: null, level: null, outAt: null, burst: null }
const DERIVED: Derived = { atReset: 74.5, rate: 12.2, pace: -51, level: 'ok', outAt: at(HOUR), burst: { rate: 45, since: at(-120 * SEC) } }

const measured = (used: number, resetsAt: string, derived: Derived = NULLS) => ({ used, resetsAt, derived })

const file = (parts: Partial<Shared>): Shared => ({ version: 1, writer: '1.0.0', account: { windows: {} }, sessions: {}, history: {}, ...parts })

const change = (extra: Partial<Change>): Change => ({ id: 'me', session: alive(0), windows: {}, now: NOW, isBeat: false, ...extra })

const none = () => false

test('applyChange changes only what one session owns', () => {
  const mine = alive(0)

  for (const [name, doc, one, stale, expected] of [
    [
      '[Success] When: a new session writes a window ; Should: add its entry and the window with every later field null',
      file({}),
      change({ session: mine, windows: { five_hour: measured(30.06, at(2 * HOUR)) } }),
      none,
      file({
        writer: '1.2.0',
        sessions: { me: mine },
        account: { windows: { five_hour: win(30.1, 2 * HOUR, 0) } },
      }),
    ],
    [
      '[Success] When: resetsAt has an offset spelling ; Should: write it in UTC with Z',
      file({}),
      change({ windows: { five_hour: measured(30, new Date(NOW + 2 * HOUR).toISOString().replace('Z', '+00:00')) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(30, 2 * HOUR, 0) } } }),
    ],
    [
      '[Success] When: a window kind is unknown ; Should: leave it out',
      file({}),
      change({ windows: { spend_limit: measured(30, at(HOUR)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine } }),
    ],
    [
      '[Success] When: a resumed session writes ; Should: replace pid, procStart and startedAt in its one entry and keep aliveAt',
      file({ sessions: { me: alive(-30 * SEC, { pid: 1, procStart: 'old', startedAt: at(-5 * HOUR) }) } }),
      change({ session: alive(0, { pid: 2, procStart: 'new', startedAt: at(-SEC) }) }),
      none,
      file({ writer: '1.2.0', sessions: { me: alive(-30 * SEC, { pid: 2, procStart: 'new', startedAt: at(-SEC), updatedAt: at(0) }) } }),
    ],
    [
      '[Success] When: a beat writes an entry whose fields did not change ; Should: move aliveAt and keep updatedAt',
      file({ sessions: { me: alive(-60 * SEC, { updatedAt: at(-30 * SEC) }) } }),
      change({ isBeat: true, session: alive(0) }),
      none,
      file({ writer: '1.2.0', sessions: { me: alive(0, { updatedAt: at(-30 * SEC) }) } }),
    ],
    [
      '[Success] When: a beat writes an entry whose state changed ; Should: move aliveAt and updatedAt',
      file({ sessions: { me: alive(-60 * SEC, { updatedAt: at(-30 * SEC) }) } }),
      change({ isBeat: true, session: alive(0, { state: 'waiting' }) }),
      none,
      file({ writer: '1.2.0', sessions: { me: alive(0, { state: 'waiting' }) } }),
    ],
    [
      '[Success] When: a null session is given ; Should: remove the entry and keep the others',
      file({ sessions: { me: alive(0), other: alive(-SEC) } }),
      change({ session: null }),
      none,
      file({ writer: '1.2.0', sessions: { other: alive(-SEC) } }),
    ],
    [
      '[Success] When: a reading with the same reset has a smaller used than a file window stamped after it ; Should: leave the window and its derived fields as they were',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, SEC) } } }),
      change({ windows: { five_hour: measured(20, at(2 * HOUR), DERIVED) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(50, 2 * HOUR, SEC) } } }),
    ],
    [
      '[Success] When: a reading with the same reset has a larger used than the file window ; Should: replace the window',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ windows: { five_hour: measured(52, at(2 * HOUR)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(52, 2 * HOUR, 0) } } }),
    ],
    [
      '[Success] When: resetsAt does not parse ; Should: leave the window out',
      file({}),
      change({ windows: { five_hour: measured(30, 'soon') } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine } }),
    ],
    [
      '[Success] When: a reading with the same reset has a smaller used than a file window stamped at the same moment ; Should: leave the window as it was',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, 0) } } }),
      change({ windows: { five_hour: measured(20, at(2 * HOUR)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(50, 2 * HOUR, 0) } } }),
    ],
    [
      '[Success] When: resetsAt is earlier than a file window still ahead ; Should: refuse the reading',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ windows: { five_hour: measured(20, at(HOUR)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
    ],
    [
      '[Success] When: resetsAt is earlier than a file window already past ; Should: replace the window and append nothing',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ now: NOW + 3 * HOUR, windows: { five_hour: measured(20, at(HOUR)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(20, HOUR, 3 * HOUR) } } }),
    ],
    [
      '[Success] When: resetsAt is earlier than a file window that resets this moment ; Should: replace the window',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ now: NOW + 2 * HOUR, windows: { five_hour: measured(20, at(HOUR)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(20, HOUR, 2 * HOUR) } } }),
    ],
    [
      '[Success] When: within the jitter a smaller used comes after the file window ; Should: keep the larger used',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ windows: { five_hour: measured(20, at(2 * HOUR + 30 * SEC)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
    ],
    [
      '[Success] When: within the jitter a larger used comes before the file window time ; Should: replace the window',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, SEC) } } }),
      change({ windows: { five_hour: measured(52, at(2 * HOUR)) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(52, 2 * HOUR, 0) } } }),
    ],
    [
      '[Success] When: within the jitter the same used comes ; Should: replace only the derived fields and updatedAt',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ windows: { five_hour: measured(50.04, at(2 * HOUR + 30 * SEC), DERIVED) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: { ...win(50, 2 * HOUR, 0), ...DERIVED } } } }),
    ],
    [
      '[Success] When: a newer reading carries derived fields ; Should: write them with the reading',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ windows: { five_hour: measured(52, at(2 * HOUR), DERIVED) } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: { ...win(52, 2 * HOUR, 0), ...DERIVED } } } }),
    ],
    [
      '[Success] When: a beat carries no window ; Should: leave the derived fields as they were',
      file({ account: { windows: { five_hour: { ...win(50, 2 * HOUR, -SEC), ...DERIVED } } } }),
      change({ isBeat: true }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: { ...win(50, 2 * HOUR, -SEC), ...DERIVED } } } }),
    ],
    [
      '[Success] When: resetsAt is 2 hours later ; Should: append the old window as a history entry',
      file({ account: { windows: { five_hour: win(88, HOUR, -SEC) } } }),
      change({ windows: { five_hour: measured(3, at(3 * HOUR)) } }),
      none,
      file({
        writer: '1.2.0',
        sessions: { me: mine },
        account: { windows: { five_hour: win(3, 3 * HOUR, 0) } },
        history: { five_hour: [{ resetsAt: at(HOUR), final: 88 }] },
      }),
    ],
    [
      '[Success] When: resetsAt is 30 seconds later ; Should: append nothing',
      file({ account: { windows: { five_hour: win(40, HOUR, -SEC) } } }),
      change({ windows: { five_hour: measured(41, at(HOUR + 30 * SEC)) } }),
      none,
      file({
        writer: '1.2.0',
        sessions: { me: mine },
        account: { windows: { five_hour: win(41, HOUR + 30 * SEC, 0) } },
      }),
    ],
    [
      '[Success] When: the old resetsAt is already listed within the jitter ; Should: skip the entry',
      file({
        account: { windows: { five_hour: win(88, HOUR, -SEC) } },
        history: { five_hour: [{ resetsAt: at(HOUR + 60 * SEC), final: 87 }] },
      }),
      change({ windows: { five_hour: measured(3, at(3 * HOUR)) } }),
      none,
      file({
        writer: '1.2.0',
        sessions: { me: mine },
        account: { windows: { five_hour: win(3, 3 * HOUR, 0) } },
        history: { five_hour: [{ resetsAt: at(HOUR + 60 * SEC), final: 87 }] },
      }),
    ],
    [
      '[Success] When: a fifth window ends ; Should: keep the newest four, oldest first',
      file({
        account: { windows: { five_hour: win(88, HOUR, -SEC) } },
        history: { five_hour: [1, 2, 3, 4].map(n => ({ resetsAt: at(-n * 10 * HOUR), final: n })) },
      }),
      change({ windows: { five_hour: measured(3, at(3 * HOUR)) } }),
      none,
      file({
        writer: '1.2.0',
        sessions: { me: mine },
        account: { windows: { five_hour: win(3, 3 * HOUR, 0) } },
        history: {
          five_hour: [
            ...[2, 3, 4].map(n => ({ resetsAt: at(-n * 10 * HOUR), final: n })),
            { resetsAt: at(HOUR), final: 88 },
          ],
        },
      }),
    ],
    [
      '[Success] When: the beat finds an entry stale ; Should: remove it and keep the others',
      file({ sessions: { me: alive(-60 * SEC), gone: alive(-30 * SEC), kept: alive(-30 * SEC) } }),
      change({ isBeat: true }),
      (_: SessionEntry, id: string) => id === 'gone',
      file({ writer: '1.2.0', sessions: { me: alive(0, { updatedAt: at(-60 * SEC) }), kept: alive(-30 * SEC) } }),
    ],
    [
      '[Success] When: the beat marks every entry stale ; Should: never judge its own entry',
      file({ sessions: { me: alive(-60 * SEC), gone: alive(-30 * SEC) } }),
      change({ isBeat: true }),
      () => true,
      file({ writer: '1.2.0', sessions: { me: alive(0, { updatedAt: at(-60 * SEC) }) } }),
    ],
    [
      '[Success] When: a change is not a beat ; Should: remove no entry',
      file({ sessions: { me: alive(-60 * SEC), gone: alive(-30 * SEC) } }),
      change({}),
      () => true,
      file({ writer: '1.2.0', sessions: { me: alive(-60 * SEC), gone: alive(-30 * SEC) } }),
    ],
    [
      '[Success] When: the beat finds an entry 151 s behind the own old entry ; Should: remove it',
      file({ sessions: { me: alive(-60 * SEC), late: alive(-211 * SEC) } }),
      change({ isBeat: true }),
      none,
      file({ writer: '1.2.0', sessions: { me: alive(0, { updatedAt: at(-60 * SEC) }) } }),
    ],
    [
      '[Success] When: every entry is equally old after a wake ; Should: remove none',
      file({ sessions: { me: alive(-HOUR), other: alive(-HOUR), third: alive(-HOUR) } }),
      change({ isBeat: true }),
      none,
      file({ writer: '1.2.0', sessions: { me: alive(0, { updatedAt: at(-HOUR) }), other: alive(-HOUR), third: alive(-HOUR) } }),
    ],
  ] as const) {
    expect(applyChange(doc, one, stale, '1.2.0', T), name).toEqual(expected)
  }
})

test('isBehind compares an entry with the newest heartbeat', () => {
  for (const [name, entry, all, expected] of [
    ['[Success] When: the entry is 151 s behind ; Should: be behind', alive(-151 * SEC), [alive(-151 * SEC), alive(0)], true],
    ['[Success] When: the entry is 149 s behind ; Should: not be behind', alive(-149 * SEC), [alive(-149 * SEC), alive(0)], false],
    ['[Success] When: the entry is exactly 150 s behind ; Should: not be behind', alive(-150 * SEC), [alive(-150 * SEC), alive(0)], false],
    [
      '[Success] When: all are equally old after a wake ; Should: not be behind',
      alive(-HOUR),
      [alive(-HOUR), alive(-HOUR)],
      false,
    ],
    ['[Success] When: a crashed entry sits beside a fresh one ; Should: be behind', alive(-10 * 60 * SEC), [alive(-10 * 60 * SEC), alive(0)], true],
    ['[Success] When: the entry is alone ; Should: not be behind', alive(-HOUR), [alive(-HOUR)], false],
    [
      '[Success] When: a neighbour heartbeat does not parse ; Should: compare with the newest that does',
      alive(-151 * SEC),
      [alive(-151 * SEC), alive(0), alive(0, { aliveAt: 'later' })],
      true,
    ],
    ['[Fail] When: the heartbeat time does not parse ; Should: be behind', alive(0, { aliveAt: 'later' }), [alive(0)], true],
  ] as const) {
    expect(isBehind(entry, all), name).toBe(expected)
  }
})

const PATHS = pathsOf({ configDir: '/cfg' })

type Event = 'exists' | 'stat' | 'read' | 'write' | 'copy' | 'rename'
type Files = Record<string, { text: string; version: number }>
type Inject = { event: Event; path: string; nth: number; act: (files: Files) => string | undefined }

const STATE = '/cfg/headroom/state.json'
const PUBLISHED = '/cfg/headroom/headroom.json'
const BAD = '/cfg/headroom/state.json.bad'

const shared = (ids: readonly string[]): string =>
  JSON.stringify(file({ sessions: Object.fromEntries(ids.map(id => [id, alive(-30 * SEC)])) }))

const put = (files: Files, path: string, text: string): void => {
  files[path] = { text, version: (files[path]?.version ?? 0) + 1 }
}

const idsIn = (files: Files, path: string): string[] => {
  const parsed = parseShared(files[path]?.text ?? '')

  return parsed.kind === 'ok' ? Object.keys(parsed.doc.sessions).sort() : []
}

const disk = (files: Files, injects: readonly Inject[], denied: Event | null) => {
  const logs: string[] = []
  const counted = { writes: 0 }
  const seen: Record<string, number> = {}
  const served = (event: Event, path: string): string | undefined => {
    const key = `${event} ${path}`

    seen[key] = (seen[key] ?? 0) + 1
    counted.writes += event === 'write' && path === STATE ? 1 : 0

    if (denied === event && path === STATE) {
      throw new Error(`${event} refused`)
    }

    return injects.find(one => one.event === event && one.path === path && one.nth === seen[key])?.act(files)
  }
  const at = (path: string) => {
    const one = files[path]

    if (one === undefined) {
      throw new Error(`${path} is missing`)
    }

    return one
  }

  return {
    logs,
    counted,
    $: {
      fs: {
        exists: (path: string) => {
          served('exists', path)

          return Promise.resolve(files[path] !== undefined)
        },
        stat: (path: string) => {
          served('stat', path)

          return Promise.resolve({ version: at(path).version })
        },
        read: (path: string) => Promise.resolve(served('read', path) ?? at(path).text),
        write: (path: string, data: string, options: { ifVersion: number }) => {
          served('write', path)

          if ((files[path]?.version ?? 0) !== options.ifVersion) {
            return Promise.resolve({ isSet: false, version: files[path]?.version ?? 0 })
          }

          put(files, path, data)

          return Promise.resolve({ isSet: true, version: at(path).version })
        },
        copy: (from: string, to: string) => {
          served('copy', from)
          put(files, to, at(from).text)

          return Promise.resolve()
        },
        rename: (from: string, to: string) => {
          served('rename', to)
          put(files, to, at(from).text)
          delete files[from]

          return Promise.resolve()
        },
      },
      ui: {
        log: (text: string) => {
          logs.push(text)
        },
      },
    },
  }
}

test('commitShared keeps the internal file and publishes it', async () => {
  if (PATHS === null) {
    throw new Error('no paths')
  }

  const other = (files: Files) => {
    put(files, STATE, shared(['other']))

    return undefined
  }
  const moreAfterRead = (files: Files) => {
    put(files, STATE, shared(['other', 'more']))

    return undefined
  }
  const half = (files: Files) => {
    put(files, STATE, shared(['other']))

    return '{"version":1,"wri'
  }
  const bump = (files: Files) => {
    put(files, STATE, shared(['other']))

    return undefined
  }
  const churned = { count: 0 }
  const churn = (files: Files) => {
    churned.count += 1
    put(files, STATE, shared([`n${churned.count}`]))

    return undefined
  }
  const broken = (files: Files) => {
    put(files, STATE, 'garbage')

    return undefined
  }
  const refuse = (): string => {
    throw new Error('rename refused')
  }
  const late = (files: Files) => {
    put(files, STATE, shared(['gone', 'late']))

    return undefined
  }

  for (const [name, start, injects, denied, one, stale, expected] of [
    [
      '[Success] When: the folder is empty ; Should: write state.json and publish the same text',
      {},
      [],
      null,
      change({ isBeat: false }),
      async () => false,
      { sessions: ['me'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 1, history: {} },
    ],
    [
      '[Success] When: another session writes between the read and the write ; Should: read again and keep both changes',
      { [STATE]: { text: shared(['seed']), version: 1 } },
      [{ event: 'write', path: STATE, nth: 1, act: other }],
      null,
      change({}),
      async () => false,
      { sessions: ['me', 'other'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 2, history: {} },
    ],
    [
      '[Success] When: a read catches a write half done and the second stat shows a new version ; Should: retry and set nothing aside',
      { [STATE]: { text: shared(['seed']), version: 1 } },
      [{ event: 'read', path: STATE, nth: 2, act: half }],
      null,
      change({}),
      async () => false,
      { sessions: ['me', 'other'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 1, history: {} },
    ],
    [
      '[Success] When: the file stays unparsable ; Should: set the old text aside and write fresh',
      { [STATE]: { text: 'garbage', version: 3 } },
      [],
      null,
      change({}),
      async () => false,
      { sessions: ['me'], isPublished: true, bad: 'garbage', logs: 1, says: 'it was unparsable', asked: 0, writes: 1, history: {} },
    ],
    [
      '[Success] When: the file has version 2 ; Should: set it aside whole and write fresh',
      { [STATE]: { text: '{"version":2}', version: 3 } },
      [],
      null,
      change({}),
      async () => false,
      { sessions: ['me'], isPublished: true, bad: '{"version":2}', logs: 1, says: 'it was foreign', asked: 0, writes: 1, history: {} },
    ],
    [
      '[Success] When: an old temporary file is left by a crash ; Should: publish the new text over it',
      { [STATE]: { text: shared(['seed']), version: 1 }, '/cfg/headroom/headroom.json.tmp-me': { text: 'old', version: 4 } },
      [],
      null,
      change({}),
      async () => false,
      { sessions: ['me', 'seed'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 1, history: {} },
    ],
    [
      '[Fail] When: every write misses ; Should: give up after one miss per session plus one, and log it',
      { [STATE]: { text: shared(['seed']), version: 1 } },
      [1, 2, 3, 4, 5].map(nth => ({ event: 'write' as const, path: STATE, nth, act: bump })),
      null,
      change({}),
      async () => false,
      { sessions: ['other'], isPublished: false, bad: null, logs: 1, says: 'gave up writing', asked: 0, writes: 3, history: null },
    ],
    [
      '[Success] When: the last write misses once fewer than the bound ; Should: land it',
      { [STATE]: { text: shared(['seed']), version: 1 } },
      [1, 2].map(nth => ({ event: 'write' as const, path: STATE, nth, act: bump })),
      null,
      change({}),
      async () => false,
      { sessions: ['me', 'other'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 3, history: {} },
    ],
    [
      '[Success] When: state.json changes after the rename ; Should: publish the newest content',
      { [STATE]: { text: shared(['seed']), version: 1 } },
      [{ event: 'rename', path: PUBLISHED, nth: 1, act: moreAfterRead }],
      null,
      change({}),
      async () => false,
      { sessions: ['more', 'other'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 1, history: {} },
    ],
    [
      '[Fail] When: state.json keeps changing after every rename ; Should: stop publishing and log it',
      { [STATE]: { text: shared(['seed']), version: 1 } },
      [1, 2, 3, 4].map(nth => ({ event: 'rename' as const, path: PUBLISHED, nth, act: churn })),
      null,
      change({}),
      async () => false,
      { sessions: ['n3'], isPublished: false, bad: null, logs: 1, says: 'gave up publishing', asked: 0, writes: 1, history: {} },
    ],
    [
      '[Fail] When: state.json turns unparsable after the rename ; Should: keep the last whole publication and log it',
      { [STATE]: { text: shared(['seed']), version: 1 } },
      [{ event: 'rename', path: PUBLISHED, nth: 1, act: broken }],
      null,
      change({}),
      async () => false,
      { sessions: [], isPublished: false, bad: null, logs: 1, says: 'gave up publishing', asked: 0, writes: 1, history: {} },
    ],
    [
      '[Fail] When: the state write is refused ; Should: not reject and log one line',
      {},
      [],
      'write',
      change({}),
      async () => false,
      { sessions: [], isPublished: false, bad: null, logs: 1, says: 'write refused', asked: 0, writes: 1, history: null },
    ],
    [
      '[Success] When: the facts mark an entry stale on a beat ; Should: remove it',
      { [STATE]: { text: shared(['gone', 'kept']), version: 1 } },
      [],
      null,
      change({ isBeat: true }),
      async (_: SessionEntry, id: string) => id === 'gone',
      { sessions: ['kept', 'me'], isPublished: true, bad: null, logs: 0, says: null, asked: 2, writes: 1, history: {} },
    ],
    [
      '[Success] When: the facts mark an entry stale on a change that is not a beat ; Should: ask nothing and remove nothing',
      { [STATE]: { text: shared(['gone', 'kept']), version: 1 } },
      [],
      null,
      change({}),
      async () => true,
      { sessions: ['gone', 'kept', 'me'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 1, history: {} },
    ],
    [
      '[Fail] When: the facts cannot be judged for an entry ; Should: keep it and log why',
      { [STATE]: { text: shared(['gone']), version: 1 } },
      [],
      null,
      change({ isBeat: true }),
      () => Promise.reject(new Error('no record')),
      { sessions: ['gone', 'me'], isPublished: true, bad: null, logs: 1, says: 'could not judge the entry of gone', asked: 1, writes: 1, history: {} },
    ],
    [
      '[Success] When: an entry appears after the first read ; Should: leave it for the next beat',
      { [STATE]: { text: shared(['gone']), version: 1 } },
      [{ event: 'read', path: STATE, nth: 2, act: late }],
      null,
      change({ isBeat: true }),
      async () => true,
      { sessions: ['late', 'me'], isPublished: true, bad: null, logs: 0, says: null, asked: 1, writes: 1, history: {} },
    ],
    [
      '[Success] When: a write lands on a file with history ; Should: resolve the history it wrote',
      { [STATE]: { text: JSON.stringify(file({ history: { five_hour: [entry(1)] } })), version: 1 } },
      [],
      null,
      change({}),
      async () => false,
      { sessions: ['me'], isPublished: true, bad: null, logs: 0, says: null, asked: 0, writes: 1, history: { five_hour: [entry(1)] } },
    ],
    [
      '[Fail] When: the publish rename is refused after the write lands ; Should: resolve the history it wrote and log one line',
      { [STATE]: { text: JSON.stringify(file({ history: { five_hour: [entry(1)] } })), version: 1 } },
      [{ event: 'rename', path: PUBLISHED, nth: 1, act: refuse }],
      null,
      change({}),
      async () => false,
      { sessions: ['me'], isPublished: false, bad: null, logs: 1, says: 'rename refused', asked: 0, writes: 1, history: { five_hour: [entry(1)] } },
    ],
  ] as const) {
    const files: Files = { ...start }
    const world = disk(files, injects, denied)
    const asked = { count: 0 }

    const written = await commitShared(
      world.$,
      PATHS,
      one,
      (entry, id) => {
        asked.count += 1

        return stale(entry, id)
      },
      '1.2.0',
      T,
    )

    expect(idsIn(files, STATE), name).toEqual(expected.sessions)
    expect(files[PUBLISHED] !== undefined && files[PUBLISHED].text === files[STATE]?.text, name).toBe(expected.isPublished)
    expect(files[BAD]?.text ?? null, name).toBe(expected.bad)
    expect(world.logs.filter(line => line.startsWith('headroom: the shared file')).length, name).toBe(expected.logs)
    expect(world.logs.length, name).toBe(expected.logs)
    expect(world.logs[0] ?? '', name).toContain(expected.says ?? '')
    expect(asked.count, name).toBe(expected.asked)
    expect(world.counted.writes, name).toBe(expected.writes)
    expect(written, name).toEqual(expected.history)
  }
})

test('readHistory reads the history of the internal file', async () => {
  if (PATHS === null) {
    throw new Error('no paths')
  }

  const moved = (files: Files) => {
    put(files, STATE, shared(['other']))

    return undefined
  }
  const kept = { five_hour: [entry(1), entry(2)] }

  for (const [name, start, injects, denied, history, fail] of [
    [
      '[Success] When: the file holds a history ; Should: resolve it',
      { [STATE]: { text: JSON.stringify(file({ history: kept })), version: 1 } },
      [],
      null,
      kept,
      null,
    ],
    ['[Success] When: the file is missing ; Should: resolve an empty history', {}, [], null, {}, null],
    [
      '[Fail] When: the file does not parse ; Should: reject',
      { [STATE]: { text: 'garbage', version: 1 } },
      [],
      null,
      null,
      { says: 'Error: /cfg/headroom/state.json is unparsable' },
    ],
    [
      '[Fail] When: the file has another version ; Should: reject',
      { [STATE]: { text: '{"version":2}', version: 1 } },
      [],
      null,
      null,
      { says: 'Error: /cfg/headroom/state.json is foreign' },
    ],
    [
      '[Fail] When: the file version moves during the read ; Should: reject',
      { [STATE]: { text: JSON.stringify(file({ history: kept })), version: 1 } },
      [{ event: 'read', path: STATE, nth: 1, act: moved }],
      null,
      null,
      { says: 'Error: /cfg/headroom/state.json changed during the read' },
    ],
    [
      '[Fail] When: the read is refused ; Should: reject',
      { [STATE]: { text: JSON.stringify(file({ history: kept })), version: 1 } },
      [],
      'read',
      null,
      { says: 'Error: read refused' },
    ],
  ] as const) {
    const world = disk({ ...start }, injects, denied)
    const result = await readHistory(world.$, PATHS).then(
      found => ({ found, error: null }),
      (error: unknown) => ({ found: null, error: String(error) }),
    )

    expect(result.found, name).toEqual(history)
    expect(result.error === null ? null : { says: result.error }, name).toEqual(fail)
    expect(world.logs, name).toEqual([])
  }
})
