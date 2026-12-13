import type { PermissionRuleTriple } from './asset-plan.js'
import type { SketcherTools } from './config-schema.js'

/**
 * The `sketcher` agent's system text: the agent file's body with the tool line
 * for the configured setting, then a list of skill files to read.
 *
 * The list is chosen once, when the plan is built, so the text is the same
 * bytes on every request. Pure, and imports nothing at runtime.
 */

/** The bundled agent's name, shared by the plan and the content-integrity gate. */
export const SKETCHER_AGENT = 'sketcher'

/** The line of the agent file's body that the configured tools replace. */
export const SKETCHER_TOOL_LINE_PLACEHOLDER = '{tool_line}'

/** The longest skill description the list carries. */
const MAX_DESCRIPTION_LENGTH = 500

const SKILL_PREFIX = 'systematic:'

/** One entry of the skills list. */
export interface SketcherSkill {
  name: string
  description: string
  /** The skill's `SKILL.md`, read by the model with the shell. */
  path: string
}

/** A skill before selection: the entry plus whether it opted out of model invocation. */
export interface SketcherSkillCandidate extends SketcherSkill {
  disableModelInvocation?: boolean
}

/** The host tool names for a setting, in the framework's `Tool:` line form. */
export function sketcherToolLine(tools: SketcherTools): string {
  switch (tools) {
    case 'shell':
      return 'Tool: shell.'
    case 'execute':
      return 'Tool: execute.'
    case 'both':
      return 'Tools: shell and execute.'
  }
}

/** A `*`/`?` wildcard pattern as an anchored regular expression. */
function wildcardRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
}

function withoutPrefix(value: string): string {
  return value.startsWith(SKILL_PREFIX)
    ? value.slice(SKILL_PREFIX.length)
    : value
}

/**
 * Whether the rules deny a skill: the last `skill` rule whose pattern matches
 * the name decides, and no match allows. `systematic:<name>` and `<name>` match
 * the same skill.
 */
export function skillDenied(
  rules: readonly PermissionRuleTriple[],
  name: string,
): boolean {
  const last = rules.findLast(
    (rule) =>
      rule.permission === 'skill' &&
      wildcardRegExp(withoutPrefix(rule.pattern)).test(name),
  )
  return last?.setting === 'deny'
}

/**
 * The skills the list carries, one entry per name, in name order. A later
 * source replaces an earlier one (bundled, then user, then project), project
 * skills only when asked. A skill is left out when it opts out of model
 * invocation or when `rules` deny it.
 */
export function selectSketcherSkills(input: {
  bundled: readonly SketcherSkillCandidate[]
  user: readonly SketcherSkillCandidate[]
  project: readonly SketcherSkillCandidate[]
  includeProject: boolean
  /** The user's own permission rules, in written order. */
  rules: readonly PermissionRuleTriple[]
}): SketcherSkill[] {
  const byName = new Map<string, SketcherSkillCandidate>()
  const sources = [
    input.bundled,
    input.user,
    ...(input.includeProject ? [input.project] : []),
  ]
  for (const source of sources) {
    for (const candidate of source) byName.set(candidate.name, candidate)
  }
  return [...byName.values()]
    .filter(
      (candidate) =>
        candidate.disableModelInvocation !== true &&
        !skillDenied(input.rules, candidate.name),
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, description, path }) => ({ name, description, path }))
}

function renderSkill(skill: SketcherSkill): string {
  const description = skill.description
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
    .slice(0, MAX_DESCRIPTION_LENGTH)
  return description === ''
    ? `- ${skill.name} (${skill.path})`
    : `- ${skill.name}: ${description} (${skill.path})`
}

/** The skills block, or an empty string when there are no skills. */
function renderSkillsBlock(skills: readonly SketcherSkill[]): string {
  if (skills.length === 0) return ''
  return [
    '<skills>',
    'Instructions the person keeps for particular kinds of task, one file each. Read a file with the shell when your task matches its description.',
    ...skills.map(renderSkill),
    '</skills>',
  ].join('\n')
}

/** The agent's system text: the body with the tool line, then the skills block when there are skills. */
export function composeSketcherPrompt(input: {
  base: string
  tools: SketcherTools
  skills: readonly SketcherSkill[]
}): string {
  const prompt = input.base.replace(
    SKETCHER_TOOL_LINE_PLACEHOLDER,
    sketcherToolLine(input.tools),
  )
  const block = renderSkillsBlock(input.skills)
  return block === '' ? prompt : `${prompt}\n\n${block}`
}
