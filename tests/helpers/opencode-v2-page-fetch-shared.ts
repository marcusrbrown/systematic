/**
 * The fake v2 host that both halves of the `systematic_fetch` tests install the
 * tool into: `tests/unit/` and `tests/process/opencode-v2-page-fetch.test.ts`.
 */
import type { Plugin } from '@opencode/plugin'
import { createSafeGuard, type V2Snapshot } from '../../src/lib/opencode-v2.js'
import { installPageFetch } from '../../src/lib/opencode-v2-page-fetch.js'
import { PAGE_FETCH_TOOL_NAME } from '../../src/lib/read-only-policy.js'

interface ToolResult {
  content: string
  metadata: Record<string, unknown>
}

export interface Tool {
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

export async function install(options: HostOptions = {}) {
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
