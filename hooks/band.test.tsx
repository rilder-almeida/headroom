import type { Color } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { compact, full, plain, readingsOf } from './band'
import type { BandInput } from './band'
import { ladders } from './config'
import { duration } from './forecast'
import type { Implementer, Reading } from '../types'

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 25, 12)
const at = (ms: number) => new Date(NOW + ms).toISOString()

const ZERO = () => 0
const WEST = () => 180

const input = (context: number | undefined, rateLimits: Reading['rateLimits']): BandInput => ({
  reading: { context, rateLimits },
  history: {},
  samples: {},
  trail: [],
  latches: {},
  held: {},
  implementers: {},
  config: ladders({}),
  now: NOW,
  offset: ZERO,
})

const STEADY = [17, 17, 17, 17].map(final => ({ resetsAt: at(-HOUR), final }))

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
  latches: { context: { isOn: true, belowSince: null, litAt: NOW - 5 * MIN, told: null }, five_hour: { isOn: true, belowSince: null, litAt: NOW - 5 * MIN, told: null } },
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
  test('[Success] When: the compact row is drawn ; Should: give its text and the colors of its marks', () => {
    for (const row of [
      {
        name: '[Success] When: a calm session ; Should: draw every mark in the ok color',
        band: CALM,
        expected: '●○○○  │  5h ▼15%   7d ▲8% ⧗ 3d5h',
        colors: ['inactive', 'inactive', 'inactive'],
      },
      {
        name: '[Success] When: the context and 5h are warm and 7d is hot ; Should: color those marks warning and claude',
        band: WARM,
        expected: '●●○○  │  5h ▲31% ⧗ 1h44   7d ▲70% ⧗ 2d19h',
        colors: ['warning', 'warning', 'claude'],
      },
      {
        name: '[Success] When: the context is full and 5h is over ; Should: color the marks error',
        band: TIGHT,
        expected: '●●●●  │  5h ▲326% ⧗ 35m',
        colors: ['error', 'error'],
      },
      {
        name: '[Success] When: there is no subscription ; Should: draw the context marks only',
        band: SOLO,
        expected: '●●○○',
        colors: ['warning'],
      },
      {
        name: '[Success] When: a window kind is unknown ; Should: leave it out of the row',
        band: input(52, [{ kind: 'spend_limit', percentUsed: 30, resetsAt: at(HOUR) }, FIVE]),
        expected: '●●○○  │  5h ▲31% ⧗ 1h44',
        colors: ['warning', 'warning'],
      },
      {
        name: '[Success] When: a window is young ; Should: draw n/a for its pace',
        band: input(52, [{ kind: 'five_hour', percentUsed: 3, resetsAt: at(4.8 * HOUR) }]),
        expected: '●●○○  │  5h n/a',
        colors: ['warning'],
      },
      {
        name: '[Success] When: a window is young and has history ; Should: draw n/a for its pace and its run-out time',
        band: { ...input(52, [{ kind: 'five_hour', percentUsed: 30, resetsAt: at(4.6 * HOUR) }]), history: { five_hour: STEADY } },
        expected: '●●○○  │  5h n/a ⧗ 3h47',
        colors: ['warning'],
      },
    ] satisfies { name: string; band: BandInput; expected: string; colors: string[] }[]) {
      const spans = compact(row.band)
      const marks = spans.filter(span => /^[●○▲▼]/.test(span.text)).map(span => span.color)

      expect(plain(spans), row.name).toBe(row.expected)
      expect(marks, row.name).toEqual(row.colors)
    }
  })

  test('[Success] When: two windows sit side by side ; Should: separate their blocks by three spaces', () => {
    expect(plain(compact(WARM))).toContain('⧗ 1h44   7d')
  })

  test('[Success] When: a window has a run-out time ; Should: leave the run-out time uncolored', () => {
    expect(compact(WARM).filter(span => span.text.includes('⧗')).map(span => span.color)).toEqual([undefined, undefined])
  })

  test('[Success] When: a young window has history ; Should: draw the run-out time with no color and no pace arrow', () => {
    const spans = compact({ ...input(52, [{ kind: 'five_hour', percentUsed: 30, resetsAt: at(4.6 * HOUR) }]), history: { five_hour: STEADY } })

    expect(spans.filter(span => span.text.includes('⧗')).map(span => span.color)).toEqual([undefined])
    expect(plain(spans)).not.toMatch(/[▲▼]/)
  })

  test('[Success] When: there is no reading yet ; Should: draw four empty marks', () => {
    expect(plain(compact({ ...SOLO, reading: null }))).toBe('○○○○')
  })
})

describe('full', () => {
  test('[Success] When: the full view is drawn ; Should: give its rows', () => {
    for (const row of [
      {
        name: '[Success] When: both windows are present ; Should: draw the context and both window columns',
        band: WARM,
        expected: [
          'context                   │            5h               7d',
          'now    52%                │ now        61%              44%',
          'level  warm <65%          │ pace       +31%             +70%',
          '                          │ level      warm <50%        hot <100%',
          '                          │ out        1h44             2d 19h',
        ],
      },
      {
        name: '[Success] When: there is no subscription ; Should: draw the context block only',
        band: SOLO,
        expected: ['context', 'now    52%', 'level  warm <65%'],
      },
      {
        name: '[Success] When: there is no context figure ; Should: draw n/a and the bare level',
        band: input(undefined, []),
        expected: ['context', 'now    n/a', 'level  ok'],
      },
      {
        name: '[Success] When: a window is young ; Should: draw a dot for its level',
        band: input(52, [{ kind: 'five_hour', percentUsed: 3, resetsAt: at(4.8 * HOUR) }]),
        expected: [
          'context                   │            5h',
          'now    52%                │ now        3%',
          'level  warm <65%          │ pace       n/a',
          '                          │ level      ·',
          '                          │ out        ·',
        ],
      },
    ] satisfies { name: string; band: BandInput; expected: string[] }[]) {
      expect(full(row.band).map(plain), row.name).toEqual(row.expected)
    }
  })

  test('[Success] When: the full view is drawn ; Should: put the separator in one column on every row', () => {
    const columns = full(WARM).map(row => plain(row).indexOf('│'))

    expect(new Set(columns).size).toBe(1)
  })

  test('[Success] When: the context level is warm ; Should: color the level cell with the level color', () => {
    const level = full(WARM)[2]?.find(span => span.text.startsWith('warm'))

    expect(level?.color).toBe('warning')
  })

  test('[Success] When: a burst is on ; Should: mark the cells that burst', () => {
    expect(full(BURST).map(plain).slice(1, 3)).toEqual([
      `now    52% ${FIRE}              │ now        61%              44%`,
      `level  warm <65%          │ pace       +269% ${FIRE}          +70%`,
    ])
  })

  test('[Success] When: a burst is on ; Should: keep the separator in one column on every row', () => {
    const columns = full(BURST).map(row => [...plain(row)].indexOf('│'))

    expect(new Set(columns).size).toBe(1)
  })
})

describe('burst in the compact row', () => {
  test('[Success] When: the compact row is drawn ; Should: end with the burst symbol only while a burst is on', () => {
    for (const row of [
      {
        name: '[Success] When: no burst is on ; Should: draw no burst symbol',
        band: WARM,
        expected: undefined,
      },
      {
        name: '[Success] When: the 5h latch is on ; Should: end the row with the burst symbol in error',
        band: { ...BURST, latches: { five_hour: { isOn: true, belowSince: null, litAt: NOW - 5 * MIN, told: null } } },
        expected: FIRE,
      },
      {
        name: '[Success] When: the context latch is on ; Should: end the row with the burst symbol in error',
        band: { ...BURST, latches: { context: { isOn: true, belowSince: null, litAt: NOW - 5 * MIN, told: null } } },
        expected: FIRE,
      },
      {
        name: '[Success] When: a burst has gone out ; Should: draw no burst symbol',
        band: { ...BURST, latches: { context: { isOn: false, belowSince: null, litAt: null, told: null } } },
        expected: undefined,
      },
      {
        name: '[Success] When: burst_symbol is custom ; Should: end the row with that symbol',
        band: { ...BURST, config: ladders({ burst_symbol: '!!' }) },
        expected: '!!',
      },
    ] satisfies { name: string; band: BandInput; expected: string | undefined }[]) {
      const last = compact(row.band).at(-1)

      expect(last?.text.trim() === row.expected ? last?.color : undefined, row.name).toBe(row.expected === undefined ? undefined : 'error')
      expect(plain(compact(row.band)).endsWith(`   ${row.expected ?? ''}`), row.name).toBe(row.expected !== undefined)
    }
  })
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

const CALM_ROW = '●○○○  │  5h ▼15%   7d ▲8% ⧗ 3d5h'

describe('the resume segment in the compact row', () => {
  test('[Success] When: implementers are recorded ; Should: draw the resume segment of the newest warm idle one', () => {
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
        expected: `●●○○  │  5h ▲269% ⧗ 37m   7d ▲70% ⧗ 2d19h   ⟲ <4m   ${FIRE}`,
        color: 'inactive',
      },
    ] satisfies { name: string; band: BandInput; expected: string; color: Color | undefined }[]) {
      const spans = compact(row.band)

      expect(plain(spans), row.name).toBe(row.expected)
      expect(spans.find(span => span.text.includes('⟲'))?.color, row.name).toBe(row.color)
    }
  })
})

const WARM_FULL = [
  'context                   │            5h               7d',
  'now    52%                │ now        61%              44%',
  'level  warm <65%          │ pace       +31%             +70%',
  '                          │ level      warm <50%        hot <100%',
  '                          │ out        1h44             2d 19h',
]

const AGENTS_HEAD = 'agents          context   began at   cache'

describe('the implementers block in the full view', () => {
  test('[Success] When: implementers are recorded ; Should: end the full view with the block of idle ones', () => {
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
      expect(full(row.band).map(plain), row.name).toEqual(row.expected)
    }
  })
})

const LOOKBACK = ladders({}).tuning.lookback
const HOT = { kind: 'five_hour', percentUsed: 81, resetsAt: at(2.5 * HOUR) }
const FIVE = { kind: 'five_hour', percentUsed: 61, resetsAt: at(137 * MIN) }
const CASE_1 = { kind: 'five_hour', percentUsed: 50, resetsAt: at(2 * HOUR) }
const CASE_3 = { kind: 'five_hour', percentUsed: 20, resetsAt: at(3 * HOUR) }
const YOUNG = { kind: 'five_hour', percentUsed: 30, resetsAt: at(4.6 * HOUR) }
const BURST_45: BandInput['samples'] = {
  five_hour: {
    resetsAt: CASE_3.resetsAt,
    samples: [
      { at: NOW - 20 * MIN, used: 5 },
      { at: NOW, used: 20 },
    ],
  },
}

describe('readingsOf', () => {
  test('[Success] When: the band reads its input ; Should: build one reading per window and the context', () => {
    for (const row of [
      {
        name: '[Success] When: a known window mid-way ; Should: give pace, level, range and run-out',
        band: input(52, [FIVE]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 52, level: 'warm', range: '<65%', stage: 1 }, isBurst: false, rise: null },
          windows: [
            {
              limit: FIVE,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 31, level: 'warm', range: '<50%', reset: NOW + 137 * MIN },
              out: expect.any(Number),
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: ['1h44'],
        atResets: [112.27],
      },
      {
        name: '[Success] When: the window kind is unknown ; Should: mark it unknown with its kind as label',
        band: input(10, [{ kind: 'spend_limit', percentUsed: 30, resetsAt: at(HOUR) }]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { kind: 'spend_limit', percentUsed: 30, resetsAt: at(HOUR) },
              label: 'spend_limit',
              isKnown: false,
              isReset: false,
              projection: null,
              pace: null,
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [null],
      },
      {
        name: '[Success] When: an unknown window kind is at 100% used ; Should: give no run-out',
        band: input(10, [{ kind: 'spend_limit', percentUsed: 100, resetsAt: at(HOUR) }]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { kind: 'spend_limit', percentUsed: 100, resetsAt: at(HOUR) },
              label: 'spend_limit',
              isKnown: false,
              isReset: false,
              projection: null,
              pace: null,
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [null],
      },
      {
        name: '[Success] When: the reset is past ; Should: mark it reset',
        band: input(10, [{ kind: 'five_hour', percentUsed: 30, resetsAt: at(-MIN) }]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { kind: 'five_hour', percentUsed: 30, resetsAt: at(-MIN) },
              label: '5h',
              isKnown: true,
              isReset: true,
              projection: null,
              pace: null,
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [null],
      },
      {
        name: '[Success] When: the reset is past and the window is at 100% used ; Should: give no pace and no run-out',
        band: input(10, [{ kind: 'five_hour', percentUsed: 100, resetsAt: at(-MIN) }]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { kind: 'five_hour', percentUsed: 100, resetsAt: at(-MIN) },
              label: '5h',
              isKnown: true,
              isReset: true,
              projection: null,
              pace: null,
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [null],
      },
      {
        name: '[Success] When: the reset is this very instant ; Should: mark it reset',
        band: input(10, [{ kind: 'five_hour', percentUsed: 30, resetsAt: at(0) }]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { kind: 'five_hour', percentUsed: 30, resetsAt: at(0) },
              label: '5h',
              isKnown: true,
              isReset: true,
              projection: null,
              pace: null,
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [null],
      },
      {
        name: '[Success] When: no resetsAt ; Should: give no reset and no pace',
        band: input(10, [{ kind: 'five_hour', percentUsed: 30 }]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { kind: 'five_hour', percentUsed: 30 },
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: null,
              pace: null,
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [null],
      },
      {
        name: '[Success] When: the 5h latch is on with no samples ; Should: mark the window in burst with no rate',
        band: { ...input(52, [FIVE]), latches: BURST.latches },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 52, level: 'warm', range: '<65%', stage: 1 }, isBurst: true, rise: null },
          windows: [
            {
              limit: FIVE,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 31, level: 'warm', range: '<50%', reset: NOW + 137 * MIN },
              out: expect.any(Number),
              isBurst: true,
              burst: null,
            },
          ],
        },
        outs: ['1h44'],
        atResets: [112.27],
      },
      {
        name: '[Success] When: the context latch is on with a one-figure trail ; Should: give no rise',
        band: { ...input(52, [FIVE]), trail: [52], latches: BURST.latches },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 52, level: 'warm', range: '<65%', stage: 1 }, isBurst: true, rise: null },
          windows: [
            {
              limit: FIVE,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 31, level: 'warm', range: '<50%', reset: NOW + 137 * MIN },
              out: expect.any(Number),
              isBurst: true,
              burst: null,
            },
          ],
        },
        outs: ['1h44'],
        atResets: [112.27],
      },
      {
        name: '[Success] When: the offset is west of UTC ; Should: carry that offset',
        band: { ...input(10, [FIVE]), offset: WEST },
        expected: {
          now: NOW,
          offset: WEST,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: FIVE,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 31, level: 'warm', range: '<50%', reset: NOW + 137 * MIN },
              out: expect.any(Number),
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: ['1h44'],
        atResets: [112.27],
      },
      {
        name: '[Success] When: the latches are on with samples and a trail ; Should: give the burst rate and the context rise',
        band: { ...BURST, reading: input(52, [FIVE]).reading },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 52, level: 'warm', range: '<65%', stage: 1 }, isBurst: true, rise: { value: 11, calls: 1 } },
          windows: [
            {
              limit: FIVE,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 269, level: 'over', range: '>100%', reset: NOW + 137 * MIN },
              out: expect.any(Number),
              isBurst: true,
              burst: { rate: 21 / (20 * MIN), lookback: LOOKBACK.five_hour },
            },
          ],
        },
        outs: ['37m'],
        atResets: [204.85],
      },
      {
        name: '[Success] When: the latches are off with samples and a trail ; Should: give no burst rate and no context rise',
        band: { ...BURST, reading: input(52, [FIVE]).reading, latches: {} },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 52, level: 'warm', range: '<65%', stage: 1 }, isBurst: false, rise: null },
          windows: [
            {
              limit: FIVE,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 31, level: 'warm', range: '<50%', reset: NOW + 137 * MIN },
              out: expect.any(Number),
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: ['1h44'],
        atResets: [112.27],
      },
      {
        name: '[Success] When: no history ; Should: project from the window own average and give the run-out 35m from now',
        band: input(10, [HOT]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: HOT,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 326, level: 'over', range: '>100%', reset: NOW + 2.5 * HOUR },
              out: expect.any(Number),
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: ['35m'],
        atResets: [162],
      },
      {
        name: '[Success] When: the first worked case has history ; Should: give pace -51 and a window that lasts to its reset',
        band: { ...input(10, [CASE_1]), history: { five_hour: STEADY } },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: CASE_1,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: -51, level: 'ok', range: '<20%', reset: NOW + 2 * HOUR },
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [74.49],
      },
      {
        name: '[Success] When: the third worked case has history and a lit 5h burst at 45% per hour ; Should: give pace +69 hot and a run-out in 1h46',
        band: { ...input(10, [CASE_3]), history: { five_hour: STEADY }, latches: BURST.latches, samples: BURST_45 },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: true, rise: null },
          windows: [
            {
              limit: CASE_3,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 69, level: 'hot', range: '<100%', reset: NOW + 3 * HOUR },
              out: expect.any(Number),
              isBurst: true,
              burst: { rate: 15 / (20 * MIN), lookback: LOOKBACK.five_hour },
            },
          ],
        },
        outs: ['1h46'],
        atResets: [155],
      },
      {
        name: '[Success] When: a young window has history ; Should: give no pace and a run-out time',
        band: { ...input(10, [YOUNG]), history: { five_hour: STEADY } },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: YOUNG,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: null,
              out: expect.any(Number),
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: ['3h47'],
        atResets: [114.98],
      },
      {
        name: '[Success] When: a young window has no history ; Should: give no pace and no run-out',
        band: input(10, [YOUNG]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: YOUNG,
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: null,
              pace: null,
              out: null,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: [null],
        atResets: [null],
      },
      {
        name: '[Success] When: a young window with no history is at 100% used ; Should: give pace 100, the over level and a run-out of now',
        band: input(10, [{ ...YOUNG, percentUsed: 100 }]),
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { ...YOUNG, percentUsed: 100 },
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: null,
              pace: { value: 100, level: 'over', range: '>100%', reset: NOW + 4.6 * HOUR },
              out: 0,
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: ['0m'],
        atResets: [null],
      },
      {
        name: '[Success] When: a window is at 100% used and pace_over_at is 150 ; Should: give pace 150 and the over level',
        band: { ...input(10, [{ kind: 'five_hour', percentUsed: 100, resetsAt: at(2.5 * HOUR) }]), config: ladders({ pace_over_at: 150 }) },
        expected: {
          now: NOW,
          offset: ZERO,
          context: { figure: { percent: 10, level: 'ok', range: '<45%', stage: 0 }, isBurst: false, rise: null },
          windows: [
            {
              limit: { kind: 'five_hour', percentUsed: 100, resetsAt: at(2.5 * HOUR) },
              label: '5h',
              isKnown: true,
              isReset: false,
              projection: expect.any(Object),
              pace: { value: 150, level: 'over', range: '>150%', reset: NOW + 2.5 * HOUR },
              out: expect.any(Number),
              isBurst: false,
              burst: null,
            },
          ],
        },
        outs: ['0m'],
        atResets: [200],
      },
      {
        name: '[Success] When: no context figure ; Should: give stage -1, no range and no burst even with the context latch on',
        band: { ...input(undefined, []), latches: BURST.latches },
        expected: { now: NOW, offset: ZERO, context: { figure: null, isBurst: false, rise: null }, windows: [] },
        outs: [],
        atResets: [],
      },
    ] satisfies { name: string; band: BandInput; expected: object; outs: (string | null)[]; atResets: (number | null)[] }[]) {
      const readings = readingsOf(row.band)

      expect(readings, row.name).toEqual(row.expected)
      expect(readings.windows.map(one => (one.out === null ? null : duration(one.out))), row.name).toEqual(row.outs)
      expect(
        readings.windows.map(one => (one.projection === null ? null : Math.round(one.projection.atReset * 100) / 100)),
        row.name,
      ).toEqual(row.atResets)
    }
  })
})
