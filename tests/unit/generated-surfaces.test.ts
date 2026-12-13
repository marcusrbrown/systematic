/**
 * Tests for scripts/lib/generated-surfaces.ts (U3): the ordered list of
 * generated surfaces, the downstream closure, and the git change-set logic.
 *
 * Two kinds of tests live here:
 *   - Coverage guards against the REAL repo (R16, R17, forward-order, literal
 *     paths vs the generators' exported constants). These read git state and
 *     source files but write nothing.
 *   - Behaviour tests with fakes: temp git repos built with the shared
 *     git-worktree fixtures (which strip `GIT_*`) and fake surface lists.
 *     Nothing here writes a tracked file.
 */

import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { CE_CONNECT_HELPER_RELATIVE_PATH } from '../../scripts/generate-ce-connect-helper.js'
import { CE_REVIEW_VALIDATOR_RELATIVE_PATH } from '../../scripts/generate-ce-review-validator.js'
import { BUNDLED_NAMES_RELATIVE_PATH } from '../../scripts/generate-config-schema.js'
import {
  FINDINGS_SCHEMA_RELATIVE_PATH,
  PIPELINE_SCHEMA_RELATIVE_PATH,
  REVIEW_SCHEMA_RELATIVE_PATH,
  REVIEWER_RETURN_SCHEMA_RELATIVE_PATH,
} from '../../scripts/generate-review-artifact-schema.js'
import {
  checkPreflight,
  deriveClosureEdges,
  expandOutputs,
  findBackwardEdges,
  formatAffectedSurface,
  formatDriftSummary,
  formatNothingToRegenerate,
  formatPreflightFailure,
  formatRegenFailure,
  formatSurfaceResult,
  GENERATED_SURFACES,
  type GeneratedSurface,
  isChangeSetError,
  literalPrefix,
  matchesGlob,
  resolveScriptFile,
  selectAffected,
} from '../../scripts/lib/generated-surfaces.js'
import { fake, names } from '../helpers/generated-surfaces-shared.js'
import { cleanupTempDirs, makeDir, ROOT_DIR } from './git-worktree-fixtures.js'

afterEach(() => {
  cleanupTempDirs()
})

// The quoted check-mode literal, built so this file's own text is irrelevant
// (tests are not scanned by the coverage rule anyway).
const CHECK_LITERAL = `'${'--check'}'`

// ── The real list ───────────────────────────────────────────────────────────

describe('GENERATED_SURFACES', () => {
  test('holds the eight surfaces in regeneration order', () => {
    expect(names(GENERATED_SURFACES)).toEqual([
      'agent-browser',
      'schema',
      'config-reference',
      'review-schemas',
      'validator',
      'connect-helper',
      'pi-personas',
      'host-locks',
    ])
  })

  test('declares commands as package-script names that exist', () => {
    const scripts = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'),
    ).scripts as Record<string, string>
    for (const s of GENERATED_SURFACES) {
      expect(scripts[s.regenScript]).toBeDefined()
      expect(scripts[s.checkScript]).toBeDefined()
    }
  })

  test('uses brace-free paths; only two outputs keep a glob', () => {
    for (const s of GENERATED_SURFACES) {
      for (const p of [...s.outputs, ...s.triggers]) {
        expect(p).not.toMatch(/[{}]/)
      }
    }
    const globbedOutputs = GENERATED_SURFACES.flatMap((s) =>
      s.outputs.filter((o) => o.includes('*')),
    )
    expect(globbedOutputs.sort()).toEqual([
      'docs/public/schemas/v*/systematic-config.schema.json',
      'tests/fixtures/pi-subagents-personas/**',
    ])
  })

  test('literal outputs equal the generators exported path constants', () => {
    const outputsOf = (name: string) =>
      GENERATED_SURFACES.find((s) => s.name === name)?.outputs ?? []
    expect([...outputsOf('review-schemas')].sort()).toEqual(
      [
        REVIEW_SCHEMA_RELATIVE_PATH,
        FINDINGS_SCHEMA_RELATIVE_PATH,
        REVIEWER_RETURN_SCHEMA_RELATIVE_PATH,
        PIPELINE_SCHEMA_RELATIVE_PATH,
      ].sort(),
    )
    expect(outputsOf('validator')).toEqual([CE_REVIEW_VALIDATOR_RELATIVE_PATH])
    expect(outputsOf('connect-helper')).toEqual([
      CE_CONNECT_HELPER_RELATIVE_PATH,
    ])
    expect(outputsOf('schema')).toContain(BUNDLED_NAMES_RELATIVE_PATH)
  })

  test('the lib never contains the quoted check-mode literal', () => {
    const text = fs.readFileSync(
      path.join(ROOT_DIR, 'scripts/lib/generated-surfaces.ts'),
      'utf8',
    )
    expect(text).not.toContain(CHECK_LITERAL)
  })
})

// ── R17: generators with a check mode all have an entry (bidirectional) ────

function findCheckModeFiles(rootDir: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '__tests__') {
          continue
        }
        walk(full)
      } else if (
        /\.(ts|mts|js|mjs)$/.test(entry.name) &&
        !/\.(test|spec)\./.test(entry.name) &&
        fs.readFileSync(full, 'utf8').includes(CHECK_LITERAL)
      ) {
        found.push(path.relative(rootDir, full))
      }
    }
  }
  for (const base of ['scripts', 'docs/scripts']) {
    const dir = path.join(rootDir, base)
    if (fs.existsSync(dir)) {
      walk(dir)
    }
  }
  return found.sort()
}

function r17Diff(rootDir: string, surfaces: readonly GeneratedSurface[]) {
  const withLiteral = findCheckModeFiles(rootDir)
  const targets = surfaces.map((s) => ({
    surface: s.name,
    file: resolveScriptFile(rootDir, s.checkScript),
  }))
  const targetFiles = targets.flatMap((t) =>
    t.file === undefined ? [] : [t.file],
  )
  return {
    withLiteral,
    unregistered: withLiteral.filter((f) => !targetFiles.includes(f)),
    noLiteral: targets
      .filter((t) => t.file === undefined || !withLiteral.includes(t.file))
      .map((t) => t.surface),
  }
}

describe('R17 generators with a check mode', () => {
  test('the real repo: both directions agree, and there are eight', () => {
    const diff = r17Diff(ROOT_DIR, GENERATED_SURFACES)
    expect(diff.unregistered).toEqual([])
    expect(diff.noLiteral).toEqual([])
    expect(diff.withLiteral).toHaveLength(8)
  })

  function tempProject(files: Record<string, string>, scripts: object) {
    const dir = makeDir('surfaces-r17-')
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts }),
    )
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, rel), content)
    }
    return dir
  }

  test('a file with the literal and no entry fails the first direction', () => {
    const dir = tempProject(
      {
        'scripts/a.ts': `if (x === ${CHECK_LITERAL}) {}\n`,
        'scripts/b.ts': `if (x === ${CHECK_LITERAL}) {}\n`,
      },
      { 'a:drift': 'bun scripts/a.ts --check' },
    )
    const diff = r17Diff(dir, [fake('a', [], [])].map(withCheck('a:drift')))
    expect(diff.unregistered).toEqual(['scripts/b.ts'])
    expect(diff.noLiteral).toEqual([])
  })

  test('an entry whose target lacks the literal fails the second direction', () => {
    const dir = tempProject(
      {
        'scripts/a.ts': `if (x === ${CHECK_LITERAL}) {}\n`,
        'scripts/b.ts': 'export {}\n',
      },
      { 'a:drift': 'bun scripts/a.ts', 'b:drift': 'bun scripts/b.ts' },
    )
    const diff = r17Diff(dir, [
      withCheck('a:drift')(fake('a', [], [])),
      withCheck('b:drift')(fake('b', [], [])),
    ])
    expect(diff.noLiteral).toEqual(['b'])
    expect(diff.unregistered).toEqual([])
  })

  test('test files and nested docs/scripts are handled', () => {
    const dir = tempProject(
      {
        'docs/scripts/g.ts': `x(${CHECK_LITERAL})\n`,
        'scripts/g.test.ts': `x(${CHECK_LITERAL})\n`,
      },
      { 'g:drift': 'bun docs/scripts/g.ts --check' },
    )
    const diff = r17Diff(dir, [withCheck('g:drift')(fake('g', [], []))])
    expect(diff.withLiteral).toEqual(['docs/scripts/g.ts'])
    expect(diff.unregistered).toEqual([])
    expect(diff.noLiteral).toEqual([])
  })

  test('resolveScriptFile returns undefined for unknown or non-file scripts', () => {
    const dir = tempProject({}, { 'x:run': 'tsc --noEmit' })
    expect(resolveScriptFile(dir, 'x:run')).toBeUndefined()
    expect(resolveScriptFile(dir, 'missing')).toBeUndefined()
  })
})

function withCheck(checkScript: string) {
  return (s: GeneratedSurface): GeneratedSurface => ({ ...s, checkScript })
}

// ── Closure ─────────────────────────────────────────────────────────────────

describe('closure edges', () => {
  test('an expanded output path is matched against a trigger glob', () => {
    const a = fake('a', ['gen/out.txt'], ['src/**'])
    const b = fake('b', ['b/out.txt'], ['gen/*.txt'])
    const edges = deriveClosureEdges([a, b], ['gen/out.txt', 'src/x.ts'])
    expect(edges).toEqual([{ from: 'a', to: 'b' }])
  })

  test('a glob output links to a literal trigger through a real path', () => {
    const a = fake('a', ['gen/*.json'], ['src/**'])
    const b = fake('b', ['b.txt'], ['gen/one.json'])
    expect(
      deriveClosureEdges([a, b], ['gen/one.json', 'gen/two.json']),
    ).toEqual([{ from: 'a', to: 'b' }])
  })

  test('patterns that never share a real path are not linked', () => {
    const a = fake('a', ['gen/*.json'], ['src/**'])
    const b = fake('b', ['b.txt'], ['gen/**/*.md'])
    // Both patterns "overlap" textually under gen/, but no real file is both.
    expect(
      deriveClosureEdges([a, b], ['gen/one.json', 'gen/docs/readme.md']),
    ).toEqual([])
  })

  test('self-edges are ignored', () => {
    const a = fake('a', ['ATTRIBUTIONS.md'], ['ATTRIBUTIONS.md'])
    expect(deriveClosureEdges([a], ['ATTRIBUTIONS.md'])).toEqual([])
    const picked = selectAffected([a], ['ATTRIBUTIONS.md'], ['ATTRIBUTIONS.md'])
    expect(names(picked.direct)).toEqual(['a'])
    expect(picked.downstream).toEqual([])
  })

  test('downstream follows transitive chains, in list order', () => {
    const a = fake('a', ['a.out'], ['a.in'])
    const b = fake('b', ['b.out'], ['a.out'])
    const c = fake('c', ['c.out'], ['b.out'])
    const d = fake('d', ['d.out'], ['unrelated'])
    const files = ['a.in', 'a.out', 'b.out', 'c.out', 'd.out', 'unrelated']
    const picked = selectAffected([a, b, c, d], ['a.in'], files)
    expect(names(picked.direct)).toEqual(['a'])
    expect(names(picked.downstream)).toEqual(['b', 'c'])
  })

  test('a surface that is both a direct match and downstream is direct only', () => {
    const a = fake('a', ['a.out'], ['a.in'])
    const b = fake('b', ['b.out'], ['a.out', 'b.in'])
    const files = ['a.in', 'a.out', 'b.in', 'b.out']
    const picked = selectAffected([a, b], ['a.in', 'b.in'], files)
    expect(names(picked.direct)).toEqual(['a', 'b'])
    expect(picked.downstream).toEqual([])
  })

  test('a misordered fake list is reported, so the check is not vacuous', () => {
    const upstream = fake('upstream', ['gen/out.txt'], ['src/a.ts'])
    const downstream = fake('downstream', ['d.out'], ['gen/out.txt'])
    const files = ['src/a.ts', 'gen/out.txt', 'd.out']
    const good = [upstream, downstream]
    const bad = [downstream, upstream]
    expect(findBackwardEdges(good, deriveClosureEdges(good, files))).toEqual([])
    expect(findBackwardEdges(bad, deriveClosureEdges(bad, files))).toEqual([
      { from: 'upstream', to: 'downstream' },
    ])
  })
})

describe('globs and prefixes', () => {
  test('literalPrefix is the text before the first star', () => {
    expect(
      literalPrefix('docs/public/schemas/v*/systematic-config.schema.json'),
    ).toBe('docs/public/schemas/v')
    expect(literalPrefix('tests/fixtures/pi-subagents-personas/**')).toBe(
      'tests/fixtures/pi-subagents-personas/',
    )
    expect(literalPrefix('ATTRIBUTIONS.md')).toBe('ATTRIBUTIONS.md')
    expect(literalPrefix('*.md')).toBe('')
  })

  test('matchesGlob matches dotfile directories and spaces', () => {
    expect(matchesGlob('.github/**', '.github/workflows/main.yaml')).toBe(true)
    expect(matchesGlob('skills/**', 'skills/new skill/SKILL.md')).toBe(true)
    expect(matchesGlob('agents/**/*.md', 'agents/review/x.md')).toBe(true)
    expect(matchesGlob('agents/**/*.md', 'skills/x.md')).toBe(false)
  })

  test('expandOutputs matches globs and literals against the file list', () => {
    const s = fake('s', ['gen/v*/schema.json', 'lit.txt', 'gone.txt'], [])
    expect(
      expandOutputs(s, ['gen/v3/schema.json', 'gen/v4/schema.json', 'lit.txt']),
    ).toEqual(['gen/v3/schema.json', 'gen/v4/schema.json', 'lit.txt'])
  })
})

describe('resolveChangeSet', () => {
  test('isChangeSetError accepts only the typed error from resolveChangeSet', () => {
    expect(isChangeSetError(new Error('plain'))).toBe(false)
    expect(isChangeSetError(null)).toBe(false)
    expect(isChangeSetError('missing-ref')).toBe(false)
    expect(
      isChangeSetError(
        Object.assign(new Error('x'), {
          kind: 'other',
          ref: 'r',
          shallow: false,
        }),
      ),
    ).toBe(false)
    expect(
      isChangeSetError(
        Object.assign(new Error('x'), {
          kind: 'missing-ref',
          ref: 'origin/main',
          shallow: false,
        }),
      ),
    ).toBe(true)
  })
})

describe('affected selection in a temp repo', () => {
  test('a SKILL.md at any depth matches a trigger of the schema surface', () => {
    const schema = GENERATED_SURFACES.find((s) => s.name === 'schema')
    if (schema === undefined) {
      throw new Error('schema surface missing')
    }
    for (const file of [
      'skills/one/SKILL.md',
      'skills/group/two/SKILL.md',
      'skills/a/b/three/SKILL.md',
    ]) {
      expect(schema.triggers.some((t) => matchesGlob(t, file))).toBe(true)
    }
  })

  test('the exclude matcher module triggers the schema and config-reference surfaces', () => {
    for (const surface of ['schema', 'config-reference']) {
      const found = GENERATED_SURFACES.find((s) => s.name === surface)
      if (found === undefined) {
        throw new Error(`${surface} surface missing`)
      }
      expect(found.triggers).toContain('src/lib/search-exclude.ts')
      expect(
        found.triggers.some((t) => matchesGlob(t, 'src/lib/search-exclude.ts')),
      ).toBe(true)
    }
  })

  test('the pin reader module triggers the connect helper surface', () => {
    const found = GENERATED_SURFACES.find((s) => s.name === 'connect-helper')
    if (found === undefined) {
      throw new Error('connect-helper surface missing')
    }
    expect(found.triggers).toContain('src/lib/connect-pins.ts')
  })

  test('an output glob match selects the surface, as a trigger match does', () => {
    const surfaces = [fake('x', ['gen/*.txt'], ['src/x.ts'])]
    const picked = selectAffected(
      surfaces,
      ['gen/one.txt'],
      ['gen/one.txt', 'src/x.ts'],
    )
    expect(names(picked.direct)).toEqual(['x'])
  })
})

// ── Preflight ───────────────────────────────────────────────────────────────

describe('checkPreflight', () => {
  function installLayout(rootDir: string, parts: readonly string[]) {
    for (const part of parts) {
      const target = path.join(rootDir, part)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, '')
    }
  }

  test('passes when biome and zod are installed', () => {
    const dir = makeDir('surfaces-pre-')
    installLayout(dir, [
      'node_modules/.bin/biome',
      'node_modules/zod/package.json',
    ])
    expect(checkPreflight(dir)).toEqual({ ok: true, missing: [] })
  })

  test('reports a missing biome', () => {
    const dir = makeDir('surfaces-pre-')
    installLayout(dir, ['node_modules/zod/package.json'])
    const result = checkPreflight(dir)
    expect(result.ok).toBe(false)
    expect(result.missing).toEqual(['node_modules/.bin/biome'])
    expect(formatPreflightFailure(result.missing)).toContain('run bun install')
    expect(formatPreflightFailure(result.missing)).toContain(
      'node_modules/.bin/biome',
    )
  })

  test('reports a missing zod', () => {
    const dir = makeDir('surfaces-pre-')
    installLayout(dir, ['node_modules/.bin/biome'])
    expect(checkPreflight(dir).missing).toEqual(['node_modules/zod'])
  })

  test('reports both when there is no node_modules at all', () => {
    const dir = makeDir('surfaces-pre-')
    const result = checkPreflight(dir)
    expect(result.ok).toBe(false)
    expect(result.missing).toEqual([
      'node_modules/.bin/biome',
      'node_modules/zod',
    ])
  })
})

// ── Formatters ──────────────────────────────────────────────────────────────

describe('report formatters', () => {
  const [first, second, third] = [
    fake('one', [], []),
    fake('two', [], []),
    fake('three', [], []),
  ]

  test('a passing surface is one line', () => {
    expect(
      formatSurfaceResult({ surface: first, passed: true, output: 'noise' }),
    ).toBe('[PASS] one')
  })

  test('a failing surface shows indented child output and a fix line', () => {
    const text = formatSurfaceResult({
      surface: first,
      passed: false,
      output: 'line a\nline b\n',
    })
    expect(text.split('\n')).toEqual([
      '[FAIL] one',
      '    line a',
      '    line b',
      '  fix: bun run one:generate',
    ])
  })

  test('a failing surface with no output still shows the fix line', () => {
    expect(
      formatSurfaceResult({ surface: first, passed: false, output: '' }).split(
        '\n',
      ),
    ).toEqual(['[FAIL] one', '  fix: bun run one:generate'])
  })

  describe('after a shrink refusal', () => {
    // The text the schema generator prints. Pinned against its source below.
    const SHRINK_OUTPUT =
      'Error: bundled-agent count shrank from 40 to 39. If this is an intentional removal, regenerate with `bun scripts/generate-config-schema.ts --allow-shrink`.\n'
    const SHRINK_FIX =
      '  fix: bun scripts/generate-config-schema.ts --allow-shrink (an agent or skill was removed; run once, then rerun)'

    test('the matched phrase is still in the schema generator', () => {
      const source = fs.readFileSync(
        path.join(ROOT_DIR, 'scripts/generate-config-schema.ts'),
        'utf8',
      )
      expect(source).toContain('bundled-agent count shrank from')
      expect(source).toContain('bundled-skill count shrank from')
    })

    test('a failing check gets the --allow-shrink fix line instead of the regen command', () => {
      const lines = formatSurfaceResult({
        surface: first,
        passed: false,
        output: SHRINK_OUTPUT,
      }).split('\n')
      expect(lines.at(-1)).toBe(SHRINK_FIX)
      expect(lines.join('\n')).not.toContain('fix: bun run one:generate')
      expect(lines.join('\n')).toContain('count shrank from 40 to 39')
    })

    test('the skill-count variant is recognised too', () => {
      const text = formatSurfaceResult({
        surface: first,
        passed: false,
        output: 'Error: bundled-skill count shrank from 90 to 89.\n',
      })
      expect(text).toContain('--allow-shrink')
    })

    test('an ordinary failure keeps the normal fix line', () => {
      const text = formatSurfaceResult({
        surface: first,
        passed: false,
        output: 'Schema drift: file is out of date\n',
      })
      expect(text.split('\n').at(-1)).toBe('  fix: bun run one:generate')
      expect(text).not.toContain('--allow-shrink')
    })

    test('a regen failure with the shrink text gets the same fix line', () => {
      const text = formatRegenFailure({
        failed: first,
        output: SHRINK_OUTPUT,
        completed: [],
        notRun: [second],
      })
      expect(text.split('\n')).toContain(SHRINK_FIX)
    })

    test('an ordinary regen failure gets no fix line', () => {
      const text = formatRegenFailure({
        failed: first,
        output: 'boom\n',
        completed: [],
        notRun: [],
      })
      expect(text).not.toContain('fix:')
    })
  })

  test('the drift summary counts failures and names them', () => {
    expect(
      formatDriftSummary([
        { surface: first, passed: true },
        { surface: second, passed: false },
        { surface: third, passed: false },
      ]),
    ).toBe('drift: 2 of 3 failed: two, three')
    expect(
      formatDriftSummary([
        { surface: first, passed: true },
        { surface: second, passed: true },
      ]),
    ).toBe('drift: all 2 surfaces passed')
  })

  test('affected lines carry the regeneration command; downstream is marked', () => {
    expect(formatAffectedSurface(first, false).split('\n')).toEqual([
      '[AFFECTED] one',
      '  fix: bun run one:generate',
    ])
    expect(formatAffectedSurface(second, true).split('\n')).toEqual([
      '[AFFECTED] two (downstream)',
      '  fix: bun run two:generate',
    ])
  })

  test('nothing matched has its own message', () => {
    expect(formatNothingToRegenerate()).toContain('nothing to regenerate')
  })

  test('a regen failure names the failed surface, the not-run ones and the partial state', () => {
    const text = formatRegenFailure({
      failed: second,
      output: 'boom\n',
      completed: [first],
      notRun: [third],
    })
    expect(text).toContain('two')
    expect(text).toContain('boom')
    expect(text).toContain('three')
    expect(text).toContain('one')
    expect(text).toContain('already rewritten')
    expect(text).toContain('partly regenerated')
  })

  test('a first-surface regen failure does not claim anything was rewritten', () => {
    const text = formatRegenFailure({
      failed: first,
      output: '',
      completed: [],
      notRun: [second],
    })
    expect(text).not.toContain('already rewritten')
    expect(text).toContain('two')
  })
})
