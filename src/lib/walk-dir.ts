import fs from 'node:fs'
import path from 'node:path'

export interface WalkEntry {
  path: string
  name: string
  isDirectory: boolean
  /** True when the entry itself is a symbolic link (only set when following links). */
  isSymbolicLink?: boolean
  depth: number
  category?: string // parent directory name (undefined for root level)
}

export interface WalkOptions {
  maxDepth?: number
  filter?: (entry: WalkEntry) => boolean
  /**
   * Resolve symbolic links the way OpenCode's skill scan does: a link entry
   * takes the type of its target, so a link to a directory is walked and a link
   * to a file is a file. Broken links are skipped. Each real directory is
   * visited once, so a link that points at an ancestor cannot loop or repeat
   * entries. Off by default; only skill discovery turns it on.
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

function realPathOrUndefined(fullPath: string): string | undefined {
  try {
    return fs.realpathSync(fullPath)
  } catch {
    return undefined
  }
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

/**
 * Type of one directory entry. Without `visitedDirs` (links not followed) this
 * is the entry's own type. With it, links take their target's type and
 * `undefined` means the entry must be skipped: a broken link, or a directory whose real path
 * was already visited (a cycle or a second route to the same directory).
 */
function resolveEntry(
  entry: fs.Dirent,
  fullPath: string,
  visitedDirs: Set<string> | undefined,
): { isDirectory: boolean; isSymbolicLink?: true } | undefined {
  if (!visitedDirs) return { isDirectory: entry.isDirectory() }
  const isSymbolicLink = entry.isSymbolicLink()
  let isDirectory = entry.isDirectory()
  if (isSymbolicLink) {
    const target = statTarget(fullPath)
    if (!target) return undefined
    isDirectory = target.isDirectory()
  }
  if (isDirectory) {
    const realDir = realPathOrUndefined(fullPath)
    if (realDir === undefined || visitedDirs.has(realDir)) return undefined
    visitedDirs.add(realDir)
  }
  return isSymbolicLink ? { isDirectory, isSymbolicLink } : { isDirectory }
}

export function walkDir(
  rootDir: string,
  options: WalkOptions = {},
): WalkEntry[] {
  const { maxDepth = 3, filter, followSymlinks = false } = options
  const results: WalkEntry[] = []

  if (!fs.existsSync(rootDir)) return results

  const visitedDirs = followSymlinks ? new Set<string>() : undefined
  if (visitedDirs) {
    const realRoot = realPathOrUndefined(rootDir)
    if (realRoot !== undefined) visitedDirs.add(realRoot)
  }

  function recurse(currentDir: string, depth: number, category?: string) {
    if (depth > maxDepth) return

    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      const resolved = resolveEntry(entry, fullPath, visitedDirs)
      if (!resolved) continue
      const { isDirectory } = resolved
      const walkEntry: WalkEntry = {
        path: fullPath,
        name: entry.name,
        ...resolved,
        depth,
        category,
      }

      if (!filter || filter(walkEntry)) {
        results.push(walkEntry)
      }

      if (isDirectory) {
        recurse(fullPath, depth + 1, entry.name)
      }
    }
  }

  recurse(rootDir, 0)
  return results
}
