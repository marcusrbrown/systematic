/**
 * What the OpenCode v2 TUI part does with a project's diagnostics: pull the
 * list the server part keeps, show each new problem as a toast, and show the
 * whole list on a command.
 *
 * The host is reached only through {@link TuiDiagnosticsHost}. Nothing here
 * throws or rejects into it: a TUI prints a plugin's rejection over the screen.
 */
import os from 'node:os'
import {
  diagnosticSummary,
  type ToastBody,
  toastBody,
  toastText,
} from './diagnostic-toast.js'
import type {
  V2DiagnosticLocation,
  V2DiagnosticNotice,
  V2DiagnosticsSnapshot,
} from './opencode-v2-diagnostics.js'
import { isRecord } from './validation.js'

export const DIAGNOSTICS_COMMAND = 'systematic-diagnostics'
const TOAST_POINTER = `Full text: /${DIAGNOSTICS_COMMAND}.`
/** How long a new problem waits for others to share its toast. */
const COALESCE_MS = 1_000
/** A toast sent as the TUI part starts is lost, so the first one waits. */
const START_DELAY_MS = 1_000
/** How long one pull may take before it counts as failed. */
export const PULL_DEADLINE_MS = 10_000
/**
 * The waits between attempts after a failed pull, a little over two minutes in
 * all. Then nothing until the next connect, "changed" or command run.
 */
export const RETRY_DELAYS_MS = [
  500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000,
] as const

const LIST_TITLE = 'Systematic diagnostics'
const ENTRY_TITLE = 'Systematic'
const NOTHING_RECORDED = 'No diagnostics are recorded for this project.'
const NOT_RUNNING = 'Systematic is not running for this project.'
const NOT_READABLE =
  "Systematic's diagnostics could not be read from the OpenCode server."

/** A project as the host names it. */
export type TuiLocation = V2DiagnosticLocation

export interface TuiSelectOption {
  readonly title: string
  readonly value: number
  readonly category: string
}

export interface TuiDiagnosticsHost {
  /** The project the person is viewing, read when asked. */
  viewedLocation(): TuiLocation | undefined
  /** The server part's list for that project; the answer is checked here. */
  pull(location: TuiLocation): Promise<unknown>
  /** The server part's "changed" event, of every project. */
  onChanged(listener: (location: TuiLocation | undefined) => void): () => void
  /** The data stream connected or reconnected. */
  onConnected(listener: () => void): () => void
  toast(body: ToastBody): void
  registerCommand(run: () => void): void
  /** A scrolling list; resolves with the chosen value, or nothing. */
  select(title: string, options: TuiSelectOption[]): Promise<number | undefined>
  /** A text that wraps. */
  alert(title: string, message: string): unknown
}

export interface TuiScheduler {
  now(): number
  /** Returns how to cancel it. */
  setTimeout(run: () => void, ms: number): () => void
}

const processScheduler: TuiScheduler = {
  now: () => performance.now(),
  setTimeout: (run, ms) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}

export interface TuiDiagnosticsOptions {
  readonly scheduler?: TuiScheduler
  readonly homeDir?: string
}

type PullResult =
  | { readonly state: 'ok'; readonly snapshot: V2DiagnosticsSnapshot }
  | { readonly state: 'not-running' | 'unreadable' }

interface PendingToast {
  /** The server epoch and project it was raised in. */
  readonly seen: string
  readonly project: string
  readonly key: string
  readonly stopped: boolean
  readonly text: string
}

function locationKey({ directory, workspaceID }: TuiLocation): string {
  return JSON.stringify([directory, workspaceID ?? null])
}

/** A server of another version must not break the TUI. */
function isSnapshot(value: unknown): value is V2DiagnosticsSnapshot {
  return (
    isRecord(value) &&
    typeof value.epoch === 'string' &&
    isRecord(value.location) &&
    typeof value.location.directory === 'string' &&
    Array.isArray(value.notices) &&
    Array.isArray(value.lines)
  )
}

/** Run a host call. A throw or a rejection is dropped. */
function guarded<Result>(call: () => Result): Result | undefined {
  try {
    const result = call()
    if (result instanceof Promise) result.catch(() => {})
    return result
  } catch {
    return undefined
  }
}

interface Entry {
  readonly category: string
  readonly title: string
  readonly full: string
}

/** The rows of the command's list, each with the text choosing it opens. */
function listEntries(
  snapshot: V2DiagnosticsSnapshot,
  homeDir: string,
): Entry[] {
  const roots = { homeDir, directory: snapshot.location.directory }
  const entry = (category: string, line: string): Entry => ({
    category,
    title: diagnosticSummary(line, undefined, roots),
    full: line,
  })
  const rank = (notice: V2DiagnosticNotice) =>
    notice.noticeClass === 'degraded' ? 0 : 1
  const entries = [
    ...[...snapshot.notices]
      .sort((a, b) => rank(a) - rank(b) || a.seq - b.seq)
      .map((notice) => entry('Problems', notice.line)),
    ...[...snapshot.lines]
      .sort((a, b) => b.seq - a.seq)
      .map((line) => entry('Recent lines, newest first', line.line)),
  ]
  const dropped = [
    ...(snapshot.linesDropped > 0
      ? [`${snapshot.linesDropped} older lines`]
      : []),
    ...(snapshot.noticesNotKept > 0
      ? [`${snapshot.noticesNotKept} problems`]
      : []),
  ]
  if (dropped.length === 0) return entries
  const title = `${dropped.join(' and ')} are not listed`
  return [
    ...entries,
    {
      category: 'Not shown',
      title,
      full: `${title}: Systematic keeps a limited number for each project.`,
    },
  ]
}

/** Start the TUI part. Returns how to stop it. */
export function startTuiDiagnostics(
  host: TuiDiagnosticsHost,
  options: TuiDiagnosticsOptions = {},
): () => void {
  const scheduler = options.scheduler ?? processScheduler
  const homeDir = options.homeDir ?? os.homedir()
  const startedAt = scheduler.now()
  let stopped = false

  // What was toasted, by server epoch and project.
  const shown = new Map<string, Set<string>>()
  const pending: PendingToast[] = []
  let cancelFlush: (() => void) | undefined
  let quietUntil = 0

  const flush = (): void => {
    cancelFlush = undefined
    const items = pending.splice(0)
    const body = toastBody(items, TOAST_POINTER)
    if (body === undefined) return
    quietUntil = scheduler.now() + body.duration
    try {
      host.toast(body)
    } catch {
      // Not shown, so the next pull raises it again.
      for (const item of items) shown.get(item.seen)?.delete(item.key)
    }
  }

  const scheduleFlush = (): void => {
    if (cancelFlush !== undefined || pending.length === 0) return
    const now = scheduler.now()
    const due = Math.max(
      now + COALESCE_MS,
      startedAt + START_DELAY_MS,
      quietUntil,
    )
    cancelFlush = scheduler.setTimeout(flush, due - now)
  }

  const offer = (snapshot: V2DiagnosticsSnapshot): void => {
    const project = locationKey(snapshot.location)
    const seen = JSON.stringify([snapshot.epoch, project])
    // A restarted server raises its problems again; drop what the old one left.
    for (let index = pending.length - 1; index >= 0; index--) {
      const item = pending[index]
      if (item?.project === project && item.seen !== seen) {
        pending.splice(index, 1)
      }
    }
    const keys = shown.get(seen) ?? new Set<string>()
    shown.set(seen, keys)
    const roots = { homeDir, directory: snapshot.location.directory }
    for (const notice of snapshot.notices) {
      if (keys.has(notice.key)) continue
      keys.add(notice.key)
      pending.push({
        seen,
        project,
        key: notice.key,
        stopped: notice.noticeClass === 'degraded',
        text: toastText(notice.line, notice.toast, roots),
      })
    }
    scheduleFlush()
  }

  const viewed = (): TuiLocation | undefined =>
    guarded(() => host.viewedLocation())

  // The server's spelling of each project asked for, which its events carry.
  const serverSpelling = new Map<string, string>()

  /** The host's pull, failed after `PULL_DEADLINE_MS`. */
  const pullWithDeadline = (location: TuiLocation): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const cancel = scheduler.setTimeout(
        () => reject(new Error('the server did not answer')),
        PULL_DEADLINE_MS,
      )
      Promise.resolve()
        .then(() => host.pull(location))
        .then(resolve, reject)
        .finally(cancel)
    })

  const pullOnce = async (): Promise<PullResult> => {
    const location = viewed()
    // A call with no location reaches another project's server part.
    if (location === undefined || stopped) return { state: 'unreadable' }
    try {
      const snapshot = await pullWithDeadline(location)
      if (!isSnapshot(snapshot)) return { state: 'unreadable' }
      serverSpelling.set(locationKey(location), locationKey(snapshot.location))
      return { state: 'ok', snapshot }
    } catch (error) {
      return {
        state:
          isRecord(error) && error.type === 'rpc.unavailable'
            ? 'not-running'
            : 'unreadable',
      }
    }
  }

  let attempts = 0
  let cancelRetry: (() => void) | undefined
  let running: Promise<PullResult> | undefined
  let queued: Promise<PullResult> | undefined

  const settleRetry = (result: PullResult): void => {
    if (result.state === 'ok') {
      attempts = 0
      cancelRetry?.()
      cancelRetry = undefined
      return
    }
    const delay = RETRY_DELAYS_MS[attempts]
    if (stopped || cancelRetry !== undefined || delay === undefined) return
    attempts += 1
    cancelRetry = scheduler.setTimeout(() => {
      cancelRetry = undefined
      void refresh()
    }, delay)
  }

  /** One pull at a time, and at most one more waiting for it. */
  const refresh = (): Promise<PullResult> => {
    if (running === undefined) {
      running = pullOnce()
        .then((result) => {
          if (!stopped && result.state === 'ok') {
            guarded(() => offer(result.snapshot))
          }
          settleRetry(result)
          return result
        })
        .finally(() => {
          running = undefined
        })
      return running
    }
    queued ??= running.then(() => {
      queued = undefined
      return refresh()
    })
    return queued
  }

  /** A trigger from outside: the retries start over. */
  const trigger = (): Promise<PullResult> => {
    attempts = 0
    cancelRetry?.()
    cancelRetry = undefined
    return refresh()
  }

  const openList = async (): Promise<void> => {
    const result = await trigger()
    if (result.state !== 'ok') {
      await host.alert(
        LIST_TITLE,
        result.state === 'not-running' ? NOT_RUNNING : NOT_READABLE,
      )
      return
    }
    const entries = listEntries(result.snapshot, homeDir)
    if (entries.length === 0) {
      await host.alert(LIST_TITLE, NOTHING_RECORDED)
      return
    }
    const chosen = await host.select(
      LIST_TITLE,
      entries.map(({ title, category }, value) => ({ title, value, category })),
    )
    const entry = chosen === undefined ? undefined : entries[chosen]
    if (entry !== undefined) await host.alert(ENTRY_TITLE, entry.full)
  }

  const onChanged = (location: TuiLocation | undefined): void => {
    const current = viewed()
    if (location !== undefined && current !== undefined) {
      const theirs = locationKey(location)
      const ours = locationKey(current)
      if (theirs !== ours && theirs !== serverSpelling.get(ours)) return
    }
    void trigger()
  }

  // Subscribed before the first pull, so nothing falls between them.
  const unsubscribe = [
    guarded(() =>
      host.onChanged((location) => guarded(() => onChanged(location))),
    ),
    guarded(() => host.onConnected(() => void guarded(trigger))),
  ]
  guarded(() =>
    host.registerCommand(() => {
      openList().catch(() => {})
    }),
  )
  void trigger()

  return () => {
    stopped = true
    cancelFlush?.()
    cancelRetry?.()
    for (const stop of unsubscribe) if (stop !== undefined) guarded(stop)
  }
}
