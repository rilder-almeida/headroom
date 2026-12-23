import type { AgentInfo, TurnUsage } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import type { Implementer, Implementers } from '../types'
import { agentRows, boundOf, contextOf, deadlineOf, EDITS, isWarm, noteOf, notesOf, refresh, ttlOf } from './agents'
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
  calledAt: 0,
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
      '[Success] When: cache warm and context under began ; Should: say resuming is cheaper until the deadline',
      one(150_000, NOW - MIN),
      'headroom: resume fix-r3 (a1b2c3d): cheaper than a fresh agent (150k context, under the 165k it began editing at; cache warm until 21:14).',
    ],
    [
      '[Success] When: cache warm and context past began ; Should: say resume before the deadline only',
      one(260_000, NOW - MIN),
      'headroom: resume fix-r3 (a1b2c3d) before 21:14 only: after that a fresh agent is cheaper (260k context, past the 165k it began editing at).',
    ],
    [
      '[Success] When: cache cold and context under began ; Should: say resuming is no dearer',
      one(150_000, NOW - 6 * MIN),
      'headroom: resume fix-r3 (a1b2c3d): no dearer than a fresh agent (150k context, under the 165k it began editing at; cache cold).',
    ],
    [
      '[Success] When: cache cold and context past began ; Should: say start a fresh agent',
      one(260_000, NOW - 6 * MIN),
      'headroom: start a fresh agent instead of resuming fix-r3 (a1b2c3d): cheaper (260k context, past the 165k it began editing at; cache cold).',
    ],
    [
      '[Success] When: no last request ; Should: count the cache as cold',
      one(150_000, null),
      'headroom: resume fix-r3 (a1b2c3d): no dearer than a fresh agent (150k context, under the 165k it began editing at; cache cold).',
    ],
    [
      '[Success] When: context equals began ; Should: count it as under began',
      one(165_000, NOW - 6 * MIN),
      'headroom: resume fix-r3 (a1b2c3d): no dearer than a fresh agent (165k context, under the 165k it began editing at; cache cold).',
    ],
    [
      '[Success] When: the deadline is now ; Should: count the cache as cold',
      one(260_000, NOW - 5 * MIN),
      'headroom: start a fresh agent instead of resuming fix-r3 (a1b2c3d): cheaper (260k context, past the 165k it began editing at; cache cold).',
    ],
  ] as const) {
    test(name, () => {
      expect(noteOf(input, NOW, at)).toBe(expected)
    })
  }

  for (const [name, input, expected] of [
    [
      '[Success] When: warm and under began ; Should: give the clock the deadline',
      one(150_000, NOW - MIN),
      `headroom: resume fix-r3 (a1b2c3d): cheaper than a fresh agent (150k context, under the 165k it began editing at; cache warm until ${NOW + 4 * MIN}).`,
    ],
    [
      '[Success] When: warm and past began ; Should: give the clock the deadline',
      one(260_000, NOW - MIN),
      `headroom: resume fix-r3 (a1b2c3d) before ${NOW + 4 * MIN} only: after that a fresh agent is cheaper (260k context, past the 165k it began editing at).`,
    ],
  ] as const) {
    test(name, () => {
      expect(noteOf(input, NOW, ms => String(ms))).toBe(expected)
    })
  }
})

describe('boundOf', () => {
  for (const [name, deadline, expected] of [
    ['[Success] When: 3m12 left ; Should: give <4m', NOW + 3 * MIN + 12_000, '<4m'],
    ['[Success] When: 3m00 left ; Should: give <4m', NOW + 3 * MIN, '<4m'],
    ['[Success] When: 59s left ; Should: give <1m', NOW + 59_000, '<1m'],
    ['[Success] When: nothing left ; Should: give null', NOW, null],
    ['[Success] When: past the deadline ; Should: give null', NOW - MIN, null],
    ['[Success] When: no deadline ; Should: give null', null, null],
  ] as const) {
    test(name, () => {
      expect(boundOf(deadline, NOW)).toBe(expected)
    })
  }
})

describe('isWarm', () => {
  for (const [name, deadline, expected] of [
    ['[Success] When: the deadline is ahead ; Should: give true', NOW + 1, true],
    ['[Success] When: the deadline is now ; Should: give false', NOW, false],
    ['[Success] When: the deadline is past ; Should: give false', NOW - MIN, false],
    ['[Success] When: no deadline ; Should: give false', null, false],
  ] as const) {
    test(name, () => {
      expect(isWarm(deadline, NOW)).toBe(expected)
    })
  }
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
      { id: ID, label: 'impl-p2', began: 165_000, context: 200_000, lastAt: NOW - MIN, ttlMs: 60 * MIN, reportedAt: NOW, calledAt: NOW - 5 * MIN },
    ],
    [
      '[Success] When: an unnamed agent with no request ; Should: take its description and no last time',
      info({ tokenCount: 90_000 }),
      { id: ID, label: 'fix round three', began: 165_000, context: 90_000, lastAt: null, ttlMs: 5 * MIN, reportedAt: NOW, calledAt: NOW - 5 * MIN },
    ],
  ] as const) {
    test(name, () => {
      expect(refresh(one(1, NOW - 9 * MIN, { reportedAt: NOW - 9 * MIN, ttlMs: 1, calledAt: NOW - 5 * MIN }), input, NOW)).toEqual(expected)
    })
  }
})

const four: Implementers = {
  a: one(150_000, NOW - MIN, { id: 'aaaaaaaaaa1', label: 'first', reportedAt: NOW - 4 * MIN }),
  b: one(150_000, NOW - MIN, { id: 'bbbbbbbbbb2', label: 'second', reportedAt: NOW - 1 * MIN }),
  c: one(150_000, NOW - MIN, { id: 'cccccccccc3', label: 'third', reportedAt: NOW - 3 * MIN }),
  d: one(150_000, NOW - MIN, { id: 'dddddddddd4', label: 'fourth', reportedAt: NOW - 2 * MIN }),
}

const cold = (label: string, reportedAt: number): Implementer => one(150_000, NOW - 6 * MIN, { id: `${label}-0000000`, label, reportedAt })

describe('notesOf', () => {
  for (const [name, input, expected] of [
    ['[Success] When: four warm implementers ; Should: give the three most recently reported, newest first', four, ['second', 'fourth', 'third']],
    [
      '[Success] When: the newest is cold ; Should: still give it, first',
      { a: cold('newest', NOW), b: four.b },
      ['newest', 'second'],
    ],
    [
      '[Success] When: an older one is cold ; Should: leave it out',
      { a: four.b, b: cold('older', NOW - 2 * MIN), c: four.c },
      ['second', 'third'],
    ],
    [
      '[Success] When: the cold newest is listed last ; Should: still give it, first',
      { a: four.b, b: cold('newest', NOW) },
      ['newest', 'second'],
    ],
    [
      '[Success] When: an older one has no request ; Should: leave it out',
      { a: four.b, b: one(150_000, null, { id: 'norequest00', label: 'norequest', reportedAt: NOW - 2 * MIN }) },
      ['second'],
    ],
    ['[Success] When: only the newest, cold ; Should: give it', { a: cold('newest', NOW) }, ['newest']],
    ['[Success] When: no implementers ; Should: give no note', {}, []],
    ['[Success] When: an id with no entry ; Should: skip it', { a: undefined, b: one(150_000, null) }, ['fix-r3']],
  ] as const) {
    test(name, () => {
      const text = notesOf(input, NOW, at)
      const labels = text === '' ? [] : text.split('\n').map(line => /resum(?:e|ing) (\S+) \(/.exec(line)?.[1])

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
        'fix-r3          150k      165k       warm <4m',
        'impl-p2         260k      165k       cold',
      ],
    ],
    [
      '[Success] When: an older implementer is cold ; Should: still draw it',
      { a: four.b, b: cold('older', NOW - 2 * MIN) },
      ['agents          context   began at   cache', 'second          150k      165k       warm <5m', 'older           150k      165k       cold'],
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
        'second          150k      165k       warm <5m',
        'fourth          150k      165k       warm <5m',
        'third           150k      165k       warm <5m',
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

test('[Success] When: the edit tools are listed ; Should: name the three that write files', () => {
  expect(EDITS).toEqual(['Edit', 'Write', 'NotebookEdit'])
})
