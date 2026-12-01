/**
 * A scripted stand-in for the Anthropic Messages API, for driving the real
 * `claude` CLI at zero model cost (`ANTHROPIC_BASE_URL` points at it).
 *
 * Requests are kept in memory only. Claude Code reads the real
 * `~/.claude/rules` even when HOME is overridden, so a request body can hold the
 * operator's private rules; nothing here writes one to disk, and the readers
 * below return only extracts (tool names, a marker's presence), never a body.
 */

export interface MessagesRequest {
  model?: string
  system?: unknown
  messages?: unknown[]
  tools?: unknown[]
  stream?: boolean
  max_tokens?: number
}

export type ScriptedReply =
  | { kind: 'text'; text: string }
  | { kind: 'tool_use'; name: string; input: Record<string, unknown> }

export type MessagesResponder = (
  request: MessagesRequest,
  index: number,
) => ScriptedReply

export interface FakeMessagesApi {
  /** `http://127.0.0.1:<port>`: the value for ANTHROPIC_BASE_URL. */
  url: string
  /** Every `/v1/messages` request, in arrival order. */
  requests: MessagesRequest[]
  stop(): void
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function renderReply(model: string, reply: ScriptedReply): string {
  const message = {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }
  const parts = [sse('message_start', { type: 'message_start', message })]
  if (reply.kind === 'text') {
    parts.push(
      sse('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      }),
      sse('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: reply.text },
      }),
    )
  } else {
    parts.push(
      sse('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: `toolu_${Math.random().toString(36).slice(2, 12)}`,
          name: reply.name,
          input: {},
        },
      }),
      sse('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify(reply.input),
        },
      }),
    )
  }
  parts.push(
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', {
      type: 'message_delta',
      delta: {
        stop_reason: reply.kind === 'text' ? 'end_turn' : 'tool_use',
        stop_sequence: null,
      },
      usage: { output_tokens: 1 },
    }),
    sse('message_stop', { type: 'message_stop' }),
  )
  return parts.join('')
}

export function startFakeMessagesApi(
  responder: MessagesResponder,
): FakeMessagesApi {
  const requests: MessagesRequest[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { pathname } = new URL(req.url)
      if (
        req.method === 'POST' &&
        pathname.endsWith('/messages/count_tokens')
      ) {
        return Response.json({ input_tokens: 1 })
      }
      if (req.method !== 'POST' || !pathname.endsWith('/messages')) {
        return new Response('not found', { status: 404 })
      }
      const body = (await req.json()) as MessagesRequest
      const index = requests.length
      requests.push(body)
      const reply = responder(body, index)
      const model = body.model ?? 'fake-model'
      if (body.stream === false) {
        return Response.json({
          id: 'msg_fake',
          type: 'message',
          role: 'assistant',
          model,
          content:
            reply.kind === 'text'
              ? [{ type: 'text', text: reply.text }]
              : [
                  {
                    type: 'tool_use',
                    id: 'toolu_fake',
                    name: reply.name,
                    input: reply.input,
                  },
                ],
          stop_reason: reply.kind === 'text' ? 'end_turn' : 'tool_use',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        })
      }
      return new Response(renderReply(model, reply), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    stop: () => server.stop(true),
  }
}

// ── Readers: extracts only, never a body ─────────────────────────────────────

export function systemTextOfMessages(request: MessagesRequest): string {
  const { system } = request
  if (typeof system === 'string') return system
  if (!Array.isArray(system)) return ''
  return system
    .map((part) => {
      const text = (part as { text?: unknown } | null)?.text
      return typeof text === 'string' ? text : ''
    })
    .join('\n')
}

/** Text of the user and tool-result messages, for markers the host places there. */
export function conversationTextOf(request: MessagesRequest): string {
  const out: string[] = []
  for (const message of request.messages ?? []) {
    const content = (message as { content?: unknown } | null)?.content
    if (typeof content === 'string') {
      out.push(content)
      continue
    }
    if (!Array.isArray(content)) continue
    for (const block of content) {
      const b = block as { text?: unknown; content?: unknown } | null
      if (typeof b?.text === 'string') out.push(b.text)
      if (typeof b?.content === 'string') out.push(b.content)
      if (Array.isArray(b?.content)) {
        for (const inner of b.content) {
          const text = (inner as { text?: unknown } | null)?.text
          if (typeof text === 'string') out.push(text)
        }
      }
    }
  }
  return out.join('\n')
}

export function toolNamesOfMessages(request: MessagesRequest): string[] {
  return (request.tools ?? [])
    .map((tool) => (tool as { name?: unknown } | null)?.name)
    .filter((name): name is string => typeof name === 'string')
}

/** The `tool_result` blocks of the last user message, as text and an error flag. */
export function lastToolResults(
  request: MessagesRequest,
): { text: string; isError: boolean }[] {
  const messages = request.messages ?? []
  const last = messages.at(-1) as { content?: unknown } | undefined
  if (!Array.isArray(last?.content)) return []
  return last.content
    .filter(
      (block) => (block as { type?: unknown } | null)?.type === 'tool_result',
    )
    .map((block) => {
      const b = block as { content?: unknown; is_error?: unknown }
      const text =
        typeof b.content === 'string'
          ? b.content
          : Array.isArray(b.content)
            ? b.content
                .map((inner) => {
                  const t = (inner as { text?: unknown } | null)?.text
                  return typeof t === 'string' ? t : ''
                })
                .join('\n')
            : ''
      return { text, isError: b.is_error === true }
    })
}
