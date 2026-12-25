import { isKind, paceOf, windowOf } from './levels'
import type { Limit } from './levels'
import type { HistoryEntry } from './state'
import type { Forecast, Tuning } from '../types'

export type { Forecast }

const MIN = 60_000
/** Whether two reset times sit close enough to name the same window. */
export const isSameReset = (a: number, b: number, tuning: Tuning): boolean => Math.abs(a - b) <= tuning.jitter

/** How long a reading of a window kind takes to weigh half as much, or undefined for a kind headroom does not know. */
export const halfLifeOf = (kind: string, tuning: Tuning): number | undefined =>
  isKind(kind) ? tuning.halfLife[kind] : undefined

const seed = (limit: Limit, now: number, reset: number, tuning: Tuning): Forecast | undefined => {
  const window = isKind(limit.kind) ? windowOf(limit.kind) : undefined

  if (window === undefined || limit.resetsAt === undefined || paceOf(limit, now, tuning.warmup) === null) {
    return undefined
  }

  return {
    at: now,
    used: limit.percentUsed,
    resetsAt: limit.resetsAt,
    rate: limit.percentUsed / (window.length - (reset - now)),
  }
}

/** The forecast after one more reading, smoothed with the window's half-life. */
export const step = (prev: Forecast | undefined, limit: Limit, now: number, tuning: Tuning): Forecast | undefined => {
  const reset = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)
  const halfLife = halfLifeOf(limit.kind, tuning)

  if (Number.isNaN(reset) || halfLife === undefined) {
    return undefined
  }

  const isSameWindow =
    prev !== undefined &&
    isSameReset(reset, Date.parse(prev.resetsAt), tuning) &&
    limit.percentUsed >= prev.used

  if (!isSameWindow) {
    return seed(limit, now, reset, tuning)
  }

  const gap = now - prev.at

  if (gap <= 0) {
    return prev
  }

  const segment = (limit.percentUsed - prev.used) / gap
  const alpha = 1 - 2 ** (-gap / halfLife)

  return {
    at: now,
    used: limit.percentUsed,
    resetsAt: limit.resetsAt ?? prev.resetsAt,
    rate: alpha * segment + (1 - alpha) * prev.rate,
  }
}

/** Milliseconds until the window runs out at the forecast rate, or null when it lasts to its reset. */
export const outIn = (state: Forecast | undefined, limit: Limit, now: number): number | null => {
  const reset = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)

  if (state === undefined || state.rate <= 0 || Number.isNaN(reset)) {
    return null
  }

  const out = Math.max(0, (100 - limit.percentUsed) / state.rate)

  return out < reset - now ? out : null
}

/** One window's projected use at its reset, its rate in percent per millisecond and the milliseconds until it runs out, or null when it lasts to its reset. */
export type Projection = { atReset: number; rate: number; outIn: number | null }

const HISTORY_COUNT = 4
const BLEND_WEIGHT = 0.3

/** The median of `final / length` over the newest four history entries, or null without any. */
export const historyRate = (history: readonly HistoryEntry[], length: number): number | null => {
  const rates = history
    .slice(-HISTORY_COUNT)
    .map(one => one.final / length)
    .sort((a, b) => a - b)
  const mid = Math.floor(rates.length / 2)

  if (rates.length === 0) {
    return null
  }

  return rates.length % 2 === 1 ? (rates[mid] ?? NaN) : ((rates[mid - 1] ?? NaN) + (rates[mid] ?? NaN)) / 2
}

/** The use a window reaches at its reset, or null when the reading cannot be projected. */
export const projectionOf = (
  limit: Limit,
  now: number,
  history: readonly HistoryEntry[],
  burstRate: number | null,
  tuning: Tuning,
): Projection | null => {
  const reset = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)

  if (!isKind(limit.kind) || Number.isNaN(reset)) {
    return null
  }

  const { length } = windowOf(limit.kind)
  const left = reset - now
  const elapsed = length - left
  const past = historyRate(history, length)

  if (left <= 0 || left > length || (past === null && (elapsed <= 0 || elapsed < length * tuning.warmup))) {
    return null
  }

  const weight = BLEND_WEIGHT * length
  const blend = (limit.percentUsed + weight * (past ?? limit.percentUsed / elapsed)) / (elapsed + weight)
  const rate = Math.max(blend, burstRate ?? 0)
  const out = rate > 0 ? Math.max(0, (100 - limit.percentUsed) / rate) : null

  return {
    atReset: limit.percentUsed + rate * left,
    rate,
    outIn: out !== null && out < left ? out : null,
  }
}

/** A short duration: `48m`, `1h05`, `2d 2h`. */
export const duration = (ms: number): string => {
  const minutes = Math.floor(ms / MIN)
  const hours = Math.floor(minutes / 60)

  if (hours === 0) {
    return `${minutes}m`
  }

  if (hours < 24) {
    return `${hours}h${String(minutes % 60).padStart(2, '0')}`
  }

  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Whether a stored value has the shape of a forecast. */
export const isForecast = (value: unknown): value is Forecast =>
  typeof value === 'object' &&
  value !== null &&
  'at' in value &&
  'used' in value &&
  'resetsAt' in value &&
  'rate' in value &&
  isNumber(value.at) &&
  isNumber(value.used) &&
  typeof value.resetsAt === 'string' &&
  isNumber(value.rate)
