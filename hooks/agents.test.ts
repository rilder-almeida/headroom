import type { AgentInfo, TurnUsage } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import type { Implementer, Implementers } from '../types'
import { agentRows, contextOf, deadlineOf, EDITS, noteOf, notesOf, refresh, ttlOf } from './agents'
import { plain } from './band'

const MIN = 60_000
const NOW = 1_800_000_000_000
const ID = 'a1b2c3d4e5f6'
const at = (): string => '21:14'

const one = (context: number, lastAt: number | null, extra: Partial<Implementer> = {}): Implementer => ({
  id: ID,
  label: 'fix-r3',
  began: 165_000,
  context,
  lastAt,
  ttlMs: 5 * MIN,
  reportedAt: NOW,
  ...extra,
})

const out = (output_tokens: number): TurnUsage => ({
  input_tokens: 0,
  output_tokens,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  model: 'claude-opus-5-5',
})

const info = (extra: Partial<AgentInfo>): AgentInfo => ({
  id: ID,
  description: 'fix round three',
  type: 'general-purpose',
  status: 'completed',
  kind: 'local_agent',
  taskStatus: 'completed',
  label: 'fix round three',
  startTime: NOW - 10 * MIN,
  cwd: '/tmp',
  tokenCount: 200_000,
  tokenSamples: [],
  hasRow: true,
  ...extra,
})

describe('noteOf', () => {
  for (const [name, input, expected] of [
    [
      '[Success] When: cache warm and context under began ; Should: say resume before the deadline, then while under began',
      one(150_000, NOW - MIN),
      'headroom: fix-r3 (a1b2c3d) is idle at 150k context; it began editing at 165k. Its cache stays warm until 21:14.\nResume before 21:14: it re-reads from cache. After that, resuming still costs no more than a fresh agent while it stays under 165k.',
    ],
    [
      '[Success] When: cache warm and context past began ; Should: say resume before the deadline only',
      one(260_000, NOW - MIN),
      'headroom: fix-r3 (a1b2c3d) is idle at 260k context; it began editing at 165k. Its cache stays warm until 21:14.\nResume before 21:14 only. After that, a fresh agent costs less: this one is past the 165k it needed to start editing.',
    ],
    [
      '[Success] When: cache cold and context under began ; Should: say resuming costs no more while under began',
      one(150_000, NOW - 6 * MIN),
      'headroom: fix-r3 (a1b2c3d) is idle at 150k context; it began editing at 165k. Its cache went cold at 21:14.\nResuming it still costs no more than a fresh agent while it stays under 165k.',
    ],
    [
      '[Success] When: cache cold and context past began ; Should: say a fresh agent costs less',
      one(260_000, NOW - 6 * MIN),
      'headroom: fix-r3 (a1b2c3d) is idle at 260k context; it began editing at 165k. Its cache went cold at 21:14.\nA fresh agent costs less: this one is past the 165k it needed to start editing.',
    ],
    [
      '[Success] When: no last request ; Should: say the cache is cold with no time',
      one(260_000, null),
      'headroom: fix-r3 (a1b2c3d) is idle at 260k context; it began editing at 165k. Its cache is cold.\nA fresh agent costs less: this one is past the 165k it needed to start editing.',
    ],
    [
      '[Success] When: context equals began ; Should: count it as under began',
      one(165_000, NOW - 6 * MIN),
      'headroom: fix-r3 (a1b2c3d) is idle at 165k context; it began editing at 165k. Its cache went cold at 21:14.\nResuming it still costs no more than a fresh agent while it stays under 165k.',
    ],
    [
      '[Success] When: the deadline is now ; Should: count the cache as cold',
      one(150_000, NOW - 5 * MIN),
      'headroom: fix-r3 (a1b2c3d) is idle at 150k context; it began editing at 165k. Its cache went cold at 21:14.\nResuming it still costs no more than a fresh agent while it stays under 165k.',
    ],
  ] as const) {
    test(name, () => {
      expect(noteOf(input, NOW, at)).toBe(expected)
    })
  }

  test('[Success] When: the cache is warm ; Should: give the clock the deadline', () => {
    expect(noteOf(one(150_000, NOW - MIN), NOW, ms => String(ms)).split('\n')[0]).toBe(
      `headroom: fix-r3 (a1b2c3d) is idle at 150k context; it began editing at 165k. Its cache stays warm until ${NOW + 4 * MIN}.`,
    )
  })
})

describe('contextOf', () => {
  for (const [name, input, expected] of [
    ['[Success] When: no usage entries ; Should: give the token count', { tokenCount: 180_000 }, 180_000],
    ['[Success] When: two usage entries ; Should: take both outputs off the token count', { tokenCount: 200_000, usage: [out(3_000), out(2_000)] }, 195_000],
    ['[Success] When: output above the token count ; Should: give 0', { tokenCount: 1_000, usage: [out(3_000)] }, 0],
  ] satisfies [string, Pick<AgentInfo, 'tokenCount' | 'usage'>, number][]) {
    test(name, () => {
      expect(contextOf(input)).toBe(expected)
    })
  }
})

describe('ttlOf', () => {
  for (const [name, input, expected] of [
    ['[Success] When: a 1h lifetime ; Should: give one hour', { at: NOW, model: 'm', cacheTtl: '1h' }, 60 * MIN],
    ['[Success] When: a 5m lifetime ; Should: give five minutes', { at: NOW, model: 'm', cacheTtl: '5m' }, 5 * MIN],
    ['[Success] When: no lifetime named ; Should: give five minutes', { at: NOW, model: 'm' }, 5 * MIN],
    ['[Success] When: no request ; Should: give five minutes', undefined, 5 * MIN],
  ] as const) {
    test(name, () => {
      expect(ttlOf(input)).toBe(expected)
    })
  }
})

describe('deadlineOf', () => {
  for (const [name, input, expected] of [
    ['[Success] When: a last request ; Should: give its time plus the lifetime', one(150_000, NOW, { ttlMs: 60 * MIN }), NOW + 60 * MIN],
    ['[Success] When: no last request ; Should: give null', one(150_000, null), null],
  ] as const) {
    test(name, () => {
      expect(deadlineOf(input)).toBe(expected)
    })
  }
})

describe('refresh', () => {
  for (const [name, input, expected] of [
    [
      '[Success] When: a named agent with a request ; Should: copy its numbers and keep began',
      info({ name: 'impl-p2', tokenCount: 210_000, usage: [out(10_000)], lastRequest: { at: NOW - MIN, model: 'm', cacheTtl: '1h' } }),
      { id: ID, label: 'impl-p2', began: 165_000, context: 200_000, lastAt: NOW - MIN, ttlMs: 60 * MIN, reportedAt: NOW },
    ],
    [
      '[Success] When: an unnamed agent with no request ; Should: take its description and no last time',
      info({ tokenCount: 90_000 }),
      { id: ID, label: 'fix round three', began: 165_000, context: 90_000, lastAt: null, ttlMs: 5 * MIN, reportedAt: NOW },
    ],
  ] as const) {
    test(name, () => {
      expect(refresh(one(1, NOW - 9 * MIN, { reportedAt: NOW - 9 * MIN, ttlMs: 1 }), input, NOW)).toEqual(expected)
    })
  }
})

const four: Implementers = {
  a: one(150_000, NOW - MIN, { id: 'aaaaaaaaaa1', label: 'first', reportedAt: NOW - 4 * MIN }),
  b: one(150_000, NOW - MIN, { id: 'bbbbbbbbbb2', label: 'second', reportedAt: NOW - 1 * MIN }),
  c: one(150_000, NOW - MIN, { id: 'cccccccccc3', label: 'third', reportedAt: NOW - 3 * MIN }),
  d: one(150_000, NOW - MIN, { id: 'dddddddddd4', label: 'fourth', reportedAt: NOW - 2 * MIN }),
}

describe('notesOf', () => {
  for (const [name, input, expected] of [
    ['[Success] When: four implementers ; Should: give the three most recently reported, newest first', four, ['second', 'fourth', 'third']],
    ['[Success] When: no implementers ; Should: give no note', {}, []],
    ['[Success] When: an id with no entry ; Should: skip it', { a: undefined, b: one(150_000, null) }, ['fix-r3']],
  ] as const) {
    test(name, () => {
      const text = notesOf(input, NOW, at)
      const labels = text === '' ? [] : text.split('\n').filter((_, i) => i % 2 === 0).map(line => line.split(' ')[1])

      expect(labels).toEqual(expected)
    })
  }
})

describe('agentRows', () => {
  for (const [name, input, expected] of [
    [
      '[Success] When: a warm and a cold implementer ; Should: draw the header and a row each',
      {
        a: one(150_000, NOW - MIN - 48_000, { label: 'fix-r3', reportedAt: NOW - MIN }),
        b: one(260_000, NOW - 6 * MIN, { label: 'impl-p2', reportedAt: NOW - 2 * MIN }),
      },
      [
        'agents          context   began at   cache',
        'fix-r3          150k      165k       warm 3m',
        'impl-p2         260k      165k       cold',
      ],
    ],
    [
      '[Success] When: a label past 15 characters ; Should: cut it to 15',
      { a: one(150_000, null, { label: 'a-very-long-label-here' }) },
      ['agents          context   began at   cache', 'a-very-long-lab 150k      165k       cold'],
    ],
    [
      '[Success] When: four implementers ; Should: draw the three most recently reported, newest first',
      four,
      [
        'agents          context   began at   cache',
        'second          150k      165k       warm 4m',
        'fourth          150k      165k       warm 4m',
        'third           150k      165k       warm 4m',
      ],
    ],
  ] as const) {
    test(name, () => {
      expect(agentRows(input, NOW).map(plain)).toEqual(expected)
    })
  }

  test('[Success] When: rows are drawn ; Should: draw the header subtle', () => {
    expect(agentRows({ a: one(150_000, null) }, NOW)[0]?.every(span => span.color === 'subtle')).toBe(true)
  })
})

test('[Success] When: the edit tools are listed ; Should: name the four that write files', () => {
  expect(EDITS).toEqual(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
})
