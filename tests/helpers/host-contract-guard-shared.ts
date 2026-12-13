import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  EXEMPT_SKIPS,
  type HostContractProfile,
  PROFILE_EXEMPT_SKIPS,
  PROFILE_PASS_FLOORS,
  PROFILE_SUITE_FILES,
} from '../../scripts/host-contract-guard.ts'

export const REPO_ROOT = path.resolve(import.meta.dir, '../..')

/** The profile most of this file judges: it has the exempt skip and the most files. */
export const PROFILE: HostContractProfile = 'v1-current'

export const PASS_FLOOR = PROFILE_PASS_FLOORS[PROFILE]

export const PROFILE_FILES = PROFILE_SUITE_FILES[PROFILE]

export function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'host-contract-guard-'))
}

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

/** The exempt skip's key fields, reused so fixtures stay in sync with the
 * real exempt set instead of hardcoding a copy that could drift. This is a
 * function (not a bare index access) so the non-optional return type holds
 * across the hoisted function declarations below that reference `EXEMPT`. */
export function requireFirstExemptSkip(): (typeof EXEMPT_SKIPS)[number] {
  const exempt = EXEMPT_SKIPS[0]
  if (exempt === undefined) throw new Error('EXEMPT_SKIPS must be non-empty')
  return exempt
}

export const EXEMPT = requireFirstExemptSkip()

export function testcase(
  classname: string,
  name: string,
  opts: { skipped?: boolean } = {},
): string {
  if (opts.skipped) {
    return `<testcase classname="${classname}" name="${name}" time="0.01"><skipped/></testcase>`
  }
  return `<testcase classname="${classname}" name="${name}" time="0.01"/>`
}

export function testsuite(file: string, cases: string): string {
  return `<testsuite name="${file}" file="${file}" tests="1" failures="0" skipped="0">${cases}</testsuite>`
}

/** Builds a complete JUnit XML document with one <testsuite> per expected
 * file, each containing a single non-skipped passing testcase, plus the
 * exempt skip in its own suite. This is the "everything present and
 * healthy" baseline every mutated fixture starts from. */
export function buildHealthyJUnit(): string {
  const suites = PROFILE_FILES.map((file) =>
    testsuite(file, testcase(`${file} suite`, 'passes')),
  )
  suites.push(
    testsuite(
      'tests/integration/opencode.test.ts',
      testcase(EXEMPT.classname, EXEMPT.name, { skipped: true }),
    ),
  )
  return `<?xml version="1.0"?><testsuites>${suites.join('')}</testsuites>`
}

export function buildLog(passCount: number): string {
  return ['bun test v1.2.3', '', `${passCount} pass`, '0 fail', ''].join('\n')
}

// ---------------------------------------------------------------------------
// Several shards: the guard reads one junit/log pair per shard and judges the
// union. Files, skips and pass counts are merged before the same checks run.
// ---------------------------------------------------------------------------

export const SHARD_COUNT = 4

/** Splits the expected suite files round-robin into `SHARD_COUNT` groups. */
export function partitionFiles(): string[][] {
  const groups: string[][] = Array.from({ length: SHARD_COUNT }, () => [])
  for (const [index, file] of PROFILE_FILES.entries()) {
    groups[index % SHARD_COUNT]?.push(file)
  }
  return groups
}

/** A healthy shard report: its files, plus the exempt skip when it owns opencode.test.ts. */
export function buildShardJUnit(files: readonly string[]): string {
  const suites = files.map((file) =>
    testsuite(file, testcase(`${file} suite`, 'passes')),
  )
  if (files.includes('tests/integration/opencode.test.ts')) {
    suites.push(
      testsuite(
        'tests/integration/opencode.test.ts',
        testcase(EXEMPT.classname, EXEMPT.name, { skipped: true }),
      ),
    )
  }
  return `<?xml version="1.0"?><testsuites>${suites.join('')}</testsuites>`
}

/** A pass count per shard that sums to exactly the floor. */
export function shardPassCounts(): number[] {
  const base = Math.floor(PASS_FLOOR / SHARD_COUNT)
  const counts = Array.from({ length: SHARD_COUNT }, () => base)
  counts[0] = (counts[0] ?? 0) + (PASS_FLOOR - base * SHARD_COUNT)
  return counts
}

// ---------------------------------------------------------------------------
// Profiles: each host job is judged against its own files, floor and skips.
// ---------------------------------------------------------------------------

export function exemptSkipSuite(
  profile: HostContractProfile,
  { omit }: { omit?: string } = {},
): string[] {
  const [exempt] = PROFILE_EXEMPT_SKIPS[profile]
  if (exempt === undefined) return []
  if (omit === 'tests/integration/opencode-v1.test.ts') return []
  return [
    testsuite(
      'tests/integration/opencode-v1.test.ts',
      testcase(exempt.classname, exempt.name, { skipped: true }),
    ),
  ]
}

/** A complete, healthy report for one profile: its files, plus its exempt skip if it has one. */
export function healthyReport(
  profile: HostContractProfile,
  { without }: { without?: string } = {},
): string {
  const suites = PROFILE_SUITE_FILES[profile]
    .filter((file) => file !== without)
    .map((file) => testsuite(file, testcase(`${file} suite`, 'passes')))
  return `<?xml version="1.0"?><testsuites>${[...suites, ...exemptSkipSuite(profile, { omit: without })].join('')}</testsuites>`
}
