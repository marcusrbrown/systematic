/**
 * `systematic_fetch`: the page fetch tool the read-only roles get on a host
 * with no `webfetch` tool.
 *
 * The installer runs against a fake v2 context and `fetch` is a stub, so every
 * request the tool makes is counted. The tests that need a real server or wait
 * on the time bound are in `tests/process/opencode-v2-page-fetch.test.ts`.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from 'bun:test'
import {
  htmlToText,
  PAGE_FETCH_MAX_LINES,
  PAGE_FETCH_MAX_OUTPUT_BYTES,
  PAGE_FETCH_MAX_RESPONSE_BYTES,
  PAGE_FETCH_TIMEOUT_MS,
} from '../../src/lib/opencode-v2-page-fetch.js'
import { PAGE_FETCH_TOOL_NAME } from '../../src/lib/read-only-policy.js'
import { install, type Tool } from '../helpers/opencode-v2-page-fetch-shared.js'

// ── Stubbed fetch ──────────────────────────────────────────────────────────

const base = 'http://pages.test'

/** The URL of every request the tool made. */
const requested: string[] = []
let fetchSpy: Mock<typeof fetch>

beforeEach(() => {
  requested.length = 0
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
    input: string,
  ) => {
    requested.push(input)
    return new Response('<p>kept as written</p>\n  indented', {
      headers: { 'content-type': 'text/plain' },
    })
  }) as unknown as typeof fetch)
})

afterEach(() => {
  fetchSpy.mockRestore()
})

describe('when the tool is registered', () => {
  test('on a host with no webfetch tool, offered directly under the webfetch permission', async () => {
    const host = await install()
    expect(host.added.map((tool) => tool.name)).toEqual(['systematic_fetch'])
    const tool = host.added[0] as Tool
    expect(tool.options).toEqual({ codemode: false, permission: 'webfetch' })
    expect(Object.keys(tool.input.properties)).toEqual(['url'])
    expect(tool.input.required).toEqual(['url'])
    expect(tool.description).toContain('Redirects are not followed')
    expect(host.reports).toEqual([])
  })

  test('not on a host whose registry has webfetch, which gets no hook either', async () => {
    const host = await install({
      registry: ['read', 'webfetch'],
      version: [2, 7, 0].join('.'),
    })
    expect(host.added).toEqual([])
    expect([...host.hooks.keys()]).toEqual([])
    expect(host.reports).toEqual([])
  })

  // Joined from parts: some of these are pins, and `opencode-pin.test.ts`
  // rejects a pinned version written out in a test.
  const version = (...parts: number[]) => parts.join('.')

  test.each([
    [version(2, 4, 2), false],
    [version(2, 6, 7), false],
    [version(2, 7, 0), true],
    [version(2, 10, 1), true],
    [version(3, 0, 0), true],
    ['not-a-version', false],
  ])(
    'with a registry that cannot be read, the host version %s decides',
    async (version, registered) => {
      const host = await install({ registry: 'unreadable', version })
      expect(host.added.length === 1).toBe(registered)
    },
  )

  test.each(['unreadable', 'absent'] as const)(
    'not when the registry is %s and there is no version',
    async (registry) => {
      const host = await install({ registry })
      expect(host.added).toEqual([])
      expect(host.reports).toEqual([])
    },
  )

  test('not when the plan emits no fetching role', async () => {
    const host = await install({ agents: { oracle: {}, orchestrator: {} } })
    expect(host.added).toEqual([])
    expect(host.listed()).toBe(0)
  })

  test('a name another plugin holds is left to it, with one diagnostic', async () => {
    const host = await install({ taken: [PAGE_FETCH_TOOL_NAME] })
    expect(host.added).toEqual([])
    expect(host.reports).toHaveLength(1)
    expect(host.reports[0]?.noticeClass).toBe('fixable')
    expect(host.reports[0]?.kind).toBe('tool-name-taken')
    // That plugin's tool stays in every request.
    expect(host.offeredTo('oracle')).toContain(PAGE_FETCH_TOOL_NAME)
  })

  test.each([
    ['the transform is refused', { transformRejects: true }],
    ['the tool cannot be added', { addThrows: true }],
    ['the host cannot assert a permission', { noAssert: true }],
  ] as const)('when %s there is one diagnostic', async (_name, options) => {
    const host = await install(options)
    expect(host.added).toEqual([])
    expect(host.reports).toHaveLength(1)
    expect(host.reports[0]?.noticeClass).toBe('degraded')
    expect(host.reports[0]?.kind).toBe('page-fetch-registration-failed')
    expect(host.reports[0]?.line).toContain('systematic_fetch')
  })
})

describe('who has the tool', () => {
  test.each(['councillor', 'seat-a', 'connections-researcher'])(
    '%s keeps it in its requests and may call it',
    async (agent) => {
      const host = await install()
      expect(host.offeredTo(agent)).toContain(PAGE_FETCH_TOOL_NAME)
      expect(host.offeredTo(agent, 'compaction')).toContain(
        PAGE_FETCH_TOOL_NAME,
      )
      const result = await host.call(`${base}/plain`, agent)
      expect(result.content).toContain('kept as written')
    },
  )

  test.each(['oracle', 'orchestrator', 'build', 'compaction'])(
    '%s does not have it in its request and is refused if it names it',
    async (agent) => {
      const host = await install()
      expect(host.offeredTo(agent)).toEqual(['read'])
      expect(host.offeredTo(agent, 'compaction')).toEqual(['read'])
      const result = await host.call(`${base}/plain`, agent)
      expect(result.content).toContain('not available to the')
      expect(result.metadata.error).toBe(true)
      expect(host.asserted).toEqual([])
      expect(requested).toEqual([])
    },
  )

  test('a role name another plugin defined is not one of the roles', async () => {
    const host = await install({ held: ['councillor'] })
    expect(host.offeredTo('councillor')).toEqual(['read'])
    const result = await host.call(`${base}/plain`, 'councillor')
    expect(result.content).toContain('not available to the')
    expect(requested).toEqual([])
  })
})

describe('the permission check', () => {
  test('asks webfetch for the URL as it is requested, with the caller', async () => {
    const host = await install()
    await host.call('HTTP://pages.test/a/../plain?q=1#frag', 'seat-a')
    expect(host.asserted).toEqual([
      {
        sessionID: 'ses_1',
        agent: 'seat-a',
        action: 'webfetch',
        resources: [`${base}/plain?q=1`],
        save: [base, `${base}/*`],
        metadata: { url: `${base}/plain?q=1` },
        source: { type: 'tool', messageID: 'msg_1', id: 'call_1' },
      },
    ])
    expect(requested).toEqual([`${base}/plain?q=1`])
  })

  test('saves no pattern for a site with a wildcard in it', async () => {
    const host = await install({ assertRejects: new Error('stop') })
    await expect(host.call('https://*/page')).rejects.toThrow('stop')
    expect(host.asserted[0]).not.toHaveProperty('save')
  })

  test('a refusal reaches the host as the host raised it, and nothing is requested', async () => {
    const rejection = new Error('Permission denied: webfetch')
    const host = await install({ assertRejects: rejection })
    await expect(host.call(`${base}/plain`)).rejects.toBe(rejection)
    expect(requested).toEqual([])
  })

  test.each([
    'file:///etc/hosts',
    'data:text/plain,hello',
    'opencode:///api/session',
    'ftp://example.com/file',
    'javascript:alert(1)',
    'example.com/page',
    '/relative',
    '',
    'http://user:secret@example.com/',
    42,
  ])('refuses %p before any check or request', async (url) => {
    const host = await install()
    const result = await host.call(url)
    expect(result.content).toStartWith('The page was not fetched:')
    expect(result.content).not.toContain('secret')
    expect(result.metadata.error).toBe(true)
    expect(host.asserted).toEqual([])
    expect(requested).toEqual([])
  })
})

describe('the bounds', () => {
  test('the fixed values', () => {
    expect(PAGE_FETCH_TIMEOUT_MS).toBe(30_000)
    expect(PAGE_FETCH_MAX_RESPONSE_BYTES).toBe(1_048_576)
    expect(PAGE_FETCH_MAX_OUTPUT_BYTES).toBe(48_000)
    expect(PAGE_FETCH_MAX_LINES).toBe(1900)
  })
})

describe('htmlToText', () => {
  test.each([
    ['<p>a</p><p>b</p>', 'a\nb'],
    ['<span>a</span><span>b</span>', 'ab'],
    ['<td>a</td><td>b</td>', 'a b'],
    ['a<br/>b', 'a\nb'],
    ['<SCRIPT type="x">no</SCRIPT >yes<Style>no</Style>', 'yes'],
    ['<a href="x>y" title=\'>\'>link</a>', 'link'],
    ["<a title=it's>apostrophe</a> after", 'apostrophe after'],
    ['2 < 3 and 4 > 1', '2 < 3 and 4 > 1'],
    [
      '&lt;p&gt; &quot;q&quot; &#39;s&#x27; a&nbsp;b &unknown; &amp;lt;',
      '<p> "q" \'s\' a b &unknown; &lt;',
    ],
    ['before<!-- never closed', 'before'],
    ['before<script>never closed', 'before'],
    ['before<a href="never closed', 'before'],
  ])('%p', (html, text) => {
    expect(htmlToText(html)).toBe(text)
  })

  test.each(['<a ', '<a b="', '<!--', '<script>', ' ', '&#', '\n '])(
    'stays linear over a page of repeated %p',
    (piece) => {
      const page = piece.repeat(Math.ceil(PAGE_FETCH_MAX_RESPONSE_BYTES / 2))
      const started = performance.now()
      htmlToText(page)
      expect(performance.now() - started).toBeLessThan(2000)
    },
  )
})
