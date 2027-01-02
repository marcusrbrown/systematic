import { describe, expect, test } from 'bun:test'
import type { PermissionRuleTriple } from '../../src/lib/asset-plan.js'
import {
  decideReadOnlyCall,
  finalDeniesFor,
  grantsTool,
  READ_ONLY_BASE_TOOLS,
  type ReadOnlyConfigView,
  readOnlyAgentNames,
  readOnlyPolicyOf,
} from '../../src/lib/read-only-policy.js'

const OFF: ReadOnlyConfigView = {}
const ON: ReadOnlyConfigView = {
  council_seats: { 'seat-a': { model: 'a/b' }, 'seat-b': { model: 'c/d' } },
}
const ON_NO_SEATS: ReadOnlyConfigView = {}

function rule(
  permission: string,
  setting: PermissionRuleTriple['setting'],
  pattern = '*',
): PermissionRuleTriple {
  return { permission, pattern, setting }
}

describe('which agents are read-only', () => {
  test('the connections researcher always is, whatever the config', () => {
    expect(readOnlyPolicyOf('connections-researcher', OFF)).toBeDefined()
    expect(readOnlyPolicyOf('connections-researcher', ON)).toBeDefined()
  })

  test('councillor is read-only with no config at all', () => {
    expect(readOnlyPolicyOf('councillor', OFF)).toBeDefined()
    expect(readOnlyPolicyOf('councillor', ON_NO_SEATS)).toBeDefined()
  })

  test('explorer, oracle, designer, fixer and the orchestrator are never read-only', () => {
    for (const name of [
      'explorer',
      'oracle',
      'designer',
      'fixer',
      'orchestrator',
    ]) {
      expect(readOnlyPolicyOf(name, ON)).toBeUndefined()
    }
  })

  test('every configured seat is read-only, and a name that is not a seat is not', () => {
    expect(readOnlyPolicyOf('seat-a', ON)).toBeDefined()
    expect(readOnlyPolicyOf('seat-b', ON)).toBeDefined()
    expect(readOnlyPolicyOf('seat-c', ON)).toBeUndefined()
    expect(readOnlyPolicyOf('seat-a', OFF)).toBeUndefined()
  })

  test('a seat gets the councillor policy', () => {
    expect(readOnlyPolicyOf('seat-a', ON)).toEqual(
      readOnlyPolicyOf('councillor', ON),
    )
  })

  test('names are matched exactly', () => {
    for (const name of ['Oracle', 'oracle2', ' oracle', '']) {
      expect(readOnlyPolicyOf(name, ON)).toBeUndefined()
    }
  })

  test('lists the researcher, the councillor and the seats', () => {
    expect([...readOnlyAgentNames(ON)].sort()).toEqual([
      'connections-researcher',
      'councillor',
      'seat-a',
      'seat-b',
    ])
  })

  test('an emitted set narrows the list to agents the plugin actually emits', () => {
    const emitted = { councillor: {}, 'seat-a': {}, build: {} }
    expect([...readOnlyAgentNames(ON, emitted)].sort()).toEqual([
      'connections-researcher',
      'councillor',
      'seat-a',
    ])
  })

  test('a seat name that matches the researcher or a role does not change their policy', () => {
    const odd: ReadOnlyConfigView = {
      council_seats: { councillor: { model: 'a/b' } },
    }
    expect(readOnlyPolicyOf('councillor', odd)).toEqual(
      readOnlyPolicyOf('councillor', ON_NO_SEATS),
    )
  })

  test('a seat named for a role that is no longer read-only makes that role read-only', () => {
    // A seat is read-only whatever its name, so `explorer` as a seat name is.
    const seat: ReadOnlyConfigView = {
      council_seats: { explorer: { model: 'a/b' } },
    }
    expect(readOnlyPolicyOf('explorer', seat)).toBeDefined()
    expect(readOnlyPolicyOf('explorer', OFF)).toBeUndefined()
  })
})

describe('the policy per agent', () => {
  test('the researcher may fetch web pages, and has no web search and no MCP passthrough', () => {
    expect(readOnlyPolicyOf('connections-researcher', OFF)).toEqual({
      webfetch: true,
      websearchDenied: true,
      grantable: false,
    })
  })

  test.each(['councillor', 'seat-a'])(
    '%s may fetch web pages and use operator-granted MCP tools',
    (name) => {
      expect(readOnlyPolicyOf(name, ON)).toEqual({
        webfetch: true,
        websearchDenied: false,
        grantable: true,
      })
    },
  )
})

describe('finalDeniesFor', () => {
  test('a role is denied edit, shell and dispatch, and keeps web fetch', () => {
    const policy = readOnlyPolicyOf('councillor', ON)
    if (policy === undefined) throw new Error('no policy')
    expect([...finalDeniesFor(policy)].sort()).toEqual(['bash', 'edit', 'task'])
  })

  test('the researcher is also denied web search, and keeps web fetch', () => {
    const policy = readOnlyPolicyOf('connections-researcher', OFF)
    if (policy === undefined) throw new Error('no policy')
    expect([...finalDeniesFor(policy)].sort()).toEqual([
      'bash',
      'edit',
      'task',
      'websearch',
    ])
  })

  test('a policy without web fetch denies it', () => {
    expect(
      finalDeniesFor({
        webfetch: false,
        websearchDenied: false,
        grantable: false,
      }),
    ).toContain('webfetch')
  })

  test('never denies every tool with a wildcard', () => {
    for (const policy of [
      { webfetch: true, websearchDenied: false, grantable: true },
      { webfetch: false, websearchDenied: true, grantable: false },
    ]) {
      expect(finalDeniesFor(policy)).not.toContain('*')
    }
  })
})

describe('the base allowlist', () => {
  test('is read, grep, glob, skill and the two Systematic tools', () => {
    expect([...READ_ONLY_BASE_TOOLS].sort()).toEqual([
      'glob',
      'grep',
      'read',
      'skill',
      'systematic_search',
      'systematic_skill',
    ])
  })
})

describe('grantsTool', () => {
  test('no rule grants nothing', () => {
    expect(grantsTool([], 'github_search')).toBe(false)
  })

  test('an allow rule that names the tool grants it, and an ask rule does not', () => {
    expect(grantsTool([rule('github_search', 'allow')], 'github_search')).toBe(
      true,
    )
    // `ask` pauses for a person; a read-only role has no one to answer, and a
    // prompt is not a grant.
    expect(grantsTool([rule('github_search', 'ask')], 'github_search')).toBe(
      false,
    )
  })

  test('a deny rule, or a later deny, does not grant', () => {
    expect(grantsTool([rule('github_search', 'deny')], 'github_search')).toBe(
      false,
    )
    expect(
      grantsTool(
        [rule('github_search', 'allow'), rule('github_search', 'deny')],
        'github_search',
      ),
    ).toBe(false)
  })

  test('the last matching rule wins, so a later allow re-grants', () => {
    expect(
      grantsTool(
        [rule('github_search', 'deny'), rule('github_search', 'allow')],
        'github_search',
      ),
    ).toBe(true)
  })

  test('a wildcard in the written name matches the tool', () => {
    expect(grantsTool([rule('github_*', 'allow')], 'github_search')).toBe(true)
    expect(grantsTool([rule('github_*', 'allow')], 'gitlab_search')).toBe(false)
    expect(grantsTool([rule('github_?earch', 'allow')], 'github_search')).toBe(
      true,
    )
  })

  test('a bare * rule is a blanket, not a grant of one tool', () => {
    expect(grantsTool([rule('*', 'allow')], 'github_search')).toBe(false)
    expect(
      grantsTool(
        [rule('*', 'allow'), rule('github_search', 'allow')],
        'github_search',
      ),
    ).toBe(true)
  })

  test('a later blanket deny revokes an earlier tool-specific grant', () => {
    expect(
      grantsTool(
        [rule('github_search', 'allow'), rule('*', 'deny')],
        'github_search',
      ),
    ).toBe(false)
  })

  test('a later wildcard deny revokes an earlier exact grant', () => {
    expect(
      grantsTool(
        [rule('github_search', 'allow'), rule('github_*', 'deny')],
        'github_search',
      ),
    ).toBe(false)
  })

  test('a later narrower deny on the same tool still revokes', () => {
    expect(
      grantsTool(
        [
          rule('github_search', 'allow'),
          rule('github_search', 'deny', 'repo/*'),
        ],
        'github_search',
      ),
    ).toBe(false)
  })

  test('an earlier blanket deny does not revoke a later grant', () => {
    expect(
      grantsTool(
        [rule('*', 'deny'), rule('github_search', 'allow')],
        'github_search',
      ),
    ).toBe(true)
  })

  test('a later blanket allow keeps an earlier specific grant', () => {
    expect(
      grantsTool(
        [rule('github_search', 'allow'), rule('*', 'allow')],
        'github_search',
      ),
    ).toBe(true)
  })

  test('a blanket allow alone, or after a specific deny, grants nothing', () => {
    expect(grantsTool([rule('*', 'allow')], 'github_search')).toBe(false)
    expect(
      grantsTool(
        [rule('github_search', 'deny'), rule('*', 'allow')],
        'github_search',
      ),
    ).toBe(false)
  })

  test('a specific grant revoked by a later wildcard deny stays revoked, even under a final blanket allow', () => {
    expect(
      grantsTool(
        [rule('mcp_x', 'allow'), rule('mcp_*', 'deny'), rule('*', 'allow')],
        'mcp_x',
      ),
    ).toBe(false)
  })

  test('a specific grant under a final blanket allow still grants', () => {
    expect(
      grantsTool([rule('mcp_x', 'allow'), rule('*', 'allow')], 'mcp_x'),
    ).toBe(true)
  })

  test('a specific grant after a wildcard deny grants', () => {
    expect(
      grantsTool([rule('mcp_*', 'deny'), rule('mcp_x', 'allow')], 'mcp_x'),
    ).toBe(true)
  })

  test('a specific grant followed by a wildcard ask is no longer a grant: the last matching rule must be an allow', () => {
    expect(
      grantsTool([rule('mcp_x', 'allow'), rule('mcp_*', 'ask')], 'mcp_x'),
    ).toBe(false)
  })

  test('a wildcard ask followed by a specific allow grants, and a specific ask under a blanket allow does not', () => {
    expect(
      grantsTool([rule('mcp_*', 'ask'), rule('mcp_x', 'allow')], 'mcp_x'),
    ).toBe(true)
    expect(
      grantsTool([rule('mcp_x', 'ask'), rule('*', 'allow')], 'mcp_x'),
    ).toBe(false)
  })

  test('a rule for another tool does not grant, and names match exactly', () => {
    expect(grantsTool([rule('github_search', 'allow')], 'github_issues')).toBe(
      false,
    )
    expect(grantsTool([rule('github_search', 'allow')], 'github_searchx')).toBe(
      false,
    )
    expect(grantsTool([rule('Github_Search', 'allow')], 'github_search')).toBe(
      false,
    )
  })

  test('a rule that covers only some resources never grants the tool', () => {
    expect(
      grantsTool([rule('github_search', 'allow', 'repo/*')], 'github_search'),
    ).toBe(false)
  })

  test.each(['**', '***'])(
    'a %s rule is a blanket like *, not a grant of one tool',
    (blanket) => {
      expect(grantsTool([rule(blanket, 'allow')], 'mcp_x')).toBe(false)
      expect(
        grantsTool([rule('mcp_x', 'deny'), rule(blanket, 'allow')], 'mcp_x'),
      ).toBe(false)
      expect(
        grantsTool([rule('mcp_x', 'allow'), rule(blanket, 'deny')], 'mcp_x'),
      ).toBe(false)
      expect(
        grantsTool([rule('mcp_x', 'allow'), rule(blanket, 'allow')], 'mcp_x'),
      ).toBe(true)
    },
  )

  test('regex characters in a written name are literal', () => {
    expect(grantsTool([rule('a.b', 'allow')], 'axb')).toBe(false)
    expect(grantsTool([rule('a.b', 'allow')], 'a.b')).toBe(true)
  })
})

describe('decideReadOnlyCall', () => {
  const oracle = { webfetch: true, websearchDenied: false, grantable: true }
  const researcher = { webfetch: true, websearchDenied: true, grantable: false }

  test.each([...READ_ONLY_BASE_TOOLS])('lets a role call %s', (tool) => {
    expect(decideReadOnlyCall('oracle', oracle, { tool })).toEqual({
      allowed: true,
    })
  })

  test('lets a role and the researcher fetch a web page', () => {
    const tool = 'webfetch'
    expect(decideReadOnlyCall('oracle', oracle, { tool })).toEqual({
      allowed: true,
    })
    expect(
      decideReadOnlyCall('connections-researcher', researcher, { tool }),
    ).toEqual({ allowed: true })
  })

  test('refuses webfetch under a policy without web fetch, and does not name it', () => {
    const tool = 'webfetch'
    const verdict = decideReadOnlyCall(
      'oracle',
      { webfetch: false, websearchDenied: false, grantable: false },
      { tool },
    )
    expect(verdict.allowed).toBe(false)
    if (!verdict.allowed) {
      expect(verdict.message).not.toContain('systematic_skill, webfetch')
    }
  })

  test.each([
    'shell',
    'edit',
    'write',
    'apply_patch',
    'websearch',
    'subagent',
    'question',
    'execute',
    'opencode_worktree_create',
    'opencode_session_move',
    'opencode_models',
    'some_unknown_tool',
  ])('refuses a role %s, naming the tool and the reason', (tool) => {
    const verdict = decideReadOnlyCall('oracle', oracle, { tool })
    expect(verdict.allowed).toBe(false)
    if (!verdict.allowed) {
      expect(verdict.message).toContain(tool)
      expect(verdict.message).toContain('read-only')
      expect(verdict.message).toContain('oracle')
    }
  })

  test('refuses a call whose tool name is not a string', () => {
    for (const tool of [undefined, 42, null, {}]) {
      expect(decideReadOnlyCall('oracle', oracle, { tool }).allowed).toBe(false)
    }
  })

  test('matches tool names exactly, not by prefix or case', () => {
    for (const tool of ['Read', 'readx', 'read_file', 'WebFetch', '']) {
      expect(decideReadOnlyCall('oracle', oracle, { tool }).allowed).toBe(false)
    }
  })

  describe('a Systematic webfetch deny', () => {
    const AGENT = 'connections-researcher'
    const fetch = (rules: readonly PermissionRuleTriple[], url?: string) =>
      decideReadOnlyCall(AGENT, researcher, {
        tool: 'webfetch',
        rules,
        ...(url !== undefined && { input: { url } }),
      }).allowed
    const URL_ = 'https://docs.example/page'

    /** Runs `run` as if the host were on `platform`. */
    function onPlatform(platform: NodeJS.Platform, run: () => void): void {
      const real = Object.getOwnPropertyDescriptor(process, 'platform')
      Object.defineProperty(process, 'platform', { value: platform })
      try {
        run()
      } finally {
        Object.defineProperty(process, 'platform', real as PropertyDescriptor)
      }
    }

    test('an action ending in space-star matches the bare name, as on the host', () => {
      const deny = rule('webfetch', 'deny')
      const allow = rule('webfetch', 'allow')
      expect(fetch([deny, rule('webfetch *', 'allow')], URL_)).toBe(true)
      expect(fetch([allow, rule('webfetch *', 'deny')], URL_)).toBe(false)
    })

    test.each([
      ['win32', false],
      ['linux', true],
      ['darwin', true],
    ] as const)(
      'on %s a rule for WebFetch leaves a webfetch call allowed: %p',
      (platform, allowed) => {
        onPlatform(platform, () => {
          expect(fetch([rule('WebFetch', 'deny')], URL_)).toBe(allowed)
        })
      },
    )

    test('a rule of stars and a space-star is a blanket, not a grant', () => {
      expect(fetch([rule('* *', 'deny')], URL_)).toBe(false)
      expect(grantsTool([rule('* *', 'allow')], 'github_search')).toBe(false)
      expect(
        grantsTool(
          [rule('github_search', 'deny'), rule('** *', 'allow')],
          'github_search',
        ),
      ).toBe(false)
    })

    test('refuses the fetch, and says which rule did', () => {
      const tool = 'webfetch'
      expect(
        decideReadOnlyCall(AGENT, researcher, {
          tool,
          rules: [rule('webfetch', 'deny')],
          input: { url: URL_ },
        }),
      ).toEqual({
        allowed: false,
        message: `The tool "${tool}" is refused: web fetch is denied for the ${AGENT} agent by its Systematic permission rule for webfetch.`,
      })
    })

    test.each(['*', '**', 'web*'])('is read from a %s rule too', (name) => {
      expect(fetch([rule(name, 'deny')], URL_)).toBe(false)
    })

    test.each(['allow', 'ask'] as const)(
      'gives way to a later %s, which the host then decides',
      (setting) => {
        const rules = [rule('webfetch', 'deny'), rule('webfetch', setting)]
        expect(fetch(rules, URL_)).toBe(true)
        expect(fetch([rule('webfetch', setting)], URL_)).toBe(true)
      },
    )

    test('a later deny wins over an earlier allow', () => {
      expect(
        fetch([rule('webfetch', 'allow'), rule('webfetch', 'deny')], URL_),
      ).toBe(false)
    })

    test('a rule for another tool denies no fetch', () => {
      expect(
        fetch([rule('websearch', 'deny'), rule('web', 'deny')], URL_),
      ).toBe(true)
    })

    const SCOPED = [
      rule('webfetch', 'deny', 'https://docs.example/private*'),
    ] as const

    test.each([
      'https://docs.example/private',
      'https://docs.example/private/x?q=1#part',
      // Another spelling of the same address.
      'https://docs.example/a/../private',
      'HTTPS://DOCS.EXAMPLE/private',
    ])('a URL rule refuses %s', (url) => {
      expect(fetch(SCOPED, url)).toBe(false)
    })

    test('a URL rule leaves other addresses, and a call with no URL, to the host', () => {
      expect(fetch(SCOPED, URL_)).toBe(true)
      expect(fetch(SCOPED)).toBe(true)
    })

    test('an allow list under a blanket deny holds for every other address', () => {
      const rules = [
        rule('webfetch', 'deny'),
        rule('webfetch', 'allow', 'https://docs.example/*'),
      ]
      expect(fetch(rules, URL_)).toBe(true)
      expect(fetch(rules, 'https://other.example/')).toBe(false)
      expect(fetch(rules)).toBe(false)
    })

    describe('an exact-URL allow after a blanket deny', () => {
      const SITE = 'https://docs.example'
      const under = (...patterns: string[]) => [
        rule('webfetch', 'deny'),
        ...patterns.map((pattern) => rule('webfetch', 'allow', pattern)),
      ]

      // The call is matched as written and as `https://docs.example/`, which
      // the exact rule does not name, so the blanket deny applies to that form.
      test.each([SITE, `${SITE}/`])(
        'with one spelling allowed, %s is refused',
        (url) => {
          expect(fetch(under(SITE), url)).toBe(false)
        },
      )

      test.each([SITE, `${SITE}/`])(
        'with both spellings allowed, %s is fetched',
        (url) => {
          expect(fetch(under(SITE, `${SITE}/`), url)).toBe(true)
        },
      )

      test('a /* rule allows every URL written with a path, and not the bare one', () => {
        const rules = under(`${SITE}/*`)
        expect(fetch(rules, `${SITE}/`)).toBe(true)
        expect(fetch(rules, `${SITE}/page`)).toBe(true)
        expect(fetch(rules, SITE)).toBe(false)
        expect(fetch(rules, 'https://other.example/')).toBe(false)
      })
    })

    test('the fragment is not part of what a rule is matched against', () => {
      expect(fetch([rule('webfetch', 'deny', URL_)], `${URL_}#top`)).toBe(false)
    })

    test('a value that is no URL is matched as written', () => {
      expect(fetch(SCOPED, 'not a url')).toBe(true)
      expect(fetch([rule('webfetch', 'deny')], 'not a url')).toBe(false)
    })
  })

  describe('MCP passthrough', () => {
    const granted = [rule('github_search', 'allow')]
    const call = {
      tool: 'github_search',
      namespace: 'github',
      rules: granted,
    }

    test('allows a namespaced tool the operator granted this agent', () => {
      expect(decideReadOnlyCall('oracle', oracle, call)).toEqual({
        allowed: true,
      })
    })

    test('allows it through a wildcard grant', () => {
      expect(
        decideReadOnlyCall('oracle', oracle, {
          ...call,
          rules: [rule('github_*', 'allow')],
        }),
      ).toEqual({ allowed: true })
    })

    test('refuses a namespaced tool the operator did not grant', () => {
      expect(
        decideReadOnlyCall('oracle', oracle, { ...call, rules: [] }).allowed,
      ).toBe(false)
      expect(
        decideReadOnlyCall('oracle', oracle, {
          ...call,
          rules: [rule('github_issues', 'allow')],
        }).allowed,
      ).toBe(false)
    })

    test('refuses a granted host tool that is not namespaced, on a direct call too', () => {
      for (const tool of ['shell', 'edit', 'write', 'execute', 'subagent']) {
        const verdict = decideReadOnlyCall('oracle', oracle, {
          tool,
          hasInfo: true,
          codemode: false,
          rules: [rule(tool, 'allow'), rule('*', 'allow')],
        })
        expect(verdict.allowed).toBe(false)
      }
    })

    test('a granted tool with no namespace runs only on a direct call', () => {
      const bare = { ...call, namespace: undefined }
      expect(
        decideReadOnlyCall('councillor', oracle, {
          ...bare,
          hasInfo: true,
          codemode: false,
        }),
      ).toEqual({ allowed: true })
      // A Code Mode server's tool called by name arrives with no info, so the
      // refusal must not read as if the grant alone were enough.
      const verdict = decideReadOnlyCall('councillor', oracle, bare)
      expect(verdict.allowed ? '' : verdict.message).toContain(
        'that the host offers to it directly',
      )
    })

    test('refuses a granted tool when the host gave a malformed namespace', () => {
      for (const namespace of [null, '', 7, {}]) {
        expect(
          decideReadOnlyCall('oracle', oracle, {
            ...call,
            namespace,
            hasInfo: true,
            codemode: false,
          }).allowed,
        ).toBe(false)
      }
    })

    test.each([
      ['opencode', 'opencode_worktree_create'],
      ['opencode.session', 'opencode_session_create'],
      ['opencode.other', 'opencode_other_run'],
      ['automation', 'automation_create'],
      ['machine', 'machine_copy'],
      ['browser', 'browser_screenshot'],
      ['browser.tabs', 'browser_tabs_open'],
      ['console_watch', 'console_watch_watch'],
    ])('refuses a granted tool in the host namespace %s', (namespace, tool) => {
      expect(
        decideReadOnlyCall('councillor', oracle, {
          tool,
          namespace,
          rules: [rule(tool, 'allow')],
        }).allowed,
      ).toBe(false)
    })

    test.each(['github', 'opencodex', 'browserbase', 'my.automation'])(
      'allows a granted tool in the namespace %s, which is not the host’s',
      (namespace) => {
        const tool = `${namespace.replaceAll('.', '_')}_run`
        expect(
          decideReadOnlyCall('councillor', oracle, {
            tool,
            namespace,
            rules: [rule(tool, 'allow')],
          }),
        ).toEqual({ allowed: true })
      },
    )

    test('the researcher gets no passthrough', () => {
      expect(
        decideReadOnlyCall('connections-researcher', researcher, call).allowed,
      ).toBe(false)
    })

    test('a later deny withdraws the grant', () => {
      expect(
        decideReadOnlyCall('oracle', oracle, {
          ...call,
          rules: [...granted, rule('github_search', 'deny')],
        }).allowed,
      ).toBe(false)
    })
  })
})

describe('decideReadOnlyCall beyond the base list', () => {
  const role = { webfetch: true, websearchDenied: false, grantable: true }
  const researcher = { webfetch: true, websearchDenied: true, grantable: false }
  const AFT_TOOLS = ['aft_outline', 'aft_zoom', 'aft_search', 'ast_grep_search']
  const DIRECT = { hasInfo: true, codemode: false }
  const direct = (tool: string, ...rules: PermissionRuleTriple[]) =>
    decideReadOnlyCall('councillor', role, { tool, rules, ...DIRECT }).allowed

  test.each(AFT_TOOLS)('lets a role call %s directly with no rules', (tool) => {
    for (const agent of ['councillor', 'seat-a']) {
      expect(decideReadOnlyCall(agent, role, { tool, ...DIRECT })).toEqual({
        allowed: true,
      })
    }
  })

  test('lets a role call a tool granted by its exact name, and refuses it without the grant', () => {
    expect(direct('ctx_search')).toBe(false)
    expect(direct('ctx_search', rule('ctx_search', 'allow'))).toBe(true)
  })

  test.each(['ctx_*', 'ctx_?earch', '?*', '*_*', '*', '**', '* *'])(
    'a %s allow grants no tool without a namespace',
    (pattern) => {
      expect(direct('ctx_search', rule(pattern, 'allow'))).toBe(false)
    },
  )

  test('an aft_* allow does not grant aft_safety', () => {
    expect(direct('aft_safety', rule('aft_*', 'allow'))).toBe(false)
  })

  const allow = rule('ctx_search', 'allow')
  test.each([
    ['an exact deny', [allow, rule('ctx_search', 'deny')]],
    ['a blanket deny', [allow, rule('*', 'deny')]],
    ['a pattern deny', [allow, rule('ctx_*', 'deny')]],
    [
      'a pattern deny and a pattern allow',
      [allow, rule('ctx_*', 'deny'), rule('ctx_*', 'allow')],
    ],
    ['a narrower deny', [allow, rule('ctx_search', 'deny', 'repo/*')]],
    ['an ask', [allow, rule('*', 'ask')]],
    ['a narrower ask', [allow, rule('ctx_search', 'ask', 'repo/*')]],
  ] as const)(
    'an exact allow followed by %s grants nothing',
    (_name, rules) => {
      expect(direct('ctx_search', ...rules)).toBe(false)
    },
  )

  test.each([
    ['an ask', rule('ctx_search', 'ask')],
    ['a resource-scoped allow', rule('ctx_search', 'allow', 'repo/*')],
    ['a deny', rule('ctx_search', 'deny')],
  ] as const)('%s grants nothing', (_name, only) => {
    expect(direct('ctx_search', only)).toBe(false)
  })

  test('an exact allow survives an earlier deny and a later pattern or blanket allow', () => {
    expect(direct('ctx_search', rule('*', 'deny'), allow)).toBe(true)
    expect(direct('ctx_search', allow, rule('ctx_*', 'allow'))).toBe(true)
    expect(direct('ctx_search', allow, rule('*', 'allow'))).toBe(true)
  })

  test('an exact allow survives a later allow limited to some resources', () => {
    const scoped = rule('ctx_search', 'allow', 'repo/*')
    expect(direct('ctx_search', allow, scoped)).toBe(true)
    expect(direct('ctx_search', allow, rule('ctx_*', 'allow', 'repo/*'))).toBe(
      true,
    )
  })

  test.each([
    'shell',
    'bash',
    'write',
    'edit',
    'patch',
    'apply_patch',
    'multiedit',
    'execute',
    'subagent',
    'task',
    'question',
    'todowrite',
    'todoread',
    'websearch',
    'codesearch',
    'list',
    'invalid',
    'lsp',
    'plan_enter',
    'plan_exit',
    'cd',
    'classify',
    'cancel',
    'handoff',
    'structured_output',
    'generate_image',
    'generate_video',
    'opencode_session_create',
    'automation_create',
    'machine_copy',
    'browser_tabs_open',
    'console_watch_watch',
    'systematic_task_message',
  ])('an exact allow never grants the reserved name %s', (tool) => {
    expect(direct(tool, rule(tool, 'allow'))).toBe(false)
  })

  test('a reserved prefix reserves only names that start with it', () => {
    for (const tool of ['opencodex_run', 'my_automation_run', 'machinery']) {
      expect(direct(tool, rule(tool, 'allow'))).toBe(true)
    }
  })

  test.each([
    ['no registration info', { hasInfo: false, codemode: false }],
    ['the Code Mode marker', { hasInfo: true, codemode: true }],
    ['neither fact', {}],
    ['no marker', { hasInfo: true }],
    ['a marker that is not a boolean', { hasInfo: true, codemode: 'false' }],
    ['info that is not a boolean', { hasInfo: 'yes', codemode: false }],
  ])(
    'refuses a built-in and a granted tool on a call with %s',
    (_name, facts) => {
      for (const tool of ['aft_search', 'ctx_search']) {
        expect(
          decideReadOnlyCall('councillor', role, {
            tool,
            rules: [rule('ctx_search', 'allow')],
            ...(facts as { hasInfo?: boolean; codemode?: unknown }),
          }).allowed,
        ).toBe(false)
      }
    },
  )

  test('a namespaced tool with a built-in name is an MCP tool, granted or refused as one', () => {
    const call = { tool: 'aft_search', namespace: 'aft', ...DIRECT }
    expect(decideReadOnlyCall('councillor', role, call).allowed).toBe(false)
    expect(
      decideReadOnlyCall('councillor', role, {
        ...call,
        rules: [rule('aft_*', 'allow')],
      }),
    ).toEqual({ allowed: true })
  })

  test('an exact allow grants nothing in a host namespace, for a name no list reserves', () => {
    expect(
      decideReadOnlyCall('councillor', role, {
        tool: 'host_widget',
        namespace: 'browser',
        rules: [rule('host_widget', 'allow')],
        ...DIRECT,
      }).allowed,
    ).toBe(false)
  })

  describe('a deny that names a built-in', () => {
    test('refuses that tool only', () => {
      const deny = rule('aft_search', 'deny')
      expect(direct('aft_search', deny)).toBe(false)
      expect(direct('aft_outline', deny)).toBe(true)
    })

    test('by pattern refuses all four AFT tools', () => {
      for (const tool of AFT_TOOLS) {
        expect(direct(tool, rule('aft_*', 'deny'))).toBe(
          tool.startsWith('ast_'),
        )
      }
      for (const tool of AFT_TOOLS) {
        expect(direct(tool, rule('a?t_*', 'deny'))).toBe(false)
      }
    })

    test('refuses a base tool', () => {
      expect(direct('read', rule('read', 'deny'))).toBe(false)
      expect(direct('grep', rule('read', 'deny'))).toBe(true)
    })

    test('is not a blanket deny, which removes no built-in', () => {
      for (const tool of [...READ_ONLY_BASE_TOOLS, ...AFT_TOOLS]) {
        expect(direct(tool, rule('*', 'deny')), tool).toBe(true)
        expect(direct(tool, rule('**', 'deny')), tool).toBe(true)
      }
    })

    test.each([
      ['allow', rule('aft_search', 'allow')],
      ['resource-scoped allow', rule('aft_search', 'allow', 'src/*')],
      ['pattern allow', rule('aft_*', 'allow')],
      ['ask', rule('aft_search', 'ask')],
    ] as const)('is lifted by a later %s that names it', (_name, later) => {
      expect(direct('aft_search', rule('aft_search', 'deny'), later)).toBe(true)
    })

    test('is not lifted by a later blanket allow', () => {
      expect(
        direct('aft_search', rule('aft_search', 'deny'), rule('*', 'allow')),
      ).toBe(false)
    })

    test('is not lifted by a later narrower deny', () => {
      expect(
        direct(
          'aft_search',
          rule('aft_search', 'deny'),
          rule('aft_search', 'deny', 'secret/*'),
        ),
      ).toBe(false)
    })

    test('for some resources only leaves the tool callable', () => {
      expect(direct('read', rule('read', 'deny', '*.env'))).toBe(true)
    })

    test('followed by an allow per skill leaves skill callable', () => {
      expect(
        direct(
          'skill',
          rule('skill', 'deny'),
          rule('skill', 'allow', 'ce:review'),
        ),
      ).toBe(true)
    })
  })

  describe('the researcher', () => {
    const call = (tool: string, ...rules: PermissionRuleTriple[]) =>
      decideReadOnlyCall('connections-researcher', researcher, {
        tool,
        rules,
        ...DIRECT,
      }).allowed

    test.each(AFT_TOOLS)('is refused %s', (tool) => {
      expect(call(tool)).toBe(false)
      expect(call(tool, rule(tool, 'allow'))).toBe(false)
    })

    test('gets nothing from an exact allow', () => {
      expect(call('ctx_search', rule('ctx_search', 'allow'))).toBe(false)
    })

    test('keeps a base tool its rules deny', () => {
      expect(call('read', rule('read', 'deny'))).toBe(true)
    })
  })

  describe('the refusal', () => {
    const message = (
      agent: string,
      policy: typeof role,
      call: Parameters<typeof decideReadOnlyCall>[2],
    ) => {
      const verdict = decideReadOnlyCall(agent, policy, call)
      return verdict.allowed ? '' : verdict.message
    }

    test('of the researcher reads as it did, whatever its rules and the namespace', () => {
      expect(
        message('connections-researcher', researcher, {
          tool: 'browser_run',
          namespace: 'browser',
          rules: [rule('read', 'deny')],
        }),
      ).toBe(
        'The tool "browser_run" is not available to the read-only connections-researcher agent. It may call only: read, grep, glob, skill, systematic_search, systematic_skill, webfetch.',
      )
    })

    test('of a tool in a host namespace says the namespace is reserved', () => {
      expect(
        message('councillor', role, {
          tool: 'browser_run',
          namespace: 'browser',
          rules: [rule('browser_run', 'allow')],
          ...DIRECT,
        }),
      ).toContain(
        'The "browser" namespace is reserved for the host: an MCP server with that name must be renamed to be granted.',
      )
    })

    test('names no built-in the rules deny', () => {
      const text = message('councillor', role, {
        tool: 'shell',
        rules: [
          rule('skill', 'deny'),
          rule('systematic_skill', 'deny'),
          rule('aft_*', 'deny'),
          rule('webfetch', 'deny'),
        ],
      })
      for (const denied of ['skill', 'webfetch', 'aft_outline', 'aft_search']) {
        expect(text).not.toContain(denied)
      }
      expect(text).toContain('ast_grep_search')
    })
  })
})
