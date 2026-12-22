/**
 * Host adapters for the `systematic_search` tool: OpenCode v1 (zod), OpenCode
 * v2 (JSON Schema through the tool transform) and Pi (typebox). Each does host
 * I/O only: pick the start directory, hand over the settings, and map any
 * failure to one fixed line. Validation, ranking, the lifecycle and every byte
 * of the rendered text belong to `runSearch` in `search-core.ts`.
 *
 * No adapter asks for a permission: the tool reads only the project's own
 * `docs/solutions/`, `docs/plans/`, `docs/brainstorms/` and `docs/ideation/`,
 * under a realpath containment check in the corpus loader.
 * Every host schema declares `limit` as a plain integer and states the range
 * in the description, so the core's fixed error is what an out-of-range value
 * gets wherever the host passes it through.
 */

import type { ToolDefinition as PiToolDefinition } from '@earendil-works/pi-coding-agent'
import type { ToolDefinition } from '@opencode-ai/plugin'
import type { Type as TypeBuilder } from 'typebox'
import { z } from 'zod'
import { diagnosticNotice } from './diagnostics.js'
import type { V2Installer } from './opencode-v2.js'
import type { V2ToolDefinition, V2ToolEditor } from './opencode-v2-skills.js'
import {
  KIND_SELECTOR_EXTERNAL,
  runSearch,
  SEARCH_ARG_DESCRIPTIONS,
  SEARCH_ARGS,
  SEARCH_CONFIG_UNREADABLE_NOTE,
  SEARCH_NOTICES,
  SEARCH_TOOL_DESCRIPTION,
  SEARCH_TOOL_NAME,
  type SearchSettings,
} from './search-core.js'
import type { UserLevelConfigDirOptions } from './search-user-config.js'
import { isRecord } from './validation.js'

/** Whether the config leaves the tool on. Only an explicit `enabled: false` removes it. */
export function isSearchEnabled(settings: SearchSettings | undefined): boolean {
  return settings?.enabled !== false
}

/**
 * The one execute path. A missing start directory yields the no-project note
 * and never a guess; any throw (a hostile argument getter included) yields the
 * fixed failure line, with nothing from the error.
 *
 * Only `settings` and `unreadable` are fixed at init. For `kind: "external"`
 * the core reads the allow list, the user sources and the project file again
 * on every call, from the per-call `startDir`, and takes the `config unreadable`
 * note from that read, not from `unreadable`. `configOptions` is the
 * config-directory override that read takes; the hosts leave it out and the
 * reader uses the home directory and `OPENCODE_CONFIG_DIR`.
 */
async function executeSearch(
  args: unknown,
  startDir: string | undefined,
  settings: SearchSettings | undefined,
  unreadable: boolean | undefined,
  configOptions?: UserLevelConfigDirOptions,
): Promise<string> {
  try {
    if (startDir === undefined) return SEARCH_NOTICES.noProject
    const record = isRecord(args) ? args : {}
    const external = record[SEARCH_ARGS.kind] === KIND_SELECTOR_EXTERNAL
    const response = await runSearch(
      {
        query: record[SEARCH_ARGS.query],
        kind: record[SEARCH_ARGS.kind],
        limit: record[SEARCH_ARGS.limit],
      },
      {
        startDir,
        settings,
        configOptions,
        // A user `search` block (or its file) that could not be read at init:
        // built-in results carry the same `config unreadable` note the CLI and
        // the bin print. An external call re-reads the config and decides the
        // note itself, so a repair clears it without a restart.
        ...(unreadable === true &&
          !external && { notes: [SEARCH_CONFIG_UNREADABLE_NOTE] }),
      },
    )
    return response.text
  } catch {
    return SEARCH_NOTICES.failed
  }
}

/** A host-supplied directory counts only when it is a non-empty string. */
function usableDirectory(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

// --- OpenCode v1 -----------------------------------------------------------

export interface SearchToolV1Options {
  readonly settings: SearchSettings | undefined
  /** `config.searchUnreadable`: adds the `config unreadable` note to every result. */
  readonly unreadable?: boolean | undefined
  /** The config directories `kind: "external"` reads per call. Tests use this; the host entry leaves it out. */
  readonly configOptions?: UserLevelConfigDirOptions | undefined
}

export function createSearchTool(options: SearchToolV1Options): ToolDefinition {
  const { settings, unreadable, configOptions } = options
  return {
    description: SEARCH_TOOL_DESCRIPTION,
    // Double-cast for the same reason as the skill tool: the SDK types its args
    // against its own bundled zod, which is nominally incompatible with this
    // package's zod. The SDK's `tool()` is an identity function, so the host
    // consumes the args structurally.
    args: {
      [SEARCH_ARGS.query]: z.string().describe(SEARCH_ARG_DESCRIPTIONS.query),
      [SEARCH_ARGS.kind]: z
        .string()
        .optional()
        .describe(SEARCH_ARG_DESCRIPTIONS.kind),
      [SEARCH_ARGS.limit]: z
        .number()
        .int()
        .optional()
        .describe(SEARCH_ARG_DESCRIPTIONS.limit),
    } as unknown as ToolDefinition['args'],
    async execute(args, context): Promise<string> {
      // `context.directory` is on the 1.19.4 types and on the 1.18.29 floor
      // (the real-host floor lane searches the host project with no other
      // directory to fall back on). A context without it gets the no-project
      // note, never a guess.
      return executeSearch(
        args,
        usableDirectory(context.directory),
        settings,
        unreadable,
        configOptions,
      )
    },
  }
}

// --- OpenCode v2 -----------------------------------------------------------

const V2_INPUT_SCHEMA: V2ToolDefinition['input'] = {
  type: 'object',
  properties: {
    [SEARCH_ARGS.query]: {
      type: 'string',
      description: SEARCH_ARG_DESCRIPTIONS.query,
    },
    [SEARCH_ARGS.kind]: {
      type: 'string',
      description: SEARCH_ARG_DESCRIPTIONS.kind,
    },
    [SEARCH_ARGS.limit]: {
      type: 'integer',
      description: SEARCH_ARG_DESCRIPTIONS.limit,
    },
  },
  required: [SEARCH_ARGS.query],
  additionalProperties: false,
}

/** The part of the v2 plugin context the search tool reads. */
interface V2LocationContext {
  readonly location?: { readonly directory?: unknown } | undefined
}

/**
 * The Code Mode catalog copy of the search. A script reaches it as
 * `tools.systematic.code.search`. The namespace is `systematic.code`, never
 * `systematic`: the host keys a tool on `<namespace>_<name>` with dots turned
 * into underscores, and `systematic` + `search` would be `systematic_search`,
 * the direct tool's id, which the later registration would replace.
 */
export const SEARCH_CODE_NAMESPACE = 'systematic.code'
export const SEARCH_CODE_TOOL_NAME = 'search'
/** The id the host registers the copy under (`SEARCH_CODE_NAMESPACE` with dots as underscores, then the name). */
export const SEARCH_CODE_TOOL_ID = `${SEARCH_CODE_NAMESPACE.replaceAll('.', '_')}_${SEARCH_CODE_TOOL_NAME}`

function createV2SearchTool(
  ctx: V2LocationContext,
  settings: SearchSettings | undefined,
  unreadable: boolean | undefined,
): V2ToolDefinition {
  return {
    name: SEARCH_TOOL_NAME,
    description: SEARCH_TOOL_DESCRIPTION,
    input: V2_INPUT_SCHEMA,
    // Without this the tool is reachable only through Code Mode.
    options: { codemode: false },
    async execute(input) {
      // Read per call. `process.cwd()` would search whichever project the
      // editor happened to start in, so an absent directory is a note.
      const startDir = usableDirectory(ctx.location?.directory)
      return {
        content: await executeSearch(input, startDir, settings, unreadable),
        metadata: {},
      }
    },
  }
}

/**
 * The catalog copy of `direct`: same description, input and `execute`, under
 * the `systematic.code` namespace. Its `permission` is the direct tool's name,
 * so a deny on `systematic_search` hides both.
 */
function createV2SearchCodeTool(direct: V2ToolDefinition): V2ToolDefinition {
  return {
    name: SEARCH_CODE_TOOL_NAME,
    description: direct.description,
    input: direct.input,
    options: {
      namespace: SEARCH_CODE_NAMESPACE,
      permission: SEARCH_TOOL_NAME,
      codemode: true,
    },
    execute: direct.execute,
  }
}

/**
 * Takes the catalog copy out of a request's direct tool list. An agent that
 * cannot run `execute` is offered every Code Mode tool directly, and the copy
 * would then sit beside `systematic_search`; it exists only for scripts. The
 * edit is in place on the host's tool map, as the sketcher hook does, and
 * touches no other key.
 */
function dropSearchCodeTool(event: unknown): void {
  if (isRecord(event) && isRecord(event.tools)) {
    delete event.tools[SEARCH_CODE_TOOL_ID]
  }
}

/**
 * Registers `systematic_search` through the v2 tool transform, and with it the
 * catalog copy `tools.systematic.code.search` that Code Mode scripts call. A
 * name another plugin already holds is left alone and reported once; the copy
 * follows the direct tool, so it is not registered beside another plugin's
 * `systematic_search`. A `context` and a `compaction` hook keep the copy out of
 * the direct tool list of an agent that cannot run `execute`. The hooks register
 * first and the copy is added only if they did, so it is never published
 * without them; they remove the id only while this installer's own copy is the
 * one registered, so a tool another plugin holds under that id is never
 * touched. Nothing registers when `search.enabled` is false.
 */
export const installSearch: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  const settings = snapshot.config.search
  const unreadable = snapshot.config.searchUnreadable
  if (!isSearchEnabled(settings)) return
  const reported = new Set<string>()
  // Set where the transform adds the copy, which the host may apply after
  // this installer returns, so the hooks read it per request.
  let ownsCopy = false

  // `none`: a request it fails on lists one tool more and loses nothing.
  const dropCopy = guard.sync(
    'search catalog copy hook',
    'none',
    (event: unknown) => {
      if (ownsCopy) dropSearchCodeTool(event)
    },
  )
  let hooksRegistered = true
  for (const kind of ['context', 'compaction'] as const) {
    const registered = await guard.async(
      `search catalog copy ${kind} hook registration`,
      'degraded',
      async () => {
        await ctx.session.hook(kind, dropCopy)
        return true
      },
    )()
    if (registered !== true) hooksRegistered = false
  }

  const toolTransform = guard.sync(
    'search tool transform',
    'degraded',
    (editor: V2ToolEditor) => {
      if (editor.get(SEARCH_TOOL_NAME) !== undefined) {
        if (!reported.has(SEARCH_TOOL_NAME)) {
          reported.add(SEARCH_TOOL_NAME)
          report(
            `tool "${SEARCH_TOOL_NAME}" is already registered by another plugin; not registering the bundled one`,
            diagnosticNotice('fixable', 'tool-name-taken', SEARCH_TOOL_NAME),
          )
        }
        return
      }
      const direct = createV2SearchTool(ctx, settings, unreadable)
      editor.add(direct)
      // Without the hooks the copy would sit in the direct tool list of an
      // agent that cannot run `execute`.
      if (!hooksRegistered) return
      if (editor.get(SEARCH_CODE_TOOL_ID) !== undefined) {
        ownsCopy = false
        if (!reported.has(SEARCH_CODE_TOOL_ID)) {
          reported.add(SEARCH_CODE_TOOL_ID)
          // `none`: the direct tool still searches.
          report(
            `tool "${SEARCH_CODE_TOOL_ID}" is already registered by another plugin; not registering the bundled Code Mode copy`,
            diagnosticNotice(
              'none',
              'code-tool-name-taken',
              SEARCH_CODE_TOOL_ID,
            ),
          )
        }
        return
      }
      // No `editor.namespace(...)` call: it replaces whatever description the
      // namespace already has and the editor cannot read one back.
      editor.add(createV2SearchCodeTool(direct))
      ownsCopy = true
    },
  )

  await guard.async('search tool registration', 'degraded', () =>
    ctx.tool.transform(toolTransform),
  )()
}

// --- Pi --------------------------------------------------------------------

function buildPiParameters(Type: typeof TypeBuilder) {
  return Type.Object({
    [SEARCH_ARGS.query]: Type.String({
      description: SEARCH_ARG_DESCRIPTIONS.query,
    }),
    [SEARCH_ARGS.kind]: Type.Optional(
      Type.String({ description: SEARCH_ARG_DESCRIPTIONS.kind }),
    ),
    [SEARCH_ARGS.limit]: Type.Optional(
      Type.Integer({ description: SEARCH_ARG_DESCRIPTIONS.limit }),
    ),
  })
}

export interface SearchToolPiOptions {
  readonly settings: SearchSettings | undefined
  /** `config.searchUnreadable`: adds the `config unreadable` note to every result. */
  readonly unreadable?: boolean | undefined
  /** The config directories `kind: "external"` reads per call. Tests use this; `src/pi.ts` leaves it out. */
  readonly configOptions?: UserLevelConfigDirOptions | undefined
  /**
   * typebox's `Type` builder, supplied by the Pi entry. This module is also
   * imported by the OpenCode entries, and typebox is an optional peer that only
   * Pi installs, so it must not be a runtime import here: the OpenCode bundle
   * would carry a copy of it.
   */
  readonly Type: typeof TypeBuilder
}

/**
 * The Pi definition. `src/pi.ts` registers it for the parent session and hands
 * the same object to delegates as a custom tool, so both run one execute path.
 * The start directory is the per-call `ctx.cwd`, which in a delegate is the
 * delegate session's own cwd. The return type is the SDK's default, unnarrowed
 * definition: a narrowed one is not assignable to `customTools` (its renderers
 * take typed arguments), and `executeSearch` validates the raw arguments itself.
 */
export function createPiSearchTool(
  options: SearchToolPiOptions,
): PiToolDefinition {
  const { settings, unreadable, configOptions, Type } = options
  return {
    name: SEARCH_TOOL_NAME,
    label: 'Systematic Search',
    description: SEARCH_TOOL_DESCRIPTION,
    promptSnippet:
      'Use `systematic_search` to find past learnings (docs/solutions), plans, brainstorms and ideation (docs/plans, docs/brainstorms, docs/ideation). Pass kind "all" to search them together, or kind "external" to search the external decision sources the user allowed.',
    parameters: buildPiParameters(Type),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const text = await executeSearch(
        params,
        usableDirectory(ctx.cwd),
        settings,
        unreadable,
        configOptions,
      )
      return { content: [{ type: 'text', text }], details: undefined }
    },
  }
}
