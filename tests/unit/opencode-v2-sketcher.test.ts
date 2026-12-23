import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  type Mock,
  spyOn,
  test,
} from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'

import type { SketcherTools } from '../../src/lib/config-schema.js'
import {
  createSafeGuard,
  setupOpenCodeV2,
  type V2Snapshot,
} from '../../src/lib/opencode-v2.js'
import { BOOTSTRAP_ENTRY_KEY } from '../../src/lib/opencode-v2-bootstrap.js'
import {
  CODEMODE_AGENTS_INSTRUCTION_KEY,
  CODEMODE_INSTRUCTION_KEY,
  cutHostUpdateMessages,
  cutHostUpdates,
  cutInstructionEntries,
  decideSketcherRequest,
  installSketcher,
  isBundledSketcherPrompt,
  MCP_GUIDANCE_INSTRUCTION_KEY,
  SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
  SKILL_GUIDANCE_INSTRUCTION_KEY,
} from '../../src/lib/opencode-v2-sketcher.js'

const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')
const COMPOSED = 'SKETCHER-COMPOSED-PROMPT\n\nTool: shell.'
const BOOTSTRAP_TEXT =
  '<SYSTEMATIC_WORKFLOWS>load skills first</SYSTEMATIC_WORKFLOWS>'
const CODEMODE_TEXT = '# Code Mode\nexecute runs scripts.'
const OTHER_TEXT = 'Another plugin says:  keep   this\tbyte for byte.\n'
const DATE_TEXT = 'Today is a day.'
// What another plugin's own hook writes into the first system part.
const APPENDED = '## Another plugin\n\nIts own guidance.'
const PREPENDED = 'Another plugin speaks first.'

interface Part {
  type: 'text'
  text: string
  metadata?: unknown
}

/** The instruction part as the host builds it: one text, a `{key, text}` list. */
function instructionPart(
  entries: readonly { key: string; text: string }[],
): Part {
  return {
    type: 'text',
    text: entries.map((entry) => entry.text).join('\n\n'),
    metadata: { experimental: { instructions: entries } },
  }
}

function standardSystem(): Part[] {
  return [
    { type: 'text', text: COMPOSED },
    instructionPart([
      { key: CODEMODE_INSTRUCTION_KEY, text: CODEMODE_TEXT },
      { key: 'core/date', text: DATE_TEXT },
      { key: 'api/other-plugin.entry', text: OTHER_TEXT },
      { key: SKETCHER_BOOTSTRAP_INSTRUCTION_KEY, text: BOOTSTRAP_TEXT },
    ]),
  ]
}

// The host's text for the two entries a shell-only agent cannot use (the pinned OpenCode host,
// `mcp/instructions.ts` and `codemode/agents.ts`).
const MCP_TEXT = [
  '<mcp_instructions>',
  '  <server name="context7">',
  '    Use tools from this server through `execute` under `tools["context7"]`.',
  '    Call Context7 for current docs.',
  '    ',
  '    Skip it for concepts.',
  '  </server>',
  '</mcp_instructions>',
].join('\n')
const CODEMODE_AGENTS_TEXT = [
  '## agent(), agent.start() and llm() in Code Mode',
  '',
  'Scripts you run with `execute` also have these globals:',
  '- `await agent(prompt, { schema?, agent?, model?, label?, retries? })` starts a subagent (default `"general"`, use `"explore"` for read-only work) in its own child session, waits for it, returns its final text or a value checked against `schema` (a JSON Schema object), and stops anything it left running.',
  '- `await agent.start({ agent?, model?, label? })` starts a reusable worker handle (`id`, `await ask(message, { schema?, retries? })`, `await jobs()`, `await stop()`, `await close()`). Handles close automatically when `execute` returns — put multi-turn `w.ask()` calls in the same `execute` script; closed workers stay readable in history, not promptable.',
  "- `await llm(prompt, { schema?, system?, model?, label?, retries? })` makes one fast model call with no tools and no history (defaults to the model's low variant). Use it whenever the script already has the text to classify, extract, summarize or verify.",
  '',
  'For speed, put scouting, per-item pipelining (`Promise.all(items.map(async (item) => { const a = await ...; const b = a.flagged ? await ... : null; return ... }))`), and writing final files in ONE `execute` call instead of bouncing intermediate results back to the main session between turns. Read small shared files once in the script and include them in prompts instead of having every worker re-read them. `model` is `"providerID/modelID"` or `"providerID/modelID#variant"` (for example a `#low` variant for mechanical stages); omit it to inherit. Look ids and variants up with `tools.opencode.models`. After any usage/rate limit, no more calls start.',
  '',
  'Each `agent()` or `agent.start()` worker is a full subagent run. Start agents only when the user asks for parallel agents, multi-agent work or a workflow; otherwise describe what a script would do and ask. Load the `codemode-agents` skill only if you need advanced multi-stage patterns.',
].join('\n')

/** The standard system parts with the host's MCP and Code Mode agents entries added. */
function guidanceSystem(): Part[] {
  return [
    { type: 'text', text: COMPOSED },
    instructionPart([
      { key: CODEMODE_INSTRUCTION_KEY, text: CODEMODE_TEXT },
      { key: CODEMODE_AGENTS_INSTRUCTION_KEY, text: CODEMODE_AGENTS_TEXT },
      { key: MCP_GUIDANCE_INSTRUCTION_KEY, text: MCP_TEXT },
      { key: 'core/date', text: DATE_TEXT },
      { key: 'api/other-plugin.entry', text: OTHER_TEXT },
      { key: SKETCHER_BOOTSTRAP_INSTRUCTION_KEY, text: BOOTSTRAP_TEXT },
    ]),
  ]
}

const systemTexts = (system: readonly Part[]): string[] =>
  system.map((part) => part.text)

function decide(
  tools: SketcherTools,
  toolKeys: readonly string[],
  overrides: {
    agent?: string
    system?: readonly Part[]
    extraTools?: readonly string[]
  } = {},
) {
  return decideSketcherRequest({
    agent: overrides.agent ?? 'sketcher',
    systemTexts: systemTexts(overrides.system ?? standardSystem()),
    toolKeys,
    tools,
    extraTools: overrides.extraTools ?? [],
    composed: COMPOSED,
  })
}

describe('SKETCHER_BOOTSTRAP_INSTRUCTION_KEY', () => {
  test('is the host-prefixed key of the bootstrap entry', () => {
    expect(SKETCHER_BOOTSTRAP_INSTRUCTION_KEY).toBe(
      `api/${BOOTSTRAP_ENTRY_KEY}`,
    )
  })
})

describe('decideSketcherRequest: who owns the request', () => {
  test('leaves a request for any other agent alone', () => {
    expect(
      decide('shell', ['shell'], { agent: 'orchestrator' }),
    ).toBeUndefined()
  })

  test('leaves a sketcher request whose system text is not the composed text alone', () => {
    const system: Part[] = [
      { type: 'text', text: 'The user wrote their own sketcher.' },
      ...standardSystem().slice(1),
    ]
    expect(decide('shell', ['shell', 'read'], { system })).toBeUndefined()
  })

  test('leaves a request with no system text alone', () => {
    expect(decide('shell', ['shell'], { system: [] })).toBeUndefined()
  })

  test('takes the bundled text whatever else surrounds it in the system parts', () => {
    const system: Part[] = [
      { type: 'text', text: `${COMPOSED}\n` },
      ...standardSystem().slice(1),
    ]
    expect(decide('shell', ['shell'], { system })).toBeDefined()
  })

  test.each([
    ['alone', COMPOSED],
    ['followed by another plugin’s block', `${COMPOSED}\n\n${APPENDED}`],
    ['preceded by another plugin’s block', `${PREPENDED}\n\n${COMPOSED}`],
    ['between two such blocks', `${PREPENDED}\n\n${COMPOSED}\n\n${APPENDED}`],
  ])('takes the composed prompt %s in one system part', (_shape, text) => {
    const system: Part[] = [
      { type: 'text', text },
      ...standardSystem().slice(1),
    ]
    expect(decide('shell', ['shell', 'read'], { system })?.keep).toEqual([
      'shell',
    ])
  })

  test.each(['sketcher', 'orchestrator'])(
    'leaves an agent named %s alone when its prompt only quotes a line of the composed prompt',
    (agent) => {
      const system: Part[] = [
        {
          type: 'text',
          text: `My own prompt. It quotes "Tool: shell." and SKETCHER-COMPOSED-PROMPT.`,
        },
        ...standardSystem().slice(1),
      ]
      expect(decide('shell', ['shell'], { agent, system })).toBeUndefined()
    },
  )

  test('leaves a request whose composed prompt was changed inside alone', () => {
    const system: Part[] = [
      {
        type: 'text',
        text: COMPOSED.replace('\n\n', `\n\n${APPENDED}\n\n`),
      },
      ...standardSystem().slice(1),
    ]
    expect(decide('shell', ['shell'], { system })).toBeUndefined()
  })
})

describe('decideSketcherRequest: the tools a setting keeps', () => {
  const HOST_TOOLS = ['shell', 'execute', 'read', 'subagent', 'skill']

  test('shell keeps only the shell key', () => {
    const decision = decide('shell', HOST_TOOLS)
    expect(decision?.keep).toEqual(['shell'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('execute keeps only execute', () => {
    const decision = decide('execute', HOST_TOOLS)
    expect(decision?.keep).toEqual(['execute'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('both keeps both', () => {
    const decision = decide('both', HOST_TOOLS)
    expect([...(decision?.keep ?? [])].sort()).toEqual(['execute', 'shell'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('shell with no direct shell keeps nothing and says so, with no substitute', () => {
    const decision = decide('shell', ['execute', 'read'])
    expect(decision?.keep).toEqual([])
    expect(decision?.diagnostic).toContain('shell')
  })

  test('both with the shell inside execute keeps execute alone and says nothing', () => {
    const decision = decide('both', ['execute', 'read', 'subagent'])
    expect(decision?.keep).toEqual(['execute'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('execute with no execute tool keeps nothing and says so', () => {
    const decision = decide('execute', ['shell', 'read'])
    expect(decision?.keep).toEqual([])
    expect(decision?.diagnostic).toContain('execute')
  })

  test('both with no execute tool still offers the shell and says so', () => {
    const decision = decide('both', ['shell', 'read'])
    expect(decision?.keep).toEqual(['shell'])
    expect(decision?.diagnostic).toContain('execute')
  })

  test('both with neither tool keeps nothing and says so', () => {
    const decision = decide('both', ['read'])
    expect(decision?.keep).toEqual([])
    expect(decision?.diagnostic).toBeDefined()
  })
})

describe('decideSketcherRequest: the extra tools a user names', () => {
  const OFFERED = ['shell', 'question', 'read']
  const kept = (decision: ReturnType<typeof decide>) =>
    [...(decision?.keep ?? [])].sort()

  test('keeps a listed id the request offers beside the selected tool', () => {
    const decision = decide('shell', OFFERED, { extraTools: ['question'] })
    expect(kept(decision)).toEqual(['question', 'shell'])
    expect(decision?.missing).toBeUndefined()
    expect(decision?.diagnostic).toBeUndefined()
  })

  test.each([
    ['shell', ['shell', 'execute', 'read'], ['shell']],
    ['execute', ['shell', 'execute', 'read'], ['execute']],
    ['both', ['shell', 'execute', 'read'], ['shell', 'execute']],
    ['both', ['execute', 'read'], ['execute']],
  ] as const)(
    'with an empty list the decision for %s over %j is the base selection alone',
    (tools, toolKeys, keep) => {
      const always = [
        SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
        SKILL_GUIDANCE_INSTRUCTION_KEY,
      ]
      expect(decide(tools, toolKeys, { extraTools: [] })).toStrictEqual({
        keep: [...keep],
        cutKeys:
          tools === 'shell'
            ? [
                ...always,
                CODEMODE_INSTRUCTION_KEY,
                CODEMODE_AGENTS_INSTRUCTION_KEY,
                MCP_GUIDANCE_INSTRUCTION_KEY,
              ]
            : always,
      })
    },
  )

  test('duplicates and an id the selection already keeps add nothing', () => {
    const decision = decide('shell', OFFERED, {
      extraTools: ['question', 'question', 'shell'],
    })
    expect(kept(decision)).toEqual(['question', 'shell'])
    expect(decision?.missing).toBeUndefined()
  })

  test('an id listed twice and not offered is missing once', () => {
    const decision = decide('shell', OFFERED, {
      extraTools: ['gone', 'gone'],
    })
    expect(decision?.missing).toEqual(['gone'])
  })

  test.each(['Question', ' question', 'question '])(
    'matching is literal: %j is not question',
    (id) => {
      const decision = decide('shell', OFFERED, { extraTools: [id] })
      expect(kept(decision)).toEqual(['shell'])
      expect(decision?.missing).toEqual([id])
    },
  )

  test('keeps the offered ids and names the others, in list order', () => {
    const decision = decide('shell', OFFERED, {
      extraTools: ['b_gone', 'read', 'a_gone'],
    })
    expect(kept(decision)).toEqual(['read', 'shell'])
    expect(decision?.missing).toEqual(['b_gone', 'a_gone'])
  })

  test('keeping execute under shell cuts what shell cuts', () => {
    const toolKeys = ['shell', 'execute']
    const decision = decide('shell', toolKeys, { extraTools: ['execute'] })
    expect(kept(decision)).toEqual(['execute', 'shell'])
    expect(decision?.cutKeys).toEqual(decide('shell', toolKeys)?.cutKeys)
  })

  test('both still falls back to execute when the shell is not offered, whatever is named', () => {
    const decision = decide('both', ['execute', 'question'], {
      extraTools: ['question'],
    })
    expect(kept(decision)).toEqual(['execute', 'question'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('a named tool does not stand in for a selected tool the host does not offer', () => {
    const decision = decide('shell', ['question', 'read'], {
      extraTools: ['question'],
    })
    expect(kept(decision)).toEqual(['question'])
    expect(decision?.diagnostic).toContain('shell')
  })
})

describe('decideSketcherRequest: the instruction entries cut', () => {
  test('always cuts the bootstrap entry', () => {
    for (const tools of ['shell', 'execute', 'both'] as const) {
      expect(decide(tools, ['shell', 'execute'])?.cutKeys).toContain(
        SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
      )
    }
  })

  test('cuts the Code Mode catalog with shell and keeps it with execute or both', () => {
    expect(decide('shell', ['shell'])?.cutKeys).toContain(
      CODEMODE_INSTRUCTION_KEY,
    )
    expect(decide('execute', ['execute'])?.cutKeys).not.toContain(
      CODEMODE_INSTRUCTION_KEY,
    )
    expect(decide('both', ['shell', 'execute'])?.cutKeys).not.toContain(
      CODEMODE_INSTRUCTION_KEY,
    )
  })

  test('the MCP and Code Mode agents entries are the host keys', () => {
    expect(MCP_GUIDANCE_INSTRUCTION_KEY).toBe('core/mcp-guidance')
    expect(CODEMODE_AGENTS_INSTRUCTION_KEY).toBe('core/codemode-agents')
  })

  test('cuts the MCP and Code Mode agents entries with shell and keeps them with execute or both', () => {
    const shell = decide('shell', ['shell'])?.cutKeys
    expect(shell).toContain(MCP_GUIDANCE_INSTRUCTION_KEY)
    expect(shell).toContain(CODEMODE_AGENTS_INSTRUCTION_KEY)
    for (const [tools, toolKeys] of [
      ['execute', ['execute']],
      ['both', ['shell', 'execute']],
    ] as const) {
      const cutKeys = decide(tools, toolKeys)?.cutKeys
      expect(cutKeys).not.toContain(MCP_GUIDANCE_INSTRUCTION_KEY)
      expect(cutKeys).not.toContain(CODEMODE_AGENTS_INSTRUCTION_KEY)
    }
  })
})

describe('cutInstructionEntries: the MCP and Code Mode agents entries', () => {
  test('with shell both entries go and every other entry stays byte for byte', () => {
    const system = guidanceSystem()
    const cutKeys = decide('shell', ['shell'], { system })?.cutKeys ?? []
    cutInstructionEntries(system, cutKeys)
    const after = system[1]?.text ?? ''
    expect(after).not.toContain('mcp_instructions')
    expect(after).not.toContain('context7')
    expect(after).not.toContain('agent.start()')
    expect(after).toContain(DATE_TEXT)
    expect(after).toContain(OTHER_TEXT)
  })

  test.each([
    ['execute', ['execute']],
    ['both', ['shell', 'execute']],
  ] as const)('with %s both entries stay', (tools, toolKeys) => {
    const system = guidanceSystem()
    const before = structuredClone(system)
    const cutKeys = decide(tools, toolKeys, { system })?.cutKeys ?? []
    cutInstructionEntries(system, cutKeys)
    expect(system[1]?.text).toContain(MCP_TEXT)
    expect(system[1]?.text).toContain(CODEMODE_AGENTS_TEXT)
    expect(system[1]?.text).not.toContain('SYSTEMATIC_WORKFLOWS')
    expect(before[1]?.text).toContain(MCP_TEXT)
  })

  test('a host without the entries is not affected', () => {
    const system = standardSystem()
    const before = structuredClone(system)
    cutInstructionEntries(system, [
      MCP_GUIDANCE_INSTRUCTION_KEY,
      CODEMODE_AGENTS_INSTRUCTION_KEY,
    ])
    expect(system).toEqual(before)
  })
})

describe('decideSketcherRequest: the host skills entry', () => {
  const SKILL_TEXT =
    'Use the skill tool.\n<available_skills>\n- a\n</available_skills>'

  test('is core/skill-guidance', () => {
    expect(SKILL_GUIDANCE_INSTRUCTION_KEY).toBe('core/skill-guidance')
  })

  test.each([
    ['shell', ['shell']],
    ['execute', ['execute']],
    ['both', ['shell', 'execute']],
  ] as const)(
    'with tools %s the entry is cut and another entry in the part is kept byte for byte',
    (tools, toolKeys) => {
      const cutKeys = decide(tools, toolKeys)?.cutKeys ?? []
      expect(cutKeys).toContain(SKILL_GUIDANCE_INSTRUCTION_KEY)
      const system: Part[] = [
        { type: 'text', text: COMPOSED },
        instructionPart([
          { key: 'core/date', text: DATE_TEXT },
          { key: SKILL_GUIDANCE_INSTRUCTION_KEY, text: SKILL_TEXT },
          { key: 'api/other-plugin.entry', text: OTHER_TEXT },
        ]),
      ]
      cutInstructionEntries(system, cutKeys)
      expect(system[1]?.text).not.toContain('available_skills')
      expect(system[1]?.text).not.toContain('skill tool')
      expect(system[1]?.text).toBe(`${DATE_TEXT}\n\n\n\n${OTHER_TEXT}`)
    },
  )
})

describe('cutInstructionEntries', () => {
  test('removes the named entry text and keeps every other entry byte for byte', () => {
    const system = standardSystem()
    const before = system[1]?.text ?? ''
    cutInstructionEntries(system, [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    const after = system[1]?.text ?? ''
    expect(after).not.toContain('<SYSTEMATIC_WORKFLOWS>')
    expect(after).toBe(before.replace(BOOTSTRAP_TEXT, ''))
    expect(after).toContain(OTHER_TEXT)
    expect(after).toContain(DATE_TEXT)
    expect(after).toContain(CODEMODE_TEXT)
    expect(system[0]?.text).toBe(COMPOSED)
  })

  test('cuts several keys and leaves a key that is absent alone', () => {
    const system = standardSystem()
    cutInstructionEntries(system, [
      SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
      CODEMODE_INSTRUCTION_KEY,
      'api/not-there',
    ])
    const after = system[1]?.text ?? ''
    expect(after).not.toContain('Code Mode')
    expect(after).not.toContain('SYSTEMATIC_WORKFLOWS')
    expect(after).toContain(OTHER_TEXT)
  })

  test('treats replacement patterns in the entry text as text', () => {
    const text = 'cost $& and $1 stay literal'
    const system: Part[] = [
      instructionPart([
        { key: SKETCHER_BOOTSTRAP_INSTRUCTION_KEY, text },
        { key: 'core/date', text: DATE_TEXT },
      ]),
    ]
    cutInstructionEntries(system, [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    expect(system[0]?.text).not.toContain('$&')
    expect(system[0]?.text).toContain(DATE_TEXT)
  })

  test('leaves a part with no instruction listing alone, and tolerates odd input', () => {
    const plain: Part = { type: 'text', text: BOOTSTRAP_TEXT }
    const system: unknown[] = [plain, null, 'text', { text: 5 }]
    cutInstructionEntries(system, [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    expect(plain.text).toBe(BOOTSTRAP_TEXT)
    expect(() => cutInstructionEntries(undefined, ['x'])).not.toThrow()
  })

  test('does not cut an entry whose text is not in the part', () => {
    const part = instructionPart([
      { key: SKETCHER_BOOTSTRAP_INSTRUCTION_KEY, text: BOOTSTRAP_TEXT },
    ])
    part.text = 'someone else rewrote this part'
    cutInstructionEntries([part], [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    expect(part.text).toBe('someone else rewrote this part')
  })
})

// --- The host's update messages -------------------------------------------------

const SKILL_HEAD = [
  'Skills provide specialized instructions and workflows for specific tasks.',
  'Use the skill tool to load a skill when a task matches its description.',
  'The user may also invoke a skill directly. When that happens, its instructions appear in the conversation as a <skill_content> block, the same shape the skill tool returns. A skill that is already present this way does not need to be invoked again.',
]
const skillEntry = (id: string, description = 'Does a thing.') =>
  `  <skill>\n    <id>${id}</id>\n    <name>${id}</name>\n    <description>${description}</description>\n  </skill>`
const SKILLS_FULL = [
  ...SKILL_HEAD,
  '<available_skills>',
  skillEntry('alpha'),
  skillEntry('beta'),
  '</available_skills>',
].join('\n')
const SKILLS_REPLACED = [
  'The available skills have changed. This list supersedes the previous available skills list.',
  SKILLS_FULL,
].join('\n')
const SKILLS_NONE = [...SKILL_HEAD, 'No skills are currently available.'].join(
  '\n',
)
const SKILLS_DELTA = [
  'New skills are available in addition to those previously listed:',
  skillEntry('gamma', 'Line one.\nLine two.\n\nAfter a blank line.'),
  'The following skills have changed. Each entry replaces the previously listed skill with the same ID:',
  skillEntry('alpha', 'New words.'),
  'The following skill IDs are no longer available and must not be used: beta, delta.',
].join('\n')
const SKILLS_GONE =
  'Skill guidance is no longer available. Do not use any previously listed skill.'
const BOOTSTRAP_UPDATE = [
  'The context under "systematic.bootstrap" changed and supersedes the previous value:',
  '<context key="systematic.bootstrap">',
  BOOTSTRAP_TEXT,
  '</context>',
].join('\n')
const BOOTSTRAP_GONE =
  'The context under "systematic.bootstrap" no longer applies. Disregard it.'
const OTHER_UPDATE = 'The context under "other.key" changed:\nkeep this.'

describe('cutHostUpdates', () => {
  test.each([
    ['a full skills list', SKILLS_FULL],
    ['a replaced skills list', SKILLS_REPLACED],
    ['an empty skills list', SKILLS_NONE],
    ['an added, changed and removed skills update', SKILLS_DELTA],
    ['a skills removal', SKILLS_GONE],
    ['a bootstrap change', BOOTSTRAP_UPDATE],
    ['a bootstrap removal', BOOTSTRAP_GONE],
  ])('cuts %s whole', (_name, update) => {
    expect(cutHostUpdates(update)).toBe('')
  })

  test.each([
    [
      'skills added alone',
      'New skills are available in addition to those previously listed:\n' +
        skillEntry('gamma'),
    ],
    [
      'skills removed alone',
      'The following skill IDs are no longer available and must not be used: beta.',
    ],
    [
      'skills changed alone',
      'The following skills have changed. Each entry replaces the previously listed skill with the same ID:\n' +
        skillEntry('alpha'),
    ],
  ])('cuts %s', (_name, update) => {
    expect(cutHostUpdates(update)).toBe('')
  })

  test('keeps an unrelated update byte for byte', () => {
    expect(cutHostUpdates(OTHER_UPDATE)).toBe(OTHER_UPDATE)
    expect(cutHostUpdates('')).toBe('')
    expect(cutHostUpdates('a\n\n\nb\n\n')).toBe('a\n\n\nb\n\n')
  })

  test('cuts the skills paragraph and its joining blank line from between others', () => {
    expect(
      cutHostUpdates(
        [OTHER_UPDATE, SKILLS_FULL, BOOTSTRAP_GONE, 'tail'].join('\n\n'),
      ),
    ).toBe([OTHER_UPDATE, 'tail'].join('\n\n'))
    expect(cutHostUpdates([SKILLS_FULL, OTHER_UPDATE].join('\n\n'))).toBe(
      OTHER_UPDATE,
    )
    expect(cutHostUpdates([OTHER_UPDATE, SKILLS_GONE].join('\n\n'))).toBe(
      OTHER_UPDATE,
    )
  })

  test('keeps text that only resembles a cut paragraph', () => {
    const inline = `Note: ${SKILLS_GONE}`
    expect(cutHostUpdates(inline)).toBe(inline)
    const trailing = `${SKILLS_GONE} More words follow.`
    expect(cutHostUpdates(trailing)).toBe(trailing)
    const otherBootstrap =
      'The context under "systematic.bootstrapper" no longer applies. Disregard it.'
    expect(cutHostUpdates(otherBootstrap)).toBe(otherBootstrap)
  })

  test('gives the same bytes for the same text every time', () => {
    const text = [OTHER_UPDATE, SKILLS_REPLACED].join('\n\n')
    expect(cutHostUpdates(text)).toBe(cutHostUpdates(text))
    expect(cutHostUpdates(cutHostUpdates(text))).toBe(OTHER_UPDATE)
  })
})

describe('cutHostUpdateMessages', () => {
  const user = (text: string) => ({
    id: 'u',
    role: 'user',
    content: [{ type: 'text', text }],
  })
  const system = (text: string) => ({
    role: 'system',
    content: [{ type: 'text', text }],
  })

  test('removes a system message that held only a skills update, and keeps the rest', () => {
    const meter = user('[harness] turn 1 | context 0 tokens')
    const typed = user(SKILLS_GONE)
    const list: unknown[] = [
      user('first'),
      { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'a' }] },
      system(SKILLS_FULL),
      meter,
      system(SKILLS_GONE),
      typed,
    ]
    cutHostUpdateMessages(list)
    expect(list).toEqual([
      user('first'),
      { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'a' }] },
      meter,
      typed,
    ])
    expect(list[2]).toBe(meter)
  })

  test('keeps an unrelated system update and cuts the skills paragraph from a mixed one', () => {
    const list: unknown[] = [
      system(OTHER_UPDATE),
      system([SKILLS_REPLACED, OTHER_UPDATE].join('\n\n')),
    ]
    const first = list[0]
    cutHostUpdateMessages(list)
    expect(list).toEqual([system(OTHER_UPDATE), system(OTHER_UPDATE)])
    expect(list[0]).toBe(first)
  })

  test('drops an emptied text part and keeps the other parts of the message', () => {
    const list: unknown[] = [
      {
        role: 'system',
        content: [
          { type: 'text', text: SKILLS_GONE },
          { type: 'text', text: OTHER_UPDATE },
        ],
      },
    ]
    cutHostUpdateMessages(list)
    expect(list).toEqual([system(OTHER_UPDATE)])
  })

  test('leaves a list with nothing to cut, and odd input, as it was', () => {
    const list: unknown[] = [user('x'), system(OTHER_UPDATE), null, 'text']
    const before = [...list]
    cutHostUpdateMessages(list)
    expect(list).toEqual(before)
    expect(() => cutHostUpdateMessages(undefined)).not.toThrow()
  })
})

// --- The installer and its hook -------------------------------------------------

type ContextHook = (event: unknown) => unknown

function snapshotWith(
  tools: SketcherTools,
  withAgent = true,
  extraTools: readonly string[] = [],
): V2Snapshot {
  return {
    config: {
      sketcher: {
        enabled: true,
        tools,
        extra_tools: [...extraTools],
        project_skills: false,
      },
    },
    plan: {
      agents: withAgent
        ? { sketcher: { name: 'sketcher', config: { prompt: COMPOSED } } }
        : {},
    },
  } as unknown as V2Snapshot
}

interface HostFakes {
  /** What `ctx.session.context` answers with, or throws. */
  stored?: (call: { signal?: AbortSignal; sessionID?: string }) => unknown
  /** What `ctx.model.list` answers with, or throws. */
  models?: (call: { signal?: AbortSignal }) => unknown
  /** What `ctx.tool.list` answers with, or throws. */
  registered?: () => unknown
  /** What `ctx.mcp.list` answers with, or throws. */
  servers?: (call: { signal?: AbortSignal }) => unknown
  /** What `ctx.agent.get` answers with, or throws; without it the registered `sketcher` is a user's own. */
  agent?: (call: { signal?: AbortSignal; agentID?: string }) => unknown
}

function createHost(refuse: boolean | string = false, fakes: HostFakes = {}) {
  const hooks: { name: string; callback: ContextHook }[] = []
  const calls = { context: 0, list: 0, tools: 0, servers: 0, agent: 0 }
  /** The signal each host call received, by call. */
  const signals: { context: AbortSignal[]; list: AbortSignal[] } = {
    context: [],
    list: [],
  }
  const ctx = {
    session: {
      async hook(name: string, callback: ContextHook) {
        if (refuse === true) throw new Error('hook registry unavailable')
        if (refuse === name) throw new Error(`no ${name} kind`)
        hooks.push({ name, callback })
      },
      async context(
        input?: { sessionID?: string },
        options?: { signal?: AbortSignal },
      ) {
        calls.context += 1
        if (options?.signal) signals.context.push(options.signal)
        return (
          fakes.stored?.({
            signal: options?.signal,
            sessionID: input?.sessionID,
          }) ?? []
        )
      },
    },
    model: {
      async list(_input?: unknown, options?: { signal?: AbortSignal }) {
        calls.list += 1
        if (options?.signal) signals.list.push(options.signal)
        return fakes.models?.({ signal: options?.signal }) ?? { data: [] }
      },
    },
    agent: {
      get(input?: { agentID?: string }, options?: { signal?: AbortSignal }) {
        calls.agent += 1
        return fakes.agent
          ? fakes.agent({ signal: options?.signal, agentID: input?.agentID })
          : Promise.resolve({ data: { system: 'My own sketcher prompt.' } })
      },
    },
    // The three reads answer synchronously here when a fake throws, unlike `ctx.model.list` above.
    tool: {
      list() {
        calls.tools += 1
        return fakes.registered ? fakes.registered() : Promise.resolve([])
      },
    },
    mcp: {
      list(_input?: unknown, options?: { signal?: AbortSignal }) {
        calls.servers += 1
        return fakes.servers
          ? fakes.servers({ signal: options?.signal })
          : Promise.resolve({ data: [] })
      },
    },
  } as unknown as Plugin.Context
  return { ctx, hooks, calls, signals }
}

function toolMap(keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, { name: key }]))
}

let errorSpy: Mock<typeof console.error>
let messages: string[]

beforeEach(() => {
  errorSpy = spyOn(console, 'error').mockImplementation(() => {})
  messages = []
})

afterEach(() => {
  errorSpy.mockRestore()
})

async function install(
  tools: SketcherTools,
  withAgent = true,
  fakes: HostFakes = {},
  extraTools: readonly string[] = [],
) {
  const host = createHost(false, fakes)
  await installSketcher({
    ctx: host.ctx,
    snapshot: snapshotWith(tools, withAgent, extraTools),
    guard: createSafeGuard(),
    report: (message) => messages.push(message),
  })
  return host
}

function request(
  overrides: {
    agent?: string
    sessionID?: string
    tools?: readonly string[]
    system?: Part[]
    messages?: unknown[]
  } = {},
) {
  return {
    agent: overrides.agent ?? 'sketcher',
    sessionID: overrides.sessionID ?? 'ses_1',
    tools: toolMap(overrides.tools ?? ['shell', 'execute', 'read']),
    system: overrides.system ?? standardSystem(),
    messages: overrides.messages ?? [],
  }
}

describe('installSketcher', () => {
  test('registers nothing when the plan has no sketcher agent', async () => {
    const host = await install('shell', false)
    expect(host.hooks).toEqual([])
  })

  test('registers nothing when the key is off, even for an agent named sketcher', async () => {
    const host = createHost()
    const snapshot = snapshotWith('shell')
    await installSketcher({
      ctx: host.ctx,
      snapshot: {
        ...snapshot,
        config: { ...snapshot.config, sketcher: { enabled: false } },
      } as unknown as V2Snapshot,
      guard: createSafeGuard(),
      report: (message) => messages.push(message),
    })
    expect(host.hooks).toEqual([])
  })

  test('registers the context hook and the compaction hook', async () => {
    const host = await install('shell')
    expect(host.hooks.map((hook) => hook.name)).toEqual([
      'context',
      'compaction',
    ])
  })

  test('the compaction hook limits a sketcher summary request like a step', async () => {
    const host = await install('shell')
    const event = request()
    await host.hooks[1]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell'])
    const text = event.system[1]?.text ?? ''
    expect(text).not.toContain('SYSTEMATIC_WORKFLOWS')
    expect(text).not.toContain('Code Mode')
    expect(event.system[0]?.text).toBe(COMPOSED)
  })

  test('the compaction hook leaves another agent and a user sketcher alone', async () => {
    const host = await install('shell')
    const other = request({ agent: 'orchestrator' })
    const own = request({
      system: [
        { type: 'text', text: 'My own sketcher prompt.' },
        ...standardSystem().slice(1),
      ],
    })
    const before = structuredClone([other.system, own.system])
    await host.hooks[1]?.callback(other)
    await host.hooks[1]?.callback(own)
    expect(Object.keys(other.tools)).toEqual(['shell', 'execute', 'read'])
    expect(Object.keys(own.tools)).toEqual(['shell', 'execute', 'read'])
    expect([other.system, own.system]).toEqual(before)
  })

  test('lets a failed compaction registration reject too', async () => {
    const host = createHost('compaction')
    await expect(
      installSketcher({
        ctx: host.ctx,
        snapshot: snapshotWith('shell'),
        guard: createSafeGuard(),
        report: (message) => messages.push(message),
      }),
    ).rejects.toThrow('no compaction kind')
  })

  test('lets a failed registration reject, so the caller can withhold the agent', async () => {
    const host = createHost(true)
    await expect(
      installSketcher({
        ctx: host.ctx,
        snapshot: snapshotWith('shell'),
        guard: createSafeGuard(),
        report: (message) => messages.push(message),
      }),
    ).rejects.toThrow('hook registry unavailable')
  })

  test('the hook leaves a request for another agent untouched', async () => {
    const host = await install('shell')
    const event = request({ agent: 'orchestrator' })
    const system = structuredClone(event.system)
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell', 'execute', 'read'])
    expect(event.system).toEqual(system)
    expect(messages).toEqual([])
  })

  test('the hook leaves a user agent named sketcher untouched', async () => {
    const host = await install('shell')
    const event = request({
      system: [
        { type: 'text', text: 'My own sketcher prompt.' },
        ...standardSystem().slice(1),
      ],
    })
    const system = structuredClone(event.system)
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell', 'execute', 'read'])
    expect(event.system).toEqual(system)
  })

  test('the hook prunes tools, cuts the bootstrap and the catalog for shell', async () => {
    const host = await install('shell')
    const event = request()
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell'])
    const text = event.system[1]?.text ?? ''
    expect(text).not.toContain('SYSTEMATIC_WORKFLOWS')
    expect(text).not.toContain('Code Mode')
    expect(text).toContain(OTHER_TEXT)
    expect(event.system[0]?.text).toBe(COMPOSED)
  })

  test('the hook cuts the MCP and Code Mode agents guidance for shell only', async () => {
    const shell = await install('shell')
    const shellEvent = request({ system: guidanceSystem() })
    await shell.hooks[0]?.callback(shellEvent)
    const text = shellEvent.system[1]?.text ?? ''
    for (const gone of ['mcp_instructions', 'context7', 'agent.start()']) {
      expect(text).not.toContain(gone)
    }
    expect(text).toContain(DATE_TEXT)
    expect(text).toContain(OTHER_TEXT)

    for (const tools of ['execute', 'both'] as const) {
      const host = await install(tools)
      const event = request({ system: guidanceSystem() })
      await host.hooks[0]?.callback(event)
      expect(event.system[1]?.text).toContain(MCP_TEXT)
      expect(event.system[1]?.text).toContain(CODEMODE_AGENTS_TEXT)
    }
  })

  test('the hook leaves the MCP and Code Mode agents guidance of a user sketcher alone', async () => {
    const host = await install('shell')
    const system = guidanceSystem()
    system[0] = { type: 'text', text: 'My own sketcher prompt.' }
    const event = request({ system })
    const before = structuredClone(system)
    await host.hooks[0]?.callback(event)
    expect(event.system).toEqual(before)
  })

  test('the hook cuts the skills and bootstrap update messages and keeps the rest', async () => {
    const host = await install('shell')
    const event = request({
      messages: [
        { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }] },
        { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        { role: 'system', content: [{ type: 'text', text: SKILLS_FULL }] },
        {
          role: 'system',
          content: [
            {
              type: 'text',
              text: [BOOTSTRAP_UPDATE, OTHER_UPDATE].join('\n\n'),
            },
          ],
        },
      ],
    })
    await host.hooks[0]?.callback(event)
    expect(event.messages.map((message) => JSON.stringify(message))).toEqual([
      JSON.stringify({
        id: 'u1',
        role: 'user',
        content: [{ type: 'text', text: 'hi' }],
      }),
      JSON.stringify({
        id: 'a1',
        role: 'assistant',
        content: [{ type: 'text', text: 'a' }],
      }),
      JSON.stringify({
        role: 'system',
        content: [{ type: 'text', text: OTHER_UPDATE }],
      }),
    ])
  })

  test('the hook leaves the update messages of another agent alone', async () => {
    const host = await install('shell')
    const messages = [
      { role: 'system', content: [{ type: 'text', text: SKILLS_FULL }] },
    ]
    const event = request({ agent: 'orchestrator', messages })
    await host.hooks[0]?.callback(event)
    expect(event.messages).toEqual([
      { role: 'system', content: [{ type: 'text', text: SKILLS_FULL }] },
    ])
  })

  test('the hook keeps the catalog for execute and both', async () => {
    for (const tools of ['execute', 'both'] as const) {
      const host = await install(tools)
      const event = request()
      await host.hooks[0]?.callback(event)
      expect(event.system[1]?.text).toContain('Code Mode')
      expect(event.system[1]?.text).not.toContain('SYSTEMATIC_WORKFLOWS')
    }
  })

  test('the hook offers execute alone for execute, and both tools for both', async () => {
    const executeHost = await install('execute')
    const executeEvent = request()
    await executeHost.hooks[0]?.callback(executeEvent)
    expect(Object.keys(executeEvent.tools)).toEqual(['execute'])

    const bothHost = await install('both')
    const bothEvent = request()
    await bothHost.hooks[0]?.callback(bothEvent)
    expect(Object.keys(bothEvent.tools).sort()).toEqual(['execute', 'shell'])
  })

  test('shell with no direct shell reports once per session and substitutes nothing', async () => {
    const host = await install('shell')
    const first = request({ tools: ['execute', 'read'] })
    await host.hooks[0]?.callback(first)
    await host.hooks[0]?.callback(request({ tools: ['execute', 'read'] }))
    await host.hooks[0]?.callback(request({ tools: ['execute', 'read'] }))
    expect(Object.keys(first.tools)).toEqual([])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('shell')

    await host.hooks[0]?.callback(
      request({ sessionID: 'ses_2', tools: ['execute'] }),
    )
    expect(messages).toHaveLength(2)
  })

  test('both with the shell inside execute offers execute alone and reports nothing', async () => {
    const host = await install('both')
    const event = request({ tools: ['execute', 'read', 'subagent'] })
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['execute'])
    expect(messages).toEqual([])
  })

  test('execute or both with no execute tool reports, and both still offers the shell', async () => {
    const executeHost = await install('execute')
    const executeEvent = request({ tools: ['shell', 'read'] })
    await executeHost.hooks[0]?.callback(executeEvent)
    expect(Object.keys(executeEvent.tools)).toEqual([])
    expect(messages).toHaveLength(1)

    messages.length = 0
    const bothHost = await install('both')
    const bothEvent = request({ tools: ['shell', 'read'] })
    await bothHost.hooks[0]?.callback(bothEvent)
    expect(Object.keys(bothEvent.tools)).toEqual(['shell'])
    expect(messages).toHaveLength(1)
  })

  test('the hook never throws on an event it does not understand', async () => {
    const host = await install('shell')
    for (const event of [undefined, null, 'x', {}, { agent: 'sketcher' }]) {
      expect(() => host.hooks[0]?.callback(event)).not.toThrow()
    }
  })
})

// --- The extra tools --------------------------------------------------------------

describe('installSketcher: extra_tools', () => {
  const withExtras = (
    extraTools: readonly string[],
    tools: SketcherTools = 'shell',
  ) => install(tools, true, {}, extraTools)

  test('the hook keeps the named tool in place, beside the selected one', async () => {
    const host = await withExtras(['question'])
    const event = request({ tools: ['question', 'read', 'shell'] })
    const tools = event.tools
    const kept = tools.question
    await host.hooks[0]?.callback(event)
    expect(event.tools).toBe(tools)
    expect(Object.keys(tools)).toEqual(['question', 'shell'])
    expect(tools.question).toBe(kept)
    expect(messages).toEqual([])
  })

  test('an id that is not offered is reported once per session, naming it', async () => {
    const host = await withExtras(['no_such_tool'])
    const event = request({ tools: ['shell', 'read'] })
    await host.hooks[0]?.callback(event)
    await host.hooks[0]?.callback(request({ tools: ['shell', 'read'] }))
    expect(Object.keys(event.tools)).toEqual(['shell'])
    expect(messages).toEqual([
      'sketcher.extra_tools names "no_such_tool", not offered as a direct tool on this request; nothing is substituted',
    ])

    await host.hooks[0]?.callback(
      request({ sessionID: 'ses_2', tools: ['shell'] }),
    )
    expect(messages).toHaveLength(2)
  })

  test('one request reports every newly missing id in one message, and a later one only the new ids', async () => {
    const host = await withExtras(['a_gone', 'b_gone', 'question'])
    await host.hooks[0]?.callback(request({ tools: ['shell', 'question'] }))
    expect(messages).toEqual([
      'sketcher.extra_tools names "a_gone", "b_gone", not offered as a direct tool on this request; nothing is substituted',
    ])
    await host.hooks[0]?.callback(request({ tools: ['shell'] }))
    await host.hooks[0]?.callback(request({ tools: ['shell'] }))
    expect(messages.slice(1)).toEqual([
      'sketcher.extra_tools names "question", not offered as a direct tool on this request; nothing is substituted',
    ])
  })

  test('an id is reported as written', async () => {
    const host = await withExtras([' question'])
    const event = request({ tools: ['shell', 'question'] })
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell'])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('" question"')
  })

  test('an id offered later is kept, with no second report', async () => {
    const host = await withExtras(['question'])
    await host.hooks[0]?.callback(request({ tools: ['shell'] }))
    const later = request({ tools: ['shell', 'question'] })
    await host.hooks[0]?.callback(later)
    expect(Object.keys(later.tools)).toEqual(['shell', 'question'])
    expect(messages).toHaveLength(1)
  })

  test.each(['execute', 'both'] as const)(
    'with %s the report adds that the tool may be reachable through execute',
    async (tools) => {
      const host = await withExtras(['question'], tools)
      await host.hooks[0]?.callback(request())
      expect(messages).toEqual([
        'sketcher.extra_tools names "question", not offered as a direct tool on this request; nothing is substituted; it may be reachable through execute',
      ])
    },
  )

  test('with several missing ids and execute kept the wording is plural', async () => {
    const host = await withExtras(['a_gone', 'b_gone'], 'execute')
    await host.hooks[0]?.callback(request())
    expect(messages[0]).toEndWith('; they may be reachable through execute')
  })

  test('execute named and missing under shell is not said to be reachable through itself', async () => {
    const host = await withExtras(['execute'])
    await host.hooks[0]?.callback(request({ tools: ['shell'] }))
    expect(messages).toEqual([
      'sketcher.extra_tools names "execute", not offered as a direct tool on this request; nothing is substituted',
    ])
  })

  test('the tools setting report and a missing id report in one session are both made', async () => {
    const host = await withExtras(['no_such_tool'])
    await host.hooks[0]?.callback(request({ tools: ['read'] }))
    await host.hooks[0]?.callback(request({ tools: ['read'] }))
    expect(messages).toHaveLength(2)
    expect(messages.some((m) => m.startsWith('sketcher.tools is'))).toBe(true)
    expect(messages.some((m) => m.includes('"no_such_tool"'))).toBe(true)
  })

  test('keeping execute under shell still cuts the Code Mode catalog', async () => {
    const host = await withExtras(['execute'])
    const event = request()
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell', 'execute'])
    expect(event.system[1]?.text).not.toContain('Code Mode')
    expect(messages).toEqual([])
  })

  test('the compaction hook keeps the same tools and does not repeat a report made on context', async () => {
    const host = await withExtras(['question', 'no_such_tool'])
    const step = request({ tools: ['shell', 'question', 'read'] })
    const summary = request({ tools: ['shell', 'question', 'read'] })
    await host.hooks[0]?.callback(step)
    await host.hooks[1]?.callback(summary)
    expect(Object.keys(summary.tools)).toEqual(Object.keys(step.tools))
    expect(Object.keys(summary.tools)).toEqual(['shell', 'question'])
    expect(messages).toHaveLength(1)
  })

  test('a report first made on compaction is not repeated on context', async () => {
    const host = await withExtras(['no_such_tool'])
    await host.hooks[1]?.callback(request())
    await host.hooks[0]?.callback(request())
    expect(messages).toHaveLength(1)
  })

  test.each([
    ['another agent', request({ agent: 'orchestrator' })],
    [
      'a user sketcher',
      request({ system: [{ type: 'text', text: 'My own sketcher prompt.' }] }),
    ],
  ])('leaves %s alone and reports nothing', async (_name, event) => {
    const host = await withExtras(['no_such_tool', 'question'])
    await host.hooks[0]?.callback(event)
    await host.hooks[1]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell', 'execute', 'read'])
    expect(messages).toEqual([])
  })

  test('does not change the configured list', async () => {
    const extraTools = Object.freeze(['question', 'question', 'no_such_tool'])
    const snapshot = snapshotWith('shell')
    snapshot.config.sketcher.extra_tools = extraTools as string[]
    const host = createHost()
    await installSketcher({
      ctx: host.ctx,
      snapshot,
      guard: createSafeGuard(),
      report: (message) => messages.push(message),
    })
    expect(() => host.hooks[0]?.callback(request())).not.toThrow()
    expect(snapshot.config.sketcher.extra_tools).toEqual([
      'question',
      'question',
      'no_such_tool',
    ])
  })

  test('forgets the oldest session past the remembered limit', async () => {
    const host = await withExtras(['no_such_tool'])
    const send = (sessionID: string) =>
      host.hooks[0]?.callback(request({ sessionID, tools: ['shell'] }))
    for (let index = 0; index <= 512; index += 1) await send(`ses_${index}`)
    expect(messages).toHaveLength(513)
    await send('ses_512')
    expect(messages).toHaveLength(513)
    await send('ses_0')
    expect(messages).toHaveLength(514)
  })
})

// --- MCP servers that stay out of Code Mode --------------------------------------

// The shapes a real host answers with: a registered tool is `<namespace>_<tool>`, the namespace is the server's name with other characters replaced by `_`.
const registeredTool = (namespace: string, name: string, codemode = false) => ({
  id: `${namespace}_${name}`,
  name,
  options: { namespace, codemode },
})

/** A plugin tool that is not an MCP tool: out of Code Mode, with no namespace. */
const PLUGIN_TOOL = {
  id: 'some_plugin_tool',
  name: 'some_plugin_tool',
  options: { codemode: false },
}

const REGISTRY = [
  registeredTool('team_docs', 'search'),
  registeredTool('team_docs', 'fetch'),
  registeredTool('tracker', 'create'),
  registeredTool('catalog', 'lookup', true),
  registeredTool('idle', 'ping'),
  PLUGIN_TOOL,
  { id: 'shell', name: 'shell', options: { codemode: false } },
]

const SERVERS = ['team.docs', 'tracker', 'catalog', 'idle']

const serverList = (names: readonly string[]) =>
  Promise.resolve({
    data: names.map((name) => ({ name, status: { status: 'connected' } })),
  })

const DOCS_TOOLS = ['team_docs_search', 'team_docs_fetch']

const oneServer = (name: string, amount: 'all' | 'some') =>
  `sketcher removed tools of an MCP server that stays out of Code Mode: "${name}" (${amount} of its offered tools); to reach them, let the server into Code Mode in the host config, or list their tool ids in sketcher.extra_tools`

/** Lets a report that waits on answered reads go out. */
const settled = () => Bun.sleep(0)

/** A host answer the test gives, or refuses, when it chooses. */
const deferred = <T>() => {
  let resolve: (value: T) => void = () => {}
  let reject: (reason: Error) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('installSketcher: MCP servers that stay out of Code Mode', () => {
  const mcpHost = (
    tools: SketcherTools = 'both',
    extraTools: readonly string[] = [],
    fakes: HostFakes = {},
  ) =>
    install(
      tools,
      true,
      {
        registered: () => Promise.resolve(REGISTRY),
        servers: () => serverList(SERVERS),
        ...fakes,
      },
      extraTools,
    )

  const offering = (ids: readonly string[], sessionID = 'ses_1') =>
    request({ sessionID, tools: ['shell', 'execute', ...ids] })

  const send = async (
    host: ReturnType<typeof createHost>,
    event: unknown,
    hook = 0,
  ) => {
    await host.hooks[hook]?.callback(event)
    await settled()
  }

  test.each(['both', 'execute'] as const)(
    'with %s, removing every direct tool of a server is reported, naming the server',
    async (tools) => {
      const host = await mcpHost(tools)
      const event = offering(DOCS_TOOLS)
      await send(host, event)
      expect(Object.keys(event.tools)).not.toContain('team_docs_search')
      expect(messages).toEqual([oneServer('team.docs', 'all')])
      expect(host.calls.tools).toBe(1)
      expect(host.calls.servers).toBe(1)
    },
  )

  test('with one of the two tools named, that tool is kept and the report says some', async () => {
    const host = await mcpHost('both', ['team_docs_search'])
    const event = offering(DOCS_TOOLS)
    await send(host, event)
    expect(Object.keys(event.tools)).toEqual([
      'shell',
      'execute',
      'team_docs_search',
    ])
    expect(messages).toEqual([oneServer('team.docs', 'some')])
  })

  test('with both tools named, both are kept and nothing is reported', async () => {
    const host = await mcpHost('both', DOCS_TOOLS)
    // The removed plugin tool makes the hook read the host; without it there is nothing to look up.
    const event = offering([...DOCS_TOOLS, 'some_plugin_tool'])
    await send(host, event)
    expect(Object.keys(event.tools)).toEqual([
      'shell',
      'execute',
      ...DOCS_TOOLS,
    ])
    expect(host.calls.tools).toBe(1)
    expect(messages).toEqual([])
  })

  test('two servers affected by one request are named in one message', async () => {
    const host = await mcpHost('both', ['team_docs_fetch'])
    await send(host, offering([...DOCS_TOOLS, 'tracker_create']))
    expect(messages).toEqual([
      'sketcher removed tools of MCP servers that stay out of Code Mode: "team.docs" (some of its offered tools), "tracker" (all of its offered tools); to reach them, let each server into Code Mode in the host config, or list their tool ids in sketcher.extra_tools',
    ])
  })

  test.each([
    [
      'one server',
      DOCS_TOOLS,
      'sketcher removed tools of an MCP server that stays out of Code Mode: "team.docs" (all of its offered tools); to reach them, list their tool ids in sketcher.extra_tools',
    ],
    [
      'several servers',
      [...DOCS_TOOLS, 'tracker_create'],
      'sketcher removed tools of MCP servers that stay out of Code Mode: "team.docs" (all of its offered tools), "tracker" (all of its offered tools); to reach them, list their tool ids in sketcher.extra_tools',
    ],
  ])(
    'with both and no execute offered, the remedy for %s is extra_tools alone',
    async (_name, ids, report) => {
      const host = await mcpHost('both')
      const event = request({ tools: ['shell', ...ids] })
      await send(host, event)
      expect(Object.keys(event.tools)).toEqual(['shell'])
      expect(messages).toEqual([
        'sketcher.tools is "both" but this host offers no execute tool to the agent; it is not substituted',
        report,
      ])
    },
  )

  test('with shell nothing is reported and the host is not read', async () => {
    const host = await mcpHost('shell')
    const event = offering(DOCS_TOOLS)
    await send(host, event)
    await send(host, offering(DOCS_TOOLS), 1)
    expect(Object.keys(event.tools)).toEqual(['shell'])
    expect(messages).toEqual([])
    expect(host.calls.tools).toBe(0)
    expect(host.calls.servers).toBe(0)
  })

  test('with nothing removed that could be an MCP tool the host is not read', async () => {
    const host = await mcpHost('both')
    await send(host, request({ tools: ['shell', 'execute', 'read'] }))
    expect(host.calls.tools).toBe(0)
    expect(host.calls.servers).toBe(0)
  })

  test.each([
    // A host leaves a catalogued tool out of the request; were it there, its server still does not stay out.
    ['a server whose tools are in the catalog', ['catalog_lookup']],
    // `idle_ping` is registered and stays out of Code Mode, but this request does not offer it.
    ['a direct tool of a server the host did not offer', ['some_other_tool']],
    ['a plugin tool that is not an MCP tool', ['some_plugin_tool']],
  ])('reports nothing for %s', async (_name, ids) => {
    const host = await mcpHost('both')
    await send(host, offering(ids))
    expect(host.calls.tools).toBe(1)
    expect(messages).toEqual([])
  })

  test('a removed tool whose namespace no listed MCP server has is not reported', async () => {
    const host = await mcpHost('both', [], {
      servers: () => serverList([]),
    })
    await send(host, offering(DOCS_TOOLS))
    expect(host.calls.servers).toBe(1)
    expect(messages).toEqual([])
  })

  test('a server affected later in the session is reported, and the first is not repeated', async () => {
    const host = await mcpHost('both')
    await send(host, offering(DOCS_TOOLS))
    await send(host, offering([...DOCS_TOOLS, 'tracker_create']))
    await send(host, offering([...DOCS_TOOLS, 'tracker_create']))
    expect(messages).toEqual([
      oneServer('team.docs', 'all'),
      oneServer('tracker', 'all'),
    ])
  })

  test('a server that connects after the first request is reported then', async () => {
    let connected: readonly string[] = []
    let registry: unknown[] = []
    const host = await mcpHost('both', [], {
      registered: () => Promise.resolve(registry),
      servers: () => serverList(connected),
    })
    await send(host, offering(['some_plugin_tool']))
    expect(messages).toEqual([])
    connected = ['team.docs']
    registry = REGISTRY
    await send(host, offering(DOCS_TOOLS))
    expect(messages).toEqual([oneServer('team.docs', 'all')])
  })

  test('another session gets its own report', async () => {
    const host = await mcpHost('both')
    await send(host, offering(DOCS_TOOLS))
    await send(host, offering(DOCS_TOOLS, 'ses_2'))
    expect(messages).toHaveLength(2)
  })

  test.each([
    ['context', 0, 1],
    ['compaction', 1, 0],
  ])(
    'a report made on %s is not repeated by the other hook',
    async (_kind, first, second) => {
      const host = await mcpHost('both')
      await send(host, offering(DOCS_TOOLS), first)
      expect(messages).toEqual([oneServer('team.docs', 'all')])
      const event = offering(DOCS_TOOLS)
      await send(host, event, second)
      expect(Object.keys(event.tools)).toEqual(['shell', 'execute'])
      expect(messages).toHaveLength(1)
    },
  )

  const MISSING_ONLY = [
    'sketcher.extra_tools names "no_such_tool", not offered as a direct tool on this request; nothing is substituted; it may be reachable through execute',
  ]

  const boom = () => {
    throw new Error('registry is down')
  }
  const rejects = () => Promise.reject(new Error('registry is down'))

  test.each<[string, HostFakes]>([
    ['the tool list throws', { registered: boom }],
    ['the tool list rejects', { registered: rejects }],
    ['the tool list is not a list', { registered: () => Promise.resolve({}) }],
    ['the server list throws', { servers: boom }],
    ['the server list rejects', { servers: rejects }],
    ['the server list has no data', { servers: () => Promise.resolve({}) }],
  ])(
    'when %s the request is pruned, the missing id is reported and nothing else is',
    async (_name, fakes) => {
      const host = await mcpHost('both', ['no_such_tool'], fakes)
      const event = offering(DOCS_TOOLS)
      expect(() => host.hooks[0]?.callback(event)).not.toThrow()
      await settled()
      expect(Object.keys(event.tools)).toEqual(['shell', 'execute'])
      expect(messages).toEqual(MISSING_ONLY)
      expect(host.calls.tools + host.calls.servers).toBeGreaterThan(0)
      expect(errorSpy).not.toHaveBeenCalled()
    },
  )

  test('a read that failed once is made again, and the server is then reported', async () => {
    let down = true
    const host = await mcpHost('both', [], {
      registered: () => (down ? rejects() : Promise.resolve(REGISTRY)),
    })
    await send(host, offering(DOCS_TOOLS))
    expect(messages).toEqual([])
    down = false
    await send(host, offering(DOCS_TOOLS))
    expect(messages).toEqual([oneServer('team.docs', 'all')])
  })

  test('requests of two sessions that overlap share the reads, and each session gets its own report', async () => {
    const registry = deferred<unknown>()
    const servers = deferred<unknown>()
    const host = await mcpHost('both', [], {
      registered: () => registry.promise,
      servers: () => servers.promise,
    })
    const first = () => offering(DOCS_TOOLS)
    const second = () => offering(['tracker_create'], 'ses_2')
    // Nothing to wait on: each hook is done when it returns, with both reads held.
    expect(host.hooks[0]?.callback(first())).toBeUndefined()
    expect(host.hooks[0]?.callback(second())).toBeUndefined()
    await settled()
    expect(messages).toEqual([])
    registry.resolve(REGISTRY)
    servers.resolve(await serverList(SERVERS))
    await settled()
    const reports = [oneServer('team.docs', 'all'), oneServer('tracker', 'all')]
    expect(messages).toEqual(reports)
    expect(host.calls.tools).toBe(1)
    expect(host.calls.servers).toBe(1)
    // Each report was made for its own session, so neither request is told again.
    await send(host, first())
    await send(host, second())
    expect(messages).toEqual(reports)
  })

  test('a shared read that fails reports to neither session, and a later request of either reads again', async () => {
    const registry = deferred<unknown>()
    let answer = registry.promise
    const host = await mcpHost('both', [], { registered: () => answer })
    host.hooks[0]?.callback(offering(DOCS_TOOLS))
    host.hooks[0]?.callback(offering(DOCS_TOOLS, 'ses_2'))
    await settled()
    registry.reject(new Error('registry is down'))
    await settled()
    expect(messages).toEqual([])
    expect(host.calls.tools).toBe(1)
    answer = Promise.resolve(REGISTRY)
    await send(host, offering(DOCS_TOOLS, 'ses_2'))
    await send(host, offering(DOCS_TOOLS))
    expect(messages).toEqual([
      oneServer('team.docs', 'all'),
      oneServer('team.docs', 'all'),
    ])
    expect(host.calls.tools).toBe(3)
  })

  describe('a read the host never answers', () => {
    const never = () => new Promise<never>(() => {})
    const flush = async (): Promise<void> => {
      for (let tick = 0; tick < 50; tick++) await Promise.resolve()
    }

    beforeEach(() => {
      jest.useFakeTimers()
    })
    afterEach(() => {
      jest.useRealTimers()
    })

    test.each<[string, HostFakes]>([
      ['tool list', { registered: never }],
      ['server list', { servers: never }],
    ])(
      'a %s that never answers does not hold the request, reports nothing and is started once',
      async (_name, fakes) => {
        const host = await mcpHost('both', ['no_such_tool'], fakes)
        const event = offering(DOCS_TOOLS)
        // Nothing to wait on: the hook is done when it returns.
        expect(host.hooks[0]?.callback(event)).toBeUndefined()
        expect(Object.keys(event.tools)).toEqual(['shell', 'execute'])
        expect(messages).toEqual(MISSING_ONLY)
        await flush()
        jest.advanceTimersByTime(2000)
        await flush()
        host.hooks[0]?.callback(offering(DOCS_TOOLS))
        await flush()
        expect(messages).toEqual(MISSING_ONLY)
        const [hung, other] =
          'registered' in fakes
            ? [host.calls.tools, host.calls.servers]
            : [host.calls.servers, host.calls.tools]
        expect(hung).toBe(1)
        expect(other).toBe(2)
      },
    )

    test('the server list is aborted at its deadline', async () => {
      let signal: AbortSignal | undefined
      const host = await mcpHost('both', [], {
        servers: (call) => {
          signal = call.signal
          return never()
        },
      })
      host.hooks[0]?.callback(offering(DOCS_TOOLS))
      await flush()
      expect(signal?.aborted).toBe(false)
      jest.advanceTimersByTime(2000)
      await flush()
      expect(signal?.aborted).toBe(true)
    })
  })
})

// --- A bundled `sketcher` request the limits missed ------------------------------

describe('isBundledSketcherPrompt', () => {
  test.each<[string, unknown, boolean]>([
    ['the composed prompt', COMPOSED, true],
    ['with surrounding whitespace', `\n  ${COMPOSED}\n\n`, true],
    ['inside other text', `${PREPENDED}\n\n${COMPOSED}\n\n${APPENDED}`, true],
    ['a user’s own prompt', 'My own sketcher prompt.', false],
    ['an edited prompt', COMPOSED.replace('Tool: shell.', 'Tool: any.'), false],
    ['part of the prompt', 'SKETCHER-COMPOSED-PROMPT', false],
    ['an empty prompt', '', false],
    ['no prompt', undefined, false],
    ['null', null, false],
    ['a list', [COMPOSED], false],
  ])('%s: %#', (_name, system, expected) => {
    expect(isBundledSketcherPrompt(system, COMPOSED)).toBe(expected)
  })

  test('surrounding whitespace of the composed prompt is ignored', () => {
    expect(isBundledSketcherPrompt(COMPOSED, `\n${COMPOSED}\n`)).toBe(true)
  })

  test('an empty composed prompt matches nothing', () => {
    expect(isBundledSketcherPrompt('anything', ' \n')).toBe(false)
  })
})

describe('installSketcher: a bundled sketcher request that is not recognised', () => {
  const NOT_APPLIED =
    "sketcher: another plugin changed its system prompt, so its tool limit, system-text cuts and usage lines were not applied to this session. List Systematic before that plugin, or stop that plugin from editing sketcher's prompt."

  const bundled = () => Promise.resolve({ data: { system: COMPOSED } })

  const edited = (sessionID = 'ses_1') =>
    request({
      sessionID,
      system: [
        { type: 'text', text: COMPOSED.replace('Tool: shell.', 'Tool: any.') },
        ...standardSystem().slice(1),
      ],
    })

  let notices: unknown[]

  const notAppliedHost = async (fakes: HostFakes = { agent: bundled }) => {
    const host = createHost(false, fakes)
    notices = []
    await installSketcher({
      ctx: host.ctx,
      snapshot: snapshotWith('shell'),
      guard: createSafeGuard(),
      report: (message, notice) => {
        messages.push(message)
        notices.push(notice)
      },
    })
    return host
  }

  const send = async (
    host: ReturnType<typeof createHost>,
    event: unknown,
    hook = 0,
  ) => {
    await host.hooks[hook]?.callback(event)
    await settled()
  }

  test('is reported once per session, with its identity, and left as it is', async () => {
    const asked: (string | undefined)[] = []
    const host = await notAppliedHost({
      agent: (call) => {
        asked.push(call.agentID)
        return bundled()
      },
    })
    const event = edited()
    const before = structuredClone(event)
    await send(host, event)
    await send(host, edited())
    expect(event).toEqual(before)
    expect(messages).toEqual([NOT_APPLIED])
    expect(notices).toEqual([
      {
        noticeClass: 'fixable',
        identity: {
          kind: 'sketcher-limits-not-applied',
          subject: 'sketcher',
        },
        toast:
          "Sketcher's limits were not applied: another plugin changed its prompt. List Systematic before that plugin.",
      },
    ])
    expect(asked).toEqual(['sketcher'])

    await send(host, edited('ses_2'))
    expect(messages).toEqual([NOT_APPLIED, NOT_APPLIED])
    expect(host.calls.agent).toBe(2)
  })

  test('the summary request is checked too, and a session is still reported once', async () => {
    const host = await notAppliedHost()
    await send(host, edited(), 1)
    expect(messages).toEqual([NOT_APPLIED])
    await send(host, edited())
    expect(messages).toEqual([NOT_APPLIED])
    expect(host.calls.agent).toBe(1)
  })

  test('a user’s own sketcher is not reported, and is read once per session', async () => {
    const host = await notAppliedHost({})
    await send(host, edited())
    await send(host, edited())
    expect(messages).toEqual([])
    expect(host.calls.agent).toBe(1)
  })

  test('requests that arrive while the read is pending share it and report once', async () => {
    const answer = deferred<unknown>()
    const host = await notAppliedHost({ agent: () => answer.promise })
    host.hooks[0]?.callback(edited())
    host.hooks[0]?.callback(edited())
    await settled()
    expect(host.calls.agent).toBe(1)
    answer.resolve({ data: { system: COMPOSED } })
    await settled()
    expect(messages).toEqual([NOT_APPLIED])
  })

  test('a recognised request is limited and the registered agent is not read', async () => {
    const host = await notAppliedHost()
    const event = request()
    await send(host, event)
    await send(host, request(), 1)
    expect(Object.keys(event.tools)).toEqual(['shell'])
    expect(host.calls.agent).toBe(0)
    expect(messages).toEqual([])
  })

  test('a request of another agent reads nothing', async () => {
    const host = await notAppliedHost()
    const event = { ...edited(), agent: 'orchestrator' }
    await send(host, event)
    await send(host, event, 1)
    expect(host.calls.agent).toBe(0)
    expect(messages).toEqual([])
  })

  test.each<[string, () => unknown]>([
    ['rejects', () => Promise.reject(new Error('no agent'))],
    [
      'throws',
      () => {
        throw new Error('no agent')
      },
    ],
  ])(
    'a read that %s reports nothing and a later request of the session reads again',
    async (_name, failure) => {
      let fail = true
      const host = await notAppliedHost({
        agent: () => (fail ? failure() : bundled()),
      })
      await send(host, edited())
      expect(messages).toEqual([])
      fail = false
      await send(host, edited())
      expect(messages).toEqual([NOT_APPLIED])
      expect(host.calls.agent).toBe(2)
    },
  )

  describe('a read the host does not answer', () => {
    const flush = async (): Promise<void> => {
      for (let tick = 0; tick < 50; tick++) await Promise.resolve()
    }

    beforeEach(() => {
      jest.useFakeTimers()
    })
    afterEach(() => {
      jest.useRealTimers()
    })

    test('does not hold the request, reports nothing, is aborted at the deadline and is read again once it settles', async () => {
      const answers = [deferred<unknown>(), deferred<unknown>()]
      let signal: AbortSignal | undefined
      let read = 0
      const host = await notAppliedHost({
        agent: (call) => {
          signal ??= call.signal
          return answers[read++]?.promise
        },
      })
      // Nothing to wait on: the hook is done when it returns.
      expect(host.hooks[0]?.callback(edited())).toBeUndefined()
      await flush()
      expect(signal?.aborted).toBe(false)
      jest.advanceTimersByTime(2000)
      await flush()
      expect(signal?.aborted).toBe(true)
      expect(messages).toEqual([])
      // The host has not answered yet: no second call piles up.
      host.hooks[0]?.callback(edited())
      await flush()
      expect(host.calls.agent).toBe(1)

      answers[0]?.reject(new Error('aborted'))
      await flush()
      host.hooks[0]?.callback(edited())
      await flush()
      answers[1]?.resolve({ data: { system: COMPOSED } })
      await flush()
      expect(host.calls.agent).toBe(2)
      expect(messages).toEqual([NOT_APPLIED])
    })
  })
})

// --- The meter lines ------------------------------------------------------------

const METER_MODEL = { providerID: 'prov', id: 'model-1' }

function storedStep(n: number, agent = 'sketcher') {
  return {
    id: `a${n}`,
    type: 'assistant',
    agent,
    model: METER_MODEL,
    finish: 'tool-calls',
    tokens: {
      input: 100 * n,
      output: 10 * n,
      reasoning: 0,
      cache: { read: 1000 * n, write: 0 },
    },
    cost: 0.25 * n,
    time: { created: n * 60_000, completed: n * 60_000 + 30_000 },
  }
}

const userMessage = (id: string) => ({
  id,
  role: 'user',
  content: [{ type: 'text', text: id }],
})
const stepMessage = (id: string) => ({
  id,
  role: 'assistant',
  content: [{ type: 'tool-call', id: `${id}-call`, name: 'shell' }],
})
const resultMessage = () => ({
  role: 'tool',
  content: [{ type: 'tool-result' }],
})

const WINDOWED = {
  data: [
    {
      providerID: METER_MODEL.providerID,
      id: `${METER_MODEL.providerID}/${METER_MODEL.id}`,
      modelID: METER_MODEL.id,
      limit: { context: 200_000, output: 8_000 },
    },
  ],
}

/** The `role:text` of each message, a line shown as its text. */
function outline(messages: readonly unknown[]): string[] {
  return messages.map((message) => {
    const record = message as {
      id?: string
      role: string
      content?: { text?: string }[]
    }
    const text = record.content?.[0]?.text
    return text?.startsWith('[harness]') === true
      ? text.slice(0, 18)
      : (record.id ?? record.role)
  })
}

describe('installSketcher: the meter lines', () => {
  const turn = () => [
    userMessage('u1'),
    stepMessage('a1'),
    resultMessage(),
    stepMessage('a2'),
    resultMessage(),
  ]

  test('inserts one line after each finished step’s tool message', async () => {
    const host = await install('shell', true, {
      stored: () => [storedStep(1), storedStep(2)],
      models: () => WINDOWED,
    })
    const event = request({ messages: turn() })
    await host.hooks[0]?.callback(event)
    expect(outline(event.messages)).toEqual([
      'u1',
      'a1',
      'tool',
      '[harness] turn 1 |',
      'a2',
      'tool',
      '[harness] turn 2 |',
    ])
    const lines = event.messages.flatMap((message) => {
      const text = (message as { content?: { text?: string }[] }).content?.[0]
        ?.text
      return text?.startsWith('[harness]') === true ? [text] : []
    })
    expect(lines[0]).toBe(
      '[harness] turn 1 | context 1,100 / 200,000 tokens | total in 1,100 (cached 1,000) out 10 | $0.25 | 0.5 min elapsed',
    )
    expect(messages).toEqual([])
  })

  test.each([
    ['context', 0, 7],
    ['compaction', 1, 5],
  ] as const)(
    'the %s hook limits a request with text around the composed prompt and leaves that text in place',
    async (_kind, hook, length) => {
      const host = await install('shell', true, {
        stored: () => [storedStep(1), storedStep(2)],
        models: () => WINDOWED,
      })
      const around = `${PREPENDED}\n\n${COMPOSED}\n\n${APPENDED}`
      const system = standardSystem()
      system[0] = { type: 'text', text: around }
      const event = request({ system, messages: turn() })
      await host.hooks[hook]?.callback(event)
      expect(Object.keys(event.tools)).toEqual(['shell'])
      expect(event.system[0]?.text).toBe(around)
      expect(event.system[1]?.text).not.toContain('SYSTEMATIC_WORKFLOWS')
      expect(event.system[1]?.text).toContain(OTHER_TEXT)
      expect(outline(event.messages)).toHaveLength(length)
    },
  )

  test('the compaction hook adds no line and reads nothing; the context hook still does', async () => {
    const host = await install('shell', true, {
      stored: () => [storedStep(1), storedStep(2)],
      models: () => WINDOWED,
    })
    const summary = request({ messages: turn() })
    await host.hooks[1]?.callback(summary)
    expect(outline(summary.messages)).toEqual([
      'u1',
      'a1',
      'tool',
      'a2',
      'tool',
    ])
    expect(host.calls.context).toBe(0)
    expect(host.calls.list).toBe(0)
    // The same limits apply to it as to a step.
    expect(Object.keys(summary.tools)).toEqual(['shell'])
    const step = request({ messages: turn() })
    await host.hooks[0]?.callback(step)
    expect(outline(step.messages)).toHaveLength(7)
    expect(host.calls.context).toBe(1)
  })

  test('the same stored steps give the same bytes on every request', async () => {
    const host = await install('shell', true, {
      stored: () => [storedStep(1), storedStep(2)],
      models: () => WINDOWED,
    })
    const first = request({ messages: turn() })
    const second = request({ messages: turn() })
    await host.hooks[0]?.callback(first)
    await host.hooks[0]?.callback(second)
    expect(second.messages).toEqual(first.messages)
    expect(host.calls.list).toBe(1)
  })

  test('each request is the previous one plus appended messages across two user turns', async () => {
    const stored: unknown[] = []
    const host = await install('shell', true, {
      stored: () => stored,
      models: () => WINDOWED,
    })
    const history: unknown[] = [userMessage('u1')]
    const sent: string[][] = []
    const send = async () => {
      const event = request({ messages: [...history] })
      await host.hooks[0]?.callback(event)
      sent.push(outline(event.messages))
    }
    await send()
    for (const n of [1, 2, 3]) {
      history.push(stepMessage(`a${n}`), resultMessage())
      stored.push(storedStep(n))
      await send()
    }
    history.push({
      ...stepMessage('a4'),
      content: [{ type: 'text', text: 'ok' }],
    })
    stored.push(storedStep(4))
    history.push(userMessage('u2'))
    await send()
    history.push(stepMessage('a5'), resultMessage())
    stored.push(storedStep(5))
    await send()
    sent.forEach((current, index) => {
      if (index === 0) return
      const before = sent[index - 1] ?? []
      expect(current.slice(0, before.length)).toEqual(before)
    })
    expect(
      sent.at(-1)?.filter((entry) => entry.startsWith('[harness]')),
    ).toHaveLength(5)
  })

  test('a request for another agent gets no line and reads nothing', async () => {
    const host = await install('shell', true, {
      stored: () => [storedStep(1)],
    })
    const event = request({ agent: 'orchestrator', messages: turn() })
    await host.hooks[0]?.callback(event)
    expect(outline(event.messages)).toEqual(outline(turn()))
    expect(host.calls.context).toBe(0)
  })

  test('a user-owned sketcher gets no line and reads nothing', async () => {
    const host = await install('shell', true, { stored: () => [storedStep(1)] })
    const event = request({
      system: [{ type: 'text', text: 'My own sketcher prompt.' }],
      messages: turn(),
    })
    await host.hooks[0]?.callback(event)
    expect(outline(event.messages)).toEqual(outline(turn()))
    expect(host.calls.context).toBe(0)
  })

  test('a first request with no assistant message reads nothing and returns at once', async () => {
    const host = await install('shell', true, { stored: () => [] })
    const event = request({ messages: [userMessage('u1')] })
    const result = host.hooks[0]?.callback(event)
    expect(result).toBeUndefined()
    expect(host.calls.context).toBe(0)
  })

  test('steps of another agent in the session get no line and are not counted', async () => {
    const host = await install('shell', true, {
      stored: () => [
        storedStep(1),
        storedStep(2, 'orchestrator'),
        storedStep(3),
      ],
      models: () => WINDOWED,
    })
    const event = request({
      messages: [
        userMessage('u1'),
        stepMessage('a1'),
        resultMessage(),
        stepMessage('a2'),
        resultMessage(),
        stepMessage('a3'),
        resultMessage(),
      ],
    })
    await host.hooks[0]?.callback(event)
    expect(outline(event.messages)).toEqual([
      'u1',
      'a1',
      'tool',
      '[harness] turn 1 |',
      'a2',
      'tool',
      'a3',
      'tool',
      '[harness] turn 2 |',
    ])
  })

  test('a step with no usage data does not throw and leaves earlier lines as they were', async () => {
    const broken = { ...storedStep(2), tokens: undefined, cost: undefined }
    const clean = await install('shell', true, {
      stored: () => [storedStep(1)],
      models: () => WINDOWED,
    })
    const cleanEvent = request({ messages: turn().slice(0, 3) })
    await clean.hooks[0]?.callback(cleanEvent)
    const host = await install('shell', true, {
      stored: () => [storedStep(1), broken],
      models: () => WINDOWED,
    })
    const event = request({ messages: turn() })
    await host.hooks[0]?.callback(event)
    expect(event.messages[3]).toEqual(cleanEvent.messages[3])
    expect(outline(event.messages)).toHaveLength(7)
    expect(messages).toEqual([])
  })

  test('when the session context cannot be read the request is unchanged and one report is made per session', async () => {
    const host = await install('shell', true, {
      stored: () => {
        throw new Error('context unavailable')
      },
    })
    const first = request({ messages: turn() })
    await host.hooks[0]?.callback(first)
    await host.hooks[0]?.callback(request({ messages: turn() }))
    expect(outline(first.messages)).toEqual(outline(turn()))
    expect(Object.keys(first.tools)).toEqual(['shell'])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('context unavailable')

    await host.hooks[0]?.callback(
      request({ sessionID: 'ses_2', messages: turn() }),
    )
    expect(messages).toHaveLength(2)
  })

  test('when the model list fails the lines have no window and one report is made', async () => {
    const host = await install('shell', true, {
      stored: () => [storedStep(1)],
      models: () => {
        throw new Error('no catalog')
      },
    })
    const event = request({ messages: turn().slice(0, 3) })
    await host.hooks[0]?.callback(event)
    const text = (event.messages[3] as { content: { text: string }[] })
      .content[0]?.text
    expect(text).toContain('| context 1,100 tokens |')
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('no catalog')
  })

  test('a model the host does not list renders without a window', async () => {
    const host = await install('shell', true, {
      stored: () => [storedStep(1)],
      models: () => ({ data: [] }),
    })
    const event = request({ messages: turn().slice(0, 3) })
    await host.hooks[0]?.callback(event)
    const text = (event.messages[3] as { content: { text: string }[] })
      .content[0]?.text
    expect(text).toContain('| context 1,100 tokens |')
    expect(messages).toEqual([])
  })

  describe('the model list across requests', () => {
    const WINDOW = '| context 1,100 / 200,000 tokens |'
    const NO_WINDOW = '| context 1,100 tokens |'
    const lineAt = (event: { messages: unknown[] }, index: number) =>
      (event.messages[index] as { content: { text: string }[] }).content[0]
        ?.text

    test('a failed list is not kept: the next request asks again and the window appears', async () => {
      let models: () => unknown = () => {
        throw new Error('no catalog')
      }
      const host = await install('shell', true, {
        stored: () => [storedStep(1)],
        models: () => models(),
      })
      const before = request({ messages: turn().slice(0, 3) })
      await host.hooks[0]?.callback(before)
      expect(lineAt(before, 3)).toContain(NO_WINDOW)

      models = () => WINDOWED
      const after = request({ messages: turn().slice(0, 3) })
      await host.hooks[0]?.callback(after)
      expect(lineAt(after, 3)).toContain(WINDOW)
      expect(host.calls.list).toBe(2)

      // A restart renders the same bytes as the process that recovered.
      const restarted = await install('shell', true, {
        stored: () => [storedStep(1)],
        models: () => WINDOWED,
      })
      const fresh = request({ messages: turn().slice(0, 3) })
      await restarted.hooks[0]?.callback(fresh)
      expect(fresh.messages).toEqual(after.messages)
    })

    test('a window once known stays when the list later fails, and a new model gets none', async () => {
      let models: () => unknown = () => WINDOWED
      let stored: unknown[] = [storedStep(1)]
      const host = await install('shell', true, {
        stored: () => stored,
        models: () => models(),
      })
      const first = request({ messages: turn().slice(0, 3) })
      await host.hooks[0]?.callback(first)
      expect(lineAt(first, 3)).toContain(WINDOW)

      models = () => {
        throw new Error('no catalog')
      }
      stored = [
        storedStep(1),
        { ...storedStep(2), model: { providerID: 'prov', id: 'model-2' } },
      ]
      const second = request({ messages: turn() })
      await host.hooks[0]?.callback(second)
      expect(lineAt(second, 3)).toBe(lineAt(first, 3))
      expect(lineAt(second, 6)).toContain('| context 2,200 tokens |')
      expect(host.calls.list).toBe(2)
    })
  })

  describe('a lookup the host never answers', () => {
    const never = () => new Promise<never>(() => {})
    const flush = async (): Promise<void> => {
      for (let tick = 0; tick < 50; tick++) await Promise.resolve()
    }
    const lineText = (event: { messages: unknown[] }, index: number) =>
      (event.messages[index] as { content: { text: string }[] }).content[0]
        ?.text

    /** Lets every lookup that can answer do so, then moves the fake clock past the deadline. */
    async function pastDeadline(pending: unknown): Promise<void> {
      await flush()
      jest.advanceTimersByTime(2000)
      await flush()
      await pending
    }

    beforeEach(() => {
      jest.useFakeTimers()
    })
    afterEach(() => {
      jest.useRealTimers()
    })

    // The next two tests hold a read that neither settles nor honours its signal; every supported host forwards the signal, so this pins the slot logic as a backstop.
    test('a context read that never settles lets requests through without lines and is started once; when it settles the next request has lines', async () => {
      const stuck = deferred<unknown[]>()
      let stored: () => unknown = () => stuck.promise
      const host = await install('shell', true, {
        stored: () => stored(),
        models: () => WINDOWED,
      })
      const first = request({ messages: turn() })
      await pastDeadline(host.hooks[0]?.callback(first))
      expect(outline(first.messages)).toEqual(outline(turn()))
      expect(Object.keys(first.tools)).toEqual(['shell'])
      expect(messages).toHaveLength(1)
      expect(messages[0]).toContain('did not answer')

      for (let n = 0; n < 3; n++) {
        const later = request({ messages: turn() })
        await host.hooks[0]?.callback(later)
        expect(outline(later.messages)).toEqual(outline(turn()))
      }
      expect(host.calls.context).toBe(1)
      expect(messages).toHaveLength(1)

      stored = () => [storedStep(1), storedStep(2)]
      stuck.resolve([])
      await flush()
      const next = request({ messages: turn() })
      await host.hooks[0]?.callback(next)
      expect(outline(next.messages)).toHaveLength(7)
      expect(host.calls.context).toBe(2)
    })

    test('a model list that never settles gives lines without the window and is started once; when it settles the next request has the window', async () => {
      const stuck = deferred<unknown>()
      let models: () => unknown = () => stuck.promise
      const host = await install('shell', true, {
        stored: () => [storedStep(1)],
        models: () => models(),
      })
      const first = request({ messages: turn().slice(0, 3) })
      await pastDeadline(host.hooks[0]?.callback(first))
      expect(lineText(first, 3)).toContain('| context 1,100 tokens |')
      expect(messages).toHaveLength(1)
      expect(messages[0]).toContain('did not answer')

      for (let n = 0; n < 3; n++) {
        const later = request({ messages: turn().slice(0, 3) })
        await host.hooks[0]?.callback(later)
        expect(lineText(later, 3)).toContain('| context 1,100 tokens |')
      }
      expect(host.calls.list).toBe(1)

      models = () => WINDOWED
      stuck.resolve({ data: [] })
      await flush()
      const next = request({ messages: turn().slice(0, 3) })
      await host.hooks[0]?.callback(next)
      expect(lineText(next, 3)).toContain('| context 1,100 / 200,000 tokens |')
      expect(host.calls.list).toBe(2)
    })

    test('the host cancels a lookup at its deadline, so the slot frees and the next request reads again', async () => {
      let hung = true
      const host = await install('shell', true, {
        stored: ({ signal }) =>
          hung
            ? new Promise<never>((_resolve, reject) => {
                signal?.addEventListener('abort', () =>
                  reject(new Error('aborted')),
                )
              })
            : [storedStep(1)],
        models: () => WINDOWED,
      })
      await pastDeadline(host.hooks[0]?.callback(request({ messages: turn() })))
      hung = false
      const next = request({ messages: turn().slice(0, 3) })
      await host.hooks[0]?.callback(next)
      expect(lineText(next, 3)).toContain('[harness] turn 1')
      expect(host.calls.context).toBe(2)
    })

    test('two sessions do not share the context slot', async () => {
      const host = await install('shell', true, {
        stored: ({ sessionID }) =>
          sessionID === 'ses_1' ? never() : [storedStep(1)],
        models: () => WINDOWED,
      })
      await pastDeadline(
        host.hooks[0]?.callback(
          request({ sessionID: 'ses_1', messages: turn().slice(0, 3) }),
        ),
      )
      const other = request({
        sessionID: 'ses_2',
        messages: turn().slice(0, 3),
      })
      await host.hooks[0]?.callback(other)
      expect(lineText(other, 3)).toContain('[harness] turn 1')
      expect(host.calls.context).toBe(2)
    })

    test('the deadline is two seconds: not aborted and still waiting at 1,999 ms, aborted and released at 2,000 ms', async () => {
      const host = await install('shell', true, {
        stored: () => never(),
        models: () => WINDOWED,
      })
      let released = false
      const pending = host.hooks[0]?.callback(request({ messages: turn() }))
      void Promise.resolve(pending).then(() => {
        released = true
      })
      await flush()
      const signal = host.signals.context[0]
      expect(signal).toBeInstanceOf(AbortSignal)
      jest.advanceTimersByTime(1999)
      await flush()
      expect(released).toBe(false)
      expect(signal?.aborted).toBe(false)
      jest.advanceTimersByTime(1)
      await flush()
      expect(released).toBe(true)
      expect(signal?.aborted).toBe(true)
    })

    test('the model list gets a signal that the deadline aborts', async () => {
      const host = await install('shell', true, {
        stored: () => [storedStep(1)],
        models: () => never(),
      })
      const pending = host.hooks[0]?.callback(
        request({ messages: turn().slice(0, 3) }),
      )
      await flush()
      const signal = host.signals.list[0]
      expect(signal).toBeInstanceOf(AbortSignal)
      expect(signal?.aborted).toBe(false)
      await pastDeadline(pending)
      expect(signal?.aborted).toBe(true)
    })

    test('lookups that answer in time are not aborted', async () => {
      const host = await install('shell', true, {
        stored: () => [storedStep(1)],
        models: () => WINDOWED,
      })
      await pastDeadline(
        host.hooks[0]?.callback(request({ messages: turn().slice(0, 3) })),
      )
      expect(host.signals.context).toHaveLength(1)
      expect(host.signals.list).toHaveLength(1)
      expect(host.signals.context[0]?.aborted).toBe(false)
      expect(host.signals.list[0]?.aborted).toBe(false)
    })
  })
})

// --- Publish only after the hook registered -------------------------------------

describe('setupOpenCodeV2 and the sketcher hook', () => {
  let tempRoot: string
  let homeDir: string

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'oc-v2-sketcher-'),
    )
    homeDir = path.join(tempRoot, 'home')
    const configDir = path.join(homeDir, '.config/opencode')
    fs.mkdirSync(configDir, { recursive: true })
    fs.mkdirSync(path.join(tempRoot, 'project'), { recursive: true })
    fs.writeFileSync(
      path.join(configDir, 'systematic.json'),
      JSON.stringify({ sketcher: { enabled: true, tools: 'both' } }),
    )
  })

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  })

  function hostWith(hookRefused: boolean | string) {
    const base = createHost(hookRefused)
    const ctx = {
      location: { directory: path.join(tempRoot, 'project') },
      session: (base.ctx as unknown as { session: unknown }).session,
      skill: { async transform() {} },
      command: {
        async list() {
          return { data: [] }
        },
        async transform() {},
      },
      tool: { async transform() {}, async hook() {} },
      permission: { async hook() {} },
      agent: { transform() {} },
    } as unknown as Plugin.Context
    return { ctx, hooks: base.hooks }
  }

  async function plannedAgents(hookRefused: boolean | string) {
    const host = hostWith(hookRefused)
    const seen: string[][] = []
    await setupOpenCodeV2(host.ctx, {
      packageRoot: PACKAGE_ROOT,
      homeDir,
      installers: {
        // Only the sketcher slot runs for real: the rest would need a full host.
        toolGuard: () => {},
        skills: () => {},
        search: () => {},
        childControl: () => {},
        commands: () => {},
        bootstrap: () => {},
        agents: ({ snapshot }) => {
          seen.push(Object.keys(snapshot.plan.agents))
        },
      },
    })
    return { seen, host }
  }

  test('publishes sketcher after its hook registered', async () => {
    const { seen, host } = await plannedAgents(false)
    expect(host.hooks.map((hook) => hook.name)).toEqual([
      'context',
      'compaction',
    ])
    expect(seen[0]).toContain('sketcher')
  })

  test('registers the hook before the agents installer runs', async () => {
    const order: string[] = []
    const host = hostWith(false)
    await setupOpenCodeV2(host.ctx, {
      packageRoot: PACKAGE_ROOT,
      homeDir,
      installers: {
        toolGuard: () => {},
        skills: () => {},
        search: () => {},
        childControl: () => {},
        commands: () => {},
        bootstrap: () => {},
        sketcher: () => {
          order.push('sketcher')
        },
        agents: () => {
          order.push('agents')
        },
      },
    })
    expect(order).toEqual(['sketcher', 'agents'])
  })

  test('does not publish sketcher when the hook fails to register, and says why', async () => {
    const { seen } = await plannedAgents(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain('sketcher')
    expect(seen[0]?.length).toBeGreaterThan(0)
    const reported = errorSpy.mock.calls.map((call) => String(call[0]))
    const line = reported.find((message) => message.includes('sketcher'))
    expect(line).toContain('systematic:')
    expect(line).toContain('hook registry unavailable')
    expect(line).toContain('not installed')
  })

  test('does not publish sketcher when only the compaction hook is refused, and the report names it', async () => {
    const { seen, host } = await plannedAgents('compaction')
    // The context hook registered before the compaction one was refused.
    expect(host.hooks.map((hook) => hook.name)).toEqual(['context'])
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain('sketcher')
    const reported = errorSpy.mock.calls.map((call) => String(call[0]))
    const line = reported.find((message) => message.includes('sketcher'))
    expect(line).toContain('the compaction hook did not register')
    expect(line).toContain('no compaction kind')
    expect(line).not.toContain('context hook')
    expect(line).toContain('not installed')
  })

  test('a refused context hook is named as the context hook', async () => {
    const { seen } = await plannedAgents('context')
    expect(seen[0]).not.toContain('sketcher')
    const reported = errorSpy.mock.calls.map((call) => String(call[0]))
    const line = reported.find((message) => message.includes('sketcher'))
    expect(line).toContain('the context hook did not register')
  })

  test('a sketcher installer that throws also withholds the agent', async () => {
    const host = hostWith(false)
    const seen: string[][] = []
    await setupOpenCodeV2(host.ctx, {
      packageRoot: PACKAGE_ROOT,
      homeDir,
      installers: {
        toolGuard: () => {},
        skills: () => {},
        search: () => {},
        childControl: () => {},
        commands: () => {},
        bootstrap: () => {},
        sketcher: () => {
          throw new Error('refused')
        },
        agents: ({ snapshot }) => {
          seen.push(Object.keys(snapshot.plan.agents))
        },
      },
    })
    expect(seen[0]).not.toContain('sketcher')
  })
})
