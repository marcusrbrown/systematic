/**
 * Contract tests for the `ce:review` mode enum in the helper source: the
 * helper's mode enum has `report-only`, never the `read-only` alias.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { ParentRunMetadataSchema } from '../../src/lib/review-pipeline-contract.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

function read(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
}

describe('ce:review mode contract against the helper', () => {
  test('the helper mode enum has no read-only value', () => {
    const options: readonly string[] =
      ParentRunMetadataSchema.shape.mode.options
    expect([...options].sort()).toEqual([
      'autofix',
      'headless',
      'interactive',
      'report-only',
    ])
    const rejected = ParentRunMetadataSchema.shape.mode.safeParse('read-only')
    expect(rejected.success).toBe(false)
  })

  test('no helper source names read-only as a mode value', () => {
    for (const file of [
      'src/lib/review-pipeline-contract.ts',
      'src/lib/review-artifact-schema.ts',
      'src/ce-review-validator.ts',
    ]) {
      expect(read(file), file).not.toMatch(/['"`]read-only['"`]/)
    }
  })
})
