import type { Plugin } from '@opencode/plugin'
import type { DeclaredRouting, PlannedCommand } from './asset-plan.js'
import {
  type DiagnosticNotice,
  type DiagnosticReporter,
  diagnosticNotice,
} from './diagnostics.js'
import type { V2Installer } from './opencode-v2.js'
import { substituteSkillArguments } from './skill-resolver.js'

/**
 * Systematic commands on OpenCode v2.
 *
 * A v2 plugin command receives the text typed after its name, untouched, and
 * submits its own prompt. So this module does what OpenCode's own command path
 * does for a stored command's text: expand `$ARGUMENTS` and `$1..$N`, then
 * submit one prompt on the invoking session with the invocation's delivery and
 * attachments. It never runs `!`-backtick blocks; their text stays literal in
 * the prompt.
 *
 * It does not route. A v2 plugin command cannot choose an agent or a model for
 * its prompt, and switching the session around the turn leaves the user's
 * session changed. A bundled command that declares `agent`, `model` or
 * `subtask` is refused with a message instead; OpenCode commands written in
 * Markdown or JSON can do that routing. A discovered skill is never refused: its
 * routing fields are dropped with a note and it runs on the invoking session.
 */

type CommandEditor = Parameters<
  Parameters<Plugin.Context['command']['transform']>[0]
>[0]
export type V2CommandDefinition = Parameters<CommandEditor['add']>[0]
type Invocation = Parameters<V2CommandDefinition['execute']>[0]

export interface CommandRuntime {
  ctx: Plugin.Context
  report: DiagnosticReporter
  /** Diagnostics already written, so a command run twice reports once. */
  reported: Set<string>
}

export function createCommandRuntime(
  ctx: Plugin.Context,
  report: DiagnosticReporter,
): CommandRuntime {
  return { ctx, report, reported: new Set() }
}

function reportOnce(
  runtime: CommandRuntime,
  key: string,
  message: string,
  notice: DiagnosticNotice,
) {
  if (runtime.reported.has(key)) return
  runtime.reported.add(key)
  runtime.report(message, notice)
}

/** The first routing field a command declares, which v2 cannot honor. */
function declaredRouting(
  planned: PlannedCommand,
): 'agent' | 'model' | 'subtask' | undefined {
  if (planned.agent !== undefined) return 'agent'
  if (planned.model !== undefined) return 'model'
  if (planned.subtask !== undefined) return 'subtask'
  return undefined
}

function refusalMessage(name: string, field: string): string {
  return `Systematic command "${name}" declares ${field}, which OpenCode v2 plugin commands cannot route. Define it as an OpenCode command in Markdown or JSON to choose its agent or model.`
}

/**
 * A discovered skill is the user's own, often written for another agent
 * harness, so its routing fields are not a promise Systematic made. They never reach the
 * command (the plan keeps them apart), the command runs on the invoking session
 * as it is, and this note says what was ignored. Only a bundled command that
 * declares routing is refused.
 */
function ignoredRoutingMessage(
  name: string,
  declared: DeclaredRouting,
): string {
  const fields = (['agent', 'model', 'subtask'] as const).filter(
    (field) => declared[field] !== undefined,
  )
  return `skill "${name}" declares ${fields.join(', ')}, which OpenCode v2 plugin commands cannot route; it is ignored and the skill runs as it is. Write an OpenCode command in Markdown or JSON to route it.`
}

/** The line is too long for a toast: the name and the remedy, in fewer words. */
function ignoredRoutingToast(name: string): string {
  return `skill "${name}" declares routing that is ignored. Write an OpenCode command in Markdown or JSON to route it.`
}

async function submit(
  runtime: CommandRuntime,
  planned: PlannedCommand,
  invocation: Invocation,
): Promise<void> {
  // The text is exactly what was typed after the name; expanding it is ours.
  const text = substituteSkillArguments(
    planned.template,
    invocation.prompt.text,
  )
  const { files, agents, skills } = invocation.prompt
  await runtime.ctx.session.prompt({
    sessionID: invocation.sessionID,
    text,
    files,
    agents,
    skills,
    delivery: invocation.delivery,
  })
}

/**
 * One command. A failure in `execute` is written to the log and thrown on: the
 * host turns it into an error for whoever ran the command and keeps the plugin
 * loaded, so the user hears about it. Swallowing it would not.
 */
export function buildCommand(
  runtime: CommandRuntime,
  name: string,
  planned: PlannedCommand,
): V2CommandDefinition {
  return {
    name,
    ...(planned.description === undefined
      ? {}
      : { description: planned.description }),
    async execute(invocation) {
      const field = declaredRouting(planned)
      if (field !== undefined) {
        const message = refusalMessage(name, field)
        // `none`: whoever ran the command is told by the throw.
        reportOnce(
          runtime,
          `refused:${name}`,
          message,
          diagnosticNotice('none', 'command-routing-refused', name),
        )
        throw new Error(message)
      }
      try {
        await submit(runtime, planned, invocation)
      } catch (error) {
        runtime.report(
          `command "${name}" failed: ${error instanceof Error ? error.message : 'unknown error'}`,
          diagnosticNotice('none', 'command-failed', name),
        )
        throw error
      }
    },
  }
}

export const installCommands: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  // A plugin command with a built-in's name replaces it. The built-ins are
  // visible now; commands from the user's own config are applied after the
  // plugin transforms and replace ours instead.
  const builtIns =
    (await guard.async(
      'command list',
      'none',
      async () =>
        new Set((await ctx.command.list()).data.map((entry) => entry.name)),
    )()) ?? new Set<string>()

  const runtime = createCommandRuntime(ctx, report)
  const transform = guard.sync(
    'command transform',
    'degraded',
    (editor: CommandEditor) => {
      for (const [name, planned] of Object.entries(snapshot.plan.commands)) {
        if (builtIns.has(name)) {
          reportOnce(
            runtime,
            `built-in:${name}`,
            `command "${name}" has the name of a built-in command; not registering the bundled one`,
            diagnosticNotice('fixable', 'command-name-built-in', name),
          )
          continue
        }
        guard.sync(`command "${name}"`, 'degraded', () => {
          editor.add(buildCommand(runtime, name, planned))
        })()
        const declared = snapshot.plan.discoveredRouting[name]
        if (declared !== undefined) {
          reportOnce(
            runtime,
            `ignored-routing:${name}`,
            ignoredRoutingMessage(name, declared),
            diagnosticNotice(
              'fixable',
              'skill-routing-ignored',
              name,
              undefined,
              ignoredRoutingToast(name),
            ),
          )
        }
      }
    },
  )
  await guard.async('command registration', 'degraded', () =>
    ctx.command.transform(transform),
  )()
}
