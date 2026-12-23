/**
 * Where an OpenCode v2 diagnostic goes: standard error as before, and a bounded
 * list, kept for one location, that a TUI-side part pulls over the plugin RPC.
 * A v2 host discards a plugin's console output, so the list is what a person
 * can reach. Nothing is persisted.
 *
 * The RPC definition lives here so that the server and TUI parts share one
 * copy. Imports nothing from a host.
 */
import {
  type DiagnosticClass,
  type DiagnosticNotice,
  type DiagnosticReporter,
  diagnosticKey,
  MAX_CLAIMED_DIAGNOSTICS,
} from './diagnostics.js'

/** Prefix on a line this adapter words itself. */
export const DIAGNOSTIC_PREFIX = 'systematic:'

/** The most recent lines a location keeps, toast or not. */
export const MAX_RECENT_LINES = 200

/** The most distinct notices a location keeps, each with its full line. */
export const MAX_KEPT_NOTICES = 100

/**
 * The server part's RPC, as plain JSON Schema: one method returning everything
 * for the location the caller names, and one event that carries nothing. A call
 * with no input passes `null`.
 */
export const DIAGNOSTICS_RPC = {
  id: 'systematic',
  methods: {
    diagnostics: {
      input: { type: 'null' },
      output: {
        type: 'object',
        required: [
          'epoch',
          'location',
          'notices',
          'noticesNotKept',
          'lines',
          'linesDropped',
        ],
        properties: {
          epoch: { type: 'string' },
          location: { type: 'object' },
          notices: { type: 'array', items: { type: 'object' } },
          noticesNotKept: { type: 'integer' },
          lines: { type: 'array', items: { type: 'object' } },
          linesDropped: { type: 'integer' },
        },
      },
    },
  },
  events: { changed: { schema: { type: 'object' } } },
} as const

/** The location a list belongs to, as strict JSON. */
export interface V2DiagnosticLocation {
  readonly directory: string
  readonly workspaceID?: string
}

/** A problem the person can fix, or a feature that stopped. */
export interface V2DiagnosticNotice {
  /** The problem, stable across pulls and across a location set up again. */
  readonly key: string
  /** The number of the first line that raised it. */
  readonly seq: number
  readonly noticeClass: Exclude<DiagnosticClass, 'none'>
  /** The full line as printed. */
  readonly line: string
  /** The emit site's short text, when the line would lose too much at a cut. */
  readonly toast?: string
}

export interface V2DiagnosticLine {
  readonly seq: number
  readonly line: string
}

/** What one pull returns. */
export interface V2DiagnosticsSnapshot {
  /** One value for this server process: a new one means it restarted. */
  readonly epoch: string
  readonly location: V2DiagnosticLocation
  /** Distinct problems, in the order first raised. */
  readonly notices: readonly V2DiagnosticNotice[]
  /** Distinct problems past `MAX_KEPT_NOTICES`, itself counted up to a bound. */
  readonly noticesNotKept: number
  /** Every recent diagnostic, oldest first. */
  readonly lines: readonly V2DiagnosticLine[]
  /** Older lines that left the list. */
  readonly linesDropped: number
}

export interface V2Diagnostics {
  /** A line this adapter words: written to standard error with the prefix. */
  readonly report: DiagnosticReporter
  /** A whole line written with `console.warn`, as the config loader's are. */
  readonly warn: DiagnosticReporter
  /** A whole line written with `console.error`. */
  readonly error: DiagnosticReporter
  snapshot(): V2DiagnosticsSnapshot
  /**
   * The one listener, called after each line is kept and never awaited. What it
   * throws or rejects with is dropped.
   */
  onChange(listener: () => unknown): void
}

/**
 * On `globalThis` under a registered symbol: every location's module instance
 * in one server process must answer with the same epoch.
 */
const EPOCH_KEY = Symbol.for('systematic.diagnostics.v2Epoch')

function serverEpoch(): string {
  const existing: unknown = Reflect.get(globalThis, EPOCH_KEY)
  if (typeof existing === 'string') return existing
  const created = crypto.randomUUID()
  Reflect.set(globalThis, EPOCH_KEY, created)
  return created
}

/** Nothing `run` does reaches the caller, now or later. */
function detach(run: () => unknown): void {
  try {
    Promise.resolve(run()).catch(() => {})
  } catch {
    // Dropped: there is nowhere left to report a failure to report.
  }
}

/** The list and the reporters for one location. */
export function createV2Diagnostics(
  location: V2DiagnosticLocation,
): V2Diagnostics {
  const { directory, workspaceID } = location
  const epoch = serverEpoch()
  const lines: V2DiagnosticLine[] = []
  const notices = new Map<string, V2DiagnosticNotice>()
  const notKept = new Set<string>()
  let linesDropped = 0
  let lastSeq = 0
  let listener: (() => unknown) | undefined

  const keepNotice = (
    line: string,
    seq: number,
    { noticeClass, identity, toast }: DiagnosticNotice,
  ): void => {
    if (noticeClass === 'none') return
    const key = diagnosticKey(identity, directory)
    if (notices.has(key)) return
    if (notices.size >= MAX_KEPT_NOTICES) {
      if (notKept.size < MAX_CLAIMED_DIAGNOSTICS) notKept.add(key)
      return
    }
    notices.set(key, {
      key,
      seq,
      noticeClass,
      line,
      ...(toast !== undefined && { toast }),
    })
  }

  const keep = (line: string, notice: DiagnosticNotice): void => {
    lastSeq += 1
    lines.push({ seq: lastSeq, line })
    if (lines.length > MAX_RECENT_LINES) {
      lines.shift()
      linesDropped += 1
    }
    keepNotice(line, lastSeq, notice)
    if (listener !== undefined) detach(listener)
  }

  const sink =
    (print: (line: string) => void): DiagnosticReporter =>
    (line, notice) => {
      detach(() => print(line))
      detach(() => keep(line, notice))
    }

  const error = sink((line) => console.error(line))

  return {
    report: (message, notice) =>
      error(`${DIAGNOSTIC_PREFIX} ${message}`, notice),
    warn: sink((line) => console.warn(line)),
    error,
    snapshot: () => ({
      epoch,
      location: {
        directory,
        ...(workspaceID !== undefined && { workspaceID }),
      },
      notices: [...notices.values()],
      noticesNotKept: notKept.size,
      lines: [...lines],
      linesDropped,
    }),
    onChange(changed) {
      listener = changed
    },
  }
}
