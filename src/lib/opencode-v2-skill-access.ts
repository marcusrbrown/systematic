import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'
import { diagnosticNotice } from './diagnostics.js'
import type { V2Installer } from './opencode-v2.js'
import { bundledSkillsDirOf } from './opencode-v2-skills.js'
import { AFT_READ_TOOLS } from './read-only-policy.js'

/**
 * OpenCode v2 read access to the plugin's own packaged skills.
 *
 * A skill's reference files and scripts sit beside its `SKILL.md` inside the
 * installed package, which is outside the project. Every file tool asks the
 * host for an `external_directory` permission there, and a user rule such as
 * `external_directory * -> ask` turns each read into a prompt that a
 * non-interactive run rejects. A rule published on an agent cannot fix that:
 * the host appends the user's top-level rules after every plugin's agent
 * rules, and the last match wins.
 *
 * The host's `permission` `evaluate` hook runs after the rules and may change
 * the result. This module registers one such hook. It turns an `ask` into
 * `allow` when the action is `external_directory`, every resource resolves
 * inside the packaged skills directory, and the request comes from a
 * read-class tool call. It never touches a `deny` (the host settles a deny
 * before the hook runs) and never downgrades an `allow`. It names no agent.
 *
 * The request does not name its tool, but it names the call (`source`: message
 * id and call id), and the host runs `execute.before` for that call before it
 * evaluates the call's permissions. A second hook records call to tool name
 * there, and the evaluate hook looks the call up. A call it cannot identify is
 * not allowed, and neither is any tool outside the read-class allowlist, so a
 * tool another plugin registers under a new name, `write` and `edit` all keep
 * their ask. A location with a workspace id has a file system of its own, so
 * nothing is registered for it.
 *
 * The request names the directory, not the file, so for a `read` call the file
 * itself is checked too: the tracker keeps the path from the call's input, and
 * a file symlink inside the directory that leads out keeps its ask. `grep`,
 * `glob` and the code tools are checked by directory only.
 */

/**
 * Tools whose `external_directory` request may be allowed: they only read. The
 * names are read-only tools the host or a common plugin registers under these
 * names; a name not listed here, whatever it does, keeps the ask.
 */
export const READ_CLASS_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'grep',
  'glob',
  ...AFT_READ_TOOLS,
])

/** The `realpath` the predicate uses; tests inject another. */
export type RealPath = (target: string) => string

/** What the tracker keeps of a call: its tool and, for `read`, the file path its input names. */
export interface TrackedCall {
  readonly tool: string
  readonly path?: string
}

/** The call a request's `source` names, or `undefined` when the call is not known. */
export type ToolOf = (
  sessionID: string,
  messageID: string,
  callID: string,
) => TrackedCall | undefined

/** The fields of the host's `evaluate` event this module reads. */
export interface SkillAccessRequest {
  readonly sessionID?: unknown
  readonly action: string
  readonly resources: readonly string[]
  readonly source?: unknown
  effect: string
}

/** The fields of the host's `execute.before` and `execute.after` events this module reads. */
export interface ToolCallEvent {
  readonly tool?: unknown
  readonly sessionID?: unknown
  readonly messageID?: unknown
  readonly id?: unknown
  readonly input?: unknown
}

export interface ToolTracker {
  readonly toolOf: ToolOf
  /** Remembers the tool, and for `read` the input's `path`, of a call that is about to run. */
  begin(event: ToolCallEvent): void
  /** Forgets a call that has run. */
  end(event: ToolCallEvent): void
}

/** Calls that never reach `execute.after` are dropped oldest first beyond this many. */
const MAX_TRACKED_CALLS = 1024

const callKey = (sessionID: string, messageID: string, callID: string) =>
  `${sessionID}\u0000${messageID}\u0000${callID}`

function keyOf(event: ToolCallEvent): string | undefined {
  const { sessionID, messageID, id } = event
  return typeof sessionID === 'string' &&
    typeof messageID === 'string' &&
    typeof id === 'string'
    ? callKey(sessionID, messageID, id)
    : undefined
}

/** The `path` field of a `read` call's input (both the host's `read` and `@cortexkit/aft-opencode`'s take `path`). */
function readPathOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const value = (input as { path?: unknown }).path
  return typeof value === 'string' ? value : undefined
}

/** The call table the two tool hooks fill and the evaluate hook reads. */
export function createToolTracker(): ToolTracker {
  const tools = new Map<string, TrackedCall>()
  return {
    toolOf: (sessionID, messageID, callID) =>
      tools.get(callKey(sessionID, messageID, callID)),
    begin(event) {
      const key = keyOf(event)
      if (key === undefined || typeof event.tool !== 'string') return
      const path = event.tool === 'read' ? readPathOf(event.input) : undefined
      tools.set(
        key,
        path === undefined ? { tool: event.tool } : { tool: event.tool, path },
      )
      if (tools.size > MAX_TRACKED_CALLS) {
        const oldest = tools.keys().next()
        if (!oldest.done) tools.delete(oldest.value)
      }
    },
    end(event) {
      const key = keyOf(event)
      if (key !== undefined) tools.delete(key)
    },
  }
}

/** Error codes that mean the path is not there (or a component of it is a file). */
const MISSING_CODES: ReadonlySet<unknown> = new Set(['ENOENT', 'ENOTDIR'])

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    MISSING_CODES.has(error.code)
  )
}

/**
 * The real path of `target`, or `undefined` when it cannot be resolved. A path
 * that does not exist yet (a file about to be written, or a directory about to
 * be made) resolves through its nearest existing ancestor, so a symlinked
 * ancestor is followed and a new file in an existing directory still resolves.
 * Only a missing path falls back to its parent: any other failure (no
 * permission, a symlink loop, an I/O error, an error with no code) leaves the
 * path unresolved, because a path that cannot be read cannot be shown to be
 * inside anything.
 */
export function resolveReal(
  target: string,
  realpath: RealPath,
): string | undefined {
  const pending: string[] = []
  let current = target
  for (;;) {
    try {
      return path.join(realpath(current), ...pending.reverse())
    } catch (error) {
      if (!isMissing(error)) return undefined
      const parent = path.dirname(current)
      if (parent === current) return target
      pending.push(path.basename(current))
      current = parent
    }
  }
}

/**
 * True when `resource` names a directory inside `realRoot`. The host passes a
 * textual directory glob such as `<dir>/*`: one trailing `/*` is dropped and
 * the rest must be an absolute path with no wildcard. The directory is
 * resolved by real path and compared with `realRoot` as given, so a directory
 * symlink that points out of the root is not inside it.
 */
export function isInsideSkillsRoot(
  resource: string,
  realRoot: string,
  realpath: RealPath = fs.realpathSync,
): boolean {
  const directory = resource.endsWith('/*') ? resource.slice(0, -2) : resource
  if (!path.isAbsolute(directory) || /[*?]/.test(directory)) return false
  return containsReal(realRoot, directory, realpath)
}

/**
 * True when the real path of `target` is `realRoot` or below it; false when it
 * cannot be resolved. `realRoot` is the anchor from {@link skillsRootOf} and is
 * never resolved again here.
 */
function containsReal(
  realRoot: string,
  target: string,
  realpath: RealPath,
): boolean {
  const realTarget = resolveReal(path.resolve(target), realpath)
  if (realTarget === undefined) return false
  const relative = path.relative(realRoot, realTarget)
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}

/**
 * The real skills directory of a package: `<packageRoot>/skills` by real path,
 * required to be a real child of the package's real root. A `skills` that is a
 * link leading out of the package, or a root that cannot be resolved for any
 * reason but a missing path, gives `undefined`, and nothing is allowed. It is
 * computed once at install: the result is the anchor every request is compared
 * with, and nothing resolves the root again.
 */
export function skillsRootOf(
  packageRoot: string,
  realpath: RealPath = fs.realpathSync,
): string | undefined {
  const skills = resolveReal(bundledSkillsDirOf(packageRoot), realpath)
  const realPackage = resolveReal(packageRoot, realpath)
  if (skills === undefined || realPackage === undefined) return undefined
  const relative = path.relative(realPackage, skills)
  return relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
    ? skills
    : undefined
}

/** The call a request's `source` names, or `undefined` when it names none or the call is not tracked. */
function callOfRequest(
  request: SkillAccessRequest,
  toolOf: ToolOf,
): TrackedCall | undefined {
  const { sessionID, source } = request
  if (typeof sessionID !== 'string') return undefined
  if (typeof source !== 'object' || source === null) return undefined
  const { type, messageID, id } = source as Record<string, unknown>
  if (type !== 'tool') return undefined
  if (typeof messageID !== 'string' || typeof id !== 'string') return undefined
  return toolOf(sessionID, messageID, id)
}

/**
 * Whether the hook sets `allow`: an `external_directory` request that would
 * ask, with at least one resource, every one of them inside the skills root,
 * made by a call to a read-class tool. `root` is the real skills directory
 * from {@link skillsRootOf}, used as it is; only the request's directories and
 * a `read`'s file are resolved here. For a `read` the call's own file must also be
 * inside it: its input path has to be absolute (the host resolves a relative
 * one against a working directory this module cannot see, and expands `~`) and
 * a path that is missing from the input keeps the ask.
 */
export function allowsSkillAccess(
  request: SkillAccessRequest,
  root: string,
  toolOf: ToolOf,
  realpath: RealPath = fs.realpathSync,
): boolean {
  if (request.action !== 'external_directory' || request.effect !== 'ask') {
    return false
  }
  if (request.resources.length === 0) return false
  const call = callOfRequest(request, toolOf)
  if (call === undefined || !READ_CLASS_TOOLS.has(call.tool)) return false
  if (
    !request.resources.every((resource) =>
      isInsideSkillsRoot(resource, root, realpath),
    )
  ) {
    return false
  }
  if (call.tool !== 'read') return true
  return (
    call.path !== undefined &&
    path.isAbsolute(call.path) &&
    containsReal(root, call.path, realpath)
  )
}

export const installSkillAccess: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  // A workspace location has its own file system: a path that exists on this
  // server says nothing about the file the workspace's tools would read.
  const location: Plugin.Context['location'] | undefined = ctx.location
  if (location?.workspaceID !== undefined) return
  // The skills directory must be a real child of the package: a `skills` link
  // leading elsewhere, or a root that cannot be resolved, allows nothing.
  const root = skillsRootOf(snapshot.packageRoot)
  if (root === undefined) {
    report(
      'the packaged skills directory is not inside the package or cannot be resolved; it is not allowed without asking',
      diagnosticNotice(
        'degraded',
        'skill-access-root-unresolved',
        'packaged skills directory',
      ),
    )
    return
  }
  // A host built without the permission domain or the tool hook registry keeps
  // the plugin working; the skills directory then asks as before.
  const permission: Plugin.Context['permission'] | undefined = ctx.permission
  const tool: Plugin.Context['tool'] | undefined = ctx.tool
  if (
    typeof permission?.hook !== 'function' ||
    typeof tool?.hook !== 'function'
  ) {
    report(
      'the host has no permission or tool hook; the packaged skills directory is not allowed without asking',
      diagnosticNotice(
        'degraded',
        'skill-access-no-hook',
        'packaged skills directory',
      ),
    )
    return
  }
  const tracker = createToolTracker()
  const begin = guard.sync(
    'skill access tool tracker',
    'none',
    (event: ToolCallEvent) => tracker.begin(event),
  )
  const end = guard.sync(
    'skill access tool tracker',
    'none',
    (event: ToolCallEvent) => tracker.end(event),
  )
  // `none`: a call it fails on asks, as it would without the hook.
  const evaluate = guard.sync(
    'skill access permission hook',
    'none',
    (request: SkillAccessRequest) => {
      if (allowsSkillAccess(request, root, tracker.toolOf)) {
        request.effect = 'allow'
      }
    },
  )
  try {
    // The tracker comes first and the allow only registers behind it: without
    // the tool names the hook could not tell a read from a write.
    await tool.hook('execute.before', begin)
    await tool.hook('execute.after', end)
    await permission.hook('evaluate', evaluate)
  } catch (error) {
    report(
      `skill access hook registration failed: ${
        error instanceof Error ? error.message : 'unknown error'
      }; the packaged skills directory is not allowed without asking`,
      diagnosticNotice(
        'degraded',
        'skill-access-registration-failed',
        'packaged skills directory',
        undefined,
        'skill access hooks did not register, so the packaged skills directory is not allowed without asking.',
      ),
    )
  }
}
