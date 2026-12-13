import { describe, expect, test } from 'bun:test'

import {
  fencedBlocks,
  PIPELINE,
  rawValidatorBlock,
  read,
} from '../helpers/ce-review-acceptance-contract-shared.js'

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

const SKILL = read('skills/ce-review/SKILL.md')
const SKILL_NORM = normalize(SKILL)
const SYNTH = read('skills/ce-review/references/synthesis-artifact-contract.md')
const SYNTH_NORM = normalize(SYNTH)

const PIPELINE_NORM = normalize(PIPELINE)

describe('ce:review raw-return admission contract', () => {
  test('feeds returned payloads to the skill-local validator before parsing, synthesis, or persistence', () => {
    expect(rawValidatorBlock).toBeDefined()
    expect(PIPELINE_NORM).toContain(
      'node "$SKILL_DIR/scripts/validate-review.mjs" screen',
    )
  })

  test('the raw-validator block is self-contained and stdin-only', () => {
    const block = rawValidatorBlock ?? ''
    // Model-filled SKILL_DIR anchor with a terminating semicolon.
    expect(block).toMatch(/SKILL_DIR="[^"]*";/)
    // Single-quoted heredoc delimiter: no shell interpolation of the payload.
    expect(block).toMatch(/<<'[A-Z0-9_]+'/)
    // Payload never appears in argv: the node command line carries no JSON.
    const nodeLine = block
      .split('\n')
      .find((line) => line.includes('validate-review.mjs" screen'))
    expect(nodeLine).toBeDefined()
    expect(nodeLine).not.toContain('{')
  })

  test('aggregate validation resolves the skill-local helper first', () => {
    expect(SYNTH_NORM).toContain(
      'node "$SKILL_DIR/scripts/validate-review.mjs" artifact',
    )
    // Existing fallbacks remain documented.
    expect(SYNTH_NORM).toContain('systematic-validate-review-artifact')
    expect(SYNTH_NORM).toContain('systematic validate-review-artifact')
    expect(SYNTH_NORM).toContain('--allow-outside-artifact-root')
  })

  test('the artifact helper block assigns and passes a quoted artifact path', () => {
    const block = fencedBlocks(SYNTH).find((candidate) =>
      candidate.includes('validate-review.mjs" artifact'),
    )
    expect(block).toBeDefined()
    const text = block ?? ''

    // Self-contained assignment in the same block, terminated with `;`.
    expect(text).toMatch(/ARTIFACT_PATH="[^"]*";/)
    // The invocation passes the quoted variable, never an unquoted placeholder.
    expect(text).not.toMatch(/artifact\s+<path>/)
    const invocation = text
      .split('\n')
      .find((line) => line.includes('validate-review.mjs" artifact'))
    expect(invocation).toBeDefined()
    expect(invocation).toContain('"$ARTIFACT_PATH"')
    expect(invocation).not.toContain('<path>')
  })
})

describe('ce:review pipeline phase invocation', () => {
  test('every phase invocation in pipeline-invocation.md resolves through the shared SKILL_DIR anchor', () => {
    for (const phase of ['screen', 'prepare', 'merge', 'finalize']) {
      expect(PIPELINE_NORM).toContain(
        `node "$SKILL_DIR/scripts/validate-review.mjs" ${phase}`,
      )
    }
  })
})

describe('persisted validation_unavailable outcome (KTD8 amendment)', () => {
  test('persists validation_unavailable for a returned-but-unverifiable reviewer', () => {
    for (const doc of [SKILL_NORM, SYNTH_NORM]) {
      expect(doc).toContain('validation_unavailable')
    }
  })
})
