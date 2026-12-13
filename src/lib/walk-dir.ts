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
   * that points at an ancestor cannot loop. The same real directory can still
   * be reached by more than one route; callers that list results dedupe them
   * (see `dedupeRoutes`). A linked directory that cannot be listed is skipped;
   * an ordinary directory that cannot be listed still throws. Off by default;
   * only skill discovery turns it on.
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
 * Keep one entry per key. An entry reached without a link wins over one
 * reached through a link; among equals the first in walk order wins. The
 * result keeps first-seen order. Entries with no key are kept as they are.
 */
export function dedupeRoutes<T extends { viaSymlink?: true }>(
  entries: T[],
  keyOf: (entry: T) => string | undefined,
): T[] {
  const result: T[] = []
  const slotByKey = new Map<string, number>()
  for (const entry of entries) {
    const key = keyOf(entry)
    if (key === undefined) {
      result.push(entry)
      continue
    }
    const slot = slotByKey.get(key)
    if (slot === undefined) {
      slotByKey.set(key, result.length)
      result.push(entry)
    } else if (result[slot]?.viaSymlink && !entry.viaSymlink) {
      result[slot] = entry
    }
  }
  return result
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

function listDir(dir: string, viaSymlink: boolean): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    // A directory reached through a link may point anywhere; skip one that
    // cannot be listed. Ordinary directories keep throwing.
    if (viaSymlink) return []
    throw error
  }
}

type ResolvedEntry = { info: EntryTypeInfo; realDir?: string }

function resolveEntry(
  entry: fs.Dirent,
  fullPath: string,
  follow: boolean,
  here: WalkPosition,
  ancestors: readonly string[],
): ResolvedEntry | undefined {
  if (follow) return resolveLinkedEntry(entry, fullPath, here, ancestors)
  return { info: { isDirectory: entry.isDirectory(), isFile: entry.isFile() } }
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

export function walkDir(
  rootDir: string,
  options: WalkOptions = {},
): WalkEntry[] {
  const { maxDepth = 3, filter, followSymlinks = false } = options
  const results: WalkEntry[] = []

  if (!fs.existsSync(rootDir)) return results

  const rootReal = followSymlinks
    ? (realPathOrUndefined(rootDir) ?? rootDir)
    : rootDir

  function recurse(
    currentDir: string,
    depth: number,
    category: string | undefined,
    here: WalkPosition,
    ancestors: readonly string[],
  ) {
    if (depth > maxDepth) return

    for (const entry of listDir(currentDir, here.viaSymlink)) {
      const fullPath = path.join(currentDir, entry.name)
      const resolved = resolveEntry(
        entry,
        fullPath,
        followSymlinks,
        here,
        ancestors,
      )
      if (!resolved) continue
      const { info } = resolved
      const walkEntry: WalkEntry = {
        path: fullPath,
        name: entry.name,
        ...info,
        depth,
        category,
      }

      if (!filter || filter(walkEntry)) {
        results.push(walkEntry)
      }

      if (info.isDirectory) {
        const { below, chain } = descend(fullPath, resolved, ancestors)
        recurse(fullPath, depth + 1, entry.name, below, chain)
      }
    }
  }

  recurse(rootDir, 0, undefined, { realDir: rootReal, viaSymlink: false }, [
    rootReal,
  ])
  return results
}
