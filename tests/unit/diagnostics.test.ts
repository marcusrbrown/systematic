import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  claimDiagnostic,
  type DiagnosticNotice,
  diagnosticKey,
  diagnosticNotice,
  emitDiagnostic,
  MAX_CLAIMED_DIAGNOSTICS,
  releaseDiagnostic,
  resetDiagnosticClaims,
} from '../../src/lib/diagnostics.js'

const PROJECT = '/work/project'

const identity = (subject: string, file?: string) =>
  diagnosticNotice('fixable', 'removed-key', subject, file).identity

beforeEach(resetDiagnosticClaims)
afterEach(resetDiagnosticClaims)

describe('diagnosticNotice', () => {
  test('carries the class, the kind and the subject', () => {
    expect(
      diagnosticNotice('degraded', 'harness-profile-unreadable', 'x.md'),
    ).toEqual({
      noticeClass: 'degraded',
      identity: { kind: 'harness-profile-unreadable', subject: 'x.md' },
    })
  })

  test('names the declaring file when there is one', () => {
    expect(identity('workflow_guard', '/a/systematic.json')).toEqual({
      kind: 'removed-key',
      subject: 'workflow_guard',
      file: '/a/systematic.json',
    })
  })
})

describe('diagnosticKey', () => {
  test('differs by kind, subject, file and project directory', () => {
    const base = identity('workflow_guard', '/a/systematic.json')
    const keys = [
      diagnosticKey(base, PROJECT),
      diagnosticKey({ ...base, kind: 'other' }, PROJECT),
      diagnosticKey({ ...base, subject: 'other' }, PROJECT),
      diagnosticKey({ ...base, file: '/b/systematic.json' }, PROJECT),
      diagnosticKey(identity('workflow_guard'), PROJECT),
      diagnosticKey(base, '/work/other'),
    ]

    expect(new Set(keys).size).toBe(keys.length)
  })

  test('is the same for two spellings of one project directory', () => {
    const base = identity('workflow_guard')

    expect(diagnosticKey(base, `${PROJECT}/`)).toBe(
      diagnosticKey(base, PROJECT),
    )
  })
})

describe('claimDiagnostic', () => {
  test('claims a problem once for each project directory', () => {
    const problem = identity('workflow_guard', '/a/systematic.json')

    expect(claimDiagnostic(problem, PROJECT)).toBe(true)
    expect(claimDiagnostic(problem, PROJECT)).toBe(false)
    expect(claimDiagnostic(problem, '/work/other')).toBe(true)
    expect(claimDiagnostic(problem, '/work/other')).toBe(false)
  })

  test('can be claimed again once released, for that project alone', () => {
    const problem = identity('workflow_guard')
    claimDiagnostic(problem, PROJECT)
    claimDiagnostic(problem, '/work/other')

    releaseDiagnostic(problem, PROJECT)

    expect(claimDiagnostic(problem, PROJECT)).toBe(true)
    expect(claimDiagnostic(problem, '/work/other')).toBe(false)
  })

  test('holds the claim across a second copy of the module', async () => {
    const problem = identity('workflow_guard')
    claimDiagnostic(problem, PROJECT)
    const specifier = '../../src/lib/diagnostics.ts?second-copy'
    const copy = (await import(specifier)) as {
      claimDiagnostic: typeof claimDiagnostic
    }

    expect(copy.claimDiagnostic).not.toBe(claimDiagnostic)
    expect(copy.claimDiagnostic(problem, PROJECT)).toBe(false)
  })

  test('claims no new problem past the bound, until reset', () => {
    for (let index = 0; index < MAX_CLAIMED_DIAGNOSTICS; index += 1) {
      expect(claimDiagnostic(identity(`key-${index}`), PROJECT)).toBe(true)
    }

    expect(claimDiagnostic(identity('one-more'), PROJECT)).toBe(false)

    resetDiagnosticClaims()
    expect(claimDiagnostic(identity('one-more'), PROJECT)).toBe(true)
  })
})

describe('emitDiagnostic', () => {
  const notice = diagnosticNotice('fixable', 'kind', 'subject')

  test('prints the line when there is no reporter', () => {
    const printed: unknown[][] = []

    emitDiagnostic(undefined, (...args) => printed.push(args), 'line', notice)

    expect(printed).toEqual([['line']])
  })

  test('hands the line to the reporter instead of printing it', () => {
    const printed: string[] = []
    const reported: [string, DiagnosticNotice][] = []

    emitDiagnostic(
      (line, given) => reported.push([line, given]),
      (line) => printed.push(line),
      'line',
      notice,
    )

    expect(reported).toEqual([['line', notice]])
    expect(printed).toEqual([])
  })

  test('drops a reporter that throws', () => {
    const printed: string[] = []

    expect(() =>
      emitDiagnostic(
        () => {
          throw new Error('sink broke')
        },
        (line) => printed.push(line),
        'line',
        notice,
      ),
    ).not.toThrow()
    expect(printed).toEqual([])
  })
})
