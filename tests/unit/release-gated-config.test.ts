import { afterEach, describe, expect, test } from 'bun:test'

import fs from 'node:fs'

import * as yaml from 'js-yaml'
import { buildGatedReleaseConfig } from '../../scripts/release/gated-config.ts'
import { releasercYaml } from '../helpers/release-gated-config-shared.js'

const parsedYaml = yaml.load(releasercYaml) as Record<string, unknown>

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('buildGatedReleaseConfig', () => {
  const input = {
    releasercYaml,
    notesPath: 'release-notes/notes.md',
    version: '3.22.0',
  }

  test('keeps every non-plugin key from .releaserc.yaml unchanged', () => {
    const config = buildGatedReleaseConfig(input) as Record<string, unknown>
    const { plugins: _yamlPlugins, ...expected } = parsedYaml
    const { plugins: _configPlugins, ...actual } = config

    expect(actual).toEqual(expected)
    expect(Object.keys(actual)).toEqual(
      expect.arrayContaining([
        'branches',
        'tagFormat',
        'preset',
        'presetConfig',
        'analyzeCommits',
      ]),
    )
  })

  test('replaces plugins with the exact gated list', () => {
    const config = buildGatedReleaseConfig(input) as Record<string, unknown>

    expect(config.plugins).toEqual([
      '@semantic-release/commit-analyzer',
      [
        '@semantic-release/exec',
        {
          verifyReleaseCmd: 'test "$' + '{nextRelease.version}" = "3.22.0"',
          generateNotesCmd: "cat 'release-notes/notes.md'",
        },
      ],
      '@semantic-release/npm',
      [
        '@semantic-release/github',
        {
          releasedLabels: false,
          successComment: false,
          failComment: false,
          failTitle: false,
        },
      ],
      'semantic-release-export-data',
    ])
    expect(JSON.stringify(config.plugins)).not.toContain(
      'release-notes-generator',
    )
  })

  test('is pure data (survives a JSON round trip)', () => {
    const config = buildGatedReleaseConfig(input)
    expect(JSON.parse(JSON.stringify(config))).toEqual(config)
  })

  test('rejects an unsafe version', () => {
    for (const version of ['3.22.0; rm -rf /', 'v3.22.0', '3.22', '3.22.0\n']) {
      expect(() => buildGatedReleaseConfig({ ...input, version })).toThrow()
    }
  })

  test('rejects an unsafe notesPath', () => {
    for (const notesPath of ['a b', '$(x)', "a'b", 'a;b', '', 'a\nb']) {
      expect(() => buildGatedReleaseConfig({ ...input, notesPath })).toThrow()
    }
  })

  test('requires branches and tagFormat in the yaml', () => {
    expect(() =>
      buildGatedReleaseConfig({
        ...input,
        releasercYaml: `tagFormat: 'v\${version}'\n`,
      }),
    ).toThrow(/branches/)
    expect(() =>
      buildGatedReleaseConfig({
        ...input,
        releasercYaml: 'branches:\n  - main\n',
      }),
    ).toThrow(/tagFormat/)
  })
})
