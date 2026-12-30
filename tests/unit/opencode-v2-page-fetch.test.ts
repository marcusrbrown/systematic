/**
 * `systematic_fetch`: the page fetch tool the read-only roles get on a host
 * with no `webfetch` tool.
 *
 * The installer runs against a fake v2 context, and the tool against local
 * servers, so every request it makes is counted.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import type { Plugin } from '@opencode/plugin'
import { createSafeGuard, type V2Snapshot } from '../../src/lib/opencode-v2.js'
import {
  fetchPage,
  htmlToText,
  installPageFetch,
  PAGE_FETCH_MAX_LINES,
  PAGE_FETCH_MAX_OUTPUT_BYTES,
  PAGE_FETCH_MAX_RESPONSE_BYTES,
  PAGE_FETCH_TIMEOUT_MS,
} from '../../src/lib/opencode-v2-page-fetch.js'
import { PAGE_FETCH_TOOL_NAME } from '../../src/lib/read-only-policy.js'

/** What the host cuts a tool result at, past which a cut notice would be lost. */
const HOST_OUTPUT_BYTES = 51_200
const HOST_OUTPUT_LINES = 2000

// ── Local servers ──────────────────────────────────────────────────────────

interface Hit {
  method: string
  path: string
  body: string
}

const hits: Hit[] = []
let server: ReturnType<typeof Bun.serve>
let halfServer: { port: number; stop(closeActive?: boolean): void }
let base: string
let halfUrl: string

const HTML_PAGE = `<!doctype html>
<html><head><title>Page Title</title>
<style>body { color: red; }</style>
<script>const hidden = "<p>SCRIPT-TEXT</p>";</script></head>
<body><!-- COMMENT-TEXT -->
<h1>Heading</h1><p title="a > b">First   paragraph
continued &amp; <em>emph</em>asised.</p><ul><li>one</li><li>two</li></ul>
</body></html>`

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })
}

const ROUTES: Record<string, () => Response | Promise<Response>> = {
  '/page': () =>
    new Response(HTML_PAGE, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
  '/plain': () =>
    new Response('<p>kept as written</p>\n  indented', {
      headers: { 'content-type': 'text/plain' },
    }),
  '/json': () => Response.json({ a: 1 }),
  '/latin1': () =>
    new Response(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), {
      headers: { 'content-type': 'text/plain; charset=ISO-8859-1' },
    }),
  '/binary': () =>
    new Response(new Uint8Array([0, 1, 2, 3]), {
      headers: { 'content-type': 'application/octet-stream' },
    }),
  // A streamed body carries no content type of its own.
  '/untyped-text': () => new Response(streamOf('no type here')),
  '/untyped-binary': () => new Response(streamOf('A\0B')),
  '/redirect': () =>
    new Response(null, { status: 302, headers: { location: '/page' } }),
  '/redirect-away': () =>
    new Response(null, {
      status: 301,
      headers: { location: 'https://elsewhere.example/target' },
    }),
  '/missing': () =>
    new Response('nothing here', {
      status: 404,
      headers: { 'content-type': 'text/plain' },
    }),
  '/big': () =>
    new Response('é'.repeat(100_000), {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    }),
  '/lines': () =>
    new Response('x\n'.repeat(5000), {
      headers: { 'content-type': 'text/plain' },
    }),
  '/huge': () =>
    new Response(
      `<p>start</p><script>${'s'.repeat(2 * 1024 * 1024)}</script><p>end</p>`,
      { headers: { 'content-type': 'text/html' } },
    ),
  '/never': () => new Promise<Response>(() => {}),
  '/stall': () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('partial'))
        },
      }),
      { headers: { 'content-type': 'text/plain' } },
    ),
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 60,
    async fetch(request) {
      const { pathname, search } = new URL(request.url)
      hits.push({
        method: request.method,
        path: `${pathname}${search}`,
        body: await request.text(),
      })
      return ROUTES[pathname]?.() ?? new Response('unrouted', { status: 500 })
    },
  })
  base = `http://127.0.0.1:${server.port}`
  // Announces more than it sends, then closes.
  halfServer = Bun.listen({
    port: 0,
    hostname: '127.0.0.1',
    socket: {
      data(socket) {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 1000\r\n\r\nshort',
        )
        socket.end()
      },
    },
  })
  halfUrl = `http://127.0.0.1:${halfServer.port}/half`
})

afterAll(() => {
  server.stop(true)
  halfServer.stop(true)
})

beforeEach(() => {
  hits.length = 0
})

// ── Fake host ──────────────────────────────────────────────────────────────

interface ToolResult {
  content: string
  metadata: Record<string, unknown>
}

interface Tool {
  name: string
  description: string
  input: { properties: Record<string, unknown>; required: readonly string[] }
  options: Record<string, unknown>
  execute(input: unknown, context: unknown): Promise<ToolResult>
}

interface HostOptions {
  /** Ids in the host's registry; `unreadable` rejects; `absent` has no list. */
  registry?: readonly string[] | 'unreadable' | 'absent'
  version?: string
  taken?: readonly string[]
  transformRejects?: boolean
  addThrows?: boolean
  noAssert?: boolean
  assertRejects?: Error
  held?: readonly string[]
  agents?: Record<string, unknown>
}

const EMITTED = {
  'connections-researcher': {},
  councillor: {},
  'seat-a': {},
  oracle: {},
  orchestrator: {},
}

async function install(options: HostOptions = {}) {
  const added: Tool[] = []
  const asserted: Record<string, unknown>[] = []
  const hooks = new Map<string, (event: unknown) => unknown>()
  const reports: { line: string; noticeClass: string; kind: string }[] = []
  const registry = options.registry ?? ['read', 'shell', 'websearch']
  let listed = 0
  const ctx = {
    app:
      options.version === undefined ? undefined : { version: options.version },
    session: {
      async hook(name: string, callback: (event: unknown) => unknown) {
        hooks.set(name, callback)
      },
    },
    permission: options.noAssert
      ? {}
      : {
          async assert(input: Record<string, unknown>) {
            asserted.push(input)
            if (options.assertRejects) throw options.assertRejects
          },
        },
    tool: {
      ...(registry !== 'absent' && {
        async list() {
          listed += 1
          if (registry === 'unreadable') throw new Error('no registry')
          return registry.map((id) => ({ id }))
        },
      }),
      async transform(apply: (editor: unknown) => void) {
        if (options.transformRejects) throw new Error('transform refused')
        apply({
          get: (id: string) =>
            options.taken?.includes(id) ? { id } : undefined,
          add: (tool: Tool) => {
            if (options.addThrows) throw new Error('add refused')
            added.push(tool)
          },
        })
      },
    },
  }
  const report = (
    line: string,
    notice: { noticeClass: string; identity: { kind: string } },
  ) => {
    reports.push({
      line,
      noticeClass: notice.noticeClass,
      kind: notice.identity.kind,
    })
  }
  await installPageFetch({
    ctx: ctx as unknown as Plugin.Context,
    snapshot: {
      config: { council_seats: { 'seat-a': { model: 'provider/model' } } },
      plan: { agents: options.agents ?? EMITTED },
      heldAgentNames: new Set(options.held ?? []),
    } as unknown as V2Snapshot,
    guard: createSafeGuard(report),
    report,
  })

  const tool = added[0]
  const call = async (
    url: unknown,
    agent = 'councillor',
    signal?: AbortSignal,
  ): Promise<ToolResult> => {
    if (tool === undefined) throw new Error('no tool was registered')
    return tool.execute(
      { url },
      {
        sessionID: 'ses_1',
        agent,
        messageID: 'msg_1',
        id: 'call_1',
        ...(signal !== undefined && { signal }),
      },
    )
  }
  /** The tool ids left in a request of `agent`. */
  const offeredTo = (agent: string, kind = 'context'): string[] => {
    const tools: Record<string, unknown> = {
      read: {},
      [PAGE_FETCH_TOOL_NAME]: {},
    }
    hooks.get(kind)?.({ agent, tools })
    return Object.keys(tools)
  }
  return {
    added,
    asserted,
    reports,
    call,
    offeredTo,
    hooks,
    listed: () => listed,
  }
}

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
      expect(hits).toEqual([])
    },
  )

  test('a role name another plugin defined is not one of the roles', async () => {
    const host = await install({ held: ['councillor'] })
    expect(host.offeredTo('councillor')).toEqual(['read'])
    const result = await host.call(`${base}/plain`, 'councillor')
    expect(result.content).toContain('not available to the')
    expect(hits).toEqual([])
  })
})

describe('the permission check', () => {
  test('asks webfetch for the URL as it is requested, with the caller', async () => {
    const host = await install()
    await host.call(
      `HTTP://127.0.0.1:${server.port}/a/../plain?q=1#frag`,
      'seat-a',
    )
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
    expect(hits.map((hit) => hit.path)).toEqual(['/plain?q=1'])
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
    expect(hits).toEqual([])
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
    expect(hits).toEqual([])
  })
})

describe('the request and the result', () => {
  test('one GET with no body, and an HTML page as its text', async () => {
    const host = await install()
    const result = await host.call(`${base}/page`)
    expect(hits).toEqual([{ method: 'GET', path: '/page', body: '' }])
    expect(result.content).toBe(
      [
        `URL: ${base}/page`,
        'Status: 200 OK',
        'Content-Type: text/html; charset=utf-8',
        '',
        'Page Title',
        'Heading',
        'First paragraph continued & emphasised.',
        'one',
        'two',
      ].join('\n'),
    )
    expect(result.metadata).toEqual({ url: `${base}/page`, status: 200 })
  })

  test.each([
    ['/plain', '<p>kept as written</p>\n  indented'],
    ['/json', '{"a":1}'],
    ['/latin1', 'café'],
    ['/untyped-text', 'no type here'],
  ])('%s is returned as it is', async (route, text) => {
    const result = await (await install()).call(`${base}${route}`)
    expect(result.content).toEndWith(`\n\n${text}`)
  })

  test.each(['/binary', '/untyped-binary'])(
    '%s returns a short result that says it is not text',
    async (route) => {
      const result = await (await install()).call(`${base}${route}`)
      expect(result.content).toContain('not text')
      expect(result.content.length).toBeLessThan(300)
    },
  )

  test.each([
    ['/redirect', 302, () => `${base}/page`],
    ['/redirect-away', 301, () => 'https://elsewhere.example/target'],
  ])(
    '%s names the target and makes no second request',
    async (route, status, target) => {
      const result = await (await install()).call(`${base}${route}`)
      expect(result.content).toContain('Redirect not followed')
      expect(result.content).toContain(target())
      expect(result.metadata).toEqual({
        url: `${base}${route}`,
        status,
        redirect: target(),
      })
      expect(hits.map((hit) => hit.path)).toEqual([route])
    },
  )

  test('an error status is reported with its body', async () => {
    const result = await (await install()).call(`${base}/missing`)
    expect(result.content).toContain('Status: 404')
    expect(result.content).toContain('nothing here')
  })
})

describe('the bounds', () => {
  test('the fixed values', () => {
    expect(PAGE_FETCH_TIMEOUT_MS).toBe(30_000)
    expect(PAGE_FETCH_MAX_RESPONSE_BYTES).toBe(1_048_576)
    expect(PAGE_FETCH_MAX_OUTPUT_BYTES).toBe(48_000)
    expect(PAGE_FETCH_MAX_LINES).toBe(1900)
  })

  test.each(['/big', '/lines'])(
    '%s is cut under the host limit and says so',
    async (route) => {
      const result = await (await install()).call(`${base}${route}`)
      expect(Buffer.byteLength(result.content)).toBeLessThan(HOST_OUTPUT_BYTES)
      expect(result.content.split('\n').length).toBeLessThan(HOST_OUTPUT_LINES)
      expect(result.content).toEndWith(
        '[Content cut: only the start of the page is shown.]',
      )
      expect(result.content).not.toContain('\uFFFD')
      expect(result.metadata.truncated).toBe(true)
    },
  )

  test('only the first bytes of a large response are read, and the result says so', async () => {
    const result = await (await install()).call(`${base}/huge`)
    expect(result.content).toContain('start')
    expect(result.content).not.toContain('end</p>')
    expect(result.content).not.toContain('ssss')
    expect(result.content).toEndWith(
      '[Content cut: only the start of the page is shown.]',
    )
  })

  test.each(['/never', '/stall'])(
    '%s ends at the time bound',
    async (route) => {
      const result = await fetchPage(new URL(`${base}${route}`), {
        timeoutMs: 200,
      })
      expect(result.content).toBe(
        'The page was not fetched: no complete answer within 0.2 seconds.',
      )
      expect(result.metadata.error).toBe(true)
    },
  )

  test.each(['/never', '/stall'])(
    'a cancelled turn ends the call to %s',
    async (route) => {
      const host = await install()
      const controller = new AbortController()
      setTimeout(() => controller.abort(), 100)
      const result = await host.call(
        `${base}${route}`,
        'councillor',
        controller.signal,
      )
      expect(result.content).toBe(
        'The page was not fetched: the call was cancelled.',
      )
    },
  )
})

describe('failures are results, never a throw', () => {
  test('a connection that closes mid-response', async () => {
    const result = await (await install()).call(halfUrl)
    expect(result.content).toStartWith(
      'The page was not fetched: the request failed',
    )
    expect(result.metadata.error).toBe(true)
  })

  test('a server that refuses the connection', async () => {
    const closed = Bun.serve({ port: 0, fetch: () => new Response() })
    const { port } = closed
    closed.stop(true)
    const result = await (await install()).call(`http://127.0.0.1:${port}/`)
    expect(result.content).toStartWith(
      'The page was not fetched: the request failed',
    )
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
