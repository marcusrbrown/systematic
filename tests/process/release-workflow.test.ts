import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { findStep, runOf } from '../helpers/release-workflow-shared.js'

describe('publish job', () => {
  describe('recheck release hold step (executed)', () => {
    const HOLD_STEP = 'Recheck release hold'
    const HOLD_ERROR =
      '::error::RELEASE_HOLD is set; only a maintainer approval can publish.'
    const READ_ERROR =
      '::error::Could not read RELEASE_HOLD; refusing to publish.'

    type HoldApi =
      | { kind: 'value'; value: string }
      | { kind: 'not-found' }
      | { kind: 'error' }

    function runHold(api: HoldApi, decision: Record<string, unknown> | null) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-hold-'))
      try {
        const bin = path.join(dir, 'bin')
        const runner = path.join(dir, 'runner')
        fs.mkdirSync(bin)
        fs.mkdirSync(path.join(runner, 'decision'), { recursive: true })
        if (decision !== null) {
          fs.writeFileSync(
            path.join(runner, 'decision', 'decision.json'),
            JSON.stringify(decision),
          )
        }
        const log = path.join(dir, 'gh.log')
        fs.writeFileSync(log, '')
        writeExecutable(
          path.join(bin, 'gh'),
          [
            '#!/usr/bin/env bash',
            'echo "gh $*" >> "$STUB_LOG"',
            'echo "token=$GH_TOKEN" >> "$STUB_LOG"',
            'case "$STUB_MODE" in',
            '  value) printf \'%s\\n\' "$STUB_VALUE" ;;',
            '  not-found) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;',
            '  *) echo "gh: Internal Server Error (HTTP 500)" >&2; exit 1 ;;',
            'esac',
            '',
          ].join('\n'),
        )
        const result = spawnSync(
          'bash',
          ['-e', '-c', runOf(findStep('publish', HOLD_STEP))],
          {
            encoding: 'utf8',
            env: {
              PATH: `${bin}:${process.env.PATH ?? ''}`,
              HOME: dir,
              RUNNER_TEMP: runner,
              GH_TOKEN: 'app-token',
              REPO: 'o/r',
              STUB_LOG: log,
              STUB_MODE: api.kind,
              STUB_VALUE: api.kind === 'value' ? api.value : '',
            },
          },
        )
        return {
          status: result.status,
          text: `${result.stdout}${result.stderr}`,
          log: fs.readFileSync(log, 'utf8'),
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }

    const held: HoldApi = { kind: 'value', value: 'true' }

    test('queries the variable API with the App token', () => {
      const r = runHold(held, { approver: 'maintainer' })
      expect(r.log).toContain(
        'gh api repos/o/r/actions/variables/RELEASE_HOLD --jq .value',
      )
      expect(r.log).toContain('token=app-token')
    })

    test.each([
      ['gate', { kind: 'publish', approver: 'gate' }],
      ['an unknown approver', { kind: 'publish', approver: 'robot' }],
      ['no approver', { kind: 'publish' }],
      ['an empty approver', { kind: 'publish', approver: '' }],
      ['an empty decision', {}],
    ])(
      'a held variable with %s exits 1 with the hold error',
      (_name, decision) => {
        const r = runHold(held, decision)
        expect(r.status).toBe(1)
        expect(r.text).toContain(HOLD_ERROR)
      },
    )

    test('a held variable with a missing decision file fails closed', () => {
      expect(runHold(held, null).status).not.toBe(0)
    })

    test('a held variable lets a maintainer approval through', () => {
      expect(runHold(held, { approver: 'maintainer' }).status).toBe(0)
    })

    test('an unset variable (HTTP 404) does not hold a gate approval', () => {
      const r = runHold({ kind: 'not-found' }, { approver: 'gate' })
      expect(r.status).toBe(0)
      expect(r.text).not.toContain('::error::')
    })

    test.each(['', 'false', 'True'])(
      'a variable of %j does not hold a gate approval',
      (value) => {
        expect(
          runHold({ kind: 'value', value }, { approver: 'gate' }).status,
        ).toBe(0)
      },
    )

    test.each([
      ['gate', { approver: 'gate' }],
      ['maintainer', { approver: 'maintainer' }],
    ])(
      'any other API failure fails closed even for a %s approval',
      (_name, decision) => {
        const r = runHold({ kind: 'error' }, decision)
        expect(r.status).toBe(1)
        expect(r.text).toContain(READ_ERROR)
        expect(r.text).not.toContain(HOLD_ERROR)
      },
    )
  })
})

function writeExecutable(file: string, content: string): void {
  fs.writeFileSync(file, content, { mode: 0o755 })
}

function initGitRepo(dir: string): string {
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const run = (...args: string[]): string => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env })
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout.trim()
  }
  run('init', '-b', 'main')
  run('config', 'user.name', 'Fixture')
  run('config', 'user.email', 'fixture@example.com')
  run('config', 'commit.gpgsign', 'false')
  run('commit', '--allow-empty', '-m', 'chore: initial')
  return run('rev-parse', 'HEAD')
}

describe('render job', () => {
  describe('render script', () => {
    interface RenderRun {
      status: number | null
      output: string
      stderr: string
    }

    function runRender(renderJson: string): RenderRun {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-render-'))
      try {
        const bin = path.join(dir, 'bin')
        const repo = path.join(dir, 'repo')
        const runner = path.join(dir, 'runner')
        fs.mkdirSync(bin)
        fs.mkdirSync(repo)
        fs.mkdirSync(runner)
        initGitRepo(repo)
        // Stub bun: write the canned render.json into the --out directory.
        writeExecutable(
          path.join(bin, 'bun'),
          [
            '#!/usr/bin/env bash',
            'while [ $# -gt 0 ]; do',
            '  if [ "$1" = "--out" ]; then out="$2"; fi',
            '  shift',
            'done',
            'mkdir -p "$out"',
            'printf \'%s\' "$STUB_RENDER_JSON" > "$out/render.json"',
            '',
          ].join('\n'),
        )
        const scriptPath = path.join(dir, 'step.sh')
        const outputPath = path.join(dir, 'github-output')
        fs.writeFileSync(
          scriptPath,
          runOf(findStep('render', 'Render release')),
        )
        fs.writeFileSync(outputPath, '')
        const result = spawnSync('bash', ['-e', scriptPath], {
          cwd: repo,
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            HOME: dir,
            RUNNER_TEMP: runner,
            GITHUB_OUTPUT: outputPath,
            STUB_RENDER_JSON: renderJson,
          },
        })
        return {
          status: result.status,
          output: fs.readFileSync(outputPath, 'utf8'),
          stderr: result.stdout + result.stderr,
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }

    test('exports a well-formed release title and version', () => {
      const sha = 'a'.repeat(40)
      const result = runRender(
        JSON.stringify({
          kind: 'release',
          version: '3.22.0',
          title: 'chore(release): v3.22.0',
          baseSha: sha,
        }),
      )
      expect(result.status).toBe(0)
      const lines = result.output.trim().split('\n')
      expect(lines).toContain('kind=release')
      expect(lines).toContain('version=3.22.0')
      expect(lines).toContain('title=chore(release): v3.22.0')
      expect(lines).toContain(`base-sha=${sha}`)
      const title = lines.find((l) => l.startsWith('title='))?.slice(6)
      expect(title).toMatch(/^chore\(release\): v\d+\.\d+\.\d+$/)
    })

    test.each([
      'chore(release): v3.22',
      'chore(release): v3.22.0; echo pwned',
      'feat: v3.22.0',
      'chore(release): v3.22.0\nmore',
    ])('refuses a malformed title %p', (title) => {
      const result = runRender(
        JSON.stringify({
          kind: 'release',
          version: '3.22.0',
          title,
          baseSha: 'a'.repeat(40),
        }),
      )
      expect(result.status).not.toBe(0)
      expect(result.output).not.toContain('title=')
    })

    test('refuses a title that disagrees with the version', () => {
      const result = runRender(
        JSON.stringify({
          kind: 'release',
          version: '3.22.0',
          title: 'chore(release): v9.9.9',
          baseSha: 'a'.repeat(40),
        }),
      )
      expect(result.status).not.toBe(0)
    })

    test('for none, exports kind and falls back to the checked-out HEAD', () => {
      const result = runRender(JSON.stringify({ kind: 'none' }))
      expect(result.status).toBe(0)
      const lines = result.output.trim().split('\n')
      expect(lines).toContain('kind=none')
      expect(lines.some((l) => /^base-sha=[0-9a-f]{40}$/.test(l))).toBe(true)
    })
  })

  test('writes the pending release to the job summary', () => {
    const step = findStep('render', 'Write job summary')
    const run = runOf(step)
    expect(run).toContain('GITHUB_STEP_SUMMARY')
    expect(run).toContain('Nothing releasable.')
    expect(run).toContain('body.md')

    for (const [kind, expectation] of [
      ['release', 'chore(release): v3.22.0 body text'],
      ['none', 'Nothing releasable.'],
    ] as const) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-summary-'))
      try {
        const render = path.join(dir, 'render')
        fs.mkdirSync(render)
        fs.writeFileSync(
          path.join(render, 'body.md'),
          'chore(release): v3.22.0 body text\n',
        )
        const scriptPath = path.join(dir, 'step.sh')
        const summary = path.join(dir, 'summary.md')
        fs.writeFileSync(scriptPath, run)
        fs.writeFileSync(summary, '')
        const result = spawnSync('bash', ['-e', scriptPath], {
          cwd: dir,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '',
            RUNNER_TEMP: dir,
            GITHUB_STEP_SUMMARY: summary,
            KIND: kind,
            VERSION: '3.22.0',
          },
        })
        expect(result.status).toBe(0)
        expect(fs.readFileSync(summary, 'utf8')).toContain(expectation)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  })
})

describe('refresh job', () => {
  const REFRESH_STEP = 'Refresh release PR'
  const BOT = 'systematic-release[bot]'
  const BASE = 'b'.repeat(40)

  describe('refresh script (stub gh)', () => {
    interface Scenario {
      kind?: 'release' | 'none'
      tip?: string
      prs?: unknown[]
      parent?: string
      remoteBlob?: string
      refCount?: number
      mergeFails?: boolean
      disableFails?: boolean
      treeMatchesBase?: boolean
    }

    interface Outcome {
      status: number | null
      log: string
      output: string
      localBlob: string
    }

    const CHANGELOG = '# Changelog\n\n## 3.22.0\n\n* a change\n'

    function pr(overrides: Record<string, unknown> = {}): unknown {
      return {
        number: 9,
        headRefOid: 'c'.repeat(40),
        author: { login: BOT, is_bot: true },
        headRepositoryOwner: { login: 'o' },
        ...overrides,
      }
    }

    function scenarioEnv(
      scenario: Scenario,
      localBlob: string,
    ): Record<string, string> {
      return {
        STUB_TIP: scenario.tip ?? BASE,
        STUB_PRS: JSON.stringify(scenario.prs ?? []),
        STUB_PARENT: scenario.parent ?? BASE,
        STUB_REMOTE_BLOB: scenario.remoteBlob ?? localBlob,
        STUB_REF_COUNT: String(scenario.refCount ?? 0),
        STUB_MERGE_FAIL: scenario.mergeFails ? '1' : '',
        STUB_DISABLE_FAIL: scenario.disableFails ? '1' : '',
        STUB_TREE_SHA: scenario.treeMatchesBase ? 'basetree' : 'treesha',
      }
    }

    function runRefresh(scenario: Scenario = {}): Outcome {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-refresh-'))
      try {
        const bin = path.join(dir, 'bin')
        const runner = path.join(dir, 'runner')
        const render = path.join(runner, 'render')
        const work = path.join(dir, 'work')
        for (const d of [bin, render, work])
          fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(render, 'CHANGELOG.md'), CHANGELOG)
        fs.writeFileSync(
          path.join(render, 'body.md'),
          'PR body $(echo pwned)\n',
        )
        fs.writeFileSync(
          path.join(render, 'render.json'),
          JSON.stringify({ kind: scenario.kind ?? 'release' }),
        )

        const log = path.join(dir, 'gh.log')
        fs.writeFileSync(log, '')
        writeExecutable(
          path.join(bin, 'gh'),
          [
            '#!/usr/bin/env bash',
            'echo "gh $*" >> "$STUB_LOG"',
            'prev=""',
            'for a in "$@"; do',
            '  if [ "$prev" = "--input" ]; then echo "  input: $(cat "$a")" >> "$STUB_LOG"; fi',
            '  prev="$a"',
            'done',
            'args="$*"',
            'case "$args" in',
            '  "pr list "*) printf \'%s\' "$STUB_PRS" ;;',
            '  "pr create "*) echo "https://github.com/o/r/pull/7" ;;',
            '  "pr merge "*"--disable-auto"*) if [ -n "$STUB_DISABLE_FAIL" ]; then exit 1; fi ;;',
            '  "pr merge "*) if [ -n "$STUB_MERGE_FAIL" ]; then exit 1; fi ;;',
            '  "pr "*) ;;',
            '  *"git/ref/heads/main"*) printf \'%s\\n\' "$STUB_TIP" ;;',
            '  *"matching-refs"*) printf \'%s\\n\' "$STUB_REF_COUNT" ;;',
            '  *"contents/CHANGELOG.md"*) printf \'%s\\n\' "$STUB_REMOTE_BLOB" ;;',
            '  *"git/commits/"*) echo basetree ;;',
            '  *"/commits/"*) printf \'%s\\n\' "$STUB_PARENT" ;;',
            '  *"git/blobs"*) echo blobsha ;;',
            '  *"git/trees"*) printf \'%s\\n\' "$STUB_TREE_SHA" ;;',
            '  *"git/commits"*) echo newcommitsha ;;',
            '  *"git/refs"*) ;;',
            '  *) echo "unexpected gh call: $args" >&2; exit 99 ;;',
            'esac',
            '',
          ].join('\n'),
        )

        const scriptPath = path.join(dir, 'step.sh')
        const outputPath = path.join(dir, 'github-output')
        fs.writeFileSync(scriptPath, runOf(findStep('refresh', REFRESH_STEP)))
        fs.writeFileSync(outputPath, '')

        const hash = spawnSync(
          'git',
          ['hash-object', path.join(render, 'CHANGELOG.md')],
          { cwd: work, encoding: 'utf8' },
        )
        const localBlob = hash.stdout.trim()

        const result = spawnSync('bash', ['-e', scriptPath], {
          cwd: work,
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            HOME: dir,
            RUNNER_TEMP: runner,
            GITHUB_OUTPUT: outputPath,
            GH_TOKEN: 'app-token',
            KIND: scenario.kind ?? 'release',
            VERSION: '3.22.0',
            TITLE: 'chore(release): v3.22.0',
            BASE_SHA: BASE,
            REPO: 'o/r',
            BOT_LOGIN: BOT,
            STUB_LOG: log,
            ...scenarioEnv(scenario, localBlob),
            MERGE_RETRY_DELAY: '0',
          },
        })
        return {
          status: result.status,
          log: fs.readFileSync(log, 'utf8'),
          output: result.stdout + result.stderr,
          localBlob,
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }

    const WRITE = /pr (create|edit|close|merge)|--method|git\/refs/

    test('exits quietly without writing when main moved', () => {
      const outcome = runRefresh({ tip: 'f'.repeat(40) })
      expect(outcome.status).toBe(0)
      expect(outcome.output).toContain(
        '::notice::main moved; a newer run will refresh',
      )
      expect(outcome.log).not.toMatch(WRITE)
    })

    test('KIND=none with an open PR comments and closes it', () => {
      const outcome = runRefresh({ kind: 'none', prs: [pr()] })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toMatch(/pr close 9 .*--repo o\/r/)
      expect(outcome.log).toContain('Nothing releasable on main; closing.')
      expect(outcome.log).not.toMatch(
        /pr (create|edit|merge)|git\/refs|git\/blobs/,
      )
    })

    test('KIND=none with no PR does nothing', () => {
      const outcome = runRefresh({ kind: 'none' })
      expect(outcome.status).toBe(0)
      expect(outcome.log).not.toMatch(WRITE)
    })

    test('unchanged content edits the PR body, writes no ref, and re-arms auto-merge on the existing head', () => {
      const outcome = runRefresh({ prs: [pr()], parent: BASE })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toMatch(/pr edit 9 .*--body-file/)
      expect(outcome.log).toMatch(
        new RegExp(
          `pr merge 9 --repo o/r --auto --squash --match-head-commit ${'c'.repeat(40)} --subject chore\\(release\\): v3\\.22\\.0 --body $`,
          'm',
        ),
      )
      expect(outcome.log).not.toMatch(
        /git\/refs|git\/blobs|git\/trees|git\/commits |pr create|--method/,
      )
    })

    test('unchanged content warns instead of failing when auto-merge cannot be re-armed', () => {
      const outcome = runRefresh({
        prs: [pr()],
        parent: BASE,
        mergeFails: true,
      })
      expect(outcome.status).toBe(0)
      expect(outcome.output).toContain('::warning::')
      expect(
        outcome.log
          .split('\n')
          .filter(
            (l) => l.startsWith('gh pr merge 9 ') && l.includes('--auto'),
          ),
      ).toHaveLength(3)
      expect(outcome.log).not.toMatch(/--method/)
    })

    test('new content with no branch POSTs the ref, opens the PR and arms auto-merge', () => {
      const outcome = runRefresh({ refCount: 0 })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toMatch(/--method POST repos\/o\/r\/git\/blobs/)
      expect(outcome.log).toContain(`"base_tree":"basetree"`)
      expect(outcome.log).toContain(`"parents":["${BASE}"]`)
      expect(outcome.log).toContain('"message":"chore(release): v3.22.0"')
      expect(outcome.log).not.toMatch(/"(author|committer)"/)
      expect(outcome.log).toMatch(/--method POST repos\/o\/r\/git\/refs /)
      expect(outcome.log).toContain(
        '"ref":"refs/heads/release/pending","sha":"newcommitsha"',
      )
      expect(outcome.log).not.toContain('--method PATCH')
      expect(outcome.log).toMatch(
        /pr create .*--base main --head release\/pending --title chore\(release\): v3\.22\.0 --body-file \S+body\.md/,
      )
      expect(outcome.log).toMatch(
        /pr merge 7 --repo o\/r --auto --squash --match-head-commit newcommitsha --subject chore\(release\): v3\.22\.0 --body $/m,
      )
    })

    test('an existing branch is force-updated with PATCH', () => {
      const outcome = runRefresh({
        refCount: 1,
        prs: [pr()],
        parent: 'd'.repeat(40),
      })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toMatch(
        /--method PATCH repos\/o\/r\/git\/refs\/heads\/release\/pending/,
      )
      expect(outcome.log).toContain('"sha":"newcommitsha","force":true')
      expect(outcome.log).not.toMatch(/--method POST repos\/o\/r\/git\/refs /)
      expect(outcome.log).toMatch(/pr edit 9 /)
      expect(outcome.log).not.toMatch(/pr create/)
      expect(outcome.log).toMatch(
        /pr merge 9 .*--match-head-commit newcommitsha/,
      )
    })

    test('a changed rendered changelog on the same base also force-updates', () => {
      const outcome = runRefresh({
        refCount: 1,
        prs: [pr()],
        parent: BASE,
        remoteBlob: 'e'.repeat(40),
      })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toContain('--method PATCH')
    })

    test('ignores a same-named PR from another author', () => {
      const outcome = runRefresh({
        prs: [pr({ author: { login: 'mallory', is_bot: false } })],
        parent: BASE,
      })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toMatch(/pr create /)
      expect(outcome.log).not.toMatch(/pr edit 9/)
      expect(outcome.log).not.toMatch(/pr close/)
    })

    test('ignores a same-named PR from a fork', () => {
      const outcome = runRefresh({
        prs: [pr({ headRepositoryOwner: { login: 'mallory' } })],
      })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toMatch(/pr create /)
      expect(outcome.log).not.toMatch(/pr edit 9/)
    })

    test('accepts the gh app/ login form for the bot author', () => {
      const outcome = runRefresh({
        prs: [
          pr({ author: { login: 'app/systematic-release', is_bot: true } }),
        ],
        parent: BASE,
      })
      expect(outcome.status).toBe(0)
      expect(outcome.log).toMatch(/pr edit 9 /)
      expect(outcome.log).not.toMatch(/pr create/)
    })

    test('fails when more than one trusted release PR is open', () => {
      const outcome = runRefresh({ prs: [pr(), pr({ number: 10 })] })
      expect(outcome.status).not.toBe(0)
      expect(outcome.log).not.toMatch(WRITE)
    })

    test.each([
      ['no release PR is open', []],
      ['a stale release PR is open', [pr()]],
    ])(
      'an unchanged tree fails with no commit, ref, PR or merge call when %s',
      (_name, prs) => {
        const outcome = runRefresh({
          prs,
          parent: 'd'.repeat(40),
          treeMatchesBase: true,
        })
        expect(outcome.status).toBe(1)
        expect(outcome.output).toContain(
          '::error::Rendered CHANGELOG.md matches main; a release entry is already on main without a publish. See RELEASING.md.',
        )
        expect(outcome.log).not.toMatch(
          /pr (create|edit|close|merge)|git\/refs|--method POST \S+\/git\/commits /,
        )
      },
    )

    /** The log's `gh pr merge` lines, in call order. */
    function mergeCalls(log: string): string[] {
      return log.split('\n').filter((l) => l.startsWith('gh pr merge '))
    }

    const ENABLE = '--auto --squash --match-head-commit'

    test('a refresh with new content disables auto-merge on the PR before it arms the new subject', () => {
      const outcome = runRefresh({
        refCount: 1,
        prs: [pr()],
        parent: 'd'.repeat(40),
      })

      expect(outcome.status).toBe(0)
      const calls = mergeCalls(outcome.log)
      const disable = calls.indexOf('gh pr merge 9 --repo o/r --disable-auto')
      const enable = calls.findIndex((l) => l.includes(ENABLE))
      expect(disable).toBeGreaterThanOrEqual(0)
      expect(enable).toBeGreaterThan(disable)
      expect(calls[enable]).toContain('--subject chore(release): v3.22.0')
    })

    test('a refresh that opens a new PR also disables before it arms', () => {
      const outcome = runRefresh({ refCount: 0 })

      expect(outcome.status).toBe(0)
      const calls = mergeCalls(outcome.log)
      expect(calls[0]).toBe('gh pr merge 7 --repo o/r --disable-auto')
      expect(calls[1]).toContain(ENABLE)
    })

    test('the no-op re-arm disables auto-merge before it arms, so a renamed release replaces the stored subject', () => {
      const outcome = runRefresh({ prs: [pr()], parent: BASE })

      expect(outcome.status).toBe(0)
      const calls = mergeCalls(outcome.log)
      expect(calls).toHaveLength(2)
      expect(calls[0]).toBe('gh pr merge 9 --repo o/r --disable-auto')
      expect(calls[1]).toContain(ENABLE)
      expect(calls[1]).toContain('--subject chore(release): v3.22.0')
    })

    test('a disable that fails does not fail the step or skip the arm', () => {
      const outcome = runRefresh({
        prs: [pr()],
        parent: BASE,
        disableFails: true,
      })

      expect(outcome.status).toBe(0)
      expect(outcome.output).not.toContain('::warning::')
      const calls = mergeCalls(outcome.log)
      expect(calls[0]).toBe('gh pr merge 9 --repo o/r --disable-auto')
      expect(calls.some((l) => l.includes(ENABLE))).toBe(true)
    })

    test('the disable runs once; the arm keeps its three tries', () => {
      const outcome = runRefresh({
        prs: [pr()],
        parent: BASE,
        mergeFails: true,
      })

      const calls = mergeCalls(outcome.log)
      expect(calls.filter((l) => l.includes('--disable-auto'))).toHaveLength(1)
      expect(calls.filter((l) => l.includes(ENABLE))).toHaveLength(3)
    })

    test('warns instead of failing when auto-merge cannot be armed', () => {
      const outcome = runRefresh({ mergeFails: true })
      expect(outcome.status).toBe(0)
      expect(outcome.output).toContain('::warning::')
      expect(outcome.log).toMatch(/pr merge 7 /)
    })
  })
})
