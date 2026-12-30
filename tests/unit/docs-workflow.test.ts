import { describe, expect, test } from 'bun:test'

import {
  asRecord,
  findStep,
  getJob,
  getSteps,
  type RecordValue,
  readWorkflow,
  runOf,
} from '../helpers/docs-workflow-shared.js'

function stepIndex(
  steps: readonly RecordValue[],
  predicate: (step: RecordValue) => boolean,
  label: string,
): number {
  const index = steps.findIndex(predicate)
  if (index === -1) throw new Error(`step not found: ${label}`)
  return index
}

function isCheckoutStep(step: RecordValue): boolean {
  return String(step.uses ?? '').startsWith('actions/checkout@')
}

// Literal GitHub Actions expressions as they appear in the YAML (not JS templates).
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const GITHUB_TOKEN_EXPR = '${{ github.token }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const TAG_OUTPUT_EXPR = '${{ steps.target.outputs.tag }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const PROCEED_OUTPUT_EXPR = '${{ steps.target.outputs.proceed }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const EVENT_NAME_EXPR = '${{ github.event_name }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const RELEASE_TAG_EXPR = '${{ github.event.release.tag_name }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const INPUT_TAG_EXPR = '${{ github.event.inputs.tag }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const RELEASE_AUTHOR_EXPR = '${{ github.event.release.author.login }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const DEFAULT_BRANCH_EXPR = '${{ github.event.repository.default_branch }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const APP_TOKEN_EXPR = '${{ steps.app-token.outputs.token }}'

const NOTIFY_JOB = 'notify-fro-bot-agent'

describe('docs workflow privilege separation', () => {
  test('the workflow defines exactly the build, deploy and notify jobs', () => {
    const jobs = asRecord(readWorkflow().jobs, 'jobs')
    expect(Object.keys(jobs).sort()).toEqual(['build', 'deploy', NOTIFY_JOB])
  })

  test('only the deploy and notify jobs reference the Fro Bot App credentials and the docs environment', () => {
    const jobs = asRecord(readWorkflow().jobs, 'jobs')
    const secretPattern =
      /FRO_BOT_APPLICATION_ID|FRO_BOT_APPLICATION_PRIVATE_KEY/

    const holders = Object.keys(jobs)
      .filter((name) => secretPattern.test(JSON.stringify(jobs[name])))
      .sort()
    expect(holders).toEqual(['deploy', NOTIFY_JOB])

    const inDocsEnvironment = Object.keys(jobs)
      .filter((name) => getJob(name).environment !== undefined)
      .sort()
    expect(inDocsEnvironment).toEqual(['deploy', NOTIFY_JOB])

    // And nothing outside those jobs (workflow-level env, etc.).
    const { jobs: _jobs, ...rest } = readWorkflow()
    expect(JSON.stringify(rest)).not.toMatch(secretPattern)
  })

  test('deploy declares environment: docs and needs: build', () => {
    const deploy = getJob('deploy')
    expect(deploy.environment).toBe('docs')
    const needs = deploy.needs
    expect(Array.isArray(needs) ? needs : [needs]).toEqual(['build'])
  })

  test('deploy only runs when the build resolved a trusted target', () => {
    const condition = String(getJob('deploy').if ?? '')
    expect(condition).toContain('needs.build.outputs.proceed')
  })

  test("build's permissions are exactly contents: read", () => {
    expect(getJob('build').permissions).toEqual({ contents: 'read' })
  })

  test('no job (or the workflow) grants write permissions', () => {
    const workflow = readWorkflow()
    const jobs = asRecord(workflow.jobs, 'jobs')
    const permissionBlocks = [
      workflow.permissions,
      ...Object.values(jobs).map((job) => asRecord(job, 'job').permissions),
    ]

    for (const block of permissionBlocks) {
      if (block === undefined) continue
      expect(block).not.toBe('write-all')
      for (const value of Object.values(asRecord(block, 'permissions'))) {
        expect(value).not.toBe('write')
      }
    }
  })

  test('deploy grants contents: read only', () => {
    expect(getJob('deploy').permissions).toEqual({ contents: 'read' })
  })

  test('the deploy App token is scoped to fro-bot/systematic with contents: write only', () => {
    const withBlock = asRecord(
      findStep(getSteps('deploy'), 'Create GitHub App token').with,
      'with',
    )
    // Without `repositories` and `permission-*` inputs the token would carry
    // every permission of the installation on every fro-bot repository.
    expect(withBlock.owner).toBe('fro-bot')
    expect(withBlock.repositories).toBe('systematic')
    const permissions = Object.fromEntries(
      Object.entries(withBlock).filter(([key]) =>
        key.startsWith('permission-'),
      ),
    )
    expect(permissions).toEqual({ 'permission-contents': 'write' })
  })

  test('deploy runs no bun install, bun run, npm, or repo scripts', () => {
    const forbidden = /\b(bun|bunx|npm|npx|pnpm|yarn)\b/
    const repoScripts = /(^|[\s"'/])scripts\//m

    for (const step of getSteps('deploy')) {
      const run = runOf(step)
      expect(run).not.toMatch(forbidden)
      expect(run).not.toMatch(repoScripts)
    }
  })

  test('deploy performs the clone / replace / force-push to fro-bot/systematic', () => {
    const run = getSteps('deploy').map(runOf).join('\n')
    expect(run).toContain('fro-bot/systematic.git')
    expect(run).toContain('git push --force origin gh-pages')
  })

  test('deploy downloads the site artifact into docs/dist', () => {
    const download = findStep(getSteps('deploy'), 'Download docs site')
    expect(String(download.uses)).toStartWith('actions/download-artifact@')
    const withBlock = asRecord(download.with, 'download with')
    expect(withBlock.path).toBe('docs/dist')
  })

  test('build uploads docs/dist (including dotfiles) as an artifact', () => {
    const upload = findStep(getSteps('build'), 'Upload docs site')
    expect(String(upload.uses)).toStartWith('actions/upload-artifact@')
    const withBlock = asRecord(upload.with, 'upload with')
    expect(withBlock.path).toBe('docs/dist')
    // .nojekyll and .well-known/ are dotfiles; upload-artifact drops them by default.
    expect(withBlock['include-hidden-files']).toBe(true)
    expect(withBlock['if-no-files-found']).toBe('error')
    // Upload and download must agree on the artifact name.
    const download = findStep(getSteps('deploy'), 'Download docs site')
    expect(asRecord(download.with, 'download with').name).toBe(withBlock.name)
  })

  test('there is no workflow-level concurrency (it would cancel before admission)', () => {
    expect(readWorkflow()).not.toHaveProperty('concurrency')
  })

  test('only the deploy job serializes on docs-deploy, queueing every pending run without cancelling', () => {
    expect(getJob('deploy').concurrency).toEqual({
      group: 'docs-deploy',
      'cancel-in-progress': false,
      queue: 'max',
    })
  })

  test('the build job has no concurrency, so rejected runs cannot cancel a deployment', () => {
    expect(getJob('build')).not.toHaveProperty('concurrency')
  })

  test('every `uses:` is pinned to a 40-hex commit SHA', () => {
    for (const jobName of ['build', 'deploy', NOTIFY_JOB]) {
      for (const step of getSteps(jobName)) {
        if (step.uses === undefined) continue
        expect(String(step.uses)).toMatch(/@[0-9a-f]{40}(\s|$)/)
      }
    }
  })
})

describe('docs workflow triggers', () => {
  test('keeps release: published', () => {
    const on = asRecord(readWorkflow().on, 'on')
    expect(asRecord(on.release, 'release').types).toEqual(['published'])
  })

  test('workflow_dispatch requires a tag input and has no version input', () => {
    const on = asRecord(readWorkflow().on, 'on')
    const dispatch = asRecord(on.workflow_dispatch, 'workflow_dispatch')
    const inputs = asRecord(dispatch.inputs, 'inputs')

    expect(inputs).not.toHaveProperty('version')
    const tag = asRecord(inputs.tag, 'tag input')
    expect(tag.required).toBe(true)
    expect(tag.type).toBe('string')
  })

  test('prereleases are still skipped', () => {
    const condition = String(getJob('build').if ?? '')
    expect(condition).toContain('github.event.release.prerelease')
  })
})

describe('docs workflow build job target validation', () => {
  test('validation is delegated to scripts/validate-release-target.sh and requires the latest release', () => {
    const step = findStep(getSteps('build'), 'Validate release target')
    const env = asRecord(step.env, 'validate env')

    expect(step.id).toBe('target')
    expect(runOf(step)).toContain('validate-release-target.sh')
    // Docs only ever deploy the current latest release.
    expect(env.REQUIRE_LATEST).toBe('true')
    expect(env.GH_TOKEN).toBe(GITHUB_TOKEN_EXPR)
    expect(env.EVENT_NAME).toBe(EVENT_NAME_EXPR)
    expect(env.RELEASE_TAG).toBe(RELEASE_TAG_EXPR)
    expect(env.INPUT_TAG).toBe(INPUT_TAG_EXPR)
    expect(env.RELEASE_AUTHOR).toBe(RELEASE_AUTHOR_EXPR)
  })

  test('the expected author references RELEASE_AUTHOR_LOGIN with the systematic-release[bot] default', () => {
    const step = findStep(getSteps('build'), 'Validate release target')
    const expected = String(asRecord(step.env, 'validate env').EXPECTED_AUTHOR)

    expect(expected).toContain('vars.RELEASE_AUTHOR_LOGIN')
    expect(expected).toContain("'systematic-release[bot]'")
    expect(expected).not.toContain('mrbro-bot')
  })

  test('untrusted inputs reach the script through env, not inline interpolation', () => {
    for (const step of getSteps('build')) {
      expect(runOf(step)).not.toContain('${{')
    }
  })

  test('no run body in any job interpolates step or job outputs inline', () => {
    for (const jobName of ['build', 'deploy', NOTIFY_JOB]) {
      for (const step of getSteps(jobName)) {
        expect(runOf(step)).not.toMatch(/\$\{\{\s*(steps|needs)\./)
      }
    }
  })

  test('the validator is fetched from the workflow commit by sparse checkout, before it runs', () => {
    const steps = getSteps('build')
    const fetch = findStep(steps, 'Fetch release target validator')
    const withBlock = asRecord(fetch.with, 'validator checkout with')

    expect(isCheckoutStep(fetch)).toBe(true)
    expect(withBlock.ref).toBe(DEFAULT_BRANCH_EXPR)
    expect(withBlock['sparse-checkout']).toBe(
      'scripts/validate-release-target.sh',
    )
    expect(withBlock['sparse-checkout-cone-mode']).toBe(false)
    expect(withBlock['persist-credentials']).toBe(false)
    // A separate path, so the later tag checkout is unaffected.
    expect(withBlock.path).toBeTruthy()
    expect(runOf(findStep(steps, 'Validate release target'))).toContain(
      String(withBlock.path),
    )
    expect(
      stepIndex(steps, (s) => s.name === 'Fetch release target validator', 'f'),
    ).toBeLessThan(
      stepIndex(steps, (s) => s.name === 'Validate release target', 'v'),
    )
  })

  test('validation and the npm check live in the script, and both come before the tag checkout', () => {
    const steps = getSteps('build')
    const checkout = stepIndex(
      steps,
      (s) => s.name === 'Checkout',
      'tag checkout',
    )
    expect(
      stepIndex(steps, (s) => s.name === 'Validate release target', 'v'),
    ).toBeLessThan(checkout)
    // No leftover inline gate steps.
    for (const name of [
      'Check release author',
      'Validate release tag',
      'Verify package is published to npm',
    ]) {
      expect(steps.some((s) => s.name === name)).toBe(false)
    }
  })

  test('every step after validation is gated on its proceed output', () => {
    const steps = getSteps('build')
    const validate = stepIndex(
      steps,
      (s) => s.name === 'Validate release target',
      'validate',
    )
    for (const step of steps.slice(validate + 1)) {
      expect(String(step.if ?? '')).toContain(
        "steps.target.outputs.proceed == 'true'",
      )
    }
  })

  test('the build job exposes proceed and tag from the validation step', () => {
    expect(asRecord(getJob('build').outputs, 'outputs')).toEqual({
      proceed: PROCEED_OUTPUT_EXPR,
      tag: TAG_OUTPUT_EXPR,
    })
  })

  test('build checks out the resolved tag without persisting credentials', () => {
    const checkout = findStep(getSteps('build'), 'Checkout')
    const withBlock = asRecord(checkout.with, 'checkout with')

    expect(isCheckoutStep(checkout)).toBe(true)
    expect(withBlock.ref).toBe(TAG_OUTPUT_EXPR)
    expect(withBlock['persist-credentials']).toBe(false)
  })

  test('docs generate and build steps receive the read-only github token', () => {
    const steps = getSteps('build')
    for (const name of ['Generate reference content', 'Build docs']) {
      const env = asRecord(findStep(steps, name).env, `${name} env`)
      expect(env.GH_TOKEN).toBe(GITHUB_TOKEN_EXPR)
    }
  })

  test('the changelog generator receives the validated tag as DOCS_DEPLOY_TAG', () => {
    const steps = getSteps('build')
    const env = asRecord(
      findStep(steps, 'Generate reference content').env,
      'generate env',
    )
    expect(env.DOCS_DEPLOY_TAG).toBe(TAG_OUTPUT_EXPR)
  })

  test('the generate step is the one that runs the changelog generator', () => {
    const run = runOf(findStep(getSteps('build'), 'Generate reference content'))
    expect(run).toBe('bun run docs:generate')
  })

  test('build steps never read raw event inputs for the version', () => {
    const steps = getSteps('build')
    expect(JSON.stringify(steps)).not.toContain('github.event.inputs.version')
    expect(JSON.stringify(steps)).not.toContain('inputs.version')
  })

  test('build runs no git push', () => {
    for (const step of getSteps('build')) {
      expect(runOf(step)).not.toContain('git push')
    }
  })
})

describe('docs workflow deploy freshness (executed)', () => {
  const STEP_NAME = 'Deploy to fro-bot/systematic'

  test('the deploy step receives a separate source-repo read-only token', () => {
    const env = asRecord(
      findStep(getSteps('deploy'), STEP_NAME).env,
      'deploy env',
    )
    expect(env.SOURCE_GH_TOKEN).toBe(GITHUB_TOKEN_EXPR)
    expect(env.GH_TOKEN).not.toBe(GITHUB_TOKEN_EXPR)
  })
})

describe('docs workflow fro-bot/agent Renovate dispatch', () => {
  const TOKEN_STEP = 'Create GitHub App token'
  const DISPATCH_STEP = 'Dispatch Renovate in fro-bot/agent'
  const REPOSITORY_GUARD = "github.repository == 'marcusrbrown/systematic'"

  test('runs after build only, so it neither waits for nor blocks deploy', () => {
    const needs = getJob(NOTIFY_JOB).needs
    expect(Array.isArray(needs) ? needs : [needs]).toEqual(['build'])
    expect(getJob('deploy').needs).toBe('build')
  })

  test('runs only for an admitted release tag', () => {
    const condition = String(getJob(NOTIFY_JOB).if ?? '')
    expect(condition).toContain("needs.build.outputs.proceed == 'true'")
    expect(condition).toContain("needs.build.outputs.tag != ''")
    expect(condition).not.toContain('||')
  })

  test('cannot fail the run, and warns when a step fails', () => {
    expect(getJob(NOTIFY_JOB)['continue-on-error']).toBe(true)

    const steps = getSteps(NOTIFY_JOB)
    const warn = findStep(steps, 'Warn on failed dispatch')
    // Last, so it also reports a failed token mint.
    expect(steps.at(-1)?.name).toBe('Warn on failed dispatch')
    expect(String(warn.if)).toContain('failure()')
    expect(runOf(warn)).toContain('::warning::')
    expect(runOf(warn)).toContain('Actions write on fro-bot/agent')
  })

  test('holds no GITHUB_TOKEN permission', () => {
    expect(getJob(NOTIFY_JOB).permissions).toEqual({})
  })

  test('the App token is scoped to fro-bot/agent with actions: write only', () => {
    const step = findStep(getSteps(NOTIFY_JOB), TOKEN_STEP)
    const deployStep = findStep(getSteps('deploy'), TOKEN_STEP)

    expect(step.uses).toBe(deployStep.uses)
    expect(step.if).toBe(REPOSITORY_GUARD)
    expect(Object.keys(asRecord(step.with, 'with')).sort()).toEqual([
      'app-id',
      'owner',
      'permission-actions',
      'private-key',
      'repositories',
    ])
    expect(step.with).toMatchObject({
      owner: 'fro-bot',
      repositories: 'agent',
      'permission-actions': 'write',
    })
  })

  test('dispatches renovate.yaml on fro-bot/agent at main with that token', () => {
    const step = findStep(getSteps(NOTIFY_JOB), DISPATCH_STEP)

    expect(step.if).toBe(REPOSITORY_GUARD)
    expect(runOf(step)).toBe(
      'gh workflow run renovate.yaml --repo fro-bot/agent --ref main',
    )
    expect(step.env).toEqual({
      GH_TOKEN: APP_TOKEN_EXPR,
    })
  })
})

describe('docs workflow deploy artifact check', () => {
  const STEP_NAME = 'Verify docs artifact'

  test('the artifact check runs after download and before the App token is created', () => {
    const steps = getSteps('deploy')
    const check = stepIndex(steps, (s) => s.name === STEP_NAME, STEP_NAME)
    const download = stepIndex(
      steps,
      (s) => s.name === 'Download docs site',
      'download',
    )
    const token = stepIndex(
      steps,
      (s) => s.name === 'Create GitHub App token',
      'token',
    )

    expect(check).toBeGreaterThan(download)
    expect(check).toBeLessThan(token)
    expect(findStep(steps, STEP_NAME)).not.toHaveProperty('uses')
  })

  test('the copy into the deploy clone excludes .git', () => {
    const deploy = findStep(getSteps('deploy'), 'Deploy to fro-bot/systematic')
    expect(runOf(deploy)).toMatch(/--exclude[= ]'?\.git'?/)
    expect(runOf(deploy)).not.toContain('cp -r ../docs/dist/. .')
  })
})
