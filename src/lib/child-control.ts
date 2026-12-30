/**
 * Child control for the orchestrator: message, status and cancel for a
 * child session the caller dispatched, plus the v1 resume-ownership check.
 *
 * One host-neutral core (`createChildControl`) decides ownership and words every
 * result; a small port per host (`createV1ChildPort`, `createV2ChildPort`) does
 * the host I/O. Nothing here registers anything: `opencode-v1.ts` and the v2
 * `installChildControl` below wire the tools, and only while the plan emits the
 * orchestrator.
 *
 * Rules the core keeps on every host:
 * - The caller is the session the host says is calling (tool context or hook
 *   input). The tools take only the child id (and the message text).
 * - A child is owned when the host reports it with `parentID` equal to the
 *   caller. Every confirmed other outcome (a foreign, unknown, deleted,
 *   grandchild or malformed id) gets the one fixed refusal, which names no
 *   session. A failed or timed-out lookup is never owned either, but it gets a
 *   different answer: ownership "could not be verified", and one retry of the
 *   same call is allowed.
 * - Every host call has a deadline. A message write that errors or times out is
 *   never resent: the host may already have stored it.
 * - Results say only what is known: "stored, consumption unconfirmed",
 *   "outcome uncertain, not resent", "abort accepted, stop unconfirmed".
 *
 * Imports no runtime module of `@opencode-ai/*`.
 */

import type { ToolDefinition } from '@opencode-ai/plugin'
import { z } from 'zod'
import { ORCHESTRATOR_AGENT } from './asset-plan.js'
import { diagnosticNotice } from './diagnostics.js'
import type { V2Installer } from './opencode-v2.js'
import type { V2ToolDefinition, V2ToolEditor } from './opencode-v2-skills.js'
import {
  CHILD_CANCEL_TOOL,
  CHILD_MESSAGE_TOOL,
  CHILD_STATUS_TOOL,
} from './orchestrator.js'
import { isRecord } from './validation.js'

// --- Names and fixed text ----------------------------------------------------

// The tool names live in `orchestrator.ts` (the one definition); re-exported
// here for the callers that already import them from this module.
export { CHILD_CANCEL_TOOL, CHILD_MESSAGE_TOOL, CHILD_STATUS_TOOL }

/** The one answer for every child the caller may not control. It names no session. */
export const CHILD_CONTROL_REFUSAL =
  'That id is not a child session this session dispatched, so it cannot be controlled from here.'

/**
 * The answer when the host did not answer the ownership lookup. It is not a
 * verdict on the id, so it differs from the refusal and allows one retry. It
 * names no session.
 */
export const CHILD_CONTROL_UNVERIFIED =
  'Ownership of that id could not be verified: the host did not answer the lookup. Retry the same call once; if it fails again, treat the id as not controllable and stop.'

/** What a result says when the outcome is known. Fixed so a caller can rely on the words. */
export const CHILD_CONTROL_RESULT = {
  stored: 'Message: stored, consumption unconfirmed.',
  uncertain: 'Message: outcome uncertain, not resent.',
  notSent: 'Message: not sent.',
  abortConfirmed: 'Cancel: abort accepted, stop confirmed',
  abortUnconfirmed: 'Cancel: abort accepted, stop unconfirmed',
  abortUncertain: 'Cancel: abort outcome uncertain, stop unconfirmed.',
  nothingToCancel:
    'Cancel: the child is not running, so there is nothing to cancel.',
} as const

const DEFAULT_DEADLINE_MS = 2000
/** The child id has the host's `ses_` prefix and a bounded alphanumeric tail. */
const CHILD_ID_PATTERN = /^ses_[A-Za-z0-9]{1,64}$/
/** The longest message the message tool sends. */
export const MAX_CHILD_MESSAGE_CHARS = 8000
/** Children remembered as owned, to tell a deleted child from one never owned. */
const REMEMBERED_CHILDREN = 512
/** Waits between reads of a child's state after an abort: immediate, then two short waits. */
const DEFAULT_SETTLE_DELAYS_MS = [0, 150, 350] as const
/** The wait between status reads while cancel watches for a child to start. */
const WATCH_STEP_MS = 25
/** The longest one call in the watch may take, so a stalled one leaves time for more. */
const WATCH_CALL_MS = 4 * WATCH_STEP_MS

// --- Host ports ----------------------------------------------------------------

/** What the host said about a session id. `failed` covers a transport error and a deadline. */
export type Lookup =
  | { readonly kind: 'found'; readonly parentID: string | undefined }
  | { readonly kind: 'absent' }
  | { readonly kind: 'failed' }

/**
 * Where a child is: `running` while it works, `settled` once it stopped
 * (finished, interrupted or idle), `unknown` when the host's signals are missing
 * or disagree. Only `settled` is a fact about a stopped child; `unknown` is not
 * a stop and never skips an interrupt or confirms one.
 */
export type ChildPhase = 'running' | 'settled' | 'unknown'

/** A child's state in the host's own words, with its phase. */
export interface ChildState {
  readonly label: string
  readonly phase: ChildPhase
  readonly note?: string
  /** Idle only because the host lists nothing for the child (v1). */
  readonly absent?: true
}

export type DeliverOutcome =
  /** The host accepted the message. */
  | 'stored'
  /** Nothing was sent: the child's agent and model could not be read. */
  | 'unreadable'
  /** The host answered with a definite refusal; nothing was stored. */
  | 'rejected'

export interface StopOutcome {
  /** True when the host accepted the abort. */
  readonly accepted: boolean
  /** A sentence the stop itself wants said, or nothing. Cleanup is reported through `clearPending`, not here. */
  readonly note?: string
}

/**
 * Host I/O. Each method may throw or reject; the core treats that as a failed
 * call. A message is delivered at most once; `stop` may be repeated, and cancel
 * repeats it on v1. The signal aborts at the deadline.
 */
export interface ChildPort {
  /** An abort sent before the host has started a child does nothing (v1). */
  readonly dropsEarlyAbort?: true
  readonly lookup: (id: string, signal: AbortSignal) => Promise<Lookup>
  readonly state: (id: string, signal: AbortSignal) => Promise<ChildState>
  readonly deliver: (
    id: string,
    text: string,
    signal: AbortSignal,
  ) => Promise<DeliverOutcome>
  readonly stop: (id: string, signal: AbortSignal) => Promise<StopOutcome>
  /**
   * Clears what a stop can leave standing (v1: pending permission requests).
   * The core runs it under its own deadline after an accepted abort, and on a
   * cancel that finds the child already settled, so a slow cleanup never turns
   * an accepted abort into an uncertain one. Absent on a host with nothing to
   * clear.
   */
  readonly clearPending?: (
    id: string,
    signal: AbortSignal,
  ) => Promise<{ readonly note?: string }>
}

// --- The core ------------------------------------------------------------------

export interface ChildControlOptions {
  readonly port: ChildPort
  /** Deadline for one host call, in milliseconds. */
  readonly deadlineMs?: number
  /** Waits between the state reads that follow an abort. Tests pass `[0]`. */
  readonly settleDelaysMs?: readonly number[]
}

export interface ChildControl {
  message(caller: unknown, childId: unknown, text: unknown): Promise<string>
  status(caller: unknown, childId: unknown): Promise<string>
  cancel(caller: unknown, childId: unknown): Promise<string>
  /**
   * The v1 resume check: resolves when `taskId` is absent or names a child of
   * `caller`; throws the fixed refusal otherwise.
   */
  assertResumable(caller: unknown, taskId: unknown): Promise<void>
}

type Bounded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly timedOut: boolean }

/**
 * Runs one host call under a deadline. A throw, a rejection and a deadline all
 * read as `{ ok: false }`; `timedOut` tells the deadline from the other two.
 */
export async function bounded<T>(
  deadlineMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<Bounded<T>> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<Bounded<T>>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve({ ok: false, timedOut: true })
    }, deadlineMs)
  })
  const attempt = run(controller.signal).then(
    (value): Bounded<T> => ({ ok: true, value }),
    (): Bounded<T> => ({ ok: false, timedOut: false }),
  )
  try {
    return await Promise.race([attempt, deadline])
  } finally {
    clearTimeout(timer)
  }
}

function isChildId(value: unknown): value is string {
  return typeof value === 'string' && CHILD_ID_PATTERN.test(value)
}

function isCaller(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

type Ownership =
  | { readonly kind: 'owned' }
  | { readonly kind: 'gone' }
  /** Confirmed not this caller's child, or an id that is not even well formed. */
  | { readonly kind: 'refused' }
  /** The lookup failed or timed out, so nothing is confirmed either way. */
  | { readonly kind: 'unverified' }

/** The fixed text for an ownership outcome that stops the call, or `undefined` when the call goes on. */
function refusalFor(owner: Ownership): string | undefined {
  if (owner.kind === 'refused') return CHILD_CONTROL_REFUSAL
  if (owner.kind === 'unverified') return CHILD_CONTROL_UNVERIFIED
  return undefined
}

function describeState(state: ChildState): string {
  return state.note === undefined
    ? state.label
    : `${state.label} (${state.note})`
}

/** Why a message text cannot be sent, or `undefined` when it can. */
function messageProblem(text: unknown): string | undefined {
  if (typeof text !== 'string' || text.trim() === '') {
    return 'The message text is empty.'
  }
  return text.length > MAX_CHILD_MESSAGE_CHARS
    ? `The message is longer than ${MAX_CHILD_MESSAGE_CHARS} characters.`
    : undefined
}

function describeDelivery(outcome: DeliverOutcome): string {
  switch (outcome) {
    case 'stored':
      return `${CHILD_CONTROL_RESULT.stored} The child reads it on a later round, or not at all if it finishes first.`
    case 'unreadable':
      return `${CHILD_CONTROL_RESULT.notSent} The child's agent and model could not be read.`
    case 'rejected':
      return `${CHILD_CONTROL_RESULT.notSent} The host refused the message.`
  }
}

/** The cancel result for the state read after an accepted abort. */
function describeStop(after: ChildState | undefined, note: string): string {
  if (after === undefined || after.phase !== 'settled') {
    const reading = after === undefined ? 'unreadable' : describeState(after)
    return `${CHILD_CONTROL_RESULT.abortUnconfirmed} (the child reads ${reading}).${note}`
  }
  return `${CHILD_CONTROL_RESULT.abortConfirmed} (the child reads ${describeState(after)}).${note}`
}

/** A child that may be about to start: idle by omission, or not readable. */
function mayBeUnstarted(
  port: ChildPort,
  state: ChildState | undefined,
): boolean {
  return (
    port.dropsEarlyAbort === true &&
    (state === undefined || state.absent === true)
  )
}

/**
 * The bounds of cancel's watch: open for the window, by the clock, and for as
 * long as the first abort is unanswered. A refusal of that abort closes it.
 */
function watchBounds(
  windowMs: number,
  callMs: number,
  stopping: Promise<Bounded<StopOutcome>>,
) {
  const end = performance.now() + windowMs
  let first: Bounded<StopOutcome> | undefined
  void stopping.then((reply) => {
    first = reply
  })
  const remaining = (): number =>
    first === undefined ? callMs : end - performance.now()
  const refused = (): boolean => first?.ok === true && !first.value.accepted
  return {
    refused,
    open: (): boolean => !refused() && remaining() >= WATCH_STEP_MS,
    /** What one call may take: the time left, capped. */
    left: (): number => Math.max(1, Math.min(callMs, remaining())),
  }
}

export function createChildControl(options: ChildControlOptions): ChildControl {
  const { port } = options
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS
  const settleDelays = options.settleDelaysMs ?? DEFAULT_SETTLE_DELAYS_MS
  /** Ids this process has verified as a direct child of some caller, by caller. */
  const owned = new Map<string, Set<string>>()

  const remember = (caller: string, childId: string): void => {
    const children = owned.get(caller) ?? new Set<string>()
    children.delete(childId)
    children.add(childId)
    if (children.size > REMEMBERED_CHILDREN) {
      const oldest = children.values().next()
      if (!oldest.done) children.delete(oldest.value)
    }
    owned.set(caller, children)
  }

  const run = <T>(call: (signal: AbortSignal) => Promise<T>) =>
    bounded(deadlineMs, call)

  /** Fresh lookup every time; the owned set only tells "deleted" from "never ours". */
  const ownership = async (
    caller: unknown,
    childId: unknown,
  ): Promise<Ownership> => {
    if (!isCaller(caller) || !isChildId(childId)) return { kind: 'refused' }
    const looked = await run((signal) => port.lookup(childId, signal))
    if (!looked.ok || looked.value.kind === 'failed') {
      return { kind: 'unverified' }
    }
    if (looked.value.kind === 'absent') {
      return owned.get(caller)?.has(childId) === true
        ? { kind: 'gone' }
        : { kind: 'refused' }
    }
    if (looked.value.parentID !== caller) return { kind: 'refused' }
    remember(caller, childId)
    return { kind: 'owned' }
  }

  const readState = async (
    childId: string,
    withinMs = deadlineMs,
  ): Promise<ChildState | undefined> => {
    const read = await bounded(withinMs, (signal) =>
      port.state(childId, signal),
    )
    return read.ok ? read.value : undefined
  }

  const accepted = (stopped: Bounded<StopOutcome>): boolean =>
    stopped.ok && stopped.value.accepted

  const message = async (
    caller: unknown,
    childId: unknown,
    text: unknown,
  ): Promise<string> => {
    const problem = messageProblem(text)
    if (problem !== undefined)
      return `${CHILD_CONTROL_RESULT.notSent} ${problem}`
    const owner = await ownership(caller, childId)
    const refusal = refusalFor(owner)
    if (refusal !== undefined) return refusal
    if (owner.kind === 'gone') {
      return `${CHILD_CONTROL_RESULT.notSent} The child no longer exists.`
    }
    const id = childId as string
    const state = await readState(id)
    if (state === undefined) {
      return `${CHILD_CONTROL_RESULT.notSent} The child's state could not be read.`
    }
    if (state.phase === 'unknown') {
      // Not a stop: the host's signals are missing or disagree, so the child
      // may still be working. Say that, rather than call it finished.
      return `${CHILD_CONTROL_RESULT.notSent} The child's state could not be read (${describeState(state)}). Read its status again before sending anything.`
    }
    if (state.phase === 'settled') {
      return `${CHILD_CONTROL_RESULT.notSent} The child is not running (${describeState(state)}). Continue a finished child by calling the dispatch tool again with its id.`
    }
    // One attempt. Whatever happens next, this write is never repeated.
    const delivered = await run((signal) =>
      port.deliver(id, text as string, signal),
    )
    return delivered.ok
      ? describeDelivery(delivered.value)
      : `${CHILD_CONTROL_RESULT.uncertain} It may already be stored; read the child's status before doing anything else.`
  }

  const status = async (caller: unknown, childId: unknown): Promise<string> => {
    const owner = await ownership(caller, childId)
    const refusal = refusalFor(owner)
    if (refusal !== undefined) return refusal
    if (owner.kind === 'gone')
      return 'Status: gone. The child no longer exists.'
    const state = await readState(childId as string)
    if (state === undefined) {
      return 'Status: unknown. The host did not answer in time.'
    }
    return `Status: ${describeState(state)}.`
  }

  /**
   * The approval cleanup, under its own deadline and reported on its own: done
   * says nothing unless the port has a note, failed and timed out each say so.
   * Returns the sentence with its leading space, or empty when clean.
   */
  const clearStranded = async (id: string): Promise<string> => {
    const { clearPending } = port
    if (clearPending === undefined) return ''
    const cleared = await run((signal) => clearPending(id, signal))
    if (cleared.ok) {
      return cleared.value.note === undefined ? '' : ` ${cleared.value.note}`
    }
    return cleared.timedOut
      ? ' Approval cleanup timed out: pending permission requests may still be standing.'
      : ' Approval cleanup failed: pending permission requests could not be cleared.'
  }

  /** Reads the state after an abort until the child reads settled or the waits run out. */
  const settle = async (id: string): Promise<ChildState | undefined> => {
    let last: ChildState | undefined
    for (const delay of settleDelays) {
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      last = await readState(id)
      if (last?.phase === 'settled') return last
    }
    return last
  }

  /** Aborts again unless the first abort was refused; true when accepted. */
  const abortAgain = async (
    id: string,
    bounds: ReturnType<typeof watchBounds>,
  ): Promise<boolean> =>
    !bounds.refused() &&
    accepted(await bounded(bounds.left(), (signal) => port.stop(id, signal)))

  /** A watch that ended on an abort gets one more read, a step long, to see it. */
  const lookAgain = async (
    id: string,
    last: ChildState | undefined,
  ): Promise<ChildState | undefined> =>
    last?.phase === 'running' ? readState(id, WATCH_STEP_MS) : last

  /**
   * Runs beside the first abort, which the host may drop: reads the status for
   * the settle window, by the clock, and for as long as that abort is
   * unanswered, aborting again while the child reads running. A refusal ends it.
   */
  const watch = async (id: string, stopping: Promise<Bounded<StopOutcome>>) => {
    const bounds = watchBounds(
      settleDelays.reduce((sum, delay) => sum + delay, 0),
      Math.min(WATCH_CALL_MS, deadlineMs),
      stopping,
    )
    let seen = false
    let repeated = false
    let last: ChildState | undefined
    do {
      // Only the latest read counts: after a failed one the state is unknown.
      last = await readState(id, bounds.left())
      if (last?.phase === 'running') {
        seen = true
        repeated = (await abortAgain(id, bounds)) || repeated
      } else if (seen && last?.phase === 'settled') {
        break
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(WATCH_STEP_MS, bounds.left())),
      )
      // A read started with less than a step left would only be cut off.
    } while (bounds.open())
    if (!bounds.refused()) last = await lookAgain(id, last)
    const stopped = await stopping
    const acknowledged = repeated || accepted(stopped)
    return { stopped, seen, acknowledged, last }
  }

  /** The cancel result for an unlisted child, whose first abort is in flight. */
  const afterUnlistedAbort = async (
    id: string,
    stopping: Promise<Bounded<StopOutcome>>,
  ): Promise<string> => {
    // Rejected now, without waiting for the abort reply or the watch.
    const early = clearStranded(id)
    const { stopped, seen, acknowledged, last } = await watch(id, stopping)
    // A second pass covers a request made while the child started.
    const cleanup = new Set(await Promise.all([early, clearStranded(id)]))
    const stopNote =
      stopped.ok && stopped.value.note ? ` ${stopped.value.note}` : ''
    const notes = `${stopNote}${[...cleanup].join('')}`
    if (!acknowledged) return `${CHILD_CONTROL_RESULT.abortUncertain}${notes}`
    return !seen && last?.phase === 'settled'
      ? `${CHILD_CONTROL_RESULT.nothingToCancel} (${describeState(last)}) An abort was sent in case it had not started yet.${notes}`
      : describeStop(last, notes)
  }

  const cancel = async (caller: unknown, childId: unknown): Promise<string> => {
    const owner = await ownership(caller, childId)
    const refusal = refusalFor(owner)
    if (refusal !== undefined) return refusal
    if (owner.kind === 'gone') {
      return `${CHILD_CONTROL_RESULT.nothingToCancel} It no longer exists.`
    }
    const id = childId as string
    const before = await readState(id)
    const unstarted = mayBeUnstarted(port, before)
    // Only a child known to have stopped skips the interrupt. An unknown or
    // unreadable state is not a stop, so the abort is still attempted.
    if (before?.phase === 'settled' && !unstarted) {
      // An earlier abort may have left a permission request standing: clear it
      // here, so a second cancel can recover what the first could not.
      const note = await clearStranded(id)
      return `${CHILD_CONTROL_RESULT.nothingToCancel} (${describeState(before)})${note}`
    }
    const stopping = run((signal) => port.stop(id, signal))
    if (unstarted) return afterUnlistedAbort(id, stopping)
    const stopped = await stopping
    if (!stopped.ok || !stopped.value.accepted) {
      return CHILD_CONTROL_RESULT.abortUncertain
    }
    // Three separate answers: the abort (accepted, above), the approval
    // cleanup (its own deadline) and the stop check. A slow cleanup never
    // changes the first.
    const stopNote =
      stopped.value.note === undefined ? '' : ` ${stopped.value.note}`
    const cleanupNote = await clearStranded(id)
    return describeStop(await settle(id), `${stopNote}${cleanupNote}`)
  }

  const assertResumable = async (
    caller: unknown,
    taskId: unknown,
  ): Promise<void> => {
    // No id: a new dispatch, which this check has no say in.
    if (taskId === undefined || taskId === null || taskId === '') return
    const owner = await ownership(caller, taskId)
    if (owner.kind === 'unverified') throw new Error(CHILD_CONTROL_UNVERIFIED)
    if (owner.kind !== 'owned') throw new Error(CHILD_CONTROL_REFUSAL)
  }

  return { message, status, cancel, assertResumable }
}

// --- OpenCode v1 port ------------------------------------------------------------

/** The part of the v1 SDK client the port uses. */
export interface V1ChildClient {
  readonly session: {
    get(options: {
      path: { id: string }
      signal?: AbortSignal
    }): Promise<unknown>
    status(options?: { signal?: AbortSignal }): Promise<unknown>
    messages(options: {
      path: { id: string }
      signal?: AbortSignal
    }): Promise<unknown>
    prompt(options: {
      path: { id: string }
      body: {
        noReply: boolean
        agent: string
        model: { providerID: string; modelID: string }
        parts: { type: 'text'; text: string }[]
      }
      signal?: AbortSignal
    }): Promise<unknown>
    abort(options: {
      path: { id: string }
      signal?: AbortSignal
    }): Promise<unknown>
  }
}

/** The generated client's HTTP methods, reached through the SDK client's own `_client`. */
interface RawHttpClient {
  get(options: { url: string; signal?: AbortSignal }): Promise<unknown>
  post(options: {
    url: string
    path: Record<string, string>
    body: unknown
    headers: Record<string, string>
    signal?: AbortSignal
  }): Promise<unknown>
}

function rawHttpOf(client: unknown): RawHttpClient | undefined {
  if (!isRecord(client)) return undefined
  const raw = client._client
  return isRecord(raw) &&
    typeof raw.get === 'function' &&
    typeof raw.post === 'function'
    ? (raw as unknown as RawHttpClient)
    : undefined
}

function dataOf(result: unknown): unknown {
  return isRecord(result) && !result.error ? result.data : undefined
}

function statusOf(result: unknown): number | undefined {
  if (!isRecord(result) || !isRecord(result.response)) return undefined
  const { status } = result.response
  return typeof status === 'number' ? status : undefined
}

/** The agent and model of a child's latest assistant message. */
function latestAssistantRouting(
  messages: unknown,
): { agent: string; providerID: string; modelID: string } | undefined {
  if (!Array.isArray(messages)) return undefined
  for (const entry of messages.toReversed()) {
    const info = isRecord(entry) ? entry.info : undefined
    if (!isRecord(info) || info.role !== 'assistant') continue
    const agent =
      typeof info.agent === 'string' && info.agent !== ''
        ? info.agent
        : info.mode
    const { providerID, modelID } = info
    if (
      typeof agent === 'string' &&
      agent !== '' &&
      typeof providerID === 'string' &&
      typeof modelID === 'string'
    ) {
      return { agent, providerID, modelID }
    }
  }
  return undefined
}

/** The child's pending permission ids, or `undefined` when the host's answer is not a list. */
function pendingPermissionIds(
  listed: unknown,
  childId: string,
): string[] | undefined {
  const data = dataOf(listed)
  if (!Array.isArray(data)) return undefined
  return data.flatMap((entry) =>
    isRecord(entry) &&
    entry.sessionID === childId &&
    typeof entry.id === 'string'
      ? [entry.id]
      : [],
  )
}

/**
 * One entry of the v1 status map. The host's own spellings read as they are
 * (idle is a stop, busy and retry are work). Anything else, a malformed entry
 * or a type this code does not know, is not a stop: it reads unknown, so cancel
 * still interrupts and never confirms.
 */
function readV1StatusEntry(entry: unknown): ChildState {
  if (isRecord(entry)) {
    if (entry.type === 'idle') return { label: 'idle', phase: 'settled' }
    if (entry.type === 'busy') return { label: 'busy', phase: 'running' }
    if (entry.type === 'retry') {
      return {
        label: 'retry',
        phase: 'running',
        ...(typeof entry.attempt === 'number' && {
          note: `attempt ${entry.attempt}`,
        }),
      }
    }
  }
  return {
    label: 'unknown',
    phase: 'unknown',
    note: 'the host status entry is not recognized',
  }
}

/**
 * The v1 port. Existence and ownership come from `session.get`; `session.status`
 * lists only busy and retrying sessions, so an absent entry reads `idle` for a
 * session already known to exist.
 */
export function createV1ChildPort(client: V1ChildClient): ChildPort {
  const lookup: ChildPort['lookup'] = async (id, signal) => {
    const result = await client.session.get({ path: { id }, signal })
    if (statusOf(result) === 404) return { kind: 'absent' }
    const data = dataOf(result)
    if (!isRecord(data) || data.id !== id) return { kind: 'failed' }
    return {
      kind: 'found',
      parentID: typeof data.parentID === 'string' ? data.parentID : undefined,
    }
  }

  const state: ChildPort['state'] = async (id, signal) => {
    const data = dataOf(await client.session.status({ signal }))
    if (!isRecord(data)) throw new Error('no status map')
    // `session.status` lists only busy and retrying sessions, so an omitted
    // entry for a session known to exist is idle, or not started yet.
    if (!Object.hasOwn(data, id)) {
      return { label: 'idle', phase: 'settled', absent: true }
    }
    return readV1StatusEntry(data[id])
  }

  const deliver: ChildPort['deliver'] = async (id, text, signal) => {
    // A bare stored message would run as `build` on the default model, so the
    // child's own agent and model are read and passed.
    const routing = latestAssistantRouting(
      dataOf(await client.session.messages({ path: { id }, signal })),
    )
    if (routing === undefined) return 'unreadable'
    const result = await client.session.prompt({
      path: { id },
      body: {
        noReply: true,
        agent: routing.agent,
        model: { providerID: routing.providerID, modelID: routing.modelID },
        parts: [{ type: 'text', text }],
      },
      signal,
    })
    if (isRecord(result) && result.error) {
      const code = statusOf(result)
      // A 4xx answer means the host read the request and stored nothing.
      if (code !== undefined && code >= 400 && code < 500) return 'rejected'
      throw new Error('prompt failed')
    }
    return 'stored'
  }

  // The abort alone: rejecting the child's pending permission requests is the
  // separate `clearPending` call, under its own deadline.
  const stop: ChildPort['stop'] = async (id, signal) => {
    const aborted = await client.session.abort({ path: { id }, signal })
    return { accepted: !(isRecord(aborted) && aborted.error) }
  }

  const clearPending: NonNullable<ChildPort['clearPending']> = (id, signal) =>
    rejectPending(client, id, signal)

  return {
    dropsEarlyAbort: true,
    lookup,
    state,
    deliver,
    stop,
    clearPending,
  }
}

/**
 * An abort cancels the model call and clears the status but leaves a pending
 * permission request standing. A late approval of it is not safe: the pinned
 * shell tool spawns its process before it checks the abort signal, so an
 * approved command can still start. A reject fails the permission wait and the
 * command is never spawned. Reject the child's pending requests.
 */
async function rejectPending(
  client: V1ChildClient,
  childId: string,
  signal: AbortSignal,
): Promise<{ note?: string }> {
  const raw = rawHttpOf(client)
  if (raw === undefined) {
    return { note: 'Pending permission requests could not be listed.' }
  }
  try {
    const ids = pendingPermissionIds(
      await raw.get({ url: '/permission', signal }),
      childId,
    )
    // A listing the host failed is not an empty list: nothing was cleared.
    if (ids === undefined) {
      return { note: 'Pending permission requests could not be listed.' }
    }
    let failed = 0
    for (const requestID of ids) {
      const replied = await raw.post({
        url: '/permission/{requestID}/reply',
        path: { requestID },
        body: { reply: 'reject' },
        headers: { 'Content-Type': 'application/json' },
        signal,
      })
      // 404: already answered, by another pass or with a sibling: a reject also
      // rejects the session's other pending requests.
      const gone = statusOf(replied) === 404
      if (isRecord(replied) && replied.error && !gone) failed += 1
    }
    return failed === 0
      ? {}
      : {
          note: `${failed} pending permission request(s) could not be rejected.`,
        }
  } catch {
    return { note: 'Pending permission requests could not be cleared.' }
  }
}

// --- OpenCode v2 port --------------------------------------------------------------

/**
 * The second argument of the pinned v2 session calls (`RequestOptions` in
 * `@opencode/client` 2.4.2: `signal`, `headers`, `onActivity`). The port passes
 * only `signal`, so a call still pending at its deadline is aborted rather
 * than left running. The types declare it, and the host's promise adapter
 * forwards it from 2.4.2, the v2 floor (by host source); a cancel of a read in
 * flight is not observed on a real host (HARNESSES.md, "v2 deadlines"), so the
 * core never relies on it: a call past its deadline is abandoned and
 * reported unverified or uncertain, and a message write is never resent.
 */
export interface V2RequestOptions {
  readonly signal?: AbortSignal
}

/** The part of the v2 plugin session domain the port uses. */
export interface V2ChildSession {
  get(
    input: { sessionID: string },
    options?: V2RequestOptions,
  ): Promise<unknown>
  prompt(
    input: {
      sessionID: string
      text: string
      delivery: 'queue'
    },
    options?: V2RequestOptions,
  ): Promise<unknown>
  interrupt(
    input: { sessionID: string },
    options?: V2RequestOptions,
  ): Promise<unknown>
  /** Not in the plugin domain at the pinned host; used when a host provides it. */
  active?: () => Promise<unknown>
}

/** The host's "no such session" error: `Session.NotFoundError` on the pinned v2 host (earlier probes saw `SessionNotFoundError`). */
function isNotFound(error: unknown): boolean {
  if (!isRecord(error)) return false
  const named = [error.name, error._tag].some(
    (label) => typeof label === 'string' && /NotFoundError$/.test(label),
  )
  return named || error.status === 404
}

function timeOf(
  info: Record<string, unknown>,
  key: string,
): number | undefined {
  const { time } = info
  if (!isRecord(time)) return undefined
  const value = time[key]
  return typeof value === 'number' ? value : undefined
}

/**
 * A v2 child's state from `session.get`: `time.busy`, `time.idle` and
 * `outcome`. A running child has a busy time and neither of the others; a
 * settled one has an idle time and an outcome. Anything else, or a host that
 * also reports `active` and disagrees, is `unknown`.
 */
export function readV2State(
  info: unknown,
  active: boolean | undefined,
): ChildState {
  const unknown: ChildState = {
    label: 'unknown',
    phase: 'unknown',
    note: 'the host signals are missing or disagree',
  }
  if (!isRecord(info)) return unknown
  const busy = timeOf(info, 'busy')
  const idle = timeOf(info, 'idle')
  const { outcome } = info
  if (outcome === undefined) {
    const running = busy !== undefined && idle === undefined
    if (!running || active === false) return unknown
    return { label: 'running', phase: 'running' }
  }
  if (typeof outcome !== 'string' || idle === undefined || active === true) {
    return unknown
  }
  return outcome === 'interrupted'
    ? { label: 'interrupted', phase: 'settled' }
    : { label: 'finished', phase: 'settled', note: outcome }
}

export function createV2ChildPort(session: V2ChildSession): ChildPort {
  const lookup: ChildPort['lookup'] = async (id, signal) => {
    try {
      const info = await session.get({ sessionID: id }, { signal })
      if (!isRecord(info)) return { kind: 'failed' }
      return {
        kind: 'found',
        parentID: typeof info.parentID === 'string' ? info.parentID : undefined,
      }
    } catch (error) {
      return isNotFound(error) ? { kind: 'absent' } : { kind: 'failed' }
    }
  }

  // `active` is not in the pinned plugin domain and takes no options.
  const readActive = async (id: string): Promise<boolean | undefined> => {
    if (typeof session.active !== 'function') return undefined
    const map = await session.active()
    return isRecord(map) ? isRecord(map[id]) : undefined
  }

  const state: ChildPort['state'] = async (id, signal) =>
    readV2State(
      await session.get({ sessionID: id }, { signal }),
      await readActive(id),
    )

  // Queued behind the child's current round. `resume: false` is never used: it
  // would store the message in a settled child that nothing then reads.
  const deliver: ChildPort['deliver'] = async (id, text, signal) => {
    await session.prompt({ sessionID: id, text, delivery: 'queue' }, { signal })
    return 'stored'
  }

  const stop: ChildPort['stop'] = async (id, signal) => {
    await session.interrupt({ sessionID: id }, { signal })
    return { accepted: true }
  }

  return { lookup, state, deliver, stop }
}

// --- Tool definitions -------------------------------------------------------------

const V1_ID_ARG = 'task_id'
const V2_ID_ARG = 'sessionID'
const MESSAGE_ARG = 'message'

const MESSAGE_DESCRIPTION =
  "Send a note to a child you dispatched while it is still running. The note is queued behind the child's current round; the result says it is stored, not that the child read it. A child that is not running is not sent anything: continue it through the dispatch tool instead. Never resend after an uncertain result."
const STATUS_DESCRIPTION =
  'Read the state of a child you dispatched. Refuses any id this session did not dispatch. An answer that says ownership could not be verified is a failed lookup, not a refusal: retry the same call once.'
const CANCEL_DESCRIPTION =
  'Stop a running child you dispatched. The result says whether the stop is confirmed; an accepted abort is not a confirmed stop until the child reads settled.'

function idDescription(argument: string): string {
  return `The id (${argument}) of a child session you dispatched.`
}

export interface ChildControlV1Tools {
  readonly [CHILD_MESSAGE_TOOL]: ToolDefinition
  readonly [CHILD_STATUS_TOOL]: ToolDefinition
  readonly [CHILD_CANCEL_TOOL]: ToolDefinition
}

function callerOf(context: unknown): unknown {
  return isRecord(context) ? context.sessionID : undefined
}

function field(args: unknown, name: string): unknown {
  return isRecord(args) ? args[name] : undefined
}

/**
 * The three v1 tools. `control` is read lazily so the tools can be built
 * before the host client is usable.
 */
export function createChildControlV1Tools(
  control: ChildControl,
): ChildControlV1Tools {
  // Double-cast for the same reason as the search tool: the SDK types args
  // against its own bundled zod.
  const idArgs = {
    [V1_ID_ARG]: z.string().describe(idDescription(V1_ID_ARG)),
  }
  return {
    [CHILD_MESSAGE_TOOL]: {
      description: MESSAGE_DESCRIPTION,
      args: {
        ...idArgs,
        [MESSAGE_ARG]: z.string().describe('The note to send.'),
      } as unknown as ToolDefinition['args'],
      execute: async (args, context) =>
        control.message(
          callerOf(context),
          field(args, V1_ID_ARG),
          field(args, MESSAGE_ARG),
        ),
    },
    [CHILD_STATUS_TOOL]: {
      description: STATUS_DESCRIPTION,
      args: idArgs as unknown as ToolDefinition['args'],
      execute: async (args, context) =>
        control.status(callerOf(context), field(args, V1_ID_ARG)),
    },
    [CHILD_CANCEL_TOOL]: {
      description: CANCEL_DESCRIPTION,
      args: idArgs as unknown as ToolDefinition['args'],
      execute: async (args, context) =>
        control.cancel(callerOf(context), field(args, V1_ID_ARG)),
    },
  }
}

/**
 * The v1 `tool.execute.before` body: a `task` call that names a `task_id` is
 * refused unless that session is a child of the caller. A well-formed id that
 * names nothing would otherwise start a new child, and any session could
 * resume another's. Throws the fixed refusal; any other tool passes untouched.
 */
export function createResumeGuard(
  control: ChildControl,
): (input: unknown, output: unknown) => Promise<void> {
  return async (input, output) => {
    if (!isRecord(input) || input.tool !== 'task') return
    const taskId = isRecord(output) ? field(output.args, 'task_id') : undefined
    await control.assertResumable(input.sessionID, taskId)
  }
}

const V2_ID_PROPERTY = {
  type: 'string',
  description: idDescription(V2_ID_ARG),
} as const

function v2Tool(
  name: string,
  description: string,
  extra: Record<string, { type: string; description: string }>,
  run: (caller: unknown, input: unknown) => Promise<string>,
): V2ToolDefinition {
  return {
    name,
    description,
    input: {
      type: 'object',
      properties: { [V2_ID_ARG]: V2_ID_PROPERTY, ...extra },
      required: [V2_ID_ARG, ...Object.keys(extra)],
      additionalProperties: false,
    },
    // Without this the tool is reachable only through Code Mode.
    options: { codemode: false },
    async execute(input, context) {
      return { content: await run(context.sessionID, input), metadata: {} }
    },
  }
}

export function createChildControlV2Tools(
  control: ChildControl,
): V2ToolDefinition[] {
  return [
    v2Tool(
      CHILD_MESSAGE_TOOL,
      MESSAGE_DESCRIPTION,
      { [MESSAGE_ARG]: { type: 'string', description: 'The note to send.' } },
      (caller, input) =>
        control.message(
          caller,
          field(input, V2_ID_ARG),
          field(input, MESSAGE_ARG),
        ),
    ),
    v2Tool(CHILD_STATUS_TOOL, STATUS_DESCRIPTION, {}, (caller, input) =>
      control.status(caller, field(input, V2_ID_ARG)),
    ),
    v2Tool(CHILD_CANCEL_TOOL, CANCEL_DESCRIPTION, {}, (caller, input) =>
      control.cancel(caller, field(input, V2_ID_ARG)),
    ),
  ]
}

/**
 * Registers the three tools through the v2 tool transform, only while the plan
 * emits the orchestrator and, at each replay, only while the agent transform
 * did not find the name held by another plugin. A name another plugin holds is
 * left alone and reported once. Resume ownership needs no hook here: the v2 `subagent` tool
 * checks it natively.
 */
export const installChildControl: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  if (snapshot.plan.agents[ORCHESTRATOR_AGENT] === undefined) return
  const control = createChildControl({
    port: createV2ChildPort(ctx.session as unknown as V2ChildSession),
  })
  const tools = createChildControlV2Tools(control)
  const reported = new Set<string>()

  const toolTransform = guard.sync(
    'child control tool transform',
    'degraded',
    (editor: V2ToolEditor) => {
      // The agent transform rebuilds this set on every load. With the
      // orchestrator held by another plugin this plugin did not create it, so it
      // adds no tool for it.
      if (snapshot.heldAgentNames?.has(ORCHESTRATOR_AGENT) === true) return
      for (const tool of tools) {
        if (editor.get(tool.name) === undefined) {
          editor.add(tool)
        } else if (!reported.has(tool.name)) {
          reported.add(tool.name)
          report(
            `tool "${tool.name}" is already registered by another plugin; not registering the bundled one`,
            diagnosticNotice('fixable', 'tool-name-taken', tool.name),
          )
        }
      }
    },
  )

  // Not run through the never-throw guard: a registration the host rejects
  // rejects this installer, and `setupOpenCodeV2` then withholds the
  // orchestrator and the default, since an orchestrator without its tools
  // would promise child control it cannot do.
  await ctx.tool.transform(toolTransform)
}
