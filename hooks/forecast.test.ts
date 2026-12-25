import { describe, expect, test } from 'claude-code/testing'

import { duration, historyRate, isForecast, outIn, projectionOf, step } from './forecast'
import type { Forecast } from './forecast'
import { ladders } from './config'
import type { HistoryEntry } from './state'

const T = ladders({}).tuning

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 25, 12)
const at = (ms: number) => new Date(NOW + ms).toISOString()

const R7 = at(84 * HOUR)
const r0 = 0.5 / HOUR
const prev7: Forecast = { at: NOW - 24 * HOUR, used: 20, resetsAt: R7, rate: r0 }
const seed5 = 61 / (163 * MIN)

describe('step', () => {
  for (const [name, prev, limit, now, expected] of [
    ['seeds on the first reading', undefined, { kind: 'five_hour', percentUsed: 61, resetsAt: at(137 * MIN) }, NOW, seed5],
    ['keeps a steady rate', prev7, { kind: 'seven_day', percentUsed: 20 + r0 * 24 * HOUR, resetsAt: R7 }, NOW, r0],
    ['weighs one half-life as half', prev7, { kind: 'seven_day', percentUsed: 20 + 2 * r0 * 24 * HOUR, resetsAt: R7 }, NOW, 1.5 * r0],
    ['keeps a reset 4:59 apart', prev7, { kind: 'seven_day', percentUsed: 20 + 2 * r0 * 24 * HOUR, resetsAt: at(84 * HOUR + 299_000) }, NOW, 1.5 * r0],
    ['reseeds on a reset 5:01 apart', prev7, { kind: 'seven_day', percentUsed: 44, resetsAt: at(84 * HOUR + 301_000) }, NOW, 44 / (84 * HOUR - 301_000)],
    ['ignores reset jitter', prev7, { kind: 'seven_day', percentUsed: 20 + 2 * r0 * 24 * HOUR, resetsAt: at(84 * HOUR + 30_000) }, NOW, 1.5 * r0],
    ['reseeds on a new reset', prev7, { kind: 'seven_day', percentUsed: 44, resetsAt: at(86 * HOUR) }, NOW, 44 / (82 * HOUR)],
    ['reseeds when usage drops', prev7, { kind: 'seven_day', percentUsed: 10, resetsAt: R7 }, NOW, 10 / (84 * HOUR)],
  ] as const) {
    test(name, () => {
      const got = step(prev, limit, now, T)

      expect(Math.abs((got?.rate ?? NaN) / expected - 1)).toBeLessThan(1e-9)
      expect(got).toMatchObject({ at: now, used: limit.percentUsed, resetsAt: limit.resetsAt })
    })
  }

  for (const [name, prev, limit, now, expected] of [
    ['no time passed', prev7, { kind: 'seven_day', percentUsed: 30, resetsAt: R7 }, prev7.at, prev7],
    ['the clock went back', prev7, { kind: 'seven_day', percentUsed: 30, resetsAt: R7 }, prev7.at - HOUR, prev7],
    ['first 10% of the window', undefined, { kind: 'five_hour', percentUsed: 5, resetsAt: at(4.6 * HOUR) }, NOW, undefined],
    ['an unknown window', undefined, { kind: 'spend_limit', percentUsed: 50, resetsAt: at(HOUR) }, NOW, undefined],
    ['no reset time', undefined, { kind: 'five_hour', percentUsed: 50 }, NOW, undefined],
  ] as const) {
    test(name, () => {
      expect(step(prev, limit, now, T)).toEqual(expected)
    })
  }
})

describe('outIn', () => {
  const limit = { kind: 'five_hour', percentUsed: 61, resetsAt: at(137 * MIN) }
  const state = (rate: number): Forecast => ({ at: NOW, used: 61, resetsAt: limit.resetsAt, rate })

  for (const [name, forecast, used, expected] of [
    ['runs out before the reset', state(22.4 / HOUR), 61, (39 / 22.4) * HOUR],
    ['no spend', state(0), 61, null],
    ['runs out after the reset', state(5 / HOUR), 61, null],
    ['no forecast', undefined, 61, null],
    ['usage past 100%', state(1 / HOUR), 104, 0],
  ] as const) {
    test(name, () => {
      const got = outIn(forecast, { ...limit, percentUsed: used }, NOW)

      if (expected === null) {
        expect(got).toBeNull()
      } else {
        expect(Math.abs((got ?? 0) - expected)).toBeLessThan(1000)
      }
    })
  }
})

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

describe('isForecast', () => {
  for (const [name, value, expected] of [
    ['a forecast', { at: 1, used: 2, resetsAt: 'x', rate: 3 }, true],
    ['no rate', { at: 1, used: 2, resetsAt: 'x' }, false],
    ['null', null, false],
    ['a string', 'x', false],
  ] as const) {
    test(name, () => {
      expect(isForecast(value)).toBe(expected)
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
      name: '[Success] When: 20 minutes into the window with history ; Should: project inside the warm-up',
      used: 5, left: 5 * HOUR - 20 * MIN, history: steady, burstRate: null, warmup: T.warmup,
      rate: 10.1 / (11 / 6 * HOUR), atReset: 30.71, outAfter: null,
    },
  ] as const) {
    test(name, () => {
      const got = projectionOf(five(used, left), NOW, history, burstRate, { ...T, warmup })

      expect(Math.abs((got?.rate ?? NaN) / rate - 1)).toBeLessThan(1e-9)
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
