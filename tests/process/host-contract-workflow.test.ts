import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  asRecord,
  bareExpression,
  findStep,
  getJob,
  jobSteps,
  REPO_ROOT,
  V1_JOBS,
} from '../helpers/host-contract-workflow-shared.js'

interface ScriptResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly outputs: Record<string, string>
}

/**
 * Runs a workflow step's `run:` script the way the runner does (`bash -e`)
 * with the given environment and a fresh `GITHUB_OUTPUT` file, and reads the
 * outputs it wrote. Runs the real script from the workflow, so a change to it
 * is what these tests judge.
 */
function runStepScript(
  jobId: string,
  stepName: string,
  env: Record<string, string>,
  cwd?: string,
): ScriptResult {
  const step = findStep(jobSteps(jobId), stepName)
  const script = String(step.run ?? '')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-contract-step-'))
  const outputFile = path.join(dir, 'github-output')
  fs.writeFileSync(outputFile, '')
  try {
    const result = Bun.spawnSync(['bash', '-e', '-c', script], {
      env: { PATH: process.env.PATH ?? '', ...env, GITHUB_OUTPUT: outputFile },
      stdout: 'pipe',
      stderr: 'pipe',
      ...(cwd === undefined ? {} : { cwd }),
    })
    const outputs: Record<string, string> = {}
    for (const line of fs.readFileSync(outputFile, 'utf8').split('\n')) {
      const eq = line.indexOf('=')
      if (eq > 0) outputs[line.slice(0, eq)] = line.slice(eq + 1)
    }
    return {
      exitCode: result.exitCode ?? -1,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      outputs,
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('host-contract workflow structural invariants', () => {
  describe('the gate job', () => {
    const GATE_STEP = 'Determine whether to run the host contract suite'

    test.each(['push', 'workflow_dispatch', 'schedule'])(
      'a %s event does not run the suite',
      (eventName) => {
        const result = runStepScript('host-contract-gate', GATE_STEP, {
          EVENT_NAME: eventName,
          FILTER_RESULT: '',
        })

        expect(result.exitCode).toBe(0)
        expect(result.outputs.run).toBe('false')
      },
    )

    test.each([
      { filter: 'true', run: 'true' },
      { filter: 'false', run: 'false' },
    ])(
      'a pull request whose filter said $filter runs the suite: $run',
      ({ filter, run }) => {
        const result = runStepScript('host-contract-gate', GATE_STEP, {
          EVENT_NAME: 'pull_request',
          FILTER_RESULT: filter,
        })

        expect(result.exitCode).toBe(0)
        expect(result.outputs.run).toBe(run)
      },
    )

    test.each(['', 'maybe', 'TRUE', 'null'])(
      'a pull request whose filter said %j fails closed',
      (filter) => {
        const result = runStepScript('host-contract-gate', GATE_STEP, {
          EVENT_NAME: 'pull_request',
          FILTER_RESULT: filter,
        })

        expect(result.exitCode).not.toBe(0)
        expect(result.outputs).not.toHaveProperty('run')
        expect(result.stdout).toContain(
          'paths-filter returned an unexpected value',
        )
      },
    )
  })

  describe('the shard jobs', () => {
    describe('the v2 CLI install', () => {
      const INSTALL_STEP = 'Install the OpenCode v2 CLI at its pin'

      describe('the step script run against a fake npm and CLI', () => {
        const LOCK_DIR = 'scripts/host-locks/opencode-v2'
        /** Every platform the step maps, so the fake works on any dev host. */
        const FAKE_PLATFORMS = [
          'linux-x64',
          'linux-arm64',
          'darwin-arm64',
          'darwin-x64',
        ]

        function hostPlatform(): string {
          const os = process.platform
          const arch = process.arch
          const slug = `${os}-${arch}`
          if (!FAKE_PLATFORMS.includes(slug)) {
            throw new Error(`this test host (${slug}) has no platform mapping`)
          }
          return slug
        }

        /**
         * Runs the install step in a scratch checkout. The fake `npm` records
         * every call, always leaves the launcher stub the real package ships,
         * and creates the platform binaries unless told not to.
         */
        function runInstall(options: {
          cliOutput: string
          cliExit: number
          skipBinary?: boolean
        }) {
          const jq = Bun.which('jq')
          if (jq === null)
            throw new Error('jq must be installed to run this test')
          const dir = fs.mkdtempSync(
            path.join(os.tmpdir(), 'host-contract-npm-'),
          )
          try {
            const binDir = path.join(dir, 'bin')
            fs.mkdirSync(binDir)
            const cwd = fs.realpathSync(dir)
            fs.mkdirSync(path.join(cwd, 'scripts'), { recursive: true })
            fs.copyFileSync(
              path.join(REPO_ROOT, 'scripts/opencode-host-pins.json'),
              path.join(cwd, 'scripts/opencode-host-pins.json'),
            )
            const template = path.join(dir, 'cli-template')
            fs.writeFileSync(
              template,
              `#!/bin/bash\necho "${options.cliOutput}"\nexit ${options.cliExit}\n`,
            )
            const npmLog = path.join(dir, 'npm-calls')
            const fakeNpm = [
              '#!/bin/bash',
              'echo "$@" >> "$FAKE_NPM_LOG"',
              `scope="$PWD/${LOCK_DIR}/node_modules/@opencode"`,
              'mkdir -p "$scope/cli/bin"',
              'printf \'#!/bin/bash\\necho postinstall was not run >&2\\nexit 1\\n\' > "$scope/cli/bin/opencode.exe"',
              'chmod +x "$scope/cli/bin/opencode.exe"',
              'if [[ -z "$FAKE_NPM_SKIP_BINARY" ]]; then',
              `  for slug in ${FAKE_PLATFORMS.join(' ')}; do`,
              '    mkdir -p "$scope/cli-$slug/bin"',
              '    cp "$FAKE_CLI_TEMPLATE" "$scope/cli-$slug/bin/opencode"',
              '    chmod +x "$scope/cli-$slug/bin/opencode"',
              '  done',
              'fi',
            ].join('\n')
            fs.writeFileSync(path.join(binDir, 'npm'), fakeNpm, {
              mode: 0o755,
            })
            const result = runStepScript(
              'host-contract-shard',
              INSTALL_STEP,
              {
                RUNNER_TEMP: dir,
                FAKE_CLI_TEMPLATE: template,
                FAKE_NPM_LOG: npmLog,
                ...(options.skipBinary ? { FAKE_NPM_SKIP_BINARY: '1' } : {}),
                PATH: `${binDir}:${path.dirname(jq)}:/usr/bin:/bin`,
              },
              cwd,
            )
            const calls = fs.existsSync(npmLog)
              ? fs.readFileSync(npmLog, 'utf8').trim().split('\n')
              : []
            return {
              result,
              calls,
              binary: path.join(
                cwd,
                LOCK_DIR,
                `node_modules/@opencode/cli-${hostPlatform()}/bin/opencode`,
              ),
            }
          } finally {
            fs.rmSync(dir, { recursive: true, force: true })
          }
        }

        const pin = String(
          asRecord(
            JSON.parse(
              fs.readFileSync(
                path.join(REPO_ROOT, 'scripts/opencode-host-pins.json'),
                'utf8',
              ),
            ),
            'pins',
          ).v2,
        )

        test('publishes the locked platform binary and makes one script-less `npm ci` call', () => {
          const ok = runInstall({ cliOutput: `opencode v${pin}`, cliExit: 0 })

          expect(ok.result.exitCode).toBe(0)
          expect(ok.result.outputs.bin).toBe(ok.binary)
          expect(ok.calls).toEqual([
            `ci --prefix ${LOCK_DIR} --ignore-scripts --no-audit --no-fund`,
          ])
        })

        test('fails, with no other install and no bin output, when npm ci installs no platform binary', () => {
          const missing = runInstall({
            cliOutput: `opencode v${pin}`,
            cliExit: 0,
            skipBinary: true,
          })

          expect(missing.result.exitCode).not.toBe(0)
          expect(missing.result.outputs.bin).toBeUndefined()
          expect(missing.result.stdout).toContain('::error::')
          expect(missing.result.stdout).toContain('installed no executable')
          expect(missing.result.stdout).toContain('@opencode/cli-')
          // It stops on the missing binary; it never reaches the version check.
          expect(missing.result.stdout).not.toContain('--version')
          expect(missing.calls).toHaveLength(1)
          expect(missing.calls[0]).toMatch(/^ci /)
        })

        test('fails when the CLI reports another version', () => {
          const wrong = runInstall({ cliOutput: 'opencode v0.0.0', cliExit: 0 })

          expect(wrong.result.exitCode).not.toBe(0)
          expect(wrong.result.outputs.bin).toBeUndefined()
          expect(wrong.result.stdout).toContain('opencode v0.0.0')
        })

        test('fails with the CLI output when --version exits non-zero', () => {
          const broken = runInstall({
            cliOutput: 'placeholder failure text',
            cliExit: 3,
          })

          expect(broken.result.exitCode).not.toBe(0)
          expect(broken.result.outputs.bin).toBeUndefined()
          expect(broken.result.stdout).toContain('placeholder failure text')
        })
      })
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

    function jobStepEnv(
      stepName: string,
      required: string,
      variable: string,
      result: string,
    ): ScriptResult {
      return runStepScript('host-contract', stepName, {
        SUITE_REQUIRED: required,
        [variable]: result,
      })
    }

    test.each([
      { gate: 'failure', run: 'true' },
      { gate: 'skipped', run: 'false' },
      { gate: 'cancelled', run: '' },
    ])('a gate that ended $gate fails the check', ({ gate, run }) => {
      const result = runStepScript('host-contract', VERDICT_STEP, {
        GATE_RESULT: gate,
        GATE_RUN: run,
      })

      expect(result.exitCode).not.toBe(0)
    })

    test('a gate that decided to skip the suite passes without requiring anything else', () => {
      const result = runStepScript('host-contract', VERDICT_STEP, {
        GATE_RESULT: 'success',
        GATE_RUN: 'false',
      })

      expect(result.exitCode).toBe(0)
      expect(result.outputs.run).toBe('false')
    })

    test('a gate that decided to run the suite hands on to the job checks', () => {
      const result = runStepScript('host-contract', VERDICT_STEP, {
        GATE_RESULT: 'success',
        GATE_RUN: 'true',
      })

      expect(result.exitCode).toBe(0)
      expect(result.outputs.run).toBe('true')
    })

    test.each(['', 'yes', 'TRUE'])(
      'a successful gate with the verdict %j fails closed',
      (run) => {
        const result = runStepScript('host-contract', VERDICT_STEP, {
          GATE_RESULT: 'success',
          GATE_RUN: run,
        })

        expect(result.exitCode).not.toBe(0)
      },
    )

    describe.each(JOB_STEPS)('$step', ({ step, variable }) => {
      test.each(['failure', 'skipped', 'cancelled', ''])(
        'a required job that ended %j fails the check',
        (outcome) => {
          expect(jobStepEnv(step, 'true', variable, outcome).exitCode).not.toBe(
            0,
          )
        },
      )

      test('a required job that succeeded passes', () => {
        expect(jobStepEnv(step, 'true', variable, 'success').exitCode).toBe(0)
      })

      test('a job the gate did not require reports "not required" and passes', () => {
        const result = jobStepEnv(step, 'false', variable, 'skipped')

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('not required')
      })

      test.each(['', 'yes', 'TRUE'])(
        'a verdict of %j fails closed, even for a job that succeeded',
        (required) => {
          expect(
            jobStepEnv(step, required, variable, 'success').exitCode,
          ).not.toBe(0)
        },
      )
    })

    test('a failed or cancelled v1 job turns the check red even when every v2 shard passed, and the reverse', () => {
      const results = (shards: string, floor: string, current: string) =>
        JOB_STEPS.map(({ step, variable }) => {
          const outcome: Record<string, string> = {
            V2_SHARDS_RESULT: shards,
            V1_FLOOR_RESULT: floor,
            V1_CURRENT_RESULT: current,
          }
          return jobStepEnv(step, 'true', variable, outcome[variable] ?? '')
            .exitCode
        })
      const red = (codes: readonly number[]) => codes.some((code) => code !== 0)

      expect(red(results('success', 'success', 'success'))).toBe(false)
      expect(red(results('success', 'failure', 'success'))).toBe(true)
      expect(red(results('success', 'success', 'cancelled'))).toBe(true)
      expect(red(results('failure', 'success', 'success'))).toBe(true)
      expect(red(results('success', 'skipped', 'success'))).toBe(true)
    })

    test('the path filters leave every host job skipped and the aggregator reporting "not required" on an unrelated change', () => {
      const gate = runStepScript(
        'host-contract-gate',
        'Determine whether to run the host contract suite',
        { EVENT_NAME: 'pull_request', FILTER_RESULT: 'false' },
      )
      expect(gate.outputs.run).toBe('false')

      const verdict = runStepScript('host-contract', VERDICT_STEP, {
        GATE_RESULT: 'success',
        GATE_RUN: gate.outputs.run ?? '',
      })
      expect(verdict.exitCode).toBe(0)
      expect(verdict.outputs.run).toBe('false')
      for (const { step, variable } of JOB_STEPS) {
        const result = jobStepEnv(step, 'false', variable, 'skipped')
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('not required')
      }
      for (const id of ['host-contract-shard', ...V1_JOBS]) {
        expect(bareExpression(getJob(id).if)).toBe(
          "needs.host-contract-gate.outputs.run == 'true'",
        )
      }
    })
  })
})
