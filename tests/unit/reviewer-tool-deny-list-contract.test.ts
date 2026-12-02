/**
 * Contract tests for the tool deny list the review agents ship.
 *
 * Each reviewer under `agents/review/` carries the same ordered `permission:`
 * block: thirteen tool names, each `deny`. Two files there are not reviewers:
 * `councillor` adds `bash: deny`, and the `oracle` advisor carries `edit` and
 * `task` denies only. It names no `'*'` key and sets
 * nothing for `read`, `bash` or `external_directory`, so a user's own rules
 * for those still apply. These tests parse the shipped YAML through the real
 * frontmatter parsers, so a misspelt setting, a reordered key or an allow
 * fails here and names the file. The `tools:` line stays for Pi and Claude
 * Code.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { extractAgentFrontmatter } from '../../src/lib/agents.js'
import { parseFrontmatter } from '../../src/lib/frontmatter.js'
import { readOnlyAgentNames } from '../../src/lib/read-only-policy.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const REVIEW_DIR = path.join(REPO_ROOT, 'agents/review')
const DOCUMENT_REVIEW_DIR = path.join(REPO_ROOT, 'agents/document-review')
const CONNECTIONS_RESEARCHER = path.join(
  REPO_ROOT,
  'agents/research/connections-researcher.md',
)

const DENIED_TOOLS = [
  'edit',
  'task',
  'skill',
  'systematic_skill',
  'websearch',
  'question',
  'todowrite',
  'generate_image',
  'generate_video',
  'session_list',
  'session_info',
  'session_search',
  'session_read',
] as const

/** Keys a reviewer block must never carry: the user's rules decide these. */
const UNSET_KEYS = [
  '*',
  'read',
  'grep',
  'glob',
  'bash',
  'webfetch',
  'systematic_search',
  'execute',
  'external_directory',
] as const

const REVIEW_TOOLS_LINE = 'Read, Grep, Glob, Bash'
const READ_ONLY_TOOLS_LINE = 'Read, Grep, Glob'

/**
 * `oracle` lives in `agents/review/` but is an advisor, not a reviewer. It may
 * run commands, read the web and load skills, and denies only file edits and
 * dispatch, so the reviewers' thirteen-tool block does not apply to it. Exempt
 * by name, not by moving the file: `agents/review/` is where the other roles
 * that review live.
 */
const ADVISOR_STEMS: readonly string[] = ['oracle']
const ADVISOR_PERMISSION: [string, string][] = [
  ['edit', 'deny'],
  ['task', 'deny'],
]
/**
 * The advisor declares no `tools:` line. Pi and Claude Code give it every tool
 * less `disallowedTools`, which blocks file edits and dispatch.
 */
const ADVISOR_DISALLOWED = ['Edit', 'NotebookEdit', 'Task', 'Write']
const isAdvisor = (file: string): boolean =>
  ADVISOR_STEMS.includes(path.basename(file, '.md'))

/**
 * The review agents the read-only policy covers (`councillor`). They have no
 * shell, so their `tools:` line is the plain read-only one. The set is taken
 * from the policy's own agent list, so the two cannot drift. A council seat is
 * a copy of `councillor` and has no source file here.
 */
const READ_ONLY_REVIEW_STEMS = new Set(readOnlyAgentNames({}))
const isReadOnlyReview = (file: string): boolean =>
  READ_ONLY_REVIEW_STEMS.has(path.basename(file, '.md'))

/**
 * The permission keys a review agent carries: the thirteen shared denies and,
 * for a read-only role, a written `bash: deny` too. A role the OpenCode
 * plugin does not load (a file-only install) still gets no shell that way.
 */
const expectedKeys = (file: string): string[] =>
  isAdvisor(file)
    ? ADVISOR_PERMISSION.map(([key]) => key)
    : isReadOnlyReview(file)
      ? [...DENIED_TOOLS, 'bash']
      : [...DENIED_TOOLS]
/** The `tools:` line a file ships, or `undefined` for the advisor, which declares none. */
const toolsLineFor = (file: string): string | undefined =>
  isAdvisor(file)
    ? undefined
    : isReadOnlyReview(file)
      ? READ_ONLY_TOOLS_LINE
      : REVIEW_TOOLS_LINE

interface ShippedAgent {
  file: string
  parseError: boolean
  rawKeys: string[]
  rawTools: unknown
  permission: [string, unknown][] | undefined
}

function agentFiles(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .sort()
}

function readAgent(dir: string, name: string): ShippedAgent {
  const content = fs.readFileSync(path.join(dir, name), 'utf8')
  const raw = parseFrontmatter(content)
  const { permission } = extractAgentFrontmatter(content)
  return {
    file: `${path.basename(dir)}/${name}`,
    parseError: raw.parseError,
    rawKeys: Object.keys(raw.data),
    rawTools: raw.data.tools,
    permission:
      permission === undefined ? undefined : Object.entries(permission),
  }
}

const reviewers = agentFiles(REVIEW_DIR).map((name) =>
  readAgent(REVIEW_DIR, name),
)

describe('review agent tool deny list', () => {
  test('there are exactly 20 review agents', () => {
    expect(reviewers.map((r) => r.file)).toHaveLength(20)
  })

  for (const agent of reviewers) {
    describe(agent.file, () => {
      test('frontmatter parses', () => {
        expect(
          agent.parseError,
          `${agent.file}: frontmatter failed to parse`,
        ).toBe(false)
      })

      test('carries exactly the thirteen denied tools, in order, a read-only role adds bash last, and the advisor carries edit and task', () => {
        expect(
          agent.permission?.map(([key]) => key),
          `${agent.file}: permission keys differ from the decided list`,
        ).toEqual(expectedKeys(agent.file))
      })

      test('every value is deny', () => {
        for (const [key, value] of agent.permission ?? []) {
          expect(value, `${agent.file}: ${key}`).toBe('deny')
        }
      })

      test('sets nothing for the tools and directories the user decides', () => {
        const keys = (agent.permission ?? []).map(([key]) => key)
        for (const key of UNSET_KEYS) {
          // A read-only role writes its own shell deny.
          if (key === 'bash' && isReadOnlyReview(agent.file)) continue
          expect(keys, `${agent.file}: carries a ${key} key`).not.toContain(key)
        }
        const values = (agent.permission ?? []).map(([, value]) => value)
        expect(values, `${agent.file}: carries an allow`).not.toContain('allow')
        expect(values, `${agent.file}: carries an ask`).not.toContain('ask')
      })

      test('keeps the tools line for Pi and Claude Code, directly before permission (the advisor declares none)', () => {
        expect(agent.rawTools, `${agent.file}: tools line`).toBe(
          toolsLineFor(agent.file),
        )
        if (isAdvisor(agent.file)) return
        expect(
          agent.rawKeys.indexOf('permission'),
          `${agent.file}: permission position`,
        ).toBe(agent.rawKeys.indexOf('tools') + 1)
      })
    })
  }

  test('all 18 reviewer blocks are equal, the councillor carries that block plus bash: deny, and the advisor carries its own block', () => {
    const advisors = reviewers.filter((agent) => isAdvisor(agent.file))
    const plain = reviewers.filter(
      (agent) => !isReadOnlyReview(agent.file) && !isAdvisor(agent.file),
    )
    const readOnly = reviewers.filter((agent) => isReadOnlyReview(agent.file))
    expect(plain).toHaveLength(18)
    expect(readOnly).toHaveLength(1)
    expect(advisors).toHaveLength(1)
    for (const agent of advisors) {
      expect(
        agent.permission,
        `${agent.file}: is not the advisor block`,
      ).toEqual(ADVISOR_PERMISSION)
    }
    const [first, ...rest] = plain
    expect(first?.permission).toBeDefined()
    for (const agent of rest) {
      expect(
        agent.permission,
        `${agent.file}: differs from ${first?.file}`,
      ).toEqual(first?.permission)
    }
    for (const agent of readOnly) {
      expect(
        agent.permission,
        `${agent.file}: is not the shared block plus bash: deny`,
      ).toEqual([...(first?.permission ?? []), ['bash', 'deny']])
    }
  })
})

/**
 * `councillor` lives in `agents/review/` and carries the reviewers' block, but
 * it is read-only with no shell. The block cannot name `bash` (the user's own
 * shell rules decide that for a reviewer), so its `tools:` line is the plain
 * `Read, Grep, Glob`, and the read-only policy (`read-only-policy.ts`) appends
 * the `bash` deny after every overlay on OpenCode. This pins the exemption set
 * to the policy's list: exactly the review agents the policy covers lose
 * `Bash` from the line, and no other reviewer does. `oracle` is exempt from
 * the block by name (see `ADVISOR_STEMS`).
 */
describe('the read-only roles in agents/review', () => {
  test('the policy covers councillor in agents/review, and nothing else there; oracle is the named advisor exemption', () => {
    const covered = reviewers
      .map((agent) => path.basename(agent.file, '.md'))
      .filter((stem) => READ_ONLY_REVIEW_STEMS.has(stem))
      .sort()
    expect(covered).toEqual(['councillor'])
    expect(
      reviewers
        .map((agent) => path.basename(agent.file, '.md'))
        .filter((stem) => ADVISOR_STEMS.includes(stem)),
    ).toEqual(['oracle'])
  })

  for (const agent of reviewers) {
    const name = path.basename(agent.file)
    const { data } = parseFrontmatter(
      fs.readFileSync(path.join(REVIEW_DIR, name), 'utf8'),
    )
    test(
      isAdvisor(agent.file)
        ? `${agent.file} blocks file edits and dispatch with disallowedTools`
        : `${agent.file} declares no disallowedTools`,
      () => {
        if (!isAdvisor(agent.file)) {
          expect(data.disallowedTools).toBeUndefined()
          return
        }
        expect(
          String(data.disallowedTools)
            .split(',')
            .map((tool) => tool.trim())
            .sort(),
        ).toEqual(ADVISOR_DISALLOWED)
      },
    )
  }
})

describe('agents outside the review deny list', () => {
  const documentReviewers = agentFiles(DOCUMENT_REVIEW_DIR).map((name) =>
    readAgent(DOCUMENT_REVIEW_DIR, name),
  )

  test('there are exactly 7 document-review agents', () => {
    expect(documentReviewers).toHaveLength(7)
  })

  for (const agent of documentReviewers) {
    test(`${agent.file} has no permission block`, () => {
      expect(
        agent.rawKeys,
        `${agent.file}: carries a permission key`,
      ).not.toContain('permission')
      expect(agent.permission, `${agent.file}: permission`).toBeUndefined()
    })
  }

  test('connections-researcher keeps its existing block', () => {
    const agent = readAgent(
      path.dirname(CONNECTIONS_RESEARCHER),
      path.basename(CONNECTIONS_RESEARCHER),
    )
    expect(agent.permission, `${agent.file}: permission`).toEqual([
      ['bash', 'deny'],
      ['edit', 'deny'],
      ['webfetch', 'deny'],
      ['websearch', 'deny'],
      ['task', 'deny'],
      ['external_directory', 'allow'],
    ])
  })
})
