/**
 * `systematic_fetch` against local servers, so every request it makes is
 * counted, and against the real clock for its time bound. The tests that need
 * neither are in `tests/unit/opencode-v2-page-fetch.test.ts`.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import { fetchPage } from '../../src/lib/opencode-v2-page-fetch.js'
import { install } from '../helpers/opencode-v2-page-fetch-shared.js'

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
  // Announces more than it sends, then closes, late enough that what it sent
  // has reached the client first.
  halfServer = Bun.listen({
    port: 0,
    hostname: '127.0.0.1',
    socket: {
      data(socket) {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 1000\r\n\r\nshort',
        )
        setTimeout(() => socket.end(), 50)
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

  test('/never ends at the time bound', async () => {
    const result = await fetchPage(new URL(`${base}/never`), { timeoutMs: 200 })
    expect(result.content).toBe(
      'The page was not fetched: no complete answer within 0.2 seconds.',
    )
    expect(result.metadata.error).toBe(true)
  })

  test('/stall ends at the time bound with what had arrived', async () => {
    const result = await fetchPage(new URL(`${base}/stall`), { timeoutMs: 200 })
    expect(result.content).toEndWith(
      '\n\npartial\n\n[Content cut: only the start of the page is shown.]',
    )
    expect(result.metadata.truncated).toBe(true)
  })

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
  test('a connection that closes mid-response keeps what had arrived', async () => {
    const result = await (await install()).call(halfUrl)
    expect(result.content).toEndWith(
      '\n\nshort\n\n[Content cut: only the start of the page is shown.]',
    )
    expect(result.metadata.truncated).toBe(true)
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
