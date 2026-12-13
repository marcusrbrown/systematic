/**
 * Fixture tests for the pre-registered `ce:connect` evaluation.
 *
 * The evaluation itself runs by hand against checkouts and model runs that stay
 * outside the repository. What lives in the repository, and what these tests pin,
 * is the part that must not drift once it is registered: the synthetic corpora
 * the helper reads, and the absence of private corpus text from every committed
 * file.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { extractRule } from '../../src/lib/connect-helper-core.js'
import {
  findLeaks,
  type Json,
  readPrivateTerms,
} from '../helpers/connect-eval-fixture.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const MANUAL_DIR = path.join(ROOT, 'tests/manual/connect-eval')
const FIXTURE_DIR = path.join(ROOT, 'tests/fixtures/connect-eval')
const SYNTHETIC_DIR = path.join(FIXTURE_DIR, 'synthetic')
const MANIFEST_FILE = path.join(SYNTHETIC_DIR, 'manifest.json')

function readJson(file: string): Json {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Json
}

function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out.sort()
}

function committedEvalFiles(): Record<string, string> {
  const files: Record<string, string> = {}
  for (const dir of [MANUAL_DIR, FIXTURE_DIR]) {
    for (const file of listFiles(dir)) {
      files[path.relative(ROOT, file)] = fs.readFileSync(file, 'utf8')
    }
  }
  return files
}

interface ManifestEntry {
  readonly id: string
  readonly docs: readonly string[]
}

interface Manifest {
  readonly schemaVersion: number
  readonly root: string
  readonly seeds: readonly ManifestEntry[]
  readonly controls: readonly ManifestEntry[]
}

describe('synthetic corpora', () => {
  const manifest = readJson(MANIFEST_FILE) as unknown as Manifest
  const entries = [...manifest.seeds, ...manifest.controls]

  test('every document gives the helper a full rule: applies_when, Guidance and Prevention', () => {
    for (const entry of entries) {
      for (const doc of entry.docs) {
        const text = fs.readFileSync(
          path.join(SYNTHETIC_DIR, manifest.root, doc),
          'utf8',
        )
        const rule = extractRule(text, {
          project: '/synthetic',
          path: `${manifest.root}/${doc}`,
          sha256: '0'.repeat(64),
        })
        expect({
          doc,
          missing: rule.missing,
          parseError: rule.parseError,
        }).toEqual({
          doc,
          missing: [],
          parseError: false,
        })
        expect(rule.title).toBeDefined()
      }
    }
  })
})

describe('leak check', () => {
  test('a planted private corpus string fails', () => {
    const hits = findLeaks(
      { 'tests/fixtures/connect-eval/labels.json': 'see PLANTED-PRIVATE-SLUG' },
      ['PLANTED-PRIVATE-SLUG'],
    )
    expect(hits).toEqual([
      'tests/fixtures/connect-eval/labels.json: PLANTED-PRIVATE-SLUG',
    ])
  })

  test('a clean file passes', () => {
    expect(findLeaks({ 'a.md': 'nothing private here' }, ['PLANTED'])).toEqual(
      [],
    )
  })

  test('the built-in patterns catch a home path and a scratch path', () => {
    const hits = findLeaks(
      {
        'a.md': 'checkout at /Users/someone/src/project',
        'b.md': 'kept in .cache/systematic-scratch/anything',
      },
      [],
    )
    expect(hits).toHaveLength(2)
  })

  test('no committed evaluation file carries a private string, a home path or a scratch path', () => {
    const terms = readPrivateTerms(process.env.CONNECT_EVAL_PRIVATE_TERMS_FILE)
    expect(findLeaks(committedEvalFiles(), terms)).toEqual([])
  })

  test('the test and its helper carry no private term either', () => {
    const terms = readPrivateTerms(process.env.CONNECT_EVAL_PRIVATE_TERMS_FILE)
    const own = [
      'tests/unit/connect-eval-fixture.test.ts',
      'tests/helpers/connect-eval-fixture.ts',
    ]
    const files = Object.fromEntries(
      own.map((rel) => [rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')]),
    )
    expect(findLeaks(files, terms, { builtin: false })).toEqual([])
  })

  test('no committed evaluation file names an internal plan id', () => {
    const idPattern = /\b(?:KTD|AE|R|U)\d{1,2}\b/
    const offenders = Object.entries(committedEvalFiles())
      .filter(([, content]) => idPattern.test(content))
      .map(([file]) => file)
    expect(offenders).toEqual([])
  })
})
