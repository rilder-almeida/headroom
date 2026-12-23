import type { Color } from 'claude-code'

import type { Forecasts, Held, Implementers, Latches, LevelName, Reading, Samples } from '../types'
import { agentRows, boundOf, deadlineOf, idleOf, newestIdle } from './agents'
import type { Ladders } from './config'
import { duration, outIn, step } from './forecast'
import { summary } from './summary'
import { contextHit, paceOf, rangeOf, stageOf, windowHit, windowOf } from './levels'
import type { Limit } from './levels'

/** What the band draws from: the last reading, the stored forecasts, burst history and latches, the recorded implementers, the configuration, the time and the local offset from UTC at a given time, in minutes as `Date.getTimezoneOffset` gives it. */
export type BandInput = {
  reading: Reading | null
  stored: Forecasts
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

/** One window's reading at the band's time: its label, reset state, signed pace, level, run-out and burst. */
export type WindowReading = {
  limit: Limit
  label: string
  isKnown: boolean
  reset: number | null
  isReset: boolean
  pace: number | null
  level: LevelName | 'ok'
  range: string | null
  out: number | null
  isBurst: boolean
}

/** The context reading at the band's time. */
export type ContextReading = {
  percent: number | undefined
  level: LevelName | 'ok'
  range: string | null
  stage: number
  isBurst: boolean
}

/** The context reading and one reading per window, in the order the reading lists them. */
export type Readings = { context: ContextReading; windows: readonly WindowReading[] }

const windowReading = (band: BandInput, limit: Limit): WindowReading => {
  const { now, config } = band
  const known = windowOf(limit.kind)
  const parsed = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)
  const reset = Number.isNaN(parsed) ? null : parsed
  const pace = paceOf(limit, now, config.tuning.warmup)?.value ?? null

  return {
    limit,
    label: known?.label ?? limit.kind,
    isKnown: known !== undefined,
    reset,
    isReset: reset !== null && reset <= now,
    pace,
    level: windowHit(limit, now, config.pace, band.held, config.tuning)?.level.name ?? 'ok',
    range: pace === null ? null : rangeOf(pace, config.pace),
    out: outIn(step(band.stored[limit.kind], limit, now, config.tuning), limit, now),
    isBurst: band.latches[limit.kind]?.isOn === true,
  }
}

const contextReading = (band: BandInput): ContextReading => {
  const percent = band.reading?.context
  const { config } = band
  const hit = contextHit(percent, config.context, band.held, config.tuning)

  return {
    percent,
    level: hit?.level.name ?? 'ok',
    range: percent === undefined ? null : rangeOf(percent, config.context),
    stage: percent === undefined ? -1 : stageOf(hit, config.context),
    isBurst: percent !== undefined && band.latches.context?.isOn === true,
  }
}

/** Every reading the surfaces draw from, built once from the band's input. */
export const readingsOf = (band: BandInput): Readings => ({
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
      pace: one.pace === null ? 'n/a' : signed(one.pace),
      level: one.range === null ? '·' : `${one.level} ${one.range}`,
      color: COLORS[one.level],
      out: outText(one.out),
      isBurst: one.isBurst,
    }))

const context = ({ percent, level, range, stage, isBurst }: ContextReading) => ({
  percent,
  stage,
  level: range === null ? level : `${level} ${range}`,
  color: COLORS[level],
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

  return `${head}${`pace ${signed(one.pace)}`.padEnd(11)}${`${one.level} ${one.range}`.padEnd(17)}${out}`
}

/** The text report of `/headroom` and the wake prompt: the context line, one line per window, then the summary. */
export const report = (band: BandInput): string => {
  const readings = readingsOf(band)
  const { context } = readings
  const lines = [
    context.percent === undefined
      ? 'context n/a'
      : `${'context'.padEnd(9)}${pct(context.percent)}${context.level} ${context.range}`,
  ]

  if (readings.windows.length === 0) {
    lines.push('no rate-limit windows (no subscription)')
  }

  const footer = summary(band, readings)

  return [...lines, ...readings.windows.map(windowLine), ...(footer === '' ? [] : ['', footer])].join('\n')
}
