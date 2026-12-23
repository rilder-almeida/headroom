import type { BandInput, ContextReading, Readings, WindowReading } from './band'
import { contextRise, lookbackOf, span, usageRate } from './burst'
import { duration } from './forecast'
import type { Limit } from './levels'

const HOUR = 3_600_000

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const ORDER = ['five_hour', 'seven_day']

const two = (value: number): string => String(value).padStart(2, '0')

const dated = (ms: number, now: number, offset: (ms: number) => number): { time: string; isToday: boolean } => {
  const local = (at: number): Date => new Date(at - offset(at) * 60_000)
  const date = local(ms)
  const today = local(now)
  const time = `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`
  const isToday = date.toISOString().slice(0, 10) === today.toISOString().slice(0, 10)

  return { time: isToday ? time : `${WEEKDAYS[date.getUTCDay()]} at ${time}`, isToday }
}

/** The local clock text of a time: `HH:MM` today, else the weekday and `HH:MM`; the offset is minutes from UTC as `Date.getTimezoneOffset` gives it. */
export const clockAt = (ms: number, now: number, offset: (ms: number) => number): string => dated(ms, now, offset).time

const when = (band: BandInput, ms: number): string => {
  const { time, isToday } = dated(ms, band.now, band.offset)

  return `${isToday ? 'at' : 'on'} ${time}`
}

const perHour = (rate: number): string => {
  const value = rate * HOUR

  return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
}

const burstEnd = (band: BandInput, limit: Limit, rate: number, reset: number): string => {
  const empty = band.now + (100 - limit.percentUsed) / rate

  return empty < reset ? `, enough to empty it by ${clockAt(empty, band.now, band.offset)}` : ''
}

type Part = { label: string; out: number | null; head: string; burst: string }

const part = (band: BandInput, one: WindowReading): Part | null => {
  const { limit, out, pace } = one

  if (!one.isKnown || pace === null) {
    return null
  }

  const { reset } = pace

  const fate =
    out === null
      ? `lasts to its reset ${when(band, reset)}`
      : `runs out ${duration(reset - band.now - out)} before its reset, ${when(band, band.now + out)}`
  const rate = one.isBurst ? usageRate(band.samples[limit.kind], limit, band.now, band.config.tuning) : null
  const burst =
    rate === null
      ? ''
      : ` The last ${span(lookbackOf(limit.kind, band.config.tuning) ?? 0)} burned ${perHour(rate)}% per hour${burstEnd(band, limit, rate, reset)}.`

  return {
    label: one.label,
    out,
    head: `The ${one.label} window is ${pace.level} at ${pace.value > 0 ? '+' : ''}${pace.value}% pace and ${fate}`,
    burst,
  }
}

const context = (band: BandInput, reading: ContextReading): string => {
  const { percent } = reading

  if (percent === undefined) {
    return ''
  }

  const rise = reading.isBurst ? contextRise(band.trail) : null
  const calls = band.trail.length - 1
  const growth = rise === null || rise <= 0 ? '' : `, up ${rise}% in the last ${calls} tool call${calls === 1 ? '' : 's'}`

  return `Context is ${reading.level} at ${percent}%${growth}.`
}

/** One plain-prose diagnosis of context and each window: level, pace, run-out against the reset, and any burst. */
export const summary = (band: BandInput, readings: Readings): string => {
  const parts = [...readings.windows]
    .sort((a, b) => ORDER.indexOf(a.limit.kind) - ORDER.indexOf(b.limit.kind))
    .map(one => part(band, one))
    .filter((one): one is Part => one !== null)
  const early = parts.filter(one => one.out !== null)
  const tighter = early.length > 1 ? early.reduce((a, b) => ((b.out ?? 0) < (a.out ?? 0) ? b : a)) : undefined
  const windows = parts.map((one, i) => {
    const tail = tighter !== undefined && i === parts.length - 1 ? `, so ${tighter.label} is the tighter limit now` : ''

    return `${one.head}${tail}.${one.burst}`
  })

  return [context(band, readings.context), ...windows].filter(text => text !== '').join(' ')
}
