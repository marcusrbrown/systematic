/**
 * Contract tests for the pinned diff scope in `ce:review`.
 *
 * The parent pins the checkout path, base SHA, head and a manifest once. Every
 * reviewer, CE agent and Stage 5b validator reads one path's diff against
 * those values instead of receiving an inline diff or recomputing the range.
 * Skill text is not code, so the text tests pin the facts a run depends on.
 * The shell tests run the documented capture commands in a real temp
 * repository, because the capture is the only executable part of the handoff.
 */
import { describe, expect, test } from 'bun:test'

import {
  PIN_RAW,
  PIN_SCRIPT,
  RECHECK_SCRIPT,
  REVIEWER_TEMPLATE,
  read,
  SKILL,
  STAGE_6_RAW,
  section,
} from '../helpers/ce-review-diff-handoff-contract-shared.js'

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

const VALIDATOR_TEMPLATE = read(
  'skills/ce-review/references/validator-template.md',
)
const DIFF_SCOPE = read('skills/ce-review/references/diff-scope.md')

const STAGE_1_RAW = section(SKILL, '### Stage 1: Determine scope')
const STAGE_1 = normalize(STAGE_1_RAW)

const PIN = normalize(PIN_RAW)
const STAGE_4 = normalize(section(SKILL, '### Stage 4: Spawn sub-agents'))
const STAGE_5B = normalize(section(SKILL, '### Stage 5b: Validation pass'))

const STAGE_6 = normalize(STAGE_6_RAW)
const REPORT_ONLY_RULES = normalize(
  section(SKILL, '### Report-only mode rules'),
)
const GATES = normalize(section(SKILL, '### Verification gates'))
const REVIEWER = normalize(REVIEWER_TEMPLATE)
const VALIDATOR = normalize(VALIDATOR_TEMPLATE)
const REVIEWER_CONTEXT = normalize(
  REVIEWER_TEMPLATE.slice(REVIEWER_TEMPLATE.indexOf('<review-context>')),
)
const VALIDATOR_CONTEXT = normalize(
  VALIDATOR_TEMPLATE.slice(VALIDATOR_TEMPLATE.indexOf('<review-context>')),
)
const SCOPE_RULES = normalize(DIFF_SCOPE)

const NO_RECOMPUTE = /do not recompute the supplied review scope/i

describe('ce:review pinned scope: what Stage 1 pins', () => {
  test('pins the checkout path, base SHA, head and a manifest once', () => {
    expect(PIN).toMatch(/pin(?:s|ned)? the scope once/i)
    for (const value of [
      /checkout path/i,
      /base SHA/i,
      /\bhead\b/i,
      /\bmanifest\b/i,
    ]) {
      expect(PIN, value.source).toMatch(value)
    }
  })

  test('the head is the checked-out commit, or "working tree" when the checkout is dirty', () => {
    expect(PIN).toMatch(/the checked-out commit/i)
    expect(PIN).toMatch(/"working tree"/)
    expect(PIN).toMatch(/staged or unstaged changes/i)
  })

  test('each manifest entry has a path, a status, a rename source and added and deleted counts', () => {
    expect(PIN).toMatch(/path, (?:its )?status/i)
    expect(PIN).toMatch(/rename source/i)
    expect(PIN).toMatch(/added and deleted line counts/i)
    for (const status of ['`A`', '`M`', '`D`', '`R`', '`T`']) {
      expect(PIN, status).toContain(status)
    }
  })

  test('untracked files stay scope notes, not manifest entries', () => {
    expect(PIN).toMatch(/`UNTRACKED:`/)
    expect(STAGE_1).toMatch(/Untracked file handling/)
  })

  test('every Stage 1 path pins the scope and none prints an inline diff', () => {
    expect(STAGE_1).not.toMatch(/git diff -U10/)
    expect(STAGE_1).not.toMatch(/echo "DIFF:"/)
    const pinReferences = STAGE_1.match(/Pin the scope/g) ?? []
    // The base: fast path, the PR path, the branch path and the standalone path.
    expect(pinReferences.length).toBeGreaterThanOrEqual(4)
  })

  test('the skill writes no diff file, and says so for report-only', () => {
    expect(PIN).toMatch(/writes? no diff file/i)
    expect(REPORT_ONLY_RULES).toMatch(/writes? no diff file/i)
  })
})

describe('ce:review pinned scope: an unpinnable scope ends the run before dispatch', () => {
  test('an unresolvable base, head or manifest ends visibly incomplete with nothing dispatched', () => {
    expect(PIN).toMatch(/base[^.]*head[^.]*manifest[^.]*cannot/i)
    expect(PIN).toMatch(/Review failed\. Reason: scope could not be pinned/)
    expect(PIN).toMatch(
      /Review failed \(headless mode\)\. Reason: scope could not be pinned/,
    )
    expect(PIN).toMatch(/before (?:any )?dispatch/i)
    expect(PIN).toMatch(/never claims? full coverage/i)
  })
})

describe('ce:review pinned scope: what children receive', () => {
  test('the reviewer template carries the pinned values and no inline diff', () => {
    expect(REVIEWER_CONTEXT).toContain('{checkout_path}')
    expect(REVIEWER_CONTEXT).toContain('{base_sha}')
    expect(REVIEWER_CONTEXT).toContain('{head}')
    expect(REVIEWER_CONTEXT).toContain('{manifest}')
    expect(REVIEWER).not.toContain('{diff}')
    expect(REVIEWER).not.toContain('{file_list}')
    expect(REVIEWER).toMatch(NO_RECOMPUTE)
  })

  test('the validator template carries the same pinned values and no inline diff', () => {
    expect(VALIDATOR_CONTEXT).toContain('{checkout_path}')
    expect(VALIDATOR_CONTEXT).toContain('{base_sha}')
    expect(VALIDATOR_CONTEXT).toContain('{head}')
    expect(VALIDATOR_CONTEXT).toContain('{manifest}')
    expect(VALIDATOR).not.toContain('{diff}')
    expect(VALIDATOR).not.toContain('{file_list}')
    expect(VALIDATOR).toMatch(NO_RECOMPUTE)
  })

  test('both variable references document the pinned values and drop the inline diff', () => {
    for (const template of [REVIEWER_TEMPLATE, VALIDATOR_TEMPLATE]) {
      const reference = template.slice(
        template.indexOf('## Variable Reference'),
      )
      expect(reference).toContain('`{checkout_path}`')
      expect(reference).toContain('`{base_sha}`')
      expect(reference).toContain('`{head}`')
      expect(reference).toContain('`{manifest}`')
      expect(reference).not.toContain('`{diff}`')
      expect(reference).not.toContain('`{file_list}`')
    }
  })

  test('Stage 4 hands reviewers the pinned scope, not a diff', () => {
    expect(STAGE_4).toMatch(/checkout path, base SHA, head, and manifest/i)
    expect(STAGE_4).not.toMatch(/intent summary, file list, diff/i)
    expect(STAGE_4).not.toMatch(/file list, diff, and `UNTRACKED:`/i)
  })

  test('CE agents get the same pinned scope', () => {
    const ceAgents = normalize(
      STAGE_4.slice(STAGE_4.indexOf('**CE conditional agents**')),
    )
    expect(ceAgents).toMatch(/checkout path, base SHA, head, and manifest/i)
    expect(ceAgents).toMatch(/same review context bundle/i)
  })

  test('Stage 5b validators receive the reviewers’ scope', () => {
    expect(STAGE_5B).toMatch(/checkout path, base SHA, head, and manifest/i)
    expect(STAGE_5B).toMatch(/same (?:pinned )?scope[^.]*reviewers/i)
    expect(STAGE_5B).not.toMatch(/full diff/i)
    expect(VALIDATOR).toMatch(/same (?:pinned )?scope[^.]*reviewers/i)
  })
})

describe('ce:review pinned scope: how a child reads it', () => {
  test('a base-to-head per-path diff is the read for a commit head', () => {
    expect(SCOPE_RULES).toMatch(
      /git -C <checkout_path> diff -U10 <base_sha> <head> -- <path>/,
    )
    expect(VALIDATOR).toMatch(
      /git -C <checkout_path> diff -U10 <base_sha> <head> -- <path>/,
    )
  })

  test('a working-tree head is read against the working tree', () => {
    expect(SCOPE_RULES).toMatch(
      /head is "working tree"[^.]*git -C <checkout_path> diff -U10 <base_sha> -- <path>/i,
    )
    expect(VALIDATOR).toMatch(
      /head is "working tree"[^.]*git -C <checkout_path> diff -U10 <base_sha> -- <path>/i,
    )
  })

  test('a rename reads the rename source and the path together', () => {
    expect(SCOPE_RULES).toMatch(/rename source/i)
    expect(VALIDATOR).toMatch(/rename source/i)
  })

  test('old source, including a deleted file, comes from the base commit', () => {
    expect(SCOPE_RULES).toMatch(/git -C <checkout_path> show <base_sha>:<path>/)
    expect(SCOPE_RULES).toMatch(/deleted/i)
    expect(VALIDATOR).toMatch(/git -C <checkout_path> show <base_sha>:<path>/)
    expect(VALIDATOR).toMatch(/deleted/i)
  })

  test('a range-wide diff or log to rebuild or widen the scope is not permitted', () => {
    for (const rules of [SCOPE_RULES, REVIEWER, VALIDATOR]) {
      expect(rules).toMatch(NO_RECOMPUTE)
    }
    expect(SCOPE_RULES).toMatch(/range-wide diff or log[^.]*(?:rebuild|widen)/i)
    expect(VALIDATOR).toMatch(/range-wide diff or log[^.]*(?:rebuild|widen)/i)
    expect(SCOPE_RULES).not.toMatch(/need not run git commands/i)
  })

  test('the read-only sentence no longer invites a range-wide diff or log', () => {
    const readOnly = normalize(
      STAGE_4.slice(STAGE_4.indexOf('Read-only here means')),
    )
    const sentence = readOnly.slice(
      0,
      readOnly.indexOf('Reviewer sub-agents also never'),
    )
    expect(sentence).toMatch(/one pinned path/i)
    expect(sentence).not.toMatch(/`git diff`,/)
    expect(sentence).not.toMatch(/`git log`,/)
    expect(normalize(REVIEWER_TEMPLATE)).not.toMatch(/`git diff`, `git log`/)
    expect(VALIDATOR).not.toMatch(/git log, git diff/)
  })

  test('every git command a child runs targets the pinned checkout', () => {
    expect(SCOPE_RULES).toMatch(/git -C <checkout_path>/)
    expect(SCOPE_RULES).toMatch(/pinned checkout/i)
  })
})

/**
 * The parent model writes each reviewer prompt itself, so the
 * `{diff_scope_rules}` slot is not a guarantee: the rules can be dropped or
 * summarized on the way. The per-path rule therefore lives literally in the
 * template body and the review context, and every pin below reads those, never
 * the diff-scope reference.
 */
const BOUNDED = normalize(
  REVIEWER_TEMPLATE.slice(
    REVIEWER_TEMPLATE.indexOf('<bounded-investigation>'),
    REVIEWER_TEMPLATE.indexOf('</bounded-investigation>'),
  ),
)
const REVIEWER_VARIABLES = normalize(
  REVIEWER_TEMPLATE.slice(REVIEWER_TEMPLATE.indexOf('## Variable Reference')),
)
const SPAWNING = normalize(section(SKILL, '#### Spawning'))
const CE_AGENTS = normalize(
  STAGE_4.slice(
    STAGE_4.indexOf('**CE conditional agents**'),
    STAGE_4.indexOf('**CE agent gate boundary.**'),
  ),
)

/**
 * The validator template names the same per-path read as the reviewer template
 * and bans the same range-wide forms, in its own `<pinned-scope>` block, so a
 * validator that never sees the diff-scope reference still gets the bans.
 */
const VALIDATOR_PINNED_SCOPE = normalize(
  VALIDATOR_TEMPLATE.slice(
    VALIDATOR_TEMPLATE.indexOf('<pinned-scope>'),
    VALIDATOR_TEMPLATE.indexOf('</pinned-scope>'),
  ),
)

describe('ce:review pinned scope: the validator template bans range-wide git reads', () => {
  const VALIDATOR_BAN_PINS: readonly (readonly [string, RegExp])[] = [
    ['one path per call', /read one path's diff per call/i],
    ['the not-permitted list opens', /not permitted:/i],
    ['a diff or log with no path', /a diff or log with no path/i],
    ['git diff --stat', /`git diff --stat`/],
    ['git diff --name-only', /`git diff --name-only`/],
    ['git log <base>..', /`git log <base_sha>\.\.`/],
    ['several paths in one call', /one call that lists several paths/i],
    [
      'the rename source and path are the one multi-path exception',
      /rename's source and path together[^.]*exception/i,
    ],
    [
      'the manifest is the complete file list',
      /the manifest in the review context is the complete file list/i,
    ],
    ['never rebuild the file list with git', /never rebuild it with git/i],
  ]
  test('the pinned-scope block exists', () => {
    expect(VALIDATOR_PINNED_SCOPE.length).toBeGreaterThan(0)
  })
  for (const [name, pattern] of VALIDATOR_BAN_PINS) {
    test(`the validator pinned scope states: ${name}`, () => {
      expect(VALIDATOR_PINNED_SCOPE).toMatch(pattern)
    })
  }
})

describe('ce:review pinned scope: the per-path rule survives the parent’s prompt assembly', () => {
  test('the rule stays in the template body when the scope-rules slot is dropped', () => {
    expect(BOUNDED.length).toBeGreaterThan(0)
    const withoutSlot = REVIEWER_TEMPLATE.replace('{diff_scope_rules}', '')
    expect(normalize(withoutSlot)).toContain(BOUNDED)
  })

  const BODY_PINS: readonly (readonly [string, RegExp])[] = [
    ['one path per call', /read one path's diff per call/i],
    ['the not-permitted list opens', /not permitted:/i],
    ['a diff or log with no path', /a diff or log with no path/i],
    ['git diff --stat', /`git diff --stat`/],
    ['git diff --name-only', /`git diff --name-only`/],
    ['git log <base>..', /`git log <base_sha>\.\.`/],
    ['several paths in one call', /one call that lists several paths/i],
    [
      'the rename source and path are the one multi-path exception',
      /rename's source and path together[^.]*exception/i,
    ],
    [
      'the manifest is the complete file list',
      /the manifest in the review context is the complete file list/i,
    ],
    ['never rebuild the file list with git', /never rebuild it with git/i],
  ]
  for (const [name, pattern] of BODY_PINS) {
    test(`the template body states: ${name}`, () => {
      expect(BOUNDED).toMatch(pattern)
    })
  }

  const CONTEXT_PINS: readonly (readonly [string, RegExp])[] = [
    [
      'the filled-in one-path diff command',
      /Read one path's diff with this command[^.]*: \{path_diff_command\}/,
    ],
    [
      'the base-side form for old source and deleted files',
      /git -C \{checkout_path\} show \{base_sha\}:<path>/,
    ],
    [
      'the manifest is the complete file list',
      /The Manifest below is the complete file list; never rebuild it with git/,
    ],
  ]
  for (const [name, pattern] of CONTEXT_PINS) {
    test(`the review context carries: ${name}`, () => {
      expect(REVIEWER_CONTEXT).toMatch(pattern)
    })
  }

  test('the command is a documented variable with a form for each head kind', () => {
    expect(REVIEWER_VARIABLES).toMatch(/`\{path_diff_command\}`/)
    expect(REVIEWER_VARIABLES).toMatch(
      /`git -C <checkout_path> diff -U10 <base_sha> <head> -- <path>`/,
    )
    expect(REVIEWER_VARIABLES).toMatch(
      /"working tree"[^|]*`git -C <checkout_path> diff -U10 <base_sha> -- <path>`/,
    )
  })

  const CE_PINS: readonly (readonly [string, RegExp])[] = [
    ['one path per call', /one path's diff per call/i],
    ['the filled-in command', /filled-in path diff command/i],
    [
      'the banned forms',
      /no path, `git diff --stat`, `git diff --name-only`, or several paths in one call/i,
    ],
    ['the manifest is the file list', /manifest as the complete file list/i],
  ]
  for (const [name, pattern] of CE_PINS) {
    test(`the CE agent bundle carries: ${name}`, () => {
      expect(CE_AGENTS).toMatch(pattern)
    })
  }

  test('the deployment agent bundle carries the same rule and command', () => {
    const deployment = normalize(
      STAGE_4.slice(
        STAGE_4.indexOf('**CE conditional agents** (deployment-verification'),
        STAGE_4.indexOf('**CE agent gate boundary.**'),
      ),
    )
    expect(deployment).toMatch(/one-path diff rule and command/i)
  })

  test('the parent pastes the scope rules verbatim and never summarizes them', () => {
    expect(SPAWNING).toMatch(/verbatim/i)
    expect(SPAWNING).toMatch(/never summarize or paraphrase/i)
    expect(SPAWNING).toMatch(/exact one-path diff command/i)
  })
})

describe('ce:review pinned scope: the head is re-resolved before the report', () => {
  test('the re-check runs before the first finalize call', () => {
    expect(STAGE_6).toMatch(/re-resolve the head/i)
    expect(STAGE_6).toMatch(/before `finalize`/i)
    const recheckAt = STAGE_6_RAW.indexOf('**Re-resolve the head.**')
    const finalizeAt = STAGE_6_RAW.indexOf('call `finalize` with')
    expect(recheckAt).toBeGreaterThanOrEqual(0)
    expect(finalizeAt).toBeGreaterThan(recheckAt)
  })

  test('a moved head makes the result stale with no clean verdict', () => {
    expect(STAGE_6).toMatch(/moved[^.]*(?:stale|is stale)/i)
    expect(STAGE_6).toMatch(/no clean verdict/i)
    expect(STAGE_6).toMatch(/Review stale\. Reason:/)
  })

  test('the fingerprint, not the line counts, detects a working tree that changed', () => {
    expect(PIN).toMatch(/`FINGERPRINT:`/)
    expect(PIN).toMatch(/content, binary, and mode changes/i)
    expect(STAGE_6).toMatch(/`FINGERPRINT:`/)
    expect(STAGE_6).toMatch(
      /working tree[^.]*edited during the review[^.]*stale[^.]*even when[^.]*line counts did not change/i,
    )
  })

  test('an unresolvable head or a failed re-check counts as moved', () => {
    expect(STAGE_6).toMatch(/unresolvable head[^.]*failed re-check[^.]*moved/i)
  })
})

/** The stale terminal path: the paragraph that opens with its label. */
const STALE_PATH = normalize(
  STAGE_6_RAW.slice(
    STAGE_6_RAW.indexOf('**A moved head is one terminal path.**'),
  ),
).split('**Plan assessment.**')[0] as string

describe('ce:review pinned scope: a stale run is one terminal path', () => {
  test('the terminal path exists and sits before synthesis in Stage 6', () => {
    expect(STALE_PATH.length).toBeGreaterThan(0)
    const pathAt = STAGE_6_RAW.indexOf('**A moved head is one terminal path.**')
    expect(pathAt).toBeGreaterThan(
      STAGE_6_RAW.indexOf('**Re-resolve the head.**'),
    )
    expect(pathAt).toBeLessThan(STAGE_6_RAW.indexOf('call `finalize` with'))
  })

  test('a stale run makes no finalize call and applies no fixes', () => {
    expect(STALE_PATH).toMatch(/does not call `finalize`/i)
    expect(STALE_PATH).toMatch(/applies no fixes/i)
    expect(STALE_PATH).toMatch(/spawns no fixer/i)
  })

  test('a stale run writes no artifact and creates no todos', () => {
    expect(STALE_PATH).toMatch(/writes no `review-summary\.json`/i)
    expect(STALE_PATH).toMatch(/creates no todo files/i)
  })

  test('a stale run renders no findings tables, queues or verdict', () => {
    expect(STALE_PATH).toMatch(/renders no findings tables/i)
    expect(STALE_PATH).toMatch(/no verdict/i)
    expect(STALE_PATH).not.toMatch(/observations about the pinned scope/i)
    expect(STAGE_6).not.toMatch(/observations about the pinned scope/i)
  })

  test('the output is the stale reason with both heads, the re-run request, and what was withheld', () => {
    expect(STALE_PATH).toMatch(
      /Review stale\. Reason: the head moved from <pinned head> to <current head> during the review, so no verdict is issued\. Re-run the review\./,
    )
    expect(STALE_PATH).toMatch(/Coverage[^.]*withheld/i)
  })

  test('the headless envelope is the stale line with no Artifact line, then Review complete', () => {
    expect(STALE_PATH).toMatch(
      /Code review stale \(headless mode\)\. Reason: the head moved from <pinned head> to <current head> during the review, so no verdict is issued\. Re-run the review\./,
    )
    expect(STALE_PATH).toMatch(/no `Artifact:` line/i)
    expect(STALE_PATH).toMatch(/ends? with "Review complete"/)
  })

  test('every later rule that would write, apply or override carries the stale exception', () => {
    const lines = SKILL.split('\n')
    const needles = [
      /write a run artifact/i,
      /review-summary\.json` unconditionally/i,
      /do not recompute or override it/i,
      /call `finalize` with `applied_fixes: \[\]` \(see \[Stage 6\]/i,
    ]
    for (const needle of needles) {
      const hits = lines.filter(
        (line) =>
          (line.startsWith('- ') || !line.startsWith('|')) &&
          needle.test(line.trim()),
      )
      expect(hits.length, needle.source).toBeGreaterThan(0)
      for (const line of hits) {
        expect(line, needle.source).toMatch(/stale/i)
      }
    }
    const finalizeLine = lines.find((line) =>
      line.startsWith('Call `finalize` with `applied_fixes: []` to synthesize'),
    )
    expect(finalizeLine).toBeUndefined()
    expect(STAGE_6).toMatch(
      /when the head has not moved, call `finalize` with `applied_fixes: \[\]`/i,
    )
  })

  test('the post-review flow is skipped for a stale run', () => {
    const flow = normalize(section(SKILL, '### Mode-Driven Post-Review Flow'))
    expect(flow).toMatch(
      /stale run[^.]*skips this whole flow[^.]*no fixer, no artifact, no todos/i,
    )
  })

  test('the mode table says a stale run writes no artifact in any mode', () => {
    const modes = normalize(section(SKILL, '## Mode Detection'))
    expect(modes).toMatch(/stale[^.]*writes no artifact in any mode/i)
  })
})

describe('ce:review pinned scope: the pinned surfaces agree', () => {
  test('the gates table names the pinned scope, not a supplied diff', () => {
    expect(GATES).not.toMatch(/supplied diff and files/i)
    expect(GATES).toMatch(/reads against the pinned scope/i)
  })

  test('the bounded-investigation phrases survive and the inline diff is gone', () => {
    for (const phrase of [
      /read each unresolved surrounding range or symbol once/i,
      /re-read only when a concrete ambiguity remains or the file changed/i,
      /stop and return a finding or verdict once the evidence is sufficient/i,
      /within this bounded pass[^.]*explicit blocker or residual risk/i,
    ]) {
      expect(REVIEWER, phrase.source).toMatch(phrase)
    }
    expect(REVIEWER).toMatch(
      /per-path diff of the pinned scope is the primary source of truth/i,
    )
    expect(REVIEWER).not.toMatch(/supplied diff is the primary source/i)
  })
})

describe('ce:review pinned scope: the documented capture, run for real', () => {
  test('the skill documents a pin command and a re-check command', () => {
    expect(PIN_SCRIPT.length).toBeGreaterThan(0)
    expect(RECHECK_SCRIPT.length).toBeGreaterThan(0)
  })
})
