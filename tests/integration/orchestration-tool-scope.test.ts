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
// On v2 each of those four, and the researcher, also makes its calls, so a page
// server shows that it reaches the web the way the pinned host offers, that the
// read-only ones are refused `execute`, and that on a host with no `webfetch`
// they reach no page at all.
//
// A second v2 host runs one stdio MCP server three times and grants two of the
// tools to `councillor` in a Systematic overlay: one server left in Code Mode and
// one with `codemode: false`, which shows which grant a read-only role can use,
// and a second `codemode: false` server with no grant, which it may not use.
// A probe plugin ahead of Systematic records what the tool guard's hook is
// given for those calls, for a stand-in plugin tool and for two host tools.
//
// A third v2 host denies `councillor` `execute`, which makes the host offer its
// own Code Mode tools directly, and grants it some of them. It shows that the
// guard refuses them: the session list holds no session they made or renamed.
//
// What this does not show: a live model's choices, or what a session-level
// permission rule does (a session allow is evaluated after an agent's rules and
// lifts them; the v2 tool guard is the second layer for the writers).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { createOpencodeClient } from '@opencode-ai/sdk/v2'

import {
  requireOpencodeAvailable,
  resolveTargetOpencodePin,
} from '../../scripts/lib/opencode-availability.js'
import { CHILD_CONTROL_TOOL_NAMES } from '../../src/lib/orchestrator.js'
import { MCP_FIXTURE_SERVER } from './fixtures/mcp-instructions-server.js'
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
import {
  createToolGuardProbe,
  STAND_IN_TOOL,
  type ToolGuardEvent,
} from './fixtures/tool-guard-probe.js'

const HOST = TARGET_OPENCODE_HOST

requireOpencodeAvailable(getOpencodeAvailability(HOST))
if (!isOpencodeAvailable(HOST)) {
  console.warn(
    `[systematic] skipping OpenCode tool-scope tests in orchestration-tool-scope.test.ts: ${opencodeAvailabilityReason(HOST)}`,
  )
}

// 2.7 removed the `webfetch` tool: from there a read-only role cannot fetch a
// page, and every other agent fetches from a Code Mode script. v1 keeps its
// `webfetch`. Joined from parts because this version can also be a pin.
const HOST_HAS_WEBFETCH =
  HOST === 'v1' ||
  Bun.semver.order(resolveTargetOpencodePin(HOST), [2, 7, 0].join('.')) < 0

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

/** The read-only agents, which also make their calls on v2. */
const READ_ONLY: readonly string[] = [
  'councillor',
  SEAT,
  'connections-researcher',
]

/** Agents that keep them: the orchestrator, and a host agent Systematic does not own. */
const KEEPS = ['orchestrator', 'build'] as const

const PROBE_MARKER = /SCOPE-PROBE ([\w-]+)/

const MCP_FIXTURE_PATH = path.resolve(
  import.meta.dir,
  'fixtures/mcp-instructions-server.ts',
)
/**
 * The server left in Code Mode, the same script kept out of it, and another
 * kept out of it whose tool no role is granted.
 */
const CODE_MODE_SERVER = MCP_FIXTURE_SERVER
const DIRECT_SERVER = 'sketchdirect'
const UNGRANTED_SERVER = 'sketchungranted'
const CODE_MODE_TOOL = `${CODE_MODE_SERVER}_probe`
const DIRECT_TOOL = `${DIRECT_SERVER}_probe`
const UNGRANTED_TOOL = `${UNGRANTED_SERVER}_probe`

interface Call {
  name: string
  arguments: Record<string, unknown>
}

/**
 * The scripted model: records the first tool list per probed agent, makes the
 * calls `callsFor` names for it, one a turn, keeps their results, then answers
 * `OK`.
 */
function startRecordingModel(
  callsFor: (agent: string) => readonly Call[] = () => [],
) {
  const offered = new Map<string, string[]>()
  const results = new Map<string, string[]>()
  const model = startProgrammableModelServer((body) => {
    const who = PROBE_MARKER.exec(
      chatMessagesWithRole(body, 'user').join('\n'),
    )?.[1]
    const tools = chatToolNames(body)
    // A request that offers no tools is the session title.
    if (who === undefined || tools.length === 0) return { text: 'OK' }
    if (!offered.has(who)) offered.set(who, tools.sort())
    const answered = chatMessagesWithRole(body, 'tool')
    results.set(who, answered)
    const call = callsFor(who)[answered.length]
    return call === undefined
      ? { text: 'OK' }
      : { toolCalls: [{ id: `scope-${who}-${answered.length}`, ...call }] }
  })
  return { model, offered, results }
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

  /** How an agent that is not a read-only role is offered the web. */
  const WEB_TOOL = HOST_HAS_WEBFETCH ? 'webfetch' : 'execute'

  test('explorer is offered the shell, write, edit, the web and skills, and is not offered dispatch', () => {
    expect(tools('explorer')).toEqual(
      expect.arrayContaining([
        SHELL,
        'write',
        'edit',
        WEB_TOOL,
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
        WEB_TOOL,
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
        expect.arrayContaining(['read', 'grep', 'glob']),
      )
      expect(tools(agent).includes('webfetch')).toBe(HOST_HAS_WEBFETCH)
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
      let results: ReadonlyMap<string, string[]>
      const requests: string[] = []

      beforeAll(async () => {
        packTarballOnce()
        // Each request names the agent that made it.
        const pages = Bun.serve({
          port: 0,
          hostname: '127.0.0.1',
          fetch(request) {
            requests.push(
              `${request.method} ${new URL(request.url).pathname.slice(1)}`,
            )
            return new Response('scope probe page')
          },
        })
        const urlOf = (agent: string) =>
          `http://127.0.0.1:${pages.port}/${agent}`
        const script = (agent: string): Call => ({
          name: 'execute',
          arguments: {
            code: `return await (await fetch(${JSON.stringify(urlOf(agent))})).text()`,
          },
        })
        const webfetch = (agent: string): Call => ({
          name: 'webfetch',
          arguments: { url: urlOf(agent) },
        })
        const recording = startRecordingModel((agent) => {
          // A read-only agent: `execute` first, then the host's fetch tool.
          if (READ_ONLY.includes(agent)) {
            return [script(agent), webfetch(agent)]
          }
          if (agent === 'explorer' || agent === 'oracle') {
            return [HOST_HAS_WEBFETCH ? webfetch(agent) : script(agent)]
          }
          return []
        })
        results = recording.results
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
          pages.stop(true)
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

      test.each(READ_ONLY)(
        '%s is refused execute, and fetches a page only where the host has a fetch tool',
        (agent) => {
          const [script, fetched] = results.get(agent) ?? []

          expect(script).toContain(
            `is not available to the read-only ${agent} agent`,
          )
          expect(fetched).toContain(
            HOST_HAS_WEBFETCH ? 'scope probe page' : 'No tool named',
          )
          // The refused script made no request.
          expect(requests.filter((line) => line.endsWith(` ${agent}`))).toEqual(
            HOST_HAS_WEBFETCH ? [`GET ${agent}`] : [],
          )
        },
      )

      test.each(['explorer', 'oracle'])(
        '%s fetches a page the way the host offers',
        (agent) => {
          expect(results.get(agent)?.[0]).toContain('scope probe page')
          expect(requests.filter((line) => line.endsWith(` ${agent}`))).toEqual(
            [`GET ${agent}`],
          )
        },
      )
    },
  )
}

if (HOST === 'v2') {
  describe.skipIf(!isOpencodeAvailable('v2'))(
    'OpenCode v2 read-only roles and granted MCP tools',
    () => {
      // One per resource, added as soon as it exists, so a setup that fails
      // part way still releases what it made.
      const cleanups: Array<() => unknown> = []
      let offered: ReadonlyMap<string, string[]>
      let results: ReadonlyMap<string, string[]>
      let guardEvents: () => ToolGuardEvent[]
      /** The calls each server received while that role ran. */
      const received = new Map<
        string,
        { codeMode: number; direct: number; ungranted: number }
      >()

      beforeAll(async () => {
        cleanups.push(cleanupPackedTarball)
        packTarballOnce()
        const fixture = createIsolatedFixture()
        cleanups.push(() => destroyIsolatedFixture(fixture))
        const codeModeLog = path.join(fixture.configDir, 'code-mode-calls.log')
        const directLog = path.join(fixture.configDir, 'direct-calls.log')
        const ungrantedLog = path.join(fixture.configDir, 'ungranted-calls.log')
        const callsIn = (log: string): number =>
          fs.existsSync(log)
            ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length
            : 0
        const server = (log: string) => ({
          type: 'local',
          command: [process.execPath, MCP_FIXTURE_PATH, log],
        })
        const recording = startRecordingModel((who) =>
          // The control runs the Code Mode tool the one way the host offers
          // it; each role calls all three tools by name, then the stand-in
          // and two host tools.
          who.startsWith('mcp-ready')
            ? [
                {
                  name: 'execute',
                  arguments: {
                    code: `return await tools.${CODE_MODE_SERVER}.probe({})`,
                  },
                },
              ]
            : [
                { name: CODE_MODE_TOOL, arguments: {} },
                { name: DIRECT_TOOL, arguments: {} },
                { name: UNGRANTED_TOOL, arguments: {} },
                { name: STAND_IN_TOOL, arguments: {} },
                { name: 'read', arguments: { path: 'package.json' } },
                { name: 'shell', arguments: { command: 'true' } },
              ],
        )
        cleanups.push(() => recording.model.stop())
        offered = recording.offered
        results = recording.results
        const { pluginSpec } = extractPackagedPlugin(fixture, 'v2')
        const probe = createToolGuardProbe(fixture)
        guardEvents = probe.events
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            ...SEAT_CONFIG,
            agents: {
              councillor: {
                permission: {
                  [CODE_MODE_TOOL]: 'allow',
                  [DIRECT_TOOL]: 'allow',
                },
              },
            },
          }),
        )
        const host = await startOpencodeServer(
          fixture,
          withScriptedProvider(
            JSON.stringify({
              // The probe is first: a refusal stops the hooks after it.
              plugins: [probe.spec, pluginSpec],
              mcp: {
                [CODE_MODE_SERVER]: server(codeModeLog),
                [DIRECT_SERVER]: { ...server(directLog), codemode: false },
                [UNGRANTED_SERVER]: {
                  ...server(ungrantedLog),
                  codemode: false,
                },
              },
            }),
            recording.model.url,
            'v2',
          ),
          undefined,
          'v2',
        )
        cleanups.push(() => host.stop())
        const client = await createOpencodeV2Client(host)
        const location = { directory: fixture.projectDir }
        await client.provider.list({ location })
        const run = async (agent: string, who: string): Promise<void> => {
          const created = await client.session.create({
            location,
            agent,
            model: { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID },
          })
          await client.session.prompt({
            sessionID: created.id,
            text: `SCOPE-PROBE ${who}`,
          })
          await client.session.wait({ sessionID: created.id })
        }
        // MCP servers connect after the host starts. A refused call from a
        // role proves nothing until the tools are there to be called.
        let ready = false
        for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
          const who = `mcp-ready-${attempt}`
          await run('build', who)
          const tools = offered.get(who) ?? []
          ready =
            tools.includes(DIRECT_TOOL) &&
            tools.includes(UNGRANTED_TOOL) &&
            callsIn(codeModeLog) > 0
          if (!ready) await Bun.sleep(500)
        }
        if (!ready) throw new Error('the MCP fixture servers never answered')
        // What an unrestricted agent is offered, for reading a run's log.
        console.log(
          `TOOL_GUARD_PROBE offered.build ${JSON.stringify([...offered.entries()].findLast(([who]) => who.startsWith('mcp-ready'))?.[1])}`,
        )
        for (const agent of ['councillor', SEAT]) {
          fs.writeFileSync(codeModeLog, '')
          fs.writeFileSync(directLog, '')
          fs.writeFileSync(ungrantedLog, '')
          await run(agent, agent)
          received.set(agent, {
            codeMode: callsIn(codeModeLog),
            direct: callsIn(directLog),
            ungranted: callsIn(ungrantedLog),
          })
        }
      }, 300_000)

      afterAll(async () => {
        for (const cleanup of cleanups.reverse()) await cleanup()
      }, TIMEOUT_MS)

      test.each(['councillor', SEAT])(
        '%s is not offered a granted MCP tool of a server left in Code Mode, and a call by name is refused without reaching the server',
        (agent) => {
          expect(offered.get(agent), `${agent} was probed`).toContain('read')
          expect(offered.get(agent)).not.toContain(CODE_MODE_TOOL)
          expect(results.get(agent)?.[0]).toContain(
            `is not available to the read-only ${agent} agent`,
          )
          expect(received.get(agent)?.codeMode).toBe(0)
        },
      )

      test.each(['councillor', SEAT])(
        '%s is offered a granted MCP tool of a server with codemode: false, and the call runs',
        (agent) => {
          expect(offered.get(agent)).toContain(DIRECT_TOOL)
          expect(results.get(agent)?.[1]).toBe('ok')
          expect(received.get(agent)?.direct).toBe(1)
        },
      )

      test.each(['councillor', SEAT])(
        '%s is offered an MCP tool it was not granted, and the call is refused without reaching the server',
        (agent) => {
          expect(offered.get(agent)).toContain(UNGRANTED_TOOL)
          expect(results.get(agent)?.[2]).toContain(
            `is not available to the read-only ${agent} agent`,
          )
          expect(received.get(agent)?.ungranted).toBe(0)
        },
      )

      /** What the guard's hook was given for `agent`'s calls to `tool`. */
      const given = (agent: string, tool: string) =>
        guardEvents()
          .filter((event) => event.agent === agent && event.tool === tool)
          .map(({ hasInfo, hasNamespace, namespace, codemode }) => ({
            hasInfo,
            hasNamespace,
            namespace,
            codemode,
          }))
      const UNNAMESPACED = {
        hasInfo: true,
        hasNamespace: false,
        namespace: null,
        codemode: false,
      }
      /**
       * A call by name to a tool the request does not offer directly. The host
       * line without a `webfetch` tool marks it as a Code Mode call; the line
       * with one does not.
       */
      const notOffered = (agent: string) => ({
        hasInfo: false,
        hasNamespace: false,
        namespace: null,
        codemode: !offered.get(agent)?.includes('webfetch'),
      })

      test.each(['councillor', SEAT])(
        '%s is offered a plugin read tool registered the way AFT registers aft_search',
        (agent) => {
          expect(offered.get(agent)).toContain(STAND_IN_TOOL)
        },
      )

      test.each(['councillor', SEAT])(
        '%s: a direct plugin tool with no namespace reaches the guard with registration info and without the Code Mode marker',
        (agent) => {
          expect(given(agent, STAND_IN_TOOL)).toEqual([UNNAMESPACED])
        },
      )

      test.each(['councillor', SEAT])(
        '%s: a direct MCP tool reaches the guard with its server as namespace',
        (agent) => {
          expect(given(agent, DIRECT_TOOL)).toEqual([
            {
              hasInfo: true,
              hasNamespace: true,
              namespace: DIRECT_SERVER,
              codemode: false,
            },
          ])
        },
      )

      test.each(['councillor', SEAT])(
        '%s: a hidden Code Mode MCP tool called by name reaches the guard with no registration info',
        (agent) => {
          expect(given(agent, CODE_MODE_TOOL)).toEqual([notOffered(agent)])
        },
      )

      test.each(['councillor', SEAT])(
        '%s: an offered host tool reaches the guard with the same fields as a plugin tool',
        (agent) => {
          expect(given(agent, 'read')).toEqual([UNNAMESPACED])
        },
      )

      test.each(['councillor', SEAT])(
        '%s: the host shell, not offered, reaches the guard with no registration info',
        (agent) => {
          expect(offered.get(agent)).not.toContain('shell')
          expect(given(agent, 'shell')).toEqual([notOffered(agent)])
        },
      )
    },
  )
}

if (HOST === 'v2') {
  // A host of its own: denying `councillor` `execute` would change what the
  // host above offers it from the server left in Code Mode.
  describe.skipIf(!isOpencodeAvailable('v2'))(
    'OpenCode v2 read-only roles and granted host tools',
    () => {
      const cleanups: Array<() => unknown> = []
      let offered: ReadonlyMap<string, string[]>
      let results: ReadonlyMap<string, string[]>
      let titles: string[]

      beforeAll(async () => {
        cleanups.push(cleanupPackedTarball)
        packTarballOnce()
        const fixture = createIsolatedFixture()
        cleanups.push(() => destroyIsolatedFixture(fixture))
        const recording = startRecordingModel((who) =>
          // The control makes the same changes from Code Mode, which shows
          // that the session list records them.
          who === 'build'
            ? [
                {
                  name: 'execute',
                  arguments: {
                    code: `return await tools.opencode.session.rename({ title: 'renamed-by-build' })`,
                  },
                },
                {
                  name: 'execute',
                  arguments: {
                    code: `return await tools.opencode.session.create({ title: 'created-by-build' })`,
                  },
                },
              ]
            : [
                {
                  name: 'opencode_session_create',
                  arguments: { title: `created-by-${who}` },
                },
                {
                  name: 'opencode_session_rename',
                  arguments: { title: `renamed-by-${who}` },
                },
                { name: 'automation_list', arguments: {} },
              ],
        )
        cleanups.push(() => recording.model.stop())
        offered = recording.offered
        results = recording.results
        const { pluginSpec } = extractPackagedPlugin(fixture, 'v2')
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            ...SEAT_CONFIG,
            agents: {
              councillor: {
                permission: {
                  execute: 'deny',
                  opencode_session_create: 'allow',
                  opencode_session_rename: 'allow',
                  automation_list: 'allow',
                },
              },
            },
          }),
        )
        const host = await startOpencodeServer(
          fixture,
          withScriptedProvider(
            JSON.stringify({ plugins: [pluginSpec] }),
            recording.model.url,
            'v2',
          ),
          undefined,
          'v2',
        )
        cleanups.push(() => host.stop())
        const client = await createOpencodeV2Client(host)
        const location = { directory: fixture.projectDir }
        await client.provider.list({ location })
        for (const agent of ['build', 'councillor', SEAT]) {
          // Titled, so the host does not title it over a rename.
          const created = await client.session.create({
            location,
            agent,
            title: `probe-${agent}`,
            model: { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID },
          })
          await client.session.prompt({
            sessionID: created.id,
            text: `SCOPE-PROBE ${agent}`,
          })
          await client.session.wait({ sessionID: created.id })
        }
        titles = (await client.session.list({})).data.map(
          (session) => session.title ?? '',
        )
      }, 300_000)

      afterAll(async () => {
        for (const cleanup of cleanups.reverse()) await cleanup()
      }, TIMEOUT_MS)

      test('the session list records what Code Mode changes for build, the control', () => {
        expect(titles).toContain('renamed-by-build')
        // Only a host that offers the tool can create a session with it.
        if (offered.get('councillor')?.includes('opencode_session_create')) {
          expect(titles).toContain('created-by-build')
        }
      })

      test.each(['councillor', SEAT])(
        '%s is offered granted host session and automation tools directly, and the guard refuses each call',
        (agent) => {
          const tools = offered.get(agent) ?? []
          expect(tools).not.toContain('execute')
          expect(tools).toContain('opencode_session_rename')
          expect(tools).toContain('automation_list')
          const [created, renamed, listed] = results.get(agent) ?? []
          const refusal = `is not available to the read-only ${agent} agent`
          expect(renamed).toContain(refusal)
          expect(listed).toContain(refusal)
          expect(titles).toContain(`probe-${agent}`)
          expect(titles).not.toContain(`renamed-by-${agent}`)
          // Not every host line has a tool that creates a session.
          if (tools.includes('opencode_session_create')) {
            expect(created).toContain(refusal)
          }
          expect(titles).not.toContain(`created-by-${agent}`)
        },
      )
    },
  )
}
