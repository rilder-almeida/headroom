import { describe, expect, test } from 'claude-code/testing'

import { ladders } from './config'
import {
  contextHit,
  effective,
  isKind,
  line,
  paceHit,
  paceOf,
  rangeOf,
  sameGate,
  sameLevels,
  settle,
  stageOf,
  timingOf,
  windowHit,
} from './levels'
import type { Limit } from './levels'
import { projectionOf } from './forecast'

const D = ladders({})
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 23, 12)
const resetIn = (ms: number) => new Date(NOW + ms).toISOString()

describe('contextHit', () => {
  for (const [percent, expected] of [
    [44, null],
    [45, 'warm'],
    [64, 'warm'],
    [65, 'hot'],
    [80, 'full'],
    [undefined, null],
  ] as const) {
    test(`${percent} gives ${expected}`, () => {
      expect(contextHit(percent, D.context, {}, D.tuning)?.level.name ?? null).toBe(expected)
    })
  }
})

const steady = [17, 17, 17, 17].map(final => ({ resetsAt: resetIn(-HOUR), final }))
const projected = (limit: Limit, burstRate: number | null = null, history = steady) =>
  projectionOf(limit, NOW, history, burstRate, D.tuning)

const CASE_1 = { kind: 'five_hour', percentUsed: 50, resetsAt: resetIn(2 * HOUR) }
const CASE_2 = { kind: 'five_hour', percentUsed: 20, resetsAt: resetIn(3 * HOUR) }
const FULL = D.pace.at(-1)?.at ?? NaN

describe('the context margin', () => {
  const wide = ladders({ context_margin: 5 })

  for (const { name, percent, held, expected } of [
    { name: '[Success] When: the fill sits 4 below warm and warm was held ; Should: hold warm', percent: 41, held: 'warm', expected: 'warm' },
    { name: '[Success] When: the fill sits 6 below warm and warm was held ; Should: drop warm', percent: 39, held: 'warm', expected: null },
    { name: '[Success] When: the fill sits 4 below warm and nothing was held ; Should: give no level', percent: 41, held: undefined, expected: null },
  ] as const) {
    test(name, () => {
      expect(contextHit(percent, wide.context, { context: held }, wide.tuning)?.level.name ?? null).toBe(expected)
    })
  }
})

describe('timingOf', () => {
  for (const { name, limit, expected } of [
    {
      name: '[Success] When: the reset sits inside the window ; Should: give its length, what is left and what has elapsed',
      limit: CASE_1,
      expected: { length: 5 * HOUR, left: 2 * HOUR, elapsed: 3 * HOUR },
    },
    {
      name: '[Success] When: the reset is exactly one window away ; Should: give a window with nothing elapsed',
      limit: { ...CASE_1, resetsAt: resetIn(5 * HOUR) },
      expected: { length: 5 * HOUR, left: 5 * HOUR, elapsed: 0 },
    },
    { name: '[Success] When: the window kind is unknown ; Should: give none', limit: { kind: 'spend_limit', percentUsed: 50, resetsAt: resetIn(2 * HOUR) }, expected: null },
    { name: '[Success] When: the reset time is missing ; Should: give none', limit: { kind: 'five_hour', percentUsed: 50 }, expected: null },
    { name: '[Success] When: the reset time is unreadable ; Should: give none', limit: { ...CASE_1, resetsAt: 'soon' }, expected: null },
    { name: '[Success] When: the reset is now ; Should: give none', limit: { ...CASE_1, resetsAt: resetIn(0) }, expected: null },
    { name: '[Success] When: the reset has passed ; Should: give none', limit: { ...CASE_1, resetsAt: resetIn(-HOUR) }, expected: null },
    { name: '[Success] When: the reset is beyond the window ; Should: give none', limit: { ...CASE_1, resetsAt: resetIn(6 * HOUR) }, expected: null },
  ] as const) {
    test(name, () => {
      expect(timingOf(limit, NOW)).toEqual(expected)
    })
  }
})

describe('paceOf', () => {
  for (const { name, limit, projection, expected } of [
    {
      name: '[Success] When: the first worked case ; Should: give -51',
      limit: CASE_1,
      projection: projected(CASE_1),
      expected: -51,
    },
    {
      name: '[Success] When: the second worked case ; Should: give -73',
      limit: CASE_2,
      projection: projected(CASE_2),
      expected: -73,
    },
    {
      name: '[Success] When: the third worked case with a burst ; Should: give +69',
      limit: CASE_2,
      projection: projected(CASE_2, 45 / HOUR),
      expected: 69,
    },
    {
      name: '[Success] When: the window is at 100% used ; Should: give the threshold of the last level',
      limit: { ...CASE_1, percentUsed: 100 },
      projection: projected({ ...CASE_1, percentUsed: 100 }),
      expected: FULL,
    },
    {
      name: '[Success] When: the window is at 100% used and no projection exists ; Should: give the threshold of the last level',
      limit: { ...CASE_1, percentUsed: 100 },
      projection: null,
      expected: FULL,
    },
    {
      name: '[Success] When: the window is inside the warm-up ; Should: wait',
      limit: { kind: 'five_hour', percentUsed: 5, resetsAt: resetIn(4.6 * HOUR) },
      projection: projected({ kind: 'five_hour', percentUsed: 5, resetsAt: resetIn(4.6 * HOUR) }),
      expected: null,
    },
    {
      name: '[Success] When: the window is at 100% used inside the warm-up ; Should: give the threshold of the last level',
      limit: { kind: 'five_hour', percentUsed: 100, resetsAt: resetIn(4.6 * HOUR) },
      projection: null,
      expected: FULL,
    },
    {
      name: '[Success] When: no projection exists ; Should: wait',
      limit: CASE_1,
      projection: null,
      expected: null,
    },
    {
      name: '[Success] When: the reset has passed ; Should: wait',
      limit: { ...CASE_1, resetsAt: resetIn(-HOUR) },
      projection: projected(CASE_1),
      expected: null,
    },
    {
      name: '[Success] When: the reset is beyond the window ; Should: wait',
      limit: { ...CASE_1, resetsAt: resetIn(6 * HOUR) },
      projection: projected(CASE_1),
      expected: null,
    },
    {
      name: '[Success] When: the reset time is missing ; Should: wait',
      limit: { kind: 'five_hour', percentUsed: 50 },
      projection: projected(CASE_1),
      expected: null,
    },
    {
      name: '[Success] When: the window kind is unknown ; Should: wait',
      limit: { kind: 'spend_limit', percentUsed: 50, resetsAt: resetIn(2 * HOUR) },
      projection: projected(CASE_1),
      expected: null,
    },
  ] as const) {
    test(name, () => {
      expect(paceOf(limit, NOW, projection, D.tuning.warmup, FULL)).toBe(expected)
    })
  }
})

describe('paceHit', () => {
  for (const { name, paces, held, expected } of [
    {
      name: '[Success] When: two windows carry a pace ; Should: take the worst window',
      paces: [
        { limit: { kind: 'five_hour', percentUsed: 77, resetsAt: resetIn(2.5 * HOUR) }, pace: 54 },
        { limit: { kind: 'seven_day', percentUsed: 92, resetsAt: resetIn(84 * HOUR) }, pace: 84 },
      ],
      held: {},
      expected: { ladder: 'pace', level: D.pace[1], value: 84, window: '7d' },
    },
    {
      name: '[Success] When: a window waits ; Should: take the other window',
      paces: [
        { limit: { kind: 'five_hour', percentUsed: 77, resetsAt: resetIn(2.5 * HOUR) }, pace: null },
        { limit: { kind: 'seven_day', percentUsed: 92, resetsAt: resetIn(84 * HOUR) }, pace: 25 },
      ],
      held: {},
      expected: { ladder: 'pace', level: D.pace[0], value: 25, window: '7d' },
    },
    { name: '[Success] When: there is no window ; Should: give no level', paces: [], held: {}, expected: null },
    {
      name: '[Success] When: the first window is hot and the second is warm ; Should: keep the hot window',
      paces: [
        { limit: { kind: 'five_hour', percentUsed: 77, resetsAt: resetIn(2.5 * HOUR) }, pace: 54 },
        { limit: { kind: 'seven_day', percentUsed: 92, resetsAt: resetIn(84 * HOUR) }, pace: 25 },
      ],
      held: {},
      expected: { ladder: 'pace', level: D.pace[1], value: 54, window: '5h' },
    },
    {
      name: '[Success] When: the first window is hot and the second waits ; Should: keep the hot window',
      paces: [
        { limit: { kind: 'five_hour', percentUsed: 77, resetsAt: resetIn(2.5 * HOUR) }, pace: 54 },
        { limit: { kind: 'seven_day', percentUsed: 92, resetsAt: resetIn(84 * HOUR) }, pace: null },
      ],
      held: {},
      expected: { ladder: 'pace', level: D.pace[1], value: 54, window: '5h' },
    },
    {
      name: '[Success] When: a held higher level sits below a lower level that reached a larger value ; Should: take the higher level',
      paces: [
        { limit: { kind: 'five_hour', percentUsed: 77, resetsAt: resetIn(2.5 * HOUR) }, pace: 48 },
        { limit: { kind: 'seven_day', percentUsed: 92, resetsAt: resetIn(84 * HOUR) }, pace: 47 },
      ],
      held: { seven_day: 'hot' },
      expected: { ladder: 'pace', level: D.pace[1], value: 47, window: '7d' },
    },
  ] as const) {
    test(name, () => {
      expect(paceHit(paces, D.pace, held, D.tuning)).toEqual(expected)
    })
  }
})

const full = { ladder: 'context', level: D.context[2]!, value: 77 } as const
const hot = { ladder: 'context', level: D.context[1]!, value: 67 } as const
const warm = { ladder: 'pace', level: D.pace[0]!, value: 25, window: '5h' } as const
const paceHot = { ladder: 'pace', level: D.pace[1]!, value: 54, window: '5h' } as const

describe('effective', () => {
  for (const [name, active, expected] of [
    ['nothing active', { context: null, pace: null }, 'none'],
    ['the most severe wins', { context: full, pace: warm }, 'ask'],
    ['one ladder alone', { context: null, pace: warm }, 'alert'],
  ] as const) {
    test(name, () => {
      expect(effective(active)).toBe(expected)
    })
  }
})

describe('sameLevels', () => {
  for (const [name, a, b, expected] of [
    ['same names, other values', { context: hot, pace: null }, { context: { ...hot, value: 70 }, pace: null }, true],
    ['a level appears', { context: null, pace: null }, { context: hot, pace: null }, false],
    ['a level changes', { context: hot, pace: null }, { context: full, pace: null }, false],
  ] as const) {
    test(name, () => {
      expect(sameLevels(a, b)).toBe(expected)
    })
  }
})

describe('sameGate', () => {
  for (const [name, a, b, expected] of [
    ['an alert level appears', { context: full, pace: null }, { context: full, pace: warm }, true],
    ['an ask level appears', { context: full, pace: null }, { context: full, pace: paceHot }, false],
    ['an ask level leaves', { context: full, pace: null }, { context: hot, pace: null }, false],
  ] as const) {
    test(name, () => {
      expect(sameGate(a, b)).toBe(expected)
    })
  }
})

const hot66 = { ladder: 'context', level: D.context[1]!, value: 66 } as const
const warm7d = { ladder: 'pace', level: D.pace[0]!, value: 39, window: '7d' } as const

describe('line', () => {
  for (const [name, hit, out, expected] of [
    ['context', hot66, undefined, 'headroom: context hot 66%: finish the current piece only, then start a fresh session'],
    ['context ignores out', hot66, '1h', 'headroom: context hot 66%: finish the current piece only, then start a fresh session'],
    ['pace with out', warm7d, '2d 2h', 'headroom: 7d pace warm +39%, out in 2d 2h: spending faster than the window allows, ease off'],
    ['pace without out', warm7d, undefined, 'headroom: 7d pace warm +39%: spending faster than the window allows, ease off'],
    ['last level', full, undefined, 'headroom: context full 77%: stop now and start a fresh session'],
  ] as const) {
    test(name, () => {
      expect(line(hit, out)).toBe(expected)
    })
  }
})

describe('rangeOf', () => {
  for (const [name, value, ladder, expected] of [
    ['context warm', 52, 'context', '<65%'],
    ['context ok', 30, 'context', '<45%'],
    ['context full', 80, 'context', '>75%'],
    ['pace below zero', -40, 'pace', '<20%'],
    ['pace warm', 39, 'pace', '<50%'],
    ['pace over', 120, 'pace', '>100%'],
  ] as const) {
    test(name, () => {
      expect(rangeOf(value, D[ladder])).toBe(expected)
    })
  }
})

describe('stageOf', () => {
  for (const [name, hit, expected] of [
    ['ok', null, 0],
    ['warm', warm, 1],
    ['hot', hot, 2],
    ['full', full, 3],
  ] as const) {
    test(name, () => {
      expect(stageOf(hit, hit?.ladder === 'pace' ? D.pace : D.context)).toBe(expected)
    })
  }
})

describe('windowHit', () => {
  for (const { name, kind, pace, expected } of [
    {
      name: '[Success] When: the 5h window is at +62 ; Should: be hot',
      kind: 'five_hour',
      pace: 62,
      expected: { name: 'hot', value: 62, window: '5h' },
    },
    {
      name: '[Success] When: the third worked case at +69 ; Should: be hot',
      kind: 'five_hour',
      pace: 69,
      expected: { name: 'hot', value: 69, window: '5h' },
    },
    {
      name: '[Success] When: the window is at 100% used ; Should: be over',
      kind: 'five_hour',
      pace: FULL,
      expected: { name: 'over', value: FULL, window: '5h' },
    },
    { name: '[Success] When: the 7d window is evenly spent ; Should: give no pace level', kind: 'seven_day', pace: 0, expected: null },
    { name: '[Success] When: the window waits ; Should: give no pace level', kind: 'five_hour', pace: null, expected: null },
    { name: '[Fail] When: the window kind is unknown ; Should: give no pace level', kind: 'spend_limit', pace: 62, expected: null },
  ] as const) {
    test(name, () => {
      const hit = windowHit({ kind, percentUsed: 50, resetsAt: resetIn(2.5 * HOUR) }, pace, D.pace, {}, D.tuning)

      expect(hit === null ? null : { name: hit.level.name, value: hit.value, window: hit.ladder === 'pace' ? hit.window : null }).toEqual(expected)
    })
  }
})

describe('settle', () => {
  for (const [name, value, held, margin, expected] of [
    ['rises to the level a value reaches', 21, undefined, 5, 'warm'],
    ['stays below the first level', 19, undefined, 5, undefined],
    ['holds a level within the margin', 16, 'warm', 5, 'warm'],
    ['holds at the margin edge', 15, 'warm', 5, 'warm'],
    ['drops past the margin', 14.9, 'warm', 5, undefined],
    ['drops one level only as far as the value sits', 40, 'hot', 5, 'warm'],
    ['holds the higher level over the lower one', 46, 'hot', 5, 'hot'],
    ['rises over a held lower level', 55, 'warm', 5, 'hot'],
    ['a zero margin drops at once', 19, 'warm', 0, undefined],
  ] as const) {
    test(name, () => {
      expect(settle(value, D.pace, held, margin)?.name).toBe(expected)
    })
  }
})

describe('the window margin', () => {
  for (const { name, kind, pace, held, expected } of [
    { name: '[Success] When: the 5h pace sits 10 below warm and warm was held ; Should: hold warm', kind: 'five_hour', pace: 10, held: 'warm', expected: 'warm' },
    { name: '[Success] When: the 5h pace sits 11 below warm and warm was held ; Should: drop warm', kind: 'five_hour', pace: 9, held: 'warm', expected: null },
    { name: '[Success] When: the 7d pace sits 5 below warm and warm was held ; Should: hold warm', kind: 'seven_day', pace: 15, held: 'warm', expected: 'warm' },
    { name: '[Success] When: the 7d pace sits 6 below warm and warm was held ; Should: drop warm', kind: 'seven_day', pace: 14, held: 'warm', expected: null },
    { name: '[Success] When: the 5h pace sits 10 below warm and nothing was held ; Should: give no level', kind: 'five_hour', pace: 10, held: undefined, expected: null },
  ] as const) {
    test(name, () => {
      const limit = { kind, percentUsed: 50, resetsAt: resetIn(2.5 * HOUR) }

      expect(windowHit(limit, pace, D.pace, { [kind]: held }, D.tuning)?.level.name ?? null).toBe(expected)
    })
  }
})

describe('isKind', () => {
  for (const [name, kind, expected] of [
    ['[Success] When: the kind is five_hour ; Should: be a window kind', 'five_hour', true],
    ['[Success] When: the kind is seven_day ; Should: be a window kind', 'seven_day', true],
    ['[Success] When: the kind is context ; Should: not be a window kind', 'context', false],
    ['[Success] When: the name is an inherited property ; Should: not be a window kind', 'toString', false],
    ['[Success] When: the name is the constructor ; Should: not be a window kind', 'constructor', false],
    ['[Success] When: the name is empty ; Should: not be a window kind', '', false],
  ] as const) {
    test(name, () => {
      expect(isKind(kind)).toBe(expected)
    })
  }
})
