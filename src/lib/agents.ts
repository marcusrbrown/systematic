import fs from 'node:fs'
import { parseFrontmatter } from './frontmatter.js'
import {
  extractBoolean,
  extractNonEmptyString,
  extractNumber,
  extractString,
  isAgentMode,
  isToolsMap,
  normalizePermission,
  type PermissionConfig,
} from './validation.js'
import { isDiscoverableMarkdown, walkDir } from './walk-dir.js'

export interface AgentFrontmatter {
  /** Name of the agent */
  name: string
  /** Description of the agent's purpose */
  description: string
  /** The system prompt for the agent */
  prompt: string
  /** Model to use (provider/model format) */
  model?: string
  /** Model variant to use */
  variant?: string
  /** Temperature for generation */
  temperature?: number
  /** Top-p sampling */
  top_p?: number
  /** Tool whitelist/blacklist */
  tools?: Record<string, boolean>
  /** Disable this agent */
  disable?: boolean
  /** Agent mode */
  mode?: 'subagent' | 'primary' | 'all'
  /** Hex color code */
  color?: string
  /** Max agentic iterations */
  steps?: number
  /** Whether this agent is hidden from model invocation */
  hidden?: boolean
  /** Permission settings */
  permission?: PermissionConfig
}

export interface AgentInfo {
  name: string
  file: string
  category?: string
}

export function findAgentsInDir(dir: string, maxDepth = 2): AgentInfo[] {
  const entries = walkDir(dir, {
    maxDepth,
    filter: (e) => !e.isDirectory && isDiscoverableMarkdown(e.name),
  })

  return entries.map((entry) => ({
    name: entry.name.replace(/\.md$/, ''),
    file: entry.path,
    category: entry.category,
  }))
}

/**
 * The agents a host other than OpenCode can dispatch: every bundled agent that
 * is not `mode: primary`. A primary agent (today the orchestrator) is an
 * OpenCode session agent, so the other hosts never list it. Decided by the mode
 * in the file, not by name.
 */
export function findPortableAgentsInDir(
  dir: string,
  maxDepth = 2,
): AgentInfo[] {
  return findAgentsInDir(dir, maxDepth).filter((info) => {
    try {
      return !isPrimaryAgentFile(info.file)
    } catch {
      // An unreadable file is left in: the caller's own read reports it.
      return true
    }
  })
}

function isPrimaryAgentFile(file: string): boolean {
  const { data } = parseFrontmatter<Record<string, unknown>>(
    fs.readFileSync(file, 'utf8'),
  )
  return data.mode === 'primary'
}

export function extractAgentFrontmatter(content: string): AgentFrontmatter {
  const { data, parseError, body } =
    parseFrontmatter<Record<string, unknown>>(content)

  if (parseError) {
    return { name: '', description: '', prompt: body.trim() }
  }

  return {
    name: extractString(data, 'name'),
    description: extractString(data, 'description'),
    prompt: body.trim(),
    model: extractNonEmptyString(data, 'model'),
    variant: extractNonEmptyString(data, 'variant'),
    temperature: extractNumber(data, 'temperature'),
    top_p: extractNumber(data, 'top_p'),
    tools: isToolsMap(data.tools) ? data.tools : undefined,
    disable: extractBoolean(data, 'disable'),
    mode: isAgentMode(data.mode) ? data.mode : undefined,
    color: extractNonEmptyString(data, 'color'),
    steps: extractNumber(data, 'steps'),
    hidden: extractBoolean(data, 'hidden') ?? undefined,
    permission: normalizePermission(data.permission),
  }
}
