/** What headroom does when a level is active, from least to most severe. */
export type Action = 'none' | 'alert' | 'ask' | 'block'

/** The name of a level on either ladder. */
export type LevelName = 'warm' | 'hot' | 'full' | 'over'

/** One rung of a ladder: the threshold where it starts and its action. */
export type Level = { name: LevelName; at: number; action: Action }

/** One active level, with the value that reached it and, for pace, its window. */
export type Hit =
  | { ladder: 'context'; level: Level; value: number }
  | { ladder: 'pace'; level: Level; value: number; window: '5h' | '7d' }

/** The current level of each ladder, null when none is reached. */
export type Active = { context: Hit | null; pace: Hit | null }

/** The calibration numbers behind bursts, projections and the reset timer, durations in milliseconds. */
export type Tuning = {
  burst: { five_hour: { factor: number; release: number }; seven_day: { factor: number; release: number } }
  lookback: { five_hour: number; seven_day: number }
  contextCalls: number
  contextRise: number
  contextRelease: number
  margin: { context: number; five_hour: number; seven_day: number }
  jitter: number
  warmup: number
  wakeDelay: number
}

/** Whether one burst is on, since when it sits below its release bound, when it lit, and what the model was last told; times are milliseconds for usage and tool-call counts for context. */
export type Latch = { isOn: boolean; belowSince: number | null; litAt: number | null; told: { at: number; value: number } | null }

/** The latch of each burst: context and each rate-limit window kind. */
export type Latches = Partial<Record<string, Latch>>

/** The level each ladder key stood at after the last reading: `context` and each rate-limit window kind. */
export type Held = Partial<Record<string, LevelName>>

/** The usage burst and margin state of the rate-limit windows, kept across restarts because the quota belongs to the account; context state stays in its session. */
export type Kept = { latches: Latches; held: Held }

/** One usage reading kept for the burst: when, and the percent used. */
export type Sample = { at: number; used: number }

/** The recent usage samples of one window, tied to its reset time. */
export type Trail = { resetsAt: string; samples: Sample[] }

/** The recent usage samples of each rate-limit window kind. */
export type Samples = Partial<Record<string, Trail>>

/** The last reading headroom measured: context fill and each window. */
export type Reading = {
  context: number | undefined
  rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]
}

/** A window that ended: when it was due to reset and the last use seen. */
export type HistoryEntry = { resetsAt: string; final: number }

/** Whether the person answered the current ask: not yet, continue, or block. */
export type Grant = 'pending' | 'granted' | 'blocked'

/** A subagent that edited a file: its label, its context in tokens when it began editing and at its last report, its last request time and cache lifetime in milliseconds, when it last reported, and when it last called a tool (0 before any call is stamped). */
export type Implementer = { id: string; label: string; began: number; context: number; lastAt: number | null; ttlMs: number; reportedAt: number; calledAt: number }

/** The 5h reset the wake timer is armed for, and the five_hour use when it armed. */
export type Armed = { resetsAt: string; used: number }

/** Each implementer, by agent id. */
export type Implementers = Partial<Record<string, Implementer>>

declare module 'claude-code' {
  interface PluginState {
    headroom: {
      levels: Shaped<Active>
      pending: string | null
      grant: Shaped<Grant>
      armedFor: Shaped<Armed | null>
      reading: Reading | null
      history: Shaped<Partial<Record<string, HistoryEntry[]>> | null>
      details: boolean
      samples: Samples
      trail: number[]
      latches: Latches
      held: Held
      calls: number
      implementers: Implementers
      tick: number
    }
  }
}
