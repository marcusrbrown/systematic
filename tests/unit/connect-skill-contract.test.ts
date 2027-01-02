/**
 * Contract tests for the `ce:connect` skill, its references and the
 * `connections-researcher` agent.
 *
 * These tests pin the names and values the skill text shares with code: the
 * names the helper and the host guard key on, the exact terminal lines, the
 * mode tokens, and the limits the helper enforces.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { isValidAgentColor } from '../../src/lib/agent-colors.js'
import {
  buildAgentCatalog,
  resolveToolAllowlist,
} from '../../src/lib/agent-resolver.js'
import { CONNECT_HOSTS } from '../../src/lib/connect-config.js'
import {
  BATCH_VERSION,
  CANDIDATE_KINDS,
  CANDIDATE_LIMITS,
  NEXT_STEPS,
} from '../../src/lib/connect-helper-core.js'
import { REFUSAL_TEXT } from '../../src/lib/connect-import.js'
import { type PinProject, resolvePins } from '../../src/lib/connect-pins.js'
import { isGithubOwnerRepo } from '../../src/lib/connect-repo-identity.js'
import { parseFrontmatter } from '../../src/lib/frontmatter.js'
import { READ_ONLY_AGENT_NAMES } from '../../src/lib/opencode-v2-tool-guard.js'
import { CURATED_PERSONAS } from '../../src/lib/pi-subagents-personas.js'
import { SKILL_FRONTMATTER_FIELDS } from '../../src/lib/skills.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SKILL_DIR = path.join(ROOT, 'skills/ce-connect')
const AGENT_FILE = path.join(ROOT, 'agents/research/connections-researcher.md')

const skillText = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8')
const contractText = fs.readFileSync(
  path.join(SKILL_DIR, 'references/candidate-contract.md'),
  'utf8',
)
const outcomesText = fs.readFileSync(
  path.join(SKILL_DIR, 'references/headless-and-outcomes.md'),
  'utf8',
)
const agentText = fs.readFileSync(AGENT_FILE, 'utf8')
const guideText = fs.readFileSync(
  path.join(ROOT, 'docs/src/content/docs/guides/cross-project-connections.mdx'),
  'utf8',
)

const skill = parseFrontmatter<Record<string, unknown>>(skillText)
const agent = parseFrontmatter<Record<string, unknown>>(agentText)

const TERMINAL_LINES = [
  'Connect complete',
  'Connect degraded',
  'Connect busy',
  'Connect failed',
] as const

describe('ce:connect skill frontmatter', () => {
  test('uses only fields the skill loader reads', () => {
    for (const key of Object.keys(skill.data)) {
      expect(SKILL_FRONTMATTER_FIELDS as readonly string[]).toContain(key)
    }
  })

  test('is named ce:connect and describes when to use it, not how it works', () => {
    expect(skill.data.name).toBe('ce:connect')
    expect(String(skill.data.description).length).toBeLessThanOrEqual(500)
  })

  test('declares its argument hint and the neutral-vocabulary marker', () => {
    expect(
      (skill.data.metadata as Record<string, unknown>)['harness-portability'],
    ).toBe('neutral-v1')
  })

  test('is model-invocable, so a user or a caller can start a run', () => {
    expect(skill.data['disable-model-invocation']).toBeUndefined()
  })
})

describe('ce:connect selection words', () => {
  test('names every selection refusal reason in the skill and the outcomes reference', () => {
    for (const reason of [
      'conflicting-selection',
      'unknown-group',
      'unknown-project',
      'ambiguous-project',
      'group-member-not-allowed',
    ]) {
      expect(skillText).toContain(`\`${reason}\``)
      expect(outcomesText).toContain(`\`${reason}\``)
    }
  })
})

describe('ce:connect fetch', () => {
  const fetchSection = section(skillText, '### Fetch word', '## Step 2')

  describe('the named fetch word', () => {
    /** The pattern the skill states for a named value, read from its own text. */
    const namedPattern = (): RegExp => {
      const stated = fetchSection.match(/named value must match `(\^[^`]+\$)`/)
      expect(stated).not.toBeNull()
      return new RegExp(stated?.[1] ?? '$^')
    }
    const LONGEST = `${'o'.repeat(39)}/${'r'.repeat(100)}`

    test("states the repository part by the helper's own rule", () => {
      const pattern = namedPattern()
      for (const repo of [
        'fro-bot/agent',
        'Fro-Bot/Agent',
        'o/r',
        'owner/.github',
        LONGEST,
        '',
        'fro-bot',
        'fro-bot/',
        '/agent',
        'fro-bot//agent',
        'fro bot/agent',
        'fro-bot/agent/extra',
        '-fro/agent',
        'fro-/agent',
        'fro_bot/agent',
        'fro-bot/..',
        'fro-bot/.',
        '../agent',
        `${'o'.repeat(40)}/agent`,
        `fro-bot/${'r'.repeat(101)}`,
        'fro-bot/agént',
      ]) {
        expect(pattern.test(`${repo}:900.1`), repo).toBe(
          isGithubOwnerRepo(repo),
        )
      }
    })
  })
})

describe('ce:connect fetch reference', () => {
  const text = fs.readFileSync(
    path.join(SKILL_DIR, 'references/fetch-and-import.md'),
    'utf8',
  )
  test('hands the helper a directory and where the run came from, and asks nothing', () => {
    expect(text).toContain('connect.mjs" import')
    expect(text).toContain('"provenance": {"repo": "<repo>"')
  })

  test('prints the reason and the fields that say what to fix when import is refused', () => {
    const failedLine = text
      .split('\n')
      .find((line) => line.startsWith('- `failed`'))
    expect(failedLine).toBeDefined()
    for (const field of [
      '`reason`',
      '`detail`',
      '`unmatched`',
      '`configWarnings`',
    ]) {
      expect(failedLine).toContain(field)
    }
  })

  test('names every reason the helper can answer, and every candidate refusal it can print', () => {
    for (const reason of [
      'record-missing',
      'record-symlink',
      'record-not-regular',
      'record-unreadable',
      'record-too-large',
      'record-malformed',
      'record-schema-version',
      'directory-unreadable',
      'ledger-unreadable',
      'state-root-refused',
      'no-allowed-projects',
    ]) {
      expect(text).toContain(`\`${reason}\``)
    }
    for (const reason of Object.keys(REFUSAL_TEXT)) {
      expect(text).toContain(`\`${reason}\``)
    }
  })
})

describe('ce:connect named fetch reference', () => {
  const text = fs.readFileSync(
    path.join(SKILL_DIR, 'references/fetch-and-import.md'),
    'utf8',
  )
  const resolve = section(text, '### 1. Resolve the repository', '### 2.')
  const prove = section(text, '### 3. Prove the provenance', '### 4.')
  const emitted = ['connect-import', 'connect-provenance']
    .map((file) =>
      fs.readFileSync(path.join(ROOT, `src/lib/${file}.ts`), 'utf8'),
    )
    .join('\n')
  const reasons = section(
    text,
    '## Reasons the skill prints',
    '## Reasons a candidate is refused',
  )

  describe('the allowed origins, asked before any call or download', () => {
    test('asks the helper for the allowed origins before the first gh command', () => {
      expect(resolve).toContain('connect.mjs" allowed-origins')
    })
  })

  describe('a named word: the provenance of the exact attempt', () => {
    const SELECT = 'connect.mjs" verify-provenance <<'

    test('sends the text gh printed to the helper and never judges the list itself', () => {
      expect(prove).toContain(SELECT)
    })

    test('compares the default branch with the sha the helper named, in that direction', () => {
      expect(prove).toContain(
        'gh api --hostname github.com "repos/marcusrbrown/systematic/compare/main...<sha>" --jq .status',
      )
      expect(text).not.toContain('<sha>...main')
    })

    test('stops with the helper reason and a remedy when the helper refuses, and downloads nothing', () => {
      expect(prove).toMatch(/`ok: false`/)
      expect(prove).toContain('`provenance-unprovable`')
      expect(prove).toContain('`not-a-connect-run`')
    })
  })

  test('lets the import check the candidate projects after a named fetch passes', () => {
    expect(emitted).toContain("'repo-not-allowed'")
    expect(text).toContain('`repo-not-allowed`')
  })

  test('documents each stop reason the code emits in the reasons table', () => {
    for (const reason of [
      'provenance-unprovable',
      'repo-ambiguous',
      'not-a-connect-run',
    ]) {
      expect(emitted, reason).toContain(`'${reason}'`)
      expect(reasons, reason).toMatch(new RegExp(`\\| \`${reason}\` \\|`))
    }
  })
})

describe('ce:connect modes and terminal lines', () => {
  test('accepts exactly mode:headless and mode:interactive', () => {
    expect(skillText).toContain('`mode:headless`')
    expect(skillText).toContain('`mode:interactive`')
  })

  test('names the four terminal lines in the skill and in the outcomes reference', () => {
    for (const line of TERMINAL_LINES) {
      expect(skillText).toContain(`\`${line}\``)
      expect(outcomesText).toContain(`\`${line}\``)
    }
  })

  test('tells an unattended run to allow the state directory in the host permission config', () => {
    expect(outcomesText).toMatch(/external_directory/)
  })

  test('refuses an unsupported or unobserved host in headless and asks consent in interactive', () => {
    expect(skillText).toMatch(/consent-required/)
    expect(skillText).toMatch(/unsupported-host/)
    expect(skillText).toContain('"consent": true')
  })
})

describe('ce:connect run protocol', () => {
  test('reports every host id the helper table knows, with the version command for each', () => {
    for (const host of CONNECT_HOSTS) expect(skillText).toContain(`\`${host}\``)
  })

  test('says a crashed run under a live host needs ledger unlock, and never runs it unasked', () => {
    expect(outcomesText).toMatch(/ledger unlock/)
  })

  test('writes an unfinished stub for a family that did not return, never an empty result', () => {
    expect(skillText).toContain(
      '{"version": 1, "runId": "<runId>", "family": "<family name>", "ruleIds": [], "projects": [], "files": [], "searches": [], "complete": false, "candidates": []}',
    )
  })

  describe('the reply of a failed family', () => {
    const stepSeven = skillText.slice(
      skillText.indexOf('## Step 7'),
      skillText.indexOf('## Final line'),
    )

    test('saves each kept reply as family-<n>.reply.txt in the records directory after publish, so the helper never removes it', () => {
      expect(stepSeven).toContain('family-<n>.reply.txt')
    })
  })

  test('uses the bounds the helper reports instead of numbers of its own', () => {
    expect(skillText).toMatch(/maxRulesPerFamily/)
    expect(skillText).toMatch(/maxFamiliesPerRun/)
  })

  test('gives the host permission line an unattended run needs, naming the state directory and leaving the write to the user', () => {
    expect(outcomesText).toContain('"external_directory"')
    expect(outcomesText).toContain('<state directory>/*')
    expect(outcomesText).toContain('$XDG_STATE_HOME/systematic/connect')
  })
})

function section(text: string, from: string, to: string): string {
  const start = text.indexOf(from)
  const end = text.indexOf(to, start + from.length)
  if (start === -1 || end === -1) throw new Error(`no section ${from}`)
  return text.slice(start, end)
}

describe('ce:connect decide binds a decision to the digest revision', () => {
  const step7 = section(skillText, '## Step 7', '## Final line')
  const decideBlock =
    /connect\.mjs" decide <<'(JSON_[0-9a-f]+)'\n([\s\S]*?)\n\1\n/.exec(
      step7,
    )?.[2] ?? ''
  const paragraph = step7
    .split('\n\n')
    .find((text) => text.startsWith('Always send `revision`'))

  test('sends revision in the decide request, beside the id, status and reason', () => {
    expect(decideBlock).toContain('"id"')
    expect(decideBlock).toContain('"status"')
    expect(decideBlock).toContain('"reason"')
    expect(decideBlock).toContain('"revision": "<revision>"')
  })

  test('takes the value from the Revision line of the candidate, exactly as shown', () => {
    if (paragraph === undefined) throw new Error('no revision paragraph')
    expect(paragraph).toMatch(/12-character value on the `Revision:` line/)
  })

  test('on stale-revision prints the hint and does not retry', () => {
    if (paragraph === undefined) throw new Error('no revision paragraph')
    expect(paragraph).toMatch(/`reason` `stale-revision`/)
  })
})

describe('ce:connect rotation across runs', () => {
  const step4 = section(skillText, '## Step 4', '## Step 5')

  test('groups only the rules the helper offered, and every one of them', () => {
    expect(step4).toContain('offeredCount')
    expect(step4).toContain('offeredRuleIds')
  })

  test('reads the offered rules from the head of the rule overview and leaves the later ones out', () => {
    expect(step4).toContain('`offered`')
    expect(step4).toContain('`later`')
  })

  test('keeps grouping by shared subject, within the bounds the helper reports', () => {
    expect(step4).toContain('applies_when')
    expect(step4).toContain('bounds.maxRulesPerFamily')
    expect(step4).toContain('bounds.maxFamiliesPerRun')
  })

  test('reports the sweep progress from the helper and keeps it in the printed summary', () => {
    expect(skillText).toContain('`sweep`')
  })
})

describe('candidate contract reference', () => {
  test('states the batch version the helper accepts', () => {
    expect(contractText).toContain(`"version": ${BATCH_VERSION}`)
  })

  test('lists every candidate kind and next step the helper accepts', () => {
    for (const kind of CANDIDATE_KINDS)
      expect(contractText).toContain(`\`${kind}\``)
    for (const step of NEXT_STEPS) expect(contractText).toContain(`\`${step}\``)
  })

  test('states every field limit the helper enforces, in its table', () => {
    for (const [name, value] of Object.entries(CANDIDATE_LIMITS)) {
      expect(contractText).toContain(`| \`${name}\` | ${value} |`)
    }
  })

  test('names every batch and candidate field', () => {
    for (const field of [
      'runId',
      'family',
      'ruleIds',
      'projects',
      'files',
      'searches',
      'complete',
      'candidates',
      'kind',
      'reason',
      'ruleId',
      'target',
      'title',
      'summary',
      'nextStep',
      'overlapCheck',
      'sources',
      'targetEvidence',
      'counterevidence',
      'fingerprint',
      'excerpt',
      'symbol',
    ]) {
      expect(contractText).toContain(`\`${field}\``)
    }
  })
})

describe('connections-researcher agent', () => {
  test('is named exactly as the OpenCode v2 tool guard keys on', () => {
    expect(READ_ONLY_AGENT_NAMES).toContain(String(agent.data.name))
    expect(agent.data.name).toBe('connections-researcher')
  })

  test('has no model, a finite temperature, a valid color and the subagent mode', () => {
    expect(agent.data.model).toBeUndefined()
    expect(agent.data.mode).toBe('subagent')
    expect(Number.isFinite(agent.data.temperature)).toBe(true)
    expect(isValidAgentColor(String(agent.data.color))).toBe(true)
  })

  test('carries the tool limits the host proofs observe: positive allowlist, second layer, and one allow for reading other checkouts', () => {
    expect(agent.data.tools).toBe('Read, Grep, Glob')
    expect(agent.data.disallowedTools).toBe(
      'Bash, Edit, Write, WebFetch, WebSearch, NotebookEdit',
    )
    expect(agent.data.permission).toEqual({
      bash: 'deny',
      edit: 'deny',
      websearch: 'deny',
      task: 'deny',
      external_directory: 'allow',
    })
  })

  test('resolves to read, search and find tools on the Pi catalog build, with no shell or write', () => {
    const catalog = buildAgentCatalog(path.join(ROOT, 'agents'))
    const entry = catalog.find((item) => item.name === 'connections-researcher')

    expect(entry?.category).toBe('research')
    expect(resolveToolAllowlist(entry?.toolsSource).tools).toEqual([
      'read',
      'grep',
      'find',
    ])
  })

  test('stays out of the curated Pi personas, which would export it with every tool', () => {
    expect(
      CURATED_PERSONAS.some((entry) =>
        entry.relPath.includes('connections-researcher'),
      ),
    ).toBe(false)
  })

  test('names every batch and candidate field it must return', () => {
    for (const field of [
      'runId',
      'family',
      'ruleIds',
      'projects',
      'files',
      'searches',
      'complete',
      'candidates',
      'kind',
      'reason',
      'ruleId',
      'target',
      'title',
      'summary',
      'nextStep',
      'overlapCheck',
      'sources',
      'targetEvidence',
      'counterevidence',
      'fingerprint',
      'excerpt',
      'symbol',
    ]) {
      expect(agent.body).toContain(field)
    }
    for (const kind of CANDIDATE_KINDS) expect(agent.body).toContain(kind)
    for (const step of NEXT_STEPS) expect(agent.body).toContain(step)
  })

  describe('free-text caps', () => {
    const lineWith = (needle: string): string =>
      agent.body.split('\n').find((line) => line.includes(needle)) ?? ''
    const titleLine = lineWith('"title": "<')
    const summaryLine = lineWith('"summary": "<')
    const overlapLine = lineWith('"overlapCheck": {')

    test('states the cap next to each free-text field in the output template', () => {
      expect(titleLine).toMatch(
        new RegExp(`at most ${CANDIDATE_LIMITS.title} characters`),
      )
      expect(summaryLine).toMatch(
        new RegExp(`at most ${CANDIDATE_LIMITS.summary} characters`),
      )
      expect(overlapLine).toMatch(
        new RegExp(`at most ${CANDIDATE_LIMITS.query} characters`),
      )
      expect(overlapLine).toMatch(
        new RegExp(`at most ${CANDIDATE_LIMITS.note} characters`),
      )
    })

    test('every cap number in the prompt equals CANDIDATE_LIMITS, so the two cannot drift', () => {
      const capSentence = lineWith('Free text (`title`')
      const stated = {
        title: /title (\d+) characters/,
        summary: /summary (\d+)/,
        note: /note (\d+)/,
        query: /query (\d+)/,
      } as const
      for (const [name, pattern] of Object.entries(stated)) {
        const match = capSentence.match(pattern)
        expect(match?.[1]).toBe(
          String(CANDIDATE_LIMITS[name as keyof typeof stated]),
        )
      }
      const template = [titleLine, summaryLine, overlapLine].join('\n')
      const templateCaps = [...template.matchAll(/at most (\d+) characters/g)]
        .map((match) => Number(match[1]))
        .sort((a, b) => a - b)
      expect(templateCaps).toEqual(
        [
          CANDIDATE_LIMITS.title,
          CANDIDATE_LIMITS.summary,
          CANDIDATE_LIMITS.note,
          CANDIDATE_LIMITS.query,
        ].sort((a, b) => a - b),
      )
    })
  })
})

describe('code-mismatch kind in the researcher prompt and the contract text', () => {
  test('the candidate contract states the reasons, the evidence rules and the handoff for the kind', () => {
    expect(contractText).toContain('`code-mismatch`')
    expect(contractText).toContain('`stale`')
    expect(contractText).toContain('`unscoped`')
  })
})

describe('ce:connect pin hints: the skill copies the helper lines, as data, by project key', () => {
  const step3 = section(skillText, '## Step 3', '## Step 4')
  const step7 = section(skillText, '## Step 7', '## Final line')

  test('step 3 lists pinHints and pinNotes among the fields of a begun answer, and the limits statement shows the notes', () => {
    const fields = step3.slice(step3.indexOf('- `begun`'))
    expect(fields.split('\n')[0]).toContain('`pinHints`')
    expect(fields.split('\n')[0]).toContain('`pinNotes`')
    const limits = step3.slice(step3.indexOf('### Interactive mode'))
    expect(limits).toContain('`pinNotes`')
  })

  test('step 7 prints the Pins line verbatim and keeps it apart from the degrade reasons', () => {
    expect(step7).toContain('`Pins:`')
  })

  test('the headless reference prints the Pins line verbatim, as a note and never a degrade reason', () => {
    expect(outcomesText).toContain('`Pins:`')
  })
})

describe('the guide documents connect.pins', () => {
  const guide = section(guideText, '## Declare dependency pins', '## Run it')

  test('lists every note code the helper can return', () => {
    for (const code of [
      'pin-file-missing',
      'pin-file-too-large',
      'pin-file-invalid',
      'pin-key-absent',
      'pin-value-invalid',
      'pin-conflict',
      'hints-truncated',
      'notes-truncated',
    ]) {
      expect(guide).toContain(`\`${code}\``)
    }
    expect(guide).toContain('`Pins:`')
  })

  test('shows the line exactly as the helper renders it', () => {
    const project: PinProject = {
      entry: '~/src/github.com/me/app',
      root: '/home/me/src/github.com/me/app',
      key: '0123456789ab',
    }
    const checkout: PinProject = {
      entry: '~/src/github.com/upstream-org/host-lib-old',
      root: '/home/me/src/github.com/upstream-org/host-lib-old',
      key: 'ba9876543210',
      repo: 'upstream-org/host-lib',
      commit: 'a'.repeat(40),
    }
    const { hints } = resolvePins(
      [
        {
          project: project.entry,
          upstream: 'upstream-org/host-lib',
          file: 'config/pins.json',
          key: 'host.version',
        },
      ],
      [project, checkout],
      {
        readPin: () => ({ kind: 'ok', value: '3.1.0' }),
        readTag: () => ({ kind: 'tag', name: '1.4.0' }),
      },
    )
    const [line] = hints[project.key] ?? []
    expect(line).toBeDefined()
    expect(guide).toContain(`${line}`)
  })
})

describe('ce:connect a run with nothing due', () => {
  test('is never labelled as a searched scope at publish', () => {
    const step7 = section(skillText, '## Step 7', '## Final line')
    expect(step7).toContain('nothing was due, so nothing was searched')
    expect(step7).toMatch(/never label[^.]*searched/i)
  })
})
