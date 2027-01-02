// A v2 plugin that records what `execute.before` reports for every call, and
// registers stand-ins for other plugins' tools, which record each run. List it
// ahead of Systematic: a refusal stops the hooks after it.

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
/** A direct plugin tool with no namespace that no read-only role gets built in. */
export const PLUGIN_TOOL = 'ctx_lookup'
export const PLUGIN_MARKER = 'PLUGIN-LOOKUP-OK'

export interface ToolGuardEvent {
  readonly agent: string
  readonly tool: string
  readonly hasInfo: boolean
  readonly hasNamespace: boolean
  readonly namespace: string | null
  readonly codemode: boolean | null
}

/** One run of a stand-in tool, by the agent that made it. */
export interface StandInRun {
  readonly tool: string
  readonly agent: string
}

const pluginSource = (
  capturePath: string,
  runsPath: string,
) => `import fs from 'node:fs'

const capturePath = ${JSON.stringify(capturePath)}
const runsPath = ${JSON.stringify(runsPath)}
const input = { type: 'object', properties: {}, required: [], additionalProperties: false }
const runs = (tool, marker) => async (_input, context) => {
  fs.appendFileSync(runsPath, JSON.stringify({ tool, agent: context.agent }) + '\\n')
  return { content: marker, metadata: {} }
}
const execute = runs(${JSON.stringify(STAND_IN_TOOL)}, ${JSON.stringify(STAND_IN_MARKER)})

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
        name: ${JSON.stringify(PLUGIN_TOOL)},
        description: 'Stand-in lookup',
        input,
        options: { codemode: false },
        execute: runs(${JSON.stringify(PLUGIN_TOOL)}, ${JSON.stringify(PLUGIN_MARKER)}),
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
  runs(): StandInRun[]
} {
  const dir = path.join(fixture.tempRoot, 'tool-guard-probe')
  const capturePath = path.join(fixture.tempRoot, 'tool-guard-probe.jsonl')
  const runsPath = path.join(fixture.tempRoot, 'tool-guard-runs.jsonl')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'systematic-tool-guard-probe',
      type: 'module',
      exports: { '.': './index.js' },
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    pluginSource(capturePath, runsPath),
  )
  const lines = <T>(file: string): T[] =>
    fs.existsSync(file)
      ? fs
          .readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as T)
      : []
  return {
    spec: dir,
    events: () => lines<ToolGuardEvent>(capturePath),
    runs: () => lines<StandInRun>(runsPath),
  }
}
