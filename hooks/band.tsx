import type { Color } from 'claude-code'

import type { Held, Implementers, Latches, LevelName, Reading, Samples } from '../types'
import { agentRows, boundOf, deadlineOf, idleOf, newestIdle } from './agents'
import type { Ladders } from './config'
import { contextRise, lookbackOf, usageRate } from './burst'
import { duration, projectionOf } from './forecast'
import type { Projection } from './forecast'
import { summary } from './summary'
import { contextHit, isKind, paceOf, rangeOf, stageOf, timingOf, windowHit, windowOf } from './levels'
import type { Kind, Limit } from './levels'
import type { HistoryEntry } from './state'

/** What the band draws from: the last reading, the window history, burst samples and latches, the recorded implementers, the configuration, the time and the local offset from UTC at a given time, in minutes as `Date.getTimezoneOffset` gives it. */
export type BandInput = {
  reading: Reading | null
  history: Partial<Record<Kind, readonly HistoryEntry[]>>
  samples: Samples
  trail: readonly number[]
  latches: Latches
  held: Held
  implementers: Implementers
  config: Ladders
  now: number
  offset: (ms: number) => number
}

/** A run of text in one color; no color draws in the default text color. */
export type Span = { text: string; color?: Color }

/** A window's pace with what exists only with it: its level, the bound that ends the level and the reset time in milliseconds. */
export type Pace = { value: number; level: LevelName | 'ok'; range: string; reset: number }

/** One window's reading at the band's time: its label, reset state, projection, pace, run-out (now at 100% used, for a known window whose reset lies ahead within the window's length) and burst, with, while its burst is on and a rate is known, the burst rate and the lookback it spans in milliseconds. */
export type WindowReading = {
  limit: Limit
  label: string
  isKnown: boolean
  isReset: boolean
  projection: Projection | null
  pace: Pace | null
  out: number | null
  isBurst: boolean
  burst: { rate: number; lookback: number } | null
}

/** The context reading at the band's time: its figure when there is a context percent, and the rise over the trail with the tool calls it spans while its burst is on. */
export type ContextReading = {
  figure: { percent: number; level: LevelName | 'ok'; range: string; stage: number } | null
  isBurst: boolean
  rise: { value: number; calls: number } | null
}

/** The band's time and local offset, the context reading and one reading per window, in the order the reading lists them. */
export type Readings = {
  now: number
  offset: (ms: number) => number
  context: ContextReading
  windows: readonly WindowReading[]
}

const windowReading = (band: BandInput, limit: Limit): WindowReading => {
  const { now, config } = band
  const known = isKind(limit.kind) ? windowOf(limit.kind) : undefined
  const reset = Date.parse(limit.resetsAt ?? '')
  const isBurst = band.latches[limit.kind]?.isOn === true
  const rate = isBurst ? usageRate(band.samples[limit.kind], limit, now, config.tuning) : null
  const lookback = lookbackOf(limit.kind, config.tuning)
  const history = isKind(limit.kind) ? (band.history[limit.kind] ?? []) : []
  const projection = projectionOf(limit, now, history, rate, config.tuning)
  const value = paceOf(limit, now, projection, config.tuning.warmup, Math.max(...config.pace.map(level => level.at)))

  return {
    limit,
    label: known?.label ?? limit.kind,
    isKnown: known !== undefined,
    isReset: reset <= now,
    projection,
    pace:
      value === null
        ? null
        : {
            value,
            level: windowHit(limit, value, config.pace, band.held, config.tuning)?.level.name ?? 'ok',
            range: rangeOf(value, config.pace),
            reset,
          },
    out: timingOf(limit, now) !== null && limit.percentUsed >= 100 ? 0 : (projection?.outIn ?? null),
    isBurst,
    burst: rate === null || lookback === undefined ? null : { rate, lookback },
  }
}

const contextReading = (band: BandInput): ContextReading => {
  const percent = band.reading?.context
  const { config } = band

  if (percent === undefined) {
    return { figure: null, isBurst: false, rise: null }
  }

  const hit = contextHit(percent, config.context, band.held, config.tuning)
  const isBurst = band.latches.context?.isOn === true
  const value = isBurst ? contextRise(band.trail) : null

  return {
    figure: {
      percent,
      level: hit?.level.name ?? 'ok',
      range: rangeOf(percent, config.context),
      stage: stageOf(hit, config.context),
    },
    isBurst,
    rise: value === null ? null : { value, calls: band.trail.length - 1 },
  }
}

/** Every reading the surfaces draw from, built once from the band's input. */
export const readingsOf = (band: BandInput): Readings => ({
  now: band.now,
  offset: band.offset,
  context: contextReading(band),
  windows: (band.reading?.rateLimits ?? []).map(limit => windowReading(band, limit)),
})

const LEFT = 26
const LABEL = 11
const COLUMN = 17

const COLORS: Record<LevelName | 'ok', Color> = {
  ok: 'inactive',
  warm: 'warning',
  hot: 'claude',
  full: 'error',
  over: 'error',
}

const subtle = (text: string): Span => ({ text, color: 'subtle' })

/** The text of a row, its colors dropped. */
export const plain = (spans: readonly Span[]): string => spans.map(span => span.text).join('')

const width = (text: string): number => [...text].length

const pad = (text: string, to: number): string => text + ' '.repeat(Math.max(0, to - width(text)))

type Column = { label: string; used: string; pace: string; level: string; color: Color; out: string; isBurst: boolean }

const signed = (pace: number): string => `${pace > 0 ? '+' : ''}${pace}%`

const outText = (out: number | null): string => (out === null ? '·' : duration(out))

const windows = (readings: Readings): Column[] =>
  readings.windows
    .filter(one => one.isKnown)
    .map(one => ({
      label: one.label,
      used: `${one.limit.percentUsed}%`,
      pace: one.pace === null ? 'n/a' : signed(one.pace.value),
      level: one.pace === null ? '·' : `${one.pace.level} ${one.pace.range}`,
      color: COLORS[one.pace?.level ?? 'ok'],
      out: outText(one.out),
      isBurst: one.isBurst,
    }))

const context = ({ figure, isBurst }: ContextReading) => ({
  percent: figure?.percent,
  stage: figure?.stage ?? -1,
  level: figure === null ? 'ok' : `${figure.level} ${figure.range}`,
  color: COLORS[figure?.level ?? 'ok'],
  isBurst,
})

const marked = (text: string, isBurst: boolean, symbol: string): string => (isBurst ? `${text} ${symbol}` : text)

const resume = (band: BandInput): Span | null => {
  const newest = band.config.agentsNote ? newestIdle(band.implementers) : undefined
  const bound = newest === undefined ? null : boundOf(deadlineOf(newest), band.now)

  return newest === undefined || bound === null
    ? null
    : { text: `   ⟲ ${bound}`, color: newest.context <= newest.began ? COLORS.ok : COLORS.warm }
}

const agents = (band: BandInput): Span[][] => {
  const idle = idleOf(band.implementers)

  return band.config.agentsNote && Object.keys(idle).length > 0 ? [[{ text: ' ' }], ...agentRows(idle, band.now)] : []
}

/** The always-visible row: context stage dots, pace per window and its run-out time when it runs out before the reset, the time left on the newest idle implementer's warm cache, then the burst symbol while any burst is on. */
export const compact = (band: BandInput): Span[] => {
  const readings = readingsOf(band)
  const ctx = context(readings.context)
  const dots = [0, 1, 2, 3].map(i => (i <= ctx.stage ? '●' : '○')).join('')
  const columns = windows(readings)
  const spans: Span[] = [{ text: dots, color: ctx.stage < 0 ? 'subtle' : ctx.color }]

  columns.forEach((column, i) => {
    const arrow =
      column.pace === 'n/a'
        ? 'n/a'
        : column.pace.startsWith('-')
          ? `▼${column.pace.slice(1)}`
          : `▲${column.pace.replace('+', '')}`

    spans.push(subtle(i === 0 ? '  │  ' : '   '), subtle(`${column.label} `), { text: arrow, color: column.color })

    if (column.out !== '·') {
      spans.push({ text: ` ⧗ ${column.out.replace(' ', '')}` })
    }
  })

  const segment = resume(band)

  if (segment !== null) {
    spans.push(segment)
  }

  if (ctx.isBurst || columns.some(column => column.isBurst)) {
    spans.push({ text: `   ${band.config.symbol}`, color: 'error' })
  }

  return spans
}

/** The toggled view: the context block, then one column per window, row labels on the left, then the idle implementers after a blank row. */
export const full = (band: BandInput): Span[][] => {
  const readings = readingsOf(band)
  const ctx = context(readings.context)
  const columns = windows(readings)
  const block: Span[][] = [
    [subtle('context')],
    [subtle('now'.padEnd(7)), { text: ctx.percent === undefined ? 'n/a' : marked(`${ctx.percent}%`, ctx.isBurst, band.config.symbol) }],
    [subtle('level'.padEnd(7)), { text: ctx.level, color: ctx.color }],
  ]

  if (columns.length === 0) {
    return [...block, ...agents(band)]
  }

  const cells = (pick: (column: Column) => Span): Span[] =>
    columns.map((column, i) => {
      const cell = pick(column)

      return i === columns.length - 1 ? cell : { ...cell, text: pad(cell.text, COLUMN) }
    })
  const grid: Span[][] = [
    [subtle(''.padEnd(LABEL)), ...cells(column => subtle(column.label))],
    [subtle('now'.padEnd(LABEL)), ...cells(column => ({ text: column.used }))],
    [subtle('pace'.padEnd(LABEL)), ...cells(column => ({ text: marked(column.pace, column.isBurst, band.config.symbol), color: column.color }))],
    [subtle('level'.padEnd(LABEL)), ...cells(column => ({ text: column.level, color: column.color }))],
    [subtle('out'.padEnd(LABEL)), ...cells(column => ({ text: column.out }))],
  ]

  return [
    ...grid.map((row, i) => {
      const head = block[i] ?? []
      return [...head, subtle(`${pad('', LEFT - width(plain(head)))}│ `), ...row]
    }),
    ...agents(band),
  ]
}

const pct = (value: number): string => `${value}%`.padEnd(5)

const windowLine = (one: WindowReading): string => {
  if (one.isReset) {
    return `${one.label} reset, no reading since`
  }

  const head = `${one.label.padEnd(9)}${pct(one.limit.percentUsed)}`
  const out = `out ${outText(one.out)}`

  if (one.pace === null) {
    return `${head}${'pace n/a'.padEnd(11)}${''.padEnd(17)}${out}`
  }

  return `${head}${`pace ${signed(one.pace.value)}`.padEnd(11)}${`${one.pace.level} ${one.pace.range}`.padEnd(17)}${out}`
}

/** The text report of `/headroom` and the wake prompt: the context line, one line per window, then the summary. */
export const report = (band: BandInput): string => {
  const readings = readingsOf(band)
  const { context } = readings
  const lines = [
    context.figure === null
      ? 'context n/a'
      : `${'context'.padEnd(9)}${pct(context.figure.percent)}${context.figure.level} ${context.figure.range}`,
  ]

  if (readings.windows.length === 0) {
    lines.push('no rate-limit windows (no subscription)')
  }

  const footer = summary(readings)

  return [...lines, ...readings.windows.map(windowLine), ...(footer === '' ? [] : ['', footer])].join('\n')
}
