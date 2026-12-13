import fs from 'node:fs'
import path from 'node:path'

export const schemaPath = path.resolve(
  import.meta.dir,
  '../../skills/ce-review/references/findings-schema.json',
)

export const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as Record<
  string,
  unknown
>

export const baseFinding = {
  title: 'Missing deployment ordering',
  severity: 'P1',
  file: 'src/deploy/migrate.ts',
  line: 42,
  why_it_matters: 'The deployment can fail when the migration runs too late.',
  autofix_class: 'gated_auto',
  owner: 'downstream-resolver',
  requires_verification: true,
  confidence: 0.75,
  evidence: [
    'src/deploy/migrate.ts:42 runs the deployment before the migration.',
  ],
  pre_existing: false,
  suggested_fix: 'Specify the migration and deployment ordering.',
  disposition: 'surviving',
}

export const baseArtifact = {
  reviewer: 'correctness',
  harness: 'opencode',
  dispatch_outcome: 'findings',
  findings: [baseFinding],
  residual_risks: [],
  testing_gaps: [],
}

export const { disposition: _disposition, ...baseSubAgentFinding } = baseFinding

export const baseSubAgentArtifact = {
  reviewer: 'correctness',
  findings: [baseSubAgentFinding],
  residual_risks: [],
  testing_gaps: [],
}

export function artifactWithFinding(changes: Record<string, unknown>) {
  return {
    ...baseArtifact,
    findings: [{ ...baseFinding, ...changes }],
  }
}

export function subAgentWithFinding(changes: Record<string, unknown>) {
  return {
    ...baseSubAgentArtifact,
    findings: [{ ...baseSubAgentFinding, ...changes }],
  }
}

export function omitKey(
  value: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const copy = { ...value }
  delete copy[key]
  return copy
}

export function collectDescriptions(node: unknown): string[] {
  if (Array.isArray(node)) {
    return node.flatMap(collectDescriptions)
  }
  if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>
    const own =
      typeof record.description === 'string' ? [record.description] : []
    return [...own, ...Object.values(record).flatMap(collectDescriptions)]
  }
  return []
}

export const parityCorpus: Array<{
  name: string
  root: 'raw' | 'parent'
  value: unknown
}> = [
  // Accepted raw returns.
  {
    name: 'raw empty',
    root: 'raw',
    value: { ...baseSubAgentArtifact, findings: [] },
  },
  { name: 'raw findings', root: 'raw', value: baseSubAgentArtifact },
  {
    name: 'raw overflow evidence',
    root: 'raw',
    value: subAgentWithFinding({
      evidence: [{ overflow: true, excerpt: 'src/file.ts excerpt' }],
    }),
  },
  {
    name: 'raw severity P0',
    root: 'raw',
    value: subAgentWithFinding({ severity: 'P0' }),
  },
  {
    name: 'raw empty risk and gap strings',
    root: 'raw',
    value: {
      ...baseSubAgentArtifact,
      residual_risks: [''],
      testing_gaps: [''],
    },
  },
  {
    name: 'raw risk at 1024',
    root: 'raw',
    value: { ...baseSubAgentArtifact, residual_risks: ['x'.repeat(1024)] },
  },
  // Rejected raw returns (#964 boundaries).
  {
    name: 'raw severity medium',
    root: 'raw',
    value: subAgentWithFinding({ severity: 'medium' }),
  },
  {
    name: 'raw severity unknown',
    root: 'raw',
    value: subAgentWithFinding({ severity: 'unknown' }),
  },
  {
    name: 'raw parent harness annotation',
    root: 'raw',
    value: { ...baseSubAgentArtifact, harness: 'opencode' },
  },
  {
    name: 'raw parent dispatch_outcome annotation',
    root: 'raw',
    value: { ...baseSubAgentArtifact, dispatch_outcome: 'findings' },
  },
  {
    name: 'raw finding disposition annotation',
    root: 'raw',
    value: subAgentWithFinding({ disposition: 'surviving' }),
  },
  {
    name: 'raw unknown top-level',
    root: 'raw',
    value: { ...baseSubAgentArtifact, ROGUE_TOP_LEVEL: 'x' },
  },
  {
    name: 'raw unknown finding field',
    root: 'raw',
    value: subAgentWithFinding({ EXTRA_INJECTED_FIELD: 'x' }),
  },
  {
    name: 'raw missing reviewer',
    root: 'raw',
    value: omitKey(baseSubAgentArtifact, 'reviewer'),
  },
  {
    name: 'raw absolute posix file',
    root: 'raw',
    value: subAgentWithFinding({ file: '/Users/example/repo/src/file.ts' }),
  },
  {
    name: 'raw windows drive file',
    root: 'raw',
    value: subAgentWithFinding({ file: 'C:/repo/src/file.ts' }),
  },
  {
    name: 'raw unc file',
    root: 'raw',
    value: subAgentWithFinding({ file: '\\\\server\\share\\file.ts' }),
  },
  {
    name: 'raw empty evidence',
    root: 'raw',
    value: subAgentWithFinding({ evidence: [] }),
  },
  {
    name: 'raw evidence over cap',
    root: 'raw',
    value: subAgentWithFinding({
      evidence: Array.from({ length: 6 }, (_, index) => `e${index}`),
    }),
  },
  {
    name: 'raw evidence string over cap',
    root: 'raw',
    value: subAgentWithFinding({ evidence: ['x'.repeat(501)] }),
  },
  {
    name: 'raw object risk entry',
    root: 'raw',
    value: { ...baseSubAgentArtifact, residual_risks: [{ reason: 'x' }] },
  },
  {
    name: 'raw risk over cap',
    root: 'raw',
    value: { ...baseSubAgentArtifact, residual_risks: ['x'.repeat(1025)] },
  },
  {
    name: 'raw testing gap over cap',
    root: 'raw',
    value: { ...baseSubAgentArtifact, testing_gaps: ['x'.repeat(1025)] },
  },
  {
    name: 'raw findings over cap',
    root: 'raw',
    value: {
      ...baseSubAgentArtifact,
      findings: Array.from({ length: 33 }, () => baseSubAgentFinding),
    },
  },
  {
    name: 'raw line above max safe integer',
    root: 'raw',
    value: subAgentWithFinding({ line: 9007199254740992 }),
  },
  {
    name: 'raw title over cap',
    root: 'raw',
    value: subAgentWithFinding({ title: 'x'.repeat(257) }),
  },
  {
    name: 'raw reviewer over cap',
    root: 'raw',
    value: { ...baseSubAgentArtifact, reviewer: 'x'.repeat(65) },
  },
  {
    name: 'raw suggested_fix over cap',
    root: 'raw',
    value: subAgentWithFinding({ suggested_fix: 'x'.repeat(2049) }),
  },
  {
    name: 'raw confidence over cap',
    root: 'raw',
    value: subAgentWithFinding({ confidence: 1.1 }),
  },
  // Parent records.
  { name: 'parent valid', root: 'parent', value: baseArtifact },
  {
    name: 'parent empty findings',
    root: 'parent',
    value: { ...baseArtifact, findings: [] },
  },
  {
    name: 'parent unknown dispatch outcome',
    root: 'parent',
    value: { ...baseArtifact, dispatch_outcome: 'dropped' },
  },
  {
    name: 'parent missing dispatch outcome',
    root: 'parent',
    value: omitKey(baseArtifact, 'dispatch_outcome'),
  },
  {
    name: 'parent finding missing disposition',
    root: 'parent',
    value: { ...baseArtifact, findings: [baseSubAgentFinding] },
  },
  {
    name: 'parent unknown top-level',
    root: 'parent',
    value: { ...baseArtifact, ROGUE_TOP_LEVEL: 1 },
  },
  {
    name: 'parent unknown finding field',
    root: 'parent',
    value: artifactWithFinding({ EXTRA_INJECTED_FIELD: 1 }),
  },
  {
    name: 'parent absolute file',
    root: 'parent',
    value: artifactWithFinding({ file: '/abs/file.ts' }),
  },
  {
    name: 'parent risk over cap',
    root: 'parent',
    value: { ...baseArtifact, residual_risks: ['x'.repeat(1025)] },
  },
  {
    name: 'parent severity medium',
    root: 'parent',
    value: artifactWithFinding({ severity: 'medium' }),
  },
  {
    name: 'parent line above max safe integer',
    root: 'parent',
    value: artifactWithFinding({ line: 9007199254740992 }),
  },
]
