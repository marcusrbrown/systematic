#!/usr/bin/env bun
/**
 * Generate the field reference for `systematic-config` from the Zod schema.
 *
 * Reads the `SystematicConfigSchema` from `src/lib/config-schema.ts`, generates a
 * draft-07 JSON Schema, and injects the rendered field reference between the
 * `SYSTEMATIC:FIELD-REFERENCE` markers in
 * `docs/src/content/docs/reference/configuration.mdx`. Prose outside the markers
 * is human-authored and preserved byte-for-byte.
 *
 * The reference documents every field with its description, type, default, enum
 * values, and at least one example. Every described field MUST have at least one
 * `.meta({ examples: [...] })` annotation; the build fails otherwise.
 *
 * Usage:
 *   bun docs/scripts/generate-config-reference.ts   # Generate + write
 *   bun docs/scripts/generate-config-reference.ts --version 3.0.0  # Explicit version
 *   bun docs/scripts/generate-config-reference.ts --check  # Drift check, writes nothing
 *   bun docs/scripts/generate-config-reference.ts --help   # Print usage, writes nothing
 *
 * An unrecognised argument prints `unknown argument: <arg>` and the usage line
 * to stderr and exits 2 before anything is written.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import {
  getMajorVersion,
  resolveVersion,
  SCHEMA_ID_TEMPLATE,
} from '../../scripts/generate-config-schema.js'
import { SystematicConfigSchema } from '../../src/lib/config-schema.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const PROJECT_ROOT = path.resolve(__dirname, '../..')
const CONFIG_MDX_PATH = path.join(
  PROJECT_ROOT,
  'docs/src/content/docs/reference/configuration.mdx',
)

/** Top-level config keys in display order for the reference page. */
const TOP_LEVEL_KEYS = [
  '$schema',
  'agents',
  'categories',
  'profiles',
  'profile',
  'disabled_skills',
  'disabled_agents',
  'disabled_commands',
  'bootstrap',
  'workflow_guard',
  'pi_subagents',
  'skills_as_commands',
  'allow_project_profiles',
  'search',
  'connect',
  'council_seats',
  'orchestrator_routing_file',
  'sketcher',
] as const

/**
 * Label overrides for human-readable field display.
 * By default the key name is used as-is.
 */
const FIELD_LABELS: Record<string, string> = {
  top_p: 'top_p',
}

/**
 * Overlay fields shared by both `agents` and `categories`.
 * These are the keys under `additionalProperties.properties` in the JSON Schema.
 */
const OVERLAY_FIELD_KEYS = [
  'model',
  'variant',
  'temperature',
  'top_p',
  'mode',
  'color',
  'steps',
  'hidden',
  'disable',
  'skills',
  'permission',
  'opencode',
  'pi',
] as const

/**
 * Routing-only overlay fields permitted inside a named `profiles` bundle
 * entry (`profiles.<name>.agents.<name>` / `profiles.<name>.categories.<name>`).
 * A strict subset of {@link OVERLAY_FIELD_KEYS} — non-routing fields
 * (`permission`, `skills`, `mode`, `hidden`, `disable`, `steps`, `color`) are
 * rejected by the schema and therefore have no docs entry here.
 */
const PROFILE_OVERLAY_FIELD_KEYS = [
  'model',
  'variant',
  'temperature',
  'top_p',
  'opencode',
  'pi',
] as const

/** Bootstrap sub-fields. */
const BOOTSTRAP_SUB_FIELDS = ['enabled', 'file'] as const

/** `sketcher` sub-fields. */
const SKETCHER_SUB_FIELDS = [
  'enabled',
  'tools',
  'extra_tools',
  'project_skills',
] as const

/** `pi_subagents` sub-keys (both are records of the same overlay shape). */
const PI_SUBAGENTS_SUB_FIELDS = ['categories', 'agents'] as const

/**
 * Overlay fields shared by `pi_subagents.categories` and `pi_subagents.agents`
 * entries. These are the keys under the record's `additionalProperties.properties`.
 */
const PI_SUBAGENTS_OVERLAY_FIELD_KEYS = [
  'thinking',
  'max_turns',
  'tools',
  'skills',
] as const

/** `search` sub-fields, in display order. */
const SEARCH_SUB_FIELDS = [
  'enabled',
  'allow_project_sources',
  'sources',
] as const

/** `connect` sub-fields, in display order. */
const CONNECT_SUB_FIELDS = ['allow_projects', 'groups', 'pins'] as const

/** Fields of one `connect.pins[]` entry, in display order. */
const CONNECT_PIN_ENTRY_FIELDS = ['project', 'upstream', 'file', 'key'] as const

/** Fields of one `council_seats.<name>` entry, in display order. */
const COUNCIL_SEAT_ENTRY_FIELDS = ['model', 'variant'] as const

/** Fields of one `search.sources[]` entry, in display order. */
const SEARCH_SOURCE_ENTRY_FIELDS = [
  'name',
  'format',
  'roots',
  'projects',
  'exclude',
] as const

/**
 * Format a JSON Schema type annotation for display.
 */
function formatType(schema: Record<string, unknown>): string {
  if (schema.anyOf && Array.isArray(schema.anyOf)) {
    return schema.anyOf
      .map((s: Record<string, unknown>) => formatType(s))
      .join(' | ')
  }
  if (schema.type === 'array' && schema.items) {
    const inner = formatType(schema.items as Record<string, unknown>)
    return `${inner}[]`
  }
  if (schema.type === 'object' && schema.additionalProperties) {
    return '`object`'
  }
  return `\`${(schema.type as string) || 'unknown'}\``
}

/**
 * Render the default value for a field, if it exists.
 */
function renderDefault(schema: Record<string, unknown>): string {
  if (!('default' in schema)) return ''
  const val = JSON.stringify(schema.default)
  return `\n**Default:** \`${val}\``
}

/**
 * Render a list of enum values, if the field has an `enum`.
 */
function renderEnum(schema: Record<string, unknown>): string {
  if (!schema.enum || !Array.isArray(schema.enum) || schema.enum.length === 0) {
    return ''
  }
  const values = schema.enum
    .map((v: unknown) => {
      if (typeof v === 'string') return `\`${v}\``
      return `\`${JSON.stringify(v)}\``
    })
    .join(', ')
  return `\n\n**Valid values:** ${values}`
}

/**
 * Format examples block from a schema field's `examples` array.
 */
function renderExamples(examples: unknown): string {
  if (!Array.isArray(examples) || examples.length === 0) return ''
  const blocks = examples
    .map((ex) => {
      const code = typeof ex === 'string' ? ex : JSON.stringify(ex, null, 2)
      return `\`\`\`json\n${code}\n\`\`\``
    })
    .join('\n\n')
  return `\n**Examples:**\n\n${blocks}\n`
}

/**
 * Get the description from a JSON Schema property, or empty string.
 */
function getDescription(schema: Record<string, unknown>): string {
  return typeof schema.description === 'string' ? schema.description : ''
}

/**
 * Build a single field section with description, type, default, enum, examples.
 */
function renderFieldSection(
  heading: string,
  schema: Record<string, unknown>,
): string {
  const desc = getDescription(schema)
  const enumStr = renderEnum(schema)
  const defaultStr = renderDefault(schema)
  const examples = renderExamples(schema.examples)
  return (
    `${heading}\n\n${desc ? `${desc}\n\n` : ''}**Type:** ${formatType(schema)}${enumStr}${defaultStr}\n${examples}`.trimEnd() +
    '\n'
  )
}

/**
 * Render documentation for overlay fields (agent or category sub-fields).
 *
 * Recurses one heading level deeper into any field that is itself a nested
 * object with its own `properties` (e.g. the `opencode`/`pi` harness routing
 * blocks), so `model`/`variant` under `opencode` and `model`/`thinking`
 * under `pi` get their own sub-sections instead of being summarized only as
 * the parent block's type.
 */
function renderOverlayFields(
  schema: Record<string, unknown>,
  fieldKeys: readonly string[],
  headingLevel: number,
): string {
  const hPrefix = '#'.repeat(headingLevel)
  return fieldKeys
    .map((key) => {
      const fieldSchema = getNestedSchema(schema, key)
      if (!fieldSchema) return null
      const label = FIELD_LABELS[key] || key
      const own = renderFieldSection(`${hPrefix} ${label}`, fieldSchema)

      const nestedProps = fieldSchema.properties
      if (
        nestedProps &&
        typeof nestedProps === 'object' &&
        !Array.isArray(nestedProps)
      ) {
        const nestedKeys = Object.keys(nestedProps as Record<string, unknown>)
        const nested = renderOverlayFields(
          fieldSchema,
          nestedKeys,
          headingLevel + 1,
        )
        return nested ? `${own}\n${nested}` : own
      }

      return own
    })
    .filter(Boolean)
    .join('\n')
}

/**
 * Walk into a nested JSON Schema properties tree to find a field value.
 * Handles direct properties, additionalProperties.properties, and anyOf.
 */
function getNestedSchema(
  schema: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  if (
    schema.properties &&
    typeof schema.properties === 'object' &&
    !Array.isArray(schema.properties)
  ) {
    const props = schema.properties as Record<string, unknown>
    if (key in props) return props[key] as Record<string, unknown>
  }

  if (
    schema.additionalProperties &&
    typeof schema.additionalProperties === 'object'
  ) {
    const addProps = schema.additionalProperties as Record<string, unknown>
    if (
      addProps.properties &&
      typeof addProps.properties === 'object' &&
      !Array.isArray(addProps.properties)
    ) {
      const nestedProps = addProps.properties as Record<string, unknown>
      if (key in nestedProps) return nestedProps[key] as Record<string, unknown>
    }
  }

  return null
}

/**
 * Render the `search` sub-field sections: each nested field under `###`, and
 * the entry fields of `sources[]` under `####` with a `sources[].` prefix.
 */
function renderSearchSubFields(searchSchema: Record<string, unknown>): string {
  const props = searchSchema.properties as Record<string, unknown> | undefined
  if (!props) return ''
  return `\n\n${renderSearchSubSections(props)}`
}

/**
 * Render the `connect` sub-field sections under `###`, and the entry fields of
 * `pins[]` under `####` with a `pins[].` prefix.
 */
function renderConnectSubFields(
  connectSchema: Record<string, unknown>,
): string {
  const props = connectSchema.properties as Record<string, unknown> | undefined
  if (!props) return ''
  return `\n\n${CONNECT_SUB_FIELDS.map((subKey) => {
    const subSchema = props[subKey] as Record<string, unknown> | undefined
    if (!subSchema) return null
    const own = renderFieldSection(`### ${subKey}`, subSchema)
    const items = subSchema.items as Record<string, unknown> | undefined
    const entryProps = items?.properties as Record<string, unknown> | undefined
    if (subKey !== 'pins' || !entryProps) return own
    const entries = CONNECT_PIN_ENTRY_FIELDS.map((entryKey) => {
      const entrySchema = entryProps[entryKey] as
        | Record<string, unknown>
        | undefined
      return entrySchema
        ? renderFieldSection(`#### pins[].${entryKey}`, entrySchema)
        : null
    })
      .filter(Boolean)
      .join('\n\n')
    return `${own}\n${entries}`
  })
    .filter(Boolean)
    .join('\n\n')}`
}

/**
 * Render the entry fields of one council seat under `###`, with a
 * `<name>.` prefix.
 */
function renderCouncilSeatEntryFields(
  seatsSchema: Record<string, unknown>,
): string {
  const entry = seatsSchema.additionalProperties as
    | Record<string, unknown>
    | undefined
  const entryProps = entry?.properties as Record<string, unknown> | undefined
  if (!entryProps) return ''
  return `\n\n${COUNCIL_SEAT_ENTRY_FIELDS.map((entryKey) => {
    const entrySchema = entryProps[entryKey] as
      | Record<string, unknown>
      | undefined
    return entrySchema
      ? renderFieldSection(`### \`<name>.${entryKey}\``, entrySchema)
      : null
  })
    .filter(Boolean)
    .join('\n\n')}`
}

function renderSearchSubSections(props: Record<string, unknown>): string {
  return SEARCH_SUB_FIELDS.map((subKey) => {
    const subSchema = props[subKey] as Record<string, unknown> | undefined
    if (!subSchema) return null
    const own = renderFieldSection(`### ${subKey}`, subSchema)
    const items = subSchema.items as Record<string, unknown> | undefined
    const entryProps = items?.properties as Record<string, unknown> | undefined
    if (subKey !== 'sources' || !entryProps) return own
    const entries = SEARCH_SOURCE_ENTRY_FIELDS.map((entryKey) => {
      const entrySchema = entryProps[entryKey] as
        | Record<string, unknown>
        | undefined
      return entrySchema
        ? renderFieldSection(`#### sources[].${entryKey}`, entrySchema)
        : null
    })
      .filter(Boolean)
      .join('\n\n')
    return `${own}\n${entries}`
  })
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Render a top-level config field section (## section) with its description,
 * type, default, examples, and any sub-fields or cross-references.
 *
 * @param key         JSON Schema property key
 * @param properties  Top-level properties map from the generated JSON Schema
 * @param schemaUrl   Versioned schema URL used in the $schema example code block
 */
function renderTopLevelSection(
  key: string,
  properties: Record<string, unknown>,
  schemaUrl: string,
): string {
  const propSchema = properties[key] as Record<string, unknown> | undefined
  if (!propSchema) return ''

  const desc = getDescription(propSchema)
  const defaultStr = renderDefault(propSchema)

  // $schema: replace the generic examples block with a pasteable copy-paste snippet
  if (key === '$schema') {
    const pasteableLine = `"$schema": "${schemaUrl}"`
    return `## $schema\n\n${desc ? `${desc}\n\n` : ''}**Type:** ${formatType(propSchema)}\n\n**Examples:**\n\n\`\`\`json\n${pasteableLine}\n\`\`\``
  }

  // Top-level examples
  let examplesBlock = ''
  if (
    propSchema.examples &&
    Array.isArray(propSchema.examples) &&
    propSchema.examples.length > 0
  ) {
    const blocks = propSchema.examples.map((ex: unknown) => {
      const code = typeof ex === 'string' ? ex : JSON.stringify(ex, null, 2)
      return `\`\`\`json\n${code}\n\`\`\``
    })
    examplesBlock = `\n**Examples:**\n\n${blocks.join('\n\n')}\n`
  }

  // Bootstrap sub-fields
  let subFields = ''
  if (key === 'bootstrap' && propSchema.properties) {
    const bootstrapProps = propSchema.properties as Record<string, unknown>
    subFields =
      '\n\n' +
      BOOTSTRAP_SUB_FIELDS.map((subKey) => {
        const subSchema = bootstrapProps[subKey] as
          | Record<string, unknown>
          | undefined
        if (!subSchema) return null
        return renderFieldSection(`### ${subKey}`, subSchema)
      })
        .filter(Boolean)
        .join('\n\n')
  }

  // pi_subagents sub-fields (categories/agents, each a record of the same
  // Pi-native overlay shape — cross-referenced to the shared overlay block).
  if (key === 'pi_subagents' && propSchema.properties) {
    const piProps = propSchema.properties as Record<string, unknown>
    subFields =
      '\n\n' +
      PI_SUBAGENTS_SUB_FIELDS.map((subKey) => {
        const subSchema = piProps[subKey] as Record<string, unknown> | undefined
        if (!subSchema) return null
        const subDesc = getDescription(subSchema)
        const subDefaultStr = renderDefault(subSchema)
        const subExamples = renderExamples(subSchema.examples)
        return `### ${subKey}\n\n${subDesc ? `${subDesc}\n\n` : ''}**Type:** ${formatType(subSchema)}${subDefaultStr}\n${subExamples}`.trimEnd()
      })
        .filter(Boolean)
        .join('\n\n')
  }

  // search sub-fields (`enabled`, `allow_project_sources`, `sources`), then
  // the fields of one `sources[]` entry one heading level deeper.
  if (key === 'search') subFields = renderSearchSubFields(propSchema)

  // connect sub-fields (`allow_projects`, `groups`).
  if (key === 'connect') subFields = renderConnectSubFields(propSchema)

  // council_seats entry fields (`model`, `variant` of one seat).
  if (key === 'council_seats') {
    subFields = renderCouncilSeatEntryFields(propSchema)
  }

  // sketcher sub-fields (`enabled`, `tools`, `extra_tools`, `project_skills`).
  if (key === 'sketcher' && propSchema.properties) {
    const sketcherProps = propSchema.properties as Record<string, unknown>
    subFields =
      '\n\n' +
      SKETCHER_SUB_FIELDS.map((subKey) => {
        const subSchema = sketcherProps[subKey] as
          | Record<string, unknown>
          | undefined
        if (!subSchema) return null
        return renderFieldSection(`### ${subKey}`, subSchema)
      })
        .filter(Boolean)
        .join('\n\n')
  }

  // Cross-reference for agent/category overlay sections.
  // The Overlay Fields block renders before the agents/categories sections in
  // configuration.mdx (around line 120). If that section order ever changes,
  // update the "above" wording in the string below to match the new layout.
  const crossRef =
    key === 'agents' || key === 'categories'
      ? '\n\nPer-entry overlay fields are documented in the [Agent/Category Overlay Fields](#agentcategory-overlay-fields) section above.\n\nIf stripping trust-protected fields from a project-config entry leaves it empty, the entry is dropped instead of merged, so an earlier same-key entry from user (or active-profile) config keeps its nonprotected fields. An entry the project explicitly sets to `{}` is not emptied by stripping, so it merges as normal and replaces that earlier entry’s nonprotected fields, carrying over only the protected ones — custom config, if it also sets the key, is merged afterward and still applies on top regardless.'
      : key === 'profiles'
        ? "\n\nEach named bundle's `agents`/`categories` entries have the same shape as the top-level `agents`/`categories` overlays above, restricted to a routing-only field subset — see [Profile Bundle Overlay Fields](#profile-bundle-overlay-fields) below."
        : key === 'pi_subagents'
          ? '\n\nPer-entry overlay fields are documented in the [Pi-subagents Overlay Fields](#pi-subagents-overlay-fields) section below.'
          : ''

  return `## ${key}\n\n${desc ? `${desc}\n\n` : ''}**Type:** ${formatType(propSchema)}${defaultStr}${examplesBlock}${subFields}${crossRef}`
}

/**
 * Resolve the overlay schema object for agent entries from the top-level
 * JSON Schema properties map.
 *
 * When `agents` is a typed object (strict mode, `additionalProperties: false`),
 * the overlay shape is taken from the first per-agent entry under `properties`.
 * When `agents` is a record (`additionalProperties` is an object), that object
 * is used directly. Returns `undefined` if neither path yields a schema.
 *
 * Exported for testing the fallback path with synthetic schemas.
 */
export function resolveAgentOverlaySchema(
  properties: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const agentsSchema = properties.agents as Record<string, unknown> | undefined
  const agentsAdditional = agentsSchema?.additionalProperties
  if (
    agentsAdditional !== null &&
    typeof agentsAdditional === 'object' &&
    !Array.isArray(agentsAdditional)
  ) {
    return agentsAdditional as Record<string, unknown>
  }
  const agentProperties = agentsSchema?.properties as
    | Record<string, Record<string, unknown>>
    | undefined
  const firstKey = agentProperties ? Object.keys(agentProperties)[0] : undefined
  return firstKey && agentProperties ? agentProperties[firstKey] : undefined
}

/**
 * Resolve the routing-only overlay schema object for `profiles.<name>.agents`
 * entries from the top-level JSON Schema properties map. `profiles` is
 * always a `z.record`, but each bundle's `agents` field mirrors the
 * top-level `agents` field exactly (see `createProfileBundleSchema` in
 * config-schema.ts): a strict, enum-keyed object of bundled agent names
 * (bare + qualified), not a `z.record`. Mirrors
 * {@link resolveAgentOverlaySchema}'s typed-object/record fallback for
 * that reason.
 */
function resolveProfileOverlaySchema(
  properties: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const profilesSchema = properties.profiles as
    | Record<string, unknown>
    | undefined
  const bundleSchema = profilesSchema?.additionalProperties as
    | Record<string, unknown>
    | undefined
  const bundleProps = bundleSchema?.properties as
    | Record<string, unknown>
    | undefined
  const agentsField = bundleProps?.agents as Record<string, unknown> | undefined
  const agentsAdditional = agentsField?.additionalProperties
  if (
    agentsAdditional !== null &&
    typeof agentsAdditional === 'object' &&
    !Array.isArray(agentsAdditional)
  ) {
    return agentsAdditional as Record<string, unknown>
  }
  const agentProperties = agentsField?.properties as
    | Record<string, Record<string, unknown>>
    | undefined
  const firstKey = agentProperties ? Object.keys(agentProperties)[0] : undefined
  return firstKey && agentProperties ? agentProperties[firstKey] : undefined
}

/**
 * Resolve the overlay schema object for `pi_subagents.agents` entries from
 * the top-level JSON Schema properties map. Mirrors
 * {@link resolveAgentOverlaySchema}'s typed-object/record fallback, scoped
 * to `pi_subagents.agents` instead of the top-level `agents` field.
 */
function resolvePiSubagentsOverlaySchema(
  properties: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const piSubagentsSchema = properties.pi_subagents as
    | Record<string, unknown>
    | undefined
  const piSubagentsProps = piSubagentsSchema?.properties as
    | Record<string, unknown>
    | undefined
  const agentsSchema = piSubagentsProps?.agents as
    | Record<string, unknown>
    | undefined
  const agentsAdditional = agentsSchema?.additionalProperties
  if (
    agentsAdditional !== null &&
    typeof agentsAdditional === 'object' &&
    !Array.isArray(agentsAdditional)
  ) {
    return agentsAdditional as Record<string, unknown>
  }
  const agentProperties = agentsSchema?.properties as
    | Record<string, Record<string, unknown>>
    | undefined
  const firstKey = agentProperties ? Object.keys(agentProperties)[0] : undefined
  return firstKey && agentProperties ? agentProperties[firstKey] : undefined
}

/**
 * Generate the .mdx content for the systematic-config reference page.
 *
 * @param version Semver string (e.g., "2.11.0") — if omitted, resolves
 *                using the same fallback chain as the JSON Schema generator.
 * @returns The full .mdx content as a string.
 */
const SEMVER_REGEX = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$/

export function generateConfigReference(version?: string): string {
  if (version !== undefined && !SEMVER_REGEX.test(version)) {
    throw new Error(
      `Error: Invalid version format "${version}". Must be valid semver (e.g., 3.0.0)`,
    )
  }
  const resolvedVersion = version ?? resolveVersion(null, PROJECT_ROOT)
  const major = getMajorVersion(resolvedVersion)
  const schemaUrl = SCHEMA_ID_TEMPLATE.replace('%MAJOR%', major)

  // Generate the JSON Schema from the Zod source
  const jsonSchema = z.toJSONSchema(SystematicConfigSchema, {
    target: 'draft-7',
  }) as Record<string, unknown>

  const properties = jsonSchema.properties as
    | Record<string, unknown>
    | undefined
  if (!properties) {
    throw new Error('Generated JSON Schema has no properties')
  }

  // Validate that every described field has at least one example.
  const missingExamples = validateFieldExamples(jsonSchema)
  if (missingExamples.length > 0) {
    throw new Error(
      `Examples check failed:\n${missingExamples
        .map(
          (f) =>
            `Error: Field "${f}" has no examples. Add .meta({ examples: [...] }) to the corresponding Zod schema field.`,
        )
        .join('\n')}`,
    )
  }

  // Agent overlay fields section (shared reference)
  const agentProps = resolveAgentOverlaySchema(properties)

  const overlaySection = agentProps?.properties
    ? `## Agent/Category Overlay Fields

The \`agents\` and \`categories\` sections share the same set of per-entry overlay fields.
Each key under \`agents\` or \`categories\` is an object with the following fields.
(The \`disable\` field is only valid under \`agents\`, not \`categories\`.)

${renderOverlayFields(agentProps, OVERLAY_FIELD_KEYS, 3)}`
    : ''

  // Profile bundle overlay fields section (routing-only subset, shared
  // reference for profiles.<name>.agents/categories entries)
  const profileOverlayProps = resolveProfileOverlaySchema(properties)

  const profileOverlaySection = profileOverlayProps?.properties
    ? `## Profile Bundle Overlay Fields

Each named bundle under \`profiles\` may set \`agents.<name>\` and \`categories.<name>\` entries using a routing-only subset of the [Agent/Category Overlay Fields](#agentcategory-overlay-fields): \`model\`, \`variant\`, \`temperature\`, \`top_p\`, and the harness routing blocks \`opencode\`/\`pi\`. Non-routing fields (\`permission\`, \`skills\`, \`mode\`, \`hidden\`, \`disable\`, \`steps\`, \`color\`) are rejected.

${renderOverlayFields(profileOverlayProps, PROFILE_OVERLAY_FIELD_KEYS, 3)}`
    : ''

  const sections = TOP_LEVEL_KEYS.map((key) =>
    renderTopLevelSection(key, properties, schemaUrl),
  )
    .filter(Boolean)
    .join('\n\n')

  // Pi-subagents overlay fields section (shared reference for
  // pi_subagents.categories/pi_subagents.agents entries)
  const piSubagentsOverlayProps = resolvePiSubagentsOverlaySchema(properties)

  const piSubagentsOverlaySection = piSubagentsOverlayProps?.properties
    ? `## Pi-subagents Overlay Fields

The \`pi_subagents.categories\` and \`pi_subagents.agents\` sections share the same set of per-entry overlay fields.
Each key under \`pi_subagents.categories\` or \`pi_subagents.agents\` is an object with the following fields.

${renderOverlayFields(piSubagentsOverlayProps, PI_SUBAGENTS_OVERLAY_FIELD_KEYS, 3)}`
    : ''

  // Return only the field reference content (injected between sentinel markers)
  return `${overlaySection}
${sections}

${profileOverlaySection}

${piSubagentsOverlaySection}

## Offline IDE behavior

The schema's \`$id\` points to the canonical online URL above, so IDEs that prefer fetching the canonical schema may attempt to reach the docs site even when the bundled npm copy is also on disk. If you need strict offline behavior, configure your editor to associate \`systematic.{json,jsonc}\` with \`node_modules/@fro.bot/systematic/dist/schemas/systematic-config.schema.json\` directly.
`
}

const FIELD_REFERENCE_START = '{/* SYSTEMATIC:FIELD-REFERENCE:START */}'
const FIELD_REFERENCE_END = '{/* SYSTEMATIC:FIELD-REFERENCE:END */}'

/**
 * Inject the generated field reference content into `reference/configuration.mdx`
 * between the SYSTEMATIC:FIELD-REFERENCE sentinel markers.
 *
 * Only the content between the markers is replaced; all human-authored prose
 * outside the markers is preserved byte-for-byte.
 *
 * @param mdxPath  Absolute path to the configuration.mdx file.
 * @param content  Generated field reference content to inject.
 * @returns        The updated file content as a string.
 */
export function injectFieldReference(mdxPath: string, content: string): string {
  const original = fs.readFileSync(mdxPath, 'utf-8')

  const startIdx = original.indexOf(FIELD_REFERENCE_START)
  const endIdx = original.indexOf(FIELD_REFERENCE_END)

  if (startIdx === -1 || endIdx === -1) {
    throw new Error(
      `Cannot inject field reference: sentinel markers not found in ${mdxPath}. ` +
        `Ensure both ${FIELD_REFERENCE_START} and ${FIELD_REFERENCE_END} are present.`,
    )
  }

  if (startIdx > endIdx) {
    const startLine = original.slice(0, startIdx).split('\n').length
    const endLine = original.slice(0, endIdx).split('\n').length
    throw new Error(
      `Malformed markers in ${mdxPath}: START (line ${startLine}) appears after END (line ${endLine}). Fix the file manually.`,
    )
  }

  const before = original.slice(0, startIdx + FIELD_REFERENCE_START.length)
  const after = original.slice(endIdx)
  return `${before}\n${content}${after}`
}

/**
 * Walk a JSON Schema properties tree and collect paths of described fields
 * that are missing `examples`.  Exits 1 if any are found (called from main).
 *
 * A field is considered "described" if it has a non-empty `description`.
 * Record-value fields (under `additionalProperties`) use `<name>` as a
 * placeholder for the dynamic key in the path.
 *
 * @param schema  Parsed JSON Schema object (root)
 * @param prefix  Dot-separated path prefix for recursion (internal use)
 * @returns       Array of field paths that are missing examples
 */
export function validateFieldExamples(
  schema: Record<string, unknown>,
  prefix?: string,
): string[] {
  const errors: string[] = []
  const currentPrefix = prefix ?? ''

  checkDirectProperties(schema, currentPrefix, errors)
  checkAdditionalProperties(schema, currentPrefix, errors)

  return errors
}

function checkDirectProperties(
  schema: Record<string, unknown>,
  currentPrefix: string,
  errors: string[],
): void {
  if (
    !schema.properties ||
    typeof schema.properties !== 'object' ||
    Array.isArray(schema.properties)
  ) {
    return
  }

  const props = schema.properties as Record<string, unknown>
  for (const [key, value] of Object.entries(props)) {
    const val = value as Record<string, unknown>
    const fieldPath = currentPrefix ? `${currentPrefix}.${key}` : key

    // Skip objects that serve as containers (they have sub-properties)
    const hasSubProperties =
      (val.properties || val.additionalProperties) &&
      !val.type?.toString().startsWith('array')

    if (hasSubProperties) {
      // Recurse into sub-properties
      const subErrors = validateFieldExamples(val, fieldPath)
      errors.push(...subErrors)
      // Also check the container itself for examples, if it has a description
      if (val.description) {
        checkExamples(val, fieldPath, errors)
      }
    } else if (val.description) {
      checkExamples(val, fieldPath, errors)
    }
  }
}

/**
 * Walk the `additionalProperties` value of a record-shaped schema node
 * (e.g. `agents.<name>.properties.opencode` or
 * `profiles.<name>.agents.<name>.model`).
 *
 * Recurses into any inner field that is itself a container (has its own
 * `properties` or `additionalProperties`) so nested harness blocks
 * (`opencode`/`pi` on a category overlay) and doubly-nested records
 * (`profiles.<name>.agents.<name>.<field>`) are walked all the way down —
 * not just one level. Mirrors {@link checkDirectProperties}'s recurse/check
 * pattern, applied to the additionalProperties side of the tree.
 */
function checkAdditionalProperties(
  schema: Record<string, unknown>,
  currentPrefix: string,
  errors: string[],
): void {
  if (
    !schema.additionalProperties ||
    typeof schema.additionalProperties !== 'object' ||
    Array.isArray(schema.additionalProperties)
  ) {
    return
  }

  const addProps = schema.additionalProperties as Record<string, unknown>
  // If the additional properties value has sub-properties, recurse
  if (addProps.properties && typeof addProps.properties === 'object') {
    const innerProps = addProps.properties as Record<string, unknown>
    for (const [key, value] of Object.entries(innerProps)) {
      const val = value as Record<string, unknown>
      const fieldPath = currentPrefix
        ? `${currentPrefix}.<name>.${key}`
        : `<name>.${key}`

      const hasSubProperties =
        (val.properties || val.additionalProperties) &&
        !val.type?.toString().startsWith('array')

      if (hasSubProperties) {
        // Recurse into the nested container (harness block, or a
        // record-of-record like profiles.<name>.agents).
        const subErrors = validateFieldExamples(val, fieldPath)
        errors.push(...subErrors)
        if (val.description) {
          checkExamples(val, fieldPath, errors)
        }
      } else if (val.description) {
        checkExamples(val, fieldPath, errors)
      }
    }
  }
  // Also check the additionalProperties container itself if it has a description
  if (addProps.description) {
    const fieldPath = currentPrefix ? `${currentPrefix}.<value>` : '<value>'
    checkExamples(addProps, fieldPath, errors)
  }
}

function checkExamples(
  schema: Record<string, unknown>,
  fieldPath: string,
  errors: string[],
): void {
  // A removed setting has nothing worth suggesting as a value.
  if (schema.deprecated === true) return
  const examples = schema.examples
  if (!examples || !Array.isArray(examples) || examples.length === 0) {
    errors.push(fieldPath)
  }
}

/**
 * Build the full text of the config reference file: a fresh field reference
 * injected into the file's current text. Pure with respect to the file system —
 * it reads `mdxPath` but never writes. Write mode and check mode share it.
 *
 * `generate` is a seam for tests; production callers use the default.
 */
export function buildConfigReferenceFile(
  version?: string,
  mdxPath: string = CONFIG_MDX_PATH,
  generate: (version?: string) => string = generateConfigReference,
): string {
  return injectFieldReference(mdxPath, generate(version))
}

/**
 * Run the generator and return an exit code (0 = success, 1 = error).
 * Replaces `process.exit(1)` with a return value for testability.
 * The only writer in this module: `runCli` writes through it.
 */
export async function execMain(
  version?: string,
  mdxPath: string = CONFIG_MDX_PATH,
): Promise<number> {
  try {
    fs.writeFileSync(
      mdxPath,
      buildConfigReferenceFile(version, mdxPath),
      'utf-8',
    )
    return 0
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`Error generating config reference:\n${msg}`)
    return 1
  }
}

/** Distinct reasons the check can fail before reaching a content comparison. */
function classifyBuildFailure(msg: string): string {
  if (/sentinel markers not found|Malformed markers/.test(msg)) {
    return 'markers missing or reversed'
  }
  if (/No resolvable version|Invalid version format/.test(msg)) {
    return 'version unresolved'
  }
  if (/Examples check failed/.test(msg)) return 'examples missing'
  return 'cannot build'
}

/**
 * Compare the freshly built file text with the file on disk. Never writes, on
 * any path. Returns an exit code (0 = in sync, 1 = failure) instead of exiting.
 *
 * Injection preserves everything outside the markers byte-for-byte, so
 * whole-file equality is marker-region equality: prose edits outside the
 * markers are not drift.
 */
export function checkConfigReference(
  version?: string,
  mdxPath: string = CONFIG_MDX_PATH,
  generate: (version?: string) => string = generateConfigReference,
): number {
  let built: string
  let onDisk: string
  try {
    built = buildConfigReferenceFile(version, mdxPath, generate)
    onDisk = fs.readFileSync(mdxPath, 'utf-8')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(
      `Config reference check failed (${classifyBuildFailure(msg)}) for ${mdxPath}:\n${msg}`,
    )
    return 1
  }

  if (built !== onDisk) {
    console.error(
      `Config reference drift: the field reference in ${mdxPath} is out of date with the schema. ` +
        'Run `bun run config-reference:generate` and commit the result.',
    )
    return 1
  }
  return 0
}

const USAGE =
  'Usage: bun docs/scripts/generate-config-reference.ts [--check] [--version <semver>] [--help]'

type ParsedArgs =
  | { kind: 'run'; version: string | null; check: boolean }
  | { kind: 'help' }
  | { kind: 'unknown'; arg: string }

/** Parse the CLI arguments. Anything unrecognised is reported, never ignored. */
function parseArgs(args: string[]): ParsedArgs {
  let version: string | null = null
  let check = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === undefined) continue
    if (arg === '--help' || arg === '-h') {
      return { kind: 'help' }
    }
    if (arg === '--version') {
      version = args[++i] ?? null
    } else if (arg.startsWith('--version=')) {
      version = arg.slice('--version='.length)
    } else if (arg === '--check') {
      check = true
    } else {
      return { kind: 'unknown', arg }
    }
  }
  return { kind: 'run', version, check }
}

/**
 * The CLI, as a function: parse `args`, run the check or the write against
 * `mdxPath`, print the outcome and return the exit code. The write goes
 * through `execMain`, so the tested writer is the one the command line runs.
 */
export async function runCli(
  args: string[],
  mdxPath: string = CONFIG_MDX_PATH,
): Promise<number> {
  const parsed = parseArgs(args)
  if (parsed.kind === 'help') {
    console.log(USAGE)
    return 0
  }
  if (parsed.kind === 'unknown') {
    console.error(`unknown argument: ${parsed.arg}\n${USAGE}`)
    return 2
  }
  const { version, check } = parsed

  const relPath = path.relative(PROJECT_ROOT, mdxPath)

  if (check) {
    if (checkConfigReference(version ?? undefined, mdxPath) !== 0) return 1
    console.log(`✓ Field reference in ${relPath} is up to date`)
    return 0
  }

  // Inject field reference content between SYSTEMATIC:FIELD-REFERENCE markers
  const code = await execMain(version ?? undefined, mdxPath)
  if (code === 0) {
    console.log(`✓ Injected field reference into ${relPath}`)
  }
  return code
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2))
}
