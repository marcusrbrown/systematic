/**
 * A stand-in bundle for the orchestrator and its five roles, placed in the same
 * categories as the real files (`research`, `design`, `workflow`, `review`). The
 * tests that exercise the seats, the disable rules and the default-agent rule
 * build this bundle in a temp directory and point the plan or the adapter at it.
 *
 * The prompts are inert markers. Nothing here is the real wording.
 */

export const ORCHESTRATION_ROLE_NAMES = [
  'explorer',
  'oracle',
  'designer',
  'fixer',
  'councillor',
] as const

/** The six names a plan emits from the fixture bundle. */
export const ORCHESTRATION_AGENT_NAMES = [
  'orchestrator',
  ...ORCHESTRATION_ROLE_NAMES,
] as const

/** A bundled agent that is not one of the six, to show the rules leave it alone. */
export const FIXTURE_WORKFLOW_AGENT = 'fixture-reviewer'

function agentFile(
  name: string,
  mode: 'primary' | 'subagent',
  extra = '',
): string {
  return `---
name: ${name}
description: "Fixture ${name} for the orchestrator tests."
mode: ${mode}
${extra}---

FIXTURE-PROMPT-${name}
`
}

/** Files of a fixture package root, keyed by path relative to it. */
export const ORCHESTRATION_FIXTURE_FILES: Readonly<Record<string, string>> = {
  'agents/workflow/orchestrator.md': agentFile('orchestrator', 'primary'),
  'agents/research/explorer.md': agentFile('explorer', 'subagent'),
  'agents/review/oracle.md': agentFile(
    'oracle',
    'subagent',
    'permission:\n  edit: deny\n  bash: deny\n',
  ),
  'agents/design/designer.md': agentFile('designer', 'subagent'),
  'agents/workflow/fixer.md': agentFile('fixer', 'subagent'),
  'agents/review/councillor.md': agentFile(
    'councillor',
    'subagent',
    'tools: Read, Grep, Glob\npermission:\n  edit: deny\n  bash: deny\n  task: deny\n',
  ),
  [`agents/review/${FIXTURE_WORKFLOW_AGENT}.md`]: agentFile(
    FIXTURE_WORKFLOW_AGENT,
    'subagent',
  ),
}
