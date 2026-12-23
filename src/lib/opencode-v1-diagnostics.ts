/**
 * Where an OpenCode v1 diagnostic goes: the host log always, standard error
 * unless the screen is interactive, and a toast when the person can fix it or a
 * feature stopped.
 *
 * Nothing here is awaited, and nothing it does reaches the caller: the config
 * loader reads a sink that throws as a failed load of the project file.
 */
import os from 'node:os'
import path from 'node:path'
import { type ToastBody, toastBody, toastText } from './diagnostic-toast.js'
import {
  claimDiagnostic,
  type DiagnosticIdentity,
  type DiagnosticNotice,
  releaseDiagnostic,
} from './diagnostics.js'

export { TOAST_TEXT_LIMIT, toastText } from './diagnostic-toast.js'

const TOAST_POINTER = 'Full text: OpenCode log, service=systematic.'
/** A toast sent during plugin start is lost, so the first ones wait. */
const START_DELAY_MS = 5_000
/** How long a queued diagnostic waits for others to share its toast. */
const COALESCE_MS = 1_000

/** The two host calls the sink makes. A client may have neither. */
export interface V1DiagnosticClient {
  readonly app?: {
    log?(entry: {
      body: {
        service: string
        level: 'warn' | 'error'
        message: string
        extra?: Record<string, unknown>
      }
    }): unknown
  }
  readonly tui?: {
    showToast?(call: { body: ToastBody; query: { directory: string } }): unknown
  }
}

export interface ToastScheduler {
  now(): number
  setTimeout(run: () => void, ms: number): { unref(): void }
}

const processScheduler: ToastScheduler = {
  now: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
}

/**
 * Whether anything written to standard error lands on top of the screen. The
 * local TUI runs the server in a worker; `--mini` draws from the main thread.
 * After a bare `--`, a `--mini` is text for the command and not the flag.
 */
export function isInteractiveScreen({
  isMainThread = Bun.isMainThread,
  argv = process.argv,
}: {
  readonly isMainThread?: boolean
  readonly argv?: readonly string[]
} = {}): boolean {
  const separator = argv.indexOf('--')
  const flags = separator === -1 ? argv : argv.slice(0, separator)
  return !isMainThread || flags.includes('--mini')
}

interface QueuedToast {
  readonly stopped: boolean
  readonly text: string
  readonly identity: DiagnosticIdentity
  /** The sink that queued it, which alone may take it back. */
  readonly owner: symbol
}

interface ToastQueue {
  readonly items: QueuedToast[]
  /** A timer is set and will send whatever is queued when it fires. */
  pending: boolean
}

interface ToastState {
  /** When the first v1 plugin in this process started. */
  readonly startedAt: number
  readonly queues: Map<string, ToastQueue>
  /**
   * No toast before this: the last one is still on screen. One time for the
   * process, because the TUI has one toast slot whatever project sent it.
   */
  quietUntil: number
}

/**
 * On `globalThis` under a registered symbol, as the claims are: a second copy
 * of this module must keep the first start time and share the pacing.
 */
const STATE_KEY = Symbol.for('systematic.diagnostics.v1Toasts')

function toastState(scheduler: ToastScheduler): ToastState {
  const existing: unknown = Reflect.get(globalThis, STATE_KEY)
  if (existing !== undefined) return existing as ToastState
  const created: ToastState = {
    startedAt: scheduler.now(),
    queues: new Map(),
    quietUntil: 0,
  }
  Reflect.set(globalThis, STATE_KEY, created)
  return created
}

/** Forget the first start time and every queued toast. For tests. */
export function resetV1ToastState(): void {
  Reflect.deleteProperty(globalThis, STATE_KEY)
}

/** Run one channel. Nothing it does reaches the caller, now or later. */
function detach(run: () => unknown): void {
  try {
    Promise.resolve(run()).catch(() => {})
  } catch {
    // Dropped: there is nowhere left to report a failure to report.
  }
}

export interface V1DiagnosticsOptions {
  readonly client: V1DiagnosticClient
  /** The project directory: the toast's scope and part of each claim. */
  readonly directory: string
  readonly homeDir?: string
  /** Whether standard error would draw over the screen. */
  readonly interactive?: () => boolean
  readonly scheduler?: ToastScheduler
}

/** A sink for each stream a line is written to outside an interactive screen. */
export interface V1Diagnostics {
  readonly warn: (line: string, notice?: DiagnosticNotice) => void
  readonly error: (line: string, notice?: DiagnosticNotice) => void
  /**
   * Drop the toasts this sink still has waiting, so a later load can raise
   * them again. Log entries and standard error are already written.
   */
  readonly discard: () => void
}

export function createV1Diagnostics(
  options: V1DiagnosticsOptions,
): V1Diagnostics {
  const {
    client,
    directory,
    homeDir = os.homedir(),
    interactive = isInteractiveScreen,
    scheduler = processScheduler,
  } = options
  const state = toastState(scheduler)
  const owner = Symbol('systematic.diagnostics.sink')
  const queueKey = path.resolve(directory)

  const schedule = (queue: ToastQueue, ms: number): void => {
    // Unrefed, so a queued toast never keeps `opencode run` alive.
    scheduler.setTimeout(() => detach(() => flush(queue)), ms).unref()
    queue.pending = true
  }

  const flush = (queue: ToastQueue): void => {
    queue.pending = false
    if (queue.items.length === 0) return
    // Another project's toast may have been sent since this timer was set.
    const wait = state.quietUntil - scheduler.now()
    if (wait > 0) {
      schedule(queue, wait)
      return
    }
    const body = toastBody(queue.items.splice(0), TOAST_POINTER)
    if (body === undefined) return
    state.quietUntil = scheduler.now() + body.duration
    detach(() => client.tui?.showToast?.({ body, query: { directory } }))
  }

  const enqueue = (item: QueuedToast): void => {
    const queue = state.queues.get(queueKey) ?? { items: [], pending: false }
    state.queues.set(queueKey, queue)
    queue.items.push(item)
    if (queue.pending) return
    const now = scheduler.now()
    const due = Math.max(
      now + COALESCE_MS,
      state.startedAt + START_DELAY_MS,
      state.quietUntil,
    )
    schedule(queue, due - now)
  }

  const discard = (): void => {
    const queue = state.queues.get(queueKey)
    if (queue === undefined) return
    for (const item of queue.items) {
      if (item.owner === owner) releaseDiagnostic(item.identity, directory)
    }
    const others = queue.items.filter((item) => item.owner !== owner)
    queue.items.splice(0, queue.items.length, ...others)
    // Its timer sends through this sink's client, so a later load starts anew.
    if (others.length === 0) state.queues.delete(queueKey)
  }

  const toast = (line: string, notice: DiagnosticNotice): void => {
    if (notice.noticeClass === 'none') return
    if (!claimDiagnostic(notice.identity, directory)) return
    enqueue({
      stopped: notice.noticeClass === 'degraded',
      text: toastText(line, notice.toast, { homeDir, directory }),
      identity: notice.identity,
      owner,
    })
  }

  const sink =
    (print: (line: string) => void) =>
    (line: string, notice?: DiagnosticNotice): void => {
      // The v1 host writes only `extra` beside the message, not `service`, so
      // the name the toast points to has to be repeated there.
      detach(() =>
        client.app?.log?.({
          body: {
            service: 'systematic',
            level: notice?.noticeClass === 'degraded' ? 'error' : 'warn',
            message: line,
            extra: { service: 'systematic' },
          },
        }),
      )
      detach(() => {
        if (!interactive()) print(line)
      })
      if (notice !== undefined) detach(() => toast(line, notice))
    }

  return {
    warn: sink((line) => console.warn(line)),
    error: sink((line) => console.error(line)),
    discard: () => detach(discard),
  }
}
