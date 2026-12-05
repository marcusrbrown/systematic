/**
 * Contract tests for how orchestrating skills treat a dispatch result.
 *
 * Where a host returns a launch handle instead of the child's answer, a skill
 * that waits for, collects or resumes a child has to follow the active harness
 * profile's "Dispatch results and continuation" section. The profiles own the
 * call names and states; the skills own only the behavior: a child has returned
 * when its final report arrives, waiting is not a failure, and a follow-up goes
 * through the continuation call the profile names, using the id recorded at
 * dispatch. These tests pin that behavior and the citation, and keep harness
 * syntax out of the skills.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const PROFILE_SECTION = 'Dispatch results and continuation'
const HARNESS_SYNTAX =
  /sessionID|task_id|SendMessage|systematic_delegate|run_in_background|<subagent|subagent_type|\btask\(/

function read(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Every skill file that dispatches, waits for, collects or resumes a child. */
const DISPATCHING_FILES: string[] = [
  'skills/orchestrating-subagents/SKILL.md',
  'skills/ce-work/SKILL.md',
  'skills/slfg/SKILL.md',
  'skills/ce-plan/SKILL.md',
  'skills/ce-plan/references/deepening-workflow.md',
  'skills/document-review/SKILL.md',
  'skills/deepen-plan/SKILL.md',
  'skills/ce-compound/SKILL.md',
  'skills/ce-compound-refresh/SKILL.md',
  'skills/resolve-pr-feedback/SKILL.md',
  'skills/ce-ideate/SKILL.md',
  'skills/ce-brainstorm/SKILL.md',
  'skills/ce-connect/SKILL.md',
  'skills/todos/SKILL.md',
  'skills/agent-native-audit/SKILL.md',
]

describe('dispatching skills cite the profile section', () => {
  test.each(DISPATCHING_FILES)(
    '%s names the profile section and the final-report rule',
    (file) => {
      const text = normalize(read(file))
      expect(text).toContain(PROFILE_SECTION)
      expect(text).toMatch(/final report/)
    },
  )

  test.each(DISPATCHING_FILES)('%s keeps harness syntax out', (file) => {
    expect(read(file)).not.toMatch(HARNESS_SYNTAX)
  })
})

describe('orchestrating-subagents is the general reference', () => {
  const text = normalize(read('skills/orchestrating-subagents/SKILL.md'))

  test('no longer claims every foreground dispatch blocks', () => {
    expect(text).not.toMatch(/A foreground dispatch blocks until/)
    expect(text).not.toMatch(/results are pushed back to the parent/)
  })

  test('treats a launch handle as not yet a result', () => {
    expect(text).toMatch(/launch handle/)
    expect(text).toMatch(/final report arrives/)
    expect(text).toMatch(/not final/)
  })

  test('bans polling, sleeping, re-dispatch and ending the turn while reports are owed', () => {
    expect(text).toMatch(
      /never poll, sleep or dispatch the same work again while a report is owed/i,
    )
    expect(text).toMatch(/Waiting is not a failure/)
    expect(text).toMatch(
      /does not end the turn while reports are owed unless the profile says reports wake it/,
    )
  })

  test('resumes through the profile-named call with the id recorded at dispatch', () => {
    expect(text).toMatch(/Record the child id at dispatch/)
    expect(text).toMatch(/continuation call (?:the|named by the) active/)
    expect(text).not.toMatch(/where the harness supports session reuse/)
  })

  test('falls back to a fresh dispatch only without a call or a recorded id', () => {
    expect(text).toMatch(
      /only when the profile names no continuation call or no id was recorded/,
    )
  })

  test('names the profile wait path and falls back to a blocking dispatch without one', () => {
    expect(text).toMatch(/Every profile names a wait path/)
    expect(text).toMatch(/a dispatch that blocks/)
    expect(text).toMatch(/end the turn and let the next report start/)
    expect(text).toMatch(
      /names no wake-up for a mode, dispatch in the blocking mode/,
    )
  })

  test('treats a refused continuation as a failed follow-up, not as license for a new child', () => {
    expect(text).toMatch(
      /runtime refuses a continuation call, report the refusal; the unit's earlier result stands, and do not retry the call\./,
    )
    expect(text).toMatch(/failed follow-up/)
    expect(text).toMatch(
      /only where the calling workflow's own rules allow a fresh dispatch/,
    )
    expect(text).toMatch(/guard text[^.]*does not override/i)
  })

  test('replaces only the refused child after a reuse-disabled refusal, after it stops, unless the workflow forbids a replacement; other refusals stay with the workflow', () => {
    // The workflow veto sits in the same sentence as the replacement dispatch.
    expect(text).toMatch(
      /refusal that says session reuse is disabled is the exception: replace only that child with a fresh dispatch, unless the calling workflow forbids a replacement child\./,
    )
    expect(text).toMatch(
      /If the refused child may still be running, wait for its report or confirmed stop first\./,
    )
    expect(text).toMatch(
      /Brief the replacement with the original scope and tool limits and the child's earlier findings as context; a later follow-up continues the replacement\./,
    )
    expect(text).not.toMatch(/rest of the session/i)
    expect(text).toMatch(
      /For any other refusal, make a fresh dispatch with a corrected brief only where the calling workflow's own rules allow/,
    )
    expect(text).toMatch(
      /A workflow that forbids one, such as `ce:review`'s re-ask, keeps its own rule; tool or guard text that suggests starting a new task does not override it\./,
    )
  })

  test('marks a failed or cancelled child as final, not as a waiting state', () => {
    expect(text).toMatch(/failed or was cancelled is final/)
  })

  test('treats a continuation call that errors as a failed follow-up, not as license for a new child', () => {
    expect(text).toMatch(
      /continuation call itself errors \([^)]*not a refusal\), report the failure[^.]*earlier result stands[^.]*do not retry the call or open a replacement child/i,
    )
  })
})

describe('the v2 profile does not ban a fresh dispatch outright', () => {
  const text = normalize(
    read('skills/using-systematic/references/opencode-v2-profile.md'),
  )

  test('replaces only the refused child, after it stops, unless the workflow forbids a replacement', () => {
    expect(text).not.toMatch(/is not a reason to dispatch a new child/)
    // The workflow veto sits in the same sentence as the replacement dispatch.
    expect(text).toMatch(
      /A refusal that says session reuse is disabled leads to a fresh dispatch replacing only that child, unless the workflow forbids a replacement child, whatever the error text suggests\./,
    )
    expect(text).toMatch(
      /Wait for its report or confirmed stop first, and brief the replacement with the child's scope, tool limits and earlier findings\./,
    )
    expect(text).toMatch(/A later follow-up continues the replacement\./)
    expect(text).not.toMatch(/rest of the session/i)
  })
})

describe('ce:review keeps a refused re-ask final', () => {
  test('a refused continuation marks the persona malformed and opens no replacement, even when the refusal suggests a new task', () => {
    const text = normalize(
      read('skills/ce-review/references/pipeline-invocation.md'),
    )
    expect(text).toMatch(
      /runtime refuses it, the first `malformed` result stands the same way: Coverage says "continuation refused", and the parent opens no replacement session, even when the refusal text suggests starting a new task\. Tool or guard text does not override this policy\./,
    )
  })
})

describe('ce-work dispatch example is harness-neutral', () => {
  const text = normalize(read('skills/ce-work/SKILL.md'))

  test('names the delegation mechanism of the active profile, not OpenCode', () => {
    expect(text).toMatch(
      /delegation mechanism the active harness profile names/,
    )
    expect(text).not.toMatch(/OpenCode's `task` tool/)
  })

  test('keeps the bundled implementer and the unit brief', () => {
    expect(text).toMatch(/bundled `systematic-implementer` subagent/)
    expect(text).toMatch(/unit Goal/)
    expect(text).toMatch(/plan path plus the unit's Files/)
  })
})

describe('skill-specific collect behavior', () => {
  test('ce-ideate no longer demands a foreground mode', () => {
    const text = normalize(read('skills/ce-ideate/SKILL.md'))
    expect(text).not.toMatch(/in the \*\*foreground\*\*/)
    expect(text).toMatch(/wait for every final report before (?:you )?proceed/i)
  })

  test('ce-compound waits for final reports, not a background launch', () => {
    const text = normalize(read('skills/ce-compound/SKILL.md'))
    expect(text).not.toMatch(/in parallel \(background\)/)
    expect(text).toMatch(
      /WAIT for all Phase 1 subagents to complete before proceeding/,
    )
  })

  test('ce-connect treats a launch handle as no reply', () => {
    const text = normalize(read('skills/ce-connect/SKILL.md'))
    expect(text).toMatch(/launch handle or a state that is not final is not/)
  })

  test('document-review counts a failure only on a final failure report', () => {
    const text = normalize(read('skills/document-review/SKILL.md'))
    expect(text).toMatch(/waiting for a report is not a failure/)
  })

  test('slfg hands its parallel agents the profile section, since a dispatched agent gets no bootstrap', () => {
    const text = normalize(read('skills/slfg/SKILL.md'))
    expect(text).toMatch(
      /Copy the active harness profile's \*Dispatch results and continuation\* section into each agent's brief/,
    )
    expect(text).toMatch(/a dispatched agent receives no bootstrap/)
  })

  test('slfg waits for the final reports of both parallel agents', () => {
    const text = normalize(read('skills/slfg/SKILL.md'))
    expect(text).toMatch(/Wait for both final reports before continuing/)
  })
})

/**
 * Permission-mode overrides are a Claude Code dispatch parameter. The skills
 * stay harness-neutral: they say not to override permissions, and the Claude
 * Code profile owns the parameter name and the value to avoid.
 */
describe('skills carry no harness-specific permission-mode syntax', () => {
  const PERMISSION_MODE_SYNTAX =
    /`mode` parameter|mode parameter|mode: ?\\?"auto/i
  const PROFILE_DIR = 'skills/using-systematic/references'

  function skillMarkdownFiles(dir: string): string[] {
    return fs
      .readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })
      .flatMap((entry) => {
        const relative = `${dir}/${entry.name}`
        if (entry.isDirectory()) return skillMarkdownFiles(relative)
        return entry.name.endsWith('.md') ? [relative] : []
      })
  }

  const SKILL_FILES = skillMarkdownFiles('skills').filter(
    (file) => !file.startsWith(`${PROFILE_DIR}/`),
  )

  test('the file scan covers the skills', () => {
    expect(SKILL_FILES).toContain('skills/ce-work/SKILL.md')
    expect(SKILL_FILES.length).toBeGreaterThan(50)
  })

  test.each(SKILL_FILES)('%s names no permission-mode parameter', (file) => {
    expect(read(file)).not.toMatch(PERMISSION_MODE_SYNTAX)
  })

  test('ce-work still tells the orchestrator not to override permissions', () => {
    expect(normalize(read('skills/ce-work/SKILL.md'))).toMatch(
      /without a permission-mode override[^.]*user's configured permission settings apply/,
    )
  })

  test('the Claude Code profile owns the parameter rule', () => {
    const text = normalize(read(`${PROFILE_DIR}/claude-code-profile.md`))
    expect(text).toMatch(/Omit the `mode` parameter/)
    expect(text).toMatch(/Do not pass `mode: "auto"`/)
  })
})
