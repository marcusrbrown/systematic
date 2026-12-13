import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const __filename = fileURLToPath(import.meta.url)

export const __dirname = path.dirname(__filename)

export const REPO_ROOT = path.resolve(__dirname, '../..')

/**
 * Build a minimal fixture repo with the scan-target directory shape the gate
 * expects. Returns the temp root; tests create skills/agents/src files beneath.
 */
export function makeFixtureRepo(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'content-integrity-'))
  fs.mkdirSync(path.join(tmp, 'skills'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'agents'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'src', 'lib'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true })
  return tmp
}

export function writeFile(
  root: string,
  relPath: string,
  content: string,
): void {
  const full = path.join(root, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

export function writeAgent(root: string, category: string, name: string): void {
  // Bundled agents must omit the `model` field, declare `mode: subagent`,
  // and declare an explicit `temperature:` per content-integrity gate invariants.
  writeFile(
    root,
    `agents/${category}/${name}.md`,
    `---\nname: ${name}\nmode: subagent\ntemperature: 0.3\n---\nagent body`,
  )
}

export function writeSkill(root: string, name: string, body: string): void {
  writeFile(root, `skills/${name}/SKILL.md`, body)
}

export function writeCompliantSkill(
  root: string,
  name: string,
  body: string,
): void {
  writeSkill(
    root,
    name,
    `---\nname: ${name}\ndescription: Test skill\n---\n${body}`,
  )
}

// The hook inventory lives with the v1 adapter, not the entry point.
export const OPENCODE_V1_ADAPTER = 'src/lib/opencode-v1.ts'

export function writePluginEntryPoint(
  root: string,
  hooks: readonly string[],
): void {
  const properties = hooks
    .map((hook) => {
      const key = /^[a-z_$][a-z0-9_$]*$/i.test(hook) ? hook : `'${hook}'`
      return `    ${key}: async () => {},`
    })
    .join('\n')
  writeFile(
    root,
    OPENCODE_V1_ADAPTER,
    `const REGISTERED_PLUGIN_HOOKS = [\n${hooks.map((hook) => `  '${hook}',`).join('\n')}\n] as const\n\nconst initializePlugin = async () => {\n  return {\n${properties}\n  }\n}\n`,
  )
}

export const FIXTURE_PLUGIN_HOOKS = [
  'config',
  'tool',
  'tool.execute.before',
  'tool.execute.after',
  'event',
  'experimental.chat.system.transform',
] as const

/**
 * Minimal ce:compound schema fixture matching the shape `loadCompoundSchema`
 * reads: tracks.{bug,knowledge}.problem_types, required_fields.{component,
 * severity,date}, track_rules.bug.required.{root_cause,resolution_type},
 * their optional `legacy_values`, and optional_fields.status.values.
 * `extraProblemType` lets a test prove the gate reads vocabulary from this
 * file at runtime rather than a hardcoded list.
 */
export function writeSchemaFixture(
  root: string,
  options: { extraProblemType?: string } = {},
): void {
  const knowledgeProblemTypes = ['best_practice', 'workflow_issue']
  if (options.extraProblemType) {
    knowledgeProblemTypes.push(options.extraProblemType)
  }
  writeFile(
    root,
    'skills/ce-compound/references/schema.yaml',
    [
      'tracks:',
      '  bug:',
      '    problem_types:',
      '      - build_error',
      '      - test_failure',
      '  knowledge:',
      '    problem_types:',
      ...knowledgeProblemTypes.map((v) => `      - ${v}`),
      'required_fields:',
      '  module:',
      '    type: string',
      '  date:',
      '    type: string',
      "    pattern: '^\\d{4}-\\d{2}-\\d{2}$'",
      '  problem_type:',
      '    type: enum',
      '  component:',
      '    type: enum',
      '    values:',
      '      - tooling',
      '      - documentation',
      '    legacy_values:',
      '      - rails_model',
      '  severity:',
      '    type: enum',
      '    values:',
      '      - critical',
      '      - high',
      '      - medium',
      '      - low',
      'track_rules:',
      '  bug:',
      '    required:',
      '      symptoms:',
      '        type: array[string]',
      '      root_cause:',
      '        type: enum',
      '        values:',
      '          - config_error',
      '          - logic_error',
      '        legacy_values:',
      '          - missing_association',
      '      resolution_type:',
      '        type: enum',
      '        values:',
      '          - code_fix',
      '          - documentation_update',
      '        legacy_values:',
      '          - seed_data_update',
      'optional_fields:',
      '  status:',
      '    type: enum',
      '    values:',
      '      - active',
      '      - stale',
      '      - superseded',
      '',
    ].join('\n'),
  )
}

export function solutionFrontmatter(...lines: string[]): string {
  return ['---', ...lines, '---', 'body'].join('\n')
}

export const KNOWLEDGE_BASE = [
  'module: foo',
  'date: 2026-01-01',
  'problem_type: best_practice',
  'component: tooling',
  'severity: low',
] as const
