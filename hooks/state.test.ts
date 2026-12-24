import { expect, test } from 'claude-code/testing'

import { ladders } from './config'
import { applyChange, isBehind, parseShared, pathsOf } from './state'
import type { Change, HistoryEntry, Parsed, SessionEntry, Shared, WindowEntry } from './state'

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
      { state: '/cfg/headroom/state.json', published: '/cfg/headroom/headroom.json', bad: '/cfg/headroom/state.json.bad' },
    ],
    [
      '[Success] When: only HOME is set ; Should: use its .claude folder',
      { home: '/home/u' },
      {
        state: '/home/u/.claude/headroom/state.json',
        published: '/home/u/.claude/headroom/headroom.json',
        bad: '/home/u/.claude/headroom/state.json.bad',
      },
    ],
    [
      '[Success] When: only USERPROFILE is set ; Should: use its .claude folder',
      { userProfile: 'C:/u' },
      {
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

test('parseShared checks each part alone', () => {
  const history = (list: HistoryEntry[]): string => JSON.stringify(doc({ history: { five_hour: list } }))

  for (const [name, text, expected] of [
    ['[Success] When: the file is whole ; Should: answer the same parts', JSON.stringify(doc()), ok(doc())],
    ['[Fail] When: the text is not JSON ; Should: answer unparsable', '{"version":1,', { kind: 'unparsable' }],
    ['[Fail] When: the text is a JSON array ; Should: answer unparsable', '[]', { kind: 'unparsable' }],
    ['[Fail] When: the version is 2 ; Should: answer foreign', JSON.stringify({ ...doc(), version: 2 }), { kind: 'foreign' }],
    [
      '[Success] When: a session has no pid ; Should: lose that session alone',
      JSON.stringify(doc({ sessions: { a: session, b: without(session, 'pid') as SessionEntry } })),
      ok(doc()),
    ],
    [
      '[Success] When: a session state is unknown ; Should: lose that session alone',
      JSON.stringify(doc({ sessions: { a: session, b: { ...session, state: 'asleep' } as unknown as SessionEntry } })),
      ok(doc()),
    ],
    [
      '[Success] When: a window used is a string ; Should: lose that window alone',
      JSON.stringify(
        doc({ account: { windows: { five_hour: window5, seven_day: { ...window5, used: '30' } as unknown as WindowEntry } } }),
      ),
      ok(doc()),
    ],
    [
      '[Success] When: a window kind is unknown ; Should: drop it',
      JSON.stringify(doc({ account: { windows: { five_hour: window5, spend_limit: window5 } as never } })),
      ok(doc()),
    ],
    [
      '[Success] When: a window lacks a later field ; Should: read it as null',
      JSON.stringify(doc({ account: { windows: { five_hour: without(window5, 'burst') as WindowEntry } } })),
      ok(doc()),
    ],
    [
      '[Success] When: a history entry has no final ; Should: lose that entry alone',
      history([entry(1), without(entry(2), 'final') as HistoryEntry, entry(3)]),
      ok(doc({ history: { five_hour: [entry(1), entry(3)] } })),
    ],
    [
      '[Success] When: there are six history entries ; Should: keep the newest four, oldest first',
      history([1, 2, 3, 4, 5, 6].map(entry)),
      ok(doc({ history: { five_hour: [3, 4, 5, 6].map(entry) } })),
    ],
    [
      '[Success] When: a part is missing ; Should: read it as empty',
      JSON.stringify({ version: 1, writer: '1.2.0' }),
      ok({ version: 1, writer: '1.2.0', account: { windows: {} }, sessions: {}, history: {} }),
    ],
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

const file = (parts: Partial<Shared>): Shared => ({ version: 1, writer: '1.0.0', account: { windows: {} }, sessions: {}, history: {}, ...parts })

const change = (extra: Partial<Change>): Change => ({ id: 'me', session: alive(0), windows: {}, readAt: NOW, isBeat: false, ...extra })

const none = () => false

test('applyChange changes only what one session owns', () => {
  const mine = alive(0)

  for (const [name, doc, one, stale, expected] of [
    [
      '[Success] When: a new session writes a window ; Should: add its entry and the window with every later field null',
      file({}),
      change({ session: mine, windows: { five_hour: { used: 30.06, resetsAt: at(2 * HOUR) } } }),
      none,
      file({
        writer: '1.2.0',
        sessions: { me: mine },
        account: { windows: { five_hour: win(30.1, 2 * HOUR, 0) } },
      }),
    ],
    [
      '[Success] When: a window kind is unknown ; Should: leave it out',
      file({}),
      change({ windows: { spend_limit: { used: 30, resetsAt: at(HOUR) } } }),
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
      '[Success] When: a null session is given ; Should: remove the entry and keep the others',
      file({ sessions: { me: alive(0), other: alive(-SEC) } }),
      change({ session: null }),
      none,
      file({ writer: '1.2.0', sessions: { other: alive(-SEC) } }),
    ],
    [
      '[Success] When: a reading is older than the file window ; Should: leave the window as it was',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, SEC) } } }),
      change({ windows: { five_hour: { used: 20, resetsAt: at(2 * HOUR) } } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(50, 2 * HOUR, SEC) } } }),
    ],
    [
      '[Success] When: a reading is newer than the file window ; Should: replace the window',
      file({ account: { windows: { five_hour: win(50, 2 * HOUR, -SEC) } } }),
      change({ windows: { five_hour: { used: 52, resetsAt: at(2 * HOUR) } } }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine }, account: { windows: { five_hour: win(52, 2 * HOUR, 0) } } }),
    ],
    [
      '[Success] When: resetsAt is 2 hours later ; Should: append the old window as a history entry',
      file({ account: { windows: { five_hour: win(88, HOUR, -SEC) } } }),
      change({ windows: { five_hour: { used: 3, resetsAt: at(3 * HOUR) } } }),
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
      change({ windows: { five_hour: { used: 41, resetsAt: at(HOUR + 30 * SEC) } } }),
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
      change({ windows: { five_hour: { used: 3, resetsAt: at(3 * HOUR) } } }),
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
      change({ windows: { five_hour: { used: 3, resetsAt: at(3 * HOUR) } } }),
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
      file({ writer: '1.2.0', sessions: { me: mine, kept: alive(-30 * SEC) } }),
    ],
    [
      '[Success] When: the beat marks every entry stale ; Should: never judge its own entry',
      file({ sessions: { me: alive(-60 * SEC), gone: alive(-30 * SEC) } }),
      change({ isBeat: true }),
      () => true,
      file({ writer: '1.2.0', sessions: { me: mine } }),
    ],
    [
      '[Success] When: a change is not a beat ; Should: remove no entry',
      file({ sessions: { me: alive(-60 * SEC), gone: alive(-30 * SEC) } }),
      change({}),
      () => true,
      file({ writer: '1.2.0', sessions: { me: alive(-60 * SEC, { updatedAt: at(0) }), gone: alive(-30 * SEC) } }),
    ],
    [
      '[Success] When: the beat finds an entry 151 s behind the own old entry ; Should: remove it',
      file({ sessions: { me: alive(-60 * SEC), late: alive(-211 * SEC) } }),
      change({ isBeat: true }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine } }),
    ],
    [
      '[Success] When: every entry is equally old after a wake ; Should: remove none',
      file({ sessions: { me: alive(-HOUR), other: alive(-HOUR), third: alive(-HOUR) } }),
      change({ isBeat: true }),
      none,
      file({ writer: '1.2.0', sessions: { me: mine, other: alive(-HOUR), third: alive(-HOUR) } }),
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
    ['[Fail] When: the heartbeat time does not parse ; Should: be behind', alive(0, { aliveAt: 'later' }), [alive(0)], true],
  ] as const) {
    expect(isBehind(entry, all), name).toBe(expected)
  }
})
