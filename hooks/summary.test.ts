import { describe, expect, test } from 'claude-code/testing'

import { readingsOf } from './band'
import type { BandInput, Readings } from './band'
import { ladders } from './config'
import { clockAt, summary } from './summary'
import type { Latches, Reading, Samples } from '../types'

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 25, 12)
const at = (ms: number) => new Date(NOW + ms).toISOString()

const band = (
  context: number | undefined,
  rateLimits: Reading['rateLimits'],
  trail: number[] = [],
  samples: Samples = {},
  latches: Latches = {},
  history: BandInput['history'] = {},
): BandInput => ({ reading: { context, rateLimits }, history, samples, trail, latches, held: {}, implementers: {}, config: ladders({}), now: NOW, offset: () => 0 })

const LIT = { isOn: true, belowSince: null, litAt: NOW - 5 * MIN, told: null }

const TIGHT_5H = { kind: 'five_hour', percentUsed: 61, resetsAt: at(137 * MIN) }
const TIGHT_7D = { kind: 'seven_day', percentUsed: 44, resetsAt: at(114.82 * HOUR) }
const CALM_5H = { kind: 'five_hour', percentUsed: 46, resetsAt: at(2.5 * HOUR) }
const CALM_7D = { kind: 'seven_day', percentUsed: 52, resetsAt: at(84 * HOUR) }
const SPIKE: Samples = {
  five_hour: {
    resetsAt: TIGHT_5H.resetsAt,
    samples: [
      { at: NOW - 20 * MIN, used: 41 },
      { at: NOW, used: 61 },
    ],
  },
}

describe('summary', () => {
  test('[Success] When: the summary is written ; Should: describe the context and each known window', () => {
    for (const row of [
      {
        name: '[Success] When: one window lasts and one runs out ; Should: say which lasts and which runs out',
        input: band(31, [CALM_5H, CALM_7D]),
        expected: 'Context is ok at 31%. The 5h window is ok at -15% pace and lasts to its reset at 14:30. The 7d window is ok at +8% pace and runs out 6h27 before its reset, on Saturday at 17:32.',
      },
      {
        name: '[Success] When: both windows run out early ; Should: name the tighter limit',
        input: band(52, [TIGHT_5H, TIGHT_7D]),
        expected: 'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 13:44. The 7d window is hot at +70% pace and runs out 1d 23h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.',
      },
      {
        name: '[Success] When: a 5h burst and a context burst are on ; Should: report the rise and the burst rate',
        input: band(52, [TIGHT_5H, TIGHT_7D], [41, 52], SPIKE, { context: LIT, five_hour: LIT }),
        expected: 'Context is warm at 52%, up 11% in the last 1 tool call. The 5h window is over at +251% pace and runs out 1h38 before its reset, at 12:39. The last 20 minutes burned 60% per hour, enough to empty it by 12:39. The 7d window is hot at +70% pace and runs out 1d 23h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.',
      },
      {
        name: '[Success] When: a burst would not empty the window ; Should: report the rate without a run-out',
        input: band(31, [{ kind: 'five_hour', percentUsed: 46, resetsAt: at(30 * MIN) }], [], {
          five_hour: { resetsAt: at(30 * MIN), samples: [{ at: NOW - 20 * MIN, used: 26 }, { at: NOW, used: 46 }] },
        }, { five_hour: LIT }),
        expected: 'Context is ok at 31%. The 5h window is ok at -44% pace and lasts to its reset at 12:30. The last 20 minutes burned 60% per hour.',
      },
      {
        name: '[Success] When: the windows come in reverse order ; Should: describe 5h before 7d',
        input: band(52, [TIGHT_7D, TIGHT_5H]),
        expected: 'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 13:44. The 7d window is hot at +70% pace and runs out 1d 23h before its reset, on Saturday at 07:41, so 5h is the tighter limit now.',
      },
      {
        name: '[Success] When: a window has history ; Should: say its pace from the projection',
        input: band(10, [{ kind: 'five_hour', percentUsed: 50, resetsAt: at(2 * HOUR) }], [], {}, {}, {
          five_hour: [17, 17, 17, 17].map(final => ({ resetsAt: at(-HOUR), final })),
        }),
        expected: 'Context is ok at 10%. The 5h window is ok at -51% pace and lasts to its reset at 14:00.',
      },
      {
        name: '[Success] When: there is no subscription ; Should: describe the context only',
        input: band(52, []),
        expected: 'Context is warm at 52%.',
      },
      {
        name: '[Success] When: the context is unknown ; Should: describe the windows only',
        input: band(undefined, [CALM_5H]),
        expected: 'The 5h window is ok at -15% pace and lasts to its reset at 14:30.',
      },
      {
        name: '[Success] When: a window is young ; Should: leave it out',
        input: band(10, [{ kind: 'five_hour', percentUsed: 3, resetsAt: at(4.8 * HOUR) }]),
        expected: 'Context is ok at 10%.',
      },
      {
        name: '[Success] When: a window spends at an even pace ; Should: print the pace without a sign',
        input: band(10, [{ kind: 'five_hour', percentUsed: 50, resetsAt: at(2.5 * HOUR) }]),
        expected: 'Context is ok at 10%. The 5h window is ok at 0% pace and lasts to its reset at 14:30.',
      },
      {
        name: '[Success] When: a window kind is unknown ; Should: leave it out',
        input: band(10, [{ kind: 'spend_limit', percentUsed: 30, resetsAt: at(HOUR) }]),
        expected: 'Context is ok at 10%.',
      },
      {
        name: '[Success] When: the offset is west of UTC ; Should: print local clock times',
        input: { ...band(52, [TIGHT_5H]), offset: () => 180 },
        expected: 'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 10:44.',
      },
    ] satisfies { name: string; input: BandInput; expected: string }[]) {
      expect(summary(readingsOf(row.input)), row.name).toBe(row.expected)
    }
  })

  test('[Success] When: a context burst is lit while its rise eased ; Should: report the growth or none', () => {
    for (const row of [
      {
        name: '[Success] When: the trail rose by 1 ; Should: report up 1% in the last 1 tool call',
        input: band(45, [], [44, 45], {}, { context: LIT }),
        expected: 'Context is warm at 45%, up 1% in the last 1 tool call.',
      },
      {
        name: '[Success] When: the trail fell by 1 ; Should: report no growth',
        input: band(45, [], [46, 45], {}, { context: LIT }),
        expected: 'Context is warm at 45%.',
      },
      {
        name: '[Success] When: the trail holds one figure ; Should: report no growth',
        input: band(45, [], [45], {}, { context: LIT }),
        expected: 'Context is warm at 45%.',
      },
    ] satisfies { name: string; input: BandInput; expected: string }[]) {
      expect(summary(readingsOf(row.input)), row.name).toBe(row.expected)
    }
  })

  test('[Success] When: a spike has its latch out ; Should: not report the burst', () => {
    const spike = band(52, [TIGHT_5H], [41, 52], SPIKE)

    expect(summary(readingsOf(spike))).toBe(
      'Context is warm at 52%. The 5h window is warm at +31% pace and runs out 32m before its reset, at 13:44.',
    )
  })

  test('[Success] When: a window kind is unknown but carries a pace ; Should: leave it out', () => {
    const limit = { kind: 'spend_limit', percentUsed: 30, resetsAt: at(HOUR) }
    const readings: Readings = {
      now: NOW,
      offset: () => 0,
      context: { figure: null, isBurst: false, rise: null },
      windows: [{ limit, label: 'spend_limit', isKnown: false, isReset: false, projection: null, pace: { value: 12, level: 'ok', range: '<20%', reset: NOW + HOUR }, out: null, isBurst: false, burst: null }],
    }

    expect(summary(readings)).toBe('')
  })

  test('[Success] When: there is no reading yet ; Should: give an empty summary', () => {
    const none = { ...band(10, []), reading: null }

    expect(summary(readingsOf(none))).toBe('')
  })

  test('[Success] When: a context burst spans several calls ; Should: count them', () => {
    const several = band(45, [], [30, 33, 36, 39, 42, 45], {}, { context: LIT })

    expect(summary(readingsOf(several))).toBe('Context is warm at 45%, up 15% in the last 5 tool calls.')
  })
})

describe('clockAt', () => {
  test('[Success] When: a time is formatted ; Should: give the clock or the weekday and clock', () => {
    for (const row of [
      { name: '[Success] When: a time today ; Should: give HH:MM', ms: NOW + 95 * MIN, offset: 0, expected: '13:35' },
      { name: '[Success] When: a time on another day ; Should: give the weekday and HH:MM', ms: NOW + 26 * HOUR, offset: 0, expected: 'Thursday at 14:00' },
      { name: '[Success] When: an offset west of UTC ; Should: give the local time', ms: NOW, offset: 180, expected: '09:00' },
    ]) {
      expect(clockAt(row.ms, NOW, () => row.offset), row.name).toBe(row.expected)
    }
  })
})
