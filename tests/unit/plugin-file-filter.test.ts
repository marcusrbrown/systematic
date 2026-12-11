import { describe, expect, test } from 'bun:test'
import {
  EXCLUDED_DIR_NAMES,
  EXCLUDED_FILE_NAMES,
  EXCLUDED_FILE_PATTERNS,
  isExcludedFile,
} from '../../scripts/lib/plugin-file-filter.ts'

describe('isExcludedFile', () => {
  test('excludes .DS_Store, .gitkeep, AGENTS.md', () => {
    expect(isExcludedFile('/tmp/skills/foo/.DS_Store')).toBe(true)
    expect(isExcludedFile('/tmp/skills/foo/.gitkeep')).toBe(true)
    expect(isExcludedFile('/tmp/skills/foo/AGENTS.md')).toBe(true)
  })

  test('excludes .bak/.tmp/~ patterns', () => {
    expect(isExcludedFile('/tmp/skills/foo/SKILL.md.bak')).toBe(true)
    expect(isExcludedFile('/tmp/skills/foo/notes.tmp')).toBe(true)
    expect(isExcludedFile('/tmp/skills/foo/old~')).toBe(true)
  })

  test('excludes node_modules/__pycache__/.pytest_cache directories', () => {
    expect(isExcludedFile('/tmp/skills/foo/node_modules/lib.js')).toBe(true)
    expect(isExcludedFile('/tmp/skills/foo/__pycache__/main.pyc')).toBe(true)
    expect(
      isExcludedFile('/tmp/skills/foo/.pytest_cache/v/cache/lastfailed'),
    ).toBe(true)
  })

  test('does not exclude regular files', () => {
    expect(isExcludedFile('/tmp/skills/foo/SKILL.md')).toBe(false)
    expect(isExcludedFile('/tmp/skills/foo/references/x.md')).toBe(false)
    expect(isExcludedFile('/tmp/skills/foo/scripts/run.sh')).toBe(false)
  })
})

describe('exclusion sets are non-empty', () => {
  test('EXCLUDED_FILE_NAMES has at least the documented entries', () => {
    expect(EXCLUDED_FILE_NAMES.has('.DS_Store')).toBe(true)
    expect(EXCLUDED_FILE_NAMES.has('.gitkeep')).toBe(true)
    expect(EXCLUDED_FILE_NAMES.has('AGENTS.md')).toBe(true)
  })

  test('EXCLUDED_FILE_PATTERNS has at least .bak/.tmp/~', () => {
    expect(EXCLUDED_FILE_PATTERNS.length).toBeGreaterThanOrEqual(3)
  })

  test('EXCLUDED_DIR_NAMES has at least node_modules', () => {
    expect(EXCLUDED_DIR_NAMES.has('node_modules')).toBe(true)
  })
})
