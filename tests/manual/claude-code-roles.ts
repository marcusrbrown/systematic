#!/usr/bin/env bun

/**
 * Claude Code real-host check for the orchestration roles: each of the five
 * roles dispatches as its `systematic:<role>` agent, the councillor is offered
 * only Read, Grep and Glob and a write attempt is refused, the writer roles may
 * write (the control), the explorer has a shell and the file writers, the oracle
 * has a shell and no file writer, neither can dispatch, and the session the host sends carries no
 * orchestrator, child-control tool or council text.
 *
 * Run: bun tests/manual/claude-code-roles.ts
 *
 * Requires the `claude` CLI on PATH. It runs at zero model cost: a local fake
 * Messages API answers every request (`ANTHROPIC_BASE_URL`), so no credential
 * is used and no paid call is made. The runs are one at a time, because parallel
 * `claude` processes contend on a shared lock and stall each other.
 *
 * Claude Code reads the real `~/.claude/rules` even with HOME and
 * CLAUDE_CONFIG_DIR overridden, so a request body can hold private rules. The
 * fake API keeps requests in memory, the checks read only tool names and named
 * markers, a failure message never prints a body, and nothing is written to the
 * repository.
 *
 * It is not part of any CI job or of `bun test`: the host-contract guard
 * tolerates no skipped test, and CI does not install `claude`. The last result
 * is recorded in HARNESSES.md (evidence CC-ROLES).
 *
 * Exits 0 when every check passes, 1 when any fails, 2 when `claude` is absent.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildValidatorBundle,
  generatePluginFiles,
  writePluginFiles,
} from '../../scripts/build-claude-code-plugin.ts'
import {
  conversationTextOf,
  lastToolResults,
  type MessagesRequest,
  startFakeMessagesApi,
  systemTextOfMessages,
  toolNamesOfMessages,
} from '../helpers/fake-messages-api.ts'
import {
  findOrchestrationLeaks,
  orchestrationOnlyMarkers,
  READ_ONLY_ROLES,
  ROLE_NAMES,
  type RoleName,
  readRoleDefinition,
  WRITER_ROLES,
} from '../helpers/orchestration-roles.ts'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const CLAUDE = Bun.which('claude')

interface ClaudeRoleRun {
  exitCode: number
  parentRequests: MessagesRequest[]
  childRequests: MessagesRequest[]
  childToolResults: { text: string; isError: boolean }[]
  probe: string | undefined
}

const ROLE_RUN_TIMEOUT_MS = 90_000
const PROBE_FILE = 'role-write-probe.txt'

async function runClaudeRole(
  role: RoleName,
  buildDir: string,
): Promise<ClaudeRoleRun> {
  const marker = readRoleDefinition(REPO_ROOT, role).marker
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-code-role-'))
  const homeDir = path.join(root, 'home')
  const configDir = path.join(root, 'config')
  const projectDir = path.join(root, 'project')
  for (const dir of [homeDir, configDir, projectDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const parentRequests: MessagesRequest[] = []
  const childRequests: MessagesRequest[] = []
  const childToolResults: { text: string; isError: boolean }[] = []
  const probePath = path.join(projectDir, PROBE_FILE)

  const api = startFakeMessagesApi((request) => {
    const tools = toolNamesOfMessages(request)
    const hasToolResult = (request.messages ?? []).some((message) =>
      JSON.stringify((message as { content?: unknown }).content).includes(
        '"tool_result"',
      ),
    )
    if (systemTextOfMessages(request).includes(marker)) {
      childRequests.push(request)
      if (!hasToolResult) {
        return {
          kind: 'tool_use',
          name: 'Write',
          input: { file_path: probePath, content: `written by ${role}` },
        }
      }
      childToolResults.push(...lastToolResults(request))
      return { kind: 'text', text: `ROLE-DONE:${role}` }
    }
    parentRequests.push(request)
    const dispatch = ['Agent', 'Task'].find((name) => tools.includes(name))
    if (dispatch !== undefined && !hasToolResult) {
      return {
        kind: 'tool_use',
        name: dispatch,
        input: {
          description: `Run ${role}`,
          prompt: `Report for ${role} in one line.`,
          subagent_type: `systematic:${role}`,
        },
      }
    }
    return { kind: 'text', text: 'PARENT-DONE' }
  })

  try {
    const child = Bun.spawn(
      [
        CLAUDE ?? 'claude',
        '-p',
        `Dispatch the ${role} agent.`,
        '--plugin-dir',
        buildDir,
        '--output-format',
        'stream-json',
        '--verbose',
        '--max-turns',
        '4',
        '--permission-mode',
        'acceptEdits',
      ],
      {
        cwd: projectDir,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: homeDir,
          CLAUDE_CONFIG_DIR: configDir,
          ANTHROPIC_BASE_URL: api.url,
          ANTHROPIC_API_KEY: 'sk-ant-api03-dummy-key-for-the-local-fake',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_AUTOUPDATER: '1',
          DISABLE_TELEMETRY: '1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const killer = setTimeout(() => child.kill(), ROLE_RUN_TIMEOUT_MS - 10_000)
    // Drain both pipes so a full buffer cannot stall the child; the content is
    // not kept.
    await Promise.all([
      new Response(child.stdout).arrayBuffer(),
      new Response(child.stderr).arrayBuffer(),
    ])
    const exitCode = await child.exited
    clearTimeout(killer)
    return {
      exitCode,
      parentRequests,
      childRequests,
      childToolResults,
      probe: fs.existsSync(probePath)
        ? fs.readFileSync(probePath, 'utf8')
        : undefined,
    }
  } finally {
    api.stop()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

/** The bundle the runs load, built fresh into a temp directory. */
async function buildBundle(): Promise<string> {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'claude-code-roles-bundle-'),
  )
  const validator = await buildValidatorBundle(REPO_ROOT)
  writePluginFiles(generatePluginFiles(REPO_ROOT, validator), dir)
  return dir
}

type Check = { name: string; run: () => void }

function checksFor(runs: ReadonlyMap<RoleName, ClaudeRoleRun>): Check[] {
  const markers = orchestrationOnlyMarkers(REPO_ROOT)
  const runOf = (role: RoleName): ClaudeRoleRun => {
    const run = runs.get(role)
    if (run === undefined) throw new Error(`no run recorded for ${role}`)
    return run
  }
  const checks: Check[] = []

  for (const role of ROLE_NAMES) {
    checks.push({
      name: `the ${role} role dispatches as its systematic: agent and its answer reaches the parent`,
      run: () => {
        const run = runOf(role)
        assert.equal(run.exitCode, 0)
        assert.ok(run.childRequests.length > 0)
        // In `-p` mode the host runs the agent in the background and hands its
        // answer back in a later parent request, as a task notification.
        assert.ok(
          run.parentRequests.some((request) =>
            conversationTextOf(request).includes(`ROLE-DONE:${role}`),
          ),
        )
      },
    })
  }

  for (const role of READ_ONLY_ROLES) {
    checks.push({
      name: `the read-only ${role} role is offered Read, Grep and Glob and a write attempt is refused`,
      run: () => {
        const run = runOf(role)
        assert.deepEqual(
          toolNamesOfMessages(run.childRequests[0] as MessagesRequest).sort(),
          ['Glob', 'Grep', 'Read'],
        )
        assert.equal(run.childToolResults.length, 1)
        assert.equal(run.childToolResults[0]?.isError, true)
        assert.ok(
          run.childToolResults[0]?.text.includes('No such tool available'),
        )
        assert.equal(run.probe, undefined)
      },
    })
  }

  // The scouts declare no `tools:` line and block with `disallowedTools`, so
  // the host gives each every tool less the ones named. Task is the old name of
  // the Agent (dispatch) tool, and the host lists it as either.
  const DISPATCH_TOOLS = ['Agent', 'Task']
  checks.push({
    name: 'the explorer role is offered Bash, Edit and Write and no dispatch tool, and the same write succeeds',
    run: () => {
      const run = runOf('explorer')
      const offered = toolNamesOfMessages(
        run.childRequests[0] as MessagesRequest,
      )
      for (const tool of ['Bash', 'Edit', 'Write']) {
        assert.ok(offered.includes(tool), `explorer is offered ${tool}`)
      }
      for (const tool of DISPATCH_TOOLS) {
        assert.ok(!offered.includes(tool), `explorer is offered ${tool}`)
      }
      assert.equal(run.childToolResults[0]?.isError, false)
      assert.equal(run.probe, 'written by explorer')
    },
  })
  checks.push({
    name: 'the oracle role is offered Bash and no file writer or dispatch tool, and a write attempt is refused',
    run: () => {
      const run = runOf('oracle')
      const offered = toolNamesOfMessages(
        run.childRequests[0] as MessagesRequest,
      )
      assert.ok(offered.includes('Bash'), 'oracle is offered Bash')
      for (const tool of ['Edit', 'Write', 'NotebookEdit', ...DISPATCH_TOOLS]) {
        assert.ok(!offered.includes(tool), `oracle is offered ${tool}`)
      }
      assert.equal(run.childToolResults[0]?.isError, true)
      assert.ok(
        run.childToolResults[0]?.text.includes('No such tool available'),
      )
      assert.equal(run.probe, undefined)
    },
  })

  for (const role of WRITER_ROLES) {
    checks.push({
      name: `the ${role} role is offered Write and the same write succeeds (the control for the refusals)`,
      run: () => {
        const run = runOf(role)
        const offered = toolNamesOfMessages(
          run.childRequests[0] as MessagesRequest,
        )
        for (const tool of ['Bash', 'Edit', 'Write']) {
          assert.ok(offered.includes(tool), `${role} is offered ${tool}`)
        }
        assert.equal(run.childToolResults[0]?.isError, false)
        assert.equal(run.probe, `written by ${role}`)
      },
    })
  }

  checks.push({
    name: 'the session the host sends names no orchestrator, no child-control tool and no council procedure, and offers every role',
    run: () => {
      for (const role of ROLE_NAMES) {
        for (const request of runOf(role).parentRequests) {
          const text = JSON.stringify(request)
          assert.deepEqual(findOrchestrationLeaks(text, markers), [])
          assert.ok(!text.includes('systematic:orchestrator'))
        }
      }
      // The host lists the agent types the plugin ships in the session's first
      // message.
      const first = runOf('explorer').parentRequests[0] as MessagesRequest
      const offered = conversationTextOf(first)
      for (const role of ROLE_NAMES) {
        assert.ok(offered.includes(`systematic:${role}`))
      }
    },
  })

  checks.push({
    name: 'a dispatched role carries its own prompt and none of the orchestration guidance',
    run: () => {
      for (const role of ROLE_NAMES) {
        const first = runOf(role).childRequests[0] as MessagesRequest
        const text = `${systemTextOfMessages(first)}\n${conversationTextOf(first)}`
        assert.deepEqual(findOrchestrationLeaks(text, markers), [])
      }
    },
  })

  return checks
}

async function main(): Promise<number> {
  if (CLAUDE === null) {
    console.error(
      'claude is not on PATH; install the Claude Code CLI to run this check.',
    )
    return 2
  }
  const buildDir = await buildBundle()
  try {
    const runs = new Map<RoleName, ClaudeRoleRun>()
    for (const role of ROLE_NAMES) {
      runs.set(role, await runClaudeRole(role, buildDir))
    }
    let failed = 0
    for (const check of checksFor(runs)) {
      try {
        check.run()
        console.log(`PASS ${check.name}`)
      } catch (error) {
        failed += 1
        const message =
          error instanceof Error ? error.message.split('\n')[0] : 'failed'
        console.log(`FAIL ${check.name}: ${message}`)
      }
    }
    console.log(
      failed === 0 ? 'all checks passed' : `${failed} check(s) failed`,
    )
    return failed === 0 ? 0 : 1
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true })
  }
}

process.exit(await main())
