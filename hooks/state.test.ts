import { expect, test } from 'claude-code/testing'

import { parseShared, pathsOf } from './state'
import type { HistoryEntry, Parsed, SessionEntry, Shared, WindowEntry } from './state'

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
