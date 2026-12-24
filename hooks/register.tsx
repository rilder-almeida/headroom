import { atom, read, update } from 'claude-code'
import type { AgentStatus, EngineInterface, Register, SessionUsage } from 'claude-code'

import type { Active, Armed, Forecasts, Grant, Held, Hit, Implementers, Latches, Reading, Samples } from '../types'
import { contextOf, deadlineOf, EDITS, idleOf, isWarm, newestIdle, notesOf, refresh } from './agents'
import { DARK, contextRise, contextRule, follow, isKept, isSamples, keepOf, latch, lookbackOf, record, span, usageRate, usageRule } from './burst'
import { compact, full, readingsOf, report } from './band'
import type { BandInput, Readings, Span } from './band'
import { ladders } from './config'
import type { Ladders, Tuning } from './config'
import { duration, isForecast, isSameReset, step } from './forecast'
import { commitShared, pathsOf } from './state'
import type { Paths, SessionEntry } from './state'
import { clockAt, summary } from './summary'
import {
  atLeast,
  contextHit,
  effective,
  line,
  paceHit,
  sameGate,
  sameLevels,
  windowHit,
  windowOf,
} from './levels'

const NOTHING: Active = { context: null, pace: null }

const levels = atom({ plugin: 'headroom', key: 'levels' } as const, NOTHING, { shape: 'levels-2' })
const pending = atom({ plugin: 'headroom', key: 'pending' } as const, null)
const armedFor = atom({ plugin: 'headroom', key: 'armedFor' } as const, null as Armed | null, { shape: 'armed-2' })
const grant = atom({ plugin: 'headroom', key: 'grant' } as const, 'pending' as Grant, { shape: 'grant-2' })
const reading = atom({ plugin: 'headroom', key: 'reading' } as const, null as Reading | null)
const forecast = atom({ plugin: 'headroom', key: 'forecast' } as const, {} as Forecasts)
const details = atom({ plugin: 'headroom', key: 'details' } as const, false)
const samples = atom({ plugin: 'headroom', key: 'samples' } as const, {} as Samples)
const trail = atom({ plugin: 'headroom', key: 'trail' } as const, [] as number[])
const latches = atom({ plugin: 'headroom', key: 'latches' } as const, {} as Latches)
const calls = atom({ plugin: 'headroom', key: 'calls' } as const, 0)
const held = atom({ plugin: 'headroom', key: 'held' } as const, {} as Held)
const implementers = atom({ plugin: 'headroom', key: 'implementers' } as const, {} as Implementers)
const tick = atom({ plugin: 'headroom', key: 'tick' } as const, 0)
const switchedAt = atom({ plugin: 'headroom', key: 'switchedAt' } as const, null as string | null)

const offset = (ms: number): number => new Date(ms).getTimezoneOffset()

const KIND = { '5h': 'five_hour', '7d': 'seven_day' } as const

/** The run-out text for the window a pace hit came from. */
const outOf = (hit: Hit, readings: Readings): string | undefined => {
  if (hit.ladder !== 'pace') {
    return undefined
  }

  const out = readings.windows.find(one => one.limit.kind === KIND[hit.window])?.out ?? null

  return out === null ? undefined : duration(out)
}

const loud = (active: Active, readings: Readings): string =>
  [active.context, active.pace]
    .filter((hit): hit is Hit => hit !== null && atLeast(hit.level.action, 'alert'))
    .map(hit => line(hit, outOf(hit, readings)))
    .join('\n')

const STORE_KEY = 'forecast'
const SAMPLES_KEY = 'samples'
const KEPT_KEY = 'burst'

let saved = ''

const bandOf = async ($: EngineInterface, config: Ladders, last: Reading | null): Promise<BandInput> => ({
  reading: last,
  stored: await read($, forecast),
  samples: await read($, samples),
  trail: await read($, trail),
  latches: await read($, latches),
  held: await read($, held),
  implementers: await read($, implementers),
  config,
  now: await $.clock.now(),
  offset,
})

const readingOf = (usage: Pick<SessionUsage, 'context' | 'rateLimits'>): Reading => ({
  context: usage.context.percent,
  rateLimits: [...usage.rateLimits],
})

const isForecasts = (value: unknown): value is Forecasts =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every(isForecast)

const loadStored = async <T,>(
  $: EngineInterface,
  key: string,
  isValid: (value: unknown) => value is T,
  name: string,
  verb: 'is' | 'are',
): Promise<T | undefined> => {
  const value = await $.store.get(key).catch((error: unknown) => {
    $.ui.log(`headroom: its stored ${name} could not be read: ${String(error)}`, { to: 'debug' })

    return undefined
  })

  if (value === undefined) {
    return undefined
  }

  if (!isValid(value)) {
    $.ui.log(`headroom: its stored ${name} ${verb} unreadable: ${JSON.stringify(value)}`, { to: 'debug' })

    return undefined
  }

  return value
}

const usageLine = (kind: string, rate: number, tuning: Tuning): string =>
  `headroom: ${windowOf(kind)?.label ?? kind} burst, ${Math.round(rate * 3_600_000)}% per hour over the last ${span(lookbackOf(kind, tuning) ?? 0)}`

const contextLine = (rise: number, count: number): string =>
  `headroom: context burst, up ${rise}% in the last ${count} tool call${count === 1 ? '' : 's'}`

let timer: { cancel: () => void } | null = null

const isSameAs = (armed: Armed | null, resetsAt: string | undefined, config: Ladders): boolean =>
  armed !== null && resetsAt !== undefined && isSameReset(Date.parse(armed.resetsAt), Date.parse(resetsAt), config.tuning)

const wake = async ($: EngineInterface, config: Ladders) => {
  timer = null
  const armed = await read($, armedFor)

  await update($, armedFor, () => null)
  const usage = await $.session.usage()
  const hot = usage.rateLimits.find(limit => limit.kind === 'five_hour')

  if (hot?.resetsAt !== undefined && isSameAs(armed, hot.resetsAt, config) && Date.parse(hot.resetsAt) > (await $.clock.now())) {
    await arm($, config, hot.resetsAt, hot.percentUsed)

    return
  }

  const fresh = report(await bandOf($, config, readingOf(usage)))

  const submitted = await $.prompt.submit({ text: `headroom: the 5h window reset. Fresh reading:\n${fresh}` })

  if (submitted.drop !== undefined) {
    $.ui.log(`headroom: wake dropped: ${submitted.drop}`, { to: 'debug' })
  }
}

const arm = async ($: EngineInterface, config: Ladders, resetsAt: string, used: number) => {
  const wait = Date.parse(resetsAt) + config.tuning.wakeDelay - (await $.clock.now())

  timer?.cancel()
  await update($, armedFor, () => ({ resetsAt, used }))
  timer = $.clock.after(Math.max(0, wait), () => {
    wake($, config).catch((error: unknown) => {
      $.ui.log(`headroom: wake failed: ${String(error)}`, { to: 'debug' })
    })
  })
}

type Live = { active: Active; grant: Grant; epoch: number }

let live: Live | null = null
let loading: Promise<Live> | null = null

const load = async ($: EngineInterface): Promise<Live> => {
  live = { active: await read($, levels), grant: await read($, grant), epoch: 0 }

  return live
}

const current = ($: EngineInterface) => {
  loading ??= load($).catch((error: unknown) => {
    loading = null
    $.ui.log(`headroom: its stored levels could not load: ${String(error)}`, { to: 'debug' })

    throw error
  })

  return loading
}

const actionOf = (state: Live) =>
  state.grant === 'blocked' ? 'block' : effective(state.active)

const isGating = ($: EngineInterface, state: Live | null): boolean => {
  try {
    return state !== null && actionOf(state) === 'block'
  } catch (error) {
    $.ui.log(`headroom: its stored levels are unreadable: ${String(error)}`, { to: 'debug' })

    return false
  }
}

const answerOf = (answer: string): Grant | null =>
  answer === 'Continue' ? 'granted' : answer === 'Block' ? 'blocked' : null

const measureNow = async (
  $: EngineInterface,
  config: Ladders,
  e: Pick<SessionUsage, 'context' | 'rateLimits'>,
  isToolCall: boolean,
): Promise<{ active: Active; lit: Latches }> => {
  const now = await $.clock.now()
  const previous = await read($, held)
  const active: Active = {
    context: contextHit(e.context.percent, config.context, previous, config.tuning),
    pace: paceHit(e.rateLimits, now, config.pace, previous, config.tuning),
  }
  const standing: Held = Object.fromEntries([
    ...(active.context === null ? [] : [['context', active.context.level.name]]),
    ...e.rateLimits.flatMap(limit => {
      const hit = windowHit(limit, now, config.pace, previous, config.tuning)

      return hit === null ? [] : [[limit.kind, hit.level.name]]
    }),
  ])

  await update($, held, () => standing)
  const state = await current($)
  const before = state.active

  state.active = active
  const hot = e.rateLimits.find(limit => limit.kind === 'five_hour')
  const hotReset = hot?.resetsAt === undefined ? NaN : Date.parse(hot.resetsAt)

  if (
    config.wakeAt > 0 &&
    hot?.resetsAt !== undefined &&
    hotReset > now &&
    hot.percentUsed >= config.wakeAt &&
    !isSameAs(await read($, armedFor), hot.resetsAt, config)
  ) {
    await arm($, config, hot.resetsAt, hot.percentUsed)
  }

  const kept = await read($, forecast)
  const stepped: Forecasts = Object.fromEntries(
    e.rateLimits.flatMap(limit => {
      const moved = step(kept[limit.kind], limit, now, config.tuning)

      return moved === undefined ? [] : [[limit.kind, moved]]
    }),
  )
  const stored = { ...kept, ...stepped }

  await update($, forecast, () => stored)
  await update($, reading, () => readingOf(e))

  const keptSamples = await read($, samples)
  const recorded: Samples = Object.fromEntries(
    e.rateLimits.flatMap(limit => {
      const next = record(keptSamples[limit.kind], limit, now, config.tuning)

      return next === undefined ? [] : [[limit.kind, next]]
    }),
  )

  await update($, samples, () => ({ ...keptSamples, ...recorded }))

  const told: string[] = []
  const lit: Latches = { ...(await read($, latches)) }

  e.rateLimits.forEach(limit => {
    const rule = usageRule(limit.kind, config.tuning)

    if (rule === undefined) {
      return
    }

    const rate = usageRate(recorded[limit.kind], limit, now, config.tuning)
    const { next, tell } = latch(lit[limit.kind] ?? DARK, rate, now, rule)

    lit[limit.kind] = next

    if (tell && rate !== null) {
      told.push(usageLine(limit.kind, rate, config.tuning))
    }
  })

  if (isToolCall) {
    const count = await update($, calls, prev => prev + 1)
    const kept = await update($, trail, prev => follow(prev, e.context.percent, config.tuning))
    const rise = contextRise(kept)
    const { next, tell } = latch(lit.context ?? DARK, rise, count, contextRule(config.tuning))

    lit.context = next

    if (tell && rise !== null) {
      told.push(contextLine(rise, kept.length - 1))
    }
  }

  await update($, latches, () => lit)

  const moved = Object.entries(stepped).some(
    ([kind, one]) => kept[kind]?.used !== one?.used || kept[kind]?.resetsAt !== one?.resetsAt,
  )

  if (moved) {
    await $.store.set(STORE_KEY, stored).catch((error: unknown) => {
      $.ui.log(`headroom: the forecast could not be stored: ${String(error)}`, { to: 'debug' })
    })
    await $.store.set(SAMPLES_KEY, await read($, samples)).catch((error: unknown) => {
      $.ui.log(`headroom: the burst samples could not be stored: ${String(error)}`, { to: 'debug' })
    })
  }

  await update($, levels, () => active)

  if (!sameGate(before, active)) {
    state.epoch += 1
    state.grant = 'pending'
    await update($, grant, () => 'pending')
  }

  if (!sameLevels(before, active)) {
    if (atLeast(effective(active), 'alert')) {
      const text = loud(active, readingsOf({ ...(await bandOf($, config, readingOf(e))), now }))
      await update($, pending, () => text)
    } else if (atLeast(effective(before), 'alert')) {
      await update($, pending, () => null)
    }
  }

  if (told.length > 0) {
    await update($, pending, text => [...(text === null ? [] : [text]), ...told].join('\n'))
  }

  const keep = keepOf(await read($, latches), await read($, held))
  const shot = JSON.stringify(keep)

  if (shot !== saved) {
    await $.store
      .set(KEPT_KEY, keep)
      .then(() => {
        saved = shot
      })
      .catch((error: unknown) => {
        $.ui.log(`headroom: the burst state could not be stored: ${String(error)}`, { to: 'debug' })
      })
  }

  return { active, lit }
}

let queue: Promise<unknown> = Promise.resolve()

const enqueue = <T,>(job: () => Promise<T>): Promise<T> => {
  const run = queue.then(job)

  queue = run.catch(() => undefined)

  return run
}

type Facts = { paths: Paths; pid: number; procStart: string | null; startedAt: string | null; writer: string }

const KNOWN: readonly string[] = Object.values(KIND)
const NOTE = 'headroom: the shared file'
const MINUTE = 60_000
const DAY = 86_400_000

let facts: Facts | null = null
let lastShot = ''
let lastWindows = ''
let beating: { cancel: () => void } | null = null
let working: SessionEntry['state'] = 'idle'
const written = new Map<string, Facts>()

const fieldOf = (value: unknown, key: string): unknown => (value as Record<string, unknown> | null | undefined)?.[key]

const timeOf = (value: unknown): string | null => {
  const ms = typeof value === 'number' || typeof value === 'string' ? new Date(value).getTime() : NaN

  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

const recordOf = async ($: EngineInterface, paths: Paths, pid: number): Promise<unknown> =>
  JSON.parse(await $.fs.read(`${paths.root}/sessions/${pid}.json`))

const resolveFacts = async ($: EngineInterface): Promise<Facts> => {
  const paths = pathsOf({
    configDir: await $.env.get('CLAUDE_CONFIG_DIR'),
    home: await $.env.get('HOME'),
    userProfile: await $.env.get('USERPROFILE'),
  })

  if (paths === null) {
    throw new Error('no folder variable is set')
  }

  const pid = Number((await $.process.hookEnv()).CLAUDE_PID)

  if (!Number.isInteger(pid)) {
    throw new Error('CLAUDE_PID is not a whole number')
  }

  const record = await recordOf($, paths, pid)
  const procStart = fieldOf(record, 'procStart')
  const writer = fieldOf(JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)), 'version')

  if (typeof writer !== 'string') {
    throw new Error('plugin.json has no version')
  }

  return {
    paths,
    pid,
    procStart: procStart === undefined || procStart === null ? null : String(procStart),
    startedAt: timeOf(fieldOf(record, 'startedAt')),
    writer,
  }
}

const factsOf = async ($: EngineInterface): Promise<Facts | null> => {
  try {
    facts ??= await resolveFacts($)
  } catch (error) {
    $.ui.log(`${NOTE} could not be set up: ${String(error)}`, { to: 'debug' })
  }

  return facts
}

const staleOf = async ($: EngineInterface, known: Facts, now: number) => {
  const days = await $.settings.read({ key: 'cleanupPeriodDays' })

  return async (entry: SessionEntry, id: string): Promise<boolean> => {
    const record = await recordOf($, known.paths, entry.pid).catch((error: unknown) => {
      $.ui.log(`${NOTE} drops ${id}: its Claude Code record could not be read: ${String(error)}`, { to: 'debug' })

      return null
    })

    return (
      fieldOf(record, 'sessionId') !== id || (typeof days === 'number' && now - Date.parse(entry.aliveAt) > days * DAY)
    )
  }
}

const windowsShotOf = (limits: SessionUsage['rateLimits']): string =>
  JSON.stringify(limits.filter(limit => KNOWN.includes(limit.kind)).map(limit => [limit.kind, Math.floor(limit.percentUsed), limit.resetsAt]))

const shotOf = (active: Active, lit: Latches): string =>
  JSON.stringify({
    state: working,
    level: active.context?.level.name ?? 'ok',
    bursts: [lit.context?.isOn ?? false, ...Object.values(KIND).map(kind => lit[kind]?.isOn ?? false)],
  })

const shareNow = async (
  $: EngineInterface,
  config: Ladders,
  usage: { context: SessionUsage['context']; rateLimits: SessionUsage['rateLimits'] | null },
  view: { active: Active; lit: Latches },
  isBeat: boolean,
): Promise<void> => {
  const known = await factsOf($)

  if (known === null) {
    return
  }

  const id = await $.session.id()
  const now = await $.clock.now()
  const shot = shotOf(view.active, view.lit)
  const windowsShot = usage.rateLimits === null ? lastWindows : windowsShotOf(usage.rateLimits)

  if (!isBeat && shot === lastShot && windowsShot === lastWindows) {
    return
  }

  lastShot = shot
  lastWindows = windowsShot
  written.set(id, known)
  const stamp = new Date(now).toISOString()
  const switched = await read($, switchedAt).catch((error: unknown) => {
    $.ui.log(`${NOTE} could not read the switch time: ${String(error)}`, { to: 'debug' })

    return null
  })
  const session: SessionEntry = {
    pid: known.pid,
    procStart: known.procStart,
    cwd: await $.session.cwd(),
    startedAt: switched ?? known.startedAt ?? stamp,
    aliveAt: stamp,
    updatedAt: stamp,
    state: working,
    context: {
      percent: usage.context.percent ?? null,
      tokens: usage.context.tokens ?? null,
      window: usage.context.window,
      level: view.active.context?.level.name ?? 'ok',
      fresh: null,
      burst: view.lit.context?.isOn ?? false,
    },
    cache: { state: null, expiresAt: null, lifetime: null, rewrites: null },
  }
  const windows = Object.fromEntries(
    (usage.rateLimits ?? []).flatMap(limit => (limit.resetsAt === undefined ? [] : [[limit.kind, { used: limit.percentUsed, resetsAt: limit.resetsAt }]])),
  )

  await commitShared(
    $,
    known.paths,
    { id, session, windows, now, isBeat },
    isBeat ? await staleOf($, known, now) : () => Promise.resolve(false),
    known.writer,
    config.tuning,
  )

  heartbeat($, config)
}

const heartbeat = ($: EngineInterface, config: Ladders): void => {
  beating ??= $.clock.every(MINUTE, () => {
    enqueue(async () => {
      const latest = await $.session.usage()

      await shareNow($, config, { context: latest.context, rateLimits: null }, { active: await read($, levels), lit: await read($, latches) }, true)
    }).catch((error: unknown) => {
      $.ui.log(`${NOTE} heartbeat failed: ${String(error)}`, { to: 'debug' })
    })
  })
}

const shareAfterState = async ($: EngineInterface, config: Ladders): Promise<void> => {
  const usage = await $.session.usage()

  await shareNow($, config, { context: usage.context, rateLimits: null }, { active: await read($, levels), lit: await read($, latches) }, false)
}

const leave = async ($: EngineInterface, config: Ladders, known: Facts, id: string): Promise<void> => {
  lastShot = ''
  await commitShared(
    $,
    known.paths,
    { id, session: null, windows: {}, now: await $.clock.now(), isBeat: false },
    () => Promise.resolve(false),
    known.writer,
    config.tuning,
  )
}

const measure = (
  $: EngineInterface,
  config: Ladders,
  e: Pick<SessionUsage, 'context' | 'rateLimits'>,
  isToolCall = false,
) =>
  enqueue(async () => {
    const view = await measureNow($, config, e, isToolCall)

    await shareNow($, config, e, view, false).catch((error: unknown) => {
      $.ui.log(`${NOTE} could not be updated: ${String(error)}`, { to: 'debug' })
    })
  })

const begin = async ($: EngineInterface, id: string) => {
  if ((await read($, implementers))[id] !== undefined) {
    return
  }

  const info = (await $.agent.list()).find(one => one.id === id)

  if (info === undefined) {
    return
  }

  const seed = refresh({ id, label: '', began: contextOf(info), context: 0, lastAt: null, ttlMs: 0, reportedAt: 0, calledAt: 0 }, info, 0)

  await update($, implementers, all => ({ [id]: seed, ...all }))
}

const DONE: readonly AgentStatus[] = ['idle', 'completed', 'failed', 'killed']

const notesFor = async ($: EngineInterface, id: string): Promise<string> => {
  const listed = await $.agent.list()
  const now = await $.clock.now()
  const info = listed.find(one => one.id === id)
  const all = await update($, implementers, prev => {
    const mine = prev[id]

    if (mine === undefined) {
      return prev
    }

    return { ...prev, [id]: info === undefined ? { ...mine, reportedAt: now } : refresh(mine, info, now) }
  })
  const idle: Implementers = Object.fromEntries(
    Object.entries(idleOf(all)).filter(([key]) => {
      const status = listed.find(other => other.id === key)?.status

      return key === id || status === undefined || DONE.includes(status)
    }),
  )

  return notesOf(idle, now, ms => clockAt(ms, now, offset))
}

let ticking: { cancel: () => void } | null = null
let tracks = 0

const leftOf = async ($: EngineInterface, config: Ladders): Promise<number | null> => {
  const newest = config.agentsNote ? newestIdle(await read($, implementers)) : undefined
  const deadline = newest === undefined ? null : deadlineOf(newest)
  const now = await $.clock.now()

  return deadline === null || !isWarm(deadline, now) ? null : deadline - now
}

const track = async ($: EngineInterface, config: Ladders): Promise<void> => {
  tracks += 1
  const mine = tracks
  const left = await leftOf($, config).catch((error: unknown) => {
    if (mine === tracks) {
      ticking?.cancel()
      ticking = null
    }

    throw error
  })

  if (mine !== tracks) {
    return
  }

  ticking?.cancel()
  ticking =
    left === null
      ? null
      : $.clock.after(left < MINUTE ? left : (left % MINUTE) + 1, () => {
          update($, tick, n => n + 1)
            .then(() => (mine === tracks ? track($, config) : undefined))
            .catch((error: unknown) => {
              $.ui.log(`headroom: the band could not be redrawn: ${String(error)}`, { to: 'debug' })
            })
        })
}

const stamp = async ($: EngineInterface, config: Ladders, id: string) => {
  if ((await read($, implementers))[id] === undefined) {
    return
  }

  const now = await $.clock.now()

  await update($, implementers, prev => {
    const mine = prev[id]

    return mine === undefined ? prev : { ...prev, [id]: { ...mine, calledAt: now } }
  })
  await track($, config)
}

const REF = / \[[^\]]*\]$/

const resumed = async ($: EngineInterface, config: Ladders, to: unknown) => {
  if (typeof to !== 'string') {
    return
  }

  const all = await read($, implementers)
  const key = to.replace(REF, '')
  const ids = all[key] !== undefined ? [key] : (await $.agent.list()).filter(one => one.name === key).map(one => one.id)

  for (const id of ids) {
    await stamp($, config, id)
  }
}

const take = async ($: EngineInterface): Promise<string | null> => {
  let taken: string | null = null

  await update($, pending, text => {
    taken = text

    return null
  })

  return taken
}

export const register: Register = (on, options) => {
  const config = ladders(options)
  let asking: { epoch: number; answer: Promise<Grant | null> } | null = null

  on('session.start', async ($, e, next) => {
    const stored = (await loadStored($, STORE_KEY, isForecasts, 'forecast', 'is')) ?? {}

    await update($, forecast, () => stored)

    const kept = (await loadStored($, SAMPLES_KEY, isSamples, 'burst samples', 'are')) ?? {}

    await update($, samples, () => kept)

    const state = await loadStored($, KEPT_KEY, isKept, 'burst state', 'is')

    if (state !== undefined) {
      const restored = keepOf(state.latches, state.held)

      saved = JSON.stringify(restored)
      await update($, latches, () => restored.latches)
      await update($, held, () => restored.held)
    }

    const isFull = await $.store.get('details').catch((error: unknown) => {
      $.ui.log(`headroom: the details toggle could not be read: ${String(error)}`, { to: 'debug' })

      return false
    })

    await update($, details, () => isFull === true)

    const armed = await read($, armedFor)

    if (armed !== null) {
      const now = await $.clock.now()
      const limits = await $.session.usage().then(
        usage => usage.rateLimits,
        (error: unknown) => {
          $.ui.log(`headroom: the usage read at session start failed: ${String(error)}`, { to: 'debug' })

          return []
        },
      )
      const hot = limits.find(limit => limit.kind === 'five_hour' && isSameAs(armed, limit.resetsAt, config))
      const latest = Math.max(Date.parse(armed.resetsAt), Date.parse(hot?.resetsAt ?? armed.resetsAt))
      const isStillDue = config.wakeAt > 0 && armed.used >= config.wakeAt && latest + config.tuning.wakeDelay > now

      if (isStillDue) {
        await arm($, config, armed.resetsAt, armed.used)
      } else {
        await update($, armedFor, () => null)
      }
    }

    await $.command.register({
      name: 'headroom',
      description: 'Show context, rate-limit windows, pace and run-out time',
    })

    await track($, config).catch((error: unknown) => {
      $.ui.log(`headroom: the band redraw could not be armed: ${String(error)}`, { to: 'debug' })
    })
    heartbeat($, config)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    tracks += 1
    ticking?.cancel()
    ticking = null

    if (e.reason === 'clear') {
      timer?.cancel()
      timer = null
      await update($, armedFor, () => null)
    }

    if (e.reason !== 'clear' && e.reason !== 'resume') {
      beating?.cancel()
      beating = null
    }

    if (e.reason === 'clear' || e.reason === 'resume') {
      const at = new Date(await $.clock.now()).toISOString()

      await update($, switchedAt, () => at).catch((error: unknown) => {
        $.ui.log(`${NOTE} could not keep the switch time: ${String(error)}`, { to: 'debug' })
      })
    }

    const known = written.get(e.sessionId)

    if (known !== undefined) {
      written.delete(e.sessionId)
      await enqueue(() => leave($, config, known, e.sessionId))
    }

    return next(e)
  })

  on('session.state', async ($, e, next) => {
    working = e.status
    await enqueue(() => shareAfterState($, config)).catch((error: unknown) => {
      $.ui.log(`${NOTE} could not be updated: ${String(error)}`, { to: 'debug' })
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await measure($, config, e)

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool === 'AskUserQuestion' || e.agentId !== undefined) {
      return next(e)
    }

    const state = await current($)
    const last = await read($, reading)
    const readings = readingsOf(await bandOf($, config, last))

    for (;;) {
      const action = actionOf(state)
      const reason = loud(state.active, readings)

      if (action === 'block') {
        return { deny: reason }
      }

      if (action !== 'ask' || (await $.session.surfaces()).length === 0) {
        return next(e)
      }

      const asked = state.epoch

      if (state.grant === 'granted') {
        return next(e)
      }

      if (asking?.epoch !== asked) {
        asking = {
          epoch: asked,
          answer: $.ui
            .ask(`${reason}\nBlock tools until this level changes?`, ['Continue', 'Block'])
            .then(answerOf)
            .catch((error: unknown) => {
              $.ui.log(`headroom: the ask got no answer: ${String(error)}`, { to: 'debug' })

              return null
            }),
        }
      }

      const chosen = await asking.answer

      if (state.epoch !== asked) {
        continue
      }

      asking = null

      if (chosen === null) {
        return next(e)
      }

      state.grant = chosen
      await update($, grant, () => chosen)
    }
  }).catch(($, e, next) => {
    if (next.called) {
      return next(e)
    }

    if (isGating($, live)) {
      return {
        deny: 'headroom: its guard failed while block was on, so tools stay blocked. Try again, or run /plugin disable headroom.',
      }
    }

    $.ui.log('headroom: its guard failed with no ask or block level active, so the call runs', {
      to: 'debug',
    })

    return next(e)
  })

  on('tool.call', { agentId: /./ }, async ($, e, next) => {
    const id = e.agentId

    if (id !== undefined) {
      if (EDITS.includes(e.tool)) {
        await begin($, id).catch((error: unknown) => {
          $.ui.log(`headroom: the implementer could not be recorded: ${String(error)}`, { to: 'debug' })
        })
      }

      await stamp($, config, id).catch((error: unknown) => {
        $.ui.log(`headroom: the tool call could not be stamped: ${String(error)}`, { to: 'debug' })
      })
    }

    return next(e)
  })

  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const result = await next(e)

    if (e.agentId === undefined && e.tool === 'SendMessage' && result.deny === undefined && result.isError !== true) {
      await resumed($, config, e.to).catch((error: unknown) => {
        $.ui.log(`headroom: the resumed agent could not be stamped: ${String(error)}`, { to: 'debug' })
      })
    }

    return result
  })

  on('agent.report', async ($, e, next) => {
    const result = await next(e)
    const notes = await notesFor($, e.agentId).catch((error: unknown) => {
      $.ui.log(`headroom: the resume note could not be made: ${String(error)}`, { to: 'debug' })

      return ''
    })

    await track($, config).catch((error: unknown) => {
      $.ui.log(`headroom: the band redraw could not be armed: ${String(error)}`, { to: 'debug' })
    })

    if (result.consumed !== undefined || e.parentAgentId !== undefined || !config.agentsNote || notes === '') {
      return result
    }

    return { ...result, text: `${result.text}\n\n${notes}` }
  })

  on('prompt.submit', async ($, e, next) => {
    const text = await take($)

    if (text === null) {
      return next(e)
    }

    return next({ ...e, context: [...(e.context ?? []), text] })
  })

  on('classic.PostToolUse', async ($, e, next) => {
    const ran = await next(e)

    await $.session
      .usage()
      .then(usage => measure($, config, usage, true))
      .catch((error: unknown) => {
        $.ui.log(`headroom: the reading after a tool could not be taken: ${String(error)}`, { to: 'debug' })
      })
    const text = await take($)

    if (text === null) {
      return ran
    }

    return { ...ran, additionalContext: [...(ran.additionalContext ?? []), text] }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const below = await next(e).catch((error: unknown) => {
      $.ui.log(`headroom: nothing drew beneath the band: ${String(error)}`, { to: 'debug' })

      return undefined
    })
    await read($, tick)
    const band = await bandOf($, config, await read($, reading))
    const isFull = await read($, details)
    const footer = isFull ? summary(readingsOf(band)) : ''
    const rows = isFull ? [[{ text: 'headroom' }], [{ text: ' ' }], ...full(band)] : [compact(band)]
    const toggle = async () => {
      const shown = await update($, details, open => !open)

      await $.store.set('details', shown).catch((error: unknown) => {
        $.ui.log(`headroom: the details toggle could not be stored: ${String(error)}`, { to: 'debug' })
      })
    }
    const { Box, Text, Button } = $.ui.resolve(e)
    const row = (spans: readonly Span[], i: number) => (
      <Text key={`band-${i}`} wrap="truncate-end">
        {spans.map((span, j) => (
          <Text key={`span-${j}`} color={span.color}>
            {span.text}
          </Text>
        ))}
      </Text>
    )
    const mine = (
      <Box flexDirection="column">
        {rows.map((spans, i) =>
          i === 0 ? (
            <Box key="band-head" flexDirection="row">
              {row(spans, i)}
              <Box flexGrow={1} />
              <Button key="details" plain label="[-]" onPress={toggle} />
            </Box>
          ) : (
            row(spans, i)
          ),
        )}
        {footer === '' ? null : <Text key="band-gap"> </Text>}
        {footer === '' ? null : (
          <Text key="band-summary" color="subtle" wrap="wrap">
            {footer}
          </Text>
        )}
      </Box>
    )

    return below === undefined ? mine : <Box flexDirection="column">{mine}{below}</Box>
  })

  on('command.run', { command: 'headroom' }, async $ => ({
    text: await $.session.usage().then(async usage => report(await bandOf($, config, readingOf(usage)))),
    isTextDisplayOnly: true,
  }))
}
