import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const SKILL_PATH = path.join(REPO_ROOT, 'skills/pr-attachments/SKILL.md')
const HELPER_PATH = path.join(
  REPO_ROOT,
  'skills/pr-attachments/scripts/pr-attachments.mjs',
)

const ANCHOR = 'SKILL_DIR="<skill directory stated when this skill loads>";'
const INVOKE = 'node "$SKILL_DIR/scripts/pr-attachments.mjs"'

// Frozen here, then registered once by the registration unit: changing it
// changes the generated registry entry.
const FROZEN_DESCRIPTION =
  'Use when attaching local screenshots or other images to a pull request, publishing evidence images as commit-pinned embeds in a managed Demo section of the PR description, re-pinning those embeds after a rebase or force-push, or cleaning up evidence images once the PR is done.'

const SUBCOMMANDS = [
  'classify',
  'splice',
  'extract',
  'urls',
  'pins',
  'repin-rewrite',
  'cleanup-set',
  'verify',
] as const

// Every result code the helper returns that the skill acts on. `extracted` and
// `absent` belong to `extract`, which carry mode calls.
const ROUTED_RESULT_CODES = [
  'accepted',
  'rejected',
  'needs-input',
  'spliced',
  'extracted',
  'absent',
  'repinned',
  'urls',
  'already-valid',
  'repin-needed',
  'selected',
  'pin-mismatch',
  'partial',
  'unresolved',
  'head-not-found',
  'set',
  'empty',
  'removed',
  'digest-mismatch',
  'head-not-checked-out',
  'base-not-found',
  'no-merge-base',
  'git-failed',
  'git-timeout',
  'verified',
  'failed',
  'write-failed',
  'usage-error',
  'internal-error',
] as const

// Reasons and questions the skill routes inside a result.
const ROUTED_DETAIL_CODES = [
  'empty-topic',
  'empty-name',
  'duplicate-destination',
  'destination-conflict',
  'multiple-demo-sections',
  'unterminated-region',
  'unexpected-section-content',
  'line-ending-conflict',
  'blob-url',
  'unchanged',
] as const

interface FencedBlock {
  readonly startLine: number
  readonly body: string
}

function readSkill(): string {
  return fs.existsSync(SKILL_PATH) ? fs.readFileSync(SKILL_PATH, 'utf8') : ''
}

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function fencedBlocks(markdown: string): FencedBlock[] {
  const blocks: FencedBlock[] = []
  let startLine = 0
  let buffer: string[] | undefined
  for (const [index, line] of markdown.split('\n').entries()) {
    if (!line.startsWith('```')) {
      buffer?.push(line)
      continue
    }
    if (buffer === undefined) {
      startLine = index + 1
      buffer = []
    } else {
      blocks.push({ startLine, body: buffer.join('\n') })
      buffer = undefined
    }
  }
  return blocks
}

/**
 * The text from a heading to the next heading at the same or a higher level.
 * A `#` line inside a fenced block is a shell comment, not a heading.
 */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n${heading}\n`)
  if (start === -1) {
    return ''
  }
  const level = heading.match(/^#+/)?.[0].length ?? 1
  const stop = new RegExp(`^#{1,${level}} `)
  const lines = markdown.slice(start + heading.length + 2).split('\n')
  const kept: string[] = []
  let inFence = false
  for (const line of lines) {
    if (line.startsWith('```')) {
      inFence = !inFence
    } else if (!inFence && stop.test(line)) {
      break
    }
    kept.push(line)
  }
  return `${kept.join('\n')}\n`
}

function frontmatter(markdown: string): Record<string, string> {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n/)
  const fields: Record<string, string> = {}
  for (const line of match?.[1]?.split('\n') ?? []) {
    const pair = line.match(/^([a-z-]+):\s*(.*)$/)
    if (pair?.[1] !== undefined && pair[2] !== undefined) {
      fields[pair[1]] = pair[2].replace(/^"(.*)"$/, '$1')
    }
  }
  return fields
}

const skill = readSkill()
const flat = normalize(skill)

describe('pr-attachments skill contract -- identity', () => {
  test('SKILL.md exists with the frozen name and description', () => {
    expect(skill, `expected ${SKILL_PATH} to exist`).not.toBe('')
    const fields = frontmatter(skill)
    expect(fields.name).toBe('pr-attachments')
    expect(fields.description).toBe(FROZEN_DESCRIPTION)
  })
})

describe('pr-attachments skill contract -- helper invocation', () => {
  test('calls every helper subcommand the modes need', () => {
    for (const subcommand of SUBCOMMANDS) {
      expect(skill, subcommand).toContain(`${INVOKE} ${subcommand}`)
    }
  })
})

describe('pr-attachments skill contract -- publishing order', () => {
  test('verify reports waited_s and retryable, and the skill reads both', () => {
    const verifyStep = normalize(section(skill, '## Step 7: Verify the embeds'))
    expect(verifyStep).toMatch(/waited_s/)
    expect(verifyStep).toMatch(/retryable/)
  })
})

describe('pr-attachments skill contract -- PR mode body write', () => {
  const text = normalize(
    section(skill, '## Step 8: Write the description or return the Demo file'),
  )

  test('names the Screenshots section and the screenshots_present flag', () => {
    expect(flat).toContain('## Screenshots')
    expect(flat).toContain('screenshots_present')
  })

  test('routes every splice result', () => {
    for (const code of [
      'spliced',
      'unchanged',
      'multiple-demo-sections',
      'unterminated-region',
      'unexpected-section-content',
      'line-ending-conflict',
      'write-failed',
    ]) {
      expect(text, code).toContain(`\`${code}\``)
    }
  })
})

describe('pr-attachments skill contract -- embed mode', () => {
  test('builds the Demo text from the helper pin selection', () => {
    expect(skill).toContain('"select"')
  })

  test('a pin that does not hold the classified blob stops the run with pin-mismatch', () => {
    const select = normalize(
      section(skill, '### Select the pins and write the Demo text'),
    )
    expect(select).toMatch(/`pin-mismatch`[^.]*differs from its `blob_sha`/i)
    expect(select).toMatch(/reason is `pin-mismatch`/)
  })
})

describe('pr-attachments skill contract -- carry mode', () => {
  const step = section(skill, '## Carry mode')
  const text = normalize(step)
  const carryBlocks = fencedBlocks(step).map((block) => block.body)

  test('extracts from the old body, then splices into the new body, both through the pinned helper', () => {
    const extractAt = step.indexOf(`${INVOKE} extract`)
    const spliceAt = step.indexOf(`${INVOKE} splice`)
    expect(extractAt).toBeGreaterThan(-1)
    expect(spliceAt).toBeGreaterThan(extractAt)
    for (const block of carryBlocks.filter((entry) =>
      entry.includes('pr-attachments.mjs'),
    )) {
      expect(block).toContain(ANCHOR)
    }
  })

  test('routes every extract and splice result', () => {
    for (const code of [
      'extracted',
      'absent',
      'spliced',
      'needs-input',
      'multiple-demo-sections',
      'unterminated-region',
      'unexpected-section-content',
      'line-ending-conflict',
      'write-failed',
      'usage-error',
      'internal-error',
    ]) {
      expect(text, code).toContain(`\`${code}\``)
    }
  })
})

describe('pr-attachments skill contract -- re-pin mode', () => {
  const text = normalize(section(skill, '## Re-pin mode'))

  test('runs urls, then pins, then repin-rewrite', () => {
    const urls = skill.indexOf(`${INVOKE} urls`)
    const pins = skill.indexOf(`${INVOKE} pins`, urls)
    const rewrite = skill.indexOf(`${INVOKE} repin-rewrite`)
    expect(urls).toBeGreaterThan(-1)
    expect(pins).toBeGreaterThan(urls)
    expect(rewrite).toBeGreaterThan(pins)
    expect(rewrite).toBeGreaterThan(skill.indexOf('\n## Re-pin mode\n'))
  })

  test('routes every pins result', () => {
    for (const code of [
      'already-valid',
      'repin-needed',
      'partial',
      'unresolved',
      'head-not-found',
      'git-failed',
      'git-timeout',
    ]) {
      expect(text, code).toContain(`\`${code}\``)
    }
  })
})

describe('pr-attachments skill contract -- cleanup', () => {
  const text = normalize(section(skill, '## Cleanup'))

  test('routes every cleanup-set result', () => {
    for (const code of [
      'set',
      'empty',
      'removed',
      'digest-mismatch',
      'head-not-checked-out',
      'head-not-found',
      'base-not-found',
      'no-merge-base',
      'git-failed',
      'git-timeout',
    ]) {
      expect(text, code).toContain(`\`${code}\``)
    }
  })
})

describe('pr-attachments skill contract -- private repositories and messages', () => {
  test('relays the SVG message as is', () => {
    expect(flat).toContain('SVG is not supported by this skill')
  })

  test('classify results are routed', () => {
    const step = normalize(section(skill, '## Step 2: Classify the images'))
    for (const code of ['accepted', 'rejected', 'needs-input', 'usage-error']) {
      expect(step, code).toContain(`\`${code}\``)
    }
  })

  test('the size rule is the live 10 MiB cutoff', () => {
    const step = normalize(section(skill, '## Step 2: Classify the images'))
    expect(step).toMatch(
      /over 10 MiB[^.]*rejected[^.]*before anything is published/i,
    )
    expect(flat).not.toContain('large-file')
    expect(flat).not.toMatch(/100\s*(MiB|MB)/i)
    expect(flat).not.toMatch(/\b10 MB\b/)
  })

  test('verify results are routed', () => {
    const step = normalize(section(skill, '## Step 7: Verify the embeds'))
    for (const code of ['verified', 'failed', 'blob-url', 'usage-error']) {
      expect(step, code).toContain(`\`${code}\``)
    }
  })
})

describe('pr-attachments skill contract -- helper result codes', () => {
  test('every helper result code is routed somewhere in the prose', () => {
    const missing = [...ROUTED_RESULT_CODES, ...ROUTED_DETAIL_CODES].filter(
      (code) => !flat.includes(`\`${code}\``),
    )
    expect(missing).toEqual([])
  })

  test('every routed code is a real helper code, so the list cannot drift', () => {
    const helper = fs.readFileSync(HELPER_PATH, 'utf8')
    const unknown = [...ROUTED_RESULT_CODES, ...ROUTED_DETAIL_CODES].filter(
      (code) => !helper.includes(`'${code}'`) && !helper.includes(` ${code}`),
    )
    expect(unknown).toEqual([])
  })
})

describe('pr-attachments skill contract -- private repositories: the blob form', () => {
  const publicPath = section(skill, '### Public repositories: the raw form')
  const privatePath = section(skill, '### Private repositories: the blob form')
  const privateText = normalize(privatePath)
  const privateCommands = fencedBlocks(privatePath)
    .map((block) => block.body)
    .join('\n')

  test('public repositories use the raw form and the anonymous verify call', () => {
    expect(publicPath).toContain('raw\\.githubusercontent\\.com')
    expect(publicPath).toContain(`${INVOKE} verify`)
    expect(publicPath).not.toContain('blob/')
    expect(publicPath).not.toContain('gh api')
  })

  test('the git blob SHA from gh is compared to the blob_sha that classify reported', () => {
    expect(privateText).toMatch(/`blob_sha`[^.]*classify/i)
    expect(privateCommands).toMatch(/\[ "\$ACTUAL" = "\$EXPECTED" \]/)
  })
})

describe('pr-attachments skill contract -- source, commit and push safety', () => {
  const scrub = normalize(
    section(skill, '## Step 5: List the set and confirm the scrub'),
  )

  test('the scrub list shows each file blob_sha', () => {
    expect(scrub).toMatch(/blob_sha/)
  })
})

describe('pr-attachments skill contract -- verify and the private check', () => {
  const verify = normalize(section(skill, '## Step 7: Verify the embeds'))

  test('the caller passes the latest waited_s on unchanged', () => {
    expect(verify).toMatch(
      /`waited_s` (?:of|from) the latest report[^.]*unchanged/i,
    )
  })

  test('the caller passes resume_at back unchanged', () => {
    expect(verify).toMatch(/`resume_at` is an epoch-millisecond deadline/i)
    expect(verify).toMatch(/Retry-After/)
  })
})
