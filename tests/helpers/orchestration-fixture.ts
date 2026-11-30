/**
 * A stand-in bundle for the orchestration category. U3 ships the real files
 * under `agents/orchestration/`; until then (and after, for the opt-in gate)
 * the tests that exercise the gate, the seats and the default-agent rule build
 * this bundle in a temp directory and point the plan or the adapter at it.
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

/** The six names a key-on plan emits from the fixture bundle. */
export const ORCHESTRATION_AGENT_NAMES = [
  'orchestrator',
  ...ORCHESTRATION_ROLE_NAMES,
] as const

/** A bundled agent outside the category, to show the gate leaves it alone. */
export const FIXTURE_WORKFLOW_AGENT = 'fixture-reviewer'

function agentFile(
  name: string,
  mode: 'primary' | 'subagent',
  extra = '',
): string {
  return `---
name: ${name}
description: "Fixture ${name} for the orchestration gate tests."
mode: ${mode}
${extra}---

FIXTURE-PROMPT-${name}
`
}

/** Files of a fixture package root, keyed by path relative to it. */
export const ORCHESTRATION_FIXTURE_FILES: Readonly<Record<string, string>> = {
  'agents/orchestration/orchestrator.md': agentFile('orchestrator', 'primary'),
  'agents/orchestration/explorer.md': agentFile('explorer', 'subagent'),
  'agents/orchestration/oracle.md': agentFile(
    'oracle',
    'subagent',
    'permission:\n  edit: deny\n  bash: deny\n',
  ),
  'agents/orchestration/designer.md': agentFile('designer', 'subagent'),
  'agents/orchestration/fixer.md': agentFile('fixer', 'subagent'),
  'agents/orchestration/councillor.md': agentFile(
    'councillor',
    'subagent',
    'tools: Read, Grep, Glob\npermission:\n  edit: deny\n  bash: deny\n  task: deny\n',
  ),
  [`agents/review/${FIXTURE_WORKFLOW_AGENT}.md`]: agentFile(
    FIXTURE_WORKFLOW_AGENT,
    'subagent',
  ),
}
