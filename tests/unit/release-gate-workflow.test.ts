import { describe, expect, test } from 'bun:test'

import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'
import {
  asArray,
  asRecord,
  findStep,
  getJob,
  getSteps,
  readSource,
  readWorkflow,
  runOf,
} from '../helpers/release-gate-workflow-shared.js'

const SETTINGS_PATH = path.resolve(process.cwd(), '.github/settings.yml')

function serialized(jobId: string): string {
  return JSON.stringify(getJob(jobId))
}

const SCHEDULE_AND_DISPATCH = ['schedule', 'workflow_dispatch']
const PREDICATE_TYPE =
  'https://github.com/marcusrbrown/systematic/attestations/release-gate-approval/v1'

// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const GITHUB_TOKEN_EXPR = '${{ github.token }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const FRO_BOT_PAT_EXPR = '${{ secrets.FRO_BOT_PAT }}'
// biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
const RELEASE_HOLD_EXPR = '${{ vars.RELEASE_HOLD }}'

describe('release-gate workflow triggers', () => {
  test('triggers are exactly schedule and workflow_dispatch', () => {
    const on = asRecord(readWorkflow().on, 'on')
    expect(Object.keys(on).sort()).toEqual(SCHEDULE_AND_DISPATCH)
  })

  test('schedule fires Wednesday and Sunday only', () => {
    const on = asRecord(readWorkflow().on, 'on')
    const schedule = asArray(on.schedule, 'schedule')
    expect(schedule).toEqual([{ cron: '0 15 * * 0,3' }])
  })

  test('workflow_dispatch takes no inputs', () => {
    const on = asRecord(readWorkflow().on, 'on')
    const dispatch = on.workflow_dispatch
    if (dispatch === null || dispatch === undefined) return
    expect(asRecord(dispatch, 'workflow_dispatch')).not.toHaveProperty('inputs')
  })

  test('top-level permissions are empty', () => {
    expect(readWorkflow().permissions).toEqual({})
  })

  test('concurrency is a single non-cancelling release-gate group', () => {
    expect(readWorkflow().concurrency).toEqual({
      group: 'release-gate',
      'cancel-in-progress': false,
    })
  })

  test('the workflow has exactly decide, approve and attest jobs', () => {
    expect(Object.keys(asRecord(readWorkflow().jobs, 'jobs')).sort()).toEqual([
      'approve',
      'attest',
      'decide',
    ])
  })
})

describe('release-gate decide job', () => {
  test('on dispatch both actor and triggering_actor must be marcusrbrown', () => {
    expect(getJob('decide').if).toBe(
      "github.event_name == 'schedule' || (github.actor == 'marcusrbrown' && github.triggering_actor == 'marcusrbrown')",
    )
  })

  test('permissions are read-only', () => {
    expect(getJob('decide').permissions).toEqual({
      contents: 'read',
      'pull-requests': 'read',
      checks: 'read',
    })
  })

  test('checkout drops credentials, then installs frozen and runs gate-decide', () => {
    const steps = getSteps('decide')
    const checkout = steps.find((s) =>
      String(s.uses ?? '').startsWith('actions/checkout@'),
    )
    expect(
      asRecord(checkout?.with, 'checkout with')['persist-credentials'],
    ).toBe(false)
    expect(
      steps.some((s) => String(s.uses ?? '').startsWith('oven-sh/setup-bun@')),
    ).toBe(true)
    expect(
      steps.some((s) => runOf(s).includes('bun install --frozen-lockfile')),
    ).toBe(true)
  })

  test('gate-decide gets the read-only workflow token and the hold variable', () => {
    const step = findStep('decide', 'Decide')
    expect(runOf(step)).toContain(
      'bun scripts/release/gate-decide.ts --out "$RUNNER_TEMP/gate"',
    )
    const env = asRecord(step.env, 'decide env')
    expect(env.GH_TOKEN).toBe(GITHUB_TOKEN_EXPR)
    expect(env.RELEASE_HOLD).toBe(RELEASE_HOLD_EXPR)
  })

  test('gate-decide reads the release App login from the one shared variable', () => {
    const env = asRecord(findStep('decide', 'Decide').env, 'decide env')
    expect(env.RELEASE_APP_LOGIN).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the literal workflow expression
      "${{ vars.RELEASE_AUTHOR_LOGIN || 'systematic-release[bot]' }}",
    )
  })

  test('outputs kind, pr, head-sha and version are exposed', () => {
    expect(
      Object.keys(asRecord(getJob('decide').outputs, 'outputs')).sort(),
    ).toEqual(['head-sha', 'kind', 'pr', 'version'])
  })

  test('has no write permission and no secrets', () => {
    expect(
      Object.values(asRecord(getJob('decide').permissions, 'p')),
    ).not.toContain('write')
    expect(serialized('decide')).not.toContain('secrets.')
  })
})

describe('release-gate approve job', () => {
  test('runs only when decide asked to approve, with empty permissions', () => {
    const job = getJob('approve')
    expect(job.needs).toBe('decide')
    expect(job.if).toBe("needs.decide.outputs.kind == 'approve'")
    expect(job.permissions).toEqual({})
  })

  test('the fro-bot PAT reaches the approve step through env, without the hold', () => {
    const env = asRecord(findStep('approve', 'Approve').env, 'approve env')
    expect(env.GH_TOKEN).toBe(FRO_BOT_PAT_EXPR)
    expect(env).toHaveProperty('PR')
    expect(env).toHaveProperty('HEAD_SHA')
    expect(env).not.toHaveProperty('RELEASE_HOLD')
    expect(serialized('approve')).not.toContain('RELEASE_HOLD')
  })

  test('never reads repository variables (hold is enforced by decide and publish)', () => {
    expect(serialized('approve')).not.toContain('actions/variables')
  })

  test('exposes the approved output', () => {
    expect(asRecord(getJob('approve').outputs, 'outputs')).toHaveProperty(
      'approved',
    )
  })

  test('uploads the subject file as release-approval', () => {
    const upload = getSteps('approve').find((s) =>
      String(s.uses ?? '').startsWith('actions/upload-artifact@'),
    )
    expect(asRecord(upload?.with, 'upload with').name).toBe('release-approval')
  })
})

describe('release-gate attest job', () => {
  test('runs only after an approval, with just OIDC and attestation write', () => {
    const job = getJob('attest')
    expect(job.needs).toBe('approve')
    expect(job.if).toBe("needs.approve.outputs.approved == 'true'")
    expect(job.permissions).toEqual({
      'id-token': 'write',
      attestations: 'write',
    })
  })

  test('is exactly download then attest, with the approval predicate', () => {
    const steps = getSteps('attest')
    expect(steps).toHaveLength(2)

    const [download, attest] = steps
    expect(String(download?.uses)).toStartWith('actions/download-artifact@')
    expect(asRecord(download?.with, 'download with').name).toBe(
      'release-approval',
    )

    expect(String(attest?.uses)).toStartWith('actions/attest@')
    const withBlock = asRecord(attest?.with, 'attest with')
    expect(String(withBlock['subject-path'])).toEndWith('approval.json')
    expect(withBlock['predicate-type']).toBe(PREDICATE_TYPE)
    expect(withBlock.predicate).toBe('{}')
  })
})

describe('release-gate credential isolation', () => {
  test('only approve references FRO_BOT_PAT', () => {
    expect(serialized('approve')).toContain('FRO_BOT_PAT')
    expect(serialized('decide')).not.toContain('FRO_BOT_PAT')
    expect(serialized('attest')).not.toContain('FRO_BOT_PAT')
    expect(readSource().match(/FRO_BOT_PAT/g)).toHaveLength(1)
  })

  test('only attest has id-token or attestations write', () => {
    for (const id of ['decide', 'approve']) {
      const permissions = JSON.stringify(getJob(id).permissions)
      expect(permissions).not.toContain('id-token')
      expect(permissions).not.toContain('attestations')
    }
    expect(JSON.stringify(readWorkflow().permissions)).not.toContain('write')
  })

  test.each(['approve', 'attest'])(
    '%s runs no checkout, no bun and no repository scripts',
    (id) => {
      const text = serialized(id)
      expect(text).not.toContain('actions/checkout')
      expect(text).not.toMatch(/\bbun\b/)
      expect(text).not.toContain('scripts/')
    },
  )

  test('untrusted values reach `run:` only through env, never inline expressions', () => {
    for (const id of ['decide', 'approve', 'attest']) {
      for (const step of getSteps(id)) {
        expect(runOf(step)).not.toContain('${{')
      }
    }
  })

  test('every `uses:` is pinned to a 40-hex commit SHA', () => {
    let seen = 0
    for (const id of ['decide', 'approve', 'attest']) {
      for (const step of getSteps(id)) {
        if (step.uses === undefined) continue
        seen += 1
        expect(String(step.uses)).toMatch(/@[0-9a-f]{40}(\s|$)/)
      }
    }
    expect(seen).toBeGreaterThan(0)
  })
})

describe('release-gate required checks', () => {
  function workflowChecks(): string[] {
    const run = runOf(findStep('decide', 'Decide'))
    return [...run.matchAll(/--required-check "([^"]+)"/g)].map(
      (m) => m[1] ?? '',
    )
  }

  test('equals the branch-protection contexts', () => {
    const settings = asRecord(
      yaml.load(fs.readFileSync(SETTINGS_PATH, 'utf8')),
      'settings',
    )
    const main = asArray(settings.branches, 'branches')
      .map((b) => asRecord(b, 'branch'))
      .find((b) => b.name === 'main')
    const protection = asRecord(main?.protection, 'protection')
    const contexts = asArray(
      asRecord(protection.required_status_checks, 'checks').contexts,
      'contexts',
    ).map(String)

    expect([...workflowChecks()].sort()).toEqual([...contexts].sort())
  })
})
