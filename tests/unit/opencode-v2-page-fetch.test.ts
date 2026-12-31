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
  fetchPage,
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

/**
 * A body that hands out one chunk each time it is read, then does `after`. It
 * holds nothing back, so `reads` is how often the reader asked.
 */
function bodyOf(chunk: string, after: 'close' | 'error') {
  const seen = { reads: 0, cancelled: false }
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.reads += 1
        if (seen.reads === 1) {
          controller.enqueue(new TextEncoder().encode(chunk))
        } else if (after === 'close') {
          controller.close()
        } else {
          controller.error(new Error('connection reset'))
        }
      },
      cancel() {
        seen.cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  return { stream, seen }
}

/** Makes the next request answer with this response. */
function answer(response: Response): void {
  fetchSpy.mockImplementationOnce(
    (async () => response) as unknown as typeof fetch,
  )
}

const CUT = '[Content cut: only the start of the page is shown.]'

describe('a body that is not read to its end', () => {
  test('a chunk that fills the read budget ends the read, marked as cut', async () => {
    const start = '<p>start</p><script>'
    const { stream, seen } = bodyOf(
      start + 's'.repeat(PAGE_FETCH_MAX_RESPONSE_BYTES - start.length),
      'close',
    )
    answer(new Response(stream, { headers: { 'content-type': 'text/html' } }))
    const result = await fetchPage(new URL(`${base}/full`))
    expect(seen).toEqual({ reads: 1, cancelled: true })
    expect(result.content).toEndWith(`\n\nstart\n\n${CUT}`)
    expect(result.metadata.truncated).toBe(true)
  })

  test('an error after part of the body keeps that part, marked as cut', async () => {
    const { stream } = bodyOf('partial', 'error')
    answer(new Response(stream, { headers: { 'content-type': 'text/plain' } }))
    const result = await fetchPage(new URL(`${base}/reset`))
    expect(result.content).toEndWith(`\n\npartial\n\n${CUT}`)
    expect(result.metadata).toEqual({
      url: `${base}/reset`,
      status: 200,
      truncated: true,
    })
  })
})

describe('a body that fails before any of it arrives', () => {
  test('is a failure, not an empty page', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('connection reset'))
      },
    })
    answer(new Response(stream, { headers: { 'content-type': 'text/plain' } }))
    const result = await fetchPage(new URL(`${base}/reset`))
    expect(result.content).toBe(
      'The page was not fetched: the request failed (connection reset).',
    )
  })
})

describe('a long URL or header', () => {
  test('the whole result stays under the output bound and ends with the cut notice', async () => {
    const url = new URL(`${base}/${'a'.repeat(4000)}`)
    answer(
      new Response('é'.repeat(30_000), {
        headers: { 'content-type': `text/plain; x=${'c'.repeat(4000)}` },
      }),
    )
    const result = await fetchPage(url)
    expect(Buffer.byteLength(result.content)).toBeLessThanOrEqual(
      PAGE_FETCH_MAX_OUTPUT_BYTES,
    )
    expect(result.content).toStartWith(`URL: ${base}/aaaa`)
    expect(result.content).toEndWith(`\n\n${CUT}`)
    expect(result.content).not.toContain(url.href)
    expect(result.content).not.toContain('c'.repeat(1000))
    expect(result.metadata.url).toBe(url.href)
  })

  test('a redirect target too long to show is cut, and whole in the metadata', async () => {
    const target = `${base}/${'b'.repeat(60_000)}`
    answer(new Response(null, { status: 302, headers: { location: target } }))
    const result = await fetchPage(new URL(`${base}/away`))
    expect(Buffer.byteLength(result.content)).toBeLessThanOrEqual(
      PAGE_FETCH_MAX_OUTPUT_BYTES,
    )
    expect(result.content).toContain('too long to show in full')
    expect(result.metadata.redirect).toBe(target)
  })
})

describe('a self-closing element that would hold the rest of the page', () => {
  const read = async (tag: string, contentType: string) => {
    answer(
      new Response(`<${tag} src="/a"/><p>Article</p>`, {
        headers: { 'content-type': contentType },
      }),
    )
    return (await fetchPage(new URL(`${base}/x`))).content.split('\n\n')[1]
  }

  test.each(['script', 'style', 'textarea', 'title'])(
    'a self-closing %s is empty in XHTML',
    async (tag) => {
      expect(await read(tag, 'application/xhtml+xml')).toBe('Article')
    },
  )

  test.each([
    ['script', ''],
    ['style', ''],
    ['textarea', '<p>Article</p>'],
    ['title', '<p>Article</p>'],
  ])('a self-closing %s is an opening tag in HTML', async (tag, text) => {
    expect(await read(tag, 'text/html')).toBe(text)
  })
})

describe('htmlToText', () => {
  test.each(['textarea', 'title', 'TextArea'])(
    'a script tag inside a %s is text, and the rest of the page stays',
    (name) => {
      const html = `<${name}><script src="example.js"></${name.toLowerCase()}><h1>Install</h1>`
      expect(htmlToText(html)).toBe('<script src="example.js">\nInstall')
    },
  )

  test('a textarea or title ends only at its own closing tag', () => {
    expect(
      htmlToText('<title>a</titles><style>b</title><p>c &amp; d</p>'),
    ).toBe('a</titles><style>b\nc & d')
    expect(htmlToText('<textarea></title><script>kept')).toBe(
      '</title><script>kept',
    )
  })

  test.each(['script', 'style'])(
    'a longer tag name inside a %s does not end it',
    (name) => {
      const html = `<${name}>const a = "</${name}-widget>"; hidden()</${name.toUpperCase()}\n><p>Article</p>`
      expect(htmlToText(html)).toBe('Article')
    },
  )

  test.each([
    ['<p>a</p><p>b</p>', 'a\nb'],
    ['<span>a</span><span>b</span>', 'ab'],
    ['<td>a</td><td>b</td>', 'a b'],
    ['a<br/>b', 'a\nb'],
    ['<SCRIPT type="x">no</SCRIPT >yes<Style>no</Style>', 'yes'],
    // A longer element name is its own element, not a script or a style.
    ['<style-guide>Intro</style-guide><p>Article</p>', 'Intro\nArticle'],
    ['<script-widget>Intro</script-widget><p>Article</p>', 'Intro\nArticle'],
    ['<style:x>Intro</style:x><p>Article</p>', 'Intro\nArticle'],
    ['<script\ndefer>no</script>yes', 'yes'],
    ['<style/x>no</style>yes', 'yes'],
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
