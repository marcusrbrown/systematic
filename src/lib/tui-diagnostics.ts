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

/**
 * The characters one row of the list shows whole. The dialog cut rows at 52
 * columns, and the alert wraps at about the same width, on a live screen.
 */
export const ROW_CHARS = 48
/** The most rows a line may take in the alert, which does not scroll. */
export const ALERT_MAX_ROWS = 10

const LIST_TITLE = 'Systematic diagnostics'
const ENTRY_TITLE = 'Systematic'
const FULL_LINE_TITLE = 'Systematic: full line'
const NOTHING_RECORDED = 'No diagnostics are recorded for this project.'
const NOT_RUNNING = 'Systematic is not running for this project.'
const NOT_READABLE =
  "Systematic's diagnostics could not be read from the OpenCode server."

/** A project as the host names it. */
export type TuiLocation = V2DiagnosticLocation

export interface TuiSelectOption {
  readonly title: string
  readonly value: number
  readonly category?: string
}

export interface TuiDiagnosticsHost {
  /** The project the person is viewing, read when asked. */
  viewedLocation(): TuiLocation | undefined
  /**
   * The server part's list for that project; the answer is checked here.
   * `signal` aborts the call when it has taken too long.
   */
  pull(location: TuiLocation, signal: AbortSignal): Promise<unknown>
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

type PullAnswer =
  | { readonly state: 'ok'; readonly snapshot: V2DiagnosticsSnapshot }
  | { readonly state: 'not-running' | 'unreadable' }

type PullResult = PullAnswer & {
  /** The project that was asked for. */
  readonly project: string | undefined
}

/** The retries of one project that does not answer. */
interface Retry {
  attempts: number
  cancel?: () => void
}

/** The retry owner when the host names no project: it pulls whatever is next. */
const NO_PROJECT = ''

interface PendingToast {
  readonly key: string
  readonly stopped: boolean
  readonly text: string
}

/** The problems of one project that no toast has named yet. */
interface Waiting {
  /** The server epoch and project they were raised in. */
  readonly seen: string
  readonly items: readonly PendingToast[]
}

function locationKey({ directory, workspaceID }: TuiLocation): string {
  return JSON.stringify([directory, workspaceID ?? null])
}

function isCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0
}

function isLine(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && isCount(value.seq) && typeof value.line === 'string'
}

function isNotice(value: unknown): boolean {
  return (
    isLine(value) &&
    typeof value.key === 'string' &&
    (value.noticeClass === 'fixable' || value.noticeClass === 'degraded') &&
    (value.toast === undefined || typeof value.toast === 'string')
  )
}

function isLocation(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.directory === 'string' &&
    (value.workspaceID === undefined || typeof value.workspaceID === 'string')
  )
}

/** Every field read here: a server of another version must not break the TUI. */
function isSnapshot(value: unknown): value is V2DiagnosticsSnapshot {
  return (
    isRecord(value) &&
    typeof value.epoch === 'string' &&
    isLocation(value.location) &&
    Array.isArray(value.notices) &&
    value.notices.every(isNotice) &&
    isCount(value.noticesNotKept) &&
    Array.isArray(value.lines) &&
    value.lines.every(isLine) &&
    isCount(value.linesDropped)
  )
}

/**
 * A text cut into rows of at most `ROW_CHARS`, at a newline, else after the
 * last space that fits, else inside the token. The rows join back to the text.
 */
export function chunkLine(text: string): string[] {
  const points = [...text]
  const chunks: string[] = []
  let from = 0
  while (from < points.length) {
    const row = points.slice(from, from + ROW_CHARS)
    const newline = row.indexOf('\n')
    let length = row.length
    if (newline !== -1) length = newline + 1
    else if (from + ROW_CHARS < points.length) {
      const space = row.findLastIndex((point) => /\s/.test(point))
      if (space > 0) length = space + 1
    }
    chunks.push(row.slice(0, length).join(''))
    from += length
  }
  return chunks
}

function fitsAlert(text: string): boolean {
  let rows = 0
  for (const part of text.split('\n')) {
    rows += Math.max(1, Math.ceil(part.length / ROW_CHARS))
  }
  return rows <= ALERT_MAX_ROWS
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

  // What a toast has named, by server epoch and project.
  const shown = new Map<string, Set<string>>()
  // What none has named yet, by the project asked for.
  const waiting = new Map<string, Waiting>()
  let cancelFlush: (() => void) | undefined
  // One for all projects: the TUI has one toast slot.
  let quietUntil = 0

  const viewed = (): TuiLocation | undefined =>
    guarded(() => host.viewedLocation())

  const viewedProject = (): string | undefined => {
    const location = viewed()
    return location === undefined ? undefined : locationKey(location)
  }

  /** Toast the problems of the project on screen, and of no other. */
  const flush = (): void => {
    cancelFlush = undefined
    const project = viewedProject()
    const batch = project === undefined ? undefined : waiting.get(project)
    if (project === undefined || batch === undefined) return
    const body = toastBody(batch.items, TOAST_POINTER)
    if (body === undefined) return
    waiting.delete(project)
    quietUntil = scheduler.now() + body.duration
    try {
      host.toast(body)
    } catch {
      // Not shown, so the next pull raises it again.
      return
    }
    const keys = shown.get(batch.seen) ?? new Set<string>()
    for (const item of batch.items) keys.add(item.key)
    shown.set(batch.seen, keys)
  }

  const scheduleFlush = (): void => {
    if (cancelFlush !== undefined) return
    const now = scheduler.now()
    const due = Math.max(
      now + COALESCE_MS,
      startedAt + START_DELAY_MS,
      quietUntil,
    )
    cancelFlush = scheduler.setTimeout(flush, due - now)
  }

  /** The newest answer for a project replaces what was waiting for it. */
  const offer = (project: string, snapshot: V2DiagnosticsSnapshot): void => {
    const seen = JSON.stringify([snapshot.epoch, project])
    const roots = { homeDir, directory: snapshot.location.directory }
    const items = snapshot.notices
      .filter((notice) => shown.get(seen)?.has(notice.key) !== true)
      .map((notice) => ({
        key: notice.key,
        stopped: notice.noticeClass === 'degraded',
        text: toastText(notice.line, notice.toast, roots),
      }))
    if (items.length === 0) {
      waiting.delete(project)
      return
    }
    waiting.set(project, { seen, items })
    scheduleFlush()
  }

  // The server's spelling of each project asked for, which its events carry.
  const serverSpelling = new Map<string, string>()

  // Projects with a host call that has not settled, past its deadline or not.
  const unsettled = new Set<string>()
  // Projects something asked for while such a call was out.
  const askedMeanwhile = new Set<string>()
  const abandonAll = new Set<() => void>()

  // By the project asked for, so no reply can settle another project's.
  const retries = new Map<string, Retry>()
  let running: Promise<PullResult> | undefined
  let queued: Promise<PullResult> | undefined

  const dropRetry = (owner: string): void => {
    retries.get(owner)?.cancel?.()
    retries.delete(owner)
  }

  const settleRetry = (
    project: string | undefined,
    result: PullAnswer,
  ): void => {
    const owner = project ?? NO_PROJECT
    if (result.state === 'ok') {
      dropRetry(owner)
      dropRetry(NO_PROJECT)
      return
    }
    const retry = retries.get(owner) ?? { attempts: 0 }
    const delay = RETRY_DELAYS_MS[retry.attempts]
    if (stopped || retry.cancel !== undefined || delay === undefined) return
    retries.set(owner, retry)
    retry.attempts += 1
    retry.cancel = scheduler.setTimeout(() => {
      retry.cancel = undefined
      retryNow(owner)
    }, delay)
  }

  /** Off screen, a retry makes no call and waits its next turn. */
  const retryNow = (owner: string): void => {
    if (owner === NO_PROJECT || viewedProject() === owner) {
      void refresh()
      return
    }
    settleRetry(owner, { state: 'unreadable' })
  }

  const read = (project: string, answer: unknown): PullAnswer => {
    if (!isSnapshot(answer)) return { state: 'unreadable' }
    serverSpelling.set(project, locationKey(answer.location))
    return { state: 'ok', snapshot: answer }
  }

  /** Use an answer only if the project it was asked for is still on screen. */
  const use = (project: string, result: PullAnswer): void => {
    if (stopped || result.state !== 'ok') return
    if (viewedProject() !== project) return
    guarded(() => offer(project, result.snapshot))
  }

  /**
   * One host call, rejected after `PULL_DEADLINE_MS`. An answer that arrives
   * later is still used, and then whatever was asked for meanwhile is pulled.
   */
  const askHost = (location: TuiLocation, project: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const controller = new AbortController()
      let late = false
      unsettled.add(project)
      const cancelDeadline = scheduler.setTimeout(() => {
        late = true
        reject(new Error('the server did not answer'))
        controller.abort()
      }, PULL_DEADLINE_MS)
      const abandon = () => {
        cancelDeadline()
        controller.abort()
      }
      abandonAll.add(abandon)
      /** True when something asked for the project while the call was out. */
      const release = (): boolean => {
        cancelDeadline()
        abandonAll.delete(abandon)
        unsettled.delete(project)
        return askedMeanwhile.delete(project)
      }
      const followUp = (asked: boolean): void => {
        if (asked && !stopped && viewedProject() === project) void trigger()
      }
      Promise.resolve()
        .then(() => host.pull(location, controller.signal))
        .then(
          (answer) => {
            const asked = release()
            if (!late) {
              resolve(answer)
              return
            }
            const result = read(project, answer)
            if (result.state === 'ok') settleRetry(project, result)
            use(project, result)
            followUp(asked)
          },
          (error) => {
            const asked = release()
            reject(error)
            if (late) followUp(asked)
          },
        )
        // Nothing left to tell: a failure here must not reach the screen.
        .catch(() => {})
    })

  const pullOnce = async (): Promise<PullResult> => {
    const location = viewed()
    // A call with no location reaches another project's server part.
    if (location === undefined || stopped) {
      return { state: 'unreadable', project: undefined }
    }
    const project = locationKey(location)
    // Never a second call beside one that has not settled.
    if (unsettled.has(project)) return { state: 'unreadable', project }
    try {
      const answer = await askHost(location, project)
      return { ...read(project, answer), project }
    } catch (error) {
      return {
        state:
          isRecord(error) && error.type === 'rpc.unavailable'
            ? 'not-running'
            : 'unreadable',
        project,
      }
    }
  }

  /** One pull at a time, and at most one more waiting for it. */
  const refresh = (): Promise<PullResult> => {
    if (running === undefined) {
      running = pullOnce()
        .then((result) => {
          if (result.project !== undefined) use(result.project, result)
          settleRetry(result.project, result)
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

  /** A pull something asked for, which a call still out must not lose. */
  const request = (): Promise<PullResult> => {
    const project = viewedProject()
    if (project !== undefined && unsettled.has(project)) {
      askedMeanwhile.add(project)
    }
    return refresh()
  }

  /** A trigger from outside: the viewed project's retries start over. */
  const trigger = (): Promise<PullResult> => {
    dropRetry(viewedProject() ?? NO_PROJECT)
    dropRetry(NO_PROJECT)
    return request()
  }

  /**
   * A pull for the project on screen when it answers, not for one left while
   * it was out. Nothing when the person keeps switching.
   */
  const pullViewed = async (): Promise<PullResult | undefined> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await trigger()
      if (result.project === viewedProject()) return result
    }
    return undefined
  }

  const openList = async (): Promise<void> => {
    const result = await pullViewed()
    if (result === undefined) return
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
    if (entry !== undefined) await showFull(entry.full)
  }

  /** The alert wraps and does not scroll; the list scrolls. */
  const showFull = async (full: string): Promise<void> => {
    if (fitsAlert(full)) {
      await host.alert(ENTRY_TITLE, full)
      return
    }
    // Choosing a row only closes the list.
    await host.select(
      FULL_LINE_TITLE,
      chunkLine(full).map((chunk, value) => ({
        title: chunk.replace(/\s/g, ' ').trimEnd(),
        value,
      })),
    )
  }

  const onChanged = (location: TuiLocation | undefined): void => {
    const current = viewed()
    if (location !== undefined && current !== undefined) {
      const theirs = locationKey(location)
      const ours = locationKey(current)
      if (theirs !== ours) {
        const spelling = serverSpelling.get(ours)
        // Not named yet: this may be our project under the server's spelling.
        // One pull finds out, without starting the retries over.
        if (spelling === undefined) {
          void request()
          return
        }
        if (theirs !== spelling) return
      }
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
    for (const retry of retries.values()) retry.cancel?.()
    for (const abandon of abandonAll) abandon()
    for (const stop of unsubscribe) if (stop !== undefined) guarded(stop)
  }
}
