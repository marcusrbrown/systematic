import fs from 'node:fs'
import path from 'node:path'

export interface WalkEntry {
  path: string
  name: string
  isDirectory: boolean
  /** True when the entry resolves to a regular file (a link takes its target's type when links are followed). */
  isFile: boolean
  /** True when the entry itself is a symbolic link (set only when following links, and only when true). */
  isSymbolicLink?: true
  /**
   * True when the entry was reached through a symbolic link to a directory
   * (set only when following links, and only when true).
   */
  viaSymlink?: true
  depth: number
  category?: string // parent directory name (undefined for root level)
}

export interface WalkOptions {
  maxDepth?: number
  filter?: (entry: WalkEntry) => boolean
  /**
   * Resolve symbolic links the way OpenCode's skill scan does: a link entry
   * takes the type of its target, so a link to a directory is walked and a link
   * to a file is a file. Broken links are skipped. A directory is not entered
   * when its real path is already an ancestor on the current path, so a link
   * that points at an ancestor cannot loop.
   *
   * Each real directory is listed once per walk. A link to a directory that was
   * already walked from the same depth or shallower is listed as an entry but
   * not walked again, since it cannot yield anything new; a link that reaches a
   * directory with more depth to spare is walked again. The same real directory
   * can therefore still appear under more than one route, so callers that list
   * results dedupe them (see `dedupeRoutes`).
   *
   * A linked directory that cannot be listed is left out; an ordinary
   * directory that cannot be listed still throws. Off by default; only skill
   * discovery turns it on.
   */
  followSymlinks?: boolean
}

function statTarget(fullPath: string): fs.Stats | undefined {
  try {
    return fs.statSync(fullPath)
  } catch {
    return undefined // broken link or unreadable target
  }
}

/** Real path of a path, or `undefined` when it cannot be resolved. */
export function realPathOrUndefined(fullPath: string): string | undefined {
  try {
    return fs.realpathSync(fullPath)
  } catch {
    return undefined
  }
}

/**
 * Keep one entry per key. The preferred route is the one reached without a
 * link; among equals the first in walk order. It is emitted at its own place in
 * the walk order, so an alias never changes the order of the direct entries.
 * Entries with no key are kept as they are.
 */
export function dedupeRoutes<T extends { viaSymlink?: true }>(
  entries: T[],
  keyOf: (entry: T) => string | undefined,
): T[] {
  const keys = entries.map(keyOf)
  const preferred = new Map<string, number>()
  keys.forEach((key, index) => {
    if (key === undefined) return
    const current = preferred.get(key)
    if (
      current === undefined ||
      (entries[current]?.viaSymlink && !entries[index]?.viaSymlink)
    ) {
      preferred.set(key, index)
    }
  })
  return entries.filter((_, index) => {
    const key = keys[index]
    return key === undefined || preferred.get(key) === index
  })
}

/**
 * Whether a markdown filename is discoverable content rather than documentation
 * about the directory that holds it.
 *
 * Agent and command discovery register every `.md` file they walk, so a plain
 * `README.md` placed in `agents/<category>/` would otherwise be registered as a
 * dispatchable agent named `README`. README is documentation by universal
 * convention, so it is never content.
 */
export function isDiscoverableMarkdown(fileName: string): boolean {
  return fileName.endsWith('.md') && fileName.toLowerCase() !== 'readme.md'
}

interface WalkPosition {
  /** Real path of the directory being listed. */
  realDir: string
  /** Whether the directory was reached through a link. */
  viaSymlink: boolean
}

type EntryTypeInfo = Pick<
  WalkEntry,
  'isDirectory' | 'isFile' | 'isSymbolicLink' | 'viaSymlink'
>

/**
 * Resolve one directory entry of a `followSymlinks` walk: a link takes its
 * target's type, and `undefined` means the entry is skipped (a broken link, an
 * unresolvable linked directory, or a directory already on the current path).
 * An ordinary directory's real path is its parent's real path plus its name, so
 * no filesystem call is made for it.
 */
function resolveLinkedEntry(
  entry: fs.Dirent,
  fullPath: string,
  parent: WalkPosition,
  ancestors: readonly string[],
): { info: EntryTypeInfo; realDir?: string } | undefined {
  const isLink = entry.isSymbolicLink()
  const target = isLink ? statTarget(fullPath) : entry
  if (!target) return undefined
  const isDirectory = target.isDirectory()
  const viaSymlink = (isLink && isDirectory) || parent.viaSymlink
  const info: EntryTypeInfo = {
    isDirectory,
    isFile: target.isFile(),
    ...(isLink ? { isSymbolicLink: true as const } : {}),
    ...(viaSymlink ? { viaSymlink: true as const } : {}),
  }
  if (!isDirectory) return { info }
  const realDir = isLink
    ? realPathOrUndefined(fullPath)
    : path.join(parent.realDir, entry.name)
  if (realDir === undefined || ancestors.includes(realDir)) return undefined
  return { info, realDir }
}

type ResolvedEntry = { info: EntryTypeInfo; realDir?: string }

interface WalkState {
  maxDepth: number
  follow: boolean
  filter?: (entry: WalkEntry) => boolean
  results: WalkEntry[]
  /** Listing of each real directory (`null`: a linked directory that could not be listed). */
  listings: Map<string, fs.Dirent[] | null>
  /** Least depth at which each real directory has been walked. */
  shallowest: Map<string, number>
}

function resolveEntry(
  entry: fs.Dirent,
  fullPath: string,
  state: WalkState,
  here: WalkPosition,
  ancestors: readonly string[],
): ResolvedEntry | undefined {
  if (state.follow) {
    return resolveLinkedEntry(entry, fullPath, here, ancestors)
  }
  return { info: { isDirectory: entry.isDirectory(), isFile: entry.isFile() } }
}

/**
 * List a directory; `undefined` means a linked directory that cannot be
 * listed. When following links each real directory is listed once and the
 * result is reused. Ordinary directories keep throwing.
 */
function listing(
  state: WalkState,
  dir: string,
  here: WalkPosition,
): fs.Dirent[] | undefined {
  if (!state.follow) return fs.readdirSync(dir, { withFileTypes: true })
  const cached = state.listings.get(here.realDir)
  if (cached !== undefined) return cached ?? undefined
  let entries: fs.Dirent[] | null
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    // A directory reached through a link may point anywhere; one that cannot
    // be listed is left out. Ordinary directories keep throwing.
    if (!here.viaSymlink) throw error
    entries = null
  }
  state.listings.set(here.realDir, entries)
  return entries ?? undefined
}

/**
 * Walk the ordinary directories (no links) down to the depth limit and record
 * the depth of each one, so that a link to one of them is not walked again from
 * the same depth or deeper, whichever route the walk meets first.
 */
function planDirectTree(
  state: WalkState,
  dir: string,
  here: WalkPosition,
  depth: number,
): void {
  if (depth > state.maxDepth) return
  state.shallowest.set(here.realDir, depth)
  for (const entry of listing(state, dir, here) ?? []) {
    if (!entry.isDirectory()) continue
    planDirectTree(
      state,
      path.join(dir, entry.name),
      { realDir: path.join(here.realDir, entry.name), viaSymlink: false },
      depth + 1,
    )
  }
}

/**
 * Whether to walk into a directory entry. Ordinary directories are always
 * walked (each is reached once). A directory reached through a link is walked
 * only when no earlier walk covered it from the same depth or shallower.
 */
function shouldWalk(
  state: WalkState,
  info: EntryTypeInfo,
  below: WalkPosition,
  childDepth: number,
): boolean {
  if (!state.follow || !info.viaSymlink) return true
  const seen = state.shallowest.get(below.realDir)
  if (seen !== undefined && seen <= childDepth) return false
  state.shallowest.set(below.realDir, childDepth)
  return true
}

/**
 * Whether a directory entry is left out because it is reached through a link
 * and cannot be listed, matching OpenCode's scan, which lists directories.
 */
function unlistableLink(
  state: WalkState,
  fullPath: string,
  info: EntryTypeInfo,
  below: WalkPosition,
  childDepth: number,
): boolean {
  if (!info.isDirectory || !info.viaSymlink || childDepth > state.maxDepth) {
    return false
  }
  return listing(state, fullPath, below) === undefined
}

/** Where a walk stands inside a directory entry, and the chain of real directories above it. */
function descend(
  fullPath: string,
  resolved: ResolvedEntry,
  ancestors: readonly string[],
): { below: WalkPosition; chain: readonly string[] } {
  const { info, realDir } = resolved
  return {
    below: {
      realDir: realDir ?? fullPath,
      viaSymlink: info.viaSymlink === true,
    },
    chain: realDir ? [...ancestors, realDir] : ancestors,
  }
}

function visit(
  state: WalkState,
  dir: string,
  depth: number,
  category: string | undefined,
  here: WalkPosition,
  ancestors: readonly string[],
): void {
  if (depth > state.maxDepth) return

  for (const entry of listing(state, dir, here) ?? []) {
    const fullPath = path.join(dir, entry.name)
    const resolved = resolveEntry(entry, fullPath, state, here, ancestors)
    if (!resolved) continue
    const { info } = resolved
    const { below, chain } = descend(fullPath, resolved, ancestors)
    if (unlistableLink(state, fullPath, info, below, depth + 1)) continue

    const walkEntry: WalkEntry = {
      path: fullPath,
      name: entry.name,
      ...info,
      depth,
      category,
    }
    if (!state.filter || state.filter(walkEntry)) state.results.push(walkEntry)

    if (info.isDirectory && shouldWalk(state, info, below, depth + 1)) {
      visit(state, fullPath, depth + 1, entry.name, below, chain)
    }
  }
}

export function walkDir(
  rootDir: string,
  options: WalkOptions = {},
): WalkEntry[] {
  const { maxDepth = 3, filter, followSymlinks = false } = options

  if (!fs.existsSync(rootDir)) return []

  const state: WalkState = {
    maxDepth,
    follow: followSymlinks,
    filter,
    results: [],
    listings: new Map(),
    shallowest: new Map(),
  }
  const rootReal = followSymlinks
    ? (realPathOrUndefined(rootDir) ?? rootDir)
    : rootDir
  const root: WalkPosition = { realDir: rootReal, viaSymlink: false }

  if (followSymlinks) planDirectTree(state, rootDir, root, 0)
  visit(state, rootDir, 0, undefined, root, [rootReal])
  return state.results
}
