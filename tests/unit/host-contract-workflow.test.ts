import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'
import { PROFILE_SUITE_FILES } from '../../scripts/host-contract-guard.ts'
import {
  asArray,
  asRecord,
  bareExpression,
  findStep,
  getJob,
  jobSteps,
  normalizeCondition,
  REPO_ROOT,
  readWorkflow,
  V1_JOBS,
} from '../helpers/host-contract-workflow-shared.js'

/**
 * The GitHub Actions status check functions. Per GitHub's own docs: "if
 * conditional [that doesn't contain] a status check function ... will be
 * substituted with `success()`", i.e. an `if:` with none of these applies
 * an IMPLICIT `success()` -- which is job-scoped and false once an earlier
 * step in the job fails, so a condition relying only on
 * `steps.<id>.outcome` comparisons (no status check function) would still
 * get skipped on exactly the failing run it was written to diagnose. This
 * is the defect that shipped twice in a row on this guard step (first a
 * job-scoped `failure()`, then no status check function at all), which is
 * why it is pinned here as its own mechanical check rather than trusted to
 * manual review.
 */
const STATUS_CHECK_FUNCTIONS = [
  'always()',
  'success()',
  'failure()',
  'cancelled()',
]

interface GuardConditionAnalysis {
  /** Contains at least one of the four status check functions, in any
   * form (bare or negated) -- this is what overrides GitHub's implicit
   * `success()` default. */
  readonly hasStatusCheckFunction: boolean
  /** Still requires the aggregator's own verdict that the suite was
   * required, so a run the gate skipped continues to skip this step. */
  readonly requiresSuiteRun: boolean
  /** Uses a bare (non-negated) `always()`, which would also run during
   * job cancellation -- broader than intended. */
  readonly usesBareAlways: boolean
}

function analyzeGuardCondition(condition: string): GuardConditionAnalysis {
  const normalized = normalizeCondition(condition)
  return {
    hasStatusCheckFunction: STATUS_CHECK_FUNCTIONS.some((fn) =>
      normalized.includes(fn),
    ),
    requiresSuiteRun: normalized.includes(
      "steps.verdict.outputs.run == 'true'",
    ),
    usesBareAlways: /(?<!!)\balways\(\)/.test(normalized),
  }
}

/** A shell parameter expansion, `${name}`, built so lint does not read it as a stray template. */
function shVar(name: string): string {
  return `$${'{'}${name}}`
}

/** A GitHub Actions expression, `${{ inner }}`, built so lint does not read it as a stray template. */
function expr(inner: string): string {
  return `$${'{{'} ${inner} }}`
}

const TIMINGS_PATH = 'tests/integration/host-contract-timings.json'
const SHARD_ARTIFACT_PREFIX = 'host-contract-v2-shard-'

const HOST_JOB_PREFIX = 'host-contract-'

/**
 * The paths filter in the gate job lists what the host contract depends on.
 * These helpers derive that dependency set independently of the filter, so the
 * filter can be narrow without silently dropping a path a host job needs.
 *
 * Glob semantics: dorny/paths-filter matches with picomatch (dot: true).
 * picomatch is only a transitive dependency here, so the check uses
 * `Bun.Glob`, which agrees with it on the plain `dir/**`, exact-path and
 * dotfile-path patterns the filter uses.
 */
function hostContractFilterGlobs(): readonly string[] {
  const filterStep = findStep(
    jobSteps('host-contract-gate'),
    'Detect relevant path changes',
  )
  const filters = String(asRecord(filterStep.with, 'filter with').filters)
  const parsed = asRecord(yaml.load(filters), 'filters')
  expect(Object.keys(parsed)).toEqual(['host-contract'])
  return asArray(parsed['host-contract'], 'host-contract filter').map((glob) =>
    String(glob),
  )
}

function filterMatches(globs: readonly string[], file: string): boolean {
  return globs.some((glob) => new Bun.Glob(glob).match(file))
}

function uncoveredByFilter(
  files: readonly string[],
  globs: readonly string[],
): string[] {
  return files.filter((file) => !filterMatches(globs, file))
}

/**
 * Files the host jobs read or run without importing them, which an import
 * walk cannot find: the workflow that defines the jobs, the steps' own scripts, the bun test preload,
 * the pins and timings the steps read, the build's inputs, and one stand-in
 * for each content directory the packed plugin and the evals read. Each entry
 * is checked to exist, so a rename cannot leave it checking nothing.
 */
const HOST_CONTRACT_RUNTIME_INPUTS: readonly string[] = [
  '.github/workflows/main.yaml',
  'scripts/host-contract-guard.ts',
  'scripts/build-pi-package-agents.ts',
  'scripts/opencode-host-pins.json',
  'scripts/host-locks/opencode-v2/package.json',
  'scripts/host-locks/opencode-v2/package-lock.json',
  'scripts/dispatch-release-notes.sh',
  'scripts/validate-release-target.sh',
  'tests/setup.ts',
  'tests/fixtures/mock-gh.sh',
  'tests/integration/host-contract-timings.json',
  'package.json',
  'bun.lock',
  'tsconfig.json',
  'bunfig.toml',
  'skills/using-systematic/SKILL.md',
  'skills/ce-review/scripts/validate-review.mjs',
  'agents/research/learnings-researcher.md',
  'evals/cases/opencode/bootstrap-loading.json',
]

/** Roots of the import walk that no integration test imports. */
const HOST_CONTRACT_EXTRA_ROOTS: readonly string[] = [
  'tests/setup.ts',
  'scripts/build-pi-package-agents.ts',
  'scripts/host-contract-guard.ts',
]

function resolveLocalImport(from: string, specifier: string): string {
  const base = path.posix.join(path.posix.dirname(from), specifier)
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    `${base}.ts`,
    `${base}/index.ts`,
  ]
  const found = candidates.find((candidate) => {
    const absolute = path.join(REPO_ROOT, candidate)
    return fs.existsSync(absolute) && fs.statSync(absolute).isFile()
  })
  if (found === undefined) {
    throw new Error(`cannot resolve import '${specifier}' from ${from}`)
  }
  return found
}

/**
 * Every in-repo file the host jobs reach: the integration files of every
 * profile, the walk's extra roots, their transitive local imports, and the
 * non-import runtime inputs. Bare specifiers are packages, covered by
 * package.json and bun.lock.
 */
function hostContractDependencyClosure(): readonly string[] {
  const transpiler = new Bun.Transpiler({ loader: 'ts' })
  const seen = new Set<string>()
  const queue = [
    ...Object.values(PROFILE_SUITE_FILES).flat(),
    ...HOST_CONTRACT_EXTRA_ROOTS,
  ]
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue
    seen.add(file)
    if (!/\.(ts|tsx|js|mjs)$/.test(file)) continue
    const source = fs
      .readFileSync(path.join(REPO_ROOT, file), 'utf8')
      .replace(/^#!.*/, '')
    for (const { path: specifier } of transpiler.scanImports(source)) {
      if (specifier.startsWith('.'))
        queue.push(resolveLocalImport(file, specifier))
    }
  }
  for (const input of HOST_CONTRACT_RUNTIME_INPUTS) seen.add(input)
  return [...seen].sort()
}

describe('host-contract workflow structural invariants', () => {
  test('main.yaml has no publish job that could depend on host-contract', () => {
    const workflow = readWorkflow()
    const jobs = asRecord(workflow.jobs, 'jobs')

    expect(jobs).not.toHaveProperty('legacy-release')
  })

  describe('the gate job', () => {
    test('exposes the verdict as a job output and has no job-level `if:`', () => {
      const gate = getJob('host-contract-gate')
      const outputs = asRecord(gate.outputs, 'gate outputs')

      expect(outputs.run).toBe(`${expr('steps.gate.outputs.run')}`)
      expect(gate).not.toHaveProperty('if')
    })

    describe('the paths filter', () => {
      const closure = hostContractDependencyClosure()

      test('is a non-empty list of globs under a single host-contract key', () => {
        const globs = hostContractFilterGlobs()

        expect(globs.length).toBeGreaterThan(0)
        expect(globs.every((glob) => glob.length > 0)).toBe(true)
      })

      test('the closure it is checked against reaches every kind of code the host jobs run', () => {
        // A parser that silently found nothing would make the coverage check
        // below pass for the wrong reason.
        for (const prefix of [
          'tests/integration/',
          'tests/helpers/',
          'scripts/',
          'src/',
        ]) {
          expect(
            closure.some((file) => file.startsWith(prefix)),
            prefix,
          ).toBe(true)
        }
        for (const profileFiles of Object.values(PROFILE_SUITE_FILES)) {
          for (const file of profileFiles) expect(closure).toContain(file)
        }
      })

      test('matches every file the host jobs run, import, or read at runtime', () => {
        expect(uncoveredByFilter(closure, hostContractFilterGlobs())).toEqual(
          [],
        )
      })

      test('every non-import input it is checked against exists', () => {
        for (const file of HOST_CONTRACT_RUNTIME_INPUTS) {
          expect(fs.existsSync(path.join(REPO_ROOT, file)), file).toBe(true)
        }
      })

      test('matches the workflow file that defines the host jobs', () => {
        expect(
          filterMatches(
            hostContractFilterGlobs(),
            '.github/workflows/main.yaml',
          ),
        ).toBe(true)
      })

      test.each([
        'tests/unit/renovate-workflow.test.ts',
        '.github/renovate.json5',
        '.github/workflows/connect.yaml',
        'docs/solutions/example.md',
      ])('does not match %s, which the host jobs never touch', (file) => {
        expect(filterMatches(hostContractFilterGlobs(), file)).toBe(false)
      })

      test('the coverage check notices the removal of each entry the closure needs', () => {
        const globs = hostContractFilterGlobs()
        // Every entry must be load-bearing: dropping any one leaves a file
        // of the closure unmatched, so a stale entry cannot linger.
        for (const glob of globs) {
          const without = globs.filter((candidate) => candidate !== glob)
          expect(
            uncoveredByFilter(closure, without).length,
            `removing ${glob}`,
          ).toBeGreaterThan(0)
        }
      })

      test('a broad entry fails the unrelated-path check (the old filter shape)', () => {
        const globs = [...hostContractFilterGlobs(), '.github/**', 'tests/**']

        expect(filterMatches(globs, '.github/renovate.json5')).toBe(true)
        expect(
          filterMatches(globs, 'tests/unit/renovate-workflow.test.ts'),
        ).toBe(true)
      })
    })
  })

  describe('the shard jobs', () => {
    function matrixShards(): readonly unknown[] {
      const strategy = asRecord(
        getJob('host-contract-shard').strategy,
        'strategy',
      )
      const matrix = asRecord(strategy.matrix, 'matrix')
      return asArray(matrix.shard, 'matrix.shard')
    }

    function suiteRun(): string {
      const step = findStep(
        jobSteps('host-contract-shard'),
        'Run host contract suite',
      )
      return String(step.run ?? '')
    }

    test('run after the gate and only when it says the suite is required', () => {
      const shard = getJob('host-contract-shard')

      expect(shard.needs).toBe('host-contract-gate')
      expect(bareExpression(shard.if)).toBe(
        "needs.host-contract-gate.outputs.run == 'true'",
      )
    })

    test('form a four-way matrix that keeps running when one shard fails', () => {
      const shard = getJob('host-contract-shard')
      const strategy = asRecord(shard.strategy, 'strategy')

      expect(matrixShards()).toEqual([1, 2, 3, 4])
      expect(strategy['fail-fast']).toBe(false)
      expect(shard.name).toBe(
        `Host Contract v2 shard ${expr('matrix.shard')}/4`,
      )
    })

    test('the shard count in --shard matches the matrix', () => {
      const match = /--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(suiteRun())

      expect(match?.[1]).toBeDefined()
      expect(Number(match?.[1])).toBe(matrixShards().length)
    })

    test('the suite step targets the v2 host, requires it, and keeps the id the other steps rely on', () => {
      const step = findStep(
        jobSteps('host-contract-shard'),
        'Run host contract suite',
      )
      const env = asRecord(step.env, 'Run host contract suite env')

      expect(env.SYSTEMATIC_OPENCODE_HOST).toBe('v2')
      expect(env.SYSTEMATIC_OPENCODE_V2_BIN).toBe(
        expr('steps.opencode.outputs.bin'),
      )
      expect(env.SYSTEMATIC_REQUIRE_OPENCODE_V2).toBe('1')
      expect(env).not.toHaveProperty('SYSTEMATIC_REQUIRE_OPENCODE')
      expect(step.id).toBe('suite')
    })

    test('the suite runs its shard of the v2 profile against the committed timings and writes per-shard reports', () => {
      const run = suiteRun()

      expect(run).toContain('set -o pipefail')
      expect(run).toContain(
        'bun scripts/host-contract-guard.ts files --profile v2',
      )
      expect(run).toContain(`bun test "${shVar('file_list[@]')}"`)
      expect(run).not.toContain('bun test tests/integration')
      expect(run).toContain(`--shard=${expr('matrix.shard')}/4`)
      expect(run).toContain(`--timings=${TIMINGS_PATH}`)
      expect(run).toContain('--reporter=junit')
      expect(run).toContain(
        `--reporter-outfile=host-contract-v2-junit-${expr('matrix.shard')}.xml`,
      )
      expect(run).toContain(
        `tee host-contract-v2-log-${expr('matrix.shard')}.txt`,
      )
    })

    test('reads the file list in its own command, so a failed listing stops the step before any test runs', () => {
      const run = suiteRun()
      const listing = run.indexOf('files="$(bun scripts/host-contract-guard.ts')
      const testRun = run.indexOf('bun test')

      expect(listing).toBeGreaterThan(-1)
      expect(listing).toBeLessThan(testRun)
      expect(run).not.toMatch(/bun test[^\n]*\$\(/)
    })

    describe('the v2 CLI install', () => {
      const INSTALL_STEP = 'Install the OpenCode v2 CLI at its pin'

      function installRun(): string {
        return String(
          findStep(jobSteps('host-contract-shard'), INSTALL_STEP).run ?? '',
        )
      }

      test('runs before the suite and exposes the binary path to it', () => {
        const names = jobSteps('host-contract-shard').map((step) =>
          String(asRecord(step, 'step').name ?? ''),
        )
        const install = findStep(jobSteps('host-contract-shard'), INSTALL_STEP)

        expect(names.indexOf(INSTALL_STEP)).toBeGreaterThan(-1)
        expect(names.indexOf(INSTALL_STEP)).toBeLessThan(
          names.indexOf('Run host contract suite'),
        )
        expect(install.id).toBe('opencode')
        expect(installRun()).toContain('echo "bin=$bin" >> "$GITHUB_OUTPUT"')
      })

      test('installs from the committed lock with `npm ci --ignore-scripts`, never globally and never by package spec', () => {
        const run = installRun()

        expect(run).toContain("jq -r '.v2' scripts/opencode-host-pins.json")
        expect(run).toContain(
          'npm ci --prefix "scripts/host-locks/opencode-v2" --ignore-scripts',
        )
        expect(run).not.toMatch(/npm (install|i|add)\b/)
        expect(run).not.toContain('@opencode/cli@')
        expect(run).not.toMatch(/npm \w+ (-g|--global)/)
        expect(run).not.toContain('bunx')
        expect(run).not.toContain('npx')
      })

      // The CLI's postinstall falls back to a fresh `npm install` of its platform
      // package, outside the lock, and runs the result. Running no script keeps
      // every executed byte tied to the lock's integrity hashes.
      test('never lets the package postinstall run: no script-allowing flag, no version-gated flags', () => {
        const run = installRun()

        expect(run).not.toContain('--dangerously-allow-all-scripts')
        expect(run).not.toContain('npm --version')
      })

      test('runs the platform binary from the locked package, not the launcher in .bin', () => {
        const run = installRun()

        expect(run).toContain(
          '"$PWD/scripts/host-locks/opencode-v2/node_modules/@opencode/cli-${platform}/bin/opencode"',
        )
        expect(run).not.toContain('.bin/opencode')
        expect(run).not.toContain('opencode.exe')
      })

      test('fails with the CLI output when --version fails or differs from the pin', () => {
        const run = installRun()

        expect(run).toContain('"$bin" --version 2>&1')
        expect(run).toContain('--version failed: $reported')
        expect(run).toContain(`"$reported" != "opencode v${shVar('pin')}"`)
        expect(run).toContain('exit 1')
      })
    })

    test('builds before running the suite', () => {
      const names = jobSteps('host-contract-shard').map((step) =>
        String(asRecord(step, 'step').name ?? ''),
      )

      expect(names.indexOf('Build')).toBeGreaterThan(-1)
      expect(names.indexOf('Build')).toBeLessThan(
        names.indexOf('Run host contract suite'),
      )
    })

    test('has a timeout well under the old whole-suite ceiling', () => {
      const timeout = getJob('host-contract-shard')['timeout-minutes']

      expect(typeof timeout).toBe('number')
      expect(timeout as number).toBeLessThanOrEqual(20)
    })

    test('uploads its reports whenever the run was not cancelled, and fails loudly when they are missing', () => {
      const upload = findStep(
        jobSteps('host-contract-shard'),
        'Upload shard results',
      )
      const withBlock = asRecord(upload.with, 'upload with')

      expect(bareExpression(upload.if)).toBe('!cancelled()')
      expect(withBlock.name).toBe(
        `host-contract-v2-shard-${expr('matrix.shard')}`,
      )
      expect(String(withBlock.path)).toContain(
        `host-contract-v2-junit-${expr('matrix.shard')}.xml`,
      )
      expect(String(withBlock.path)).toContain(
        `host-contract-v2-log-${expr('matrix.shard')}.txt`,
      )
      expect(withBlock['if-no-files-found']).toBe('error')
    })

    test('the committed timings file exists, parses, and names only real test files', () => {
      const timingsFile = path.join(REPO_ROOT, TIMINGS_PATH)
      const parsed: unknown = JSON.parse(fs.readFileSync(timingsFile, 'utf8'))
      const timings = asRecord(parsed, 'timings')
      const files = asRecord(timings.files, 'timings.files')

      expect(timings.version).toBe(1)
      expect(Object.keys(files).length).toBeGreaterThan(0)
      for (const [file, ms] of Object.entries(files)) {
        expect(fs.existsSync(path.join(REPO_ROOT, file)), file).toBe(true)
        expect(typeof ms, file).toBe('number')
      }
    })
  })

  describe('the v1 jobs', () => {
    const PROFILES = [
      {
        id: 'host-contract-v1-floor',
        profile: 'v1-floor',
        line: 'floor',
        pinKey: 'v1Floor',
        versionStep: 'Report the OpenCode v1 floor version',
        artifact: 'host-contract-v1-floor-results',
      },
      {
        id: 'host-contract-v1-current',
        profile: 'v1-current',
        line: 'current',
        pinKey: 'v1',
        versionStep: 'Report the OpenCode v1 current version',
        artifact: 'host-contract-v1-current-results',
      },
    ]

    function suiteRun(id: string): string {
      return String(findStep(jobSteps(id), 'Run host contract suite').run ?? '')
    }

    test.each(PROFILES)(
      '$id runs after the gate, only when it says the suite is required, and is not sharded',
      ({ id }) => {
        const job = getJob(id)

        expect(job.needs).toBe('host-contract-gate')
        expect(bareExpression(job.if)).toBe(
          "needs.host-contract-gate.outputs.run == 'true'",
        )
        expect(job).not.toHaveProperty('strategy')
        expect(suiteRun(id)).not.toContain('--shard')
        expect(suiteRun(id)).not.toContain('--timings')
      },
    )

    test.each(PROFILES)(
      '$id targets the v1 host line it is named for and requires v1',
      ({ id, line }) => {
        const step = findStep(jobSteps(id), 'Run host contract suite')
        const env = asRecord(step.env, 'suite env')

        expect(env.SYSTEMATIC_OPENCODE_HOST).toBe('v1')
        expect(env.SYSTEMATIC_OPENCODE_V1_LINE).toBe(line)
        expect(env.SYSTEMATIC_REQUIRE_OPENCODE_V1).toBe('1')
        expect(env).not.toHaveProperty('SYSTEMATIC_OPENCODE_V2_BIN')
        expect(step.id).toBe('suite')
      },
    )

    test.each(PROFILES)(
      '$id runs its own profile file list and writes reports named for the profile',
      ({ id, profile }) => {
        const run = suiteRun(id)

        expect(run).toContain('set -o pipefail')
        expect(run).toContain(
          `bun scripts/host-contract-guard.ts files --profile ${profile}`,
        )
        expect(run).toContain(`bun test "${shVar('file_list[@]')}"`)
        expect(run).toContain(
          `--reporter-outfile=host-contract-${profile}-junit.xml`,
        )
        expect(run).toContain(`tee host-contract-${profile}-log.txt`)
      },
    )

    test.each(PROFILES)(
      '$id reports the version from the pin file before the suite, and fails when it differs',
      ({ id, pinKey, versionStep }) => {
        const names = jobSteps(id).map((step) =>
          String(asRecord(step, 'step').name ?? ''),
        )
        const run = String(findStep(jobSteps(id), versionStep).run ?? '')

        expect(names.indexOf(versionStep)).toBeGreaterThan(-1)
        expect(names.indexOf(versionStep)).toBeLessThan(
          names.indexOf('Run host contract suite'),
        )
        expect(run).toContain(
          `jq -r '.${pinKey}' scripts/opencode-host-pins.json`,
        )
        expect(run).toContain(`bunx "opencode-ai@${shVar('pin')}" --version`)
        expect(run).toContain('GITHUB_STEP_SUMMARY')
        expect(run).toContain('exit 1')
      },
    )

    test.each(PROFILES)(
      '$id uploads its reports under its own artifact name and fails when they are missing',
      ({ id, profile, artifact }) => {
        const upload = findStep(
          jobSteps(id),
          `Upload ${profile.replace('-', ' ')} results`,
        )
        const withBlock = asRecord(upload.with, 'upload with')

        expect(bareExpression(upload.if)).toBe('!cancelled()')
        expect(withBlock.name).toBe(artifact)
        expect(String(withBlock.path)).toContain(
          `host-contract-${profile}-junit.xml`,
        )
        expect(String(withBlock.path)).toContain(
          `host-contract-${profile}-log.txt`,
        )
        expect(withBlock['if-no-files-found']).toBe('error')
      },
    )

    test('every host job uploads under a different artifact name, none of which the v2 pattern also matches', () => {
      const shardName = String(
        asRecord(
          findStep(jobSteps('host-contract-shard'), 'Upload shard results')
            .with,
          'upload with',
        ).name,
      )
      const names = [
        shardName.replace(expr('matrix.shard'), '1'),
        ...PROFILES.map((entry) => entry.artifact),
      ]

      expect(new Set(names).size).toBe(names.length)
      for (const entry of PROFILES) {
        expect(entry.artifact.startsWith(SHARD_ARTIFACT_PREFIX)).toBe(false)
      }
    })

    test('the v1 jobs have a timeout well under the old whole-suite ceiling', () => {
      for (const { id } of PROFILES) {
        const timeout = getJob(id)['timeout-minutes']
        expect(typeof timeout).toBe('number')
        expect(timeout as number).toBeLessThanOrEqual(20)
      }
    })

    test('no v1 job installs the v2 CLI, and the shard job does not launch it through bunx', () => {
      for (const { id } of PROFILES) {
        expect(JSON.stringify(getJob(id))).not.toContain('@opencode/cli')
      }
    })
  })

  describe('the aggregator job', () => {
    const VERDICT_STEP = 'Decide whether the suite was required'
    const JOB_STEPS = [
      {
        step: 'Require the v2 shards to have succeeded',
        variable: 'V2_SHARDS_RESULT',
        job: 'host-contract-shard',
      },
      {
        step: 'Require the v1 floor job to have succeeded',
        variable: 'V1_FLOOR_RESULT',
        job: 'host-contract-v1-floor',
      },
      {
        step: 'Require the v1 current job to have succeeded',
        variable: 'V1_CURRENT_RESULT',
        job: 'host-contract-v1-current',
      },
    ]
    const GUARD_STEPS = [
      { step: 'Guard v2 skipped tests and pass floor', profile: 'v2' },
      {
        step: 'Guard v1 floor skipped tests and pass floor',
        profile: 'v1-floor',
      },
      {
        step: 'Guard v1 current skipped tests and pass floor',
        profile: 'v1-current',
      },
    ]

    function v2GuardStep(): string {
      const entry = GUARD_STEPS.find((candidate) => candidate.profile === 'v2')
      if (entry === undefined) throw new Error('missing v2 guard step')
      return entry.step
    }

    function neededJobs(): readonly unknown[] {
      return asArray(getJob('host-contract').needs, 'aggregator needs')
    }

    test('is the required check: it needs the gate and every host job and always runs', () => {
      const aggregator = getJob('host-contract')

      expect(aggregator.name).toBe('Host Contract')
      expect(neededJobs()).toEqual([
        'host-contract-gate',
        'host-contract-shard',
        'host-contract-v1-floor',
        'host-contract-v1-current',
      ])
      expect(bareExpression(aggregator.if)).toBe('always()')
    })

    test('needs every job whose id starts with host-contract-, so a new host job cannot be left out', () => {
      const jobs = asRecord(readWorkflow().jobs, 'jobs')
      const hostJobs = Object.keys(jobs).filter((id) =>
        id.startsWith(HOST_JOB_PREFIX),
      )

      expect(hostJobs.length).toBeGreaterThan(1)
      expect([...neededJobs()].sort()).toEqual([...hostJobs].sort())
    })

    test('the needs check notices a host job that is missing from needs', () => {
      const jobs = asRecord(readWorkflow().jobs, 'jobs')
      const withNewJob = [...Object.keys(jobs), 'host-contract-v3-extra']
      const hostJobs = withNewJob.filter((id) => id.startsWith(HOST_JOB_PREFIX))

      expect([...neededJobs()].sort()).not.toEqual([...hostJobs].sort())
    })

    test('the needs check notices a v1 job dropped from needs', () => {
      for (const dropped of V1_JOBS) {
        const without = neededJobs().filter((id) => id !== dropped)
        const jobs = asRecord(readWorkflow().jobs, 'jobs')
        const hostJobs = Object.keys(jobs).filter((id) =>
          id.startsWith(HOST_JOB_PREFIX),
        )

        expect([...without].sort()).not.toEqual([...hostJobs].sort())
      }
    })

    test('reads the gate and each job result through env, never by interpolating them into a script', () => {
      const steps = jobSteps('host-contract')
      const verdict = findStep(steps, VERDICT_STEP)

      expect(asRecord(verdict.env, 'verdict env')).toMatchObject({
        GATE_RESULT: `${expr('needs.host-contract-gate.result')}`,
        GATE_RUN: `${expr('needs.host-contract-gate.outputs.run')}`,
      })
      for (const { step, variable, job } of JOB_STEPS) {
        expect(
          asRecord(findStep(steps, step).env, `${step} env`),
        ).toMatchObject({
          [variable]: `${expr(`needs.${job}.result`)}`,
          SUITE_REQUIRED: `${expr('steps.verdict.outputs.run')}`,
        })
      }
      for (const step of steps) {
        const run = String(asRecord(step, 'step').run ?? '')
        expect(run, String(asRecord(step, 'step').name)).not.toContain('${{')
      }
    })

    test('has no leftover single-variable shard verdict', () => {
      expect(JSON.stringify(getJob('host-contract'))).not.toContain(
        'SHARD_RESULT',
      )
    })

    describe.each(JOB_STEPS)('$step', ({ step }) => {
      test('runs whatever happened before it', () => {
        expect(
          bareExpression(findStep(jobSteps('host-contract'), step).if),
        ).toBe('always()')
      })
    })

    test('downloads the v2 shard artifacts into one directory, and each v1 job into its own', () => {
      const steps = jobSteps('host-contract')
      const v2 = asRecord(
        findStep(steps, 'Download v2 shard results').with,
        'download with',
      )
      const floor = asRecord(
        findStep(steps, 'Download v1 floor results').with,
        'download with',
      )
      const current = asRecord(
        findStep(steps, 'Download v1 current results').with,
        'download with',
      )

      expect(
        String(findStep(steps, 'Download v2 shard results').uses),
      ).toStartWith('actions/download-artifact@')
      expect(v2.pattern).toBe(`${SHARD_ARTIFACT_PREFIX}*`)
      expect(v2['merge-multiple']).toBe(true)
      expect(floor.name).toBe('host-contract-v1-floor-results')
      expect(current.name).toBe('host-contract-v1-current-results')
      expect(floor).not.toHaveProperty('merge-multiple')
      expect(current).not.toHaveProperty('merge-multiple')
      const paths = [v2.path, floor.path, current.path]
      expect(new Set(paths).size).toBe(3)
    })

    test.each(GUARD_STEPS)(
      '$step judges its own profile from its own directory',
      ({ step, profile }) => {
        const run = String(findStep(jobSteps('host-contract'), step).run ?? '')

        expect(run).toContain(
          `bun scripts/host-contract-guard.ts --profile ${profile}`,
        )
        expect(run).not.toContain('cat <<')
        for (const other of ['v2', 'v1-floor', 'v1-current']) {
          if (other === profile) continue
          expect(run).not.toContain(`host-contract-results/${other}/`)
        }
        expect(run).toContain(`host-contract-results/${profile}/`)
      },
    )

    test('the v2 guard reads all four shard report pairs, matching the matrix', () => {
      const run = String(
        findStep(jobSteps('host-contract'), v2GuardStep()).run ?? '',
      )
      const matrix = asRecord(
        asRecord(getJob('host-contract-shard').strategy, 'strategy').matrix,
        'matrix',
      )

      for (const shard of [1, 2, 3, 4]) {
        expect(run).toContain(`host-contract-v2-junit-${shard}.xml`)
        expect(run).toContain(`host-contract-v2-log-${shard}.txt`)
      }
      expect(run.match(/host-contract-v2-junit-\d\.xml/g)).toHaveLength(
        asArray(matrix.shard, 'matrix.shard').length,
      )
      expect(run.match(/host-contract-v2-log-\d\.txt/g)).toHaveLength(4)
    })

    test('each v1 guard reads exactly one report pair, named like its job uploads it', () => {
      for (const profile of ['v1-floor', 'v1-current']) {
        const stepName = GUARD_STEPS.find((entry) => entry.profile === profile)
        if (stepName === undefined) throw new Error('missing guard step')
        const run = String(
          findStep(jobSteps('host-contract'), stepName.step).run ?? '',
        )

        expect(run.match(/-junit\.xml/g)).toHaveLength(1)
        expect(run.match(/-log\.txt/g)).toHaveLength(1)
        expect(run).toContain(`host-contract-${profile}-junit.xml`)
        expect(run).toContain(`host-contract-${profile}-log.txt`)
      }
    })

    test('the download and guard steps run after a job failure but not after cancellation or a skipped suite', () => {
      const steps = jobSteps('host-contract')
      const names = [
        'Download v2 shard results',
        'Download v1 floor results',
        'Download v1 current results',
        ...GUARD_STEPS.map((entry) => entry.step),
      ]
      for (const name of names) {
        expect(bareExpression(findStep(steps, name).if), name).toBe(
          "!cancelled() && steps.verdict.outputs.run == 'true'",
        )
      }
    })
  })

  describe('guard condition properties (mechanically pinned, proven bidirectionally)', () => {
    function realCondition(): string {
      const guardStep = findStep(
        jobSteps('host-contract'),
        'Guard v2 skipped tests and pass floor',
      )
      return bareExpression(guardStep.if)
    }

    test('(a) the real condition contains a status check function', () => {
      expect(
        analyzeGuardCondition(realCondition()).hasStatusCheckFunction,
      ).toBe(true)
    })

    test('(a) bidirectional: a condition with no status check function fails this property (the exact bug that shipped)', () => {
      const mutated = realCondition().replace('!cancelled() && ', '')
      expect(mutated).not.toContain('cancelled()')
      expect(analyzeGuardCondition(mutated).hasStatusCheckFunction).toBe(false)
    })

    test('(b) the real condition still requires the suite to have been required', () => {
      expect(analyzeGuardCondition(realCondition()).requiresSuiteRun).toBe(true)
    })

    test('(b) bidirectional: a condition without it fails this property (a skipped suite would no longer skip this step)', () => {
      const mutated = realCondition().replace(
        " && steps.verdict.outputs.run == 'true'",
        '',
      )
      expect(mutated).not.toContain('steps.verdict.outputs.run')
      expect(analyzeGuardCondition(mutated).requiresSuiteRun).toBe(false)
    })

    test('(c) the real condition does not use a bare always()', () => {
      expect(analyzeGuardCondition(realCondition()).usesBareAlways).toBe(false)
    })

    test('(c) bidirectional: a condition using always() instead of !cancelled() fails this property (it would also run during cancellation)', () => {
      const mutated = realCondition().replace('!cancelled()', 'always()')
      expect(analyzeGuardCondition(mutated).usesBareAlways).toBe(true)
      // A bare always() is still a status check function, so it passes
      // property (a): (c) catches something (a) alone cannot.
      expect(analyzeGuardCondition(mutated).hasStatusCheckFunction).toBe(true)
    })
  })
})
