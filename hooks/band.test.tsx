import type { Color } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { compact, full, plain } from './band'
import type { BandInput } from './band'
import { ladders } from './config'
import type { Implementer, Reading } from '../types'

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 25, 12)
const at = (ms: number) => new Date(NOW + ms).toISOString()

const input = (context: number | undefined, rateLimits: Reading['rateLimits']): BandInput => ({
  reading: { context, rateLimits },
  stored: {},
  samples: {},
  trail: [],
  latches: {},
  held: {},
  implementers: {},
  config: ladders({}),
  now: NOW,
  offset: () => 0,
})

const CALM = input(31, [
  { kind: 'five_hour', percentUsed: 46, resetsAt: at(2.5 * HOUR) },
  { kind: 'seven_day', percentUsed: 52, resetsAt: at(84 * HOUR) },
])
const WARM = input(52, [
  { kind: 'five_hour', percentUsed: 61, resetsAt: at(137 * MIN) },
  { kind: 'seven_day', percentUsed: 44, resetsAt: at(114.82 * HOUR) },
])
const TIGHT = input(80, [{ kind: 'five_hour', percentUsed: 81, resetsAt: at(2.5 * HOUR) }])
const SOLO = input(52, [])
const FIRE = '\u{F0238}'
const BURST: BandInput = {
  ...WARM,
  trail: [41, 52],
  latches: { context: { isOn: true, belowSince: null, told: null }, five_hour: { isOn: true, belowSince: null, told: null } },
  samples: {
    five_hour: {
      resetsAt: at(137 * MIN),
      samples: [
        { at: NOW - 20 * MIN, used: 40 },
        { at: NOW, used: 61 },
      ],
    },
  },
}

describe('compact', () => {
  for (const [name, band, expected, colors] of [
    ['a calm session', CALM, '●○○○  │  5h ▼8%   7d ▲4% ⧗ 3d5h', ['inactive', 'inactive', 'inactive']],
    ['warm context and 7d', WARM, '●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39% ⧗ 2d19h', ['warning', 'inactive', 'warning']],
    ['full context, hot 5h', TIGHT, '●●●●  │  5h ▲62% ⧗ 35m', ['error', 'claude']],
    ['no subscription', SOLO, '●●○○', ['warning']],
    ['a young window', input(52, [{ kind: 'five_hour', percentUsed: 3, resetsAt: at(4.8 * HOUR) }]), '●●○○  │  5h n/a', ['warning']],
  ] as const) {
    test(name, () => {
      const spans = compact(band)
      const marks = spans.filter(span => /^[●○▲▼]/.test(span.text)).map(span => span.color)

      expect(plain(spans)).toBe(expected)
      expect(marks).toEqual([...colors])
    })
  }

  test('window blocks sit three spaces apart', () => {
    expect(plain(compact(WARM))).toContain('⧗ 1h44   7d')
  })

  test('the run-out time stays plain text', () => {
    expect(compact(WARM).filter(span => span.text.includes('⧗')).map(span => span.color)).toEqual([undefined, undefined])
  })

  test('no reading yet', () => {
    expect(plain(compact({ ...SOLO, reading: null }))).toBe('○○○○')
  })
})

describe('full', () => {
  for (const [name, band, expected] of [
    [
      'both windows',
      WARM,
      [
        'context                   │            5h               7d',
        'now    52%                │ now        61%              44%',
        'level  warm <65%          │ pace       +12%             +39%',
        '                          │ level      ok <20%          warm <50%',
        '                          │ out        1h44             2d 19h',
      ],
    ],
    ['no subscription', SOLO, ['context', 'now    52%', 'level  warm <65%']],
  ] as const) {
    test(name, () => {
      expect(full(band).map(plain)).toEqual([...expected])
    })
  }

  test('the separator sits in one column on every row', () => {
    const columns = full(WARM).map(row => plain(row).indexOf('│'))

    expect(new Set(columns).size).toBe(1)
  })

  test('the level cell takes its level color', () => {
    const level = full(WARM)[2]?.find(span => span.text.startsWith('warm'))

    expect(level?.color).toBe('warning')
  })

  test('a burst marks the cells that burst', () => {
    expect(full(BURST).map(plain).slice(1, 3)).toEqual([
      `now    52% ${FIRE}              │ now        61%              44%`,
      `level  warm <65%          │ pace       +12% ${FIRE}           +39%`,
    ])
  })

  test('the separator sits in one column with a burst on', () => {
    const columns = full(BURST).map(row => [...plain(row)].indexOf('│'))

    expect(new Set(columns).size).toBe(1)
  })
})

describe('burst in the compact row', () => {
  for (const [name, band, expected] of [
    ['no burst', WARM, undefined],
    ['a 5h burst', { ...BURST, latches: { five_hour: { isOn: true, belowSince: null, told: null } } }, FIRE],
    ['a context burst', { ...BURST, latches: { context: { isOn: true, belowSince: null, told: null } } }, FIRE],
    ['a burst gone out', { ...BURST, latches: { context: { isOn: false, belowSince: null, told: null } } }, undefined],
    ['a custom symbol', { ...BURST, config: ladders({ burst_symbol: '!!' }) }, '!!'],
  ] as const) {
    test(name, () => {
      const last = compact(band).at(-1)

      expect(last?.text.trim() === expected ? last?.color : undefined).toBe(expected === undefined ? undefined : 'error')
      expect(plain(compact(band)).endsWith(`   ${expected ?? ''}`)).toBe(expected !== undefined)
    })
  }
})

const implementer = (id: string, label: string, left: number, extra: Partial<Implementer> = {}): Implementer => ({
  id,
  label,
  began: 165_000,
  context: 150_000,
  lastAt: NOW + left - 5 * MIN,
  ttlMs: 5 * MIN,
  reportedAt: NOW - MIN,
  calledAt: 0,
  ...extra,
})

const CALM_ROW = '●○○○  │  5h ▼8%   7d ▲4% ⧗ 3d5h'

describe('the resume segment in the compact row', () => {
  for (const row of [
    {
      name: '[Success] When: the newest idle implementer has 3m12 left under began ; Should: end the row with ⟲ <4m in the ok color',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', 192_000) } },
      expected: `${CALM_ROW}   ⟲ <4m`,
      color: 'inactive',
    },
    {
      name: '[Success] When: the newest idle implementer has 3m00 left ; Should: still show ⟲ <4m',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', 180_000) } },
      expected: `${CALM_ROW}   ⟲ <4m`,
      color: 'inactive',
    },
    {
      name: '[Success] When: the newest idle implementer is past began ; Should: draw the segment in warning',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', 192_000, { context: 170_000 }) } },
      expected: `${CALM_ROW}   ⟲ <4m`,
      color: 'warning',
    },
    {
      name: '[Success] When: the newest idle implementer is exactly at began ; Should: draw the segment in the ok color',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', 192_000, { context: 165_000 }) } },
      expected: `${CALM_ROW}   ⟲ <4m`,
      color: 'inactive',
    },
    {
      name: '[Success] When: every cache is cold ; Should: draw the row of today',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', -MIN), b: implementer('b', 'impl-p2', 0, { reportedAt: NOW - 2 * MIN }) } },
      expected: CALM_ROW,
      color: undefined,
    },
    {
      name: '[Success] When: the newest idle implementer is cold and an older one warm ; Should: draw no segment',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', -MIN), b: implementer('b', 'impl-p2', 192_000, { reportedAt: NOW - 2 * MIN }) } },
      expected: CALM_ROW,
      color: undefined,
    },
    {
      name: '[Success] When: the newest reported implementer called a tool since its report ; Should: follow the newest idle one',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', 192_000, { calledAt: NOW }), b: implementer('b', 'impl-p2', MIN, { reportedAt: NOW - 2 * MIN }) } },
      expected: `${CALM_ROW}   ⟲ <2m`,
      color: 'inactive',
    },
    {
      name: '[Success] When: the implementer called a tool in the same millisecond as its report ; Should: count it idle',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', 192_000, { calledAt: NOW - MIN }) } },
      expected: `${CALM_ROW}   ⟲ <4m`,
      color: 'inactive',
    },
    {
      name: '[Success] When: the only implementer never reported ; Should: draw the row of today',
      band: { ...CALM, implementers: { a: implementer('a', 'fix-r3', 192_000, { reportedAt: 0 }) } },
      expected: CALM_ROW,
      color: undefined,
    },
    {
      name: '[Success] When: no implementer is recorded ; Should: draw the row of today',
      band: CALM,
      expected: CALM_ROW,
      color: undefined,
    },
    {
      name: '[Success] When: agents_note is off ; Should: draw the row of today',
      band: { ...CALM, config: ladders({ agents_note: false }), implementers: { a: implementer('a', 'fix-r3', 192_000) } },
      expected: CALM_ROW,
      color: undefined,
    },
    {
      name: '[Success] When: a burst is on ; Should: put the segment before the burst symbol',
      band: { ...BURST, implementers: { a: implementer('a', 'fix-r3', 192_000) } },
      expected: `●●○○  │  5h ▲12% ⧗ 1h44   7d ▲39% ⧗ 2d19h   ⟲ <4m   ${FIRE}`,
      color: 'inactive',
    },
  ] satisfies { name: string; band: BandInput; expected: string; color: Color | undefined }[]) {
    test(row.name, () => {
      const spans = compact(row.band)

      expect(plain(spans)).toBe(row.expected)
      expect(spans.find(span => span.text.includes('⟲'))?.color).toBe(row.color)
    })
  }
})

const WARM_FULL = [
  'context                   │            5h               7d',
  'now    52%                │ now        61%              44%',
  'level  warm <65%          │ pace       +12%             +39%',
  '                          │ level      ok <20%          warm <50%',
  '                          │ out        1h44             2d 19h',
]

const AGENTS_HEAD = 'agents          context   began at   cache'

describe('the implementers block in the full view', () => {
  for (const row of [
    {
      name: '[Success] When: one warm and one cold idle implementer ; Should: end with a blank row and the block',
      band: { ...WARM, implementers: { a: implementer('a', 'fix-r3', 192_000), b: implementer('b', 'impl-p2', -MIN, { context: 260_000, reportedAt: NOW - 2 * MIN }) } },
      expected: [...WARM_FULL, ' ', AGENTS_HEAD, 'fix-r3          150k      165k       warm <4m', 'impl-p2         260k      165k       cold'],
    },
    {
      name: '[Success] When: four idle implementers ; Should: list the three most recently reported',
      band: {
        ...WARM,
        implementers: {
          a: implementer('a', 'first', 192_000, { reportedAt: NOW - 4 * MIN }),
          b: implementer('b', 'second', 192_000, { reportedAt: NOW - MIN }),
          c: implementer('c', 'third', 192_000, { reportedAt: NOW - 3 * MIN }),
          d: implementer('d', 'fourth', 192_000, { reportedAt: NOW - 2 * MIN }),
        },
      },
      expected: [
        ...WARM_FULL,
        ' ',
        AGENTS_HEAD,
        'second          150k      165k       warm <4m',
        'fourth          150k      165k       warm <4m',
        'third           150k      165k       warm <4m',
      ],
    },
    {
      name: '[Success] When: one implementer works again and one is idle ; Should: list the idle one only',
      band: { ...WARM, implementers: { a: implementer('a', 'busy', 192_000, { calledAt: NOW }), b: implementer('b', 'idle', 192_000, { reportedAt: NOW - 2 * MIN }) } },
      expected: [...WARM_FULL, ' ', AGENTS_HEAD, 'idle            150k      165k       warm <4m'],
    },
    {
      name: '[Success] When: the only implementer works again ; Should: draw the full view of today',
      band: { ...WARM, implementers: { a: implementer('a', 'busy', 192_000, { calledAt: NOW }) } },
      expected: WARM_FULL,
    },
    {
      name: '[Success] When: no implementer is recorded ; Should: draw the full view of today',
      band: WARM,
      expected: WARM_FULL,
    },
    {
      name: '[Success] When: agents_note is off ; Should: draw the full view of today',
      band: { ...WARM, config: ladders({ agents_note: false }), implementers: { a: implementer('a', 'fix-r3', 192_000) } },
      expected: WARM_FULL,
    },
    {
      name: '[Success] When: no rate-limit window and an idle implementer ; Should: end the context block with the implementers block',
      band: { ...SOLO, implementers: { a: implementer('a', 'fix-r3', 192_000) } },
      expected: ['context', 'now    52%', 'level  warm <65%', ' ', AGENTS_HEAD, 'fix-r3          150k      165k       warm <4m'],
    },
  ] satisfies { name: string; band: BandInput; expected: string[] }[]) {
    test(row.name, () => {
      expect(full(row.band).map(plain)).toEqual(row.expected)
    })
  }
})
