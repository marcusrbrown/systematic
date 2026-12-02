/**
 * The five bundled orchestration roles as the Pi and Claude Code tests read
 * them, straight from the bundle. One place names the roles, which
 * of them may write, and the strings that must never reach a host that has no
 * orchestrator.
 */
import fs from 'node:fs'
import path from 'node:path'

import { parseFrontmatter } from '../../src/lib/frontmatter.js'
import { CHILD_CONTROL_TOOL_NAMES } from '../../src/lib/orchestrator.js'

export const ROLE_NAMES = [
  'explorer',
  'oracle',
  'designer',
  'fixer',
  'councillor',
] as const

export type RoleName = (typeof ROLE_NAMES)[number]

/** Roles with no shell and no write tool. */
export const READ_ONLY_ROLES: readonly RoleName[] = ['councillor']
/** The explorer (shell, write, edit) and the oracle (shell, no file edits): neither dispatches. */
export const SCOUT_ROLES: readonly RoleName[] = ['explorer', 'oracle']
/** Designer and fixer write files and run commands. */
export const WRITER_ROLES: readonly RoleName[] = ['designer', 'fixer']

export interface RoleDefinition {
  name: RoleName
  description: string
  /** The raw `tools:` line, or undefined when the file has none. */
  tools: string | undefined
  disallowedTools: string | undefined
  /** The body's first non-empty line, cut to 80 characters: a prompt marker no other agent carries. */
  marker: string
  body: string
}

/** Each role's directory under `agents/`: the category it ships in. */
export const ROLE_CATEGORY: Readonly<Record<RoleName, string>> = {
  explorer: 'research',
  oracle: 'review',
  designer: 'design',
  fixer: 'workflow',
  councillor: 'review',
}

export function readRoleDefinition(
  repoRoot: string,
  name: RoleName,
): RoleDefinition {
  const raw = fs.readFileSync(
    path.join(repoRoot, 'agents', ROLE_CATEGORY[name], `${name}.md`),
    'utf8',
  )
  const { data, body } = parseFrontmatter<Record<string, unknown>>(raw)
  const firstLine = body.split('\n').find((line) => line.trim() !== '')
  if (firstLine === undefined) throw new Error(`${name}.md has no body`)
  return {
    name,
    description: typeof data.description === 'string' ? data.description : '',
    tools: typeof data.tools === 'string' ? data.tools : undefined,
    disallowedTools:
      typeof data.disallowedTools === 'string'
        ? data.disallowedTools
        : undefined,
    marker: firstLine.slice(0, 80),
    body,
  }
}

/** The orchestrator's body, which only OpenCode may carry. */
export function readOrchestratorBody(repoRoot: string): string {
  const raw = fs.readFileSync(
    path.join(repoRoot, 'agents/workflow/orchestrator.md'),
    'utf8',
  )
  return parseFrontmatter<Record<string, unknown>>(raw).body
}

/**
 * Strings that mark OpenCode-only orchestration text: every child-control tool
 * name, the orchestrator's opening line, and each line of its `## Council`
 * procedure. Read from the source so a reworded procedure is still caught.
 */
export function orchestrationOnlyMarkers(repoRoot: string): string[] {
  const body = readOrchestratorBody(repoRoot)
  const lines = body.split('\n')
  const start = lines.findIndex((line) => line.trim() === '## Council')
  if (start === -1) throw new Error('orchestrator.md has no "## Council"')
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith('## '),
  )
  const council = lines
    .slice(start, end === -1 ? undefined : end)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  const opening = lines.find((line) => line.trim() !== '')
  if (opening === undefined) throw new Error('orchestrator.md has no body')
  return [
    ...CHILD_CONTROL_TOOL_NAMES,
    'systematic_task_',
    opening.trim(),
    '## Council roster',
    ...council,
  ]
}

/** The markers that appear in `text`; an empty list means the text is clean. */
export function findOrchestrationLeaks(
  text: string,
  markers: readonly string[],
): string[] {
  return markers.filter((marker) => text.includes(marker))
}
