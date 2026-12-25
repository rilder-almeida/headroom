import { describe, expect, test } from 'claude-code/testing'

import { duration, historyRate, projectionOf } from './forecast'
import { ladders } from './config'
import type { HistoryEntry } from './state'

const T = ladders({}).tuning

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 25, 12)
const at = (ms: number) => new Date(NOW + ms).toISOString()

describe('duration', () => {
  for (const [ms, expected] of [
    [48 * MIN, '48m'],
    [104 * MIN, '1h44'],
    [65 * MIN, '1h05'],
    [50 * HOUR, '2d 2h'],
    [24 * HOUR, '1d 0h'],
  ] as const) {
    test(expected, () => {
      expect(duration(ms)).toBe(expected)
    })
  }
})

const five = (used: number, left: number): { kind: string; percentUsed: number; resetsAt: string } => ({
  kind: 'five_hour',
  percentUsed: used,
  resetsAt: at(left),
})
const entry = (final: number): HistoryEntry => ({ resetsAt: at(-HOUR), final })
const steady = [17, 17, 17, 17].map(entry)

describe('historyRate', () => {
  for (const { name, history, expected } of [
    {
      name: '[Success] When: four entries of 10, 20, 30 and 40 ; Should: give their median over the window length',
      history: [10, 20, 30, 40].map(entry),
      expected: 25 / (5 * HOUR),
    },
    {
      name: '[Success] When: one entry ; Should: give its own rate',
      history: [30].map(entry),
      expected: 30 / (5 * HOUR),
    },
    {
      name: '[Success] When: six entries ; Should: use the newest four',
      history: [90, 80, 10, 20, 30, 40].map(entry),
      expected: 25 / (5 * HOUR),
    },
    {
      name: '[Success] When: three entries ; Should: give the median of the three',
      history: [10, 50, 30].map(entry),
      expected: 30 / (5 * HOUR),
    },
    { name: '[Success] When: no entry ; Should: give no rate', history: [], expected: null },
  ] as const) {
    test(name, () => {
      const got = historyRate(history, 5 * HOUR)

      if (expected === null) {
        expect(got).toBeNull()
      } else {
        expect(Math.abs((got ?? NaN) / expected - 1)).toBeLessThan(1e-9)
      }
    })
  }
})

describe('projectionOf', () => {
  for (const { name, used, left, history, burstRate, warmup, rate, atReset, outAfter } of [
    {
      name: '[Success] When: the first worked case, 50% used with 2h left ; Should: blend the history rate and project 74.49',
      used: 50, left: 2 * HOUR, history: steady, burstRate: null, warmup: T.warmup,
      rate: 55.1 / (4.5 * HOUR), atReset: 74.49, outAfter: null,
    },
    {
      name: '[Success] When: the second worked case, 20% used with 3h left ; Should: blend the history rate and project 41.51',
      used: 20, left: 3 * HOUR, history: steady, burstRate: null, warmup: T.warmup,
      rate: 25.1 / (3.5 * HOUR), atReset: 41.51, outAfter: null,
    },
    {
      name: '[Success] When: the third worked case, a burst rate above the blend ; Should: take the burst rate and run out before the reset',
      used: 20, left: 3 * HOUR, history: steady, burstRate: 45 / HOUR, warmup: T.warmup,
      rate: 45 / HOUR, atReset: 155, outAfter: (80 / 45) * HOUR,
    },
    {
      name: '[Success] When: a burst rate below the blend ; Should: keep the blend',
      used: 50, left: 2 * HOUR, history: steady, burstRate: 5 / HOUR, warmup: T.warmup,
      rate: 55.1 / (4.5 * HOUR), atReset: 74.49, outAfter: null,
    },
    {
      name: '[Success] When: no history ; Should: blend toward the window own average',
      used: 50, left: 2 * HOUR, history: [], burstRate: null, warmup: T.warmup,
      rate: 50 / (3 * HOUR), atReset: 83.33, outAfter: null,
    },
    {
      name: '[Success] When: 100% used ; Should: run out now',
      used: 100, left: 2 * HOUR, history: steady, burstRate: null, warmup: T.warmup,
      rate: 105.1 / (4.5 * HOUR), atReset: 146.71, outAfter: 0,
    },
    {
      name: '[Success] When: usage is past 100% ; Should: run out now',
      used: 104, left: 2 * HOUR, history: steady, burstRate: null, warmup: T.warmup,
      rate: 109.1 / (4.5 * HOUR), atReset: 152.49, outAfter: 0,
    },
    {
      name: '[Success] When: nothing is spent and no history exists ; Should: project no rate and no run-out',
      used: 0, left: 2.5 * HOUR, history: [], burstRate: null, warmup: T.warmup,
      rate: 0, atReset: 0, outAfter: null,
    },
    {
      name: '[Success] When: 20 minutes into the window with history ; Should: project inside the warm-up',
      used: 5, left: 5 * HOUR - 20 * MIN, history: steady, burstRate: null, warmup: T.warmup,
      rate: 10.1 / (11 / 6 * HOUR), atReset: 30.71, outAfter: null,
    },
  ] as const) {
    test(name, () => {
      const got = projectionOf(five(used, left), NOW, history, burstRate, { ...T, warmup })

      expect(Math.abs((got?.rate ?? NaN) - rate) * HOUR).toBeLessThan(1e-9)
      expect(Math.abs((got?.atReset ?? NaN) - atReset)).toBeLessThan(0.01)

      if (outAfter === null) {
        expect(got?.outIn).toBeNull()
      } else {
        expect(Math.abs((got?.outIn ?? NaN) - outAfter)).toBeLessThan(1000)
      }
    })
  }

  for (const { name, limit, history, warmup } of [
    {
      name: '[Fail] When: 20 minutes into the window with no history ; Should: give no projection',
      limit: five(5, 5 * HOUR - 20 * MIN), history: [], warmup: T.warmup,
    },
    {
      name: '[Fail] When: no warm-up and the very start of the window with no history ; Should: give no projection, not NaN',
      limit: five(0, 5 * HOUR), history: [], warmup: 0,
    },
    {
      name: '[Fail] When: the reset has passed ; Should: give no projection',
      limit: five(50, -MIN), history: steady, warmup: T.warmup,
    },
    {
      name: '[Fail] When: the reset is more than a window away ; Should: give no projection',
      limit: five(50, 6 * HOUR), history: steady, warmup: T.warmup,
    },
    {
      name: '[Fail] When: the window kind is unknown ; Should: give no projection',
      limit: { kind: 'spend_limit', percentUsed: 50, resetsAt: at(2 * HOUR) }, history: steady, warmup: T.warmup,
    },
    {
      name: '[Fail] When: the reset time is missing ; Should: give no projection',
      limit: { kind: 'five_hour', percentUsed: 50 }, history: steady, warmup: T.warmup,
    },
    {
      name: '[Fail] When: the reset time is unreadable ; Should: give no projection',
      limit: { kind: 'five_hour', percentUsed: 50, resetsAt: 'soon' }, history: steady, warmup: T.warmup,
    },
  ] as const) {
    test(name, () => {
      expect(projectionOf(limit, NOW, history, null, { ...T, warmup })).toBeNull()
    })
  }
})
