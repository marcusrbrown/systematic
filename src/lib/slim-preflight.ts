/**
 * Preflight for the orchestrator on OpenCode v1: warn when
 * `oh-my-opencode-slim` is declared in the host's merged `plugin` list while
 * Systematic emits its orchestrator. Both plugins register an orchestrator and
 * the roles explorer, oracle, designer and fixer, so a session that loads both
 * carries two of each.
 *
 * Warn only, never block: the plugin list is the user's, and Systematic still
 * loads. The answer comes from the declaration alone. A Slim install sitting in
 * the package cache or `node_modules` is not a declaration and is never read.
 *
 * Reads only: `fs.statSync` and a bounded read of `package.json` for a local
 * path. Never throws.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type DiagnosticReporter,
  diagnosticNotice,
  emitDiagnostic,
} from './diagnostics.js'
import { readBytesBounded } from './search-bounded-read.js'

export const SLIM_PACKAGE_NAME = 'oh-my-opencode-slim'

/** How far above a local path the nearest `package.json` is looked for. */
const MAX_PACKAGE_WALK = 4
/** The largest `package.json` read for a local path; a bigger file is not a manifest worth trusting. */
const MAX_MANIFEST_BYTES = 64 * 1024
/** The longest declaration the warning prints; a hostile entry cannot flood the log. */
const MAX_NAMED_CHARS = 200

export interface SlimLookupOptions {
  /** Relative local paths resolve against this (the project directory). */
  readonly directory: string
  /** `~` resolves against this. Defaults to `os.homedir()`. */
  readonly homeDir?: string
}

/** A plugin entry is a spec string, or a `[spec, options]` pair. Anything else is not an entry. */
function specOf(entry: unknown): string | undefined {
  const spec = Array.isArray(entry) ? entry[0] : entry
  return typeof spec === 'string' && spec !== '' ? spec : undefined
}

function isPathSpec(spec: string): boolean {
  return /^(?:file:|\.{1,2}(?:[\\/]|$)|[\\/]|~(?:[\\/]|$)|[A-Za-z]:[\\/])/.test(
    spec,
  )
}

/** `name`, `name@tag` and `name@range` of an unscoped package; a scoped name never matches. */
function isSlimPackageSpec(spec: string): boolean {
  if (spec.startsWith('@')) return false
  const at = spec.indexOf('@')
  return (at === -1 ? spec : spec.slice(0, at)) === SLIM_PACKAGE_NAME
}

function toLocalPath(
  spec: string,
  options: SlimLookupOptions,
): string | undefined {
  try {
    if (spec.startsWith('file:')) return fileURLToPath(spec)
    const home = options.homeDir ?? os.homedir()
    if (spec === '~' || /^~[\\/]/.test(spec)) {
      return path.join(home, spec.slice(1))
    }
    return path.resolve(options.directory, spec)
  } catch {
    return undefined
  }
}

/**
 * The `name` in `<dir>/package.json`. The path comes from a plugin list a
 * checkout can write, so the read is bounded and refuses anything that is not a
 * regular file: a FIFO, a directory, an oversized or unreadable file reads as
 * no manifest.
 */
function packageNameIn(dir: string): string | undefined {
  try {
    const read = readBytesBounded(
      path.join(dir, 'package.json'),
      MAX_MANIFEST_BYTES,
    )
    if (read.kind !== 'bytes') return undefined
    const parsed: unknown = JSON.parse(read.bytes.toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const { name } = parsed as { name?: unknown }
    return typeof name === 'string' ? name : undefined
  } catch {
    return undefined
  }
}

function startDirectory(target: string): string {
  try {
    return fs.statSync(target).isDirectory() ? target : path.dirname(target)
  } catch {
    // A path that is not there can still sit under a Slim package.
    return path.dirname(target)
  }
}

/** The name in the nearest `package.json` at or above `target`, within a bounded walk. */
function nearestPackageName(target: string): string | undefined {
  let dir = startDirectory(target)
  for (let step = 0; step <= MAX_PACKAGE_WALK; step++) {
    const name = packageNameIn(dir)
    if (name !== undefined) return name
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
  return undefined
}

function isSlimPath(spec: string, options: SlimLookupOptions): boolean {
  const target = toLocalPath(spec, options)
  if (target === undefined) return false
  if (path.basename(target) === SLIM_PACKAGE_NAME) return true
  return nearestPackageName(target) === SLIM_PACKAGE_NAME
}

/**
 * The first entry of the merged `plugin` list that declares Slim, as written, or
 * `undefined`. A package spec matches by name with or without a version or tag; a
 * local path matches by its basename or by the name in its package.json. For a
 * `[spec, options]` entry only the spec is returned: the options are never read.
 */
export function findSlimDeclaration(
  plugins: unknown,
  options: SlimLookupOptions,
): string | undefined {
  if (!Array.isArray(plugins)) return undefined
  for (const entry of plugins) {
    const spec = specOf(entry)
    if (spec === undefined) continue
    const declared = isPathSpec(spec)
      ? isSlimPath(spec, options)
      : isSlimPackageSpec(spec)
    if (declared) return spec
  }
  return undefined
}

/** A declaration cut to one printable line of bounded length. */
function printable(declaration: string): string {
  const clean = Array.from(declaration, (char) => {
    const code = char.codePointAt(0) ?? 0
    return code < 0x20 || code === 0x7f ? ' ' : char
  }).join('')
  return clean.length > MAX_NAMED_CHARS
    ? `${clean.slice(0, MAX_NAMED_CHARS)}...`
    : clean
}

/** The warning's two fixes, which a toast would cut off the full line. */
const SLIM_TOAST = `${SLIM_PACKAGE_NAME} registers the same agents as Systematic. Remove it from the \`plugin\` list, or set \`disabled_agents\` in systematic.json, then restart OpenCode.`

/** The one warning: it names the declaration and both fixes. */
export function formatSlimWarning(declaration: string): string {
  return `[systematic] "${printable(declaration)}" is declared in your OpenCode \`plugin\` list, and Systematic registers its own explorer, oracle, designer, fixer and orchestrator agents. Both plugins register those names, so a session carries two sets of agents and two bootstraps. Remove oh-my-opencode-slim from the \`plugin\` list, or disable Systematic's agents with \`disabled_agents\` in systematic.json (for example "orchestrator", "explorer", "oracle", "designer" and "fixer"), then restart OpenCode. Systematic continues to load.`
}

/**
 * The check the v1 `config` hook runs on the host config it is handed, with
 * whether that run emitted the orchestrator. It warns once per plugin init:
 * later runs are quiet whether or not Slim is still there. It never throws, and
 * with the orchestrator not emitted it does not read the plugin list. The
 * warning goes to `report`, or to `console.warn` without one.
 */
export function createSlimPreflight(
  options: SlimLookupOptions,
  report?: DiagnosticReporter,
): (hostConfig: unknown, orchestratorEmitted: boolean) => void {
  let warned = false
  return (hostConfig, orchestratorEmitted) => {
    if (!orchestratorEmitted || warned) return
    try {
      const plugins =
        typeof hostConfig === 'object' && hostConfig !== null
          ? (hostConfig as { plugin?: unknown }).plugin
          : undefined
      const declaration = findSlimDeclaration(plugins, options)
      if (declaration === undefined) return
      warned = true
      emitDiagnostic(
        report,
        console.warn,
        formatSlimWarning(declaration),
        // The subject is the package: a declaration can be a path or a URL.
        diagnosticNotice(
          'fixable',
          'slim-declared',
          SLIM_PACKAGE_NAME,
          undefined,
          SLIM_TOAST,
        ),
      )
    } catch {
      // A preflight never blocks the host.
    }
  }
}
