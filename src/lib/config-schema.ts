/**
 * Zod schema for the user-facing `systematic.json` / `systematic.jsonc` config.
 *
 * ## Zod 4 API notes (verified against zod@4.4.3 during implementation)
 *
 * - `z.toJSONSchema(schema, { target: 'draft-7' })` produces draft-07 JSON Schema.
 * - `.default(value)` DOES round-trip into JSON Schema `default`.
 * - `.meta({ description, examples })` attaches documentation metadata visible in
 *   JSON Schema output and via `schema.description`.
 * - `z.object().strict()` rejects unknown keys with `unrecognized_keys` issues that
 *   include the offending key names and the path to the containing object.
 * - `z.record(keySchema, valueSchema)` is the canonical 2-arg form (Zod 4 types
 *   require both key and value schemas). A single-arg overload works at runtime
 *   but is not reflected in the type declarations for this Zod 4 minor.
 */

import { z } from 'zod'
import { OPENCODE_AGENT_COLOR_TOKENS } from './agent-colors.js'
import {
  BUNDLED_AGENT_NAMES,
  BUNDLED_AGENT_QUALIFIED_IDS,
  BUNDLED_SKILL_NAMES,
} from './bundled-names.js'
import {
  CONNECT_GROUP_NAME_PATTERN,
  isGithubOwnerRepo,
  isPinKey,
  MAX_ALLOW_PROJECT_LENGTH,
  MAX_ALLOW_PROJECTS,
  MAX_CONNECT_GROUPS,
  MAX_CONNECT_PINS,
  MAX_PIN_FILE_LENGTH,
  MAX_PIN_KEY_LENGTH,
  PIN_FILE_PATTERN,
} from './connect-config.js'
import {
  REMOVED_BUNDLED_AGENT_NAMES,
  REMOVED_BUNDLED_SKILL_NAMES,
} from './removed-names.js'
import { SearchSettingsSchema } from './search-user-config.js'

const permissionSettingSchema = z.enum(['ask', 'allow', 'deny'] as const)

const permissionRuleSchema = z.union([
  permissionSettingSchema,
  z.record(z.string(), permissionSettingSchema),
])

const permissionSchema = z.record(z.string(), permissionRuleSchema).meta({
  description: 'Permission overrides per tool',
  examples: [{ edit: 'allow', bash: { curl: 'allow', rm: 'deny' } }],
})

const MODEL_FORMAT_MESSAGE =
  'must be in provider/model format (e.g., "anthropic/claude-sonnet-5-5")'

/**
 * Pattern for provider/model format.
 * Provider: one or more non-whitespace, non-slash chars (e.g., "anthropic", "openai").
 * Model: one or more non-whitespace chars — may contain slashes for multi-segment
 *        paths such as "openrouter/anthropic/claude-sonnet-5-5".
 *
 * This is an exact regex translation of the original isValidModelFormat check:
 * "no whitespace anywhere, at least one char before the first slash, at least one
 * char after it." Using .regex() instead of .refine() so the constraint round-trips
 * into JSON Schema as a `pattern` field and IDEs can validate model strings.
 */
const MODEL_FORMAT_REGEX = /^[^\s/]+\/\S+$/

const modelSchema = z
  .string()
  .min(1)
  .regex(MODEL_FORMAT_REGEX, MODEL_FORMAT_MESSAGE)
  .nullable()
  .meta({
    description:
      'Model identifier in provider/model format, or null to inherit parent model. `provider/model#variant` means the same as a separate `variant`; a suffix that is malformed, or beside a separate `variant`, is ignored and reported.',
    examples: [
      'anthropic/claude-sonnet-5-5',
      'anthropic/claude-opus-5-5#high',
      null,
    ],
  })

// The `pi` block has no `variant`, so its `model` describes a suffix its own way.
const piModelSchema = modelSchema.meta({
  description:
    'Model identifier in provider/model format, or null to inherit parent model. Pi takes no variant, so a `#variant` suffix here is ignored and reported.',
  examples: ['anthropic/claude-sonnet-5-5', null],
})

const MAX_VARIANT_LENGTH = 128

/** A model string read as OpenCode v2 reads `provider/model#variant`. */
export type ParsedModelString =
  | { readonly kind: 'bare'; readonly model: string }
  | {
      readonly kind: 'pair'
      readonly model: string
      readonly variant: string
    }
  | {
      readonly kind: 'bad-suffix'
      readonly model: string
      readonly reason: string
    }
  | { readonly kind: 'unreadable'; readonly reason: string }

/**
 * The only reader of `#` in a model string. The provider ends at the first `/`,
 * the variant starts at the first `#` after it, the model id may hold more `/`,
 * and no part is empty or holds `#`. A string with no `#` is returned as is.
 */
export function parseModelString(value: string): ParsedModelString {
  if (!value.includes('#')) return { kind: 'bare', model: value }
  const providerEnd = value.indexOf('/')
  if (providerEnd <= 0) {
    return { kind: 'unreadable', reason: 'there is no provider before "/"' }
  }
  if (value.slice(0, providerEnd).includes('#')) {
    return { kind: 'unreadable', reason: 'the provider contains "#"' }
  }
  const variantStart = value.indexOf('#', providerEnd + 1)
  if (variantStart === providerEnd + 1) {
    return { kind: 'unreadable', reason: 'the model id before "#" is empty' }
  }
  // The provider holds no `#` and `value` does, so one follows the `/`.
  const model = value.slice(0, variantStart)
  const variant = value.slice(variantStart + 1)
  const badSuffix = (reason: string): ParsedModelString => ({
    kind: 'bad-suffix',
    model,
    reason,
  })
  if (variant === '') return badSuffix('the variant after "#" is empty')
  if (variant.includes('#')) return badSuffix('it has a second "#"')
  if (variant.length > MAX_VARIANT_LENGTH) {
    return badSuffix(
      `the variant after "#" is longer than ${MAX_VARIANT_LENGTH} characters`,
    )
  }
  return { kind: 'pair', model, variant }
}

const variantSchema = z
  .string()
  .min(1)
  .max(
    MAX_VARIANT_LENGTH,
    `variant must be at most ${MAX_VARIANT_LENGTH} characters`,
  )
  .regex(/^\S+$/, 'must be a non-empty string without whitespace')
  .meta({
    description: 'Model variant identifier',
    examples: ['v2', 'extended'],
  })

const temperatureSchema = z
  .number()
  .min(0)
  .meta({
    description: 'Sampling temperature (≥0; 0 = deterministic)',
    examples: [0.1, 0.7, 0],
  })

const topPSchema = z
  .number()
  .min(0)
  .max(1)
  .meta({
    description: 'Nucleus sampling parameter (0 to 1)',
    examples: [0.9, 0.1, 1],
  })

const modeSchema = z.enum(['subagent', 'primary', 'all'] as const).meta({
  description: 'Agent execution mode',
  examples: ['subagent', 'primary', 'all'],
})

/**
 * The removed `workflow_guard` setting. The workflow guard no longer exists,
 * so the key is accepted with any value and then ignored: a config written
 * for an older release still loads, and the loader warns once per file that
 * carries it (see `REMOVED_CONFIG_KEYS`). It stays a property of the schema
 * so editors do not flag an unmigrated config, and carries a deprecated
 * marker so they can say why. The top-level object stays strict, so a
 * misspelling of the key is still rejected.
 */
const removedWorkflowGuardSchema = z.unknown().optional().meta({
  description:
    'Removed. The workflow guard no longer exists, so this setting has no effect and is ignored. Delete it from your config to silence the warning it triggers.',
  deprecated: true,
})

/**
 * Color schema as a union of named tokens and hex literals.
 * Using z.union() + z.enum() + .regex() instead of .refine() so both branches
 * round-trip into JSON Schema as anyOf:[{enum:[...]},{pattern:"..."}].
 * This lets IDEs validate color values against the published schema.
 * Only 6-digit hex is accepted (#RRGGBB) — matches isValidAgentColor in agent-colors.ts.
 */
const colorSchema = z
  .union([
    z.enum(OPENCODE_AGENT_COLOR_TOKENS),
    z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'must be a 6-digit hex color (#RRGGBB)'),
  ])
  .meta({
    description:
      'Agent color — named token from OpenCode or 6-digit hex color (#RRGGBB)',
    examples: ['primary', '#ff6600'],
  })

const stepsSchema = z
  .number()
  .int()
  .positive()
  .meta({
    description: 'Maximum execution steps (positive integer)',
    examples: [10, 50],
  })

const hiddenSchema = z.boolean().meta({
  description: 'Hide agent from UI',
  examples: [true, false],
})

const disableSchema = z.boolean().meta({
  description: 'Disable this agent overlay',
  examples: [true, false],
})

const skillsSchema = z.array(z.string().min(1)).meta({
  description: 'Skills enabled for this agent',
  examples: [['ce:plan', 'ce:review']],
})

/**
 * Tag an overlay field as "any trust level" — settable by any config source.
 */
function trustAny<T extends z.ZodType>(schema: T): T {
  return schema.meta({ trust: 'any' }) as T
}

/**
 * Tag an overlay field as "project-or-higher" — only user-level or
 * custom-level config sources may set this field. The tagged set is kept in
 * agreement with `SECURITY_OVERLAY_FIELDS` below by the regression tests in
 * tests/unit/config-schema.test.ts.
 */
function trustProtected<T extends z.ZodType>(schema: T): T {
  return schema.meta({ trust: 'project-or-higher' }) as T
}

// A written fragment -- a category overlay, a profile bundle entry, or a
// harness block -- may legitimately set a qualifier (`variant` here;
// `pi.thinking` on the Pi block) with no model anywhere in that same
// fragment, since the model may come from a different layer in the merge
// chain (e.g. a profile sets `pi.thinking` while the user's base config
// supplies the model). A single fragment's parse-time schema cannot see
// the merged result, so the invariant lives entirely post-merge in
// `src/lib/routing-resolver.ts`'s `qualifierResolvesWithoutModel` (opencode
// `variant` only -- Pi's `thinking` is independent of `model` by design;
// see that function's doc comment).

const piSubagentsThinkingSchema = z
  .enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const)
  .meta({
    description:
      'pi-subagents reasoning effort level for exported persona frontmatter',
    examples: ['off', 'medium', 'high'],
  })

const OpencodeHarnessBlockSchema = z
  .object({
    model: trustProtected(modelSchema).optional(),
    variant: trustProtected(variantSchema).optional(),
  })
  .strict()
  .meta({
    description:
      'OpenCode-specific routing block. When present, model/variant here override the flat model/variant fields for OpenCode only; the flat fields remain the harness-neutral default and still apply to Pi. `variant` is bound to whichever layer supplies `model`: it is used only from that layer or a more specific one, and is dropped when a more specific layer sets (or nulls) `model` without repeating the variant. A `variant` with no `model` anywhere in the merged overlay is a config-load error raised by the routing resolver, not a parse-time error.',
    examples: [
      { model: 'anthropic/claude-opus-5-5', variant: 'high' },
      { model: null },
    ],
  })

const PiHarnessBlockSchema = z
  .object({
    model: trustProtected(piModelSchema).optional(),
    thinking: trustProtected(piSubagentsThinkingSchema).optional(),
  })
  .strict()
  .meta({
    description:
      "Pi-specific routing block. When present, model/thinking here override the flat model field and the legacy `pi_subagents.<name>.thinking` value for Pi only; the flat model field remains the harness-neutral default and still applies to OpenCode. Unlike OpenCode's `variant`, `thinking` is independent of `model`: it applies to whatever model the delegate ends up running, including one inherited from the parent session, so `thinking` with no `model` anywhere in the merged overlay is valid and never a config-load error.",
    examples: [
      { model: 'anthropic/claude-opus-5-5', thinking: 'high' },
      { model: null },
    ],
  })

export const AgentOverlaySchema = z
  .object({
    model: trustProtected(modelSchema).optional(),
    variant: trustProtected(variantSchema).optional(),
    temperature: trustAny(temperatureSchema).optional(),
    top_p: trustAny(topPSchema).optional(),
    mode: modeSchema.optional(),
    color: colorSchema.optional(),
    steps: stepsSchema.optional(),
    hidden: hiddenSchema.optional(),
    disable: disableSchema.optional(),
    skills: trustProtected(skillsSchema).optional(),
    permission: trustProtected(permissionSchema).optional(),
    opencode: trustProtected(OpencodeHarnessBlockSchema).optional(),
    pi: trustProtected(PiHarnessBlockSchema).optional(),
  })
  .strict()
  .meta({
    description: 'Per-agent configuration overlay',
    examples: [
      {
        model: 'anthropic/claude-opus-5-5',
        temperature: 0.1,
        mode: 'subagent',
      },
      {
        opencode: { model: 'anthropic/claude-opus-5-5', variant: 'high' },
        pi: { model: 'anthropic/claude-opus-5-5', thinking: 'high' },
      },
    ],
  })

export const CategoryOverlaySchema = z
  .object({
    model: trustProtected(modelSchema).optional(),
    variant: trustProtected(variantSchema).optional(),
    temperature: trustAny(temperatureSchema).optional(),
    top_p: trustAny(topPSchema).optional(),
    mode: modeSchema.optional(),
    color: colorSchema.optional(),
    steps: stepsSchema.optional(),
    hidden: hiddenSchema.optional(),
    skills: trustProtected(skillsSchema).optional(),
    permission: trustProtected(permissionSchema).optional(),
    opencode: trustProtected(OpencodeHarnessBlockSchema).optional(),
    pi: trustProtected(PiHarnessBlockSchema).optional(),
  })
  .strict()
  .meta({
    description:
      'Per-category configuration overlay (same fields as agent minus disable)',
    examples: [
      { model: 'anthropic/claude-opus-5-5', temperature: 0.1 },
      { opencode: { variant: 'high' }, pi: { thinking: 'high' } },
    ],
  })

// ── profiles (named routing-only overlay bundles) ──────────────────────────

/**
 * Routing-only projection of the agent/category overlay fields, permitted
 * inside a named `profiles` bundle. Deliberately excludes every non-routing
 * field (`mode`, `color`, `steps`, `hidden`, `disable`, `skills`,
 * `permission`) so a profile cannot smuggle in UI/execution/permission
 * changes through the profile-selection mechanism — only the fields a
 * profile exists to carry: model, variant/thinking, and sampling knobs.
 */
export const ProfileOverlaySchema = z
  .object({
    model: trustProtected(modelSchema).optional(),
    variant: trustProtected(variantSchema).optional(),
    temperature: trustAny(temperatureSchema).optional(),
    top_p: trustAny(topPSchema).optional(),
    opencode: trustProtected(OpencodeHarnessBlockSchema).optional(),
    pi: trustProtected(PiHarnessBlockSchema).optional(),
  })
  .strict()
  .meta({
    description:
      'Routing-only overlay fields permitted inside a named profile bundle entry: model, variant, temperature, top_p, and the opencode/pi harness blocks. Non-routing fields (permission, skills, mode, hidden, disable, steps, color) are rejected.',
    examples: [
      { model: 'anthropic/claude-opus-5-5' },
      { opencode: { variant: 'high' }, pi: { thinking: 'high' } },
    ],
  })

/**
 * Build a profile bundle schema keyed the same way the top-level
 * `agents`/`categories` fields are keyed, so a typo in a profile's agent
 * key is rejected at PARSE time -- exactly like a typo in the top-level
 * `agents` overlay is -- for every source that may define `profiles`
 * (custom and user alike), without needing a separate runtime check.
 * `agents` mirrors the top-level `agents` field exactly: a strict object
 * enumerating both bare and qualified (`category/name`) bundled agent
 * names. `categories` mirrors the top-level `categories` field, which is a
 * free-form `z.record` (bundled categories are not enumerated in a static
 * generated list the way qualified agent ids are), so category-key
 * validation still happens at runtime load (`assertAllProfileBundlesAreValid`).
 */
function createProfileBundleSchema(
  agentNames: readonly string[],
  qualifiedAgentIds: readonly string[],
) {
  return z
    .object({
      agents: z
        .object(
          Object.fromEntries(
            [...agentNames, ...qualifiedAgentIds].map((name) => [
              name,
              ProfileOverlaySchema.optional(),
            ]),
          ) as Record<string, z.ZodOptional<typeof ProfileOverlaySchema>>,
        )
        .strict()
        .optional()
        .meta({
          description:
            'Per-agent routing overlays for this profile, keyed by bundled agent name (bare or qualified category/name), using the same routing-only field set as every profile entry. Unknown keys are rejected with a Zod parse error.',
          examples: [
            { 'correctness-reviewer': { model: 'openai/gpt-6-astra' } },
          ],
        }),
      categories: z
        .record(z.string(), ProfileOverlaySchema)
        .optional()
        .meta({
          description:
            'Per-category routing overlays for this profile, keyed by category name, using the same routing-only field set as every profile entry.',
          examples: [{ review: { model: 'anthropic/claude-opus-5-5' } }],
        }),
    })
    .strict()
    .meta({
      description:
        'A named routing-only overlay bundle. Entries under agents/categories have the same shape as the top-level agents/categories overlays, restricted to routing fields.',
      examples: [
        {
          agents: { fixer: { model: 'anthropic/claude-opus-5-5' } },
          categories: { review: { pi: { thinking: 'high' } } },
        },
      ],
    })
}

const profileSchema = z
  .string()
  .min(1)
  .nullable()
  .optional()
  .meta({
    description:
      "Selects a named entry from this source's profiles map as the routing overlay bundle to apply. null explicitly selects the base config (no profile), which still wins over a lower-priority source's selection. Omitting the field entirely defers the decision to a lower-priority source.",
    examples: ['personal', null],
  })

// ── pi_subagents overlay (Pi-native export fields; see pi-subagents-export.ts) ──

const piSubagentsMaxTurnsSchema = z
  .number()
  .int()
  .nonnegative()
  .meta({
    description:
      'pi-subagents maximum turns for a delegated persona (0 = unlimited)',
    examples: [0, 10, 25],
  })

const piSubagentsToolsSchema = z
  .string()
  .min(1)
  .meta({
    description:
      'pi-subagents comma-selector tool string (built-ins, */all/none, or extension selectors)',
    examples: ['*', 'read,grep,glob', 'none'],
  })

const piSubagentsSkillsSchema = z
  .union([z.literal(true), z.string().min(1)])
  .meta({
    description:
      'pi-subagents skills selector: true (all) or a comma-separated list of skill names',
    examples: [true, 'ce:plan,ce:review'],
  })

export const PiSubagentsAgentOverlaySchema = z
  .object({
    thinking: trustProtected(piSubagentsThinkingSchema).optional(),
    max_turns: trustAny(piSubagentsMaxTurnsSchema).optional(),
    tools: trustProtected(piSubagentsToolsSchema).optional(),
    skills: trustProtected(piSubagentsSkillsSchema).optional(),
  })
  .strict()
  .meta({
    description:
      'Per-agent pi-subagents export overlay (Pi-native fields only; no model)',
    examples: [{ thinking: 'high', max_turns: 10 }],
  })

export const PiSubagentsCategoryOverlaySchema =
  PiSubagentsAgentOverlaySchema.meta({
    description:
      'Per-category pi-subagents export overlay (Pi-native fields only; no model)',
    examples: [{ thinking: 'medium' }],
  })

export const PiSubagentsSchema = z
  .object({
    categories: z
      .record(z.string(), PiSubagentsCategoryOverlaySchema)
      .default({})
      .meta({
        description:
          'Per-category pi-subagents export overlays keyed by category name',
        examples: [{ research: { thinking: 'high' } }, {}],
      }),
    agents: z
      .record(z.string(), PiSubagentsAgentOverlaySchema)
      .default({})
      .meta({
        description:
          'Per-agent pi-subagents export overlays keyed by bundled agent name',
        examples: [{ 'repo-research-analyst': { max_turns: 10 } }, {}],
      }),
  })
  .strict()
  .default({ categories: {}, agents: {} })
  .meta({
    description:
      'Pi-native pi-subagents export field overlays (thinking, max_turns, tools, skills). Category values apply first; per-agent values override. No model field — model stays in the categories/agents overlay.',
    examples: [
      {
        categories: { research: { thinking: 'high' } },
        agents: { 'repo-research-analyst': { max_turns: 10 } },
      },
    ],
  })

/**
 * Fields in PiSubagentsAgentOverlaySchema/PiSubagentsCategoryOverlaySchema that
 * require a project-or-higher trust source. Project config cannot grant
 * `thinking`, `tools`, or `skills` to an exported persona; `max_turns` is
 * trust-any. This is the single definition. `src/lib/config.ts` imports it
 * rather than keeping a copy.
 */
export const PI_SUBAGENTS_PROTECTED_FIELDS: readonly string[] = [
  'thinking',
  'tools',
  'skills',
] as const

export const BootstrapSchema = z
  .object({
    enabled: z
      .boolean()
      .default(true)
      .meta({
        description:
          'Enable bootstrap prompt injection into every conversation',
        examples: [true, false],
      }),
    file: z
      .string()
      .optional()
      .meta({
        description: 'Path to a custom bootstrap prompt file',
        examples: ['~/.config/opencode/bootstrap.md'],
      }),
  })
  .strict()
  .meta({
    description: 'Bootstrap prompt configuration',
    examples: [{ enabled: true }, { enabled: false }],
  })

/**
 * The `connect` block. Every field is user-only, so the block as a whole is
 * tagged `project-or-higher`. `connect-config.ts` reads it with plain guards
 * (the helper bundle cannot carry zod) and a test pins the two to the same
 * accept and reject set.
 */
const ConnectSettingsSchema = trustProtected(
  z
    .object({
      allow_projects: z
        .array(z.string().min(1).max(MAX_ALLOW_PROJECT_LENGTH))
        .max(MAX_ALLOW_PROJECTS)
        .optional()
        .meta({
          description: `Main repository roots that \`ce:connect\` may read for contradictions and transferable lessons. Each entry is an absolute or \`~\`-prefixed path to the root of a repository checkout, not a subdirectory and not a linked worktree. At most ${MAX_ALLOW_PROJECTS} entries; an entry that matches no repository is reported by the run and does not widen the list. The lists in user, user.local, custom and custom.local config are merged as a union. Omitted or empty, it allows no project.`,
          examples: [['~/src/github.com/me/app', '/srv/checkouts/shared-lib']],
        }),
      groups: z
        .record(
          z.string().regex(CONNECT_GROUP_NAME_PATTERN),
          z
            .array(z.string().min(1).max(MAX_ALLOW_PROJECT_LENGTH))
            .min(1)
            .max(MAX_ALLOW_PROJECTS),
        )
        .refine((groups) => Object.keys(groups).length <= MAX_CONNECT_GROUPS)
        .optional()
        .meta({
          description: `Named subsets of the allow list that \`ce:connect\` can be narrowed to with \`group:<name>\`. A group name is 1 to 64 characters of lowercase letters, digits and hyphens, led by a letter or digit (\`${CONNECT_GROUP_NAME_PATTERN.source}\`). Each group lists at least one and at most ${MAX_ALLOW_PROJECTS} members in the same form as an \`allow_projects\` entry. At most ${MAX_CONNECT_GROUPS} groups per file. A group never adds a project: a member that is not on the allow list stops the run that selects the group. Groups merge by name across user, user.local, custom and custom.local config, and a later file replaces a same-named group whole.`,
          examples: [
            {
              'harness-tools': [
                '~/src/github.com/me/app',
                '/srv/checkouts/shared-lib',
              ],
            },
          ],
          maxProperties: MAX_CONNECT_GROUPS,
        }),
      pins: z
        .array(
          z
            .object({
              project: z
                .string()
                .min(1)
                .max(MAX_ALLOW_PROJECT_LENGTH)
                .meta({
                  description: `The project that pins the upstream, written as an \`allow_projects\` entry: an absolute or \`~\`-prefixed path. It must match, exactly as written or by its resolved root, an allow-list entry that the run has selected; any other pin is dropped without a read. A pin never adds a project to the allow list.`,
                  examples: ['~/src/github.com/me/app'],
                }),
              upstream: z
                .string()
                .refine(isGithubOwnerRepo)
                .meta({
                  description:
                    'The GitHub `owner/repo` of the upstream that the project pins. It matches an allowed checkout whose git `origin` is this repository, ignoring case.',
                  examples: ['anomalyco/opencode'],
                }),
              file: z
                .string()
                .min(1)
                .max(MAX_PIN_FILE_LENGTH)
                .regex(PIN_FILE_PATTERN)
                .meta({
                  description: `The JSON or JSONC file in the project's working tree that holds the pin, as a repo-relative path. Letters, digits, \`.\`, \`_\`, \`-\` and \`/\` only, at most ${MAX_PIN_FILE_LENGTH} characters, with no leading slash and no \`..\` segment (\`${PIN_FILE_PATTERN.source}\`).`,
                  examples: ['package.json'],
                }),
              key: z
                .string()
                .refine(isPinKey)
                .meta({
                  description: `A dotted path to a string value in the file, such as \`dependencies.opencode\`. One or more non-empty segments joined by single dots, at most ${MAX_PIN_KEY_LENGTH} characters, with no control character. An array index is not supported.`,
                  maxLength: MAX_PIN_KEY_LENGTH,
                  examples: ['dependencies.opencode'],
                }),
            })
            .strict(),
        )
        .max(MAX_CONNECT_PINS)
        .optional()
        .meta({
          description: `Dependency pins that \`ce:connect\` shows the researcher, so a claim that is true at one version of an upstream and false at another can be checked. Each entry says that \`project\` pins \`upstream\` at the value found under \`key\` in \`file\`. At \`begin\` the helper reads that value from the project's working tree and finds every selected allowed checkout whose git \`origin\` is the upstream. It reads each one's version from the git tag at its HEAD, or reports it as unknown, and gives the researcher one fixed line per pair. A pin never widens the allow list or the selection, and is dropped silently when its project is not selected or no selected checkout matches. At most ${MAX_CONNECT_PINS} pins per file. The lists in user, user.local, custom and custom.local config are merged as a union, with an identical pin kept once; entries that name different files for the same project, upstream and key are dropped at run time with a note. The helper states the versions and the researcher judges them: a pin is a hint, not evidence.`,
          examples: [
            [
              {
                project: '~/src/github.com/me/app',
                upstream: 'anomalyco/opencode',
                file: 'package.json',
                key: 'dependencies.opencode',
              },
            ],
          ],
        }),
    })
    .strict()
    .meta({
      description:
        'Cross-project connections. User-owned only: valid in user config or OPENCODE_CONFIG_DIR config, and a project config setting it has the whole block ignored with a warning, because a repository cannot grant itself access to other projects. A block with an unknown key or a bad value is unreadable and counts as an empty allow list and no groups.',
      examples: [
        { allow_projects: ['~/src/github.com/me/app'] },
        {
          allow_projects: [
            '~/src/github.com/me/app',
            '~/src/github.com/me/lib',
          ],
          groups: { 'harness-tools': ['~/src/github.com/me/app'] },
        },
        { allow_projects: [] },
      ],
    }),
)

/**
 * A seat name becomes an agent key, so it is a lowercase kebab name with no
 * `/` (a `/` would read as a category id). The bound matches a `connect` group
 * name.
 */
export const COUNCIL_SEAT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/** The longest `orchestrator_routing_file` the loader will read, in bytes. */
export const MAX_ORCHESTRATOR_ROUTING_BYTES = 64 * 1024

/** An absolute path (POSIX or drive-letter) or one under the home directory. */
const ORCHESTRATOR_ROUTING_PATH_PATTERN = /^(?:~\/|\/|[A-Za-z]:[\\/]).+$/

/**
 * `provider/model` with both sides non-empty: no `/` in the provider, and at
 * least one character after the first `/`. A regex rather than a `.refine()` so
 * the constraint reaches the published JSON Schema as a `pattern`.
 */
const COUNCIL_SEAT_MODEL_PATTERN = /^[^/]+\/[\s\S]+$/

const CouncilSeatSchema = z
  .object({
    model: z
      .string()
      .regex(
        COUNCIL_SEAT_MODEL_PATTERN,
        'Expected a model in provider/model form',
      )
      .meta({
        description:
          'The model this seat runs, in `provider/model` form. The seat is a copy of the bundled `councillor` agent that runs on this model, so it keeps the same prompt, permissions and read-only limits. `provider/model#variant` means the same as a separate `variant`; a suffix that is malformed, or beside a separate `variant`, is ignored and reported.',
        examples: ['anthropic/claude-opus-5-5', 'openai/gpt-6-astra#high'],
      }),
    variant: z
      .string()
      .min(1)
      .optional()
      .meta({
        description:
          'Optional variant of the seat model, such as a reasoning level. Left out, the seat uses the model default. Applied on OpenCode v2 only: on v1 the native `task` dispatch drops the agent variant from the child request, so a v1 seat runs on the model default.',
        examples: ['high'],
      }),
  })
  .strict()

/**
 * `council_seats`. User-owned: a seat adds an agent that runs on a model the
 * operator chose, so a repository cannot add one for whoever opens it. Tagged
 * `project-or-higher`.
 */
const CouncilSeatsSchema = trustProtected(
  z
    .record(z.string().regex(COUNCIL_SEAT_NAME_PATTERN), CouncilSeatSchema)
    .meta({
      description: `Councillor seats for the council procedure, keyed by seat name. Each seat is emitted as a copy of the bundled \`councillor\` agent with its own model and variant (the variant applies on v2 only; v1 dispatch drops it), so it is read-only like the councillor. A seat name is 1 to 64 characters of lowercase letters, digits and hyphens, led by a letter or digit (\`${COUNCIL_SEAT_NAME_PATTERN.source}\`), and must not match any bundled or host agent name: such a name stops the plugin from building its agent plan with an error that names the seat. Seats merge by name across user, user.local, custom and custom.local config, and a later file replaces a same-named seat whole. User-owned only: valid in user config or OPENCODE_CONFIG_DIR config, and a project config setting it has the field ignored with a warning.`,
      examples: [
        {
          'seat-anthropic': { model: 'anthropic/claude-opus-5-5' },
          'seat-openai': { model: 'openai/gpt-6-astra', variant: 'high' },
        },
      ],
    }),
)

/**
 * `orchestrator_routing_file`. User-owned: its text goes into the
 * orchestrator's system prompt, so a repository cannot choose it. Tagged
 * `project-or-higher`.
 */
const OrchestratorRoutingFileSchema = trustProtected(
  z
    .string()
    .regex(ORCHESTRATOR_ROUTING_PATH_PATTERN, {
      message: 'Expected an absolute path or a path starting with ~/',
    })
    .meta({
      description: `Path to a text file whose contents are appended to the orchestrator prompt, for routing guidance about your own agents. Absolute, or starting with \`~/\`. A path must be absolute on the platform that runs the plugin, so a drive-letter path is refused on macOS and Linux. Read once when the plugin builds its agent plan, at most ${MAX_ORCHESTRATOR_ROUTING_BYTES} bytes; a file that is missing, is not a regular file or is larger stops the plugin with an error that names the field. The text is sent to the model provider with every request. Ignored while the orchestrator is disabled. User-owned only: a project config setting it has the field ignored with a warning.`,
      examples: ['~/.config/opencode/routing.md'],
    }),
)

/** The values `sketcher.tools` accepts. */
export const SKETCHER_TOOLS = ['shell', 'execute', 'both'] as const

export type SketcherTools = (typeof SKETCHER_TOOLS)[number]

/**
 * `sketcher`. User-owned: it decides which tools an agent is offered, so a
 * repository cannot choose it. Tagged `project-or-higher`.
 */
const SketcherSchema = trustProtected(
  z
    .object({
      enabled: z
        .boolean()
        .default(false)
        .meta({
          description:
            'Turns on the `sketcher` agent, an opt-in minimal primary agent for OpenCode v2. Off by default: while it is off the agent is not registered.',
          examples: [true, false],
        }),
      tools: z
        .enum(SKETCHER_TOOLS, {
          error: `Expected one of ${SKETCHER_TOOLS.map((value) => `"${value}"`).join(', ')}`,
        })
        .default('shell')
        .meta({
          description:
            'Selects what the `sketcher` agent can reach. `shell` offers the host shell tool, `execute` offers the Code Mode `execute` tool, and `both` offers both. `execute` reaches the shell only when the host has full Code Mode on.',
          examples: ['shell', 'execute', 'both'],
        }),
      extra_tools: z
        .array(z.string().min(1))
        .default([])
        .meta({
          description:
            'Exact tool ids, such as `question`, that the `sketcher` agent keeps in addition to what `tools` selects, only when the host offers them as direct tools. User-owned only, and a change applies on restart.',
          examples: [['question'], ['question', 'systematic_search']],
        }),
      project_skills: z
        .boolean()
        .default(false)
        .meta({
          description:
            "When on, the `sketcher` agent's skills list also includes the project's own skills. When off, the list holds bundled and user skills only.",
          examples: [true, false],
        }),
    })
    .strict()
    .meta({
      description:
        "`sketcher` is an opt-in minimal primary agent for OpenCode v2. `enabled` turns it on, `tools` selects what it can reach, `extra_tools` names more direct tools it keeps and `project_skills` adds the project's own skills to its skills list. Changes apply on restart. User-owned only: valid in user config or OPENCODE_CONFIG_DIR config, and a project config setting it has the field ignored with a warning.",
      examples: [
        { enabled: true },
        { enabled: true, tools: 'both' },
        { enabled: true, extra_tools: ['question'] },
        { enabled: true, project_skills: true },
        { enabled: false },
      ],
    }),
)

export interface SystematicConfigSchemaOptions {
  readonly agentNames: readonly string[]
  readonly qualifiedAgentIds: readonly string[]
  readonly skillNames: readonly string[]
  readonly removedSkillNames?: readonly string[]
  readonly removedAgentNames?: readonly string[]
}

/**
 * Construct the top-level Systematic config schema from a discovered set of
 * bundled agent and skill names. Used in two contexts:
 *   1. At runtime (the default `SystematicConfigSchema` export below) — uses
 *      the committed `bundled-names.ts` values, frozen at module-load time.
 *   2. At codegen time (scripts/generate-config-schema.ts) — uses fresh
 *      filesystem-discovered values so the published JSON Schema reflects
 *      the current state of `agents/` and `skills/` even on first runs.
 *
 * Returning a fresh schema for each call decouples generator-time schema
 * construction from runtime schema; the runtime cannot observe a generator
 * call's discovery results.
 *
 * @returns A Zod object schema parsing the top-level Systematic config,
 * built from the provided agent and skill name sets.
 */
export function createSystematicConfigSchema(
  opts: SystematicConfigSchemaOptions,
) {
  const {
    agentNames,
    qualifiedAgentIds,
    skillNames,
    removedSkillNames = [],
    removedAgentNames = [],
  } = opts
  return z
    .object({
      $schema: z
        .string()
        .url()
        .optional()
        .meta({
          description:
            'JSON Schema URL for IDE autocomplete. The value is informational only — the loader does not fetch or validate against it. Add this to enable IDE schema activation and field-level autocomplete in editors that support JSON Schema (VSCode, Zed, IntelliJ).',
          examples: [
            'https://fro.bot/systematic/schemas/latest/systematic-config.schema.json',
          ],
        }),
      agents: z
        .object(
          Object.fromEntries(
            [...agentNames, ...qualifiedAgentIds].map((name) => [
              name,
              AgentOverlaySchema.optional(),
            ]),
          ) as Record<string, z.ZodOptional<typeof AgentOverlaySchema>>,
        )
        .strict()
        .default({})
        .meta({
          description:
            'Per-agent configuration overlays keyed by bundled agent name (bare or qualified category/name). Unknown keys are rejected with a Zod parse error, except that a project config entry under an unknown key is discarded before that check if stripping trust-protected fields leaves it empty. To overlay a user-defined agent, configure it through OpenCode-native config (.opencode/opencode.json) instead. Trust-protected fields (model, variant, skills, permission, opencode, pi) are only valid in user config or OPENCODE_CONFIG_DIR config — a project config setting them has that field ignored with a warning; other fields in the same overlay still apply.',
          examples: [
            { 'correctness-reviewer': { temperature: 0.1 } },
            { 'review/correctness-reviewer': { temperature: 0.1 } },
            {},
          ],
        }),
      categories: z
        .record(z.string(), CategoryOverlaySchema)
        .default({})
        .meta({
          description:
            'Per-category configuration overlays keyed by category name. Trust-protected fields (model, variant, skills, permission, opencode, pi) are only valid in user config or OPENCODE_CONFIG_DIR config — a project config setting them has that field ignored with a warning; other fields in the same overlay still apply.',
          examples: [{ review: { model: 'anthropic/claude-opus-5-5' } }, {}],
        }),
      profiles: z
        .record(
          z.string(),
          createProfileBundleSchema(agentNames, qualifiedAgentIds),
        )
        .default({})
        .meta({
          description:
            'Named routing-only overlay bundles, selectable by name via the profile field. Valid in user config and OPENCODE_CONFIG_DIR config. A project config may always select a profile, but may only define this field when the user sets allow_project_profiles; a project-defined bundle is advisory and fills only routing the user has not set.',
          examples: [
            {
              personal: {
                agents: {
                  'correctness-reviewer': { model: 'openai/gpt-6-astra' },
                },
              },
            },
            {},
          ],
        }),
      profile: profileSchema,
      allow_project_profiles: trustProtected(
        z.boolean().meta({
          description:
            "Allow a repository's project config to define its own `profiles` map. User-owned only — only valid in user config or OPENCODE_CONFIG_DIR config; a project config setting this field has it ignored (a project cannot grant itself a permission it does not already have). Defaults to false.",
          examples: [true, false],
        }),
      ).default(false),
      // Trust is per nested field (`enabled`, `allow_project_sources`), tagged
      // inline in `SearchSettingsSchema`; a project may set `sources`.
      search: SearchSettingsSchema.optional(),
      connect: ConnectSettingsSchema.optional(),
      council_seats: CouncilSeatsSchema.optional(),
      orchestrator_routing_file: OrchestratorRoutingFileSchema.optional(),
      sketcher: SketcherSchema.optional(),
      disabled_skills: z
        // z.enum requires a non-empty tuple; skillNames is guaranteed non-empty
        // by the sanity check in generateBundledNamesContent. Removed names are
        // appended so they parse without throwing; the actual drop+warn happens
        // post-parse in config.ts (not here).
        .array(
          z.enum([...skillNames, ...removedSkillNames] as unknown as readonly [
            string,
            ...string[],
          ]),
        )
        .default([])
        .meta({
          description:
            'Array of bundled skill names to disable globally. Unknown skill names are rejected at parse time.',
          examples: [['ce:plan', 'ce:review']],
        }),
      disabled_agents: z
        .array(
          // z.enum requires a non-empty tuple; the combined list is guaranteed
          // non-empty by the sanity check in generateBundledNamesContent. Removed
          // names are appended so they parse without throwing; the actual
          // drop+warn happens post-parse in config.ts (not here).
          z.enum([
            ...agentNames,
            ...qualifiedAgentIds,
            ...removedAgentNames,
          ] as unknown as readonly [string, ...string[]]),
        )
        .default([])
        .meta({
          description:
            'Array of bundled agent names (bare or qualified category/name) to disable globally. Unknown agent names are rejected at parse time.',
          examples: [
            ['previous-comments-reviewer', 'cli-readiness-reviewer'],
            ['review/security-reviewer'],
          ],
        }),
      disabled_commands: z
        .array(z.string())
        .default([])
        .meta({
          description: 'Array of command names to disable globally',
          examples: [['deprecated-migration-helper']],
        }),
      bootstrap: BootstrapSchema.default({ enabled: true }).meta({
        description: 'Bootstrap prompt configuration',
        examples: [
          { enabled: true },
          { enabled: false, file: '.opencode/custom-prompt.md' },
        ],
      }),
      workflow_guard: removedWorkflowGuardSchema,
      pi_subagents: PiSubagentsSchema,
      skills_as_commands: z
        .boolean()
        .default(true)
        .meta({
          description:
            'Register skills discovered from user/project skill directories (OpenCode config and other agent-harness-standard locations) as slash commands. Default true.',
          examples: [true, false],
        }),
    })
    .strict()
    .meta({
      description:
        'Systematic user configuration file (systematic.json / systematic.jsonc)',
      examples: [
        { disabled_skills: ['ce:plan'], bootstrap: { enabled: false } },
      ],
    })
}

export const SystematicConfigSchema = createSystematicConfigSchema({
  agentNames: BUNDLED_AGENT_NAMES,
  qualifiedAgentIds: BUNDLED_AGENT_QUALIFIED_IDS,
  skillNames: BUNDLED_SKILL_NAMES,
  removedSkillNames: REMOVED_BUNDLED_SKILL_NAMES,
  removedAgentNames: REMOVED_BUNDLED_AGENT_NAMES,
})

/**
 * Fully-typed shape of a parsed `SystematicConfigSchema` result, inferred
 * directly from the schema's own field builders rather than hand-mirrored.
 * A field added to `createSystematicConfigSchema`'s object shape is
 * reflected here automatically — there is no separate declaration that can
 * drift out of sync with the schema.
 *
 * That guarantee is strongest for fields that are required in the parsed
 * output (no `.optional()`, or defaulted via `.default()`): a test that
 * asserts a literal object against `z.infer<typeof SystematicConfigSchema>`
 * (e.g. via `bun:test`'s `toEqual`) fails to typecheck if the literal omits
 * one. An added `.optional()` field with no default — like `$schema` —
 * drifts silently, since `undefined` satisfies both the type and an
 * omitted key. Consumers reading nested fields for their own logic should
 * still narrow/validate at the boundary rather than trust exhaustiveness —
 * for the `categories` and `profiles` record fields (each
 * `z.record(z.string(), ...)`), `noUncheckedIndexedAccess` in tsconfig.json
 * now makes this compiler-enforced rather than a style convention: an index
 * access like `parsed.categories[key]` types as `V | undefined`, so an
 * unnarrowed read fails to typecheck instead of type-checking clean and
 * throwing at runtime on a missing key.
 */
export type SystematicConfigParsed = z.infer<typeof SystematicConfigSchema>

export type ValidationResult =
  | { success: true; data: SystematicConfigParsed }
  | { success: false; errors: readonly z.ZodIssue[] }

export function validateConfig(input: unknown): ValidationResult {
  const result = SystematicConfigSchema.safeParse(input)
  if (result.success) {
    return { success: true, data: result.data }
  }
  return { success: false, errors: result.error.issues }
}

/**
 * Overlay fields that require a project-or-higher trust source.
 *
 * This list is co-located with the schema definitions above so that any
 * future field additions that need trust protection are added here at the
 * same time. The regression tests in tests/unit/config-schema.test.ts
 * assert that this list agrees with every field tagged `.meta({ trust:
 * 'project-or-higher' })` in AgentOverlaySchema — preventing silent drift.
 *
 * This is the single definition. `src/lib/config.ts` imports it rather than
 * keeping a copy.
 */
export const SECURITY_OVERLAY_FIELDS = [
  'model',
  'variant',
  'skills',
  'permission',
  'opencode',
  'pi',
] as const
