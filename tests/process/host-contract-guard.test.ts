import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'

import path from 'node:path'
import {
  HOST_CONTRACT_PROFILES,
  PROFILE_PASS_FLOORS,
  PROFILE_SUITE_FILES,
} from '../../scripts/host-contract-guard.ts'
import {
  buildHealthyJUnit,
  buildLog,
  buildShardJUnit,
  healthyReport,
  makeTempDir,
  PASS_FLOOR,
  PROFILE,
  partitionFiles,
  REPO_ROOT,
  shardPassCounts,
} from '../helpers/host-contract-guard-shared.js'

const GUARD_SCRIPT = path.join(REPO_ROOT, 'scripts/host-contract-guard.ts')

function runGuard(...paths: string[]): {
  exitCode: number
  stdout: string
  stderr: string
} {
  return runGuardArgs('--profile', PROFILE, ...paths)
}

function runGuardArgs(...args: string[]): {
  exitCode: number
  stdout: string
  stderr: string
} {
  const result = Bun.spawnSync(['bun', GUARD_SCRIPT, ...args], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return {
    exitCode: result.exitCode ?? -1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

// ---------------------------------------------------------------------------
// CLI wrapper (subprocess) — argv arity, exit codes, and the missing-artifact
// path the "Guard skipped tests and pass floor" step now reaches whenever it
// runs against a suite step that failed before producing output.
// ---------------------------------------------------------------------------

describe('CLI wrapper', () => {
  test('exits 0 and prints the pass line for a healthy fixture pair', () => {
    const dir = makeTempDir()
    const junitPath = path.join(dir, 'junit.xml')
    const logPath = path.join(dir, 'log.txt')
    fs.writeFileSync(junitPath, buildHealthyJUnit(), 'utf8')
    fs.writeFileSync(logPath, buildLog(PASS_FLOOR), 'utf8')
    try {
      const result = runGuard(junitPath, logPath)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(
        `Observed ${PROFILE} pass count: ${PASS_FLOOR}`,
      )
      expect(result.stdout).toContain(
        `host-contract skip/pass guard passed for ${PROFILE}.`,
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a missing JUnit path reports a contract failure, not a raw ENOENT crash, and exits 1', () => {
    const dir = makeTempDir()
    const junitPath = path.join(dir, 'does-not-exist.xml')
    const logPath = path.join(dir, 'log.txt')
    fs.writeFileSync(logPath, buildLog(PASS_FLOOR), 'utf8')
    try {
      const result = runGuard(junitPath, logPath)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(`Could not read ${junitPath}`)
      expect(result.stderr).toContain(
        'Treating this as the suite producing no test evidence, not as a guard pass.',
      )
      // The missing artifact still routes through the same evaluate() logic
      // as any other empty JUnit content, so the reader also sees which
      // specific expected files were never produced -- a diagnosis, not
      // just an I/O complaint.
      expect(result.stderr).toContain(
        'Expected integration test file(s) produced no JUnit suite',
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a missing log path reports a contract failure and exits 1', () => {
    const dir = makeTempDir()
    const junitPath = path.join(dir, 'junit.xml')
    const logPath = path.join(dir, 'does-not-exist.txt')
    fs.writeFileSync(junitPath, buildHealthyJUnit(), 'utf8')
    try {
      const result = runGuard(junitPath, logPath)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(`Could not read ${logPath}`)
      expect(result.stderr).toContain(
        'Treating this as the suite producing no pass-count evidence, not as a guard pass.',
      )
      expect(result.stderr).toContain(
        'Could not find a "<N> pass" summary line',
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('both artifacts missing reports both contract failures and exits 1', () => {
    const dir = makeTempDir()
    const junitPath = path.join(dir, 'no-junit.xml')
    const logPath = path.join(dir, 'no-log.txt')
    const result = runGuard(junitPath, logPath)
    fs.rmSync(dir, { recursive: true, force: true })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain(`Could not read ${junitPath}`)
    expect(result.stderr).toContain(`Could not read ${logPath}`)
  })

  test('missing CLI arguments print usage and exit 1', () => {
    const result = Bun.spawnSync(['bun', GUARD_SCRIPT], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain(
      'Usage: bun scripts/host-contract-guard.ts --profile <profile> <junit-path> <log-path>',
    )
  })

  test('a fixture pair that trips a normal violation (below floor) exits 1 without a readError message', () => {
    const dir = makeTempDir()
    const junitPath = path.join(dir, 'junit.xml')
    const logPath = path.join(dir, 'log.txt')
    fs.writeFileSync(junitPath, buildHealthyJUnit(), 'utf8')
    fs.writeFileSync(logPath, buildLog(PASS_FLOOR - 1), 'utf8')
    try {
      const result = runGuard(junitPath, logPath)
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(
        `Pass count ${PASS_FLOOR - 1} is below the ${PROFILE} floor`,
      )
      expect(result.stderr).not.toContain('Could not read')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('CLI wrapper with several shards', () => {
  function writeShardPairs(
    dir: string,
    { skipJunit }: { skipJunit?: number } = {},
  ): string[] {
    const counts = shardPassCounts()
    return partitionFiles().flatMap((files, index) => {
      const junitPath = path.join(dir, `junit-${index + 1}.xml`)
      const logPath = path.join(dir, `log-${index + 1}.txt`)
      if (skipJunit !== index) {
        fs.writeFileSync(junitPath, buildShardJUnit(files), 'utf8')
      }
      fs.writeFileSync(logPath, buildLog(counts[index] ?? 0), 'utf8')
      return [junitPath, logPath]
    })
  }

  test('four healthy pairs pass and report the summed pass count', () => {
    const dir = makeTempDir()
    try {
      const result = runGuard(...writeShardPairs(dir))

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(
        `Observed ${PROFILE} pass count: ${PASS_FLOOR}`,
      )
      expect(result.stdout).toContain(
        `host-contract skip/pass guard passed for ${PROFILE}.`,
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a missing artifact for one pair is a violation, named by path', () => {
    const dir = makeTempDir()
    try {
      const result = runGuard(...writeShardPairs(dir, { skipJunit: 2 }))

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(
        `Could not read ${path.join(dir, 'junit-3.xml')}`,
      )
      expect(result.stderr).toContain(
        'Expected integration test file(s) produced no JUnit suite',
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a shard missing from the arguments leaves its files unproduced and fails', () => {
    const dir = makeTempDir()
    try {
      const result = runGuard(...writeShardPairs(dir).slice(0, 6))

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(
        'Expected integration test file(s) produced no JUnit suite',
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test.each([
    { label: 'no arguments', count: 0 },
    { label: 'one path', count: 1 },
    { label: 'three paths', count: 3 },
    { label: 'seven paths', count: 7 },
  ])('$label is a usage error', ({ count }) => {
    const dir = makeTempDir()
    try {
      const paths = Array.from({ length: count }, (_, i) =>
        path.join(dir, `arg-${i}`),
      )

      const result = runGuard(...paths)

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain(
        'Usage: bun scripts/host-contract-guard.ts --profile <profile> <junit-path> <log-path>',
      )
      expect(result.stderr).toContain('[<junit-path> <log-path> ...]')
      expect(result.stderr).not.toContain('Could not read')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('CLI profiles', () => {
  test.each([...HOST_CONTRACT_PROFILES])(
    "files --profile %s prints exactly that profile's expected files",
    (profile) => {
      const result = runGuardArgs('files', '--profile', profile)

      expect(result.exitCode).toBe(0)
      expect(result.stdout.trim().split('\n')).toEqual([
        ...PROFILE_SUITE_FILES[profile],
      ])
    },
  )

  test('the files output names real test files, one per line, with nothing else', () => {
    for (const profile of HOST_CONTRACT_PROFILES) {
      const lines = runGuardArgs('files', '--profile', profile)
        .stdout.trim()
        .split('\n')
      for (const line of lines) {
        expect(line).toMatch(/^tests\/integration\/[\w-]+\.test\.ts$/)
        expect(fs.existsSync(path.join(REPO_ROOT, line))).toBe(true)
      }
    }
  })

  test.each([
    { label: 'no arguments', args: [] },
    { label: 'files with no profile', args: ['files'] },
    { label: 'an unknown profile', args: ['files', '--profile', 'v3'] },
    {
      label: 'files with extra arguments',
      args: ['files', '--profile', 'v2', 'x'],
    },
    { label: 'a check with no profile', args: ['junit.xml', 'log.txt'] },
  ])('$label is a usage error', ({ args }) => {
    const result = runGuardArgs(...args)

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('Usage: bun scripts/host-contract-guard.ts')
    expect(result.stderr).toContain('files --profile <profile>')
  })

  test.each([...HOST_CONTRACT_PROFILES])(
    'a healthy %s report pair passes under its own profile',
    (profile) => {
      const dir = makeTempDir()
      const junitPath = path.join(dir, 'junit.xml')
      const logPath = path.join(dir, 'log.txt')
      fs.writeFileSync(junitPath, healthyReport(profile), 'utf8')
      fs.writeFileSync(logPath, buildLog(PROFILE_PASS_FLOORS[profile]), 'utf8')
      try {
        const result = runGuardArgs('--profile', profile, junitPath, logPath)

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(
          `host-contract skip/pass guard passed for ${profile}.`,
        )
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  test('a v1 report pair judged as the v2 profile fails with the v2 files named', () => {
    const dir = makeTempDir()
    const junitPath = path.join(dir, 'junit.xml')
    const logPath = path.join(dir, 'log.txt')
    fs.writeFileSync(junitPath, healthyReport('v1-current'), 'utf8')
    fs.writeFileSync(logPath, buildLog(PROFILE_PASS_FLOORS.v2), 'utf8')
    try {
      const result = runGuardArgs('--profile', 'v2', junitPath, logPath)

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('tests/integration/opencode-v2.test.ts')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
