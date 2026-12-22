/**
 * Where an OpenCode v1 diagnostic goes: the host log always, standard error
 * unless the screen is interactive, and a toast when the person can fix it or a
 * feature stopped.
 *
 * Nothing here is awaited, and nothing it does reaches the caller: the config
 * loader reads a sink that throws as a failed load of the project file.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { claimDiagnostic, type DiagnosticNotice } from './diagnostics.js'

/** The longest diagnostic text a toast shows, before the pointer. */
export const TOAST_TEXT_LIMIT = 200
const TOAST_TITLE = 'Systematic'
const TOAST_POINTER = 'Full text: OpenCode log, service=systematic.'
/** A toast sent during plugin start is lost, so the first ones wait. */
const START_DELAY_MS = 5_000
/** How long a queued diagnostic waits for others to share its toast. */
const COALESCE_MS = 1_000
/** How long every toast is asked to stay, and so how far apart they are sent. */
const TOAST_MS = 8_000
/**
 * A sentence that starts `See <http(s) URL>`, with any words after the URL. A
 * toast cannot be clicked and is short; the line and the log keep the URL.
 */
const SEE_URL_SENTENCE =
  /(?<=^\s*|[.!?]\s+)See\s+https?:\/\/\S*[^\s.,;:!?)\]](?:\s+(?:[^.!?]|[.!?](?!\s|$))*)?[.!?]?(?=\s|$)/g

interface ToastBody {
  readonly title: string
  readonly message: string
  readonly variant: 'warning' | 'error'
  readonly duration: number
}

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
 */
export function isInteractiveScreen({
  isMainThread = Bun.isMainThread,
  argv = process.argv,
}: {
  readonly isMainThread?: boolean
  readonly argv?: readonly string[]
} = {}): boolean {
  return !isMainThread || argv.includes('--mini')
}

interface ToastRoots {
  readonly homeDir: string
  readonly directory: string
}

/** A directory as given and by real path, since a line may hold either. */
function spellings(directory: string): string[] {
  const resolved = path.resolve(directory)
  try {
    return [...new Set([resolved, fs.realpathSync(resolved)])]
  } catch {
    return [resolved]
  }
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Write the project directory as `.` and the home directory as `~`. */
function abbreviate(text: string, roots: ToastRoots): string {
  const replacements = [
    ...spellings(roots.homeDir).map((root) => [root, '~'] as const),
    ...spellings(roots.directory).map((root) => [root, '.'] as const),
  ].sort(([a], [b]) => b.length - a.length)
  let result = text
  for (const [root, short] of replacements) {
    // Never the filesystem root, which every absolute path starts with.
    if (path.dirname(root) === root) continue
    // Only a whole path segment: `/work/app` is not part of `/work/app-old`.
    const whole = `${escapePattern(root)}(?=$|[\\\\/\\s)'",:;\`]|\\.(?:\\s|$))`
    result = result.replace(new RegExp(whole, 'g'), short)
  }
  return result
}

/** The one line of a diagnostic a toast shows, without its pointer. */
export function toastText(
  line: string,
  toast: string | undefined,
  roots: ToastRoots,
): string {
  const source = toast ?? line.replace(/^(?:\[systematic\] |systematic: )/, '')
  const flat = abbreviate(source.replace(SEE_URL_SENTENCE, ''), roots)
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > TOAST_TEXT_LIMIT
    ? `${flat.slice(0, TOAST_TEXT_LIMIT - 1)}…`
    : flat
}

interface QueuedToast {
  readonly stopped: boolean
  readonly text: string
}

interface ToastQueue {
  readonly items: QueuedToast[]
  /** A timer is set and will send whatever is queued when it fires. */
  pending: boolean
  /** No toast before this: the last one is still on screen. */
  quietUntil: number
}

interface ToastState {
  /** When the first v1 plugin in this process started. */
  readonly startedAt: number
  readonly queues: Map<string, ToastQueue>
}

/**
 * On `globalThis` under a registered symbol, as the claims are: a second copy
 * of this module must keep the first start time and share the pacing.
 */
const STATE_KEY = Symbol.for('systematic.diagnostics.v1Toasts')

function toastState(scheduler: ToastScheduler): ToastState {
  const existing: unknown = Reflect.get(globalThis, STATE_KEY)
  if (existing !== undefined) return existing as ToastState
  const created: ToastState = { startedAt: scheduler.now(), queues: new Map() }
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

/** One waiting problem as it is; several as a count and the most serious. */
function toastBody(items: readonly QueuedToast[]): ToastBody | undefined {
  const stopped = items.find((item) => item.stopped)
  const shown = stopped ?? items[0]
  if (shown === undefined) return undefined
  const sentence = /[.!?…]$/.test(shown.text) ? shown.text : `${shown.text}.`
  const lead =
    items.length > 1 ? `${items.length} problems, most serious: ` : ''
  return {
    title: TOAST_TITLE,
    message: `${lead}${sentence} ${TOAST_POINTER}`,
    variant: stopped === undefined ? 'warning' : 'error',
    duration: TOAST_MS,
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

  const flush = (queue: ToastQueue): void => {
    queue.pending = false
    const body = toastBody(queue.items.splice(0))
    if (body === undefined) return
    queue.quietUntil = scheduler.now() + body.duration
    detach(() => client.tui?.showToast?.({ body, query: { directory } }))
  }

  const enqueue = (item: QueuedToast): void => {
    const key = path.resolve(directory)
    const queue = state.queues.get(key) ?? {
      items: [],
      pending: false,
      quietUntil: 0,
    }
    state.queues.set(key, queue)
    queue.items.push(item)
    if (queue.pending) return
    const now = scheduler.now()
    const due = Math.max(
      now + COALESCE_MS,
      state.startedAt + START_DELAY_MS,
      queue.quietUntil,
    )
    // Unrefed, so a queued toast never keeps `opencode run` alive.
    scheduler.setTimeout(() => detach(() => flush(queue)), due - now).unref()
    queue.pending = true
  }

  const toast = (line: string, notice: DiagnosticNotice): void => {
    if (notice.noticeClass === 'none') return
    if (!claimDiagnostic(notice.identity, directory)) return
    enqueue({
      stopped: notice.noticeClass === 'degraded',
      text: toastText(line, notice.toast, { homeDir, directory }),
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
  }
}
