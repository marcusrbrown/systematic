// A minimal MCP server over stdio for the host tests: it answers the
// handshake with an `instructions` text and offers one tool. The host renders
// that text in an `<mcp_instructions>` block, so a request that carries the
// text shows the host's MCP guidance reached it. Messages are one JSON object
// per line.
//
// Run as `bun mcp-instructions-server.ts [call-log]`. With a path, each tool
// call it receives appends a line to that file.

import { appendFileSync } from 'node:fs'

export const MCP_FIXTURE_SERVER = 'sketchprobe'
export const MCP_FIXTURE_INSTRUCTIONS =
  'MCP-FIXTURE-INSTRUCTIONS-MARKER: call the probe tool to check the server.'

interface Message {
  id?: number | string
  method?: string
  params?: { protocolVersion?: string }
}

function reply(message: Message): Record<string, unknown> | undefined {
  switch (message.method) {
    case 'initialize':
      return {
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: MCP_FIXTURE_SERVER, version: '1.0.0' },
        instructions: MCP_FIXTURE_INSTRUCTIONS,
      }
    case 'tools/list':
      return {
        tools: [
          {
            name: 'probe',
            description: 'Returns ok.',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      }
    case 'tools/call':
      if (process.argv[2] !== undefined) {
        appendFileSync(process.argv[2], 'call\n')
      }
      return { content: [{ type: 'text', text: 'ok' }] }
    case 'ping':
      return {}
    default:
      return undefined
  }
}

function serve(line: string): void {
  if (line.trim() === '') return
  const message = JSON.parse(line) as Message
  // A notification has no id and takes no answer.
  if (message.id === undefined) return
  const result = reply(message)
  const body =
    result === undefined
      ? { error: { code: -32601, message: 'Method not found' } }
      : { result }
  process.stdout.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...body })}\n`,
  )
}

if (import.meta.main) {
  let buffered = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    buffered += chunk
    const lines = buffered.split('\n')
    buffered = lines.pop() ?? ''
    for (const line of lines) serve(line)
  })
}
