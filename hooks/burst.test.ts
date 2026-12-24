import { describe, expect, test } from 'claude-code/testing'

import { DARK, contextRise, contextRule, follow, isKept, isSamples, latch, record, span, usageRate, usageRule } from './burst'
import type { Latch, Rule } from './burst'
import type { Trail } from './burst'
import { ladders } from './config'

const T = ladders({}).tuning

const MIN = 60_000
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 25, 12)
const at = (ms: number) => new Date(NOW + ms).toISOString()
const R5 = at(2 * HOUR)
const R7 = at(60 * HOUR)

const trail = (resetsAt: string, points: [number, number][]): Trail => ({
  resetsAt,
  samples: points.map(([ago, used]) => ({ at: NOW - ago, used })),
})

describe('record', () => {
  for (const [name, prev, limit, expected] of [
    ['[Success] When: no trail exists yet ; Should: start one', undefined, { kind: 'five_hour', percentUsed: 30, resetsAt: R5 }, trail(R5, [[0, 30]])],
    ['[Success] When: the reading is a new value ; Should: append it', trail(R5, [[10 * MIN, 20]]), { kind: 'five_hour', percentUsed: 30, resetsAt: R5 }, trail(R5, [[10 * MIN, 20], [0, 30]])],
    ['[Success] When: a trail of five samples at one value gets the same value ; Should: shrink to the first and the newest', trail(R5, [[8 * MIN, 30], [6 * MIN, 30], [4 * MIN, 30], [2 * MIN, 30], [MIN, 30]]), { kind: 'five_hour', percentUsed: 30, resetsAt: R5 }, trail(R5, [[8 * MIN, 30], [0, 30]])],
    ['[Success] When: samples are older than the lookback ; Should: keep only the newest of them', trail(R5, [[40 * MIN, 10], [30 * MIN, 12], [5 * MIN, 14]]), { kind: 'five_hour', percentUsed: 14, resetsAt: R5 }, trail(R5, [[30 * MIN, 12], [5 * MIN, 14], [0, 14]])],
    ['[Success] When: the 7d lookback has an older sample ; Should: keep the newest of the older ones', trail(R7, [[5 * HOUR, 8], [4 * HOUR, 10], [2 * HOUR, 12]]), { kind: 'seven_day', percentUsed: 14, resetsAt: R7 }, trail(R7, [[4 * HOUR, 10], [2 * HOUR, 12], [0, 14]])],
    ['[Success] When: a sample stands exactly at the lookback start ; Should: keep the newest older sample too', trail(R5, [[30 * MIN, 10], [20 * MIN, 12]]), { kind: 'five_hour', percentUsed: 14, resetsAt: R5 }, trail(R5, [[30 * MIN, 10], [20 * MIN, 12], [0, 14]])],
    ['[Success] When: the window reset and usage is higher than before ; Should: start over', trail(R5, [[10 * MIN, 20]]), { kind: 'five_hour', percentUsed: 30, resetsAt: at(5 * HOUR) }, trail(at(5 * HOUR), [[0, 30]])],
    ['[Success] When: the window reset ; Should: start over', trail(R5, [[10 * MIN, 20]]), { kind: 'five_hour', percentUsed: 2, resetsAt: at(5 * HOUR) }, trail(at(5 * HOUR), [[0, 2]])],
    ['[Success] When: usage dropped ; Should: start over', trail(R5, [[10 * MIN, 20]]), { kind: 'five_hour', percentUsed: 15, resetsAt: R5 }, trail(R5, [[0, 15]])],
    ['[Success] When: the same instant is written again ; Should: replace the last sample', trail(R5, [[10 * MIN, 20], [0, 25]]), { kind: 'five_hour', percentUsed: 26, resetsAt: R5 }, trail(R5, [[10 * MIN, 20], [0, 26]])],
    ['[Fail] When: the window kind is unknown ; Should: keep nothing', undefined, { kind: 'spend_limit', percentUsed: 30, resetsAt: R5 }, undefined],
    ['[Fail] When: the limit has no reset time ; Should: keep nothing', undefined, { kind: 'five_hour', percentUsed: 30 }, undefined],
  ] as const) {
    test(name, () => {
      expect(record(prev, limit, NOW, T)).toEqual(expected)
    })
  }

  test('[Success] When: the sample at the lookback start repeats the one before it ; Should: keep it and give 2 points over 20 minutes', () => {
    const limit = { kind: 'five_hour', percentUsed: 14, resetsAt: R5 } as const
    const got = record(trail(R5, [[30 * MIN, 12], [25 * MIN, 12]]), limit, NOW, T)

    expect(got).toEqual(trail(R5, [[30 * MIN, 12], [0, 14]]))
    expect(Math.round(usageRate(got, limit, NOW, T)! * HOUR * 1000) / 1000).toBe(6)
  })

  test('[Success] When: a trail of one sample per minute is written again ; Should: keep its rate', () => {
    const limit = { kind: 'five_hour', percentUsed: 14, resetsAt: R5 } as const
    const old = trail(R5, Array.from({ length: 25 }, (_, i): [number, number] => [(25 - i) * MIN, 25 - i > 15 ? 12 : 14]))

    expect(usageRate(record(old, limit, NOW, T), limit, NOW, T)).toBe(usageRate(old, limit, NOW, T))
    expect(usageRate(old, limit, NOW, T)).not.toBeNull()
  })

  test('[Success] When: readings of 30, 30, 31, 31 come in minute by minute ; Should: keep the first 30 and both 31s', () => {
    const trailAt = (min: number, used: number, prev: Trail | undefined) =>
      record(prev, { kind: 'five_hour', percentUsed: used, resetsAt: R5 }, NOW + min * MIN, T)
    const got = [[0, 30], [1, 30], [2, 31], [3, 31]].reduce<Trail | undefined>((prev, [min, used]) => trailAt(min ?? 0, used ?? 0, prev), undefined)

    expect(got?.samples).toEqual([
      { at: NOW, used: 30 },
      { at: NOW + 2 * MIN, used: 31 },
      { at: NOW + 3 * MIN, used: 31 },
    ])
  })
})

describe('usageRate', () => {
  for (const [name, kept, limit, expected] of [
    ['[Success] When: a 5h trail spans the lookback ; Should: give 60% per hour', trail(R5, [[20 * MIN, 20], [0, 40]]), { kind: 'five_hour', percentUsed: 40, resetsAt: R5 }, 60],
    ['[Success] When: a 7d trail spans three hours ; Should: give 2% per hour', trail(R7, [[3 * HOUR, 10], [0, 16]]), { kind: 'seven_day', percentUsed: 16, resetsAt: R7 }, 2],
    ['[Success] When: samples stand before the lookback ; Should: start from the value standing at its start', trail(R5, [[30 * MIN, 10], [5 * MIN, 14], [0, 14]]), { kind: 'five_hour', percentUsed: 14, resetsAt: R5 }, 12],
    ['[Success] When: the trail began inside the lookback ; Should: start from its first sample', trail(R5, [[12 * MIN, 10], [0, 13]]), { kind: 'five_hour', percentUsed: 13, resetsAt: R5 }, 15],
    ['[Success] When: several samples stand before the lookback ; Should: start from the newest of them', trail(R5, [[40 * MIN, 5], [30 * MIN, 10], [5 * MIN, 14], [0, 14]]), { kind: 'five_hour', percentUsed: 14, resetsAt: R5 }, 12],
    ['[Success] When: a sample stands exactly at the lookback start ; Should: start from that sample', trail(R5, [[30 * MIN, 8], [20 * MIN, 10], [0, 14]]), { kind: 'five_hour', percentUsed: 14, resetsAt: R5 }, 12],
    ['[Fail] When: the window kind is unknown ; Should: give no rate', trail(R5, [[20 * MIN, 20], [0, 40]]), { kind: 'spend_limit', percentUsed: 40, resetsAt: R5 }, null],
    ['[Fail] When: the trail began under half the lookback ago ; Should: give no rate', trail(R5, [[8 * MIN, 20], [0, 40]]), { kind: 'five_hour', percentUsed: 40, resetsAt: R5 }, null],
    ['[Fail] When: no trail exists ; Should: give no rate', undefined, { kind: 'five_hour', percentUsed: 40, resetsAt: R5 }, null],
    ['[Fail] When: the trail belongs to another window ; Should: give no rate', trail(R5, [[20 * MIN, 20], [0, 40]]), { kind: 'five_hour', percentUsed: 40, resetsAt: at(5 * HOUR) }, null],
  ] as const) {
    test(name, () => {
      const got = usageRate(kept, limit, NOW, T)

      expect(got === null ? null : Math.round(got * HOUR * 1000) / 1000).toBe(expected)
    })
  }
})

describe('follow', () => {
  for (const [name, prev, percent, expected] of [
    ['the first reading, start the trail', [], 30, [30]],
    ['context grows, append', [30, 33], 36, [30, 33, 36]],
    ['past six readings, keep the last six', [1, 2, 3, 4, 5, 6], 7, [2, 3, 4, 5, 6, 7]],
    ['context dropped, start over', [30, 40], 12, [12]],
    ['no percent, keep the trail', [30], undefined, [30]],
  ] as const) {
    test(name, () => {
      expect(follow(prev, percent, T)).toEqual([...expected])
    })
  }
})

describe('contextRise', () => {
  for (const [name, kept, expected] of [
    ['one jump of 11', [30, 41], 11],
    ['five steps of 3', [30, 33, 36, 39, 42, 45], 15],
    ['a flat trail', [30, 30], 0],
    ['a single reading', [30], null],
    ['no reading', [], null],
  ] as const) {
    test(name, () => {
      expect(contextRise(kept)).toBe(expected)
    })
  }
})

const RULE: Rule = { on: 3, off: 2, settle: 5, pause: 20, isWorse: (value, told) => value >= told * 1.5 }
const ON: Latch = { isOn: true, belowSince: null, litAt: 0, told: { at: 0, value: 3 } }

describe('latch', () => {
  for (const [name, prev, value, at, expected, tell] of [
    ['[Success] When: the value reaches the on bound ; Should: light and tell', DARK, 3, 0, { isOn: true, belowSince: null, litAt: 0, told: { at: 0, value: 3 } }, true],
    ['[Success] When: the value reaches the on bound at 1000 ; Should: record 1000 as the lit time', DARK, 3, 1000, { isOn: true, belowSince: null, litAt: 1000, told: { at: 1000, value: 3 } }, true],
    ['[Success] When: the value is below the on bound ; Should: stay dark', DARK, 2.9, 0, DARK, false],
    ['[Success] When: the value stays above the off bound ; Should: hold, keep the lit time and not tell', ON, 2.5, 6, ON, false],
    ['[Success] When: the value falls below the off bound ; Should: start settling', ON, 1.8, 10, { ...ON, belowSince: 10 }, false],
    ['[Success] When: a dip comes back above the off bound ; Should: reset the settling', { ...ON, belowSince: 10 }, 2.4, 12, ON, false],
    ['[Success] When: the settle time has not passed ; Should: stay on', { ...ON, belowSince: 10 }, 1.5, 14, { ...ON, belowSince: 10 }, false],
    ['[Success] When: the settle time has passed ; Should: go out and clear the lit time', { ...ON, belowSince: 10 }, 1.5, 15, { isOn: false, belowSince: null, litAt: null, told: { at: 0, value: 3 } }, false],
    ['[Success] When: there is no value ; Should: count it as below', ON, null, 10, { ...ON, belowSince: 10 }, false],
    ['[Success] When: it lights again inside the pause ; Should: take the new lit time and stay silent', { ...DARK, told: { at: 0, value: 3 } }, 3.1, 19, { isOn: true, belowSince: null, litAt: 19, told: { at: 0, value: 3 } }, false],
    ['[Success] When: it lights again after the pause ; Should: take the new lit time and tell', { ...DARK, told: { at: 0, value: 3 } }, 3.1, 20, { isOn: true, belowSince: null, litAt: 20, told: { at: 20, value: 3.1 } }, true],
    ['[Success] When: it lights worse inside the pause ; Should: tell', { ...DARK, told: { at: 0, value: 3 } }, 4.5, 5, { isOn: true, belowSince: null, litAt: 5, told: { at: 5, value: 4.5 } }, true],
    ['[Success] When: it got worse while on ; Should: tell and keep the lit time', ON, 4.6, 8, { ...ON, told: { at: 8, value: 4.6 } }, true],
  ] as const) {
    test(name, () => {
      expect(latch(prev, value, at, RULE)).toEqual({ next: expected, tell })
    })
  }
})

describe('rules', () => {
  test('the 5h usage rule in percent per millisecond', () => {
    const rule = usageRule('five_hour', T)

    expect([rule?.on, rule?.off, rule?.settle, rule?.pause].map(one => (one === undefined ? one : Math.round(one * 1e9) / 1e9))).toEqual([
      Math.round(((2 * 100) / (5 * HOUR)) * 1e9) / 1e9,
      Math.round(((1.3 * 100) / (5 * HOUR)) * 1e9) / 1e9,
      5 * MIN,
      20 * MIN,
    ])
    expect(rule?.isWorse(1.5, 1)).toBe(true)
    expect(rule?.isWorse(1.4, 1)).toBe(false)
  })

  test('[Success] When: the 7d usage rule is built from the defaults ; Should: light at 3 and release at 2 times the sustainable rate', () => {
    const rule = usageRule('seven_day', T)

    expect([rule?.on, rule?.off].map(one => (one === undefined ? one : Math.round(one * 1e9) / 1e9))).toEqual([
      Math.round(((3 * 100) / (168 * HOUR)) * 1e9) / 1e9,
      Math.round(((2 * 100) / (168 * HOUR)) * 1e9) / 1e9,
    ])
  })

  test('an unknown window has no rule', () => {
    expect(usageRule('spend_limit', T)).toBeUndefined()
  })

  test('the context rule in points and tool calls', () => {
    const rule = contextRule(T)

    expect([rule.on, rule.off, rule.settle, rule.pause]).toEqual([10, 5, 2, 5])
    expect(rule.isWorse(20, 10)).toBe(true)
    expect(rule.isWorse(19, 10)).toBe(false)
  })
})

describe('isSamples', () => {
  for (const [name, value, expected] of [
    ['a stored trail, accept it', { five_hour: trail(R5, [[0, 30]]) }, true],
    ['nothing stored per window, accept it', {}, true],
    ['a sample is not a number, reject it', { five_hour: { resetsAt: R5, samples: [{ at: 'x', used: 1 }] } }, false],
    ['no reset, reject it', { five_hour: { samples: [] } }, false],
    ['an array, reject it', [], false],
  ] as const) {
    test(name, () => {
      expect(isSamples(value)).toBe(expected)
    })
  }
})

describe('isKept', () => {
  const lit = { isOn: true, belowSince: null, litAt: 5, told: null }

  for (const [name, value, expected] of [
    ['[Success] When: a latch has a lit time ; Should: keep it', { latches: { five_hour: lit }, held: {} }, true],
    ['[Success] When: a latch has a null lit time ; Should: keep it', { latches: { five_hour: { ...lit, litAt: null } }, held: {} }, true],
    ['[Fail] When: a latch has no lit time ; Should: not keep it', { latches: { five_hour: { isOn: true, belowSince: null, told: null } }, held: {} }, false],
    ['[Fail] When: a latch has a text lit time ; Should: not keep it', { latches: { five_hour: { ...lit, litAt: 'x' } }, held: {} }, false],
  ] as const) {
    test(name, () => {
      expect(isKept(value)).toBe(expected)
    })
  }
})

describe('span', () => {
  for (const [ms, expected] of [
    [20 * MIN, '20 minutes'],
    [MIN, '1 minute'],
    [3 * HOUR, '3 hours'],
    [HOUR, '1 hour'],
    [90 * MIN, '90 minutes'],
  ] as const) {
    test(expected, () => {
      expect(span(ms)).toBe(expected)
    })
  }
})

describe('tuned rules', () => {
  const tuned = ladders({ burst_5h_factor: 2, burst_5h_release_factor: 1, burst_context_calls: 2, burst_context_points: 5, burst_context_release_points: 1 }).tuning

  test('a lower factor lights at 2x and releases at 1x', () => {
    const rule = usageRule('five_hour', tuned)

    expect([rule?.on, rule?.off].map(one => Math.round((one ?? 0) * HOUR))).toEqual([40, 20])
  })

  test('fewer calls keep a shorter trail and settle sooner', () => {
    expect(follow([1, 2, 3], 4, tuned)).toEqual([2, 3, 4])
    expect(contextRule(tuned).settle).toBe(1)
  })
})
