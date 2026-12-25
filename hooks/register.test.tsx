import { describe, expect, mock, test } from 'claude-code/testing'
import type { AgentInfo, AgentReportInput, AgentReportResult, Args, Hook, On, PluginOptions, RenderSurface, SessionRateLimit, SessionUsage, ToolCallResult, TurnUsage } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { parseShared, pathsOf } from './state'
import type { SessionEntry, Shared } from './state'
import type { Armed } from '../types'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 23, 12)
const resetIn = (ms: number) => new Date(NOW + ms).toISOString()

type Files = Record<string, { text: string; version: number }>

const putFile = (files: Files, path: string, text: string): void => {
  files[path] = { text, version: (files[path]?.version ?? 0) + 1 }
}

const MANIFEST = '{"version":"1.2.0"}'

type Disk = 'fs.exists' | 'fs.stat' | 'fs.read' | 'fs.write' | 'fs.copy' | 'fs.rename'

const diskOf = (files: Files, manifest = MANIFEST): { [E in Disk]: Hook<E> } => ({
  'fs.exists': (_, e) => ({ value: files[e.path] !== undefined }),
  'fs.stat': (_, e) =>
    files[e.path] === undefined
      ? { deny: 'ENOENT' }
      : { value: { kind: 'file' as const, size: files[e.path]?.text.length ?? 0, mtimeMs: NOW, isLink: false, version: files[e.path]?.version } },
  'fs.read': (_, e) => {
    if (e.path.endsWith('/.claude-plugin/plugin.json')) {
      return { value: manifest }
    }

    return files[e.path] === undefined ? { deny: 'ENOENT' } : { value: files[e.path]?.text ?? '' }
  },
  'fs.write': (_, e) => {
    const current = files[e.path]?.version ?? 0

    if (current !== e.ifVersion) {
      return { value: { isSet: false, version: current } }
    }

    putFile(files, e.path, e.text)

    return { value: { isSet: true, version: files[e.path]?.version ?? 0 } }
  },
  'fs.copy': (_, e) => {
    putFile(files, e.to, files[e.from]?.text ?? '')

    return { value: undefined }
  },
  'fs.rename': (_, e) => {
    putFile(files, e.to, files[e.from]?.text ?? '')
    delete files[e.from]

    return { value: undefined }
  },
})

type Simulated =
  | Disk
  | 'session.start'
  | 'session.end'
  | 'session.state'
  | 'session.measure'
  | 'session.usage'
  | 'session.id'
  | 'session.cwd'
  | 'session.surfaces'
  | 'command.register'
  | 'process.hookEnv'
  | 'settings.read'
  | 'store.get'
  | 'store.set'
  | 'ui.log'
  | 'classic.PostToolUse'
  | 'prompt.submit'
  | 'tool.call'
  | 'agent.list'
  | 'agent.report'

type Overrides = { [E in Simulated]?: Hook<E> }

type World = { files?: Files; stored?: Record<string, unknown>; env?: Record<string, string>; start?: Args<'session.start'> }

const HOME_DIR = '/home/person'

const simulate = async ($: Engine, on: On, over: Overrides = {}, world: World = {}) => {
  const clock = mock.clock(on, { now: NOW })
  const logs: string[] = []
  const files = world.files ?? {}
  const env = world.env ?? { HOME: HOME_DIR }
  const store: Record<string, unknown> = { ...world.stored }
  const last: Pick<SessionUsage, 'context' | 'rateLimits'> = { context: { window: 1_000_000 }, rateLimits: [] }
  const root = pathsOf({ configDir: env.CLAUDE_CONFIG_DIR, home: env.HOME, userProfile: env.USERPROFILE })?.root
  const disk = diskOf(files)

  if (root !== undefined) {
    putFile(files, `${root}/sessions/4242.json`, JSON.stringify({ pid: 4242, sessionId: 'sess-1', procStart: '98765', startedAt: NOW - HOUR }))
  }

  mock.env(on, env)
  on('fs.exists', over['fs.exists'] ?? disk['fs.exists'])
  on('fs.stat', over['fs.stat'] ?? disk['fs.stat'])
  on('fs.read', over['fs.read'] ?? disk['fs.read'])
  on('fs.write', over['fs.write'] ?? disk['fs.write'])
  on('fs.copy', over['fs.copy'] ?? disk['fs.copy'])
  on('fs.rename', over['fs.rename'] ?? disk['fs.rename'])
  on('session.start', over['session.start'] ?? ((_, e) => ({ cwd: e.cwd })))
  on('session.end', over['session.end'] ?? ((_, e) => ({ sessionId: e.sessionId })))
  on('session.state', over['session.state'] ?? ((_, e) => ({ status: e.status })))
  on(
    'session.measure',
    over['session.measure'] ??
      ((_, e) => {
        last.context = e.context
        last.rateLimits = e.rateLimits

        return { changed: e.changed }
      }),
  )
  on('session.usage', over['session.usage'] ?? (() => ({ value: { startedAt: NOW, context: last.context, rateLimits: last.rateLimits } })))
  on('session.id', over['session.id'] ?? (() => ({ value: 'sess-1' })))
  on('session.cwd', over['session.cwd'] ?? (() => ({ value: '/work' })))
  on('session.surfaces', over['session.surfaces'] ?? (() => ({ value: ['terminal'] })))
  on('command.register', over['command.register'] ?? (() => ({ value: { command: 'headroom' } })))
  on('process.hookEnv', over['process.hookEnv'] ?? (() => ({ value: { CLAUDE_PID: '4242' } })))
  on('settings.read', over['settings.read'] ?? (() => ({ value: { cleanupPeriodDays: undefined } })))
  on('store.get', over['store.get'] ?? ((_, e) => ({ value: store[e.key] })))
  on(
    'store.set',
    over['store.set'] ??
      ((_, e) => {
        store[e.key] = e.value

        return { value: undefined }
      }),
  )
  on(
    'ui.log',
    over['ui.log'] ??
      ((_, e) => {
        logs.push(e.text)

        return { value: undefined }
      }),
  )
  on('classic.PostToolUse', over['classic.PostToolUse'] ?? (() => ({})))
  on('prompt.submit', over['prompt.submit'] ?? ((_, e) => ({ text: e.text })))
  on('tool.call', over['tool.call'] ?? (() => ({ result: {} })))
  on('agent.list', over['agent.list'] ?? (() => ({ value: [] })))
  on('agent.report', over['agent.report'] ?? ((_, e) => ({ text: e.text })))
  await $.session.start(world.start ?? { cwd: '/', surface: 'terminal', isInteractive: true })

  return { clock, logs, files, store }
}

const about = (logs: readonly string[], subjects: readonly string[]): string[] =>
  logs.filter(line => subjects.some(subject => line.startsWith(subject)))

const usage =
  (percent: number | undefined, rateLimits: SessionRateLimit[]): Hook<'session.usage'> =>
  () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent }, rateLimits } })

const run = ($: Engine) =>
  $.command.run({
    command: 'headroom',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })

test('the command reports context, windows and pace', async ($, on) => {
  await simulate($, on, {
    'session.usage': usage(67, [
      { kind: 'five_hour', percentUsed: 30, resetsAt: resetIn(2.5 * HOUR) },
      { kind: 'seven_day', percentUsed: 40, resetsAt: resetIn(84 * HOUR) },
    ]),
  })

  const { text } = await run($)

  const lines = text?.split('\n') ?? []

  expect(lines.slice(0, 4)).toEqual([
    'context  67%  hot <75%',
    '5h       30%  pace -57%  ok <20%          out ·',
    '7d       40%  pace -33%  ok <20%          out ·',
    '',
  ])
  expect(lines[4]).toMatch(/^Context is hot at 67%\. The 5h window is ok at -57% pace and lasts to its reset at \d\d:\d\d\. The 7d window is ok at -33% pace and lasts to its reset on \w+ at \d\d:\d\d\.$/)
})

test('the command says why pace is missing', async ($, on) => {
  await simulate($, on, { 'session.usage': usage(10, []) })

  const { text } = await run($)

  expect(text).toContain('context  10%  ok <45%')
  expect(text).toContain('no rate-limit windows (no subscription)')
})

const BAND = {
  plugin: 'headroom',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

const submit = ($: Engine, text: string) =>
  $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

const harness = async ($: Engine, on: On, over: Overrides = {}, world: World = {}) => {
  const toasts: string[] = []
  const contexts: (readonly string[] | undefined)[] = []

  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const { logs } = await simulate(
    $,
    on,
    {
      'prompt.submit': (_, e) => {
        contexts.push(e.context)

        return { text: e.text }
      },
      ...over,
    },
    world,
  )

  const measure = (percent: number | undefined, rateLimits: SessionRateLimit[] = []) =>
    $.session.measure({ context: { window: 1_000_000, percent }, rateLimits, changed: ['context'] })

  return { toasts, contexts, logs, measure }
}

const WARM_50 = 'headroom: context warm 50%: consider a fresh session at the next natural stop point'

test('headroom shows no toast', async ($, on) => {
  const { toasts, measure } = await harness($, on)

  await measure(50)
  await measure(80, [{ kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }])

  expect(toasts).toEqual([])
})

test('a rise past alert queues one line', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await measure(52)
  await submit($, 'hi')

  expect(contexts).toEqual([[WARM_50]])
})

test('the line reaches the model once', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'hi')
  await submit($, 'again')

  expect(contexts).toEqual([[WARM_50], undefined])
})

test('a finished tool refreshes the level mid-turn', async ($, on) => {
  await harness($, on, { 'session.usage': usage(50, []) })

  const after = await $.classic.PostToolUse({
    tool_name: 'Bash',
    tool_input: {},
    tool_response: {},
    tool_use_id: 't1',
  })

  expect(after.additionalContext).toEqual([WARM_50])
})

test('parallel tool results raise one notice', async ($, on) => {
  await harness($, on, { 'session.usage': usage(50, []) })
  const result = (id: string) =>
    $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

  const ran = await Promise.all([result('t1'), result('t2'), result('t3')])

  expect(ran.flatMap(one => one.additionalContext ?? [])).toEqual([WARM_50])
})

const failFirstLoad = (on: On) => {
  const gets = { levels: 0, grant: 0 }

  on('state.get', (_, e, next) => {
    if (e.key === 'grant') {
      gets.grant += 1
    }

    if (e.key !== 'levels') {
      return next(e)
    }

    gets.levels += 1

    if (gets.levels === 1) {
      return { deny: 'disk busy' }
    }

    return next(e)
  })

  return gets
}

const toolResult = ($: Engine, id: string) =>
  $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

test('[Success] When: the first load of the stored levels fails and the second works ; Should: report levels again', async ($, on) => {
  failFirstLoad(on)
  const { logs } = await harness($, on, { 'session.usage': usage(50, []) })

  const first = await toolResult($, 't1')
  const second = await toolResult($, 't2')

  expect(logs.filter(text => text.includes('its stored levels could not load') && text.includes('disk busy'))).toHaveLength(1)
  expect(first.additionalContext).toBeUndefined()
  expect(second.additionalContext).toEqual([WARM_50])
})

test('[Success] When: two readings wait on one retried load ; Should: load once', async ($, on) => {
  const gets = failFirstLoad(on)

  await harness($, on, { 'session.usage': usage(50, []) })
  await toolResult($, 't1')
  const before = gets.grant

  await Promise.all([toolResult($, 't2'), toolResult($, 't3')])

  expect(gets.grant - before).toBe(1)
})

test('[Success] When: a window moves ; Should: store the burst samples only then', async ($, on) => {
  const samples: unknown[] = []
  const used = { now: 40, reset: resetIn(2.5 * HOUR) }
  on('ui.toast', () => ({ value: undefined }))
  const { clock } = await simulate($, on, {
    'session.usage': () => ({
      value: {
        startedAt: NOW,
        context: { window: 1_000_000, percent: 10 },
        rateLimits: [{ kind: 'five_hour', percentUsed: used.now, resetsAt: used.reset }],
      },
    }),
    'store.set': (_, e) => {
      if (e.key === 'samples') {
        samples.push(e.value)
      }

      return { value: undefined }
    },
  })
  const result = (id: string) =>
    $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

  await result('t1')
  await result('t2')
  used.now = 41
  await clock.advance(60_000)
  await result('t3')
  used.reset = resetIn(3 * HOUR)
  await result('t4')

  expect(samples).toHaveLength(3)
})

test('a burst tells the model when it lights, keeps quiet in its pause, and tells again when worse', async ($, on) => {
  const fill = { now: 30 }
  on('ui.toast', () => ({ value: undefined }))
  const { clock } = await simulate($, on, {
    'session.usage': () => ({
      value: { startedAt: NOW, context: { window: 1_000_000, percent: fill.now }, rateLimits: [] },
    }),
  })
  const notes: (readonly string[] | undefined)[] = []
  const result = async (percent: number) => {
    fill.now = percent
    await clock.advance(1_000)
    const ran = await $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: `t${percent}` })

    notes.push(ran.additionalContext)
  }

  await result(30)
  await result(41)
  await result(20)
  await result(21)
  await result(22)
  await result(33)
  await result(45)

  expect(notes).toEqual([
    undefined,
    ['headroom: context burst, up 11% in the last 1 tool call'],
    undefined,
    undefined,
    undefined,
    undefined,
    [
      'headroom: context warm 45%: consider a fresh session at the next natural stop point\nheadroom: context burst, up 25% in the last 4 tool calls',
    ],
  ])
})

test('the line reaches the model mid-turn', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  const after = await $.classic.PostToolUse({
    tool_name: 'Bash',
    tool_input: {},
    tool_response: {},
    tool_use_id: 't1',
  })
  await submit($, 'hi')

  expect(after.additionalContext).toEqual([WARM_50])
  expect(contexts).toEqual([undefined])
})

test('a fall back to ok tells nothing', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'hi')
  await measure(10)
  await submit($, 'again')

  expect(contexts).toEqual([[WARM_50], undefined])
})

const HOT_67 = 'headroom: context hot 67%: finish the current piece only, then start a fresh session'

test('every change into alert reaches the model', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'a')
  await measure(67)
  await submit($, 'b')
  await measure(50)
  await submit($, 'c')

  expect(contexts).toEqual([[WARM_50], [HOT_67], [WARM_50]])
})

test('a rise to a level set to none tells nothing', { options: { context_warm_action: 'none' } }, async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(50)
  await submit($, 'hi')

  expect(contexts).toEqual([undefined])
})

test('a pace line carries its run-out time', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 62, resetsAt: resetIn(2.5 * HOUR) }])
  await submit($, 'hi')

  expect(contexts).toEqual([['headroom: 5h pace hot +63%, out in 1h31: show the pace and ask before starting long work']])
})

test('[Success] When: a reading arrives ; Should: write the burst samples and no forecast key', async ($, on) => {
  const stored: unknown[] = []
  const samples: unknown[] = []
  on('ui.toast', () => ({ value: undefined }))
  await simulate($, on, {
    'store.set': (_, e) => {
      if (e.key === 'forecast') {
        stored.push(e.value)
      } else if (e.key === 'samples') {
        samples.push(e.value)
      }

      return { value: undefined }
    },
  })

  const limit = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }
  await $.session.measure({ context: { window: 1_000_000, percent: 10 }, rateLimits: [limit], changed: ['rateLimits'] })

  expect(stored).toEqual([])
  expect(samples.at(-1)).toEqual({ five_hour: { resetsAt: limit.resetsAt, samples: [{ at: NOW, used: 81 }] } })
})

test('a jump to full is one transition', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(10)
  await measure(80)
  await submit($, 'hi')

  expect(contexts).toEqual([['headroom: context full 80%: stop now and start a fresh session']])
})

test('no reading, no level', async ($, on) => {
  const { contexts, measure } = await harness($, on)

  await measure(undefined)
  await submit($, 'hi')

  expect(contexts).toEqual([undefined])
})

test('the band always shows, above the rows beneath it', async ($, on) => {
  const { measure } = await harness($, on)

  for (const surface of ['terminal', 'desktop'] as const) {
    await measure(10)
    const band = await $.ui.mount({ ...BAND, surface })

    expect(await band.find({ type: 'Text', text: '●○○○' })).toBeDefined()
    expect(await band.find({ type: 'Text', text: 'engine' })).toBeDefined()
    await band.unmount()
  }
})

test('the details button toggles the full view', async ($, on) => {
  const { measure } = await harness($, on)

  await measure(10)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ key: 'details' }))?.props.label).toBe('[-]')

  await band.press({ key: 'details' })

  expect(await band.find({ type: 'Text', text: 'level  ok <45%' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: 'headroom' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: 'Context is ok at 10%.' })).toMatchObject({ props: { color: 'subtle' } })
  expect((await band.find({ key: 'details' }))?.props.label).toBe('[-]')

  await band.press({ key: 'details' })

  expect(await band.find({ type: 'Text', text: 'level  ok <45%' })).toBeUndefined()
  expect(await band.find({ type: 'Text', text: 'headroom' })).toBeUndefined()
  await band.unmount()
})

test('a stored toggle opens the full view', async ($, on) => {
  const { measure } = await harness($, on, {}, { stored: { details: true } })

  await measure(10)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(await band.find({ type: 'Text', text: 'now    10%' })).toBeDefined()
  await band.unmount()
})

test('the band yields to a survey', async ($, on) => {
  const { measure } = await harness($, on)

  await measure(50)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, hasSurvey: true } })

  expect(await band.find({ type: 'Text', text: /●/ })).toBeUndefined()
  await band.unmount()
})

const LIMIT_80 = 'headroom: context full 80%: stop now and start a fresh session'

const gate = async (
  $: Engine,
  on: On,
  answers: (string | Promise<string>)[] = [],
  surfaces: RenderSurface[] | 'broken' = ['terminal'],
) => {
  const asked: string[] = []
  const labels: string[] = []
  const ran: string[] = []

  on('ui.toast', () => ({ value: undefined }))
  const { logs } = await simulate(
    $,
    on,
    {
      'tool.call': async (_, e) => {
        if (e.tool !== 'AskUserQuestion') {
          ran.push(e.tool_use_id ?? e.tool)

          return { result: {} }
        }

        const question = e.questions[0]?.question ?? ''
        asked.push(question)
        labels.push(...(e.questions[0]?.options.map(option => option.label) ?? []))
        const answer = await (answers.shift() ?? 'Continue')

        return answer === 'dismiss'
          ? { deny: 'dismissed' }
          : { result: { questions: e.questions, answers: { [question]: answer } } }
      },
      'session.surfaces': () => {
        if (surfaces === 'broken') {
          return { deny: 'api changed' }
        }

        return { value: surfaces }
      },
    },
    { start: { cwd: '/', surface: surfaces === 'broken' ? 'terminal' : surfaces[0] ?? null, isInteractive: false } },
  )

  const measure = (percent: number, rateLimits: SessionRateLimit[] = []) =>
    $.session.measure({ context: { window: 1_000_000, percent }, rateLimits, changed: ['context'] })
  const call = (id: string, agentId?: string) =>
    $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: id, agentId })

  return { asked, labels, ran, logs, measure, call }
}

test('ask confirms once per level', async ($, on) => {
  const { asked, labels, ran, measure, call } = await gate($, on, ['Continue'])

  await measure(80)
  await call('a')
  await call('b')

  expect(asked).toHaveLength(1)
  expect(asked[0]).toContain(LIMIT_80)
  expect(asked[0]).toContain('Block tools until this level changes?')
  expect(labels).toEqual(['Continue', 'Block'])
  expect(ran).toEqual(['a', 'b'])
})

test('the Block answer blocks until the next transition', async ($, on) => {
  const { ran, measure, call } = await gate($, on, ['Block'])

  await measure(80)
  const first = await call('a')
  const second = await call('b')
  await measure(50)
  await call('c')

  expect(first.deny).toContain(LIMIT_80)
  expect(second.deny).toContain(LIMIT_80)
  expect(ran).toEqual(['c'])
})

test('a rise to another ask level asks again', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue', 'Continue'])
  const hot = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(2.5 * HOUR) }]

  await measure(10, hot)
  await call('a')
  await measure(80, hot)
  await call('b')

  expect(asked).toHaveLength(2)
})

test('block denies every call', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on)

  await measure(80)
  const got = await call('a')

  expect(got.deny).toContain(LIMIT_80)
  expect(asked).toEqual([])
  expect(ran).toEqual([])
})

test('AskUserQuestion is never gated', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { asked, measure } = await gate($, on)

  await measure(80)
  const got = await $.tool.call({
    tool: 'AskUserQuestion',
    questions: [{ question: 'Go on?', header: 'Go', options: [{ label: 'Yes', description: 'go on' }, { label: 'No', description: 'stop' }], multiSelect: false }],
  })

  expect(got.deny).toBeUndefined()
  expect(asked).toEqual(['Go on?'])
})

test('subagent calls pass', { options: { context_full_action: 'block' } }, async ($, on) => {
  const { ran, measure, call } = await gate($, on)

  await measure(80)
  await call('a', 'agent-1')

  expect(ran).toEqual(['a'])
})

test('a session no surface draws never asks', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, [], [])

  await measure(80)
  await call('a')

  expect(asked).toEqual([])
  expect(ran).toEqual(['a'])
})

test('a dismissed ask lets the call run and asks again', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['dismiss', 'Continue'])

  await measure(80)
  const first = await call('a')
  await call('b')

  expect(first.deny).toBeUndefined()
  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['a', 'b'])
})

test('parallel calls share one ask', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['Continue'])

  await measure(80)
  await Promise.all([call('a'), call('b')])

  expect(asked).toHaveLength(1)
  expect(ran.sort()).toEqual(['a', 'b'])
})

type TimerSetup = { armed?: { seed: Armed } | { raw: unknown }; submit?: 'broken' | { drop: string }; windows?: SessionRateLimit[]; down?: { now: boolean } }

const timer = async ($: Engine, on: On, setup: TimerSetup = {}) => {
  const { armed, submit, down = { now: false } } = setup
  const windows = setup.windows ?? [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(5 * HOUR) }]
  const toasts: string[] = []
  const prompts: string[] = []

  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  const stored = armed === undefined ? undefined : 'raw' in armed ? armed.raw : { shape: 'armed-2', value: armed.seed }
  let isWritten = false
  let kept: unknown
  let replay: unknown

  on('state.get', (_, e, next) => {
    if (replay !== undefined && e.key === 'armedFor') {
      const value = replay

      replay = undefined

      return { value: { value, version: 0 } }
    }

    if (isWritten || stored === undefined || e.key !== 'armedFor') {
      return next(e)
    }

    return { value: { value: stored, version: 0 } }
  })

  on('state.set', (_, e, next) => {
    if (e.key === 'armedFor') {
      isWritten = true
    }

    if (e.key === 'armedFor' && (e.value as { value: unknown }).value !== null) {
      kept = e.value
    }

    return next(e)
  })

  const { clock, logs } = await simulate($, on, {
    'prompt.submit': (_, e) => {
      if (submit === 'broken') {
        throw new Error('host gone')
      }

      if (submit !== undefined) {
        return { drop: submit.drop }
      }

      prompts.push(e.text)

      return { text: e.text }
    },
    'session.usage': () =>
      down.now
        ? { deny: 'usage down' }
        : { value: { startedAt: NOW, context: { window: 1_000_000, percent: 20 }, rateLimits: windows } },
  })

  const restart = () => {
    replay = kept

    return $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  }

  const measure = (percentUsed: number, resetsAt: string) =>
    $.session.measure({
      context: { window: 1_000_000, percent: 20 },
      rateLimits: [{ kind: 'five_hour', percentUsed, resetsAt }],
      changed: ['rateLimits'],
    })

  return { toasts, prompts, clock, logs, measure, restart }
}

test('[Success] When: the 5h window passes wake_at ; Should: arm the timer and wake at the reset', async ($, on) => {
  const { prompts, toasts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('5h window reset')
  expect(prompts[0]).toContain('context  20%  ok <45%')
  expect(toasts).toEqual([])
})

test('one timer per reset', async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await measure(81, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
})

test('wake_at 0 never arms', { options: { wake_at: 0 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(99, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toEqual([])
})

test('below wake_at never arms', async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(74, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toEqual([])
})

const ARMED = resetIn(HOUR / 2)
const HOT = [{ kind: 'five_hour', percentUsed: 80, resetsAt: ARMED }]

test('[Success] When: a reload finds the timer armed ; Should: re-arm and wake once', async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: HOT })

  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves 30 s later after arming ; Should: keep the armed timer and wake once', async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(HOUR + 30_000) }
  await measure(81, resetIn(HOUR + 30_000))
  await clock.advance(HOUR + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves 30 s earlier after arming ; Should: keep the armed timer and wake once', async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(HOUR - 30_000) }
  await measure(81, resetIn(HOUR - 30_000))
  await clock.advance(HOUR + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves exactly reset_jitter_minutes later after arming ; Should: keep the armed timer and wake once', async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(HOUR + 5 * 60_000) }
  await measure(81, resetIn(HOUR + 5 * 60_000))
  await clock.advance(HOUR + 6 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: resetsAt moves more than reset_jitter_minutes ; Should: re-arm for the new reset', async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)
  const moved = HOUR + 6 * 60_000

  await measure(80, resetIn(HOUR))
  await measure(81, resetIn(moved))
  await clock.advance(moved + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload sees the armed reset moved within the jitter ; Should: stay armed and wake once', async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: ARMED, used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR / 2 + 30_000) }],
  })

  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload comes after the armed time but before a later reset within the jitter ; Should: stay armed and wake once after the real reset', async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-30_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(2 * 60_000) }],
  })

  await clock.advance(3 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload comes before the armed time and after an earlier reset within the jitter ; Should: stay armed and wake once', async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(30_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(-30_000) }],
  })

  await clock.advance(90_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: the usage read fails inside the wake ; Should: let the next reading arm the timer again', async ($, on) => {
  const down = { now: false }
  const { prompts, clock, logs, measure } = await timer($, on, { down })

  await measure(80, resetIn(HOUR))
  down.now = true
  await clock.advance(HOUR + 60_000)
  down.now = false
  expect(logs.filter(text => text.includes('wake failed') && text.includes('usage down'))).toHaveLength(1)
  await measure(81, resetIn(HOUR + 3 * 60_000))
  await clock.advance(3 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: the timer fires while the current reset is the same reset and still ahead ; Should: re-arm for it and send no prompt yet', async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR + 3 * 60_000) }
  await clock.advance(HOUR + 60_000)
  expect(prompts).toEqual([])
  await clock.advance(3 * 60_000)
  expect(prompts).toHaveLength(1)
})

test('a drawn session asks even when not interactive', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'], ['desktop'])

  await measure(80)
  await call('a')

  expect(asked).toHaveLength(1)
})

test('an alert level does not ask again', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['Continue', 'Continue'])
  const tight = [{ kind: 'five_hour', percentUsed: 66, resetsAt: resetIn(2 * HOUR) }]

  await measure(80)
  await call('a')
  await measure(80, tight)
  await call('b')
  await measure(80)
  await call('c')

  expect(asked).toHaveLength(1)
  expect(ran).toEqual(['a', 'b', 'c'])
})

const deferred = () => {
  let resolve: (answer: string) => void = () => {}
  const promise = new Promise<string>(done => {
    resolve = done
  })

  return { promise, resolve }
}

const OVERRUN = [{ kind: 'five_hour', percentUsed: 100, resetsAt: resetIn(2.5 * HOUR) }]

test('an answer to an old level does not decide a new one', async ($, on) => {
  const open = deferred()
  const { asked, ran, measure, call } = await gate($, on, [open.promise, 'Continue'])

  await measure(80)
  const waiting = call('a')
  await measure(80, OVERRUN)
  open.resolve('Continue')
  await waiting

  expect(asked).toHaveLength(2)
  expect(asked[1]).toContain('pace over')
  expect(ran).toEqual(['a'])
})

test('a typed answer lets the call run and asks again', async ($, on) => {
  const { asked, ran, measure, call } = await gate($, on, ['maybe later', 'Continue'])

  await measure(80)
  const first = await call('a')
  await call('b')

  expect(first.deny).toBeUndefined()
  expect(asked).toHaveLength(2)
  expect(ran).toEqual(['a', 'b'])
})

const STORED_LIMIT = {
  context: { ladder: 'context', level: { name: 'full', at: 75, action: 'block' }, value: 80 },
  pace: null,
}

test('a value stored under another shape reads as no level', { options: { context_full_action: 'block' } }, async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels' ? { value: { value: STORED_LIMIT, version: 0 } } : next(e),
  )
  const { ran, call } = await gate($, on)

  const got = await call('a')

  expect(got.deny).toBeUndefined()
  expect(ran).toEqual(['a'])
})

test('a failing guard with no known level lets the call run', async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels' ? { value: { value: { shape: 'levels-1', value: null }, version: 0 } } : next(e),
  )
  const { ran, call } = await gate($, on)

  const got = await call('a')

  expect(got.deny).toBeUndefined()
  expect(ran).toEqual(['a'])
})

test('a malformed value under the same shape lets the call run', async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels'
      ? { value: { value: { shape: 'levels-2', value: { context: 'bad', pace: null } }, version: 0 } }
      : next(e),
  )
  const { ran, logs, call } = await gate($, on)

  await call('a')

  expect(ran).toEqual(['a'])
  expect(logs.some(text => text.includes('stored levels are unreadable'))).toBe(true)
})

test('a failing guard while an ask level is active lets the call run', async ($, on) => {
  const { ran, measure, call } = await gate($, on, [], 'broken')

  await measure(80)
  const got = await call('a')

  expect(got.deny).toBeUndefined()
  expect(ran).toEqual(['a'])
})

test('a failing guard while block is on keeps tools blocked', { options: { pace_over_action: 'block' } }, async ($, on) => {
  const broken = { now: false }
  on('state.get', (_, e, next) =>
    broken.now && e.key === 'reading' ? { value: { value: { context: 10, rateLimits: 5 }, version: 1 } } : next(e),
  )
  const { ran, measure, call } = await gate($, on)

  await measure(10, [{ kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }])
  broken.now = true
  const got = await call('a')

  expect(got.deny).toBe('headroom: its guard failed while block was on, so tools stay blocked. Try again, or run /plugin disable headroom.')
  expect(ran).toEqual([])
})

test('levels stored under the old names are dropped', async ($, on) => {
  on('state.get', (_, e, next) =>
    e.key === 'levels'
      ? { value: { value: { shape: 'levels-1', value: { context: { ladder: 'context', level: { name: 'critical', at: 65, action: 'ask' }, value: 66 }, pace: null } }, version: 1 } }
      : next(e),
  )
  const { asked, ran, call } = await gate($, on)

  await call('a')

  expect(asked).toEqual([])
  expect(ran).toEqual(['a'])
})

test('the command marks a window that reset since the last reading', async ($, on) => {
  await simulate($, on, { 'session.usage': usage(20, [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(-60_000) }]) })

  const { text } = await run($)

  expect(text).toContain('5h reset, no reading since')
  expect(text).not.toContain('80%')
})

test('the command labels a young window by its length', async ($, on) => {
  await simulate($, on, { 'session.usage': usage(20, [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(4.8 * HOUR) }]) })

  const { text } = await run($)

  expect(text).toContain('5h       3%   pace n/a')
  expect(text).toContain('out ·')
})

test('a reset already past never arms', async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(-60_000))
  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('a failed wake is logged', async ($, on) => {
  const { clock, logs, measure } = await timer($, on, { submit: 'broken' })

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(logs.some(text => text.includes('wake failed'))).toBe(true)
})

test('[Success] When: the wake prompt enters ; Should: log no wake line', async ($, on) => {
  const { clock, logs, measure, prompts } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
  expect(about(logs, ['headroom: wake'])).toEqual([])
})

test('[Fail] When: the wake prompt is dropped ; Should: log the reason at debug', async ($, on) => {
  const { clock, logs, measure } = await timer($, on, { submit: { drop: 'host gone' } })

  await measure(80, resetIn(HOUR))
  await clock.advance(HOUR + 60_000)

  expect(about(logs, ['headroom: wake'])).toEqual(['headroom: wake dropped: host gone'])
})

test('[Success] When: a reload comes under a raised wake_at ; Should: drop the timer', { options: { wake_at: 90 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: HOT })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: a reload comes after a reset but before its wake ; Should: wake once', async ($, on) => {
  const past = resetIn(-30_000)
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: past, used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: past }],
  })

  await clock.advance(HOUR)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reload comes once the wake of a past reset is due ; Should: drop the timer', async ($, on) => {
  const past = resetIn(-60_000)
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: past, used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: past }],
  })

  await clock.advance(HOUR)

  expect(prompts).toHaveLength(0)
})

test('[Success] When: no five_hour reading comes at start and the stored reset is ahead ; Should: wake once after the reset', async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await clock.advance(HOUR / 2 + 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: no reading comes at start and wake_at is above the stored use ; Should: send no prompt', { options: { wake_at: 90 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the usage read fails at start ; Should: log it, keep the stored timer and wake once', async ($, on) => {
  const down = { now: true }
  const { prompts, clock, logs } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, down })

  down.now = false
  await clock.advance(HOUR / 2 + 60_000)

  expect(logs.filter(text => text.includes('usage read at session start failed') && text.includes('usage down'))).toHaveLength(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: no reading comes at start and the stored wake is already due ; Should: send no prompt', async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: resetIn(-60_000), used: 80 } }, windows: [] })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the start reading already shows a new 5h window ; Should: wake once and prompt', async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-30_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(5 * HOUR) }],
  })

  await clock.advance(HOUR)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: the stored armed value has the old string form ; Should: read it as unarmed and send no prompt', async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { raw: ARMED }, windows: HOT })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: wake_at is 0 and a timer is stored ; Should: drop it and send no prompt', { options: { wake_at: 0 } }, async ($, on) => {
  const { prompts, clock } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the stored wake is due but the same reset now reads later ; Should: wake once after the later reset', async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-120_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(60_000) }],
  })

  await clock.advance(2 * 60_000 - 1)
  expect(prompts).toEqual([])
  await clock.advance(1)
  expect(prompts).toHaveLength(1)
})

test('[Success] When: the stored wake is due and only a seven_day reading matches its reset ; Should: send no prompt', async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-120_000), used: 80 } },
    windows: [{ kind: 'seven_day', percentUsed: 80, resetsAt: resetIn(60_000) }],
  })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: the stored wake is due and the start reading shows a new 5h window ; Should: send no prompt', async ($, on) => {
  const { prompts, clock } = await timer($, on, {
    armed: { seed: { resetsAt: resetIn(-120_000), used: 80 } },
    windows: [{ kind: 'five_hour', percentUsed: 3, resetsAt: resetIn(5 * HOUR) }],
  })

  await clock.advance(HOUR)

  expect(prompts).toEqual([])
})

test('[Success] When: a start drops the stored timer and a later reading shows the same reset past wake_at ; Should: arm and wake once', { options: { wake_at: 90 } }, async ($, on) => {
  const { prompts, clock, measure } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await measure(95, ARMED)
  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a start re-arms the stored timer and a later start follows ; Should: keep its use and wake once', async ($, on) => {
  const { prompts, clock, restart } = await timer($, on, { armed: { seed: { resetsAt: ARMED, used: 80 } }, windows: [] })

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await restart()
  await clock.advance(HOUR / 2 + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: a reading arms the timer and a start follows with no reading ; Should: keep the use it armed with and wake once', async ($, on) => {
  const { prompts, clock, measure, restart } = await timer($, on, { windows: [] })

  await measure(80, resetIn(HOUR))
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await restart()
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: the wake re-arms for the same reset and a start follows with no reading ; Should: keep the use it re-armed with and wake once', async ($, on) => {
  const windows: SessionRateLimit[] = [{ kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR) }]
  const { prompts, clock, measure, restart } = await timer($, on, { windows })

  await measure(80, resetIn(HOUR))
  windows[0] = { kind: 'five_hour', percentUsed: 80, resetsAt: resetIn(HOUR + 3 * 60_000) }
  await clock.advance(HOUR + 60_000)
  windows.length = 0
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await restart()
  await clock.advance(3 * 60_000)

  expect(prompts).toHaveLength(1)
})

test('a clear cancels the timer', async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await clock.advance(HOUR + 60_000)

  expect(prompts).toEqual([])
})

test('another end keeps the timer', async ($, on) => {
  const { prompts, clock, measure } = await timer($, on)

  await measure(80, resetIn(HOUR))
  await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
  await clock.advance(HOUR + 60_000)

  expect(prompts).toHaveLength(1)
})

test('[Success] When: an old forecast value sits in the store ; Should: leave it unread and log nothing', async ($, on) => {
  const old: { value: unknown } = { value: undefined }
  const { logs } = await simulate($, on, {
    'session.usage': usage(10, [{ kind: 'five_hour', percentUsed: 81, resetsAt: resetIn(2.5 * HOUR) }]),
    'store.get': (_, e) => ({ value: e.key === 'forecast' ? old.value : undefined }),
  })

  for (const row of [
    {
      name: '[Success] When: the old forecast has its old shape ; Should: leave it unread and log nothing',
      value: { five_hour: { at: NOW - 60_000, used: 81, resetsAt: resetIn(2.5 * HOUR), rate: 1 / HOUR } },
    },
    { name: '[Success] When: the old forecast is a string ; Should: leave it unread and log nothing', value: 'x' },
    { name: '[Success] When: the old forecast is an empty map ; Should: leave it unread and log nothing', value: {} },
  ] satisfies { name: string; value: unknown }[]) {
    old.value = row.value
    logs.length = 0
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    const { text } = await run($)

    expect(about(logs, ['headroom: its stored']), row.name).toEqual([])
    expect(text, row.name).toContain('out 35m')
  }
})

test('[Success] When: the stored burst samples are not samples ; Should: log them as unreadable and start empty', async ($, on) => {
  const { logs } = await simulate($, on, { 'session.usage': usage(10, []) }, { stored: { samples: 'x' } })

  expect(logs).toContain('headroom: its stored burst samples are unreadable: "x"')
})

test('[Success] When: a stored value cannot be read at start ; Should: log it and start from the default', async ($, on) => {
  const failing = { key: '' }
  const { logs } = await simulate($, on, {
    'session.usage': usage(10, []),
    'store.get': (_, e) => {
      if (e.key === failing.key) {
        return { deny: 'disk down' }
      }

      return { value: undefined }
    },
  })

  for (const row of [
    {
      name: '[Success] When: the stored burst samples cannot be read ; Should: log it as unreadable by the store',
      key: 'samples',
      log: 'headroom: its stored burst samples could not be read: HooksError: headroom: $.store.get: disk down',
    },
    {
      name: '[Success] When: the stored burst state cannot be read ; Should: log it as unreadable by the store',
      key: 'burst',
      log: 'headroom: its stored burst state could not be read: HooksError: headroom: $.store.get: disk down',
    },
  ] satisfies { name: string; key: string; log: string }[]) {
    failing.key = row.key
    logs.length = 0
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    expect(logs, row.name).toContain(row.log)
  }
})

const MIN = 60_000
const R5 = resetIn(2.5 * HOUR)

const startWith = async ($: Engine, on: On, live: { context: number; used: number }, stored?: Record<string, unknown>) => {
  const { clock, logs, store } = await simulate(
    $,
    on,
    {
      'session.usage': () => ({
        value: {
          startedAt: NOW,
          context: { window: 1_000_000, percent: live.context },
          rateLimits: [{ kind: 'five_hour', percentUsed: live.used, resetsAt: R5 }],
        },
      }),
    },
    { stored },
  )
  const tool = async (context: number, used: number, after = 0) => {
    live.context = context
    live.used = used
    await clock.advance(after)

    return $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: `t${context}-${used}` })
  }

  return { store, logs, tool }
}

const SPIKE_SAMPLES = { five_hour: { resetsAt: R5, samples: [{ at: NOW - 10 * MIN, used: 20 }] } }
const LIT_5H = { isOn: true, belowSince: null, litAt: NOW - 2 * MIN, told: { at: NOW - MIN, value: 60 / HOUR } }
const BURST_5H = 'headroom: 5h burst, 60% per hour over the last 20 minutes'
const PACE_5H = 'headroom: 5h pace over +114%, out in 1h10: start nothing new, finish the current step, then pause'

test('only the usage part of the burst state is stored', async ($, on) => {
  const { store, tool } = await startWith($, on, { context: 30, used: 20 })

  await tool(40, 20)
  await tool(51, 30, 10 * MIN)

  const kept = store.burst as { latches: Record<string, unknown>; held: Record<string, unknown> }

  expect(Object.keys(kept.latches)).toEqual(['five_hour'])
  expect(kept.latches.five_hour).toMatchObject({ isOn: true })
  expect(kept.held.context).toBeUndefined()
})

test('[Success] When: a window sits below every pace level ; Should: keep no level for it in the stored burst state', async ($, on) => {
  const { store, tool } = await startWith($, on, { context: 30, used: 30 })

  await tool(30, 30)

  expect((store.burst as { held: Record<string, unknown> }).held).toEqual({})
})

test('[Success] When: a stored usage burst is lit at a restart ; Should: stay quiet about the burst', async ($, on) => {
  const { tool } = await startWith($, on, { context: 30, used: 30 }, { samples: SPIKE_SAMPLES, burst: { latches: { five_hour: LIT_5H }, held: {} } })

  const ran = await tool(30, 30)

  expect(ran.additionalContext).toEqual([PACE_5H])
})

test('[Success] When: a stored usage burst is dark at a restart ; Should: light it', async ($, on) => {
  const { tool } = await startWith($, on, { context: 30, used: 30 }, { samples: SPIKE_SAMPLES, burst: { latches: {}, held: {} } })

  const ran = await tool(30, 30)

  expect(ran.additionalContext).toEqual([`${PACE_5H}\n${BURST_5H}`])
})

test('[Success] When: a reading lights the 5h burst ; Should: set the pace level of that same reading from the burst rate', async ($, on) => {
  const { tool } = await startWith($, on, { context: 30, used: 25 })

  await tool(30, 25)
  const ran = await tool(30, 40, 20 * MIN)

  expect(ran.additionalContext).toEqual([
    'headroom: 5h pace hot +63%, out in 1h20: show the pace and ask before starting long work\nheadroom: 5h burst, 45% per hour over the last 20 minutes',
  ])
})

test('a new session tells its own context burst', async ($, on) => {
  const stored = { latches: { context: { isOn: true, belowSince: null, litAt: 1, told: { at: 2, value: 11 } } }, held: { context: 'warm' } }
  const { tool } = await startWith($, on, { context: 30, used: 1 }, { burst: stored })

  await tool(30, 1)
  const ran = await tool(41, 1)

  expect(ran.additionalContext).toEqual(['headroom: context burst, up 11% in the last 1 tool call'])
})

test('[Success] When: one reading at 10% and then three parallel tool results at 30% ; Should: tell one context burst line with the right tool-call count', async ($, on) => {
  const fill = { now: 10 }

  await harness($, on, { 'session.usage': () => ({ value: { startedAt: NOW, context: { window: 1_000_000, percent: fill.now }, rateLimits: [] } }) })
  await toolResult($, 't1')
  fill.now = 30

  const ran = await Promise.all([toolResult($, 't2'), toolResult($, 't3'), toolResult($, 't4')])

  expect(ran.flatMap(one => one.additionalContext ?? [])).toEqual(['headroom: context burst, up 20% in the last 1 tool call'])
})

test('[Success] When: one reading throws while two more wait ; Should: run the next readings and pass the error to the caller', async ($, on) => {
  const gets = { held: 0 }

  on('state.get', (_, e, next) => {
    if (e.key !== 'held') {
      return next(e)
    }

    gets.held += 1

    return gets.held === 1 ? { deny: 'disk busy' } : next(e)
  })
  const { logs } = await harness($, on, { 'session.usage': usage(50, []) })

  const ran = await Promise.all([toolResult($, 't1'), toolResult($, 't2'), toolResult($, 't3')])

  expect(logs.filter(text => text.includes('disk busy'))).toHaveLength(1)
  expect(ran.flatMap(one => one.additionalContext ?? [])).toEqual([WARM_50])
})

test('[Success] When: a stored margin holds the 7d level at a restart ; Should: keep it warm', async ($, on) => {
  await simulate($, on, { 'session.usage': usage(10, [{ kind: 'seven_day', percentUsed: 54, resetsAt: resetIn(84 * HOUR) }]) }, { stored: { burst: { latches: {}, held: { seven_day: 'warm' } } } })

  const { text } = await run($)

  expect(text).toContain('7d       54%  pace +17%  warm')
})

test('[Success] When: no margin is stored at a restart ; Should: drop the 7d level to ok', async ($, on) => {
  await simulate($, on, { 'session.usage': usage(10, [{ kind: 'seven_day', percentUsed: 54, resetsAt: resetIn(84 * HOUR) }]) }, { stored: { burst: { latches: {}, held: {} } } })

  const { text } = await run($)

  expect(text).toContain('7d       54%  pace +17%  ok')
})

test('a failed store write is tried again on the next reading', async ($, on) => {
  const writes: unknown[] = []
  const fill = { fails: true }
  const { logs } = await simulate($, on, {
    'session.usage': usage(10, [{ kind: 'five_hour', percentUsed: 30, resetsAt: R5 }]),
    'store.set': (_, e) => {
      if (e.key === 'burst') {
        writes.push(e.value)

        if (fill.fails) {
          fill.fails = false

          return { deny: 'disk busy' }
        }
      }

      return { value: undefined }
    },
  })
  const result = (id: string) =>
    $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: id })

  await result('t1')
  await result('t2')
  await result('t3')

  expect(writes).toHaveLength(2)
  expect(logs.filter(text => text.includes('the burst state could not be stored') && text.includes('disk busy'))).toHaveLength(1)
})

test('a broken stored burst state is ignored and logged', async ($, on) => {
  const { logs } = await startWith($, on, { context: 30, used: 1 }, { burst: { latches: 'x' } })

  expect(logs).toContain('headroom: its stored burst state is unreadable: {"latches":"x"}')
})

test('[Success] When: a stored lit burst has no lit time, as an older version wrote it ; Should: log it once as unreadable and start dark', async ($, on) => {
  const burst = { latches: { five_hour: { isOn: LIT_5H.isOn, belowSince: LIT_5H.belowSince, told: LIT_5H.told } }, held: {} }
  const { logs, tool } = await startWith($, on, { context: 30, used: 30 }, { samples: SPIKE_SAMPLES, burst })

  const ran = await tool(30, 30)

  expect(about(logs, ['headroom: its stored burst state'])).toEqual([`headroom: its stored burst state is unreadable: ${JSON.stringify(burst)}`])
  expect(ran.additionalContext).toEqual([`${PACE_5H}\n${BURST_5H}`])
})

const A = 'agentaaa1111'
const B = 'agentbbb2222'

const two = (value: number): string => String(value).padStart(2, '0')
const hhmm = (ms: number): string => `${two(new Date(ms).getHours())}:${two(new Date(ms).getMinutes())}`

const agent = (id: string, name: string, extra: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name,
  description: `${name} task`,
  type: 'general-purpose',
  status: 'completed',
  kind: 'local_agent',
  taskStatus: 'completed',
  label: 'a progress summary',
  startTime: NOW - 30 * MIN,
  cwd: '/',
  tokenCount: 150_000,
  tokenSamples: [],
  hasRow: true,
  lastRequest: { at: NOW - MIN, model: 'claude-opus-5-5', cacheTtl: '5m' },
  ...extra,
})

const output = (output_tokens: number): TurnUsage => ({
  input_tokens: 0,
  output_tokens,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  model: 'claude-opus-5-5',
})

const toMain = (agentId: string, parentAgentId?: string): AgentReportInput => ({
  agentId,
  parentAgentId,
  subagentType: 'general-purpose',
  provider: { plugin: 'engine', tier: 'core' },
  status: 'completed',
  text: 'done',
})

type Step =
  | { list: AgentInfo[] | 'broken' }
  | { edit: string | null; tool?: 'Edit' | 'Read' }
  | { report: AgentReportInput; isConsumed?: boolean }
  | { advance: number }
  | { lists: number }
  | { send: string; answer: ToolCallResult }

const warmA = (context: string, began: string, until: number) =>
  `headroom: resume impl-a (agentaa): cheaper than a fresh agent (${context} context, under the ${began} it began editing at; cache warm until ${hhmm(until)}).`

type NoteRow = { name: string; options: PluginOptions; steps: Step[]; expected: AgentReportResult[]; fail: { logs: string[] } | undefined }

describe('the resume note', () => {
  const subjects = ['headroom: the implementer', 'headroom: the resume note']
  const rows: NoteRow[] = [
    {
      name: '[Success] When: an implementer reports to the main conversation with a warm cache ; Should: append its warm note after a blank line',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: a second edit comes at a larger context ; Should: keep the context of the first edit as began',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a')] },
        { edit: A },
        { list: [agent(A, 'impl-a', { tokenCount: 200_000 })] },
        { edit: A },
        { report: toMain(A) },
      ],
      expected: [
        {
          text: `done\n\nheadroom: resume impl-a (agentaa) before ${hhmm(NOW + 4 * MIN)} only: after that a fresh agent is cheaper (200k context, past the 150k it began editing at).`,
        },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: the implementer has usage entries ; Should: take its output off the context',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', { tokenCount: 160_000, usage: [output(10_000)] })] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: a non-implementer reports ; Should: append the note of the idle implementer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { edit: B, tool: 'Read' },
        { report: toMain(A) },
        { report: toMain(B) },
      ],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the agent is missing from the agent list at its first edit ; Should: record no entry',
      options: {},
      steps: [{ list: [] }, { edit: A }, { list: [agent(A, 'impl-a')] }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: undefined,
    },
    {
      name: '[Success] When: another hook consumed the report ; Should: append nothing',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A), isConsumed: true }],
      expected: [{ consumed: 'kept' }],
      fail: undefined,
    },
    {
      name: '[Success] When: the report is for another agent ; Should: append no note but refresh the reporting entry',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { report: toMain(A, B) },
        { report: toMain(B) },
      ],
      expected: [{ text: 'done' }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: agents_note is off ; Should: deliver the report text unchanged',
      options: { agents_note: false },
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: undefined,
    },
    {
      name: '[Success] When: a main-conversation edit ; Should: record no entry',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: null }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is still running ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'running' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer waits on its own agent ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'waiting' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is listed as idle ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'idle' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is listed as failed ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'failed' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is listed as killed ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'killed' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer is still pending ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b', { status: 'pending' })] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: another implementer listed as done called a tool since its report ; Should: give it no line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { advance: MIN },
        { edit: B, tool: 'Read' },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends to the idle implementer and the send is denied ; Should: keep its line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { report: toMain(A) },
        { advance: MIN },
        { send: A, answer: { deny: 'refused' } },
        { report: toMain(B) },
      ],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends to the idle implementer and the send fails ; Should: keep its line',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'reviewer-b')] },
        { edit: A },
        { report: toMain(A) },
        { advance: MIN },
        { send: A, answer: { result: {}, isError: true } },
        { report: toMain(B) },
      ],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: an idle implementer never reported ; Should: give it no line',
      options: {},
      steps: [{ list: [agent(A, 'impl-a'), agent(B, 'impl-b')] }, { edit: A }, { edit: B }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: an older idle implementer is still warm ; Should: give its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: 'done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ' + hhmm(NOW + 4 * MIN) + ').' },
        {
          text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).`,
        },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: the reporting implementer is still listed as running ; Should: give it its line',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', { status: 'running' })] }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the reporting implementer is gone from the agent list ; Should: keep its last numbers',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { report: toMain(A) }, { list: [] }, { advance: MIN }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Success] When: an idle implementer is gone from the agent list ; Should: give it its line after the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(B) },
        { list: [agent(A, 'impl-a')] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [{ text: `done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` }, { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` }],
      fail: undefined,
    },
    {
      name: '[Success] When: the reporting implementer is gone from the agent list ; Should: still make it the newest',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a'), agent(B, 'impl-b')] },
        { edit: A },
        { edit: B },
        { report: toMain(A) },
        { advance: MIN },
        { report: toMain(B) },
        { list: [] },
        { advance: MIN },
        { report: toMain(A) },
      ],
      expected: [
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
        { text: `done\n\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).\n${warmA('150k', '150k', NOW + 4 * MIN)}` },
        { text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}\nheadroom: resume impl-b (agentbb): cheaper than a fresh agent (150k context, under the 150k it began editing at; cache warm until ${hhmm(NOW + 4 * MIN)}).` },
      ],
      fail: undefined,
    },
    {
      name: '[Success] When: an implementer edits twice ; Should: read the agent list once',
      options: {},
      steps: [{ list: [agent(A, 'impl-a')] }, { edit: A }, { edit: A }, { lists: 1 }, { report: toMain(A) }],
      expected: [{ text: `done\n\n${warmA('150k', '150k', NOW + 4 * MIN)}` }],
      fail: undefined,
    },
    {
      name: '[Fail] When: the agent list fails ; Should: run the call, deliver the report unchanged and log both',
      options: {},
      steps: [{ list: 'broken' }, { edit: A }, { report: toMain(A) }],
      expected: [{ text: 'done' }],
      fail: {
        logs: ['headroom: the implementer could not be recorded: HooksError: headroom: $.agent.list: list down', 'headroom: the resume note could not be made: HooksError: headroom: $.agent.list: list down'],
      },
    },
  ]

  for (const row of rows) {
    test(row.name, { options: row.options }, async ($, on) => {
      const listed: { now: AgentInfo[] | 'broken' } = { now: [] }
      const ran: string[] = []
      const consumes = { next: false }
      const got: AgentReportResult[] = []
      const edits: string[] = []
      const counted = { lists: 0 }
      const answers: { next: ToolCallResult } = { next: { result: {} } }

      const { clock, logs } = await simulate($, on, {
        'agent.list': () => {
          counted.lists += 1

          if (listed.now === 'broken') {
            return { deny: 'list down' }
          }

          return { value: listed.now }
        },
        'tool.call': (_, e) => {
          ran.push(e.tool_use_id ?? e.tool)

          return answers.next
        },
        'agent.report': (_, e) => (consumes.next ? { consumed: 'kept' } : { text: e.text }),
      })

      for (const [i, step] of row.steps.entries()) {
        if ('list' in step) {
          listed.now = step.list
        } else if ('edit' in step) {
          const id = `call-${i}`
          const agentId = step.edit ?? undefined

          edits.push(id)
          await (step.tool === 'Read'
            ? $.tool.call({ tool: 'Read', file_path: '/a.ts', tool_use_id: id, agentId })
            : $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: id, agentId }))
        } else if ('report' in step) {
          consumes.next = step.isConsumed === true
          got.push(await $.agent.report(step.report))
        } else if ('send' in step) {
          const id = `call-${i}`

          edits.push(id)
          answers.next = step.answer
          expect(await $.tool.call({ tool: 'SendMessage', to: step.send, message: 'go on', tool_use_id: id })).toEqual(step.answer)
          answers.next = { result: {} }
        } else if ('lists' in step) {
          expect(counted.lists).toBe(step.lists)
        } else {
          await clock.advance(step.advance)
        }
      }

      expect(ran).toEqual(edits)
      expect(got).toEqual(row.expected)
      expect(about(logs, subjects)).toEqual(row.fail?.logs ?? [])
    })
  }
})

type TickStep =
  | { endAfter: { event: 'state.get' | 'state.set'; key: string; times: number } }
  | { failAt: { key: string; times: number; before: { restart: true } | { report: string } } }
  | { list: AgentInfo[] }
  | { edit: string }
  | { call: string }
  | { send: unknown; from?: string; answer?: ToolCallResult }
  | { report: string }
  | { advance: number }
  | { end: true }
  | { start: true }
  | { look: true }
  | { count: true }
  | { refuse: { event: 'state.get' | 'state.set'; key: string } }
  | { allow: true }

type TickRow = { name: string; options: PluginOptions; steps: TickStep[]; segments: (string | null)[]; draws: number; fail: { logs: string[] } | undefined }

const LEFT_3M12 = { lastRequest: { at: NOW - 108_000, model: 'claude-opus-5-5', cacheTtl: '5m' as const } }

describe('the resume segment over time', () => {
  const subjects = ['headroom: the implementer', 'headroom: the resume note', 'headroom: the resumed agent', 'headroom: the band', 'headroom: the tool call']
  const rows: TickRow[] = [
    {
      name: '[Success] When: the bound of the idle implementer crosses two minutes ; Should: redraw the band once at each, one minute lower',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { look: true },
        { count: true },
        { advance: 12_000 },
        { look: true },
        { advance: 1 },
        { look: true },
        { advance: 60_000 },
        { look: true },
      ],
      segments: ['⟲ <4m', '⟲ <4m', '⟲ <3m', '⟲ <2m'],
      draws: 2,
      fail: undefined,
    },
    {
      name: '[Success] When: the cache of the idle implementer reaches its deadline ; Should: drop the segment then and redraw no more',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', { lastRequest: { at: NOW - 270_000, model: 'claude-opus-5-5', cacheTtl: '5m' } })] },
        { edit: A },
        { report: A },
        { look: true },
        { count: true },
        { advance: 30_000 },
        { look: true },
        { advance: 10 * MIN },
      ],
      segments: ['⟲ <1m', null],
      draws: 1,
      fail: undefined,
    },
    {
      name: '[Success] When: the idle implementer calls a tool again ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { call: A }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its id ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: A }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its name ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: 'impl-a' }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer and the send is denied ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: A, answer: { deny: 'refused' } }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer and the send fails ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: A, answer: { result: {}, isError: true } }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its name with a ref suffix ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: 'impl-a [r1]' }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes the idle implementer by its id with a ref suffix ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: `${A} [r1]` }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session resumes an implementer whose name holds brackets ; Should: drop the segment and redraw no more',
      options: {},
      steps: [{ list: [agent(A, 'fix [p2] impl', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { send: 'fix [p2] impl' }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m', null],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends to a name no implementer holds ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: 'reviewer-b' }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: a subagent sends to the idle implementer ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { advance: 1_000 }, { count: true }, { send: A, from: B }, { look: true }],
      segments: ['⟲ <4m'],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the main session sends a recipient that is not text ; Should: keep the segment',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { advance: 1_000 }, { count: true }, { send: 42 }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Fail] When: the resume stamp write fails ; Should: log it, run the call and keep the segment',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { refuse: { event: 'state.set', key: 'implementers' } },
        { advance: 1_000 },
        { count: true },
        { send: A },
        { look: true },
      ],
      segments: ['⟲ <4m'],
      draws: 0,
      fail: { logs: ['headroom: the resumed agent could not be stamped: HooksError: headroom: $.state.set: implementers down'] },
    },
    {
      name: '[Success] When: an agent with no entry calls a tool ; Should: leave the band undrawn',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { count: true }, { call: B }, { look: true }],
      segments: ['⟲ <4m', '⟲ <4m'],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the session ends ; Should: cancel the timer',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { end: true }, { advance: 0 }, { count: true }, { advance: 10 * MIN }],
      segments: [],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the session ends while a report arms the timer ; Should: run no timer after the end',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { endAfter: { event: 'state.get', key: 'implementers', times: 2 } },
        { report: A },
        { advance: 0 },
        { count: true },
        { advance: 10 * MIN },
      ],
      segments: [],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Success] When: the session ends while a redraw is in flight ; Should: arm no timer after the end',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { advance: 0 }, { endAfter: { event: 'state.set', key: 'tick', times: 1 } }, { count: true }, { advance: 12_001 }, { advance: 10 * MIN }],
      segments: [],
      draws: 1,
      fail: undefined,
    },
    {
      name: '[Success] When: the session starts again with a warm idle implementer ; Should: arm the timer again',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { end: true }, { start: true }, { advance: 0 }, { count: true }, { advance: 12_001 }, { look: true }],
      segments: ['⟲ <3m'],
      draws: 1,
      fail: undefined,
    },
    {
      name: '[Success] When: agents_note is off ; Should: show no segment and run no timer',
      options: { agents_note: false },
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { look: true }, { count: true }, { advance: 10 * MIN }],
      segments: [null],
      draws: 0,
      fail: undefined,
    },
    {
      name: '[Fail] When: the redraw write fails ; Should: log it, keep the segment and stop the timer',
      options: {},
      steps: [{ list: [agent(A, 'impl-a', LEFT_3M12)] }, { edit: A }, { report: A }, { refuse: { event: 'state.set', key: 'tick' } }, { advance: 0 }, { count: true }, { advance: 12_001 }, { look: true }, { advance: 10 * MIN }],
      segments: ['⟲ <4m'],
      draws: 0,
      fail: { logs: ['headroom: the band could not be redrawn: HooksError: headroom: $.state.set: tick down'] },
    },
    {
      name: '[Fail] When: a read from before a session restart fails ; Should: log it and keep the timer of the new session',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { failAt: { key: 'implementers', times: 2, before: { restart: true } } },
        { report: A },
        { advance: 0 },
        { count: true },
        { advance: 12_001 },
        { look: true },
      ],
      segments: ['⟲ <3m'],
      draws: 1,
      fail: { logs: ['headroom: the band redraw could not be armed: HooksError: headroom: $.state.get: implementers down'] },
    },
    {
      name: '[Fail] When: the redraw read fails after a report armed a new timer ; Should: log it and keep the new timer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { failAt: { key: 'implementers', times: 2, before: { report: A } } },
        { advance: 12_001 },
        { count: true },
        { advance: 60_000 },
        { look: true },
      ],
      segments: ['⟲ <2m'],
      draws: 1,
      fail: { logs: ['headroom: the band could not be redrawn: HooksError: headroom: $.state.get: implementers down'] },
    },
    {
      name: '[Fail] When: the stamp write fails ; Should: log it, run the call and keep the segment',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { refuse: { event: 'state.set', key: 'implementers' } },
        { advance: 1_000 },
        { count: true },
        { call: A },
        { look: true },
      ],
      segments: ['⟲ <4m'],
      draws: 0,
      fail: { logs: ['headroom: the tool call could not be stamped: HooksError: headroom: $.state.set: implementers down'] },
    },
    {
      name: '[Fail] When: the implementers read fails at a later report ; Should: log both failures and leave no timer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { refuse: { event: 'state.get', key: 'implementers' } },
        { report: A },
        { allow: true },
        { advance: 0 },
        { count: true },
        { advance: 10 * MIN },
      ],
      segments: [],
      draws: 0,
      fail: {
        logs: [
          'headroom: the resume note could not be made: HooksError: headroom: $.state.get: implementers down',
          'headroom: the band redraw could not be armed: HooksError: headroom: $.state.get: implementers down',
        ],
      },
    },
    {
      name: '[Fail] When: the implementers read fails at a session start ; Should: log it and arm no timer',
      options: {},
      steps: [
        { list: [agent(A, 'impl-a', LEFT_3M12)] },
        { edit: A },
        { report: A },
        { end: true },
        { refuse: { event: 'state.get', key: 'implementers' } },
        { start: true },
        { allow: true },
        { advance: 0 },
        { count: true },
        { advance: 10 * MIN },
      ],
      segments: [],
      draws: 0,
      fail: { logs: ['headroom: the band redraw could not be armed: HooksError: headroom: $.state.get: implementers down'] },
    },
  ]

  for (const row of rows) {
    test(row.name, { options: row.options }, async ($, on) => {
      const listed: { now: AgentInfo[] } = { now: [] }
      const seen: (string | null)[] = []
      const drawn = { count: 0 }
      const refused: { event: string; key: string }[] = []
      const ending: { at: { event: string; key: string; times: number } | null } = { at: null }
      const endAfter = async (event: string, key: string) => {
        if (ending.at === null || ending.at.event !== event || ending.at.key !== key) {
          return
        }

        ending.at = { ...ending.at, times: ending.at.times - 1 }

        if (ending.at.times === 0) {
          ending.at = null
          await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
        }
      }

      const answers: { next: ToolCallResult } = { next: { result: {} } }

      on('state.set', async (_, e, next) => {
        if (refused.some(one => one.event === 'state.set' && one.key === e.key)) {
          return { deny: `${e.key} down` }
        }

        const result = await next(e)

        await endAfter('state.set', e.key)

        return result
      })
      const failing: { at: { key: string; times: number; before: { restart: true } | { report: string } } | null } = { at: null }

      on('state.get', async (_, e, next) => {
        if (failing.at !== null && failing.at.key === e.key) {
          failing.at = { ...failing.at, times: failing.at.times - 1 }

          if (failing.at.times === 0) {
            const { before } = failing.at

            failing.at = null

            if ('restart' in before) {
              await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
              await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
            } else {
              await $.agent.report(toMain(before.report))
            }

            return { deny: `${e.key} down` }
          }
        }

        if (refused.some(one => one.event === 'state.get' && one.key === e.key)) {
          return { deny: `${e.key} down` }
        }

        const result = await next(e)

        await endAfter('state.get', e.key)

        return result
      })
      on('ui.render', ($, e) => {
        drawn.count += 1
        const { Text } = $.ui.resolve(e)

        return <Text>engine</Text>
      })
      const { clock, logs } = await simulate(
        $,
        on,
        {
          'agent.list': () => ({ value: listed.now }),
          'tool.call': () => answers.next,
        },
        { env: {} },
      )
      const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
      for (const [i, step] of row.steps.entries()) {
        if ('failAt' in step) {
          failing.at = step.failAt
        } else if ('endAfter' in step) {
          ending.at = step.endAfter
        } else if ('list' in step) {
          listed.now = step.list
        } else if ('edit' in step) {
          await $.tool.call({ tool: 'Edit', file_path: '/a.ts', old_string: 'a', new_string: 'b', tool_use_id: `call-${i}`, agentId: step.edit })
        } else if ('call' in step) {
          await $.tool.call({ tool: 'Read', file_path: '/a.ts', tool_use_id: `call-${i}`, agentId: step.call })
        } else if ('send' in step) {
          answers.next = step.answer ?? { result: {} }
          expect(await $.tool.call({ tool: 'SendMessage', to: step.send, message: 'go on', tool_use_id: `call-${i}`, agentId: step.from })).toEqual(answers.next)
          answers.next = { result: {} }
        } else if ('report' in step) {
          await $.agent.report(toMain(step.report))
        } else if ('advance' in step) {
          await clock.advance(step.advance)
        } else if ('end' in step) {
          await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
        } else if ('start' in step) {
          await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
        } else if ('look' in step) {
          seen.push((await band.find({ type: 'Text', text: /^\s*⟲ <\d+m$/ }))?.text.trim() ?? null)
        } else if ('count' in step) {
          drawn.count = 0
        } else if ('allow' in step) {
          refused.length = 0
        } else {
          refused.push(step.refuse)
        }
      }

      expect(seen).toEqual(row.segments)
      expect(about(logs, subjects)).toEqual(row.fail?.logs ?? [])
      expect(drawn.count).toBe(row.draws)
      await band.unmount()
    })
  }
})

test('[Success] When: the command reports an odd window ; Should: print its current line', async ($, on) => {
  const shown: { limit: SessionRateLimit | undefined } = { limit: undefined }

  await simulate($, on, {
    'session.usage': () => ({
      value: { startedAt: NOW, context: { window: 1_000_000, percent: 10 }, rateLimits: shown.limit ? [shown.limit] : [] },
    }),
  })

  for (const row of [
    {
      name: '[Success] When: the window kind is unknown ; Should: label the line by its kind',
      limit: { kind: 'spend_limit', percentUsed: 30, resetsAt: resetIn(HOUR) },
      line: 'spend_limit30%  pace n/a                    out ·',
    },
    {
      name: '[Success] When: the window has no resetsAt ; Should: print pace n/a and out ·',
      limit: { kind: 'five_hour', percentUsed: 30 },
      line: '5h       30%  pace n/a                    out ·',
    },
  ] satisfies { name: string; limit: SessionRateLimit; line: string }[]) {
    shown.limit = row.limit
    const { text } = await run($)

    expect(text?.split('\n'), row.name).toContain(row.line)
  }
})

test('[Success] When: the command reports no context figure and no windows ; Should: print only the two bare lines', async ($, on) => {
  await simulate($, on, { 'session.usage': usage(undefined, []) })

  const { text } = await run($)

  expect(text).toBe('context n/a\nno rate-limit windows (no subscription)')
})

test('[Success] When: a 7d pace hit asks before a tool call ; Should: give the reason with the 7d run-out', { options: { pace_hot_action: 'ask' } }, async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'seven_day', percentUsed: 62, resetsAt: resetIn(84 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('headroom: 7d pace hot +63%, out in 2d 3h')
})

test('[Success] When: a window is at 100% used ; Should: give the reason with the last threshold and a run-out of 0m', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 100, resetsAt: resetIn(2.5 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('headroom: 5h pace over +100%, out in 0m: start nothing new, finish the current step, then pause')
})

test('[Success] When: a window is at 100% used inside its warm-up with no history ; Should: give the reason with the last threshold and a run-out of 0m', async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 100, resetsAt: resetIn(4.6 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('headroom: 5h pace over +100%, out in 0m: start nothing new, finish the current step, then pause')
})

test('[Success] When: a pace hit asks before a tool call ; Should: give the reason with its run-out', { options: { pace_hot_action: 'ask' } }, async ($, on) => {
  const { asked, measure, call } = await gate($, on, ['Continue'])

  await measure(10, [{ kind: 'five_hour', percentUsed: 62, resetsAt: resetIn(2.5 * HOUR) }])
  await call('a')

  expect(asked[0]).toContain('headroom: 5h pace hot +63%, out in 1h31:')
})

const CFG = '/cfg'
const STATE_FILE = `${CFG}/headroom/state.json`
const PUBLISHED_FILE = `${CFG}/headroom/headroom.json`
const MINUTE = 60_000
const SHARED = ['headroom: the shared file']
const RECORD = `${CFG}/sessions/4242.json`

const stored = (files: Files): Shared | null => {
  const parsed = parseShared(files[STATE_FILE]?.text ?? '')

  return parsed.kind === 'ok' ? parsed.doc : null
}

const entry = (ageMs: number, extra: Partial<SessionEntry> = {}): SessionEntry => ({
  pid: 4242,
  procStart: '98765',
  cwd: '/work',
  startedAt: new Date(NOW - HOUR).toISOString(),
  aliveAt: new Date(NOW - ageMs).toISOString(),
  updatedAt: new Date(NOW - ageMs).toISOString(),
  state: 'idle',
  context: { percent: 10, tokens: 100_000, window: 1_000_000, level: 'ok', fresh: null, burst: false },
  cache: { state: null, expiresAt: null, lifetime: null, rewrites: null },
  ...extra,
})

const record = (files: Files, pid: number, sessionId: string): void => {
  putFile(files, `${CFG}/sessions/${pid}.json`, JSON.stringify({ pid, sessionId, procStart: '98765', startedAt: NOW - HOUR }))
}

const seed = (files: Files, sessions: Record<string, SessionEntry>): void => {
  putFile(files, STATE_FILE, JSON.stringify({ version: 1, writer: '1.2.0', account: { windows: {} }, sessions, history: {} }))
}

type Sharing = {
  days?: number
  refuseWrites?: boolean
  stored?: Record<string, unknown>
  env?: Record<string, string>
  hookEnv?: Record<string, string>
  manifest?: string
}

const aliveAtOf = (text: string | undefined): string | undefined => {
  const parsed = parseShared(text ?? '')

  return parsed.kind === 'ok' ? parsed.doc.sessions['sess-1']?.aliveAt : undefined
}

const sharing = async ($: Engine, on: On, files: Files, extra: Sharing = {}) => {
  const counted = { writes: 0, changes: 0, reads: 0, settings: 0, usages: 0, stateReads: 0 }
  const who = { id: 'sess-1' }
  const live = {
    percent: 30 as number | undefined,
    limits: [] as SessionRateLimit[],
    startedAt: NOW - HOUR,
    isUsageDown: false,
    isIdDown: false,
    isHookEnvDown: false,
    isRecordTorn: false,
    refused: [] as string[],
    refusedOnce: [] as string[],
    writesRefused: 0,
  }
  const disk = diskOf(files, extra.manifest)
  const { hookEnv = { CLAUDE_PID: '4242' } } = extra
  const { clock, logs } = await simulate(
    $,
    on,
    {
      'process.hookEnv': () => (live.isHookEnvDown ? { deny: 'env down' } : { value: hookEnv }),
      'session.id': () => (live.isIdDown ? { deny: 'id down' } : { value: who.id }),
      'settings.read': () => {
        counted.settings += 1

        return { value: { cleanupPeriodDays: extra.days } }
      },
      'fs.read': ($, e, next) => {
        if (e.path.endsWith('/.claude-plugin/plugin.json') || e.path === RECORD) {
          counted.reads += 1
        }

        counted.stateReads += e.path === STATE_FILE ? 1 : 0

        if (live.refused.includes(e.path)) {
          return { deny: 'busy' }
        }

        if (live.refusedOnce.includes(e.path)) {
          live.refusedOnce = live.refusedOnce.filter(path => path !== e.path)

          return { deny: 'busy' }
        }

        if (live.isRecordTorn && e.path === RECORD) {
          return { value: '{"pid": 42' }
        }

        return disk['fs.read']($, e, next)
      },
      'fs.write': ($, e, next) => {
        if (e.path === STATE_FILE) {
          counted.writes += 1
          counted.changes += aliveAtOf(files[e.path]?.text) === aliveAtOf(e.text) && files[e.path] !== undefined ? 1 : 0
        }

        if (extra.refuseWrites === true && e.path === STATE_FILE) {
          return { deny: 'disk full' }
        }

        if (live.writesRefused > 0 && e.path === STATE_FILE) {
          live.writesRefused -= 1

          return { deny: 'disk full' }
        }

        return disk['fs.write']($, e, next)
      },
      'session.usage': () => {
        counted.usages += 1

        return live.isUsageDown
          ? { deny: 'usage down' }
          : { value: { startedAt: live.startedAt, context: { window: 1_000_000, tokens: 300_000, percent: live.percent }, rateLimits: live.limits } }
      },
    },
    { files, stored: extra.stored, env: extra.env ?? { CLAUDE_CONFIG_DIR: CFG } },
  )

  return {
    logs,
    counted,
    who,
    clock,
    live,
    tool: async (percent: number, used: number, after = 0, kind: SessionRateLimit['kind'] = 'five_hour') => {
      live.percent = percent
      live.limits = [{ kind, percentUsed: used, resetsAt: resetIn(2.5 * HOUR) }]
      await clock.advance(after)

      return $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {}, tool_use_id: `t${percent}-${used}-${after}` })
    },
    measure: (percent: number | undefined, rateLimits: SessionRateLimit[] = []) =>
      $.session.measure({ context: { window: 1_000_000, tokens: (percent ?? 0) * 10_000, percent }, rateLimits, changed: ['context'] }),
    end: (reason: 'clear' | 'resume' | 'other') => $.session.end({ reason, sessionId: who.id, resume: { id: who.id } }),
  }
}

const FIVE = (used: number): SessionRateLimit[] => [{ kind: 'five_hour', percentUsed: used, resetsAt: resetIn(2.5 * HOUR) }]

test('[Success] When: the first measure arrives ; Should: write the session, the windows and the writer, then publish the same text', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))

  expect(stored(files)).toMatchObject({
    version: 1,
    writer: '1.2.0',
    account: { windows: { five_hour: { used: 30, resetsAt: resetIn(2.5 * HOUR), atReset: 60, rate: 12, pace: -57, level: 'ok', outAt: null, burst: null } } },
    sessions: {
      'sess-1': {
        pid: 4242,
        procStart: '98765',
        cwd: '/work',
        startedAt: new Date(NOW - HOUR).toISOString(),
        aliveAt: new Date(NOW).toISOString(),
        state: 'idle',
        context: { percent: 30, tokens: 300_000, window: 1_000_000, level: 'ok', fresh: null, burst: false },
        cache: { state: null, expiresAt: null, lifetime: null, rewrites: null },
      },
    },
  })
  expect(files[PUBLISHED_FILE]?.text).toBe(files[STATE_FILE]?.text)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a second measure keeps the same whole points ; Should: write nothing', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await measure(30, FIVE(30.6))

  expect(counted.writes).toBe(1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a window moves from 30% to 31% ; Should: write the new point', async ($, on) => {
  const files: Files = {}
  const { measure, counted, clock, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await clock.advance(1000)
  await measure(30, FIVE(31))

  expect(counted.writes).toBe(2)
  expect(stored(files)?.account.windows.five_hour?.used).toBe(31)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the context level changes ; Should: write the new level', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(40)
  await measure(50)

  expect(counted.writes).toBe(2)
  expect(stored(files)?.sessions['sess-1']?.context.level).toBe('warm')
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session starts waiting on the person ; Should: write the waiting state', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  await measure(30)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })

  expect(stored(files)?.sessions['sess-1']?.state).toBe('waiting')
  expect(about(logs, SHARED)).toEqual([])
})

const setFive = (files: Files, used: number, updatedAt: number): void => {
  const doc = stored(files)
  const five = doc?.account.windows.five_hour

  if (doc !== null && five !== undefined) {
    putFile(files, STATE_FILE, JSON.stringify({ ...doc, account: { windows: { five_hour: { ...five, used, updatedAt: new Date(updatedAt).toISOString() } } } }))
  }
}

test('[Success] When: a measure writes a window ; Should: stamp the window with the clock of the writer', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  await clock.advance(1000)
  await measure(30, FIVE(30))

  expect(stored(files)?.account.windows.five_hour?.updatedAt).toBe(new Date(NOW + 1000).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: an idle session at 40 beats over a newer file window at 60 ; Should: leave the window at 60', async ($, on) => {
  const files: Files = {}
  const { measure, clock, live, logs } = await sharing($, on, files)

  live.limits = FIVE(40)
  await measure(30, FIVE(40))
  setFive(files, 60, NOW + 30_000)
  await clock.advance(MINUTE)

  expect(stored(files)?.account.windows.five_hour?.used).toBe(60)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: an idle session at 40 beats over a file window at 30 ; Should: leave the window at 30', async ($, on) => {
  const files: Files = {}
  const { measure, clock, live, logs } = await sharing($, on, files)

  live.limits = FIVE(40)
  await measure(30, FIVE(40))
  setFive(files, 30, NOW - 30_000)
  await clock.advance(MINUTE)

  expect(stored(files)?.account.windows.five_hour?.used).toBe(30)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the state changes while the file window is at 30 and the session read 40 ; Should: leave the window at 30', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.limits = FIVE(40)
  await measure(30, FIVE(40))
  setFive(files, 30, NOW - 30_000)
  await $.session.state({ status: 'busy' })

  expect(stored(files)?.account.windows.five_hour?.used).toBe(30)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: 60 s pass ; Should: write a new aliveAt and remove an entry 151 s behind the newest', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  record(files, 9001, 'late')
  record(files, 9002, 'fresh')
  seed(files, { late: entry(151_000, { pid: 9001 }), fresh: entry(149_000, { pid: 9002 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['fresh', 'sess-1'])
  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record of an entry does not exist ; Should: remove that entry on the beat and log nothing', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  record(files, 9002, 'kept')
  seed(files, { ghost: entry(1000, { pid: 9001 }), kept: entry(1000, { pid: 9002 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['kept', 'sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the record read of another live session is refused once ; Should: keep that entry on the beat and log one line', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs, live } = await sharing($, on, files)

  record(files, 9002, 'live')
  seed(files, { live: entry(1000, { pid: 9002 }) })
  live.refused = [`${CFG}/sessions/9002.json`]
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['live', 'sess-1'])
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not judge the entry of live: HooksError: headroom: $.fs.read: busy'])
})

test('[Fail] When: the record of another live session is half written at a beat ; Should: keep that entry, log one line and drop nothing at the next beat', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  putFile(files, `${CFG}/sessions/9002.json`, '{"pid": 9002, "sessionId": "li')
  seed(files, { live: entry(1000, { pid: 9002 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['live', 'sess-1'])

  record(files, 9002, 'live')
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['live', 'sess-1'])
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not judge the entry of live: SyntaxError: JSON Parse error: Unterminated string'])
})

test('[Success] When: a record names another session ; Should: remove that entry on the beat', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  record(files, 9001, 'someone-else')
  seed(files, { reused: entry(1000, { pid: 9001 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: every entry is a day old and cleanupPeriodDays is 1 ; Should: remove the other entry and keep its own', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files, { days: 1 })

  record(files, 9001, 'old')
  seed(files, { 'sess-1': entry(2 * 24 * HOUR), old: entry(2 * 24 * HOUR, { pid: 9001 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: every entry is a day old and cleanupPeriodDays is 30 ; Should: keep the other entry', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files, { days: 30 })

  record(files, 9001, 'old')
  seed(files, { 'sess-1': entry(2 * 24 * HOUR), old: entry(2 * 24 * HOUR, { pid: 9001 }) })
  await measure(30)
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {}).sort()).toEqual(['old', 'sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session ends for another reason ; Should: remove its entry and stop the heartbeat', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, counted, logs } = await sharing($, on, files)

  await measure(30)
  await end('other')
  const after = counted.writes

  await clock.advance(5 * MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual([])
  expect(counted.writes).toBe(after)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session is cleared ; Should: remove the old entry, keep the heartbeat and write the new id at its next write', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, logs } = await sharing($, on, files)

  await measure(30)
  await end('clear')
  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual([])

  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-2'])
  expect(stored(files)?.sessions['sess-2']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the disk refuses every write ; Should: answer every hook as before and log one line per failure', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files, { refuseWrites: true })

  await measure(30, FIVE(30))
  await measure(30, FIVE(31))

  expect(about(logs, SHARED)).toHaveLength(2)
  expect(files[PUBLISHED_FILE]).toBeUndefined()
})

test('[Success] When: no measure has run ; Should: touch and read no file before the first beat, then write the entry', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files)

  await clock.advance(MINUTE - 1)

  expect([counted.writes, counted.reads, about(logs, SHARED)]).toEqual([0, 0, []])

  await clock.advance(1)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: an idle session runs with no measure ; Should: have its entry after 60 s', async ($, on) => {
  const files: Files = {}
  const { clock, logs } = await sharing($, on, files)

  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session is resumed under a new id ; Should: keep the heartbeat and write the new id at the next beat', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, logs } = await sharing($, on, files)

  await measure(30)
  await end('resume')
  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-2'])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: session.start runs a second time ; Should: keep one heartbeat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(MINUTE)

  expect(counted.writes).toBe(1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: an idle session ends for another reason ; Should: stop the heartbeat it started at start', async ($, on) => {
  const files: Files = {}
  const { end, clock, counted, logs } = await sharing($, on, files)

  await clock.advance(MINUTE)

  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])

  await end('other')
  const after = counted.writes

  await clock.advance(5 * MINUTE)

  expect(counted.writes).toBe(after)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a new session writes ; Should: take startedAt from the session usage', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.startedAt = NOW - 2 * HOUR
  await measure(30)

  expect(stored(files)?.sessions['sess-1']?.startedAt).toBe(new Date(NOW - 2 * HOUR).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a new id writes after a clear ; Should: take startedAt from the new session usage', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, live, logs } = await sharing($, on, files)

  await measure(30)
  await clock.advance(5000)
  await end('clear')
  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  live.startedAt = NOW + 5018
  await clock.advance(1000)
  await measure(31)

  expect(stored(files)?.sessions['sess-2']?.startedAt).toBe(new Date(NOW + 5018).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a new id writes after a resume ; Should: take startedAt from the new session usage', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, who, live, logs } = await sharing($, on, files)

  await measure(30)
  await clock.advance(5000)
  await end('resume')
  who.id = 'sess-2'
  record(files, 4242, 'sess-2')
  live.startedAt = NOW - 3 * HOUR
  await clock.advance(1000)
  await measure(31)

  expect(stored(files)?.sessions['sess-2']?.startedAt).toBe(new Date(NOW - 3 * HOUR).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: session.start runs a second time and the session writes again ; Should: keep startedAt from the session usage', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.startedAt = NOW - 2 * HOUR
  await measure(30)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await measure(31)

  expect(stored(files)?.sessions['sess-1']?.startedAt).toBe(new Date(NOW - 2 * HOUR).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the context rises 11 points in one call ; Should: write the context burst', async ($, on) => {
  const files: Files = {}
  const { tool, logs } = await sharing($, on, files)

  await tool(30, 1)
  await tool(41, 1)

  expect(stored(files)?.sessions['sess-1']?.context).toMatchObject({ percent: 41, burst: true })
  expect(about(logs, SHARED)).toEqual([])
})

for (const row of [
  {
    name: '[Success] When: only a 5h usage burst goes out ; Should: write once more with the same points',
    kind: 'five_hour',
    burst: { latches: { five_hour: { isOn: true, belowSince: null, litAt: NOW - 2 * MINUTE, told: { at: NOW - MINUTE, value: 60 / HOUR } } }, held: {} },
    samples: { five_hour: { resetsAt: resetIn(2.5 * HOUR), samples: [{ at: NOW - 10 * MINUTE, used: 20 }] } },
    steps: [0, 21 * MINUTE, 6 * MINUTE],
    changes: [1, 2],
  },
  {
    name: '[Success] When: only a 7d usage burst goes out ; Should: write once more with the same points',
    kind: 'seven_day',
    burst: { latches: { seven_day: { isOn: true, belowSince: null, litAt: NOW - 2 * MINUTE, told: { at: NOW - MINUTE, value: 60 / HOUR } } }, held: {} },
    samples: { seven_day: { resetsAt: resetIn(2.5 * HOUR), samples: [{ at: NOW - 10 * MINUTE, used: 20 }] } },
    steps: [0, 21 * MINUTE, 46 * MINUTE],
    changes: [0, 1],
  },
] satisfies { name: string; kind: 'five_hour' | 'seven_day'; burst: object; samples: object; steps: [number, number, number]; changes: [number, number] }[]) {
  test(row.name, async ($, on) => {
    const files: Files = {}
    const { burst, samples } = row
    const { tool, counted, logs } = await sharing($, on, files, { stored: { burst, samples } })

    await tool(30, 30, row.steps[0], row.kind)
    await tool(30, 30, row.steps[1], row.kind)
    const before = counted.changes

    await tool(30, 30, row.steps[2], row.kind)

    expect([before, counted.changes]).toEqual(row.changes)
    expect(about(logs, SHARED)).toEqual([])
  })
}

test('[Success] When: a limit has no reset time or an unknown kind ; Should: write no window and no extra write', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30)
  await measure(30, [{ kind: 'spend_limit', percentUsed: 5, resetsAt: resetIn(HOUR) }])
  await measure(30, [{ kind: 'spend_limit', percentUsed: 9, resetsAt: resetIn(HOUR) }])

  expect(counted.writes).toBe(1)

  await measure(30, [{ kind: 'five_hour', percentUsed: 30 }])

  expect(stored(files)?.account.windows).toEqual({})
  expect(counted.writes).toBe(2)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: no context figure is known ; Should: write null for the percent and the tokens', async ($, on) => {
  const files: Files = {}
  const { clock, logs } = await sharing($, on, files)

  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  await clock.settle()

  expect(stored(files)?.sessions['sess-1']?.context).toMatchObject({ percent: null, tokens: null, window: 1_000_000 })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: two measures run and 60 s pass ; Should: beat once', async ($, on) => {
  const files: Files = {}
  const { measure, clock, counted, logs } = await sharing($, on, files)

  await measure(30)
  await measure(40)
  await measure(50)
  const before = counted.writes

  await clock.advance(MINUTE)

  expect(counted.writes).toBe(before + 1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session ended for another reason and a measure follows ; Should: start the heartbeat again', async ($, on) => {
  const files: Files = {}
  const { measure, end, clock, logs } = await sharing($, on, files)

  await measure(30)
  await end('other')
  await measure(30)
  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record holds a number procStart ; Should: copy it as text', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  putFile(files, RECORD, JSON.stringify({ sessionId: 'sess-1', procStart: 12345 }))
  await measure(30)

  expect(stored(files)?.sessions['sess-1']).toMatchObject({ procStart: '12345' })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record has no procStart ; Should: write a null procStart', async ($, on) => {
  const files: Files = {}
  const { measure, logs } = await sharing($, on, files)

  putFile(files, RECORD, JSON.stringify({ sessionId: 'sess-1' }))
  await measure(30)

  expect(stored(files)?.sessions['sess-1']).toMatchObject({ procStart: null })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the record is JSON null or text ; Should: still write with a null procStart', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  putFile(files, RECORD, 'null')
  await measure(30)
  await clock.advance(1000)
  putFile(files, RECORD, '"x"')
  await measure(31, FIVE(31))

  expect(stored(files)?.sessions['sess-1']).toMatchObject({ procStart: null })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: no folder variable is set ; Should: write nothing and log why', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { env: {} })

  await measure(30)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: no folder variable is set'])
})

test('[Fail] When: CLAUDE_PID is missing ; Should: write nothing and log why', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { hookEnv: {} })

  await measure(30)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: CLAUDE_PID is not a whole number'])
})

test('[Fail] When: CLAUDE_PID is missing and three minutes pass ; Should: log one line and run no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files, { hookEnv: {} })

  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: CLAUDE_PID is not a whole number'])
})

test('[Fail] When: no folder variable is set and three minutes pass ; Should: log one line and run no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files, { env: {} })

  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: no folder variable is set'])
})

test('[Fail] When: plugin.json has no version and three minutes pass ; Should: log one line and run no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted, logs } = await sharing($, on, files, { manifest: '{}' })

  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: plugin.json has no version'])
})

test('[Success] When: two measures write ; Should: read the Claude Code record once', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30)
  await measure(50)

  expect([counted.writes, counted.reads]).toEqual([2, 2])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: CLAUDE_PID is missing and two measures run ; Should: write nothing and log one line', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { hookEnv: {} })

  await measure(30)
  await measure(50)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: CLAUDE_PID is not a whole number'])
})

test('[Fail] When: CLAUDE_PID is missing and session.start runs again ; Should: start no beat', async ($, on) => {
  const files: Files = {}
  const { clock, counted } = await sharing($, on, files, { hookEnv: {} })

  await clock.advance(MINUTE)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(3 * MINUTE)

  expect([counted.writes, counted.usages]).toEqual([0, 1])
})

test('[Success] When: the Claude Code record does not exist ; Should: write a null procStart and keep the heartbeat', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs } = await sharing($, on, files)

  delete files[RECORD]
  await measure(30)

  expect(stored(files)?.sessions['sess-1']?.procStart).toBeNull()

  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: hookEnv refuses once, then answers ; Should: log one line, then write the entry', async ($, on) => {
  const files: Files = {}
  const { measure, live, logs } = await sharing($, on, files)

  live.isHookEnvDown = true
  await measure(30)
  live.isHookEnvDown = false
  await measure(31)

  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: HooksError: headroom: $.process.hookEnv: env down'])
  expect(Object.keys(stored(files)?.sessions ?? {})).toEqual(['sess-1'])
})

test('[Fail] When: the record read gives half-written text once ; Should: write a null procStart, then the record value at the next write', async ($, on) => {
  const files: Files = {}
  const { measure, clock, live, logs } = await sharing($, on, files)

  live.isRecordTorn = true
  await measure(30)

  expect(stored(files)?.sessions['sess-1']?.procStart).toBeNull()

  live.isRecordTorn = false
  await clock.advance(1000)
  await measure(30, FIVE(31))

  expect(stored(files)?.sessions['sess-1']?.procStart).toBe('98765')
  expect(about(logs, SHARED)).toHaveLength(1)
})

test('[Fail] When: plugin.json has no version ; Should: write nothing and log why', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files, { manifest: '{}' })

  await measure(30)

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: plugin.json has no version'])
})

test('[Fail] When: the session id cannot be read ; Should: answer the hook and log one line', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs, live } = await sharing($, on, files)

  live.isIdDown = true
  await measure(30)

  expect(counted.writes).toBe(0)
  expect(logs.filter(line => line.startsWith('headroom: the shared file could not be updated'))).toHaveLength(1)
})

test('[Fail] When: the usage read fails at the heartbeat ; Should: log the heartbeat and beat again', async ($, on) => {
  const files: Files = {}
  const { measure, clock, logs, live } = await sharing($, on, files)

  await measure(30)
  live.isUsageDown = true
  await clock.advance(MINUTE)
  live.isUsageDown = false
  await clock.advance(MINUTE)

  expect(logs.filter(line => line.startsWith('headroom: the shared file heartbeat failed'))).toHaveLength(1)
  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + 2 * MINUTE).toISOString())
})

test('[Success] When: a session ends that never wrote ; Should: touch no file', async ($, on) => {
  const files: Files = {}
  const { end, counted, logs } = await sharing($, on, files)

  await end('other')

  expect(counted.writes).toBe(0)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: several measures run ; Should: read the record and the manifest once and the settings only at a beat', async ($, on) => {
  const files: Files = {}
  const { measure, counted, clock, logs } = await sharing($, on, files)

  await measure(30)
  await measure(31)
  await measure(32)

  expect([counted.reads, counted.settings]).toEqual([2, 0])

  await clock.advance(MINUTE)

  expect(counted.settings).toBe(1)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the session ends twice ; Should: remove its entry once', async ($, on) => {
  const files: Files = {}
  const { measure, end, counted, logs } = await sharing($, on, files)

  await measure(30)
  await end('other')
  const after = counted.writes

  await end('other')

  expect(counted.writes).toBe(after)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a window reset time moves with the same points ; Should: write the new reset time', async ($, on) => {
  const files: Files = {}
  const { measure, counted, clock, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await clock.advance(1000)
  await measure(30, [{ kind: 'five_hour', percentUsed: 30, resetsAt: resetIn(5 * HOUR) }])

  expect(counted.writes).toBe(2)
  expect(stored(files)?.account.windows.five_hour?.resetsAt).toBe(resetIn(5 * HOUR))
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the usage read fails after a state change ; Should: answer the hook and log one line', async ($, on) => {
  const files: Files = {}
  const { logs, live, counted } = await sharing($, on, files)

  live.isUsageDown = true
  const result = await $.session.state({ status: 'busy' })

  expect(result).toEqual({ status: 'busy' })
  expect(counted.writes).toBe(0)
  expect(logs.filter(line => line.startsWith('headroom: the shared file could not be updated'))).toHaveLength(1)
})

const SEVENTEEN = { five_hour: [4, 3, 2, 1].map(n => ({ resetsAt: resetIn(-n * 5 * HOUR), final: 17 })) }

const seedHistory = (files: Files): void => {
  putFile(files, STATE_FILE, JSON.stringify({ version: 1, writer: '1.2.0', account: { windows: {} }, sessions: {}, history: SEVENTEEN }))
}

const LIT = { isOn: true, belowSince: null, litAt: NOW - 2 * MINUTE, told: { at: NOW - MINUTE, value: 45 / HOUR } }
const CASE_1: SessionRateLimit = { kind: 'five_hour', percentUsed: 50, resetsAt: resetIn(2 * HOUR) }
const CASE_3: SessionRateLimit = { kind: 'five_hour', percentUsed: 20, resetsAt: resetIn(3 * HOUR) }
const YOUNG: SessionRateLimit = { kind: 'five_hour', percentUsed: 2, resetsAt: resetIn(4.8 * HOUR) }
const CASE_1_DERIVED = { atReset: 74.5, rate: 12.2, pace: -51, level: 'ok', outAt: null, burst: null }
const NO_DERIVED = { atReset: null, rate: null, pace: null, level: null, outAt: null, burst: null }

for (const row of [
  {
    name: '[Success] When: the first worked case measures with four 5h windows of final 17 in the file ; Should: write atReset 74.5, rate 12.2 and pace -51 ok',
    hasHistory: true,
    stored: {},
    limit: CASE_1,
    derived: CASE_1_DERIVED,
  },
  {
    name: '[Success] When: the third worked case measures with the 5h burst lit at 45% per hour ; Should: write pace +69 hot, the run-out and the burst since it lit',
    hasHistory: true,
    stored: {
      samples: { five_hour: { resetsAt: CASE_3.resetsAt, samples: [{ at: NOW - 20 * MINUTE, used: 5 }] } },
      burst: { latches: { five_hour: LIT }, held: {} },
    },
    limit: CASE_3,
    derived: { atReset: 155, rate: 45, pace: 69, level: 'hot', outAt: new Date(NOW + 6_400_000).toISOString(), burst: { rate: 45, since: new Date(NOW - 2 * MINUTE).toISOString() } },
  },
  {
    name: '[Success] When: the 5h burst is lit and its rate is not known yet ; Should: write a null burst',
    hasHistory: true,
    stored: { burst: { latches: { five_hour: LIT }, held: {} } },
    limit: CASE_1,
    derived: CASE_1_DERIVED,
  },
  {
    name: '[Success] When: a window inside its warm-up measures with history ; Should: write atReset and rate with a null pace and level',
    hasHistory: true,
    stored: {},
    limit: YOUNG,
    derived: { atReset: 22, rate: 4.2, pace: null, level: null, outAt: null, burst: null },
  },
  {
    name: '[Success] When: a window inside its warm-up measures without history ; Should: write every derived field null',
    hasHistory: false,
    stored: {},
    limit: YOUNG,
    derived: NO_DERIVED,
  },
  {
    name: '[Success] When: a window at 100% used inside its warm-up measures without history ; Should: write pace 100 over and the run-out now with no projection',
    hasHistory: false,
    stored: {},
    limit: { ...YOUNG, percentUsed: 100 },
    derived: { atReset: null, rate: null, pace: 100, level: 'over', outAt: new Date(NOW).toISOString(), burst: null },
  },
] satisfies { name: string; hasHistory: boolean; stored: Record<string, unknown>; limit: SessionRateLimit; derived: object }[]) {
  test(row.name, async ($, on) => {
    const files: Files = {}

    if (row.hasHistory) {
      seedHistory(files)
    }

    const { measure, logs } = await sharing($, on, files, { stored: row.stored })

    await measure(30, [row.limit])

    expect(stored(files)?.account.windows.five_hour).toEqual({
      updatedAt: new Date(NOW).toISOString(),
      used: row.limit.percentUsed,
      resetsAt: row.limit.resetsAt,
      ...row.derived,
    })
    expect(about(logs, SHARED)).toEqual([])
  })
}

test('[Success] When: the first measure finds four 5h windows of final 17 in the file ; Should: show pace -51% in /headroom', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files)

  live.limits = [CASE_1]
  await measure(30, [CASE_1])
  const { text } = await run($)

  expect(text).toContain('pace -51%')
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: one hour later the same used reads a lower pace level ; Should: write again with the derived fields replaced', async ($, on) => {
  const files: Files = {}
  const limit: SessionRateLimit = { kind: 'five_hour', percentUsed: 70, resetsAt: resetIn(2.5 * HOUR) }

  seedHistory(files)
  const { measure, clock, logs } = await sharing($, on, files)

  await measure(30, [limit])

  expect(stored(files)?.account.windows.five_hour).toMatchObject({ pace: 56, level: 'hot' })

  await clock.advance(HOUR)
  await measure(30, [limit])

  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW + HOUR).toISOString(),
    used: 70,
    resetsAt: limit.resetsAt,
    atReset: 92.5,
    rate: 15,
    pace: -25,
    level: 'ok',
    outAt: null,
    burst: null,
  })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: a window leaves its warm-up at ok with the same whole point ; Should: write its pace and level', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, clock, logs } = await sharing($, on, files)

  await measure(30, [YOUNG])
  await clock.advance(30 * MINUTE)
  await measure(30, [YOUNG])

  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW + 30 * MINUTE).toISOString(),
    used: 2,
    resetsAt: YOUNG.resetsAt,
    atReset: 15.9,
    rate: 3.2,
    pace: -86,
    level: 'ok',
    outAt: null,
    burst: null,
  })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Success] When: the heartbeat writes after a measure ; Should: leave the derived fields as the measure wrote them', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, clock, logs } = await sharing($, on, files)

  await measure(30, [CASE_1])
  await clock.advance(MINUTE)

  expect(stored(files)?.sessions['sess-1']?.aliveAt).toBe(new Date(NOW + MINUTE).toISOString())
  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW).toISOString(),
    used: 50,
    resetsAt: CASE_1.resetsAt,
    ...CASE_1_DERIVED,
  })
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: the history read of state.json is refused ; Should: project from the window average, log one line, and take the history of the next write', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files)

  live.limits = [CASE_1]
  live.refusedOnce = [STATE_FILE]
  await measure(30, [CASE_1])

  expect(stored(files)?.account.windows.five_hour).toMatchObject({ atReset: 83.3, rate: 16.7, pace: -33, level: 'ok', outAt: null })
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be read for its history: HooksError: headroom: $.fs.read: busy'])

  const { text } = await run($)

  expect(text).toContain('pace -51%')
})

test('[Success] When: a second measure follows a landed write ; Should: read state.json no more for its history', async ($, on) => {
  const files: Files = {}
  const { measure, counted, logs } = await sharing($, on, files)

  await measure(30, FIVE(30))
  await measure(30, FIVE(30.6))

  expect([counted.writes, counted.stateReads]).toEqual([1, 0])
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: a history read is refused while no write lands ; Should: read the history again at the next measure', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files, { refuseWrites: true })

  live.limits = [CASE_1]
  live.refusedOnce = [STATE_FILE]
  await measure(30, [CASE_1])
  await measure(30, [CASE_1])
  const { text } = await run($)

  expect(text).toContain('pace -51%')
  expect(about(logs, SHARED)).toEqual([
    'headroom: the shared file could not be read for its history: HooksError: headroom: $.fs.read: busy',
    'headroom: the shared file could not be written: HooksError: headroom: $.fs.write: disk full',
    'headroom: the shared file could not be written: HooksError: headroom: $.fs.write: disk full',
  ])
})

const SEVENTY: SessionRateLimit = { kind: 'five_hour', percentUsed: 70, resetsAt: resetIn(2.5 * HOUR) }
const SEVENTY_HOT = /^5h +70% +pace \+56% +hot /m
const SEVENTY_HOT_LATER = /^5h +70% +pace \+51% +hot /m

test('[Fail] When: a measure at 70% used with 2h30 left reads four 5h windows of final 17 and its write is refused ; Should: show pace +56% hot in /headroom and log the one write failure', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files, { refuseWrites: true })

  live.limits = [SEVENTY]
  await measure(30, [SEVENTY])
  const { text } = await run($)

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be written: HooksError: headroom: $.fs.write: disk full'])
})

test('[Success] When: a reload finds a history in $.state, another in state.json, and a measure whose write is refused ; Should: draw /headroom from the kept history', async ($, on) => {
  const files: Files = {}

  putFile(files, STATE_FILE, JSON.stringify({ version: 1, writer: '1.2.0', account: { windows: {} }, sessions: {}, history: { five_hour: SEVENTEEN.five_hour.map(one => ({ ...one, final: 40 })) } }))
  on('state.get', async (_, e, next) => {
    const got = await next(e)

    if (e.key === 'history' && got.value?.value === undefined) {
      return { value: { value: { shape: 'history-1', value: SEVENTEEN }, version: got.value?.version ?? 0 } }
    }

    return got
  })
  const { live, measure, logs } = await sharing($, on, files, { refuseWrites: true })

  live.limits = [SEVENTY]
  await measure(30, [SEVENTY])
  const { text } = await run($)

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be written: HooksError: headroom: $.fs.write: disk full'])
})

test('[Success] When: a reload finds a history in $.state, an unparsable state.json, and a measure whose write is refused ; Should: read no history from the file and log only the write path', async ($, on) => {
  const files: Files = {}

  putFile(files, STATE_FILE, 'not json {')
  on('state.get', async (_, e, next) => {
    const got = await next(e)

    if (e.key === 'history' && got.value?.value === undefined) {
      return { value: { value: { shape: 'history-1', value: SEVENTEEN }, version: got.value?.version ?? 0 } }
    }

    return got
  })
  const { live, measure, logs } = await sharing($, on, files, { refuseWrites: true })

  live.limits = [SEVENTY]
  await measure(30, [SEVENTY])
  const { text } = await run($)

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual([
    'headroom: the shared file was set aside as /cfg/headroom/state.json.bad: it was unparsable',
    'headroom: the shared file could not be written: HooksError: headroom: $.fs.write: disk full',
  ])
})

test('[Success] When: the heartbeat lands several times with an unchanged history in state.json ; Should: draw the band once for the first history and no more', async ($, on) => {
  const files: Files = {}
  const drawn = { count: 0 }

  seedHistory(files)
  on('ui.render', ($, e) => {
    drawn.count += 1
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  const { measure, live, clock, counted, logs } = await sharing($, on, files)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

  live.limits = [SEVENTY]
  drawn.count = 0
  await measure(30, [SEVENTY])
  await clock.advance(1_000)
  const first = drawn.count
  const written = counted.writes

  drawn.count = 0
  await clock.advance(3 * MINUTE)

  expect(first).toBe(1)
  expect(counted.writes).toBeGreaterThan(written)
  expect(drawn.count).toBe(0)
  expect(about(logs, SHARED)).toEqual([])
  expect((await run($)).text).toMatch(SEVENTY_HOT_LATER)
  await band.unmount()
})

test('[Success] When: /headroom is asked while the first measure of a process is queued ; Should: show the pace with the history that measure read', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files)

  live.limits = [SEVENTY]
  const [, { text }] = await Promise.all([measure(30, [SEVENTY]), run($)])

  expect(text).toMatch(SEVENTY_HOT)
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: a write is refused and the next measure has the same reading ; Should: write the window with its derived fields at the next measure and log the one failure', async ($, on) => {
  const files: Files = {}

  seedHistory(files)
  const { measure, live, logs } = await sharing($, on, files)

  live.writesRefused = 1
  await measure(30, [CASE_1])
  await measure(30, [CASE_1])

  expect(stored(files)?.account.windows.five_hour).toEqual({
    updatedAt: new Date(NOW).toISOString(),
    used: 50,
    resetsAt: CASE_1.resetsAt,
    ...CASE_1_DERIVED,
  })
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be written: HooksError: headroom: $.fs.write: disk full'])
})

test('[Success] When: the session ends after another session added history ; Should: take the history its last write read', async ($, on) => {
  const files: Files = {}
  const { measure, end, live, logs } = await sharing($, on, files)

  live.limits = [CASE_1]
  await measure(30, [CASE_1])
  const doc = stored(files)

  putFile(files, STATE_FILE, JSON.stringify({ ...doc, history: SEVENTEEN }))
  await end('clear')
  const { text } = await run($)

  expect(text).toContain('pace -51%')
  expect(about(logs, SHARED)).toEqual([])
})

test('[Fail] When: no folder variable is set and a tool raises the context to 67% ; Should: still hand the hot line to the model and log only the setup line', async ($, on) => {
  const files: Files = {}
  const { tool, logs } = await sharing($, on, files, { env: {} })

  const ran = await tool(67, 1)

  expect(ran.additionalContext).toEqual([HOT_67])
  expect(about(logs, SHARED)).toEqual(['headroom: the shared file could not be set up: Error: no folder variable is set'])
})
