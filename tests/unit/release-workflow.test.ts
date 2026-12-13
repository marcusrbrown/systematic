import { describe, expect, test } from 'bun:test'

import fs from 'node:fs'

import path from 'node:path'

import {
  asRecord,
  findStep,
  getJob,
  getJobs,
  getSteps,
  isRecord,
  type RecordValue,
  readSource,
  readWorkflow,
  runOf,
} from '../helpers/release-workflow-shared.js'

function indexOfStep(jobId: string, name: string): number {
  const index = getSteps(jobId).findIndex(
    (candidate) => candidate.name === name,
  )
  if (index === -1) throw new Error(`step not found: ${jobId} / ${name}`)
  return index
}

function envOf(step: RecordValue): RecordValue {
  return asRecord(step.env ?? {}, 'step env')
}

/** All `jobId / stepName` locations whose serialized step mentions `needle`. */
function stepsMentioning(needle: string): string[] {
  const hits: string[] = []
  for (const jobId of Object.keys(getJobs())) {
    for (const step of getSteps(jobId)) {
      if (JSON.stringify(step).includes(needle)) {
        hits.push(`${jobId} / ${String(step.name)}`)
      }
    }
  }
  return hits
}

/** Job-level (non-step) keys mentioning `needle`, e.g. job `env` or `with`. */
function jobLevelMentioning(needle: string): string[] {
  const hits: string[] = []
  for (const [jobId, job] of Object.entries(getJobs())) {
    const { steps: _steps, ...rest } = asRecord(job, jobId)
    if (JSON.stringify(rest).includes(needle)) hits.push(jobId)
  }
  return hits
}

function expr(inner: string): string {
  return `\${{ ${inner} }}`
}

const GITHUB_TOKEN_EXPR = expr('github.token')

const DIGEST_PIPELINE =
  /find dist -type f -print0 \| LC_ALL=C sort -z \| xargs -0 sha256sum \| sha256sum \| cut -d' ' -f1/

describe('release.yaml triggers and top-level settings', () => {
  test('triggers on push to main and dispatch without inputs, with no schedule', () => {
    const on = asRecord(readWorkflow().on, 'on')
    expect(Object.keys(on).sort()).toEqual(['push', 'workflow_dispatch'])
    expect(asRecord(on.push, 'push').branches).toEqual(['main'])
    expect(on).not.toHaveProperty('schedule')
    const dispatch = on.workflow_dispatch
    expect(
      dispatch === null || dispatch === undefined || isRecord(dispatch),
    ).toBe(true)
    if (isRecord(dispatch)) expect(dispatch.inputs).toBeUndefined()
  })

  test('has empty top-level permissions and no top-level concurrency', () => {
    const workflow = readWorkflow()
    expect(workflow.permissions).toEqual({})
    expect(workflow.concurrency).toBeUndefined()
  })

  test('defines exactly the pipeline jobs', () => {
    expect(Object.keys(getJobs()).sort()).toEqual([
      'build',
      'publish',
      'refresh',
      'render',
      'verify',
    ])
  })

  test('build runs unconditionally; verify only guards on the main ref', () => {
    expect(getJob('build').if).toBeUndefined()
    expect(getJob('verify').if).toBe("github.ref == 'refs/heads/main'")
  })

  test('no job or condition refers to a release mode', () => {
    expect(readSource()).not.toContain('RELEASE_MODE')
    expect(readSource()).not.toContain('needs.mode')
    expect(getJobs()).not.toHaveProperty('mode')
  })
})

describe('verify job', () => {
  test('needs nothing and has read-only permissions', () => {
    const job = getJob('verify')
    expect(job.needs).toBeUndefined()
    expect(job.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'read',
      attestations: 'read',
    })
  })

  test('checks out full history at github.sha without persisting credentials', () => {
    const checkout = findStep('verify', 'Checkout')
    expect(String(checkout.uses)).toMatch(/^actions\/checkout@/)
    const withBlock = asRecord(checkout.with, 'with')
    expect(withBlock.ref).toBe(expr('github.sha'))
    expect(withBlock['fetch-depth']).toBe(0)
    expect(withBlock['persist-credentials']).toBe(false)
  })

  test('installs with a frozen lockfile and runs verify-merge per contract', () => {
    expect(runOf(findStep('verify', 'Install dependencies'))).toBe(
      'bun install --frozen-lockfile',
    )
    const step = findStep('verify', 'Verify release merge')
    const run = runOf(step)
    expect(run).toContain(
      'bun scripts/release/verify-merge.ts --sha "$GITHUB_SHA" --out "$RUNNER_TEMP/decision"',
    )
    expect(run).toContain('jq')
    expect(run).toContain('decision.json')
    expect(envOf(step).GH_TOKEN).toBe(GITHUB_TOKEN_EXPR)
    expect(envOf(step).RELEASE_HOLD).toBe(expr('vars.RELEASE_HOLD'))
  })

  test('exposes kind and version outputs from the decision step', () => {
    const step = findStep('verify', 'Verify release merge')
    const id = String(step.id)
    expect(id).not.toBe('undefined')
    const outputs = asRecord(getJob('verify').outputs, 'outputs')
    expect(outputs.kind).toBe(expr(`steps.${id}.outputs.kind`))
    expect(outputs.version).toBe(expr(`steps.${id}.outputs.version`))
  })

  test('uploads the release-decision artifact even when verification fails', () => {
    const step = findStep('verify', 'Upload release decision')
    expect(String(step.uses)).toMatch(/^actions\/upload-artifact@/)
    expect(step.if).toBe('always()')
    const withBlock = asRecord(step.with, 'with')
    expect(withBlock.name).toBe('release-decision')
    expect(withBlock.path).toBe(`${expr('runner.temp')}/decision`)
  })
})

describe('build job', () => {
  test('needs nothing and only reads contents', () => {
    const job = getJob('build')
    expect(job.needs).toBeUndefined()
    expect(job.permissions).toEqual({ contents: 'read' })
  })

  test('builds from a credential-free checkout at github.sha', () => {
    const checkout = findStep('build', 'Checkout')
    const withBlock = asRecord(checkout.with, 'with')
    expect(withBlock.ref).toBe(expr('github.sha'))
    expect(withBlock['persist-credentials']).toBe(false)
    expect(runOf(findStep('build', 'Install dependencies'))).toBe(
      'bun install --frozen-lockfile',
    )
    expect(runOf(findStep('build', 'Build'))).toBe('bun run build')
  })

  test('computes the dist digest and exposes it as dist-sha256', () => {
    const step = findStep('build', 'Compute dist digest')
    expect(runOf(step)).toMatch(DIGEST_PIPELINE)
    const id = String(step.id)
    expect(id).not.toBe('undefined')
    const outputs = asRecord(getJob('build').outputs, 'outputs')
    expect(outputs['dist-sha256']).toBe(expr(`steps.${id}.outputs.dist-sha256`))
    expect(runOf(step)).toContain('dist-sha256=')
    expect(runOf(step)).toContain('$GITHUB_OUTPUT')
  })

  test('uploads dist/ as release-dist', () => {
    const step = findStep('build', 'Upload dist')
    expect(String(step.uses)).toMatch(/^actions\/upload-artifact@/)
    const withBlock = asRecord(step.with, 'with')
    expect(withBlock.name).toBe('release-dist')
    expect(withBlock.path).toBe('dist/')
  })
})

describe('publish job', () => {
  test('is gated on the main ref and a publish decision', () => {
    const job = getJob('publish')
    expect(job.needs).toEqual(['verify', 'build'])
    expect(job.if).toBe(
      "github.ref == 'refs/heads/main' && needs.verify.outputs.kind == 'publish'",
    )
  })

  test('uses the release environment and the release-state concurrency group', () => {
    const job = getJob('publish')
    expect(job.environment).toBe('release')
    expect(job.concurrency).toEqual({
      group: 'release-state',
      'cancel-in-progress': false,
    })
  })

  test('has only contents:read and id-token:write', () => {
    expect(getJob('publish').permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
    })
  })

  test('runs its steps in the specified order', () => {
    const order = [
      'Checkout',
      'Verify main tip is the release merge',
      'Setup Node.js',
      'Require npm >= 11.5.1',
      'Setup Bun',
      'Install dependencies',
      'Download dist',
      'Download release decision',
      'Verify dist digest',
      'Stage release inputs',
      'Create release App token',
      'Recheck release hold',
      'Publish with semantic-release',
    ]
    const indices = order.map((name) => indexOfStep('publish', name))
    expect(indices).toEqual([...indices].sort((a, b) => a - b))
    expect(getSteps('publish')).toHaveLength(order.length)
  })

  test('checks out full history at github.sha without persisting credentials', () => {
    const withBlock = asRecord(findStep('publish', 'Checkout').with, 'with')
    expect(withBlock.ref).toBe(expr('github.sha'))
    expect(withBlock['fetch-depth']).toBe(0)
    expect(withBlock['persist-credentials']).toBe(false)
  })

  test('aborts when main moved past the release merge', () => {
    const step = findStep('publish', 'Verify main tip is the release merge')
    const run = runOf(step)
    expect(run).toContain(
      'gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha',
    )
    expect(run).toContain('$GITHUB_SHA')
    expect(run).toContain(
      '::error::superseded: main moved past the release merge',
    )
    expect(run).toContain('exit 1')
    expect(envOf(step).GH_TOKEN).toBe(GITHUB_TOKEN_EXPR)
  })

  test('sets up Node 24 without registry-url and requires npm >= 11.5.1', () => {
    const node = findStep('publish', 'Setup Node.js')
    expect(String(node.uses)).toMatch(/^actions\/setup-node@/)
    const withBlock = asRecord(node.with, 'with')
    expect(withBlock['node-version']).toBe(24)
    expect(withBlock['registry-url']).toBeUndefined()
    const run = runOf(findStep('publish', 'Require npm >= 11.5.1'))
    expect(run).toContain('npm --version')
    expect(run).toContain('11.5.1')
  })

  test('installs with a frozen lockfile and without lifecycle scripts', () => {
    const run = runOf(findStep('publish', 'Install dependencies'))
    expect(run).toContain('--frozen-lockfile')
    expect(run).toContain('--ignore-scripts')
  })

  test('downloads artifacts and recomputes the dist digest', () => {
    const dist = findStep('publish', 'Download dist')
    expect(String(dist.uses)).toMatch(/^actions\/download-artifact@/)
    expect(asRecord(dist.with, 'with')).toMatchObject({
      name: 'release-dist',
      path: 'dist/',
    })
    const decision = findStep('publish', 'Download release decision')
    expect(String(decision.uses)).toMatch(/^actions\/download-artifact@/)
    expect(asRecord(decision.with, 'with').name).toBe('release-decision')

    const verify = findStep('publish', 'Verify dist digest')
    expect(runOf(verify)).toMatch(DIGEST_PIPELINE)
    expect(JSON.stringify(verify)).toContain('needs.build.outputs.dist-sha256')
    expect(runOf(verify)).toContain('exit 1')
  })

  test('uses the same digest pipeline in build and publish', () => {
    const build = DIGEST_PIPELINE.exec(
      runOf(findStep('build', 'Compute dist digest')),
    )
    const publish = DIGEST_PIPELINE.exec(
      runOf(findStep('publish', 'Verify dist digest')),
    )
    expect(build).not.toBeNull()
    expect(publish).not.toBeNull()
    expect(publish?.[0]).toBe(build?.[0])
  })

  test('stages the approved notes and swaps in the gated config', () => {
    expect(runOf(findStep('publish', 'Stage release inputs')).trim()).toBe(
      'mkdir -p .release && cp "$RUNNER_TEMP/decision/notes.md" .release/notes.md && rm -f .releaserc.yaml && cp "$RUNNER_TEMP/decision/releaserc.json" .releaserc.json',
    )
  })

  test('mints the App token from the release secrets', () => {
    const step = findStep('publish', 'Create release App token')
    expect(step.id).toBe('app-token')
    expect(String(step.uses)).toStartWith('actions/create-github-app-token@')
    expect(asRecord(step.with, 'with')).toMatchObject({
      'app-id': expr('secrets.RELEASE_APP_ID'),
      'private-key': expr('secrets.RELEASE_APP_PRIVATE_KEY'),
    })
  })

  // Intentionally unscoped: the hold recheck reads a repository variable and
  // installation tokens cannot be scoped to Variables, so any permission-*
  // input would make that read fail and block every release. Changing this
  // means changing the hold recheck too.
  test('leaves the App token unscoped by permission, for this repository only', () => {
    expect(appTokenScope('publish')).toEqual({})
  })

  test('runs semantic-release with the credentials only on that step', () => {
    const step = findStep('publish', 'Publish with semantic-release')
    expect(runOf(step).trim()).toBe('npx --no-install semantic-release --ci')
    expect(envOf(step)).toEqual({
      GITHUB_TOKEN: expr('steps.app-token.outputs.token'),
      GH_TOKEN: expr('steps.app-token.outputs.token'),
      npm_config_ignore_scripts: 'true',
    })
  })

  describe('recheck release hold step (executed)', () => {
    const HOLD_STEP = 'Recheck release hold'

    test('reads the live hold with the App token, not the job-start vars snapshot', () => {
      const step = findStep('publish', HOLD_STEP)
      expect(envOf(step)).toEqual({
        GH_TOKEN: expr('steps.app-token.outputs.token'),
        REPO: expr('github.repository'),
      })
      expect(JSON.stringify(step)).not.toContain('vars.RELEASE_HOLD')
      expect(runOf(step)).toContain(
        'gh api "repos/$REPO/actions/variables/RELEASE_HOLD" --jq .value',
      )
    })

    test('runs after the App token step and directly before semantic-release', () => {
      const hold = indexOfStep('publish', HOLD_STEP)
      expect(hold).toBeGreaterThan(
        indexOfStep('publish', 'Create release App token'),
      )
      expect(hold).toBe(
        indexOfStep('publish', 'Publish with semantic-release') - 1,
      )
    })
  })

  test('runs no repository code', () => {
    for (const step of getSteps('publish')) {
      const run = runOf(step)
      expect(run).not.toContain('bun run')
      expect(run).not.toContain('bun scripts/')
      expect(run).not.toContain('scripts/')
    }
  })
})

/** The `permission-*` inputs of a job's App token mint, as a plain object. */
function appTokenScope(jobId: string): Record<string, unknown> {
  const withBlock = asRecord(
    findStep(jobId, 'Create release App token').with,
    'with',
  )
  // No `owner` or `repositories`: the action then limits the token to the
  // current repository instead of every repository in the installation.
  expect(withBlock).not.toHaveProperty('owner')
  expect(withBlock).not.toHaveProperty('repositories')
  return Object.fromEntries(
    Object.entries(withBlock).filter(([key]) => key.startsWith('permission-')),
  )
}

describe('secrets and environments', () => {
  test('only the credentialed act jobs use environment: release', () => {
    const withEnvironment = Object.entries(getJobs())
      .filter(([, job]) => asRecord(job, 'job').environment !== undefined)
      .map(([id]) => id)
    expect(withEnvironment).toEqual(['publish', 'refresh'])
    for (const id of withEnvironment) {
      expect(getJob(id).environment).toBe('release')
    }
  })

  test('no npm token exists anywhere: publishing authenticates through OIDC alone', () => {
    for (const needle of ['NPM_TOKEN', 'NODE_AUTH_TOKEN']) {
      expect(stepsMentioning(needle)).toEqual([])
      expect(jobLevelMentioning(needle)).toEqual([])
    }
    expect(readWorkflow().env).toBeUndefined()
  })

  test('release App secrets appear only in the App token steps', () => {
    for (const secret of ['RELEASE_APP_ID', 'RELEASE_APP_PRIVATE_KEY']) {
      expect(stepsMentioning(secret)).toEqual([
        'publish / Create release App token',
        'refresh / Create release App token',
      ])
      expect(jobLevelMentioning(secret)).toEqual([])
    }
  })

  test('only publish can mint an OIDC token', () => {
    for (const [id, job] of Object.entries(getJobs())) {
      const permissions = asRecord(
        asRecord(job, id).permissions ?? {},
        `${id} permissions`,
      )
      if (id === 'publish') {
        expect(permissions['id-token']).toBe('write')
      } else {
        expect(permissions['id-token']).toBeUndefined()
      }
    }
  })

  test('verify and build have no write permission', () => {
    for (const id of ['verify', 'build']) {
      const permissions = asRecord(getJob(id).permissions, `${id} permissions`)
      expect(Object.values(permissions).every((v) => v === 'read')).toBe(true)
    }
  })
})

describe('job timeouts', () => {
  test.each([
    ['publish', 20],
    ['refresh', 10],
    ['verify', 15],
  ])('%s declares timeout-minutes %d', (id, minutes) => {
    expect(getJob(id)['timeout-minutes']).toBe(minutes)
  })
})

describe('ref guard', () => {
  test.each(['verify', 'publish', 'refresh'])(
    '%s only runs on refs/heads/main',
    (id) => {
      expect(String(getJob(id).if)).toContain("github.ref == 'refs/heads/main'")
    },
  )

  test('the other conditions of each guarded job are kept', () => {
    expect(String(getJob('publish').if)).toContain(
      "needs.verify.outputs.kind == 'publish'",
    )
    expect(String(getJob('refresh').if)).toContain(
      "needs.render.result == 'success'",
    )
  })

  // Without a status function GitHub adds an implicit success(), which is
  // false when any upstream job (publish) was skipped.
  test('refresh still runs when publish is skipped', () => {
    expect(String(getJob('refresh').if)).toMatch(/^always\(\) && /)
  })
})

describe('release App login', () => {
  test('the verify step sets RELEASE_APP_LOGIN from the one shared variable', () => {
    expect(envOf(findStep('verify', 'Verify release merge'))).toMatchObject({
      RELEASE_APP_LOGIN: expr(
        "vars.RELEASE_AUTHOR_LOGIN || 'systematic-release[bot]'",
      ),
    })
  })
})

describe('action pins', () => {
  test('every uses: reference is pinned to a 40-hex commit SHA', () => {
    let count = 0
    for (const jobId of Object.keys(getJobs())) {
      for (const step of getSteps(jobId)) {
        if (step.uses === undefined) continue
        count++
        expect(String(step.uses)).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
      }
    }
    expect(count).toBeGreaterThan(0)
  })

  test('pinned SHAs carry a version comment in the source', () => {
    const lines = readSource()
      .split('\n')
      .filter((line) => /\buses:\s/.test(line))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      expect(line).toMatch(/@[0-9a-f]{40} # v\d/)
    }
  })
})

describe('render job', () => {
  test('is credential-free: contents:read only and no secrets', () => {
    const job = getJob('render')
    expect(job.permissions).toEqual({ contents: 'read' })
    expect(job.environment).toBeUndefined()
    expect(job.concurrency).toBeUndefined()
    expect(JSON.stringify(job)).not.toContain('secrets.')
  })

  test('runs after publish unless publish failed or was cancelled', () => {
    const job = getJob('render')
    expect(job.needs).toBe('publish')
    const condition = String(job.if)
    expect(condition).toContain('always()')
    expect(condition).toContain("needs.publish.result != 'failure'")
    expect(condition).toContain("needs.publish.result != 'cancelled'")
  })

  test('checks out the current main tip with tags, not github.sha', () => {
    const withBlock = asRecord(findStep('render', 'Checkout').with, 'with')
    expect(withBlock.ref).toBe('main')
    expect(withBlock['fetch-depth']).toBe(0)
    expect(withBlock['fetch-tags']).toBe(true)
    expect(withBlock['persist-credentials']).toBe(false)
  })

  test('installs with a frozen lockfile and runs render.ts per contract', () => {
    expect(runOf(findStep('render', 'Install dependencies'))).toBe(
      'bun install --frozen-lockfile',
    )
    expect(runOf(findStep('render', 'Render release'))).toContain(
      'bun scripts/release/render.ts --sha HEAD --out "$RUNNER_TEMP/render"',
    )
  })

  test('exposes kind, version, title and base-sha outputs', () => {
    const id = String(findStep('render', 'Render release').id)
    expect(id).not.toBe('undefined')
    const outputs = asRecord(getJob('render').outputs, 'outputs')
    expect(outputs).toEqual({
      kind: expr(`steps.${id}.outputs.kind`),
      version: expr(`steps.${id}.outputs.version`),
      title: expr(`steps.${id}.outputs.title`),
      'base-sha': expr(`steps.${id}.outputs.base-sha`),
    })
  })

  test('uploads the release-render artifact', () => {
    const step = findStep('render', 'Upload rendered release')
    expect(String(step.uses)).toMatch(/^actions\/upload-artifact@/)
    expect(asRecord(step.with, 'with')).toMatchObject({
      name: 'release-render',
      path: `${expr('runner.temp')}/render`,
    })
  })
})

describe('refresh job', () => {
  const REFRESH_STEP = 'Refresh release PR'

  test('is gated on the main ref and a successful render', () => {
    const job = getJob('refresh')
    expect(job.needs).toBe('render')
    expect(String(job.if)).toContain("github.ref == 'refs/heads/main'")
    expect(String(job.if)).toContain("needs.render.result == 'success'")
  })

  test('uses the release environment and the release-state group', () => {
    const job = getJob('refresh')
    expect(job.environment).toBe('release')
    expect(job.concurrency).toEqual({
      group: 'release-state',
      'cancel-in-progress': false,
    })
    expect(job.permissions).toEqual({ contents: 'read' })
  })

  test('runs no repository code: no checkout, bun, install or scripts/', () => {
    for (const step of getSteps('refresh')) {
      expect(String(step.uses ?? '')).not.toMatch(/checkout|setup-/)
      const run = runOf(step)
      expect(run).not.toMatch(/\bbun\b/)
      expect(run).not.toContain('scripts/')
      expect(run).not.toMatch(/npm (ci|install)/)
    }
  })

  test('downloads release-render and mints the App token before refreshing', () => {
    const download = findStep('refresh', 'Download rendered release')
    expect(String(download.uses)).toMatch(/^actions\/download-artifact@/)
    expect(asRecord(download.with, 'with')).toMatchObject({
      name: 'release-render',
      path: `${expr('runner.temp')}/render`,
    })
    const token = findStep('refresh', 'Create release App token')
    expect(token.id).toBe('app-token')
    expect(indexOfStep('refresh', 'Create release App token')).toBeLessThan(
      indexOfStep('refresh', REFRESH_STEP),
    )
  })

  test('scopes the App token to contents:write and pull-requests:write, for this repository only', () => {
    expect(appTokenScope('refresh')).toEqual({
      'permission-contents': 'write',
      'permission-pull-requests': 'write',
    })
  })

  test('passes the App token and render outputs as step env', () => {
    const env = envOf(findStep('refresh', REFRESH_STEP))
    expect(env).toMatchObject({
      GH_TOKEN: expr('steps.app-token.outputs.token'),
      KIND: expr('needs.render.outputs.kind'),
      VERSION: expr('needs.render.outputs.version'),
      TITLE: expr('needs.render.outputs.title'),
      BASE_SHA: expr('needs.render.outputs.base-sha'),
      REPO: expr('github.repository'),
    })
    expect(JSON.stringify(env)).toContain(
      "vars.RELEASE_AUTHOR_LOGIN || 'systematic-release[bot]'",
    )
  })

  test('never puts the PR body on the command line and pins the merge head', () => {
    const run = runOf(findStep('refresh', REFRESH_STEP))
    expect(run).toContain('--body-file')
    expect(run).not.toMatch(/--body(?!-file)\s+(?!"")\S/)
    expect(run).toContain('--match-head-commit')
    expect(run).toContain('--auto')
    expect(run).toContain('--squash')
  })

  test('uses the Git Data API with no explicit author or committer', () => {
    const run = runOf(findStep('refresh', REFRESH_STEP))
    for (const endpoint of [
      'git/blobs',
      'git/trees',
      'git/commits',
      'git/refs',
    ]) {
      expect(run).toContain(endpoint)
    }
    expect(run).not.toMatch(/\bauthor\b\s*:|\bcommitter\b\s*:/)
    expect(run).not.toMatch(/-f\s+(author|committer)/)
  })
})

describe('runtime pins', () => {
  test('@types/node major matches the Node major the release job runs', () => {
    const nodeVersion = asRecord(
      findStep('publish', 'Setup Node.js').with,
      'with',
    )['node-version']
    const pkg = asRecord(
      JSON.parse(
        fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'),
      ),
      'package.json',
    )
    const typesNode = asRecord(pkg.devDependencies, 'devDependencies')[
      '@types/node'
    ]
    expect(String(typesNode).split('.')[0]).toBe(String(nodeVersion))
  })
})
