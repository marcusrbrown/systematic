import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SystematicConfig } from './config.js'
import {
  type DiagnosticReporter,
  diagnosticNotice,
  emitDiagnostic,
} from './diagnostics.js'
import { parseFrontmatter } from './frontmatter.js'

// Signatures used to identify OpenCode internal agents (title generator,
// summarizer, compaction, etc.) so bootstrap injection can be skipped. Exported
// for test access — must NOT be re-exported from the plugin entry point
// (src/index.ts) because OpenCode's plugin loader expects a single function
// export; additional named exports break loading.
export const INTERNAL_AGENT_SIGNATURES = [
  'You are a title generator',
  'You are a helpful AI assistant tasked with summarizing conversations',
  'Summarize what was done in this conversation',
  'You are a context summarization agent',
]

const BOOTSTRAP_MARKER_OPEN = '<SYSTEMATIC_WORKFLOWS>'
const BOOTSTRAP_MARKER_CLOSE = '</SYSTEMATIC_WORKFLOWS>'

const findBootstrapMarkerBlock = (
  entry: string,
  fromIndex = 0,
): { start: number; closeStart: number; end: number } | null => {
  const start = entry.indexOf(BOOTSTRAP_MARKER_OPEN, fromIndex)
  if (start === -1) return null
  const closeStart = entry.indexOf(
    BOOTSTRAP_MARKER_CLOSE,
    start + BOOTSTRAP_MARKER_OPEN.length,
  )
  if (closeStart === -1) return null
  return { start, closeStart, end: closeStart + BOOTSTRAP_MARKER_CLOSE.length }
}

const removeCompleteBootstrapBlocks = (entry: string): string => {
  const segments: string[] = []
  let cursor = 0
  let block = findBootstrapMarkerBlock(entry, cursor)
  let hadNestedBlock = false

  while (block !== null) {
    const nestedStart = entry.indexOf(
      BOOTSTRAP_MARKER_OPEN,
      block.start + BOOTSTRAP_MARKER_OPEN.length,
    )

    if (nestedStart !== -1 && nestedStart < block.closeStart) {
      hadNestedBlock = true
      segments.push(entry.slice(cursor, nestedStart))
      cursor = nestedStart
      block = findBootstrapMarkerBlock(entry, cursor)
      continue
    }

    segments.push(entry.slice(cursor, block.start))
    cursor = block.end
    block = findBootstrapMarkerBlock(entry, cursor)
  }

  if (cursor === 0) return entry
  segments.push(entry.slice(cursor))
  const result = segments.join('')

  // When nested blocks are removed, previously truncated outer open/close
  // markers may now form a complete block. Recurse once to clean up in a
  // single call rather than requiring a second transform invocation.
  if (hadNestedBlock) {
    return removeCompleteBootstrapBlocks(result)
  }

  return result
}

/**
 * Inject bootstrap content into the system prompt array, placing exactly one
 * canonical block at the end of `output.system[0]`.
 *
 * All complete `<SYSTEMATIC_WORKFLOWS>…</SYSTEMATIC_WORKFLOWS>` blocks are
 * removed from every system entry first, then the current content is appended
 * once to `output.system[0]`. Partial/malformed marker fragments are left
 * untouched. This makes duplicate registration and prior last-entry placement
 * converge to the new canonical location; later invocations win.
 *
 * Exported for test access — must NOT be re-exported from the plugin entry
 * point (src/index.ts) because OpenCode's plugin loader expects a single
 * function export; additional named exports break loading. See
 * `docs/solutions/integration-issues/` for the v2.5.0 and v2.12.1 incidents.
 */
export const applyBootstrapContent = (
  output: { system: string[] },
  content: string,
): void => {
  // Remove every complete marker block from every entry. Mutates in place
  // rather than reassigning `output.system` — the host may hold its own
  // reference to this array across the hook boundary, and a reassignment
  // would silently detach that reference from further mutations below.
  for (const [i, entry] of output.system.entries()) {
    output.system[i] = removeCompleteBootstrapBlocks(entry)
  }

  const [first] = output.system
  if (first === undefined) {
    output.system.push(content)
    return
  }

  output.system[0] = first.length > 0 ? `${first}\n\n${content}` : content
}

export interface BootstrapDeps {
  bundledSkillsDir: string
  usageTemplate?: string
  /**
   * Placement rule text. Callers pass it whenever the packaged file reads; when
   * the read fails (`readWorktreePlacementRule` returns null after a logged
   * error) they pass nothing and the rule is left out, as with
   * `readHarnessProfile`. `getBootstrapContent` also omits it when
   * `git-worktree` is in `disabled_skills`, so OpenCode and Pi cannot drift.
   */
  worktreePlacementRule?: string
  profileBlock?: string
}

/** A read failure's system code, such as `ENOENT`: never its message. */
function readErrorCode(error: unknown): string {
  return error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : 'read failed'
}

/** Reads a harness capability profile from the packaged using-systematic references. */
export function readHarnessProfile(
  bundledSkillsDir: string,
  name: string,
  report?: DiagnosticReporter,
): string | null {
  const profilePath = path.join(
    bundledSkillsDir,
    'using-systematic/references',
    `${name}-profile.md`,
  )
  try {
    return fs.readFileSync(profilePath, 'utf8')
  } catch (error) {
    emitDiagnostic(
      report,
      console.error,
      `Failed to read harness profile ${profilePath}: ${error instanceof Error ? error.message : String(error)}`,
      diagnosticNotice(
        'degraded',
        'harness-profile-unreadable',
        path.basename(profilePath),
        undefined,
        // A long install path would cut the file name off a toast.
        `The ${name} harness profile could not be read, so its guidance is missing from the system prompt: ${path.basename(profilePath)} (${readErrorCode(error)}). Reinstall Systematic.`,
      ),
    )
    return null
  }
}

/** Reads the shared worktree placement rule from the packaged using-systematic references. */
export function readWorktreePlacementRule(
  bundledSkillsDir: string,
  report?: DiagnosticReporter,
): string | null {
  const rulePath = path.join(
    bundledSkillsDir,
    'using-systematic/references/worktree-placement.md',
  )
  try {
    return fs.readFileSync(rulePath, 'utf8').trim()
  } catch (error) {
    emitDiagnostic(
      report,
      console.error,
      `Failed to read worktree placement rule ${rulePath}: ${error instanceof Error ? error.message : String(error)}`,
      diagnosticNotice(
        'degraded',
        'worktree-rule-unreadable',
        path.basename(rulePath),
        undefined,
        `The worktree placement rule could not be read, so it is missing from the system prompt: ${path.basename(rulePath)} (${readErrorCode(error)}). Reinstall Systematic.`,
      ),
    )
    return null
  }
}

type BootstrapContentConfig = Pick<
  SystematicConfig,
  'bootstrap' | 'disabled_skills'
>

const DEFAULT_BOOTSTRAP_CONFIG: BootstrapContentConfig = {
  bootstrap: { enabled: true },
  disabled_skills: [],
}

/**
 * Safely computes default bootstrap content, returning null instead of throwing.
 *
 * Only `disabledSkills` reaches the composition. `bootstrap.enabled` and
 * `bootstrap.file` stay at their defaults, so Pi keeps ignoring both.
 */
export function computeBootstrapContentSafe(
  deps: BootstrapDeps,
  reportError?: (error: unknown) => void,
  disabledSkills: readonly string[] = [],
): string | null {
  try {
    return getBootstrapContent(
      { ...DEFAULT_BOOTSTRAP_CONFIG, disabled_skills: [...disabledSkills] },
      deps,
    )
  } catch (error) {
    if (reportError !== undefined) {
      try {
        reportError(error)
      } catch {
        // Ignore reporter failures so startup stays non-blocking.
      }
    }
    return null
  }
}

/** Composes an existing system prompt with nullable bootstrap content; returns null when bootstrapContent is null. */
export function composeSystemPromptWithBootstrap(
  existingSystemPrompt: string,
  bootstrapContent: string | null,
): string | null {
  if (bootstrapContent === null) return null

  if (
    existingSystemPrompt === bootstrapContent ||
    existingSystemPrompt.endsWith(`\n\n${bootstrapContent}`)
  ) {
    return existingSystemPrompt
  }

  return existingSystemPrompt.length > 0
    ? `${existingSystemPrompt}\n\n${bootstrapContent}`
    : bootstrapContent
}

function getSkillUsageTemplate(): string {
  return `**Skills naming:**
- Systematic bundled skills use the \`systematic:\` prefix (e.g., \`systematic:onboarding\`)
- Workflow skills with their own namespace keep it (e.g., \`ce:brainstorm\`)
- Skills can also be invoked without prefix if unambiguous

**Skills usage:**
- Use \`systematic_skill\` to load Systematic bundled skills
- Use the \`skill\` tool for non-Systematic skills

**Skills location:**
Bundled skills ship with the Systematic plugin and are discoverable via \`systematic_skill\`.`
}

/** The placement rule belongs to the `git-worktree` skill. */
function usesWorktreeRule(config: BootstrapContentConfig): boolean {
  return !config.disabled_skills.includes('git-worktree')
}

/** The configured bootstrap file that replaces the packaged block, if it exists. */
function findCustomBootstrapFile(
  config: BootstrapContentConfig,
): string | null {
  const { file } = config.bootstrap
  if (!file) return null
  const customPath = file.startsWith('~/')
    ? path.join(os.homedir(), file.slice(2))
    : file
  return fs.existsSync(customPath) ? customPath : null
}

export function getBootstrapContent(
  config: BootstrapContentConfig,
  deps: BootstrapDeps,
): string | null {
  if (!config.bootstrap.enabled) return null

  const customFile = findCustomBootstrapFile(config)
  if (customFile !== null) return fs.readFileSync(customFile, 'utf8')

  return getPackagedBootstrapContent(config, deps)
}

/** The block built from the packaged files, with no custom file in play. */
function getPackagedBootstrapContent(
  config: BootstrapContentConfig,
  deps: BootstrapDeps,
): string | null {
  const {
    bundledSkillsDir,
    usageTemplate,
    worktreePlacementRule,
    profileBlock,
  } = deps

  const usingSystematicPath = path.join(
    bundledSkillsDir,
    'using-systematic/SKILL.md',
  )
  if (!fs.existsSync(usingSystematicPath)) return null

  const fullContent = fs.readFileSync(usingSystematicPath, 'utf8')
  const { body } = parseFrontmatter(fullContent)
  const content = body.trim()
  const skillUsage = usageTemplate ?? getSkillUsageTemplate()
  const ruleSection =
    worktreePlacementRule === undefined || !usesWorktreeRule(config)
      ? ''
      : `\n\n${worktreePlacementRule}`
  const profileSection = profileBlock === undefined ? '' : `\n\n${profileBlock}`

  return `<SYSTEMATIC_WORKFLOWS>
You have access to structured engineering workflows via the Systematic plugin.

**IMPORTANT: The using-systematic skill content is included below. It is ALREADY LOADED - you are currently following it. Do not load "using-systematic" again - that would be redundant.**

${content}

${skillUsage}${ruleSection}${profileSection}
</SYSTEMATIC_WORKFLOWS>`
}

export interface BootstrapCompositionOptions {
  bundledSkillsDir: string
  /** Harness profile name, read from `using-systematic/references/<profile>-profile.md`. */
  profile: string
  /** Skill usage block. Omit to use the OpenCode v1 default. */
  usageTemplate?: string
  /** Receives the readers' diagnostics. Omit to write them to standard error. */
  report?: DiagnosticReporter
}

/**
 * Host-neutral bootstrap composition: returns the custom bootstrap file when
 * there is one, else reads the placement rule and the named harness profile
 * from the packaged references and composes the block.
 *
 * A host selects its profile and skill usage template here without touching
 * another host's wiring. Read failures are logged by the readers and leave the
 * section out, as before. A file the block would not use is not read, so it
 * raises nothing. Reading order (rule, then profile) is kept because it decides
 * the order of any logged errors.
 */
export function composeBootstrapContent(
  config: BootstrapContentConfig,
  options: BootstrapCompositionOptions,
): string | null {
  const { bundledSkillsDir, profile, usageTemplate, report } = options
  if (!config.bootstrap.enabled) return null

  const customFile = findCustomBootstrapFile(config)
  if (customFile !== null) return fs.readFileSync(customFile, 'utf8')

  return getPackagedBootstrapContent(config, {
    bundledSkillsDir,
    usageTemplate,
    worktreePlacementRule: usesWorktreeRule(config)
      ? (readWorktreePlacementRule(bundledSkillsDir, report) ?? undefined)
      : undefined,
    // Profile files owned by skills/using-systematic/references/.
    profileBlock:
      readHarnessProfile(bundledSkillsDir, profile, report) ?? undefined,
  })
}
