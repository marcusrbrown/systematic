import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import type { PermissionRuleTriple } from '../../src/lib/asset-plan.js'
import { parseFrontmatter } from '../../src/lib/frontmatter.js'
import {
  composeSketcherPrompt,
  SKETCHER_AGENT,
  type SketcherSkillCandidate,
  selectSketcherSkills,
  sketcherToolLine,
  skillDenied,
} from '../../src/lib/sketcher.js'

const REPO_ROOT = path.resolve(import.meta.dir, '../..')
const AGENT_FILE = path.join(REPO_ROOT, 'agents/workflow/sketcher.md')
const FREEHAND_PROMPT = fs.readFileSync(
  path.join(REPO_ROOT, 'tests/fixtures/freehand/prompt.txt'),
  'utf8',
)
const FREEHAND_INTERACTIVE_NOTE = fs.readFileSync(
  path.join(REPO_ROOT, 'tests/fixtures/freehand/interactive-note.txt'),
  'utf8',
)

const BASE = fs.readFileSync(AGENT_FILE, 'utf8')
const BODY = parseFrontmatter(BASE).body.trim()

function skill(
  name: string,
  extra: Partial<SketcherSkillCandidate> = {},
): SketcherSkillCandidate {
  return {
    name,
    description: `${name} description`,
    path: `/skills/${name}/SKILL.md`,
    ...extra,
  }
}

function rule(
  pattern: string,
  setting: PermissionRuleTriple['setting'],
  permission = 'skill',
): PermissionRuleTriple {
  return { permission, pattern, setting }
}

describe('the sketcher agent file', () => {
  const { data } = parseFrontmatter<Record<string, unknown>>(BASE)

  test('is a primary agent named sketcher with a step limit of 1000 and no model', () => {
    expect(SKETCHER_AGENT).toBe('sketcher')
    expect(data.name).toBe('sketcher')
    expect(data.mode).toBe('primary')
    expect(data.steps).toBe(1000)
    expect(data).not.toHaveProperty('model')
  })

  test('has one permission rule: deny the skill tool', () => {
    expect(data.permission).toEqual({ skill: 'deny' })
  })

  test('with the tool line normalised, the prompt is FreeHand’s prompt less the transcript paragraph, then its interactive note', () => {
    const paragraphs = FREEHAND_PROMPT.split('\n\n')
    const transcript = paragraphs.findIndex((p) =>
      p.startsWith('Your editable context is stored in {transcript_path}'),
    )
    expect(transcript).toBeGreaterThan(-1)
    const ported = paragraphs.filter((_, index) => index !== transcript)
    const expected = `${ported.join('\n\n')}${FREEHAND_INTERACTIVE_NOTE}`
      .replace('Tool: bash.', 'Tool: shell.')
      .trim()

    expect(
      composeSketcherPrompt({ base: BODY, tools: 'shell', skills: [] }),
    ).toBe(expected)
  })

  test('keeps the sentence about the line the framework appends after each turn', () => {
    expect(BODY).toContain(
      'After each turn the framework appends one line with the turn number',
    )
  })

  test('carries no transcript or image wording and no Systematic text', () => {
    const composed = composeSketcherPrompt({
      base: BODY,
      tools: 'both',
      skills: [],
    })
    expect(composed).not.toContain('transcript')
    expect(composed).not.toContain('{image_part}')
    expect(composed).not.toContain('{tool_line}')
    expect(composed).not.toMatch(/systematic/i)
    expect(composed).not.toContain('systematic_skill')
  })
})

describe('sketcherToolLine', () => {
  test('names the host tools for each setting', () => {
    expect(sketcherToolLine('shell')).toBe('Tool: shell.')
    expect(sketcherToolLine('execute')).toBe('Tool: execute.')
    expect(sketcherToolLine('both')).toBe('Tools: shell and execute.')
  })
})

describe('composeSketcherPrompt', () => {
  test('the shell setting names shell and not execute', () => {
    const text = composeSketcherPrompt({
      base: BODY,
      tools: 'shell',
      skills: [],
    })
    expect(text).toContain('Tool: shell.')
    expect(text).not.toContain('Tool: execute')
    expect(text).not.toContain('Tool: bash')
  })

  test('the execute setting names execute and not shell', () => {
    const text = composeSketcherPrompt({
      base: BODY,
      tools: 'execute',
      skills: [],
    })
    expect(text).toContain('Tool: execute.')
    expect(text).not.toContain('shell')
  })

  test('the both setting names both', () => {
    const text = composeSketcherPrompt({
      base: BODY,
      tools: 'both',
      skills: [],
    })
    expect(text).toContain('Tools: shell and execute.')
  })

  test('with no skills the text has no skills block', () => {
    const text = composeSketcherPrompt({
      base: BODY,
      tools: 'shell',
      skills: [],
    })
    expect(text).not.toContain('<skills>')
    expect(text.endsWith('continues the session.')).toBe(true)
  })

  test('lists each skill once with its name, description and path, after the prompt', () => {
    const text = composeSketcherPrompt({
      base: BODY,
      tools: 'shell',
      skills: [skill('alpha'), skill('beta')],
    })
    expect(
      text.split('- alpha: alpha description (/skills/alpha/SKILL.md)'),
    ).toHaveLength(2)
    expect(
      text.split('- beta: beta description (/skills/beta/SKILL.md)'),
    ).toHaveLength(2)
    expect(text.indexOf('<skills>')).toBeGreaterThan(
      text.indexOf('continues the session.'),
    )
    expect(text.endsWith('</skills>')).toBe(true)
  })

  test('collapses whitespace in a description and caps it at 500 characters', () => {
    const text = composeSketcherPrompt({
      base: BODY,
      tools: 'shell',
      skills: [
        skill('wrapped', { description: 'first\n  second\tthird' }),
        skill('long', { description: 'x'.repeat(900) }),
      ],
    })
    expect(text).toContain('- wrapped: first second third (')
    expect(text).toContain(`- long: ${'x'.repeat(500)} (`)
    expect(text).not.toContain('x'.repeat(501))
  })

  test('is deterministic', () => {
    const input = {
      base: BODY,
      tools: 'both' as const,
      skills: [skill('alpha')],
    }
    expect(composeSketcherPrompt(input)).toBe(composeSketcherPrompt(input))
  })
})

describe('skillDenied', () => {
  test('is false with no rule and for a rule that does not match', () => {
    expect(skillDenied([], 'alpha')).toBe(false)
    expect(skillDenied([rule('beta', 'deny')], 'alpha')).toBe(false)
  })

  test('the last matching skill rule decides', () => {
    expect(
      skillDenied([rule('*', 'deny'), rule('alpha', 'allow')], 'alpha'),
    ).toBe(false)
    expect(
      skillDenied([rule('alpha', 'allow'), rule('*', 'deny')], 'alpha'),
    ).toBe(true)
  })

  test('ask is not a deny, and other permissions are ignored', () => {
    expect(skillDenied([rule('alpha', 'ask')], 'alpha')).toBe(false)
    expect(skillDenied([rule('alpha', 'deny', 'edit')], 'alpha')).toBe(false)
  })

  test('matches * and ? wildcards and the systematic: prefix', () => {
    expect(skillDenied([rule('ce-*', 'deny')], 'ce-plan')).toBe(true)
    expect(skillDenied([rule('a?c', 'deny')], 'abc')).toBe(true)
    expect(skillDenied([rule('a?c', 'deny')], 'abbc')).toBe(false)
    expect(skillDenied([rule('systematic:alpha', 'deny')], 'alpha')).toBe(true)
    expect(skillDenied([rule('a.c', 'deny')], 'abc')).toBe(false)
  })
})

describe('selectSketcherSkills', () => {
  const bundled = [skill('b-one'), skill('b-two')]
  const user = [skill('u-one')]
  const project = [skill('p-one')]

  function select(
    overrides: Partial<Parameters<typeof selectSketcherSkills>[0]> = {},
  ) {
    return selectSketcherSkills({
      bundled,
      user,
      project,
      includeProject: false,
      rules: [],
      ...overrides,
    }).map((entry) => entry.name)
  }

  test('lists bundled and user skills, and leaves project skills out by default', () => {
    expect(select()).toEqual(['b-one', 'b-two', 'u-one'])
  })

  test('lists project skills when asked', () => {
    expect(select({ includeProject: true })).toEqual([
      'b-one',
      'b-two',
      'p-one',
      'u-one',
    ])
  })

  test('leaves out a skill that opts out of model invocation', () => {
    expect(
      select({
        bundled: [
          skill('b-one'),
          skill('b-manual', { disableModelInvocation: true }),
        ],
        user: [skill('u-manual', { disableModelInvocation: true })],
      }),
    ).toEqual(['b-one'])
  })

  test('leaves out a skill the user’s rules deny and keeps an undenied bundled one', () => {
    expect(
      select({
        includeProject: true,
        rules: [rule('p-one', 'deny')],
      }),
    ).toEqual(['b-one', 'b-two', 'u-one'])
  })

  test('a later allow brings back what an earlier deny took', () => {
    expect(
      select({
        rules: [rule('*', 'deny'), rule('b-two', 'allow')],
      }),
    ).toEqual(['b-two'])
  })

  test('one entry per name: a later source replaces an earlier one', () => {
    const entries = selectSketcherSkills({
      bundled: [skill('shared', { path: '/bundled/shared' })],
      user: [skill('shared', { path: '/user/shared' })],
      project: [skill('shared', { path: '/project/shared' })],
      includeProject: true,
      rules: [],
    })
    expect(entries).toEqual([
      expect.objectContaining({ name: 'shared', path: '/project/shared' }),
    ])
  })

  test('a project skill of a bundled name does not replace the bundled one while project skills are off', () => {
    const entries = selectSketcherSkills({
      bundled: [skill('shared', { path: '/bundled/shared' })],
      user: [],
      project: [skill('shared', { path: '/project/shared' })],
      includeProject: false,
      rules: [],
    })
    expect(entries.map((entry) => entry.path)).toEqual(['/bundled/shared'])
  })

  test('returns the entries in name order', () => {
    expect(
      select({
        bundled: [skill('zeta'), skill('alpha')],
        user: [skill('mid')],
      }),
    ).toEqual(['alpha', 'mid', 'zeta'])
  })
})
