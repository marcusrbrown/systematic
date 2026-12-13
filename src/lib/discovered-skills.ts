import fs from 'node:fs'
import path from 'node:path'
import { parseFrontmatter } from './frontmatter.js'
import { opencodeUserConfigDir } from './opencode-config-dir.js'
import {
  extractFrontmatterFromContent,
  type SkillFrontmatter,
} from './skills.js'
import { dedupeRoutes, realPathOrUndefined, walkDir } from './walk-dir.js'

/**
 * Provenance ids for discovered skills. When the same skill `name` is found
 * in multiple roots, the winner is whichever root is discovered LAST in
 * upstream's sequence (mirrors upstream `skill/index.ts`'s last-write-wins
 * map keyed by frontmatter name). Discovery order (earliest to latest):
 * global-claude, global-agents, project-claude/project-agents (walked from
 * startDir up to the worktree root, closest-first), then all
 * `.opencode`-style config directories (global-opencode-config wins over
 * everything above it). Do not reorder without re-verifying against
 * upstream.
 */
export type DiscoveryRootId =
  | 'global-claude'
  | 'global-agents'
  | 'project-claude'
  | 'project-agents'
  | 'project-opencode'
  | 'global-opencode-config'

export type SkillDiscoveryIssueCode = 'read-failed' | 'source-invalid'

export interface DiscoveredSkill {
  name: string
  description: string
  frontmatter: SkillFrontmatter
  /** SKILL.md body (frontmatter stripped), read once at discovery so callers
   * that inline the body don't re-read the file. */
  body: string
  skillPath: string
  root: DiscoveryRootId
}

export interface DiscoverSkillsOptions {
  /** Directory to start the upward worktree walk from (typically the project cwd). */
  startDir: string
  /** Home directory, injected so tests can use a temp dir instead of the real one. */
  homeDir: string
  /**
   * Override for OpenCode's global config directory. Defaults to
   * `$XDG_CONFIG_HOME/opencode` when that is set, else
   * `<homeDir>/.config/opencode` (the host's own rule), when omitted.
   */
  configDir?: string
  /**
   * Override mirroring upstream's `OPENCODE_CONFIG_DIR` env var: an extra
   * config directory appended to the end of the OpenCode config-dir list
   * (so it wins over every other root, including the default global config
   * dir). Injected as a param rather than read from `process.env` to keep
   * discovery pure and testable.
   */
  opencodeConfigDirOverride?: string
  /** Optional bounded issue sink; discovery winners and precedence are unchanged. */
  onIssue?: (issue: SkillDiscoveryIssueCode) => void
  /**
   * Roots this returns true for are skipped: never listed on disk and no file in
   * them read. It gets the root's kind and the directory scanned for it.
   * Omitted, every root is scanned.
   */
  skipRoot?: (root: DiscoveryRootId, dir: string) => boolean
}

/** Upstream skill-name regex: lowercase alphanumeric segments joined by single hyphens, 1-64 chars. */
const SKILL_NAME_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/

function isValidSkillName(name: string): boolean {
  return name.length >= 1 && name.length <= 64 && SKILL_NAME_REGEX.test(name)
}

/**
 * Find the git worktree root: the first ancestor of `startDir` (inclusive)
 * containing a `.git` entry. Returns `null` if none exists. Never throws.
 */
function findGitWorktreeRoot(startDir: string): string | null {
  let current = path.resolve(startDir)
  // eslint-disable-next-line no-constant-condition -- bounded by filesystem root
  while (true) {
    try {
      if (fs.existsSync(path.join(current, '.git'))) {
        return current
      }
    } catch {
      return null // unreadable ancestor: stop walking, never throw
    }
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * Mirrors upstream `FSUtil.up`: walk from `start` toward `stop` (inclusive),
 * closest-first. At each level, for each target (in target order), yield
 * `<current>/<target>` if it exists. Never throws.
 */
function upWalk(targets: string[], start: string, stop?: string): string[] {
  const results: string[] = []
  let current = path.resolve(start)
  const resolvedStop = stop === undefined ? undefined : path.resolve(stop)
  // eslint-disable-next-line no-constant-condition -- bounded by filesystem root
  while (true) {
    for (const target of targets) {
      const candidate = path.join(current, target)
      try {
        if (fs.existsSync(candidate)) {
          results.push(candidate)
        }
      } catch {
        // unreadable candidate: skip, never throw
      }
    }
    if (resolvedStop !== undefined && current === resolvedStop) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return results
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values))
}

/**
 * Build the list of OpenCode config directories exactly like upstream's
 * `ConfigPaths.directories`: the global config dir, then the project-level
 * `.opencode` up-walk (closest-first), then `<home>/.opencode` if present,
 * then the `OPENCODE_CONFIG_DIR` override if provided, deduplicated
 * preserving first-seen order (matches upstream's `unique()` semantics).
 */
function buildOpencodeConfigDirs(
  startDir: string,
  homeDir: string,
  gitRoot: string | null,
  globalConfigDir: string,
  opencodeConfigDirOverride?: string,
): string[] {
  const dirs: string[] = [globalConfigDir]

  // No git worktree root: bound the walk to startDir itself rather than
  // climbing to the filesystem root.
  dirs.push(...upWalk(['.opencode'], startDir, gitRoot ?? startDir))
  dirs.push(...upWalk(['.opencode'], homeDir, homeDir))

  if (opencodeConfigDirOverride !== undefined) {
    dirs.push(opencodeConfigDirOverride)
  }

  return uniqueStrings(dirs)
}

/**
 * Recursively find all `SKILL.md` files matching `<rootDir>/<subdirGlob>/**\/SKILL.md`
 * for each entry in `subdirNames` (e.g. `['skill', 'skills']` or `['skills']`).
 * Uses the node-native `walkDir` walker for the recursive `**` matching
 * (skill trees are shallow; `maxDepth: 10` is a generous cap since walkDir's
 * default of 3 could miss deeply nested skills).
 * Never throws: missing roots yield no matches; unreadable nested dirs are
 * caught and skipped (walkDir does not internally guard readdir errors).
 */
function globSkillFiles(rootDir: string, subdirNames: string[]): string[] {
  const results: string[] = []
  for (const subdirName of subdirNames) {
    const scanRoot = path.join(rootDir, subdirName)
    try {
      if (!fs.existsSync(scanRoot)) continue
      const entries = walkDir(scanRoot, {
        maxDepth: 10,
        followSymlinks: true,
        // Match OpenCode's skill scan: SKILL.md counts only when it resolves
        // to a regular file (a link to a directory, socket or FIFO does not).
        // A plain directory named SKILL.md is kept so that it still reports
        // `read-failed`.
        filter: (entry) =>
          entry.name === 'SKILL.md' &&
          (entry.isFile || (entry.isDirectory && !entry.isSymbolicLink)),
      })
      // One skill directory reached by several routes is listed once, by its
      // direct path when it has one.
      for (const entry of dedupeRoutes(entries, (e) =>
        realPathOrUndefined(path.dirname(e.path)),
      )) {
        results.push(entry.path)
      }
    } catch {
      // unreadable dir: skip, never throw
    }
  }
  return results
}

/**
 * Turn a discovered `SKILL.md` absolute path into a `DiscoveredSkill`, or
 * `undefined` if it should be skipped (missing, unreadable, a directory, no
 * frontmatter name, or invalid name charset/length). Never throws.
 *
 * Reads the file directly with no prior `stat` check: a single `readFileSync`
 * avoids a check-then-use time-of-check/time-of-use race (a directory throws
 * `EISDIR`, a missing path throws `ENOENT`, both handled by the catch), and
 * reads the SKILL.md exactly once so the body can be reused downstream.
 */
function toDiscoveredSkill(
  skillPath: string,
  rootId: DiscoveryRootId,
  onIssue?: (issue: SkillDiscoveryIssueCode) => void,
): DiscoveredSkill | undefined {
  let content: string
  try {
    content = fs.readFileSync(skillPath, 'utf8')
  } catch {
    onIssue?.('read-failed')
    return undefined // missing, unreadable, or a directory: skip
  }

  if (parseFrontmatter<Record<string, unknown>>(content).parseError) {
    onIssue?.('source-invalid')
    return undefined
  }
  const frontmatter = extractFrontmatterFromContent(content)
  const name = frontmatter.name
  if (!name || !isValidSkillName(name)) {
    onIssue?.('source-invalid')
    return undefined
  }

  return {
    name,
    description: frontmatter.description,
    frontmatter,
    body: parseFrontmatter(content).body,
    skillPath,
    root: rootId,
  }
}

/**
 * Discover user/project skills, replicating OpenCode v1.17.6's real
 * discovery algorithm (verified from source: `skill/index.ts`,
 * `config/paths.ts`, `util/filesystem.ts`). Builds ONE map keyed by
 * frontmatter skill `name`; entries are scanned and upserted in upstream's
 * exact sequence, and later additions overwrite earlier ones:
 *
 *   1. Global external: `<home>/.claude/skills/**\/SKILL.md`, then
 *      `<home>/.agents/skills/**\/SKILL.md`.
 *   2. Project external (multi-level up-walk): from `startDir` up to the
 *      git worktree root (inclusive), closest-first; at each level scan
 *      `.claude/skills/**\/SKILL.md` then `.agents/skills/**\/SKILL.md`.
 *      Because of last-write-wins, the worktree-root level wins over
 *      deeper subdirectories.
 *   3. OpenCode config dirs (`ConfigPaths.directories`-equivalent: global
 *      config dir, then project `.opencode` up-walk, then `<home>/.opencode`,
 *      then an optional `OPENCODE_CONFIG_DIR`-style override), each scanned
 *      for `{skill,skills}/**\/SKILL.md`. Scanned last, so these beat
 *      everything above.
 *
 * The dedup key is the frontmatter `name` (not the containing directory
 * name); entries with no name, or a name failing the charset/length regex,
 * are skipped. Never throws: unreadable dirs/files, missing roots, or
 * malformed frontmatter cause that entry to be skipped, not an abort.
 */
export function discoverSkills(
  options: DiscoverSkillsOptions,
): DiscoveredSkill[] {
  const {
    startDir,
    homeDir,
    configDir,
    onIssue,
    opencodeConfigDirOverride,
    skipRoot,
  } = options
  const globalConfigDir = configDir ?? opencodeUserConfigDir(homeDir)
  const gitRoot = findGitWorktreeRoot(startDir)

  const byName = new Map<string, DiscoveredSkill>()

  function scanRoot(
    dir: string,
    subdirNames: string[],
    rootId: DiscoveryRootId,
  ): void {
    if (skipRoot?.(rootId, dir)) return
    for (const skillPath of globSkillFiles(dir, subdirNames)) {
      const skill = toDiscoveredSkill(skillPath, rootId, onIssue)
      if (skill) byName.set(skill.name, skill)
    }
  }

  // 1. Global external: .claude then .agents.
  scanRoot(homeDir, ['.claude/skills'], 'global-claude')
  scanRoot(homeDir, ['.agents/skills'], 'global-agents')

  // 2. Project external: multi-level up-walk from startDir to worktree root,
  // closest-first, .claude then .agents at each level.
  const externalLevels = upWalk(
    ['.claude', '.agents'],
    startDir,
    gitRoot ?? startDir,
  )
  for (const levelDir of externalLevels) {
    const isClaudeDir = path.basename(levelDir) === '.claude'
    const parentDir = path.dirname(levelDir)
    const subdirGlob = isClaudeDir ? '.claude/skills' : '.agents/skills'
    const rootId: DiscoveryRootId = isClaudeDir
      ? 'project-claude'
      : 'project-agents'
    scanRoot(parentDir, [subdirGlob], rootId)
  }

  // 3. OpenCode config dirs: last, so these beat everything above.
  const configDirs = buildOpencodeConfigDirs(
    startDir,
    homeDir,
    gitRoot,
    globalConfigDir,
    opencodeConfigDirOverride,
  )
  for (const dir of configDirs) {
    const rootId: DiscoveryRootId =
      dir === globalConfigDir ? 'global-opencode-config' : 'project-opencode'
    scanRoot(dir, ['skill', 'skills'], rootId)
  }

  return Array.from(byName.values())
}
