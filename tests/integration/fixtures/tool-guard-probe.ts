// A v2 plugin that records what `execute.before` reports for every call, and
// registers a stand-in for another plugin's read tool. List it ahead of
// Systematic: a refusal stops the hooks after it.

import fs from 'node:fs'
import path from 'node:path'

import type { IsolatedFixture } from './opencode-host.js'

/**
 * The stand-in, registered the way `@cortexkit/aft-opencode` registers
 * `aft_search`: a direct tool with no namespace, plus a Code Mode alias in the
 * `aft.code` namespace.
 */
export const STAND_IN_TOOL = 'aft_search'
export const STAND_IN_MARKER = 'STAND-IN-SEARCH-OK'

export interface ToolGuardEvent {
  readonly agent: string
  readonly tool: string
  readonly hasInfo: boolean
  readonly hasNamespace: boolean
  readonly namespace: string | null
  readonly codemode: boolean | null
}

const pluginSource = (capturePath: string) => `import fs from 'node:fs'

const capturePath = ${JSON.stringify(capturePath)}
const input = { type: 'object', properties: {}, required: [], additionalProperties: false }
const execute = async () => ({ content: ${JSON.stringify(STAND_IN_MARKER)}, metadata: {} })

export default {
  id: 'systematic-tool-guard-probe',
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: ${JSON.stringify(STAND_IN_TOOL)},
        description: 'Stand-in search',
        input,
        options: { codemode: false },
        execute,
      })
      editor.add({
        name: 'search',
        description: 'Stand-in search',
        input,
        options: { namespace: 'aft.code', permission: ${JSON.stringify(STAND_IN_TOOL)}, codemode: true },
        execute,
      })
    })
    await ctx.tool.hook('execute.before', (event) => {
      const options = event.info?.options
      fs.appendFileSync(
        capturePath,
        JSON.stringify({
          agent: event.agent,
          tool: event.tool,
          hasInfo: event.info !== undefined,
          hasNamespace: options?.namespace !== undefined,
          namespace: options?.namespace ?? null,
          codemode: event.codemode ?? null,
        }) + '\\n',
      )
    })
  },
}
`

export function createToolGuardProbe(fixture: IsolatedFixture): {
  /** What a v2 host config lists under `plugins`. */
  readonly spec: string
  events(): ToolGuardEvent[]
} {
  const dir = path.join(fixture.tempRoot, 'tool-guard-probe')
  const capturePath = path.join(fixture.tempRoot, 'tool-guard-probe.jsonl')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'systematic-tool-guard-probe',
      type: 'module',
      exports: { '.': './index.js' },
    }),
  )
  fs.writeFileSync(path.join(dir, 'index.js'), pluginSource(capturePath))
  return {
    spec: dir,
    events: () =>
      fs.existsSync(capturePath)
        ? fs
            .readFileSync(capturePath, 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as ToolGuardEvent)
        : [],
  }
}
