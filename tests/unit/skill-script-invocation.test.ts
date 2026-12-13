import { describe, expect, test } from 'bun:test'

import fs from 'node:fs'

import path from 'node:path'

import { walkDir } from '../../src/lib/walk-dir.js'
import { SKILLS_DIR } from '../helpers/skill-script-invocation-shared.js'

interface SkillDoc {
  readonly file: string
  readonly text: string
}

interface FencedBlock {
  readonly file: string
  readonly startLine: number
  readonly body: string
}

function collectSkillMarkdown(): SkillDoc[] {
  return walkDir(SKILLS_DIR, {
    maxDepth: 20,
    filter: (entry) => !entry.isDirectory && entry.path.endsWith('.md'),
  }).map((entry) => ({
    file: path.relative(SKILLS_DIR, entry.path),
    text: fs.readFileSync(entry.path, 'utf8'),
  }))
}

function blocksIn(doc: SkillDoc): FencedBlock[] {
  const blocks: FencedBlock[] = []
  let startLine = 0
  let buffer: string[] | undefined

  for (const [index, line] of doc.text.split('\n').entries()) {
    if (!line.startsWith('```')) {
      buffer?.push(line)
      continue
    }
    if (buffer === undefined) {
      startLine = index + 1
      buffer = []
    } else {
      blocks.push({ file: doc.file, startLine, body: buffer.join('\n') })
      buffer = undefined
    }
  }
  return blocks
}

function linesMatching(pattern: RegExp): string[] {
  const hits: string[] = []
  for (const doc of collectSkillMarkdown()) {
    for (const [index, line] of doc.text.split('\n').entries()) {
      if (pattern.test(line))
        hits.push(`${doc.file}:${index + 1}: ${line.trim()}`)
    }
  }
  return hits
}

describe('bundled skill script invocation', () => {
  // A shell resolves a bare relative path against the agent's working directory,
  // which is the consumer's project -- never the directory the skill installed
  // into. `bash references/resolve-base.sh` failed everywhere, including in this
  // repository, because no `references/` exists at any project root.
  test('no skill invokes a bundled script through a bare relative path', () => {
    expect(
      linesMatching(
        /(?:^|\s)(?:bash|sh|node|python3?)\s+(?:references|scripts)\//,
      ),
    ).toEqual([])
  })

  // Shell state does not persist between separate Bash tool calls, and each
  // fenced block is copied and run on its own. A block that reads $SKILL_DIR
  // without setting it expands the variable to empty and rebuilds the same
  // broken path in a new shape: `/scripts/foo` instead of `scripts/foo`.
  test('every block reading SKILL_DIR also assigns it', () => {
    const offenders = collectSkillMarkdown()
      .flatMap(blocksIn)
      .filter(
        (b) =>
          /\$\{?SKILL_DIR\}?\//.test(b.body) && !b.body.includes('SKILL_DIR='),
      )
      .map((b) => `${b.file}:${b.startLine}`)
    expect(offenders).toEqual([])
  })

  // Some hosts flatten a fenced block into a single line, turning newlines into
  // spaces. Without a terminating `;` the assignment becomes the env-var-prefix
  // form `SKILL_DIR="..." bash "$SKILL_DIR/x"`, where the shell expands
  // $SKILL_DIR from the *outer* scope before the assignment takes effect, and
  // the path collapses to `/x`.
  test('every SKILL_DIR assignment terminates with a semicolon', () => {
    expect(linesMatching(/SKILL_DIR=(?!"[^"]*";)/)).toEqual([])
  })

  // The anchor is deliberately model-filled rather than ${CLAUDE_SKILL_DIR}:
  // that substitution is Claude-Code-only and expands to nothing on every other
  // harness, so a guarded call silently never fires off-Claude. Systematic ships
  // to three harnesses, so a Claude-only mechanism would be a silent skip on two.
  test('no skill depends on a harness-specific skill-directory variable', () => {
    expect(
      linesMatching(/\$\{?(?:CLAUDE_SKILL_DIR|CLAUDE_PLUGIN_ROOT)\}?/),
    ).toEqual([])
  })
})

describe('ce:review validator shim invocation', () => {
  const NODE_CALL = 'node "$SKILL_DIR/scripts/validate-review.mjs"'
  // A mistyped SKILL_DIR makes node exit 1 with MODULE_NOT_FOUND, which reads as
  // a reviewer failure. The check turns it into an unambiguous exit 2.
  const GUARD =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion, literal text
    '[ "${SKILL_DIR#/}" != "$SKILL_DIR" ] && [ -f "$SKILL_DIR/scripts/validate-review.mjs" ] || { echo "ERROR: SKILL_DIR is not the skill directory: $SKILL_DIR" >&2; exit 2; };'

  const callBlocks = () =>
    collectSkillMarkdown()
      .flatMap(blocksIn)
      .filter((b) => b.body.includes(NODE_CALL))

  // The generated helper is Node-target and must be invoked through an explicit
  // runtime plus a model-filled SKILL_DIR anchor. The existence check is the one
  // other line allowed to name the helper.
  test('any validate-review.mjs reference uses node through a SKILL_DIR anchor', () => {
    const offenders = linesMatching(/validate-review\.mjs/).filter(
      (hit) => !hit.includes(NODE_CALL) && !hit.includes(GUARD),
    )

    expect(offenders).toEqual([])
  })

  test('every block that calls the helper checks it exists first', () => {
    const blocks = callBlocks()
    expect(blocks.length).toBeGreaterThanOrEqual(5)

    const offenders = blocks
      .filter((b) => {
        const guardAt = b.body.indexOf(GUARD)
        const anchorAt = b.body.indexOf('SKILL_DIR="')
        return !(
          anchorAt >= 0 &&
          guardAt > anchorAt &&
          guardAt < b.body.indexOf(NODE_CALL)
        )
      })
      .map((b) => `${b.file}:${b.startLine}`)
    expect(offenders).toEqual([])
  })

  const PIPELINE = fs
    .readFileSync(
      path.join(SKILLS_DIR, 'ce-review/references/pipeline-invocation.md'),
      'utf8',
    )
    .replace(/\r\n?/g, '\n')

  test('the pipeline reference says how to recover from a bad SKILL_DIR', () => {
    const text = PIPELINE.replace(/\s+/g, ' ')
    const section = text.slice(
      text.indexOf('## Locating the helper'),
      text.indexOf('## Never-bypass'),
    )
    expect(section).toContain('`Base directory for this skill:`')
    expect(section).toContain('ERROR: SKILL_DIR is not the skill directory')
    expect(section).toMatch(/absolute filesystem path/)
    expect(section).toMatch(/relative value/)
    expect(section).toMatch(/`file:\/\/` URL/)
    expect(section).toMatch(/run the block again once/)
    expect(section).toMatch(/not the byte-identical retry/)
    expect(section).toMatch(/validation is unavailable for that phase/)
    expect(section).toMatch(
      /This is terminal: do not send it through the byte-identical exit 2 retry/,
    )
    expect(section).toMatch(/Record the phase's exit 2 outcome/)
    expect(section).not.toMatch(
      /systematic validate-review|bundled bin|command -v/,
    )
  })

  // The `systematic_skill` tool prints `Base directory for this skill:` as a
  // percent-encoded file URL, and the skill loader prints a plain path. These
  // run the prose's own check and conversion in a real shell, with a
  // decoy helper in the working directory.
  describe('SKILL_DIR recovery in a shell', () => {
    // The check as the pipeline reference prints it, so a change there is run.
    const PROSE_GUARD = /^\[ "\$\{SKILL_DIR#\/\}".*exit 2; \};$/m.exec(
      PIPELINE,
    )?.[0]
    const CONVERT = /^node -e '[^']+' "<the file:\/\/ value>"$/m.exec(
      PIPELINE,
    )?.[0]

    test('the prose carries the check and the conversion command', () => {
      expect(PROSE_GUARD).toBe(GUARD)
      expect(CONVERT).toBeDefined()
    })
  })
})

describe('ce:connect helper invocation', () => {
  const PINNED = 'node "$SKILL_DIR/scripts/connect.mjs"'
  const hits = linesMatching(/connect\.mjs/).filter((hit) =>
    hit.startsWith('ce-connect/'),
  )

  // The helper lives beside ce-connect/SKILL.md, and its requests are JSON on
  // stdin. A bare path, another runtime or a harness variable would resolve
  // against the consumer's project or expand to nothing.
  test('every helper reference in its own skill is a node call through a SKILL_DIR anchor', () => {
    expect(hits.filter((hit) => !hit.includes(PINNED))).toEqual([])
  })

  test('the skill does call the helper, so the guard above is not vacuous', () => {
    expect(hits.length).toBeGreaterThan(0)
  })

  // The agent cannot reach this skill's directory, so it must never be told a
  // script path.
  test('the researcher agent names no helper script', () => {
    const agent = fs.readFileSync(
      path.resolve(
        import.meta.dirname,
        '../../agents/research/connections-researcher.md',
      ),
      'utf8',
    )
    expect(agent).not.toMatch(/connect\.mjs|SKILL_DIR/)
  })
})

describe('pr-attachments helper invocation', () => {
  const PINNED = 'node "$SKILL_DIR/scripts/pr-attachments.mjs"'
  const hits = linesMatching(/pr-attachments\.mjs/).filter((hit) =>
    hit.startsWith('pr-attachments/'),
  )

  // The helper lives beside pr-attachments/SKILL.md, so the anchor is that
  // skill's own directory. A bare path or another runtime would resolve against
  // the consumer's project instead.
  test('every helper reference in its own skill is a node call through a SKILL_DIR anchor', () => {
    expect(hits.filter((hit) => !hit.includes(PINNED))).toEqual([])
  })

  test('the skill does call the helper, so the guard above is not vacuous', () => {
    expect(hits.length).toBeGreaterThan(0)
  })
})
