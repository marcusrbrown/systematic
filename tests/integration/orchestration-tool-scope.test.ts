// Real-host proof that the child-control tools are scoped to the orchestrator.
//
// The plugin registers `systematic_task_message`, `systematic_task_status` and
// `systematic_task_cancel` for the whole host, so without a deny every agent is
// offered them. Each Systematic agent except the orchestrator carries a deny
// for the three names; a host agent (`build`) keeps them. The scripted model
// records the tool names every direct session is offered, so the assertions are
// what the pinned host really offers, on whichever host line the run targets
// (`SYSTEMATIC_OPENCODE_HOST`). No paid calls.
//
// The same offers show the role permissions. `explorer` may run commands and
// write; `oracle` may run commands and read the web but makes no file edits;
// neither may dispatch. `councillor` and the seats stay read-only.
//
// What this does not show: a live model's choices, or what a session-level
// permission rule does (a session allow is evaluated after an agent's rules and
// lifts them; the v2 tool guard is the second layer for the writers).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { createOpencodeClient } from '@opencode-ai/sdk/v2'

import { requireOpencodeAvailable } from '../../scripts/lib/opencode-availability.js'
import { CHILD_CONTROL_TOOL_NAMES } from '../../src/lib/orchestrator.js'
import {
  chatMessagesWithRole,
  chatToolNames,
  cleanupPackedTarball,
  createIsolatedFixture,
  createOpencodeV2Client,
  destroyIsolatedFixture,
  extractPackagedPlugin,
  getOpencodeAvailability,
  type IsolatedFixture,
  isOpencodeAvailable,
  opencodeAvailabilityReason,
  packTarballOnce,
  REPO_ROOT,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROVIDER_ID,
  startOpencodeServer,
  startProgrammableModelServer,
  TARGET_OPENCODE_HOST,
  TIMEOUT_MS,
  withScriptedProvider,
} from './fixtures/opencode-host.js'

const HOST = TARGET_OPENCODE_HOST

requireOpencodeAvailable(getOpencodeAvailability(HOST))
if (!isOpencodeAvailable(HOST)) {
  console.warn(
    `[systematic] skipping OpenCode tool-scope tests in orchestration-tool-scope.test.ts: ${opencodeAvailabilityReason(HOST)}`,
  )
}

const SEAT = 'seat-probe'
const SEAT_CONFIG = {
  council_seats: {
    [SEAT]: { model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}` },
  },
}

/** Systematic agents that must not be offered the child-control tools. */
const SCOPED_OUT = [
  'explorer',
  'oracle',
  'councillor',
  'designer',
  'fixer',
  SEAT,
  'connections-researcher',
  'repo-research-analyst',
] as const
/** Each host's name for the shell and the dispatch tool. */
const SHELL = HOST === 'v1' ? 'bash' : 'shell'
const DISPATCH = HOST === 'v1' ? 'task' : 'subagent'
/** Every tool a host uses to change a file. */
const FILE_WRITERS = ['edit', 'write', 'patch', 'apply_patch', 'multiedit']

/** Agents that keep them: the orchestrator, and a host agent Systematic does not own. */
const KEEPS = ['orchestrator', 'build'] as const

const PROBE_MARKER = /SCOPE-PROBE ([\w-]+)/

/** The scripted model: answers `OK` and records the first tool list per probed agent. */
function startRecordingModel() {
  const offered = new Map<string, string[]>()
  const model = startProgrammableModelServer((body) => {
    const who = PROBE_MARKER.exec(
      chatMessagesWithRole(body, 'user').join('\n'),
    )?.[1]
    if (who !== undefined && !offered.has(who)) {
      offered.set(who, chatToolNames(body).sort())
    }
    return { text: 'OK' }
  })
  return { model, offered }
}

async function probeAll(
  probe: (agent: string) => Promise<void>,
  offered: ReadonlyMap<string, string[]>,
): Promise<Record<string, string[]>> {
  for (const agent of [...KEEPS, ...SCOPED_OUT]) await probe(agent)
  return Object.fromEntries(offered)
}

/** The tests both hosts run: what each agent was offered, from the scripted model's own requests. */
function defineScopeTests(offered: () => Record<string, string[]>): void {
  test.each([...KEEPS])(
    '%s is offered the child-control tools',
    (agent) => {
      const tools = offered()[agent]
      expect(tools, `${agent} was probed`).toBeDefined()
      for (const name of CHILD_CONTROL_TOOL_NAMES) {
        expect(tools, `${agent} is offered ${name}`).toContain(name)
      }
    },
    TIMEOUT_MS,
  )

  test.each([...SCOPED_OUT])(
    '%s is not offered the child-control tools',
    (agent) => {
      const tools = offered()[agent]
      // An agent that was never probed would pass the next check for free.
      expect(tools, `${agent} was probed`).toBeDefined()
      expect(tools?.length ?? 0, `${agent} was offered tools`).toBeGreaterThan(
        0,
      )
      for (const name of CHILD_CONTROL_TOOL_NAMES) {
        expect(tools, `${agent} is offered ${name}`).not.toContain(name)
      }
    },
    TIMEOUT_MS,
  )
}

/** What each role is offered. The roles are bundled, so these hold for every host. */
function defineRoleTests(offered: () => Record<string, string[]>): void {
  const tools = (agent: string): string[] => {
    const found = offered()[agent]
    expect(found, `${agent} was probed`).toBeDefined()
    return found ?? []
  }

  test('build, the control, is offered the shell, write and edit', () => {
    expect(tools('build')).toEqual(
      expect.arrayContaining([SHELL, 'write', 'edit']),
    )
  })

  test('explorer is offered the shell, write, edit, the web and skills, and is not offered dispatch', () => {
    expect(tools('explorer')).toEqual(
      expect.arrayContaining([
        SHELL,
        'write',
        'edit',
        'webfetch',
        'websearch',
        'skill',
        'systematic_skill',
        'systematic_search',
      ]),
    )
    expect(tools('explorer')).not.toContain(DISPATCH)
  })

  test('oracle is offered the shell, the web and skills, and is not offered a file writer or dispatch', () => {
    expect(tools('oracle')).toEqual(
      expect.arrayContaining([
        SHELL,
        'read',
        'grep',
        'glob',
        'webfetch',
        'websearch',
        'systematic_skill',
        'systematic_search',
      ]),
    )
    for (const denied of [...FILE_WRITERS, DISPATCH]) {
      expect(tools('oracle'), `oracle is offered ${denied}`).not.toContain(
        denied,
      )
    }
  })

  test.each(['councillor', SEAT])(
    '%s is still read-only: no shell, no file writer, no dispatch, no web search',
    (agent) => {
      expect(tools(agent)).toEqual(
        expect.arrayContaining(['read', 'grep', 'glob', 'webfetch']),
      )
      for (const denied of [
        SHELL,
        ...FILE_WRITERS,
        DISPATCH,
        'websearch',
        'systematic_skill',
      ]) {
        expect(tools(agent), `${agent} is offered ${denied}`).not.toContain(
          denied,
        )
      }
    },
  )
}

if (HOST === 'v1') {
  describe.skipIf(!isOpencodeAvailable('v1'))(
    'OpenCode v1 child-control tool scope',
    () => {
      let fixture: IsolatedFixture
      let stop: () => Promise<void>
      let offered: Record<string, string[]>

      beforeAll(async () => {
        const recording = startRecordingModel()
        fixture = createIsolatedFixture()
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify(SEAT_CONFIG),
        )
        const server = await startOpencodeServer(
          fixture,
          withScriptedProvider(
            JSON.stringify({
              plugin: [`file://${path.join(REPO_ROOT, 'src/index.ts')}`],
              snapshot: false,
              formatter: false,
              lsp: false,
              share: 'disabled',
              model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
            }),
            recording.model.url,
            'v1',
          ),
          // v1 offers web search only when this is set or the provider is its own.
          { OPENCODE_ENABLE_EXA: 'true' },
          'v1',
        )
        stop = async () => {
          await server.stop()
          recording.model.stop()
          destroyIsolatedFixture(fixture)
        }
        const directory = fs.realpathSync(fixture.projectDir)
        const client = createOpencodeClient({ baseUrl: server.url, directory })
        offered = await probeAll(async (agent) => {
          const created = await client.session.create({
            directory,
            title: agent,
          })
          if (created.data === undefined) {
            throw new Error(`session create failed for ${agent}`)
          }
          const prompted = await client.session.prompt({
            sessionID: created.data.id,
            directory,
            agent,
            model: {
              providerID: SCRIPTED_PROVIDER_ID,
              modelID: SCRIPTED_MODEL_ID,
            },
            parts: [{ type: 'text', text: `SCOPE-PROBE ${agent}` }],
          })
          if (prompted.error !== undefined) {
            throw new Error(`prompt failed for ${agent}`)
          }
        }, recording.offered)
      }, TIMEOUT_MS * 2)

      afterAll(async () => {
        await stop?.()
      }, TIMEOUT_MS)

      defineScopeTests(() => offered)
      defineRoleTests(() => offered)
    },
  )
}

if (HOST === 'v2') {
  describe.skipIf(!isOpencodeAvailable('v2'))(
    'OpenCode v2 child-control tool scope',
    () => {
      let fixture: IsolatedFixture
      let stop: () => Promise<void>
      let offered: Record<string, string[]>

      beforeAll(async () => {
        packTarballOnce()
        const recording = startRecordingModel()
        fixture = createIsolatedFixture()
        const { pluginSpec } = extractPackagedPlugin(fixture, 'v2')
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify(SEAT_CONFIG),
        )
        const server = await startOpencodeServer(
          fixture,
          withScriptedProvider(
            JSON.stringify({ plugins: [pluginSpec] }),
            recording.model.url,
            'v2',
          ),
          undefined,
          'v2',
        )
        stop = async () => {
          await server.stop()
          recording.model.stop()
          destroyIsolatedFixture(fixture)
          cleanupPackedTarball()
        }
        const client = await createOpencodeV2Client(server)
        const location = { directory: fixture.projectDir }
        // Activation: the agent and tool lists are complete only once this answers.
        await client.provider.list({ location })
        offered = await probeAll(async (agent) => {
          const created = await client.session.create({
            location,
            agent,
            model: { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID },
          })
          await client.session.prompt({
            sessionID: created.id,
            text: `SCOPE-PROBE ${agent}`,
          })
          await client.session.wait({ sessionID: created.id })
        }, recording.offered)
      }, 300_000)

      afterAll(async () => {
        await stop?.()
      }, TIMEOUT_MS)

      defineScopeTests(() => offered)
      defineRoleTests(() => offered)
    },
  )
}
