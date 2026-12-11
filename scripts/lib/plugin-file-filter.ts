/**
 * File filter for the Claude Code plugin build.
 *
 * `scripts/build-claude-code-plugin.ts` copies each skill directory into the
 * plugin bundle and skips editor and tool residue with this filter.
 */
import path from 'node:path'

export const EXCLUDED_FILE_NAMES: ReadonlySet<string> = new Set([
  '.DS_Store',
  '.gitkeep',
  'AGENTS.md',
])

export const EXCLUDED_FILE_PATTERNS: ReadonlyArray<RegExp> = [
  /\.bak$/,
  /\.tmp$/,
  /~$/,
]

export const EXCLUDED_DIR_NAMES: ReadonlySet<string> = new Set([
  '__pycache__',
  '.pytest_cache',
  'node_modules',
])

export function isExcludedFile(filePath: string): boolean {
  const basename = path.basename(filePath)
  if (EXCLUDED_FILE_NAMES.has(basename)) return true
  if (EXCLUDED_FILE_PATTERNS.some((pattern) => pattern.test(basename))) {
    return true
  }
  const segments = filePath.split(path.sep)
  return segments.some((segment) => EXCLUDED_DIR_NAMES.has(segment))
}
