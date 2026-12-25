import { expect, test } from 'claude-code/testing'

import { ladders } from './config'

const DEFAULTS = {
  context: [
    { name: 'warm', at: 45, action: 'alert' },
    { name: 'hot', at: 65, action: 'alert' },
    { name: 'full', at: 75, action: 'ask' },
  ],
  pace: [
    { name: 'warm', at: 20, action: 'alert' },
    { name: 'hot', at: 50, action: 'ask' },
    { name: 'over', at: 100, action: 'ask' },
  ],
  wakeAt: 75,
  symbol: '\u{F0238}',
  agentsNote: true,
  tuning: {
    burst: { five_hour: { factor: 2, release: 1.3 }, seven_day: { factor: 3, release: 2 } },
    lookback: { five_hour: 20 * 60_000, seven_day: 3 * 3_600_000 },
    contextCalls: 5,
    contextRise: 10,
    contextRelease: 5,
    margin: { context: 0, five_hour: 10, seven_day: 5 },
    jitter: 5 * 60_000,
    warmup: 0.1,
    wakeDelay: 60_000,
  },
}

test('defaults give the spec ladders', () => {
  expect(ladders({})).toEqual(DEFAULTS)
})

test('[Success] When: agents_note is false ; Should: turn the note off', () => {
  expect(ladders({ agents_note: false }).agentsNote).toBe(false)
})

test('stored values override defaults', () => {
  const got = ladders({ context_full_at: 80, pace_hot_action: 'block' })

  expect(got.context[2]).toEqual({ name: 'full', at: 80, action: 'ask' })
  expect(got.pace[1]).toEqual({ name: 'hot', at: 50, action: 'block' })
  expect(got.context[0]).toEqual(DEFAULTS.context[0])
})

test('non-ascending thresholds refuse', () => {
  expect(() => ladders({ context_hot_at: 40 })).toThrow(/context_warm_at \(45\).*context_hot_at \(40\)/)
})

test('old keys are not read', () => {
  expect(ladders({ context_critical_at: 10, pace_tight_action: 'block', burst_factor: 5, burst_release_factor: 4, forecast_5h_half_life_minutes: 30, forecast_7d_half_life_hours: 12 })).toEqual(DEFAULTS)
})

test('the burst symbol is configurable', () => {
  for (const [value, expected] of [
    ['!!', '!!'],
    [' x ', 'x'],
    ['', '\u{F0238}'],
    ['  ', '\u{F0238}'],
    [3, '\u{F0238}'],
  ] as const) {
    expect(ladders({ burst_symbol: value }).symbol).toBe(expected)
  }
})

test('tuning values override defaults in their units', () => {
  const got = ladders({
    burst_5h_factor: 4,
    burst_7d_factor: 5,
    burst_5h_release_factor: 1.5,
    burst_7d_release_factor: 2.5,
    burst_5h_minutes: 30,
    burst_7d_hours: 6,
    burst_context_calls: 3,
    burst_context_points: 8,
    burst_context_release_points: 4,
    context_margin: 2,
    pace_5h_margin: 8,
    pace_7d_margin: 3,
    reset_jitter_minutes: 0,
    pace_warmup_percent: 0,
    wake_delay_seconds: 0,
  }).tuning

  expect(got).toEqual({
    burst: { five_hour: { factor: 4, release: 1.5 }, seven_day: { factor: 5, release: 2.5 } },
    lookback: { five_hour: 30 * 60_000, seven_day: 6 * 3_600_000 },
    contextCalls: 3,
    contextRise: 8,
    contextRelease: 4,
    margin: { context: 2, five_hour: 8, seven_day: 3 },
    jitter: 0,
    warmup: 0,
    wakeDelay: 0,
  })
})

test('[Fail] When: a tuning value is out of range ; Should: refuse and name the field', () => {
  for (const { name, options, message } of [
    { name: '[Fail] When: burst_5h_factor is 0.5 ; Should: refuse and name the field', options: { burst_5h_factor: 0.5 }, message: /^headroom: burst_5h_factor \(0\.5\) must be at least 1$/ },
    { name: '[Fail] When: burst_7d_factor is 0.5 ; Should: refuse and name the field', options: { burst_7d_factor: 0.5 }, message: /^headroom: burst_7d_factor \(0\.5\) must be at least 1$/ },
    { name: '[Fail] When: burst_context_calls is 2.5 ; Should: refuse and name the field', options: { burst_context_calls: 2.5 }, message: /burst_context_calls \(2\.5\) must be a whole number at least 1/ },
    { name: '[Fail] When: reset_jitter_minutes is -1 ; Should: refuse and name the field', options: { reset_jitter_minutes: -1 }, message: /reset_jitter_minutes \(-1\) must be at least 0/ },
    { name: '[Fail] When: pace_warmup_percent is 100 ; Should: refuse and name the field', options: { pace_warmup_percent: 100 }, message: /pace_warmup_percent \(100\) must be below 100/ },
    { name: '[Fail] When: burst_5h_release_factor exceeds burst_5h_factor ; Should: refuse and name the field', options: { burst_5h_release_factor: 2.5 }, message: /^headroom: burst_5h_release_factor \(2\.5\) must not exceed burst_5h_factor \(2\)$/ },
    { name: '[Fail] When: burst_7d_release_factor exceeds burst_7d_factor ; Should: refuse and name the field', options: { burst_7d_release_factor: 3.5 }, message: /^headroom: burst_7d_release_factor \(3\.5\) must not exceed burst_7d_factor \(3\)$/ },
    { name: '[Fail] When: pace_5h_margin is above the default pace_warm_at ; Should: refuse and name both fields', options: { pace_5h_margin: 30 }, message: /^headroom: pace_5h_margin \(30\) must be below pace_warm_at \(20\)$/ },
    { name: '[Fail] When: pace_7d_margin is above the default pace_warm_at ; Should: refuse and name both fields', options: { pace_7d_margin: 25 }, message: /^headroom: pace_7d_margin \(25\) must be below pace_warm_at \(20\)$/ },
    { name: '[Fail] When: pace_5h_margin equals pace_warm_at ; Should: refuse and name both fields', options: { pace_5h_margin: 20 }, message: /^headroom: pace_5h_margin \(20\) must be below pace_warm_at \(20\)$/ },
    { name: '[Fail] When: pace_warm_at is lowered to the default 5h margin ; Should: refuse and name both fields', options: { pace_warm_at: 10 }, message: /^headroom: pace_5h_margin \(10\) must be below pace_warm_at \(10\)$/ },
    { name: '[Fail] When: burst_context_release_points exceeds burst_context_points ; Should: refuse and name the field', options: { burst_context_release_points: 11 }, message: /burst_context_release_points \(11\) must not exceed burst_context_points \(10\)/ },
  ]) {
    expect(() => ladders(options), name).toThrow(message)
  }
})

test('[Success] When: pace_warm_at is raised above a pace margin ; Should: load both', () => {
  const got = ladders({ pace_warm_at: 40, pace_5h_margin: 30, pace_7d_margin: 25 })

  expect(got.pace[0]?.at).toBe(40)
  expect(got.tuning.margin).toEqual({ context: 0, five_hour: 30, seven_day: 25 })
})

test('[Fail] When: a threshold or wake_at is out of range ; Should: refuse and name the field', () => {
  for (const { name, options, message } of [
    { name: '[Fail] When: context_warm_at is 0 ; Should: refuse and name the field', options: { context_warm_at: 0 }, message: /context_warm_at \(0\) must be at least 1/ },
    { name: '[Fail] When: context_full_at is 101 ; Should: refuse and name the field', options: { context_full_at: 101 }, message: /context_full_at \(101\) must be at most 100/ },
    { name: '[Fail] When: context_warm_at is -1 below a lowered context_hot_at ; Should: refuse and name the field', options: { context_hot_at: 0, context_warm_at: -1 }, message: /context_warm_at \(-1\) must be at least 1/ },
    { name: '[Fail] When: pace_warm_at is 0 ; Should: refuse and name the field', options: { pace_warm_at: 0 }, message: /pace_warm_at \(0\) must be at least 1/ },
    { name: '[Fail] When: wake_at is -1 ; Should: refuse and name the field', options: { wake_at: -1 }, message: /wake_at \(-1\) must be at least 0/ },
    { name: '[Fail] When: wake_at is 101 ; Should: refuse and name the field', options: { wake_at: 101 }, message: /wake_at \(101\) must be at most 100/ },
    { name: '[Fail] When: context_hot_at is 0 ; Should: refuse and name the field', options: { context_hot_at: 0 }, message: /context_hot_at \(0\) must be at least 1/ },
    { name: '[Fail] When: context_hot_at is 101 ; Should: refuse and name the field', options: { context_hot_at: 101 }, message: /context_hot_at \(101\) must be at most 100/ },
    { name: '[Fail] When: context_warm_at is 101 ; Should: refuse and name the field', options: { context_warm_at: 101 }, message: /context_warm_at \(101\) must be at most 100/ },
    { name: '[Fail] When: context_full_at is 0 ; Should: refuse and name the field', options: { context_full_at: 0 }, message: /context_full_at \(0\) must be at least 1/ },
    { name: '[Fail] When: pace_hot_at is 0 ; Should: refuse and name the field', options: { pace_hot_at: 0 }, message: /pace_hot_at \(0\) must be at least 1/ },
    { name: '[Fail] When: pace_over_at is 0 ; Should: refuse and name the field', options: { pace_over_at: 0 }, message: /pace_over_at \(0\) must be at least 1/ },
    { name: '[Fail] When: burst_5h_release_factor is 0 ; Should: refuse and name the field', options: { burst_5h_release_factor: 0 }, message: /burst_5h_release_factor \(0\) must be above 0/ },
    { name: '[Fail] When: burst_5h_release_factor is -1 ; Should: refuse and name the field', options: { burst_5h_release_factor: -1 }, message: /burst_5h_release_factor \(-1\) must be above 0/ },
    { name: '[Fail] When: burst_7d_release_factor is 0 ; Should: refuse and name the field', options: { burst_7d_release_factor: 0 }, message: /^headroom: burst_7d_release_factor \(0\) must be above 0$/ },
  ]) {
    expect(() => ladders(options), name).toThrow(message)
  }
})

test('[Success] When: context_warm_at is 1 ; Should: load it', () => {
  expect(ladders({ context_warm_at: 1 }).context[0]?.at).toBe(1)
})

test('[Success] When: context_full_at is 100 ; Should: load it', () => {
  expect(ladders({ context_full_at: 100 }).context[2]?.at).toBe(100)
})

test('[Success] When: pace_over_at is 10000 ; Should: load it', () => {
  expect(ladders({ pace_over_at: 10_000 }).pace[2]?.at).toBe(10_000)
})

test('[Success] When: wake_at is 0 ; Should: load it', () => {
  expect(ladders({ wake_at: 0 }).wakeAt).toBe(0)
})

test('[Success] When: wake_at is 100 ; Should: load it', () => {
  expect(ladders({ wake_at: 100 }).wakeAt).toBe(100)
})

test('[Success] When: burst_5h_release_factor is 0.001 ; Should: load it', () => {
  expect(ladders({ burst_5h_release_factor: 0.001 }).tuning.burst.five_hour.release).toBe(0.001)
})
