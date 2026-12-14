import fs from 'node:fs'
import path from 'node:path'
import { parseFrontmatter } from './frontmatter.js'
import {
  extractBoolean,
  extractNonEmptyString,
  extractString,
  isRecord,
} from './validation.js'
import { dedupeRoutes, realPathOrUndefined, walkDir } from './walk-dir.js'

export interface SkillFrontmatter {
  name: string
  description: string
  // OpenCode SDK fields
  license?: string
  compatibility?: string
  metadata?: Record<string, string>
  // Claude Code compatibility fields (parsed directly from frontmatter)
  disableModelInvocation?: boolean // from YAML key: disable-model-invocation
  userInvocable?: boolean // from YAML key: user-invocable
  subtask?: boolean // from YAML key: subtask, or derived from context: "fork"
  agent?: string // from YAML key: agent
  model?: string // from YAML key: model
  argumentHint?: string // from YAML key: argument-hint
  allowedTools?: string // from YAML key: allowed-tools
}

export interface SkillInfo {
  path: string
  skillFile: string
  name: string
  description: string
  // OpenCode SDK fields
  license?: string
  compatibility?: string
  metadata?: Record<string, string>
  // Claude Code compatibility fields (parsed directly from frontmatter)
  disableModelInvocation?: boolean
  userInvocable?: boolean
  subtask?: boolean
  agent?: string
  model?: string
  argumentHint?: string
  allowedTools?: string
}

export const SKILL_FRONTMATTER_FIELDS = [
  'name',
  'description',
  'argument-hint',
  'disable-model-invocation',
  'allowed-tools',
  'license',
  'compatibility',
  'metadata',
  'user-invocable',
  'agent',
  'model',
  'context',
  'subtask',
] as const

function parseMetadata(
  data: Record<string, unknown>,
): Record<string, string> | undefined {
  const metadataRaw = data.metadata
  if (!isRecord(metadataRaw)) {
    return undefined
  }
  const entries = Object.entries(metadataRaw)
  if (!entries.every(([, v]) => typeof v === 'string')) {
    return undefined
  }
  return Object.fromEntries(entries) as Record<string, string>
}

/**
 * Parse skill frontmatter from already-read file content. Split out from
 * `extractFrontmatter` so callers that also need the body (e.g. discovered-skill
 * command emission) can read the file once and derive both. Never throws.
 */
export function extractFrontmatterFromContent(
  content: string,
): SkillFrontmatter {
  const { data, parseError } =
    parseFrontmatter<Record<string, unknown>>(content)

  if (parseError) {
    return { name: '', description: '' }
  }

  const metadata = parseMetadata(data)

  const argumentHintRaw = extractNonEmptyString(data, 'argument-hint')
  const argumentHint = argumentHintRaw?.replace(/^["']|["']$/g, '') || undefined

  return {
    name: extractString(data, 'name'),
    description: extractString(data, 'description'),
    license: extractNonEmptyString(data, 'license'),
    compatibility: extractNonEmptyString(data, 'compatibility'),
    metadata,
    disableModelInvocation: extractBoolean(data, 'disable-model-invocation'),
    userInvocable: extractBoolean(data, 'user-invocable'),
    subtask:
      data.context === 'fork'
        ? true
        : (extractBoolean(data, 'subtask') ?? undefined),
    agent: extractNonEmptyString(data, 'agent'),
    model: extractNonEmptyString(data, 'model'),
    argumentHint: argumentHint !== '' ? argumentHint : undefined,
    allowedTools: extractNonEmptyString(data, 'allowed-tools'),
  }
}

export function extractFrontmatter(filePath: string): SkillFrontmatter {
  try {
    const content = fs.readFileSync(filePath, 'utf8')
    return extractFrontmatterFromContent(content)
  } catch {
    return { name: '', description: '' }
  }
}

/**
 * Whether a `SKILL.md` path counts: it resolves to a regular file (a link takes
 * its target's type). A plain directory named `SKILL.md` is kept as before;
 * a link to a directory, socket or FIFO, and a broken link, are not.
 */
function isSkillFile(filePath: string): boolean {
  try {
    return (
      fs.lstatSync(filePath).isDirectory() || fs.statSync(filePath).isFile()
    )
  } catch {
    return false
  }
}

/**
 * Find skill directories under `dir`, following symbolic links to directories.
 * A skill directory reached by several routes is listed once, by its direct
 * path when it has one. Like OpenCode's scan, a linked directory that cannot be
 * listed yields nothing; the one exception is a directory at the depth limit
 * itself, which is never listed, so its `SKILL.md` is still probed by name.
 */
export function findSkillsInDir(dir: string, maxDepth = 3): SkillInfo[] {
  const skills: SkillInfo[] = []

  const entries = walkDir(dir, {
    maxDepth,
    followSymlinks: true,
    filter: (e) => e.isDirectory,
  })

  // One skill directory reached by several routes is listed once, by its
  // direct path when it has one.
  const skillEntries = dedupeRoutes(
    entries.filter((entry) => isSkillFile(path.join(entry.path, 'SKILL.md'))),
    (entry) => realPathOrUndefined(entry.path),
  )

  for (const entry of skillEntries) {
    const skillFile = path.join(entry.path, 'SKILL.md')
    const frontmatter = extractFrontmatter(skillFile)
    skills.push({
      path: entry.path,
      skillFile,
      name: frontmatter.name || entry.name,
      description: frontmatter.description || '',
      license: frontmatter.license,
      compatibility: frontmatter.compatibility,
      metadata: frontmatter.metadata,
      disableModelInvocation: frontmatter.disableModelInvocation,
      userInvocable: frontmatter.userInvocable,
      subtask: frontmatter.subtask,
      agent: frontmatter.agent,
      model: frontmatter.model,
      argumentHint: frontmatter.argumentHint,
      allowedTools: frontmatter.allowedTools,
    })
  }

  return skills
}
