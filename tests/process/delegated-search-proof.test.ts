import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  DELEGATED_EXTERNAL_FIXTURE,
  plantDelegatedExternalFixture,
} from '../helpers/delegated-search-proof.js'
import { createTempDirTracker } from '../helpers/temp-dirs.js'

describe('request readers and fixture', () => {
  const temp = createTempDirTracker()
  afterEach(() => temp.cleanup())

  test('planting the external fixture writes the source folder and the proposing project file', () => {
    const root = temp.track(
      fs.mkdtempSync(path.join(os.tmpdir(), 'delegated-proof-')),
    )
    plantDelegatedExternalFixture(root)
    const note = fs.readFileSync(
      path.join(
        root,
        DELEGATED_EXTERNAL_FIXTURE.rootDir,
        DELEGATED_EXTERNAL_FIXTURE.fileName,
      ),
      'utf8',
    )
    expect(note).toContain('zebra flake')
    const config = JSON.parse(
      fs.readFileSync(path.join(root, '.opencode/systematic.jsonc'), 'utf8'),
    ) as { search: { sources: unknown[] } }
    expect(config.search.sources).toEqual([
      {
        name: DELEGATED_EXTERNAL_FIXTURE.sourceName,
        format: 'markdown',
        roots: [DELEGATED_EXTERNAL_FIXTURE.rootDir],
      },
    ])
    // A checkout root is what makes the project identity resolvable.
    expect(fs.existsSync(path.join(root, '.git'))).toBe(true)
  })
})
