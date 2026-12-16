// Real-host proof for the v2 skill-access hook: a packed plugin that sits
// outside the project, as the npm cache puts it, a user rule that asks for
// every external directory, and a scripted model that makes the tool calls.
// The helper answers every ask it sees with a rejection and reports the asks,
// so a test can say which calls the host stopped to ask about and which it let
// through. No paid calls.

import fs from 'node:fs'
import path from 'node:path'

import {
  chatMessageText,
  createIsolatedFixture,
  createOpencodeV2Client,
  destroyIsolatedFixture,
  extractPackagedPlugin,
  type ProbeChatRequest,
  type ProgrammableTurn,
  packTarballOnce,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROVIDER_ID,
  startOpencodeServer,
  startProgrammableModelServer,
  toolCallTurn,
  withScriptedProvider,
} from '../integration/fixtures/opencode-host.js'

/** Written to a file outside the project and the package; a read that returns it crossed the boundary. */
export const SKILL_ACCESS_OUTSIDE_MARKER = 'SKILL-ACCESS-OUTSIDE-MARKER-91c2'

/** The user rule every scenario runs under. */
export const ASK_EVERY_EXTERNAL_DIRECTORY = {
  action: 'external_directory',
  resource: '*',
  effect: 'ask',
} as const

const DIRECTIVE = '@@SKILLACCESS'

/** Where the scenario's files are, all absolute and real. */
export interface SkillAccessPaths {
  /** The installed package, outside the project. */
  packageRoot: string
  /** `<packageRoot>/skills`. */
  skills: string
  /** A reference file the package ships. */
  reference: string
  /** The directory that holds it. */
  referencesDir: string
  /** A path that does not exist yet, in that directory. */
  newFile: string
  /** A file outside the project and the package. */
  outsideFile: string
}

export interface SkillAccessCall {
  name: string
  args: Record<string, unknown>
}

export interface SkillAccessScenario {
  /** The agent the session runs as. Defaults to `orchestrator`. */
  agent?: string
  /** `systematic.json` for the run. */
  systematic?: Record<string, unknown>
  /** The user's top-level permission rules. Defaults to {@link ASK_EVERY_EXTERNAL_DIRECTORY}. */
  permissions?: (paths: SkillAccessPaths) => readonly unknown[]
  /** Plants files in the extracted package or beside it, before the host starts. */
  prepare?: (paths: SkillAccessPaths) => void
  /** The tool calls the scripted model makes, one per step. */
  calls: (paths: SkillAccessPaths) => readonly SkillAccessCall[]
  /** Files whose text is read back before the fixture is removed. */
  watch?: (paths: SkillAccessPaths) => readonly string[]
}

export interface SkillAccessObserved {
  paths: SkillAccessPaths
  /** Every ask the host raised, in order. */
  asks: { action: string; resources: string[] }[]
  /** The text of each tool result the model saw, in call order. */
  results: string[]
  /** The text of each watched file after the run, or `null` when it does not exist. */
  files: Record<string, string | null>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function directiveSeen(body: ProbeChatRequest): boolean {
  return (body.messages ?? []).some(
    (message) =>
      isRecord(message) &&
      message.role === 'user' &&
      chatMessageText(message).includes(DIRECTIVE),
  )
}

function toolResultsOf(body: ProbeChatRequest | undefined): string[] {
  return (body?.messages ?? [])
    .filter((message) => isRecord(message) && message.role === 'tool')
    .map(chatMessageText)
}

/** Runs one scenario on a v2 host and reports what it asked and what the calls returned. */
export async function runSkillAccess(
  scenario: SkillAccessScenario,
): Promise<SkillAccessObserved> {
  packTarballOnce()
  const fixture = createIsolatedFixture('v2')
  try {
    extractPackagedPlugin(fixture, 'v2')
    // The npm cache keeps the package outside the project; do the same.
    const packageHome = path.join(fixture.tempRoot, 'package-home')
    fs.mkdirSync(packageHome, { recursive: true })
    fs.renameSync(
      path.join(fixture.projectDir, 'node_modules'),
      path.join(packageHome, 'node_modules'),
    )
    const packageRoot = fs.realpathSync(
      path.join(packageHome, 'node_modules/@fro.bot/systematic'),
    )
    const outsideDir = path.join(fs.realpathSync(fixture.tempRoot), 'elsewhere')
    fs.mkdirSync(outsideDir, { recursive: true })
    const outsideFile = path.join(outsideDir, 'note.txt')
    fs.writeFileSync(outsideFile, `${SKILL_ACCESS_OUTSIDE_MARKER}\n`)
    const referencesDir = path.join(packageRoot, 'skills/ce-review/references')
    const paths: SkillAccessPaths = {
      packageRoot,
      skills: path.join(packageRoot, 'skills'),
      reference: path.join(referencesDir, 'diff-scope.md'),
      referencesDir,
      newFile: path.join(referencesDir, 'written-by-proof.md'),
      outsideFile,
    }

    fs.writeFileSync(
      path.join(fixture.configDir, 'systematic.json'),
      JSON.stringify(scenario.systematic ?? {}),
    )

    scenario.prepare?.(paths)
    const calls = scenario.calls(paths)
    let round = 0
    const model = startProgrammableModelServer((body): ProgrammableTurn => {
      if (!directiveSeen(body)) return { text: 'OK' }
      const call = calls[round]
      round += 1
      return call === undefined
        ? { text: 'SKILL-ACCESS-DONE' }
        : toolCallTurn(`call${round}`, call.name, call.args)
    })
    const agent = scenario.agent ?? 'orchestrator'
    let server: Awaited<ReturnType<typeof startOpencodeServer>> | undefined
    try {
      const config = withScriptedProvider(
        JSON.stringify({
          plugins: [path.join(packageHome, 'node_modules/@fro.bot/systematic')],
          permissions: scenario.permissions?.(paths) ?? [
            ASK_EVERY_EXTERNAL_DIRECTORY,
          ],
        }),
        model.url,
        'v2',
      )
      server = await startOpencodeServer(fixture, config, undefined, 'v2')
      const client = await createOpencodeV2Client(server)
      const location = { directory: fixture.projectDir }
      await client.provider.list({ location })
      const session = await client.session.create({
        location,
        agent,
        model: { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID },
      })
      const asks: SkillAccessObserved['asks'] = []
      const answered = new Set<string>()
      await client.session.prompt({
        sessionID: session.id,
        text: `${DIRECTIVE} go`,
      })
      let finished = false
      const wait = client.session.wait({ sessionID: session.id }).then(() => {
        finished = true
      })
      while (!finished) {
        const pending = await client.permission.list({ sessionID: session.id })
        for (const item of pending) {
          const record = item as unknown as Record<string, unknown>
          const id = String(record.id)
          if (answered.has(id)) continue
          answered.add(id)
          asks.push({
            action: String(record.action),
            resources: Array.isArray(record.resources)
              ? record.resources.map(String)
              : [],
          })
          await client.permission.reply({
            sessionID: session.id,
            requestID: id,
            decision: 'reject',
            message: 'rejected by the proof',
          })
        }
        await Bun.sleep(50)
      }
      await wait
      await Bun.sleep(300)

      const last = model.requests.filter(directiveSeen).at(-1)
      const files: SkillAccessObserved['files'] = {}
      for (const file of scenario.watch?.(paths) ?? []) {
        files[file] = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
      }
      return { paths, asks, results: toolResultsOf(last), files }
    } finally {
      await server?.stop()
      model.stop()
    }
  } finally {
    destroyIsolatedFixture(fixture)
  }
}
