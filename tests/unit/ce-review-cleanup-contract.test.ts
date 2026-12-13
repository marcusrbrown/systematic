import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const CLEANUP_SKILL_PATH = path.join(
  REPO_ROOT,
  'skills/ce-review-cleanup/SKILL.md',
)
const REVIEW_SKILL_PATH = path.join(REPO_ROOT, 'skills/ce-review/SKILL.md')

function readIfExists(filePath: string): string | undefined {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : undefined
}

describe('ce:review-cleanup skill contract', () => {
  test('SKILL.md exists with correct frontmatter identity', () => {
    const text = readIfExists(CLEANUP_SKILL_PATH)
    expect(text, `expected ${CLEANUP_SKILL_PATH} to exist`).toBeDefined()
    expect(text).toMatch(/^name:\s*ce:review-cleanup\s*$/m)
  })

  test('only the bundled helper deletes', () => {
    const text = readIfExists(CLEANUP_SKILL_PATH)
    expect(text).toBeDefined()
    expect(text).toContain(
      'node "$SKILL_DIR/scripts/cleanup.mjs" preview --root',
    )
    expect(text).toContain(
      'node "$SKILL_DIR/scripts/cleanup.mjs" execute --root',
    )
  })

  test('cleanup invocation lines match the actual cleanup.mjs argument parser', () => {
    const text = readIfExists(CLEANUP_SKILL_PATH)
    expect(text).toBeDefined()
    expect(text).toContain('--ack-offline')
    expect(text).toContain('--age')
    expect(text).toContain('--token')
    // Execute never recomputes age; the token alone carries the fixed cutoff.
    const executeLineMatch = text?.match(
      /node "\$SKILL_DIR\/scripts\/cleanup\.mjs" execute[^\n]*/,
    )
    expect(executeLineMatch).toBeTruthy()
    expect(executeLineMatch?.[0]).not.toContain('--age')
  })

  test('the skill names the preview-stale exit state the helper returns', () => {
    const text = readIfExists(CLEANUP_SKILL_PATH)
    expect(text).toBeDefined()
    expect(text?.toLowerCase()).toContain('preview-stale')
  })
})

describe('ce:review-cleanup skill contract -- target root consistency and field completeness', () => {
  test('reuses the identical root value for preview and execute', () => {
    const text = readIfExists(CLEANUP_SKILL_PATH)
    expect(text).toBeDefined()
    const body = text ?? ''

    // Both invocations must reuse the exact same confirmed root expression.
    const previewLine = body.match(
      /node "\$SKILL_DIR\/scripts\/cleanup\.mjs" preview[^\n]*/,
    )?.[0]
    const executeLine = body.match(
      /node "\$SKILL_DIR\/scripts\/cleanup\.mjs" execute[^\n]*/,
    )?.[0]
    expect(previewLine).toContain('--root "$TARGET_ROOT"')
    expect(executeLine).toContain('--root "$TARGET_ROOT"')
  })

  test('preview presentation includes the bounded name field alongside displayId, label, and lastModified', () => {
    const text = readIfExists(CLEANUP_SKILL_PATH)
    expect(text).toBeDefined()
    const body = text ?? ''
    expect(body).toContain('`name`')
    expect(body).toContain('`displayId`')
    expect(body).toContain('`label`')
    expect(body).toContain('`lastModified`')
    // skippedUnknownUnsafe candidates carry a per-candidate reason.
    expect(body).toMatch(
      /skippedUnknownUnsafe[^.]*`reason`|`reason`[^.]*skippedUnknownUnsafe/,
    )
  })

  test('the skill names the nothing-eligible result the helper returns', () => {
    const text = readIfExists(CLEANUP_SKILL_PATH)
    expect(text).toBeDefined()
    expect(text).toContain('"nothing-eligible"')
  })
})

describe('ce:review producer -- ignore preparation gate', () => {
  test('invokes ensure-ignore.mjs with the helper arguments', () => {
    const text = readIfExists(REVIEW_SKILL_PATH)
    expect(text).toBeDefined()
    expect(text).toContain('node "$SKILL_DIR/scripts/ensure-ignore.mjs" --root')
  })

  test('ensure-ignore is invoked with the cwd-relative root, consistent with the cwd-relative RUN_ID mkdir', () => {
    const text = readIfExists(REVIEW_SKILL_PATH)
    expect(text).toBeDefined()
    expect(text).toContain(
      'node "$SKILL_DIR/scripts/ensure-ignore.mjs" --root "."',
    )
    expect(text).not.toMatch(/ensure-ignore\.mjs" --root\s+</)
  })
})
