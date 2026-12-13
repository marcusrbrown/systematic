import { afterEach, describe, expect, it, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  APPROVAL_RULE_STEP,
  asString,
  BACKSTOP_STEP,
  compileExpression,
  findStep,
  froBotSteps,
  PREHEAD_STEP,
  RUN_CONTEXT_STEP,
  stepNamed,
} from '../helpers/fro-bot-workflow-shared.js'

describe('Fro Bot workflow contracts', () => {
  it('validates the required inputs for review and release-notes dispatches', () => {
    const step = stepNamed('Validate dispatch inputs')
    const resolve = compileExpression(asString(step.if, 'validate if'))
    const script = asString(step.run, 'validate run')
    const github = { event_name: 'workflow_dispatch', schedule: '' }

    expect(resolve(github, { mode: 'autoheal' })).toBe('false')
    expect(
      resolve({ ...github, event_name: 'schedule' }, { mode: 'review' }),
    ).toBe('false')
    for (const [mode, prompt, correlation, tag, exitCode] of [
      ['review', '', '', '', 1],
      ['review', 'Review this', '', '', 0],
      // Only release-notes requires a release-tag; other modes ignore it.
      ['review', 'Review this', '', 'not-a-tag', 0],
      ['release-notes', '', 'abc-123', 'v1.2.3', 1],
      ['release-notes', 'Narrate v1.2.3', '', 'v1.2.3', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', 'v1.2.3', 0],
      ['release-notes', 'Narrate v10.20.30', 'abc-123', 'v10.20.30', 0],
      // Missing or malformed release-tag (same shape validate-release-target.sh accepts).
      ['release-notes', 'Narrate v1.2.3', 'abc-123', '', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', 'v1.2', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', '1.2.3', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', 'v1.2.3-rc.1', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', 'v1.2.3\nx', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', 'v1.2.3\n', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', ' v1.2.3', 1],
      ['release-notes', 'Narrate v1.2.3', 'abc-123', 'v1.2.3; echo pwned', 1],
    ] as const) {
      expect(resolve(github, { mode })).toBe('true')
      const result = Bun.spawnSync(['bash', '-e', '-c', script], {
        env: {
          MODE: mode,
          PROMPT: prompt,
          CORRELATION_ID: correlation,
          RELEASE_TAG: tag,
        },
      })
      expect({ mode, tag, exitCode: result.exitCode }).toEqual({
        mode,
        tag,
        exitCode,
      })
    }
  })
})

const ALLOWED_RULE =
  'Approval is permitted for this pull request if your review finds no blocking issues.'
const DENIED_RULE =
  'Approval is NOT permitted for this pull request: submit a COMMENT or REQUEST_CHANGES review, never APPROVE.'

describe('Fro Bot approval rule (R23)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  interface Sandbox {
    dir: string
    log: string
    outputs: string
  }

  /** A temp dir with a stub `gh` first on PATH; fixtures are plain JSON files. */
  function sandbox(fixtures: {
    pr?: unknown
    commits?: unknown
    reviews?: unknown
  }): Sandbox {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fro-bot-rule-'))
    dirs.push(dir)
    const write = (name: string, value: unknown) =>
      fs.writeFileSync(path.join(dir, name), JSON.stringify(value ?? null))
    write('pr.json', fixtures.pr)
    write('commits.json', fixtures.commits)
    write('reviews.json', fixtures.reviews)
    const stub = `#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
[ -z "\${GH_FAIL:-}" ] || exit 1
if [ -n "\${GH_FAIL_AT:-}" ] && [[ "$*" == *"\${GH_FAIL_AT}"* ]]; then exit 1; fi
case "$*" in
  *"-X PUT"*dismissals*)
    if [ -n "\${GH_FAIL_DISMISS_ID:-}" ] && [[ "$*" == */reviews/\${GH_FAIL_DISMISS_ID}/* ]]; then exit 1; fi
    exit 0 ;;
  */commits\\?per_page=100*) cat "$GH_FIXTURES/commits.json" ;;
  */reviews\\?per_page=100*) cat "$GH_FIXTURES/reviews.json" ;;
  */pulls/*) cat "$GH_FIXTURES/pr.json" ;;
  *) exit 1 ;;
esac
`
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'gh'), stub, { mode: 0o755 })
    return {
      dir,
      log: path.join(dir, 'gh.log'),
      outputs: path.join(dir, 'output.txt'),
    }
  }

  function runStep(
    name: string,
    box: Sandbox,
    extraEnv: Record<string, string> = {},
  ): { exitCode: number; stdout: string; outputs: Map<string, string> } {
    const step = stepNamed(name)
    const script = asString(step.run, `${name} run`)
    // Mirror the runner: an explicit `shell: bash` adds pipefail, the default does not.
    const shellFlags = step.shell === 'bash' ? '-eo' : '-e'
    const shellArgs =
      step.shell === 'bash'
        ? ['--noprofile', '--norc', shellFlags, 'pipefail']
        : [shellFlags]
    const result = Bun.spawnSync(['bash', ...shellArgs, '-c', script], {
      env: {
        PATH: `${path.join(box.dir, 'bin')}:${process.env.PATH ?? ''}`,
        GH_LOG: box.log,
        GH_FIXTURES: box.dir,
        GH_TOKEN: 'stub-token',
        GITHUB_REPOSITORY: 'marcusrbrown/systematic',
        GITHUB_OUTPUT: box.outputs,
        PR: '42',
        ...extraEnv,
      },
    })
    const outputs = new Map<string, string>()
    if (fs.existsSync(box.outputs)) {
      for (const line of fs.readFileSync(box.outputs, 'utf8').split('\n')) {
        const eq = line.indexOf('=')
        if (eq > 0) outputs.set(line.slice(0, eq), line.slice(eq + 1))
      }
    }
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      outputs,
    }
  }

  const commit = (author: string | null, committer: string | null) => ({
    author: author === null ? null : { login: author },
    committer: committer === null ? null : { login: committer },
  })

  function calls(box: Sandbox): string[] {
    return fs.existsSync(box.log)
      ? fs.readFileSync(box.log, 'utf8').split('\n').filter(Boolean)
      : []
  }

  describe('approval-rule pre-step', () => {
    test('allows a marcusrbrown PR whose commits are all marcusrbrown', () => {
      const box = sandbox({
        pr: { user: { login: 'marcusrbrown' } },
        commits: [
          commit('marcusrbrown', 'marcusrbrown'),
          commit('marcusrbrown', 'web-flow'),
        ],
      })
      const result = runStep(APPROVAL_RULE_STEP, box)
      expect(result.exitCode).toBe(0)
      expect(result.outputs.get('allowed')).toBe('true')
      expect(result.outputs.get('rule')).toBe(ALLOWED_RULE)
    })

    test('denies when a commit is committed by fro-bot', () => {
      const box = sandbox({
        pr: { user: { login: 'marcusrbrown' } },
        commits: [
          commit('marcusrbrown', 'marcusrbrown'),
          commit('marcusrbrown', 'fro-bot'),
        ],
      })
      const result = runStep(APPROVAL_RULE_STEP, box)
      expect(result.exitCode).toBe(0)
      expect(result.outputs.get('allowed')).toBe('false')
      expect(result.outputs.get('rule')).toBe(DENIED_RULE)
    })

    test('denies when a commit is authored by fro-bot', () => {
      const box = sandbox({
        pr: { user: { login: 'marcusrbrown' } },
        commits: [commit('fro-bot', 'marcusrbrown')],
      })
      const result = runStep(APPROVAL_RULE_STEP, box)
      expect(result.outputs.get('allowed')).toBe('false')
      expect(result.outputs.get('rule')).toBe(DENIED_RULE)
    })

    test('denies another author even with clean commits', () => {
      const box = sandbox({
        pr: { user: { login: 'someone-else' } },
        commits: [commit('someone-else', 'someone-else')],
      })
      const result = runStep(APPROVAL_RULE_STEP, box)
      expect(result.outputs.get('allowed')).toBe('false')
      expect(result.outputs.get('rule')).toBe(DENIED_RULE)
    })

    describe('Fro Bot-authored PR', () => {
      const BASE = 'a'.repeat(40)
      const HEAD = 'b'.repeat(40)
      const SHAS = { BASE_SHA: BASE, HEAD_SHA: HEAD }
      const selfRule = (
        extraEnv: Record<string, string> = {},
        fixtures: { pr?: unknown; commits?: unknown } = {
          pr: { user: { login: 'fro-bot' } },
        },
      ) => {
        const box = sandbox(fixtures)
        const result = runStep(APPROVAL_RULE_STEP, box, {
          PR: '42',
          ...extraEnv,
        })
        expect(result.exitCode).toBe(0)
        expect(result.outputs.get('allowed')).toBe('false')
        return { rule: result.outputs.get('rule') ?? '', box }
      }

      it('keeps the verdict frontmatter and leaves the review event to the action', () => {
        const { rule } = selfRule({ EVENT_AUTHOR: 'fro-bot', ...SHAS })
        expect(rule).toContain('opened by Fro Bot')
        expect(rule).toContain('keep the verdict frontmatter')
        expect(rule).toContain('blocking issues in the review body')
        expect(rule).toContain('the action chooses the GitHub review event')
        // A bare COMMENT instruction conflicts with the action's verdict contract.
        expect(rule).not.toContain('submit a COMMENT review')
        expect(rule).not.toContain('REQUEST_CHANGES')
        expect(rule).not.toContain('never APPROVE')
      })

      it('points at the SHA-pinned local git comparison, never gh', () => {
        const { rule } = selfRule({ EVENT_AUTHOR: 'fro-bot', ...SHAS })
        expect(rule).toContain(`checkout is the base commit ${BASE}`)
        expect(rule).toContain(`head ${HEAD}`)
        expect(rule).toContain(`git diff ${BASE}...${HEAD}`)
        expect(rule).toContain(`git diff ${BASE} ${HEAD}`)
        expect(rule).toContain('no merge base')
        expect(rule).toContain('before issuing a verdict')
        expect(rule).toContain('read-only')
        // The pinned action withholds gh from a PR review run.
        expect(rule).not.toMatch(/gh (?:pr|api)\b/)
        expect(rule).not.toContain('/compare/')
      })

      it('requires the review to say so and withholds a passing verdict when the patch cannot be read', () => {
        const { rule } = selfRule({ EVENT_AUTHOR: 'fro-bot', ...SHAS })
        expect(rule).toContain(
          'If the patch cannot be read, say so in the review body',
        )
        expect(rule).toContain('do not issue a passing verdict')
      })

      it('selects the self-review rule from the event author when the author lookup fails', () => {
        const { rule, box } = selfRule(
          { EVENT_AUTHOR: 'fro-bot', GH_FAIL: '1', ...SHAS },
          { pr: { user: { login: 'fro-bot' } } },
        )
        expect(rule).toContain(`git diff ${BASE}...${HEAD}`)
        expect(calls(box).every((c) => !c.includes('/commits'))).toBe(true)
      })

      it('never allows approval for an event author of fro-bot, even if the API disagrees', () => {
        const { rule } = selfRule(
          { EVENT_AUTHOR: 'fro-bot', ...SHAS },
          {
            pr: { user: { login: 'marcusrbrown' } },
            commits: [commit('marcusrbrown', 'marcusrbrown')],
          },
        )
        expect(rule).toContain(`git diff ${BASE}...${HEAD}`)
        expect(rule).not.toBe(ALLOWED_RULE)
      })

      it('keeps approval fail-closed with the generic rule when another event author lookup fails', () => {
        const { rule } = selfRule(
          { EVENT_AUTHOR: 'marcusrbrown', GH_FAIL: '1', ...SHAS },
          { pr: { user: { login: 'marcusrbrown' } } },
        )
        expect(rule).toBe(DENIED_RULE)
      })

      it('gives frontmatter guidance without git instructions when no event author or SHAs are available', () => {
        // issue_comment and review-comment runs: the checkout is the PR head.
        const { rule } = selfRule({})
        expect(rule).toContain('keep the verdict frontmatter')
        expect(rule).not.toContain('git diff')
        expect(rule).not.toMatch(/[0-9a-f]{40}/)
      })
    })

    describe('head fetch for the Fro Bot-authored PR review', () => {
      const FETCH_STEP = 'Fetch the Fro Bot pull request head for review'
      const BASE = 'a'.repeat(40)
      const HEAD = 'b'.repeat(40)

      function runFetch(failFetch: boolean) {
        const box = sandbox({})
        const gitLog = path.join(box.dir, 'git.log')
        fs.writeFileSync(
          path.join(box.dir, 'bin', 'git'),
          `#!/usr/bin/env bash
echo "$*" >> "${gitLog}"
[ -z "\${GIT_FAIL:-}" ] || exit 1
`,
          { mode: 0o755 },
        )
        const result = runStep(FETCH_STEP, box, {
          BASE_SHA: BASE,
          HEAD_SHA: HEAD,
          ...(failFetch ? { GIT_FAIL: '1' } : {}),
        })
        const seen = fs.existsSync(gitLog)
          ? fs.readFileSync(gitLog, 'utf8').split('\n').filter(Boolean)
          : []
        return { result, seen }
      }

      it('fetches the head and base objects by SHA without tags', () => {
        const { result, seen } = runFetch(false)
        expect(result.exitCode).toBe(0)
        expect(seen).toEqual([`fetch --no-tags origin ${HEAD} ${BASE}`])
      })

      it('warns instead of failing the job when the fetch fails, leaving the rule to report an unreadable patch', () => {
        const { result } = runFetch(true)
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('::warning::')
      })
    })

    test('fails closed when gh exits non-zero', () => {
      const box = sandbox({
        pr: { user: { login: 'marcusrbrown' } },
        commits: [commit('marcusrbrown', 'marcusrbrown')],
      })
      const result = runStep(APPROVAL_RULE_STEP, box, { GH_FAIL: '1' })
      expect(result.exitCode).toBe(0)
      expect(result.outputs.get('allowed')).toBe('false')
      expect(result.outputs.get('rule')).toBe(DENIED_RULE)
    })

    test('fails closed when only the commits call fails inside its pipeline', () => {
      // gh fails while the pipeline's last command (`tr`) still succeeds; a
      // pipeline without pipefail would see no fro-bot logins and allow.
      const box = sandbox({
        pr: { user: { login: 'marcusrbrown' } },
        commits: [commit('marcusrbrown', 'marcusrbrown')],
      })
      const result = runStep(APPROVAL_RULE_STEP, box, {
        GH_FAIL_AT: '/commits',
      })
      expect(result.exitCode).toBe(0)
      expect(result.outputs.get('allowed')).toBe('false')
      expect(result.outputs.get('rule')).toBe(DENIED_RULE)
    })

    test('fails closed when only the PR author call fails', () => {
      const box = sandbox({
        pr: { user: { login: 'marcusrbrown' } },
        commits: [commit('marcusrbrown', 'marcusrbrown')],
      })
      const result = runStep(APPROVAL_RULE_STEP, box, {
        GH_FAIL_AT: 'pulls/42',
      })
      expect(result.exitCode).toBe(0)
      expect(result.outputs.get('allowed')).toBe('false')
    })

    test('fails closed when the PR payload has no author', () => {
      const box = sandbox({
        pr: { user: null },
        commits: [commit('marcusrbrown', 'marcusrbrown')],
      })
      const result = runStep(APPROVAL_RULE_STEP, box)
      expect(result.outputs.get('allowed')).toBe('false')
    })

    test('reads the PR author and commits for the requested PR number', () => {
      const box = sandbox({
        pr: { user: { login: 'marcusrbrown' } },
        commits: [commit('marcusrbrown', 'marcusrbrown')],
      })
      runStep(APPROVAL_RULE_STEP, box, { PR: '77' })
      const seen = calls(box)
      expect(
        seen.some((c) => c.includes('repos/marcusrbrown/systematic/pulls/77')),
      ).toBe(true)
      expect(
        seen.some((c) => c.includes('pulls/77/commits?per_page=100')),
      ).toBe(true)
    })
  })

  describe('approval backstop job', () => {
    const review = (id: number, user: string, state: string) => ({
      id,
      user: { login: user },
      state,
    })

    test('dismisses only fro-bot APPROVED reviews', () => {
      const box = sandbox({
        reviews: [
          review(1, 'fro-bot', 'APPROVED'),
          review(2, 'fro-bot', 'COMMENTED'),
          review(3, 'fro-bot', 'CHANGES_REQUESTED'),
          review(4, 'marcusrbrown', 'APPROVED'),
          review(5, 'someone-else', 'APPROVED'),
          review(6, 'fro-bot', 'APPROVED'),
          review(7, 'fro-bot', 'DISMISSED'),
        ],
      })
      const result = runStep(BACKSTOP_STEP, box)
      expect(result.exitCode).toBe(0)
      const dismissals = calls(box).filter((c) => c.includes('dismissals'))
      expect(dismissals).toHaveLength(2)
      expect(dismissals[0]).toContain(
        '-X PUT repos/marcusrbrown/systematic/pulls/42/reviews/1/dismissals',
      )
      expect(dismissals[1]).toContain('/reviews/6/dismissals')
      for (const line of dismissals) {
        expect(line).toContain(
          'message=Fro Bot may not approve this pull request.',
        )
        expect(line).toContain('event=DISMISS')
      }
    })

    test('never touches other users reviews', () => {
      const box = sandbox({
        reviews: [
          review(4, 'marcusrbrown', 'APPROVED'),
          review(5, 'fro-botx', 'APPROVED'),
          review(8, 'not-fro-bot', 'APPROVED'),
        ],
      })
      const result = runStep(BACKSTOP_STEP, box)
      expect(result.exitCode).toBe(0)
      expect(calls(box).some((c) => c.includes('dismissals'))).toBe(false)
    })

    test('a failed dismissal fails the job but still tries the remaining approvals', () => {
      const box = sandbox({
        reviews: [
          review(1, 'fro-bot', 'APPROVED'),
          review(2, 'fro-bot', 'APPROVED'),
        ],
      })
      const result = runStep(BACKSTOP_STEP, box, { GH_FAIL_DISMISS_ID: '1' })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toContain('::error::')
      expect(result.stdout).toMatch(/review ids: 1$/m)
      expect(result.stdout).not.toContain('::warning::')
      const dismissals = calls(box).filter((c) => c.includes('dismissals'))
      expect(dismissals).toHaveLength(2)
      expect(dismissals[1]).toContain('/reviews/2/dismissals')
    })

    test('a failed dismissal after a successful one still fails the job', () => {
      const box = sandbox({
        reviews: [
          review(1, 'fro-bot', 'APPROVED'),
          review(2, 'fro-bot', 'APPROVED'),
        ],
      })
      const result = runStep(BACKSTOP_STEP, box, { GH_FAIL_DISMISS_ID: '2' })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toContain('Dismissed Fro Bot approval 1')
      expect(result.stdout).toMatch(/review ids: 2$/m)
    })

    test('names every approval that could not be dismissed', () => {
      const box = sandbox({
        reviews: [
          review(1, 'fro-bot', 'APPROVED'),
          review(2, 'fro-bot', 'APPROVED'),
        ],
      })
      const result = runStep(BACKSTOP_STEP, box, { GH_FAIL_AT: 'dismissals' })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toMatch(/review ids: 1 2$/m)
      expect(calls(box).filter((c) => c.includes('dismissals'))).toHaveLength(2)
    })

    test('fails loudly when only the reviews call fails inside its pipeline', () => {
      const box = sandbox({ reviews: [review(1, 'fro-bot', 'APPROVED')] })
      const result = runStep(BACKSTOP_STEP, box, { GH_FAIL_AT: '/reviews?' })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toContain('::error::')
      expect(calls(box).some((c) => c.includes('dismissals'))).toBe(false)
    })

    test('fails loudly when reviews cannot be listed', () => {
      const box = sandbox({ reviews: [] })
      const result = runStep(BACKSTOP_STEP, box, { GH_FAIL: '1' })
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toContain('::error::')
    })
  })
})

const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567'

describe('Fro Bot brokered push anchor (trusted same-repo PR head)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** Runs the real resolver shell against a stubbed `gh` that serves `pr`. */
  function resolve(pr: unknown): {
    exitCode: number
    stdout: string
    sha: string | undefined
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fro-bot-prehead-'))
    dirs.push(dir)
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(dir, 'pr.json'), JSON.stringify(pr))
    fs.writeFileSync(
      path.join(bin, 'gh'),
      '#!/usr/bin/env bash\ncat "$GH_FIXTURES/pr.json"\n',
      { mode: 0o755 },
    )
    const outputs = path.join(dir, 'output.txt')
    const step = findStep(froBotSteps(), PREHEAD_STEP)
    const result = Bun.spawnSync(
      ['bash', '-e', '-c', asString(step.run, `${PREHEAD_STEP} run`)],
      {
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          GH_FIXTURES: dir,
          GH_TOKEN: 'stub-token',
          GITHUB_REPOSITORY: 'marcusrbrown/systematic',
          REPO: 'marcusrbrown/systematic',
          PR_NUMBER: '42',
          GITHUB_OUTPUT: outputs,
        },
      },
    )
    const line = fs.existsSync(outputs)
      ? fs
          .readFileSync(outputs, 'utf8')
          .split('\n')
          .find((l) => l.startsWith('sha='))
      : undefined
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      sha: line?.slice('sha='.length),
    }
  }

  test('emits the head SHA for a same-repo PR', () => {
    const result = resolve({
      head: {
        sha: HEAD_SHA,
        repo: { full_name: 'marcusrbrown/systematic', fork: false },
      },
    })

    expect(result.exitCode).toBe(0)
    expect(result.sha).toBe(HEAD_SHA)
  })

  test('emits an empty SHA when the head repo differs without being flagged a fork', () => {
    const result = resolve({
      head: {
        sha: HEAD_SHA,
        repo: { full_name: 'someone/systematic', fork: false },
      },
    })

    expect(result.exitCode).toBe(0)
    expect(result.sha).toBe('')
  })

  test('still refuses fork PR heads and emits no SHA', () => {
    const result = resolve({
      head: {
        sha: HEAD_SHA,
        repo: { full_name: 'someone/systematic', fork: true },
      },
    })

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain(
      '::error::Refusing to check out fork PR head',
    )
    expect(result.sha).toBeUndefined()
  })

  test('refuses a PR whose head repo is unknown (deleted fork)', () => {
    const result = resolve({ head: { sha: HEAD_SHA, repo: null } })

    expect(result.exitCode).toBe(1)
    expect(result.sha).toBeUndefined()
  })
})

describe('Fro Bot Sunday upstream watch', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /** Runs the real step script with `date` stubbed to a fixed UTC instant. */
  function computeContext(utcDateAndWeekday: string): Map<string, string> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fro-bot-context-'))
    dirs.push(dir)
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(
      path.join(bin, 'date'),
      `#!/usr/bin/env bash\necho '${utcDateAndWeekday}'\n`,
      { mode: 0o755 },
    )
    const githubEnv = path.join(dir, 'github-env')
    const step = findStep(froBotSteps(), RUN_CONTEXT_STEP)
    const result = Bun.spawnSync(
      ['bash', '-e', '-c', asString(step.run, `${RUN_CONTEXT_STEP} run`)],
      {
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          GITHUB_ENV: githubEnv,
        },
      },
    )
    expect(result.exitCode).toBe(0)
    const values = new Map<string, string>()
    for (const line of fs.readFileSync(githubEnv, 'utf8').split('\n')) {
      const eq = line.indexOf('=')
      if (eq > 0) values.set(line.slice(0, eq), line.slice(eq + 1))
    }
    return values
  }

  test('computes the UTC date and Sunday flag into one RUN_CONTEXT line', () => {
    const sunday = computeContext('2026-11-01 7')

    expect(sunday.get('RUN_CONTEXT')).toBe(
      'RUN CONTEXT (computed by the workflow, authoritative): TODAY_UTC=2026-11-01 IS_SUNDAY_UTC=true',
    )
  })

  test('reports a weekday as not Sunday', () => {
    const monday = computeContext('2026-11-02 1')

    expect(monday.get('RUN_CONTEXT')).toBe(
      'RUN CONTEXT (computed by the workflow, authoritative): TODAY_UTC=2026-11-02 IS_SUNDAY_UTC=false',
    )
  })
})
