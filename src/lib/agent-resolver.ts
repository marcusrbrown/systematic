/** Runtime persona catalog for `systematic_delegate`. Pi has no agent-discovery of its own, so category is dropped when flattening `agents/<category>/<name>.md` into this catalog. */

import fs from 'node:fs'
import { findPortableAgentsInDir } from './agents.js'
import { parseFrontmatter } from './frontmatter.js'
import { SEARCH_TOOL_NAME } from './search-core.js'
import { extractString } from './validation.js'

/** A single resolved persona entry in the flattened catalog. */
export interface AgentCatalogEntry {
  /** Flat persona name (category dropped). Used for dispatch matching (`resolveAgent`); may differ from `key` if frontmatter `name` and the file stem diverge. */
  name: string
  /** Human-readable description, used in tool description/parameter hints. */
  description: string
  /** Full persona system-prompt body (frontmatter stripped). */
  body: string
  /** Raw comma-separated `tools:` frontmatter value, if declared. Undefined = not declared. */
  toolsSource: string | undefined
  /** Raw comma-separated `disallowedTools:` frontmatter value, if declared. With no `tools:`, the persona inherits every Pi tool less these. */
  disallowedToolsSource?: string | undefined
  /** The agent's source file stem (filename without `.md`), used to key into `agents.<key>` overlays for routing (distinct from the display `name`). */
  key: string
  /** The agent's category (source subdirectory name), used to key into `categories.<category>` overlays. `''` when the file has no category subdirectory -- the same no-category sentinel `config-handler.ts` and `pi-subagents-export.ts` use. */
  category: string
  /** Qualified `category/key` id, mirroring `agent-overlays.ts`'s target-id convention, for callers that want a single stable identity. */
  id: string
}

/** Fails closed if the same persona name appears under more than one category. */
export function buildAgentCatalog(agentsDir: string): AgentCatalogEntry[] {
  const infos = findPortableAgentsInDir(agentsDir)
  const byName = new Map<string, string[]>()
  const entries: AgentCatalogEntry[] = []

  for (const info of infos) {
    const content = fs.readFileSync(info.file, 'utf8')
    const parsed = parseValidatedAgentEntry(content, info.file)
    const category = info.category ?? ''
    const key = info.name
    const entry: AgentCatalogEntry = {
      ...parsed,
      key,
      category,
      id: category ? `${category}/${key}` : key,
    }

    try {
      resolveToolAllowlist(entry.toolsSource, entry.disallowedToolsSource)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Agent file "${info.file}": ${message}`)
    }

    const existing = byName.get(entry.name)
    if (existing) {
      existing.push(category)
    } else {
      byName.set(entry.name, [category])
    }

    entries.push(entry)
  }

  const duplicates = [...byName.entries()].filter(([, cats]) => cats.length > 1)
  if (duplicates.length > 0) {
    const detail = duplicates
      .map(([name, cats]) => `"${name}" (categories: ${cats.join(', ')})`)
      .join('; ')
    throw new Error(
      `Duplicate persona name(s) detected while flattening the agent catalog: ${detail}. ` +
        'Persona names must be unique across categories once category is dropped.',
    )
  }

  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

/** Fails closed on invalid/missing frontmatter fields rather than allowing an unusable delegate target into the catalog. */
function parseValidatedAgentEntry(
  content: string,
  sourceFile: string,
): Omit<AgentCatalogEntry, 'key' | 'category' | 'id'> {
  const { data, body, parseError } =
    parseFrontmatter<Record<string, unknown>>(content)
  if (parseError) {
    throw new Error(
      `Failed to parse YAML frontmatter in agent file "${sourceFile}".`,
    )
  }

  const name = extractString(data, 'name')
  if (name.trim() === '') {
    throw new Error(
      `Agent file "${sourceFile}" is missing a non-empty "name" in its frontmatter.`,
    )
  }

  const description = extractString(data, 'description')
  if (description.trim() === '') {
    throw new Error(
      `Agent file "${sourceFile}" is missing a non-empty "description" in its frontmatter.`,
    )
  }

  const prompt = body.trim()
  if (prompt === '') {
    throw new Error(
      `Agent file "${sourceFile}" has an empty persona body (system prompt).`,
    )
  }

  return {
    name,
    description,
    body: prompt,
    toolsSource: extractRawToolsSource(data, 'tools', sourceFile),
    disallowedToolsSource: extractRawToolsSource(
      data,
      'disallowedTools',
      sourceFile,
    ),
  }
}

/** Requires a non-empty string when `tools` (or `disallowedTools`) is declared; unsupported YAML shapes (maps, arrays, numbers) fail closed with source-path context. */
function extractRawToolsSource(
  data: Record<string, unknown>,
  field: 'tools' | 'disallowedTools',
  sourceFile: string,
): string | undefined {
  if (!(field in data)) return undefined
  const value = data[field]
  if (typeof value !== 'string') {
    throw new Error(
      `Agent file "${sourceFile}" has a "${field}" frontmatter value that is not a string; expected a comma-separated list (e.g. "Read, Grep, Glob, Bash").`,
    )
  }
  const trimmed = value.trim()
  if (trimmed === '') {
    throw new Error(
      `Agent file "${sourceFile}" declares an empty "${field}" frontmatter value.`,
    )
  }
  return trimmed
}

/** Exactly `systematic:<category>:<name>`: three non-empty, colon-free segments and a literal lowercase prefix. */
const QUALIFIED_PERSONA_NAME = /^systematic:([^:]+):([^:]+)$/

/**
 * Resolves a persona by exact flat name from the catalog. Failing that, accepts
 * the canonical qualified form `systematic:<category>:<name>` that bundled skills
 * dispatch with, translated here at the host boundary: the stripped name must
 * match an entry whose `category` equals the qualified category. No other
 * aliases or case folding.
 */
export function resolveAgent(
  catalog: AgentCatalogEntry[],
  name: string,
): AgentCatalogEntry | undefined {
  const exact = catalog.find((entry) => entry.name === name)
  if (exact) return exact

  const qualified = QUALIFIED_PERSONA_NAME.exec(name)
  if (!qualified) return undefined

  const [, category, flatName] = qualified
  return catalog.find(
    (entry) => entry.name === flatName && entry.category === category,
  )
}

/**
 * Deterministic, bounded description of available personas for the delegation
 * tool's description/parameter hint text. Stable ordering (catalog is pre-sorted).
 */
export function renderAgentCatalogCompact(
  catalog: AgentCatalogEntry[],
): string {
  if (catalog.length === 0) {
    return 'No Systematic personas are currently available.'
  }

  return catalog
    .map((entry) => `- ${entry.name}: ${entry.description}`)
    .join('\n')
}

/**
 * The default delegate allowlist: Pi's built-in read-only tool names plus
 * `systematic_search`, the one read-only parent tool a delegate may call.
 * `systematic_search` is not a Pi built-in. It is active in a delegate only
 * when `src/pi.ts` also passes its definition as a custom tool, and a name
 * with no definition is inert.
 */
export const DEFAULT_READONLY_TOOLS = [
  'read',
  'grep',
  'find',
  'ls',
  SEARCH_TOOL_NAME,
] as const

const OPENCODE_TO_PI_TOOL: Record<string, string> = {
  Read: 'read',
  Grep: 'grep',
  Glob: 'find',
  Bash: 'bash',
  Edit: 'edit',
  Write: 'write',
  [SEARCH_TOOL_NAME]: SEARCH_TOOL_NAME,
}

/**
 * Every tool a Pi delegate can hold: the built-ins the personas map to, `ls`,
 * and `systematic_search`. A persona with no `tools:` line and a `disallowedTools`
 * line inherits all of these less the ones the line names. Never the delegate
 * tool: no persona may start another.
 */
export const ALL_PI_TOOLS = [
  'read',
  'grep',
  'find',
  'ls',
  'bash',
  'edit',
  'write',
  SEARCH_TOOL_NAME,
] as const

/**
 * Tools Pi has no counterpart for, named in a persona's `disallowedTools`: dispatch (`Task`, now `Agent`),
 * the notebook editor and the two web tools. Naming one in `disallowedTools`
 * removes nothing from a Pi persona, so it is accepted. Any other unknown name
 * fails closed, so a typo cannot silently leave a tool allowed.
 */
const CLAUDE_ONLY_DENIED_TOOLS: readonly string[] = [
  'Task',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
]

export interface ResolvedToolAllowlist {
  tools: string[]
}

function unknownDeclaredToolError(toolName: string): Error {
  const error = new Error(
    `Unknown declared tool "${toolName}" in persona frontmatter; refusing to map ` +
      'to a Pi built-in (fail-closed). Known tools: ' +
      `${Object.keys(OPENCODE_TO_PI_TOOL).join(', ')}.`,
  )
  error.name = 'UnknownDeclaredToolError'
  return error
}

/**
 * Undeclared tools use the read-only default; unknown or `Task` declarations
 * fail closed. With no `tools:` and a `disallowedTools:` line the persona
 * inherits every Pi tool less the ones that line names. With a `tools:` line,
 * `disallowedTools:` is ignored, as it always was.
 */
export function resolveToolAllowlist(
  toolsSource: string | undefined,
  disallowedToolsSource?: string,
): ResolvedToolAllowlist {
  if (toolsSource !== undefined) {
    // A declared list is the allowlist as written. `disallowedTools` beside it
    // is a second layer for other hosts and Pi has always ignored it there.
    return { tools: resolveDeclaredTools(toolsSource) }
  }
  if (disallowedToolsSource === undefined) {
    return { tools: [...DEFAULT_READONLY_TOOLS] }
  }
  const denied = resolveDisallowedTools(disallowedToolsSource)
  return { tools: ALL_PI_TOOLS.filter((tool) => !denied.has(tool)) }
}

/** The Pi tools a `disallowedTools:` line removes. Unknown names fail closed, like a typo in `tools:`. */
function resolveDisallowedTools(source: string | undefined): Set<string> {
  const denied = new Set<string>()
  const names = (source ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '')
  // A line of only separators names nothing, and would otherwise inherit every tool.
  if (names.length === 0) {
    throw new Error(
      'The disallowedTools line names no tool names; refusing to inherit every Pi tool (fail-closed).',
    )
  }
  for (const name of names) {
    if (CLAUDE_ONLY_DENIED_TOOLS.includes(name)) continue
    const piName = OPENCODE_TO_PI_TOOL[name]
    if (!piName) throw unknownDeclaredToolError(name)
    denied.add(piName)
  }
  return denied
}

function resolveDeclaredTools(toolsSource: string): string[] {
  const declared = toolsSource
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '')

  const mapped: string[] = []
  for (const name of declared) {
    if (name === 'Task') {
      throw unknownDeclaredToolError(name)
    }
    const piName = OPENCODE_TO_PI_TOOL[name]
    if (!piName) {
      throw unknownDeclaredToolError(name)
    }
    mapped.push(piName)
  }

  return mapped
}
