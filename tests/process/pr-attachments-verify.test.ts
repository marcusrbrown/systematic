import { afterEach, describe, expect, it } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { pathToFileURL } from 'node:url'
import {
  CANARY,
  SCRIPT_PATH,
  SHA,
  type Stub,
  type UrlResult,
  type VerifyReport,
} from '../helpers/pr-attachments-verify-shared.js'

describe('verify: command line', () => {
  function cli(input: unknown) {
    const result = spawnSync('node', [SCRIPT_PATH, 'verify'], {
      input: JSON.stringify(input),
      encoding: 'utf8',
    })
    return {
      status: result.status,
      stderr: result.stderr,
      report: JSON.parse(result.stdout) as VerifyReport,
    }
  }

  it('exits 2 on an empty URL list', () => {
    const { status, report, stderr } = cli({ urls: [] })

    expect(status).toBe(2)
    expect(report).toMatchObject({
      operation: 'verify',
      result: 'usage-error',
      error: 'empty-urls',
    })
    expect(stderr).toBe('')
  })

  it('exits 2 on a blob URL without any network access', () => {
    const { status, report } = cli({
      urls: [
        `https://github.com/octo/repo/blob/${SHA}/docs/evidence/demo/a.png?raw=true`,
      ],
    })

    expect(status).toBe(2)
    expect(report.error).toBe('blob-url')
  })

  it('names verify in the usage line', () => {
    const { report } = cli({ urls: [] })

    expect(report.usage).toContain('verify')
  })
})

const stubs: Stub[] = []

async function startServer(
  handler: (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    hit: number,
  ) => void,
): Promise<Stub> {
  const hits = new Map<string, number>()
  const server = http.createServer((request, response) => {
    const key = request.url ?? ''
    const hit = (hits.get(key) ?? 0) + 1
    hits.set(key, hit)
    handler(request, response, hit)
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  const stub: Stub = {
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
  stubs.push(stub)
  return stub
}

afterEach(async () => {
  while (stubs.length > 0) {
    await stubs.pop()?.close()
  }
})

// Runs `verifyUrls` in a real node process. Backoff sleeps are recorded and
// skipped (virtual time), so the only thing that is real is the socket.
const NODE_HARNESS = `
const helper = await import(process.env.HELPER_URL)
const config = JSON.parse(process.env.CASE)
let virtual = 0
const sleeps = []
const done = await helper.verifyUrls(config.urls, {
  sleep: async (ms) => { sleeps.push(ms); virtual += ms },
  now: () => virtual + performance.now(),
  random: () => 0.5,
  isAllowedTarget: (target) => target.origin === config.origin,
  requestTimeoutMs: config.requestTimeoutMs ?? 5000,
})
process.stdout.write(JSON.stringify({ ...done, sleeps }))
`

interface NodeRun {
  readonly results: UrlResult[]
  readonly sleeps: number[]
  readonly stdout: string
}

function runInNode(config: {
  urls: string[]
  origin: string
  requestTimeoutMs?: number
}): Promise<NodeRun> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['--input-type=module', '-e', NODE_HARNESS], {
      env: {
        PATH: process.env.PATH ?? '',
        HELPER_URL: pathToFileURL(SCRIPT_PATH).href,
        CASE: JSON.stringify(config),
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`harness exited ${code}: ${stderr}`))
        return
      }
      resolve({ ...(JSON.parse(stdout) as NodeRun), stdout })
    })
  })
}

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function sendImage(response: http.ServerResponse) {
  response.writeHead(200, { 'content-type': 'image/png' })
  response.end(PNG_HEAD)
}

describe('verify: real HTTP server under node', () => {
  it('passes a 200 image/png', async () => {
    const server = await startServer((_request, response) =>
      sendImage(response),
    )

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
    })

    expect(run.results[0]).toMatchObject({
      status: 'ok',
      http_status: 200,
      attempts: 1,
    })
    expect(server.hits.get('/a.png')).toBe(1)
  })

  it('passes a 404 that becomes a 200 on the schedule', async () => {
    const server = await startServer((_request, response, hit) => {
      if (hit < 3) {
        response.writeHead(404, { 'content-type': 'text/plain' })
        response.end(CANARY)
        return
      }
      sendImage(response)
    })

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
    })

    expect(run.results[0]?.status).toBe('ok')
    expect(run.results[0]?.attempts).toBe(3)
    expect(run.sleeps).toEqual([2000, 4000])
    expect(run.stdout).not.toContain(CANARY)
  })

  it('fails a 200 text/html and does not echo the page', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end(`<html>${CANARY}</html>`)
    })

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
    })

    expect(run.results[0]).toMatchObject({
      status: 'not-an-image',
      attempts: 1,
      retryable: false,
    })
    expect(server.hits.get('/a.png')).toBe(1)
    expect(run.stdout).not.toContain(CANARY)
  })

  it('follows a redirect chain that ends in an image', async () => {
    const server = await startServer((request, response) => {
      if (request.url === '/a.png') {
        response.writeHead(302, { location: '/b.png' })
        response.end()
        return
      }
      if (request.url === '/b.png') {
        response.writeHead(301, { location: `${server.origin}/c.png` })
        response.end()
        return
      }
      sendImage(response)
    })

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
    })

    expect(run.results[0]?.status).toBe('ok')
    expect(server.hits.get('/c.png')).toBe(1)
  })

  it('does not request a redirect target on another origin', async () => {
    const elsewhere = await startServer((_request, response) =>
      sendImage(response),
    )
    const server = await startServer((_request, response) => {
      response.writeHead(302, { location: `${elsewhere.origin}/a.png` })
      response.end()
    })

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
    })

    expect(run.results[0]?.status).toBe('redirect-off-host')
    expect(elsewhere.hits.size).toBe(0)
  })

  it('stops a redirect loop after 6 requests', async () => {
    const server = await startServer((request, response) => {
      response.writeHead(302, {
        location: request.url === '/a.png' ? '/b.png' : '/a.png',
      })
      response.end()
    })

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
    })

    expect(run.results[0]?.status).toBe('too-many-redirects')
    const total = [...server.hits.values()].reduce((sum, hit) => sum + hit, 0)
    expect(total).toBe(6)
  })

  it('times out a server that never answers and drops the connection', async () => {
    let closed: () => void = () => undefined
    const dropped = new Promise<void>((resolve) => {
      closed = resolve
    })
    const server = await startServer((request) => {
      request.socket.on('close', closed)
    })

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
      requestTimeoutMs: 100,
    })
    await dropped

    expect(run.results[0]?.status).toBe('timeout')
    expect(run.results[0]?.retryable).toBe(true)
  })

  it('stops reading an endless image body after the headers', async () => {
    let written = 0
    let closed: () => void = () => undefined
    const dropped = new Promise<void>((resolve) => {
      closed = resolve
    })
    const server = await startServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'image/png' })
      const chunk = Buffer.alloc(64 * 1024, 0x41)
      const pump = () => {
        while (!response.destroyed && response.write(chunk)) {
          written += chunk.length
        }
        if (!response.destroyed) {
          response.once('drain', pump)
        }
      }
      response.on('close', closed)
      pump()
    })

    const run = await runInNode({
      urls: [`${server.origin}/a.png`],
      origin: server.origin,
    })
    await dropped

    expect(run.results[0]?.status).toBe('ok')
    expect(written).toBeLessThan(64 * 1024 * 1024)
  })
})
