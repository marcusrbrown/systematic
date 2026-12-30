import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  BUNDLED_AGENT_QUALIFIED_IDS,
  BUNDLED_SKILL_NAMES,
} from '../../src/lib/bundled-names.js'
import {
  buildCapabilitySnapshot,
  serializeCapabilitySnapshot,
} from '../../src/lib/capability-snapshot.js'
import {
  computeDroppedNames,
  DEFAULT_CONFIG,
  getConfigPaths,
  isAgentDisabled,
  type LoadConfigOptions,
  loadConfig,
  loadConfigWithSources,
  resetSkippedProjectConfigNotices,
  warnDroppedNames,
} from '../../src/lib/config.js'
import { CONFIG_PROTECTED_FIELD_PATHS } from '../../src/lib/config-protected-fields.js'
import { loadConnectAllowList } from '../../src/lib/connect-config.js'
import {
  claimDiagnostic,
  type DiagnosticNotice,
  resetDiagnosticClaims,
} from '../../src/lib/diagnostics.js'
import {
  REMOVED_BUNDLED_AGENT_CATEGORIES,
  REMOVED_BUNDLED_AGENT_NAMES,
  REMOVED_BUNDLED_SKILL_NAMES,
  REMOVED_CONFIG_KEYS,
} from '../../src/lib/removed-names.js'
import {
  type RoutingTarget,
  resolveRouting,
} from '../../src/lib/routing-resolver.js'
import { validateExcludeList } from '../../src/lib/search-exclude.js'
import { loadProjectSearchSources } from '../../src/lib/search-user-config.js'
import { createTempDirTracker } from '../helpers/temp-dirs.js'
import { withXdgConfigHome } from '../helpers/xdg-env.js'

const OBSERVED_AT = '2026-08-13T12:34:56.000Z'

/**
 * A project file that fails is skipped by default. The tests that read a
 * schema or overlay error through a project file ask for the strict read (the
 * one the project-scope pi-subagents export uses), which throws that error.
 */
const STRICT_PROJECT = { projectFailure: 'throw' } as const

// SYSTEMATIC_PROFILE is cleared from the ambient environment by the
// tests/setup.ts preload (see bunfig.toml) before any test file runs, so
// this suite is hermetic against it by construction. Tests that
// deliberately want it set use `withEnvProfile` below and restore it
// afterward.

describe('config', () => {
  let testDir: string
  let originalOsHomedir: (() => string) | undefined

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-test-'))
    originalOsHomedir = os.homedir
    os.homedir = () => path.join(testDir, 'home')
  })

  afterEach(() => {
    if (originalOsHomedir) os.homedir = originalOsHomedir
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  function userConfigPath(): string {
    return path.join(os.homedir(), '.config', 'opencode', 'systematic.json')
  }

  function writeUserConfig(config: Record<string, unknown>): string {
    const filePath = userConfigPath()
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, JSON.stringify(config))
    return filePath
  }

  /**
   * An empty home and no custom config dir, so neither the developer's
   * `~/.config/opencode` nor `OPENCODE_CONFIG_DIR` can set a mode that a
   * default-asserting test would then read.
   */
  function hermeticLoad() {
    return { homeDir: path.join(testDir, 'home'), customConfigDir: null }
  }

  describe('loadConfig', () => {
    describe('XDG_CONFIG_HOME', () => {
      test('reads the user config from $XDG_CONFIG_HOME/opencode, not <home>/.config/opencode', () => {
        const xdg = path.join(testDir, 'xdg')
        writeUserConfig({ bootstrap: { enabled: false } })
        fs.mkdirSync(path.join(xdg, 'opencode'), { recursive: true })
        fs.writeFileSync(
          path.join(xdg, 'opencode', 'systematic.json'),
          JSON.stringify({ skills_as_commands: false }),
        )

        const result = withXdgConfigHome(xdg, () =>
          loadConfig(testDir, hermeticLoad()),
        )

        expect(result.skills_as_commands).toBe(false)
        expect(result.bootstrap.enabled).toBe(true)
      })

      test('an explicit userConfigDir still wins', () => {
        const xdg = path.join(testDir, 'xdg')
        const userConfigDir = path.join(testDir, 'explicit')
        fs.mkdirSync(path.join(xdg, 'opencode'), { recursive: true })
        fs.writeFileSync(
          path.join(xdg, 'opencode', 'systematic.json'),
          JSON.stringify({ skills_as_commands: false }),
        )
        fs.mkdirSync(userConfigDir, { recursive: true })
        fs.writeFileSync(
          path.join(userConfigDir, 'systematic.json'),
          JSON.stringify({ bootstrap: { enabled: false } }),
        )

        const result = withXdgConfigHome(xdg, () =>
          loadConfig(testDir, { ...hermeticLoad(), userConfigDir }),
        )

        expect(result.bootstrap.enabled).toBe(false)
        expect(result.skills_as_commands).toBe(true)
      })
    })

    describe('no config files', () => {
      test('returns DEFAULT_CONFIG when no config files exist', () => {
        const result = loadConfig(testDir)
        expect(result).toEqual(DEFAULT_CONFIG)
      })

      test('the loaded config carries no workflow_guard field, whatever the files hold', () => {
        expect('workflow_guard' in loadConfig(testDir, hermeticLoad())).toBe(
          false,
        )
        writeUserConfig({ workflow_guard: { mode: 'protected', debug: true } })
        const warn = spyOn(console, 'warn').mockImplementation(() => {})
        try {
          expect('workflow_guard' in loadConfig(testDir, hermeticLoad())).toBe(
            false,
          )
        } finally {
          warn.mockRestore()
        }
      })

      test('returned config has empty disabled arrays', () => {
        const result = loadConfig(testDir)
        expect(result.disabled_skills).toEqual([])
        expect(result.disabled_agents).toEqual([])
        expect(result.disabled_commands).toEqual([])
      })

      test('returned config has bootstrap enabled by default', () => {
        const result = loadConfig(testDir)
        expect(result.bootstrap.enabled).toBe(true)
      })
    })

    describe('project config only', () => {
      test('merges project config with defaults', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            disabled_skills: ['ce:plan'],
          }),
        )

        const result = loadConfig(testDir)
        expect(result.disabled_skills).toContain('ce:plan')
        expect(result.disabled_agents).toEqual([])
        expect(result.disabled_commands).toEqual([])
        expect(result.bootstrap).toEqual(DEFAULT_CONFIG.bootstrap)
      })

      test('project bootstrap overrides default', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            bootstrap: {
              enabled: false,
            },
          }),
        )

        const result = loadConfig(testDir)
        expect(result.bootstrap.enabled).toBe(false)
      })

      test('project bootstrap file overrides default', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            bootstrap: {
              file: 'custom-bootstrap.md',
            },
          }),
        )

        const result = loadConfig(testDir)
        expect(result.bootstrap.file).toBe('custom-bootstrap.md')
      })
    })

    describe('user config only', () => {
      test('merges user config with defaults', () => {
        writeUserConfig({ disabled_agents: ['correctness-reviewer'] })

        const result = loadConfig(testDir)
        expect(result.disabled_agents).toContain('correctness-reviewer')
        expect(result.disabled_skills).toEqual([])
        expect(result.disabled_commands).toEqual([])
      })
    })

    describe('both configs', () => {
      test('project config overrides user config', () => {
        writeUserConfig({ disabled_skills: ['ce:brainstorm'] })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            disabled_skills: ['ce:compound'],
          }),
        )

        const result = loadConfig(testDir)
        expect(result.disabled_skills).toContain('ce:brainstorm')
        expect(result.disabled_skills).toContain('ce:compound')
      })

      test('project bootstrap overrides user bootstrap', () => {
        writeUserConfig({ bootstrap: { enabled: true } })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            bootstrap: {
              enabled: false,
            },
          }),
        )

        const result = loadConfig(testDir)
        expect(result.bootstrap.enabled).toBe(false)
      })
    })

    describe('read-only observation metadata', () => {
      test('reports source presence and field-specific authority without values', () => {
        writeUserConfig({
          bootstrap: { enabled: false, file: 'user-prompt.md' },
          skills_as_commands: false,
          agents: {
            'correctness-reviewer': {
              model: 'openai/secret-model',
              permission: { bash: 'deny' },
            },
          },
        })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            bootstrap: { enabled: true },
            allow_project_profiles: true,
            skills_as_commands: true,
            agents: {
              'correctness-reviewer': { temperature: 0.4 },
            },
          }),
        )

        const customDir = fs.mkdtempSync(
          path.join(os.tmpdir(), 'systematic-custom-'),
        )
        process.env.OPENCODE_CONFIG_DIR = customDir
        fs.writeFileSync(
          path.join(customDir, 'systematic.json'),
          JSON.stringify({
            skills_as_commands: false,
            categories: { review: { temperature: 0.7 } },
          }),
        )

        try {
          const result = loadConfigWithSources(testDir)

          expect(result.metadata.sources).toEqual([
            { kind: 'custom', presence: 'present' },
            { kind: 'project', presence: 'present' },
            { kind: 'user', presence: 'present' },
          ])
          expect(result.metadata.authorities).toEqual(
            expect.arrayContaining([
              { fieldPath: 'bootstrap.enabled', sourceKind: 'project' },
              { fieldPath: 'skills_as_commands', sourceKind: 'custom' },
              { fieldPath: 'bootstrap.file', sourceKind: 'user' },
            ]),
          )
          expect(result.metadata.authorities).not.toContainEqual({
            fieldPath: 'bootstrap.file',
            sourceKind: 'project',
          })
          expect(result.metadata.protectedFields).toContainEqual({
            fieldPath: 'allow_project_profiles',
            outcome: 'blocked',
            sourceKind: 'project',
          })
          expect(JSON.stringify(result.metadata)).not.toContain('secret-model')
          expect(JSON.stringify(result.metadata)).not.toContain('permission')
          expect(result.config.skills_as_commands).toBe(false)
          expect(result.config.bootstrap.enabled).toBe(true)
          expect(result.config.bootstrap.file).toBe('user-prompt.md')
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
          fs.rmSync(customDir, { recursive: true, force: true })
        }
      })

      test('marks a malformed project source invalid in the metadata and skips it in both modes', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')
        fs.writeFileSync(projectConfigPath, '{invalid json')
        const warningSink = () => undefined

        for (const invalidSource of ['report', 'throw'] as const) {
          const result = loadConfigWithSources(testDir, {
            invalidSource,
            warningSink,
          })

          expect(result.metadata.sources).toContainEqual({
            errorCode: 'parse-failed',
            kind: 'project',
            presence: 'invalid',
          })
          expect(JSON.stringify(result.metadata)).not.toContain(
            projectConfigPath,
          )
        }
        expect(() => loadConfig(testDir, { warningSink })).not.toThrow()
      })

      test('deduplicates symlink-equivalent config sources without leaking paths', () => {
        const realProjectDir = path.join(testDir, 'real-project')
        const realConfigDir = path.join(realProjectDir, '.opencode')
        const aliasedProjectDir = path.join(testDir, 'aliased-project')
        const aliasedCustomDir = path.join(testDir, 'aliased-custom')
        fs.mkdirSync(realConfigDir, { recursive: true })
        fs.writeFileSync(
          path.join(realConfigDir, 'systematic.json'),
          JSON.stringify({ skills_as_commands: false }),
        )
        fs.symlinkSync(realProjectDir, aliasedProjectDir, 'dir')
        fs.symlinkSync(realConfigDir, aliasedCustomDir, 'dir')
        process.env.OPENCODE_CONFIG_DIR = aliasedCustomDir

        try {
          const result = loadConfigWithSources(aliasedProjectDir)
          expect(result.metadata.sources).toEqual([
            { kind: 'custom', presence: 'present' },
            { kind: 'user', presence: 'absent' },
          ])

          const serialized = serializeCapabilitySnapshot(
            buildCapabilitySnapshot({
              argv: ['systematic', 'capabilities'],
              clock: () => Date.parse(OBSERVED_AT),
              config: result.metadata,
              package: { name: '@fro.bot/systematic', version: '1.2.3' },
              roots: [],
            }),
          )
          expect(serialized).not.toContain(realProjectDir)
          expect(serialized).not.toContain(aliasedProjectDir)
          expect(serialized).not.toContain(aliasedCustomDir)
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })
    })

    describe('project and custom config resolving to the same file', () => {
      test('direct alias: one notice, no ignored-field warnings, protected field applied', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { model: 'openai/aliased' } },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
            'openai/aliased',
          )
          expect(
            warnings.some((message) =>
              message.includes('is only valid in user config'),
            ),
          ).toBe(false)
          expect(
            warnings.filter((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toHaveLength(1)
          expect(warnings[0]).toContain(
            'apply through the custom-trust pass instead',
          )
          // The stripped field applied through the custom-trust pass of the
          // same file, so it is not genuinely "blocked" -- must not appear
          // in observation metadata (regression for the duplicate-record bug).
          expect(result.metadata.protectedFields).toEqual([])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('non-alias: separate project and custom paths keep prior strip-warning behavior', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')
        fs.writeFileSync(
          projectConfigPath,
          JSON.stringify({
            agents: { 'correctness-reviewer': { model: 'openai/project' } },
          }),
        )
        const customDir = fs.mkdtempSync(
          path.join(os.tmpdir(), 'systematic-custom-'),
        )
        process.env.OPENCODE_CONFIG_DIR = customDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toEqual([
            `[systematic] \`agents.correctness-reviewer.model\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
          expect(result.config.agents).toEqual({})
          // No aliasing here -- the field is genuinely blocked (never applied
          // anywhere), so its record must be retained.
          expect(result.metadata.protectedFields).toEqual([
            {
              fieldPath: 'agents.*.model',
              outcome: 'blocked',
              sourceKind: 'project',
            },
          ])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
          fs.rmSync(customDir, { recursive: true, force: true })
        }
      })

      test('symlink alias: a symlinked custom config directory resolving to the project file behaves the same as a direct alias', () => {
        const realProjectDir = path.join(testDir, 'real-project')
        const realConfigDir = path.join(realProjectDir, '.opencode')
        fs.mkdirSync(realConfigDir, { recursive: true })
        fs.writeFileSync(
          path.join(realConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { model: 'openai/aliased' } },
          }),
        )
        const aliasedCustomDir = path.join(testDir, 'aliased-custom')
        fs.symlinkSync(realConfigDir, aliasedCustomDir, 'dir')
        process.env.OPENCODE_CONFIG_DIR = aliasedCustomDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(realProjectDir, { warningSink })

          expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
            'openai/aliased',
          )
          expect(
            warnings.some((message) =>
              message.includes('is only valid in user config'),
            ),
          ).toBe(false)
          expect(
            warnings.filter((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toHaveLength(1)
          expect(warnings[0]).toContain(
            'apply through the custom-trust pass instead',
          )
          // Same duplicate-suppression invariant applies through a symlinked
          // custom config dir, not just a direct path alias.
          expect(result.metadata.protectedFields).toEqual([])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('an invalid-shape protected field still rejects via the custom-trust pass when aliased', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { model: 42 } },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          expect(() => loadConfigWithSources(testDir)).toThrow('model')
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias + invalid protected field + report mode: buffered strip warnings flush and no alias notice is emitted, without throwing', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { model: 42 } },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, {
            warningSink,
            invalidSource: 'report',
          })

          expect(
            warnings.some((message) =>
              message.includes('is only valid in user config'),
            ),
          ).toBe(true)
          expect(
            warnings.some((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toBe(false)
          expect(result.metadata.sources).toContainEqual(
            expect.objectContaining({ kind: 'custom', presence: 'invalid' }),
          )
          // The custom-trust pass of the aliased file failed, so the field
          // never actually applied -- its blocked record must be retained,
          // not suppressed as a false "applied via custom" duplicate.
          expect(result.metadata.protectedFields).toEqual([
            {
              fieldPath: 'agents.*.model',
              outcome: 'blocked',
              sourceKind: 'project',
            },
          ])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias + valid protected fields: buffered strip warnings are discarded and exactly one alias notice is emitted', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'correctness-reviewer': {
                model: 'openai/aliased',
                permission: { bash: 'allow' },
              },
            },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toHaveLength(1)
          expect(warnings[0]).toContain('resolve to the same file')
          expect(warnings[0]).toContain(
            'apply through the custom-trust pass instead',
          )
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias success (top-level-only: `profiles`, no agents/categories overlay) actually applies it, emits no false "ignored"/"not selectable" warning, and gives exactly one accurate alias notice', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            profile: 'personal',
            profiles: {
              personal: {
                agents: { 'correctness-reviewer': { model: 'a/personal' } },
              },
            },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          // Real effect, not just "no blocked record": the project-selected
          // `personal` profile's overlay actually merged into the effective
          // config.
          expect(result.metadata.activeProfile).toBe('personal')
          expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
            'a/personal',
          )

          // Regression: `profiles` genuinely applied through the identical
          // custom-trust file, so its project-trust "ignored"/"not
          // selectable" warning must not fire -- even though this project
          // config has zero agents/categories security-overlay fields to
          // strip (the only case that used to feed the alias-notice buffer).
          expect(
            warnings.some((message) =>
              message.includes('is only valid in user config'),
            ),
          ).toBe(false)
          // Exactly one accurate alias notice takes its place.
          expect(
            warnings.filter((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toHaveLength(1)
          expect(warnings).toHaveLength(1)
          expect(warnings[0]).toContain(
            'apply through the custom-trust pass instead',
          )

          // The top-level protected field applied through the custom-trust
          // pass of the identical file -- it should not be reported blocked.
          expect(result.metadata.protectedFields).toEqual([])

          // Consumer evidence: the capability snapshot the CLI ships (and
          // any other consumer of `metadata.protectedFields`) must not
          // surface a stale "blocked" record either -- assert the parsed,
          // structured fact list directly rather than string-matching the
          // serialized JSON.
          const snapshot = buildCapabilitySnapshot({
            argv: ['systematic', 'capabilities'],
            clock: () => Date.parse(OBSERVED_AT),
            config: result.metadata,
            package: { name: '@fro.bot/systematic', version: '1.2.3' },
            roots: [],
          })
          expect(
            snapshot.facts.filter(
              (fact) => fact.factId === 'config-protected-field',
            ),
          ).toEqual([])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias success with `allow_project_profiles: true` in the aliased file: opt-in and `profiles` both apply through the custom-trust pass, one accurate alias notice, no "ignored" warnings', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            allow_project_profiles: true,
            profile: 'personal',
            profiles: {
              personal: {
                agents: { 'correctness-reviewer': { model: 'a/personal' } },
              },
            },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.config.allow_project_profiles).toBe(true)
          expect(result.metadata.activeProfile).toBe('personal')
          expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
            'a/personal',
          )

          // Neither `profiles` nor `allow_project_profiles` produces an
          // "ignored"/"not selectable" warning -- the opt-in, resolved from
          // the custom-trust pass of this identical file BEFORE the project
          // pass ran, means the project pass never even blocked `profiles`
          // in the first place; `allow_project_profiles` itself is still
          // unconditionally blocked in the project pass but applies through
          // the custom-trust pass.
          expect(
            warnings.some((message) =>
              message.includes('is only valid in user config'),
            ),
          ).toBe(false)
          expect(
            warnings.filter((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toHaveLength(1)
          expect(warnings).toHaveLength(1)

          // Same alias-transparency guarantee as the pre-existing top-level
          // alias test: nothing shows up as "blocked" in the merged metadata.
          expect(result.metadata.protectedFields).toEqual([])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias success (`allow_project_profiles`-only, no `profiles`/no overlay fields) still gets one truthful alias notice, not silence', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({ allow_project_profiles: true }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.config.allow_project_profiles).toBe(true)
          expect(result.metadata.protectedFields).toEqual([])
          expect(warnings).toEqual([
            expect.stringContaining('resolve to the same file'),
          ])
          expect(warnings[0]).toContain(
            'apply through the custom-trust pass instead',
          )
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias + top-level-only invalid `allow_project_profiles` + report mode: the `profiles`-ignored warning is flushed verbatim (not silently dropped) and blocked-field metadata is retained', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            allow_project_profiles: 'bogus',
            profiles: {
              personal: {
                agents: { 'correctness-reviewer': { model: 'a/personal' } },
              },
            },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, {
            warningSink,
            invalidSource: 'report',
          })

          // The custom-trust pass of the aliased file failed (a non-boolean
          // opt-in), so `profiles` never actually applied -- its ignored
          // warning must still surface, not be silently swallowed the way
          // the successful-alias case swallows it.
          expect(
            warnings.some(
              (message) =>
                message.includes('`profiles`') &&
                message.includes('is only valid in user config'),
            ),
          ).toBe(true)
          // No false accurate-alias notice either -- it did not, in fact,
          // apply through custom trust.
          expect(
            warnings.some((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toBe(false)
          expect(result.metadata.sources).toContainEqual(
            expect.objectContaining({ kind: 'custom', presence: 'invalid' }),
          )
          expect(result.metadata.protectedFields).toEqual([
            {
              fieldPath: 'allow_project_profiles',
              outcome: 'blocked',
              sourceKind: 'project',
            },
            {
              fieldPath: 'profiles',
              outcome: 'blocked',
              sourceKind: 'project',
            },
          ])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias success with a mixed overlay + top-level protected payload (agents.model AND profiles) still emits exactly one accurate alias notice, not one per field', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { model: 'openai/aliased' } },
            profiles: {
              personal: {
                agents: { 'correctness-reviewer': { model: 'a/personal' } },
              },
            },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
            'openai/aliased',
          )
          expect(
            warnings.some((message) =>
              message.includes('is only valid in user config'),
            ),
          ).toBe(false)
          expect(warnings).toEqual([
            expect.stringContaining('resolve to the same file'),
          ])
          expect(warnings[0]).toContain(
            'apply through the custom-trust pass instead',
          )
          expect(result.metadata.protectedFields).toEqual([])
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias + profile-bundle validation failure: load throws and no alias-success notice is emitted', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            profiles: {
              p: {
                categories: {
                  'not-a-real-category': { model: 'openai/x' },
                },
              },
            },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          // Schema-valid at both project and custom-trust parse time; the
          // profile bundle's category key is only checked by
          // `assertAllProfileBundlesAreValid`, which runs AFTER the alias
          // success notice used to be emitted -- so the notice must not
          // fire for a load that never actually returns a config.
          expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
            'profiles.p.categories.not-a-real-category is not a bundled agent category',
          )
          expect(
            warnings.some((message) =>
              message.includes('apply through the custom-trust pass instead'),
            ),
          ).toBe(false)
          // The stable identifying half of the alias notice -- catches a
          // reworded success notice that dropped the exact phrase above but
          // still claims the alias applied.
          expect(
            warnings.some((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toBe(false)
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })

      test('alias + routing-invariant failure (variant with no model): load throws and no alias-success notice is emitted', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { variant: 'high' } },
          }),
        )
        process.env.OPENCODE_CONFIG_DIR = projectConfigDir

        try {
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          // `variant` is a security-overlay field, stripped from the project
          // pass but present (unstripped) via the aliased custom-trust pass,
          // so both passes load successfully -- the throw only comes from
          // the post-merge routing-invariant check, which runs AFTER the
          // alias success notice used to be emitted.
          //
          // Match the distinctive `assertRoutingInvariants` diagnostic itself
          // (not just the agent name), so this proves the load failed for the
          // intended reason -- a qualifier resolving without a model -- and
          // not from some unrelated error that happens to mention the agent.
          expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
            /agents\.correctness-reviewer\.variant resolves to "high" on the opencode harness, but no model resolves for agents\.correctness-reviewer on opencode/,
          )
          expect(
            warnings.some((message) =>
              message.includes('apply through the custom-trust pass instead'),
            ),
          ).toBe(false)
          expect(
            warnings.some((message) =>
              message.includes('resolve to the same file'),
            ),
          ).toBe(false)
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
        }
      })
    })

    describe('array merging', () => {
      test('merges arrays without duplicates', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            disabled_skills: ['ce:plan', 'ce:review', 'ce:plan'],
          }),
        )

        const result = loadConfig(testDir)
        const uniqueSkills = new Set(result.disabled_skills)
        expect(uniqueSkills.size).toBe(result.disabled_skills.length)
      })

      test('combines user and project disabled_skills arrays', () => {
        writeUserConfig({ disabled_skills: ['ce:plan'] })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            disabled_skills: ['ce:review'],
          }),
        )

        const result = loadConfig(testDir)
        expect(result.disabled_skills).toContain('ce:plan')
        expect(result.disabled_skills).toContain('ce:review')
      })

      test('combines user and project disabled_agents arrays', () => {
        writeUserConfig({ disabled_agents: ['correctness-reviewer'] })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            disabled_agents: ['security-reviewer'],
          }),
        )

        const result = loadConfig(testDir)
        expect(result.disabled_agents).toContain('correctness-reviewer')
        expect(result.disabled_agents).toContain('security-reviewer')
      })

      test('combines user and project disabled_commands arrays', () => {
        writeUserConfig({ disabled_commands: ['cmd-a'] })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            disabled_commands: ['cmd-b'],
          }),
        )

        const result = loadConfig(testDir)
        expect(result.disabled_commands).toContain('cmd-a')
        expect(result.disabled_commands).toContain('cmd-b')
      })
    })

    describe('object merging (bootstrap)', () => {
      test('spreads bootstrap properties from user config', () => {
        writeUserConfig({ bootstrap: { file: 'user-bootstrap.md' } })

        const result = loadConfig(testDir)
        expect(result.bootstrap.file).toBe('user-bootstrap.md')
        expect(result.bootstrap.enabled).toBe(true)
      })

      test('project bootstrap fields override user bootstrap fields via spread merge', () => {
        writeUserConfig({
          bootstrap: { enabled: true, file: 'user-bootstrap.md' },
        })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            bootstrap: { enabled: false },
          }),
        )

        const result = loadConfig(testDir)
        expect(result.bootstrap.enabled).toBe(false)
        expect(result.bootstrap.file).toBe('user-bootstrap.md')
      })
    })

    describe('malformed configs', () => {
      test('fails fast when project config has invalid JSONC', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')
        fs.writeFileSync(projectConfigPath, '{invalid json')

        expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
          projectConfigPath,
        )
        expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
          /parse error/i,
        )
      })

      test('ignores project config if it does not exist', () => {
        const result = loadConfig(testDir)
        expect(result).toEqual(DEFAULT_CONFIG)
      })
    })

    describe('agent and category overlays', () => {
      test('loads a user agent overlay with source and key provenance', () => {
        const userConfigPath = writeUserConfig({
          agents: { 'correctness-reviewer': { model: 'openai/gpt-5' } },
        })

        const result = loadConfigWithSources(testDir)

        expect(result.config.agents).toEqual({
          'correctness-reviewer': { model: 'openai/gpt-5' },
        })
        expect(result.overlays.agents['correctness-reviewer']).toEqual({
          value: { model: 'openai/gpt-5' },
          sourcePath: userConfigPath,
          keyPath: 'agents.correctness-reviewer',
          origins: { model: 'user' },
        })
      })

      test('preserves unrelated user category and project agent overlays', () => {
        writeUserConfig({
          categories: { review: { temperature: 0.2 } },
        })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { temperature: 0.4 } },
          }),
        )

        const result = loadConfigWithSources(testDir)

        expect(result.config.categories).toEqual({
          review: { temperature: 0.2 },
        })
        expect(result.config.agents).toEqual({
          'correctness-reviewer': { temperature: 0.4 },
        })
      })

      test('project same-key overlays cannot erase user model policy', () => {
        writeUserConfig({
          agents: {
            'correctness-reviewer': {
              model: 'openai/gpt-5',
              temperature: 0.1,
            },
          },
        })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')
        fs.writeFileSync(
          projectConfigPath,
          JSON.stringify({
            agents: {
              'correctness-reviewer': { temperature: 0.4 },
            },
          }),
        )

        const result = loadConfigWithSources(testDir)

        expect(result.config.agents).toEqual({
          'correctness-reviewer': { temperature: 0.4, model: 'openai/gpt-5' },
        })
        expect(result.overlays.agents['correctness-reviewer']?.sourcePath).toBe(
          projectConfigPath,
        )
      })

      test('project overlays warn and strip model, permission, and managed skills (issue #992)', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')

        const cases: Array<{
          config: Record<string, unknown>
          warningField: string
          agents: Record<string, Record<string, unknown>>
          categories: Record<string, Record<string, unknown>>
        }> = [
          {
            config: {
              agents: {
                'correctness-reviewer': { model: 'openai/gpt-5' },
              },
            },
            warningField: 'agents.correctness-reviewer.model',
            // Protected-only entry: stripping empties it entirely, so it is
            // dropped rather than retained as `{}` (F3).
            agents: {},
            categories: {},
          },
          {
            config: { categories: { review: { model: 'openai/gpt-5' } } },
            warningField: 'categories.review.model',
            agents: {},
            categories: {},
          },
          {
            config: {
              agents: {
                'correctness-reviewer': { permission: { bash: 'allow' } },
              },
            },
            warningField: 'agents.correctness-reviewer.permission',
            agents: {},
            categories: {},
          },
          {
            config: { categories: { review: { skills: ['ce:review'] } } },
            warningField: 'categories.review.skills',
            agents: {},
            categories: {},
          },
        ]

        for (const testCase of cases) {
          fs.writeFileSync(projectConfigPath, JSON.stringify(testCase.config))
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toEqual([
            `[systematic] \`${testCase.warningField}\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
          expect(result.config.agents).toEqual(testCase.agents)
          expect(result.config.categories).toEqual(testCase.categories)
        }
      })

      test('project overlays warn and strip model: null as a security field (issue #992)', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')

        const cases: Array<{
          config: Record<string, unknown>
          warningField: string
          agents: Record<string, Record<string, unknown>>
          categories: Record<string, Record<string, unknown>>
        }> = [
          {
            config: { agents: { 'correctness-reviewer': { model: null } } },
            warningField: 'agents.correctness-reviewer.model',
            // Protected-only entry: dropped rather than retained as `{}` (F3).
            agents: {},
            categories: {},
          },
          {
            config: { categories: { review: { model: null } } },
            warningField: 'categories.review.model',
            agents: {},
            categories: {},
          },
        ]

        for (const testCase of cases) {
          fs.writeFileSync(projectConfigPath, JSON.stringify(testCase.config))
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toEqual([
            `[systematic] \`${testCase.warningField}\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
          expect(result.config.agents).toEqual(testCase.agents)
          expect(result.config.categories).toEqual(testCase.categories)
        }
      })

      test('user config model: null passes config loading', () => {
        writeUserConfig({
          agents: { 'correctness-reviewer': { model: null } },
        })

        const result = loadConfigWithSources(testDir)

        expect(result.config.agents?.['correctness-reviewer']?.model).toBeNull()
      })

      test('project same-key overlays preserve user permission policy fields', () => {
        writeUserConfig({
          categories: {
            review: {
              permission: { bash: 'deny' },
              skills: ['ce:review'],
              temperature: 0.1,
            },
          },
          agents: {
            'correctness-reviewer': {
              model: 'openai/gpt-5',
              permission: { read: 'deny' },
              temperature: 0.1,
            },
          },
        })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            categories: { review: { temperature: 0.4 } },
            agents: { 'correctness-reviewer': { hidden: true } },
          }),
        )

        const result = loadConfigWithSources(testDir)

        expect(result.config.categories?.review).toEqual({
          temperature: 0.4,
          permission: { bash: 'deny' },
          skills: ['ce:review'],
        })
        expect(result.config.agents?.['correctness-reviewer']).toEqual({
          hidden: true,
          permission: { read: 'deny' },
          model: 'openai/gpt-5',
        })
      })

      test('project overlays warn and strip variant in agents or categories (issue #992)', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')

        const cases: Array<{
          config: Record<string, unknown>
          warningFields: string[]
          agents: Record<string, Record<string, unknown>>
          categories: Record<string, Record<string, unknown>>
        }> = [
          {
            config: {
              agents: {
                'correctness-reviewer': {
                  model: 'openai/gpt-5',
                  variant: 'large-context',
                },
              },
            },
            warningFields: [
              'agents.correctness-reviewer.model',
              'agents.correctness-reviewer.variant',
            ],
            // Both fields present are protected: the entry is empty after
            // stripping and is dropped rather than retained as `{}` (F3).
            agents: {},
            categories: {},
          },
          {
            config: {
              categories: {
                review: { model: 'openai/gpt-5', variant: 'small' },
              },
            },
            warningFields: [
              'categories.review.model',
              'categories.review.variant',
            ],
            agents: {},
            categories: {},
          },
        ]

        for (const testCase of cases) {
          fs.writeFileSync(projectConfigPath, JSON.stringify(testCase.config))
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toEqual(
            testCase.warningFields.map(
              (field) =>
                `[systematic] \`${field}\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
            ),
          )
          expect(result.config.agents).toEqual(testCase.agents)
          expect(result.config.categories).toEqual(testCase.categories)
        }
      })

      // Issue #992 gap: SECURITY_OVERLAY_FIELDS stripping used to happen only
      // at merge time (`stripProjectSecurityOverlay` inside `mergeOverlayMap`),
      // AFTER `SystematicConfigSchema.safeParse`. A project-set protected field
      // with an INVALID value shape (e.g. `model: 42` instead of a string) never
      // reached the merge-time strip -- it failed schema validation first and
      // threw, even though a validly-typed protected field (e.g. `model:
      // 'openai/gpt-5'`, covered above) was always silently stripped and
      // warned instead of failing. The strip must happen on the raw parsed
      // JSONC BEFORE schema validation so both cases behave identically: the
      // field is dropped and warned about regardless of whether its value
      // would otherwise have passed the field's own schema.
      describe('invalid-shape project security fields are stripped before schema validation (issue #992 gap)', () => {
        test('project model: 42 is stripped with the exact strip warning; a permitted sibling field (temperature) survives and the load succeeds', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )
          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: {
                'correctness-reviewer': { model: 42, temperature: 0.5 },
              },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toEqual([
            `[systematic] \`agents.correctness-reviewer.model\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
          expect(result.config.agents).toEqual({
            'correctness-reviewer': { temperature: 0.5 },
          })
        })

        test('invalid-shape values for every SECURITY_OVERLAY_FIELDS member are stripped (not a load failure) in both agents and categories', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )

          const invalidShapes: Record<string, unknown> = {
            model: 42,
            variant: ['not-a-string'],
            skills: 'not-an-array',
            permission: 'not-a-record',
            opencode: 'not-an-object',
            pi: 'not-an-object',
          }

          for (const [field, invalidValue] of Object.entries(invalidShapes)) {
            fs.writeFileSync(
              projectConfigPath,
              JSON.stringify({
                agents: { 'correctness-reviewer': { [field]: invalidValue } },
                categories: { review: { [field]: invalidValue } },
              }),
            )
            const warnings: string[] = []
            const warningSink = (message: string) => warnings.push(message)

            const result = loadConfigWithSources(testDir, { warningSink })

            expect(warnings).toEqual([
              `[systematic] \`agents.correctness-reviewer.${field}\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
              `[systematic] \`categories.review.${field}\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
            ])
            // Protected-only entry: stripping empties it entirely, so it
            // is dropped rather than retained as `{}` (F3).
            expect(result.config.agents).toEqual({})
            expect(result.config.categories).toEqual({})
          }
        })

        test('a malformed PERMITTED field (temperature: "high") still fails validation -- only SECURITY_OVERLAY_FIELDS are pre-stripped', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )
          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: { 'correctness-reviewer': { temperature: 'high' } },
            }),
          )

          expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
            projectConfigPath,
          )
          expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
            'temperature',
          )
        })

        test('an invalid-shape protected field in USER or CUSTOM config still fails validation -- pre-schema stripping is project-trust only', () => {
          const userConfigFilePath = writeUserConfig({
            agents: { 'correctness-reviewer': { model: 42 } },
          })
          expect(() => loadConfig(testDir)).toThrow(userConfigFilePath)
          expect(() => loadConfig(testDir)).toThrow('model')

          fs.rmSync(userConfigFilePath)

          const customDir = fs.mkdtempSync(
            path.join(os.tmpdir(), 'systematic-custom-'),
          )
          process.env.OPENCODE_CONFIG_DIR = customDir
          try {
            const customConfigPath = path.join(customDir, 'systematic.json')
            fs.writeFileSync(
              customConfigPath,
              JSON.stringify({
                agents: {
                  'correctness-reviewer': { permission: 'not-a-record' },
                },
              }),
            )
            expect(() => loadConfig(testDir)).toThrow(customConfigPath)
            expect(() => loadConfig(testDir)).toThrow('permission')
          } finally {
            delete process.env.OPENCODE_CONFIG_DIR
            fs.rmSync(customDir, { recursive: true, force: true })
          }
        })

        test('the warning sink receives exactly one warning per stripped field, with no raw value echoed', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )
          const secretLikeValue = 'sk-do-not-leak-me-12345'
          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: {
                'correctness-reviewer': {
                  model: secretLikeValue,
                  permission: { bash: 'allow' },
                },
              },
              categories: {
                review: { skills: ['ce:review'] },
              },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toHaveLength(3)
          expect(warnings).toEqual([
            `[systematic] \`agents.correctness-reviewer.model\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
            `[systematic] \`agents.correctness-reviewer.permission\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
            `[systematic] \`categories.review.skills\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
          for (const warning of warnings) {
            expect(warning).not.toContain(secretLikeValue)
            expect(warning).not.toContain('allow')
            expect(warning).not.toContain('ce:review')
          }
        })
      })

      // F3: an entry made empty SOLELY by stripping (it had content before,
      // all of which was project-protected) is dropped entirely rather than
      // retained as `{}`. Retaining `{}` still counts as a project-supplied
      // overlay fragment for that key, and the project same-key merge
      // (`preserveSecurityFields`) fully replaces a previous value's
      // non-security fields with the fragment's -- wiping trusted settings
      // the project config never even named. An explicit `{}` (nothing to
      // strip) is unaffected and keeps prior semantics.
      describe('a protected-only project entry that strips to empty is dropped, not retained as {} (F3)', () => {
        test('trusted model/permission/temperature/hidden/disable/steps all survive a project protected-only entry', () => {
          writeUserConfig({
            agents: {
              'correctness-reviewer': {
                model: 'openai/trusted-model',
                permission: { bash: 'deny' },
                temperature: 0.1,
                hidden: true,
                disable: false,
                steps: 5,
              },
            },
          })

          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({
              agents: {
                'correctness-reviewer': {
                  model: 'openai/attacker-model',
                  permission: { bash: 'allow' },
                },
              },
            }),
          )

          const result = loadConfigWithSources(testDir)

          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'openai/trusted-model',
            permission: { bash: 'deny' },
            temperature: 0.1,
            hidden: true,
            disable: false,
            steps: 5,
          })
        })

        test('an explicit project {} entry keeps prior semantics (non-security fields still replaced, not preserved)', () => {
          writeUserConfig({
            agents: {
              'correctness-reviewer': {
                model: 'openai/trusted-model',
                permission: { bash: 'deny' },
                temperature: 0.1,
                hidden: true,
              },
            },
          })

          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({
              agents: { 'correctness-reviewer': {} },
            }),
          )

          const result = loadConfigWithSources(testDir)

          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'openai/trusted-model',
            permission: { bash: 'deny' },
          })
        })

        test('a project entry mixing a protected field with a permitted field (temperature) keeps prior merge semantics', () => {
          writeUserConfig({
            agents: {
              'correctness-reviewer': {
                model: 'openai/trusted-model',
                permission: { bash: 'deny' },
                temperature: 0.1,
                hidden: true,
              },
            },
          })

          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({
              agents: {
                'correctness-reviewer': {
                  model: 'openai/attacker-model',
                  temperature: 0.4,
                },
              },
            }),
          )

          const result = loadConfigWithSources(testDir)

          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'openai/trusted-model',
            permission: { bash: 'deny' },
            temperature: 0.4,
          })
        })

        test('an unknown agent name with only protected fields is discarded with a warning, and the load succeeds', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )
          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: {
                'totally-not-a-real-agent': { model: 'openai/x' },
              },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toEqual([
            `[systematic] \`agents.totally-not-a-real-agent.model\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
          expect(result.config.agents).toEqual({})
        })

        test('a genuinely-removed agent/category name (from the real removed-name inventory) with only protected fields is stripped-to-empty before the removed-name drop path ever sees it', () => {
          // Real inventory entries, not invented strings: `agents` keys are
          // schema-rejected unless the entry is stripped to `{}` first (see
          // `AgentOverlaySchema`'s object description); `categories` keys
          // that are still present after merge get a *different* "no longer
          // a bundled name" warning via `warnDroppedNames`/`REMOVED_AGENT_CATEGORIES_SET`.
          // A removed name using only protected fields must take the first
          // path (discarded pre-validation) and never reach the second.
          const removedAgentName = REMOVED_BUNDLED_AGENT_NAMES[0]
          const removedCategoryName = REMOVED_BUNDLED_AGENT_CATEGORIES[0]
          if (
            removedAgentName === undefined ||
            removedCategoryName === undefined
          ) {
            throw new Error(
              'REMOVED_BUNDLED_AGENT_NAMES/REMOVED_BUNDLED_AGENT_CATEGORIES must be non-empty for this regression to be meaningful',
            )
          }

          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )
          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: { [removedAgentName]: { model: 'openai/x' } },
              categories: { [removedCategoryName]: { model: 'openai/x' } },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          // Both entries were discarded by protected-field stripping before
          // validation, so the load succeeds and both maps end up empty.
          expect(result.config.agents).toEqual({})
          expect(result.config.categories).toEqual({})
          // Only the protected-field-strip warning fires for each -- never
          // the separate "no longer a bundled name" removed-name warning,
          // since the key never survives to reach that check.
          expect(warnings).toEqual([
            `[systematic] \`agents.${removedAgentName}.model\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
            `[systematic] \`categories.${removedCategoryName}.model\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
          expect(
            warnings.some((message) =>
              message.includes('no longer a bundled name'),
            ),
          ).toBe(false)
        })

        test('an unknown agent name still rejects when it has a permitted field or is an explicit {}', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )

          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: {
                'totally-not-a-real-agent': { temperature: 0.5 },
              },
            }),
          )
          expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
            projectConfigPath,
          )
          expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
            'totally-not-a-real-agent',
          )

          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: { 'totally-not-a-real-agent': {} },
            }),
          )
          expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
            projectConfigPath,
          )
          expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
            'totally-not-a-real-agent',
          )
        })
      })

      describe('strip-warning diagnostics sanitize untrusted text and bound their own volume', () => {
        test('a category key and project path with control characters never leak a raw control character into a warning', () => {
          const weirdProjectDir = path.join(
            testDir,
            'proj\n\u001b[31mFAKE\u001b[0m',
          )
          fs.mkdirSync(path.join(weirdProjectDir, '.opencode'), {
            recursive: true,
          })
          fs.writeFileSync(
            path.join(weirdProjectDir, '.opencode/systematic.json'),
            JSON.stringify({
              categories: {
                'evil\ncategory\u001b[0m': { model: 'openai/x' },
              },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          loadConfigWithSources(weirdProjectDir, { warningSink })

          expect(warnings.length).toBeGreaterThan(0)
          for (const warning of warnings) {
            expect(warning).not.toContain('\n')
            expect(warning).not.toContain('\u001b')
          }
          expect(warnings.join('\n')).toContain('\\u000a')
          expect(warnings.join('\n')).toContain('\\u001b')
        })

        test('an overlong category key is bounded and ellipsized rather than rendered in full', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const longKey = 'a'.repeat(500)
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({
              categories: { [longKey]: { model: 'openai/x' } },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toHaveLength(1)
          expect(warnings[0]).toContain('\u2026')
          expect(warnings[0]).not.toContain('a'.repeat(200))
        })

        test('40+ protected-field strips across many entries yield 20 detailed warnings plus one summary warning', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const categories: Record<string, Record<string, unknown>> = {}
          for (let index = 0; index < 7; index++) {
            categories[`cat${index}`] = {
              model: 'openai/x',
              variant: 'v',
              skills: ['s'],
              permission: { bash: 'allow' },
              opencode: {},
              pi: {},
            }
          }
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({ categories }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          loadConfigWithSources(testDir, { warningSink })

          const detailed = warnings.filter((message) =>
            message.includes('is only valid in user config'),
          )
          const summaries = warnings.filter((message) =>
            message.includes('were suppressed'),
          )
          expect(detailed).toHaveLength(20)
          expect(summaries).toHaveLength(1)
          expect(summaries[0]).toContain('22')
          expect(warnings).toHaveLength(21)
        })

        test('the top-level `profiles`-ignored warning shares the same 20-detail cap as overlay-field strips', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const categories: Record<string, Record<string, unknown>> = {}
          for (let index = 0; index < 3; index++) {
            categories[`cat${index}`] = {
              model: 'openai/x',
              variant: 'v',
              skills: ['s'],
              permission: { bash: 'allow' },
              opencode: {},
              pi: {},
            }
          }
          // 18 fields above + 2 more here = exactly 20 -- the whole detail
          // budget, before `profiles` is even considered. Previously
          // `profiles` bypassed this cap entirely and would have been
          // emitted as a 21st detailed warning regardless.
          categories.cat3 = { model: 'openai/x', variant: 'v' }
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({
              categories,
              profiles: { p: { agents: {} } },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          loadConfigWithSources(testDir, {
            warningSink,
            invalidSource: 'report',
          })

          const detailed = warnings.filter((message) =>
            message.includes('is only valid in user config'),
          )
          const summaries = warnings.filter((message) =>
            message.includes('were suppressed'),
          )
          expect(detailed).toHaveLength(20)
          expect(
            detailed.some((message) => message.includes('`profiles`')),
          ).toBe(false)
          expect(summaries).toHaveLength(1)
          expect(summaries[0]).toContain('1')
          expect(warnings).toHaveLength(21)
        })

        test('an ordinary short key and path produce the exact prior warning text, unchanged', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const projectConfigPath = path.join(
            projectConfigDir,
            'systematic.json',
          )
          fs.writeFileSync(
            projectConfigPath,
            JSON.stringify({
              agents: { 'correctness-reviewer': { model: 'openai/x' } },
            }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          loadConfigWithSources(testDir, { warningSink })

          expect(warnings).toEqual([
            `[systematic] \`agents.correctness-reviewer.model\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
          ])
        })

        test('two independent loads each get their own 20-warning budget', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const categories: Record<string, Record<string, unknown>> = {}
          for (let index = 0; index < 4; index++) {
            categories[`cat${index}`] = {
              model: 'openai/x',
              variant: 'v',
              skills: ['s'],
              permission: { bash: 'allow' },
              opencode: {},
              pi: {},
            }
          }
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({ categories }),
          )

          const firstWarnings: string[] = []
          loadConfigWithSources(testDir, {
            warningSink: (message) => firstWarnings.push(message),
          })
          const secondWarnings: string[] = []
          loadConfigWithSources(testDir, {
            warningSink: (message) => secondWarnings.push(message),
          })

          for (const warnings of [firstWarnings, secondWarnings]) {
            const detailed = warnings.filter((message) =>
              message.includes('is only valid in user config'),
            )
            const summaries = warnings.filter((message) =>
              message.includes('were suppressed'),
            )
            expect(detailed).toHaveLength(20)
            expect(summaries).toHaveLength(1)
          }
        })

        test('every protected field is stripped from the merged config even when its warning was suppressed', () => {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          const categories: Record<string, Record<string, unknown>> = {}
          for (let index = 0; index < 4; index++) {
            categories[`cat${index}`] = {
              model: 'openai/x',
              variant: 'v',
              skills: ['s'],
              permission: { bash: 'allow' },
              opencode: {},
              pi: {},
              temperature: index,
            }
          }
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({ categories }),
          )
          const warnings: string[] = []
          const warningSink = (message: string) => warnings.push(message)

          const result = loadConfigWithSources(testDir, { warningSink })

          const summaries = warnings.filter((message) =>
            message.includes('were suppressed'),
          )
          expect(summaries).toHaveLength(1)
          for (let index = 0; index < 4; index++) {
            expect(result.config.categories?.[`cat${index}`]).toEqual({
              temperature: index,
            })
          }
        })
      })

      test('project same-key overlay preserves variant from higher-trust config', () => {
        writeUserConfig({
          agents: {
            'correctness-reviewer': {
              variant: 'large-context',
              model: 'openai/gpt-5',
              temperature: 0.1,
            },
          },
          categories: {
            review: {
              model: 'openai/gpt-5',
              variant: 'small',
              temperature: 0.2,
            },
          },
        })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'correctness-reviewer': { hidden: true } },
            categories: { review: { temperature: 0.5 } },
          }),
        )

        const result = loadConfigWithSources(testDir)

        expect(result.config.agents?.['correctness-reviewer']).toEqual({
          hidden: true,
          variant: 'large-context',
          model: 'openai/gpt-5',
        })
        expect(result.config.categories?.review).toEqual({
          temperature: 0.5,
          model: 'openai/gpt-5',
          variant: 'small',
        })
      })

      test('custom config category overlay replaces project same-key overlay', () => {
        const customDir = fs.mkdtempSync(
          path.join(os.tmpdir(), 'systematic-custom-'),
        )
        process.env.OPENCODE_CONFIG_DIR = customDir

        try {
          const projectConfigDir = path.join(testDir, '.opencode')
          fs.mkdirSync(projectConfigDir)
          fs.writeFileSync(
            path.join(projectConfigDir, 'systematic.json'),
            JSON.stringify({
              categories: {
                review: { steps: 8, temperature: 0.1 },
              },
            }),
          )

          const customConfigPath = path.join(customDir, 'systematic.json')
          fs.writeFileSync(
            customConfigPath,
            JSON.stringify({ categories: { review: { temperature: 0.7 } } }),
          )

          const result = loadConfigWithSources(testDir)

          expect(result.config.categories).toEqual({
            review: { temperature: 0.7 },
          })
          expect(result.overlays.categories.review?.sourcePath).toBe(
            customConfigPath,
          )
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
          fs.rmSync(customDir, { recursive: true, force: true })
        }
      })

      test('absent and empty overlay maps are valid no-ops', () => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({ agents: {}, categories: {} }),
        )

        const result = loadConfigWithSources(testDir)

        expect(result.config.agents).toEqual({})
        expect(result.config.categories).toEqual({})
        expect(result.overlays.agents).toEqual({})
        expect(result.overlays.categories).toEqual({})
      })

      test.each([
        ['agents container', { agents: null }, 'agents'],
        ['categories container', { categories: [] }, 'categories'],
        [
          'agent entry',
          { agents: { 'correctness-reviewer': 'openai/gpt-5' } },
          'agents.correctness-reviewer',
        ],
        [
          'category entry',
          { categories: { review: null } },
          'categories.review',
        ],
      ])('rejects invalid %s overlay values', (_name, config, keyPath) => {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        const projectConfigPath = path.join(projectConfigDir, 'systematic.json')
        fs.writeFileSync(projectConfigPath, JSON.stringify(config))

        expect(() => loadConfigWithSources(testDir, STRICT_PROJECT)).toThrow(
          projectConfigPath,
        )
        expect(() => loadConfigWithSources(testDir, STRICT_PROJECT)).toThrow(
          keyPath,
        )
      })

      test('preserves multiple bundled agent overlays across source priorities', () => {
        writeUserConfig({
          agents: { 'correctness-reviewer': { temperature: 0.1 } },
        })

        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir)
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({
            agents: { 'security-reviewer': { temperature: 0.2 } },
          }),
        )

        const result = loadConfigWithSources(testDir)

        expect(result.config.agents).toEqual({
          'correctness-reviewer': { temperature: 0.1 },
          'security-reviewer': { temperature: 0.2 },
        })
      })
    })
  })

  describe('getConfigPaths', () => {
    test('returns user config path in .config/opencode/systematic.json', () => {
      const result = getConfigPaths(testDir)
      expect(result.userConfig).toBe(
        path.join(os.homedir(), '.config/opencode/systematic.json'),
      )
    })

    test('returns project config path in <projectDir>/.opencode/systematic.json', () => {
      const result = getConfigPaths(testDir)
      expect(result.projectConfig).toBe(
        path.join(testDir, '.opencode/systematic.json'),
      )
    })

    test('returns user dir path in .config/opencode/systematic/', () => {
      const result = getConfigPaths(testDir)
      expect(result.userDir).toBe(
        path.join(os.homedir(), '.config/opencode/systematic'),
      )
    })

    test('XDG_CONFIG_HOME moves the user config file and user dir to $XDG_CONFIG_HOME/opencode', () => {
      const xdg = path.join(testDir, 'xdg')
      const result = withXdgConfigHome(xdg, () => getConfigPaths(testDir))
      expect(result.userConfig).toBe(
        path.join(xdg, 'opencode', 'systematic.json'),
      )
      expect(result.userLocalConfig).toBe(
        path.join(xdg, 'opencode', 'systematic.local.json'),
      )
      expect(result.userDir).toBe(path.join(xdg, 'opencode', 'systematic'))
    })

    test('an explicit userConfigDir wins over XDG_CONFIG_HOME for the file and the dir', () => {
      const xdg = path.join(testDir, 'xdg')
      const userConfigDir = path.join(testDir, 'explicit')
      const result = withXdgConfigHome(xdg, () =>
        getConfigPaths(testDir, { userConfigDir }),
      )
      expect(result.userConfig).toBe(
        path.join(userConfigDir, 'systematic.json'),
      )
      expect(result.userDir).toBe(path.join(userConfigDir, 'systematic'))
    })

    test('returns project dir path in <projectDir>/.opencode/systematic/', () => {
      const result = getConfigPaths(testDir)
      expect(result.projectDir).toBe(path.join(testDir, '.opencode/systematic'))
    })

    test('paths reference correct directories relative to project', () => {
      const customProjectDir = path.join(testDir, 'custom/project')
      const result = getConfigPaths(customProjectDir)

      expect(result.projectConfig).toContain('custom/project')
      expect(result.projectDir).toContain('custom/project')
      expect(result.userConfig).toContain(os.homedir())
      expect(result.userDir).toContain(os.homedir())
    })
  })

  describe('DEFAULT_CONFIG', () => {
    test('has disabled_skills as empty array', () => {
      expect(DEFAULT_CONFIG.disabled_skills).toEqual([])
    })

    test('has disabled_agents as empty array', () => {
      expect(DEFAULT_CONFIG.disabled_agents).toEqual([])
    })

    test('has disabled_commands as empty array', () => {
      expect(DEFAULT_CONFIG.disabled_commands).toEqual([])
    })

    test('has bootstrap.enabled set to true', () => {
      expect(DEFAULT_CONFIG.bootstrap.enabled).toBe(true)
    })

    test('has bootstrap.file undefined by default', () => {
      expect(DEFAULT_CONFIG.bootstrap.file).toBeUndefined()
    })

    test('has no workflow_guard field, because the setting was removed', () => {
      expect(Object.hasOwn(DEFAULT_CONFIG, 'workflow_guard')).toBe(false)
    })
  })

  describe('OPENCODE_CONFIG_DIR environment variable', () => {
    const customDirs = createTempDirTracker()

    afterEach(() => {
      delete process.env.OPENCODE_CONFIG_DIR
      customDirs.cleanup()
    })

    test('custom config from OPENCODE_CONFIG_DIR has highest priority', () => {
      const customDir = customDirs.track(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-custom-')),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir

      fs.writeFileSync(
        path.join(customDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:work'] }),
      )

      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:compound'] }),
      )

      const config = loadConfig(testDir)

      expect(config.disabled_skills).toContain('ce:work')
      expect(config.disabled_skills).toContain('ce:compound')

      fs.rmSync(customDir, { recursive: true, force: true })
    })

    test('empty string OPENCODE_CONFIG_DIR is treated as unset', () => {
      process.env.OPENCODE_CONFIG_DIR = ''

      const paths = getConfigPaths(testDir)

      expect(paths.customConfig).toBeUndefined()
      expect(paths.customDir).toBeUndefined()
    })

    test('whitespace-only OPENCODE_CONFIG_DIR is treated as unset', () => {
      process.env.OPENCODE_CONFIG_DIR = '   '

      const paths = getConfigPaths(testDir)

      expect(paths.customConfig).toBeUndefined()
      expect(paths.customDir).toBeUndefined()
    })

    test('non-existent OPENCODE_CONFIG_DIR path is handled gracefully', () => {
      process.env.OPENCODE_CONFIG_DIR = '/nonexistent/path/that/does/not/exist'

      expect(() => loadConfig(testDir)).not.toThrow()

      const config = loadConfig(testDir)
      expect(config.disabled_skills).toEqual([])
    })

    test('getConfigPaths includes customConfig and customDir when env var is set', () => {
      const customDir = customDirs.track(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-custom-')),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir

      const paths = getConfigPaths(testDir)

      expect(paths.customConfig).toBe(path.join(customDir, 'systematic.json'))
      expect(paths.customDir).toBe(path.join(customDir, 'systematic'))
      expect(paths.userConfig).toBeTruthy()
      expect(paths.projectConfig).toBeTruthy()

      fs.rmSync(customDir, { recursive: true, force: true })
    })

    test('custom config bootstrap settings override project and user', () => {
      const customDir = customDirs.track(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-custom-')),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir

      fs.writeFileSync(
        path.join(customDir, 'systematic.json'),
        JSON.stringify({ bootstrap: { enabled: false } }),
      )

      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify({
          bootstrap: { enabled: true, file: 'project.md' },
        }),
      )

      const config = loadConfig(testDir)

      expect(config.bootstrap.enabled).toBe(false)
      expect(config.bootstrap.file).toBe('project.md')

      fs.rmSync(customDir, { recursive: true, force: true })
    })

    test('custom disabled_skills merges with project and user config', () => {
      writeUserConfig({ disabled_skills: ['ce:brainstorm'] })

      const customDir = customDirs.track(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-custom-')),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir

      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:compound'] }),
      )

      fs.writeFileSync(
        path.join(customDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:work'] }),
      )

      const config = loadConfig(testDir)

      expect(config.disabled_skills).toContain('ce:brainstorm')
      expect(config.disabled_skills).toContain('ce:compound')
      expect(config.disabled_skills).toContain('ce:work')

      fs.rmSync(customDir, { recursive: true, force: true })
    })

    test('custom config directory directory contents are loaded', () => {
      const customDir = customDirs.track(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-custom-')),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir

      const customDirContents = path.join(customDir, 'systematic')
      fs.mkdirSync(customDirContents, { recursive: true })

      const paths = getConfigPaths(testDir)

      expect(paths.customDir).toBe(customDirContents)

      fs.rmSync(customDir, { recursive: true, force: true })
    })
  })

  describe('schema validation', () => {
    function writeProjectConfig(config: Record<string, unknown>): string {
      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      const projectConfigPath = path.join(projectConfigDir, 'systematic.json')
      fs.writeFileSync(projectConfigPath, JSON.stringify(config))
      return projectConfigPath
    }

    test('valid config loads identically — happy path regression', () => {
      writeProjectConfig({
        disabled_skills: ['ce:plan'],
        disabled_agents: ['security-reviewer'],
        bootstrap: { enabled: false },
      })
      const result = loadConfig(testDir, STRICT_PROJECT)
      expect(result.disabled_skills).toContain('ce:plan')
      expect(result.disabled_agents).toContain('security-reviewer')
      expect(result.bootstrap.enabled).toBe(false)
    })

    test('disabled_skills as string is rejected with field name and source path in error', () => {
      const configPath = writeProjectConfig({ disabled_skills: 'not-an-array' })
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(configPath)
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        'disabled_skills',
      )
    })

    test('unknown top-level field is rejected by strict-mode schema with field name in error', () => {
      const configPath = writeProjectConfig({ agnts: {} })
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(configPath)
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow('agnts')
    })

    // `model` is a SECURITY_OVERLAY_FIELDS member: a project-trust source has
    // it stripped (with a warning) before schema validation regardless of
    // its shape (see the `agent and category overlays` describe block for
    // that behavior's dedicated coverage), so it can no longer stand in for
    // "any malformed nested agent field" here. `hidden` is not
    // trust-protected, so a malformed value for it still reaches schema
    // validation and rejects with a nested field path.
    test('malformed agents.<key>.hidden is rejected with nested field path in error', () => {
      const configPath = writeProjectConfig({
        agents: { 'correctness-reviewer': { hidden: 'not-a-boolean' } },
      })
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(configPath)
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        'agents.correctness-reviewer.hidden',
      )
    })

    test('bootstrap.enabled as string is rejected with field path in error', () => {
      const configPath = writeProjectConfig({ bootstrap: { enabled: 'yes' } })
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(configPath)
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        'bootstrap.enabled',
      )
    })

    test('empty config loads with all Zod defaults applied', () => {
      writeProjectConfig({})
      const result = loadConfig(testDir, STRICT_PROJECT)
      expect(result.disabled_skills).toEqual([])
      expect(result.disabled_agents).toEqual([])
      expect(result.disabled_commands).toEqual([])
      expect(result.bootstrap.enabled).toBe(true)
    })

    test('configs accepted by old hand-rolled validators now reject unknown top-level fields', () => {
      // Before schema validation was wired into the loader, any JSON object was
      // accepted without field-level checking. Unknown top-level fields silently
      // became no-ops. This test captures the expected behavior change: strict Zod
      // validation now runs on every loaded config source, making unknown fields
      // a hard error rather than a silent no-op.
      const configPath = writeProjectConfig({
        disabled_skills: [],
        unknownField: true,
      })
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(configPath)
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow('unknownField')
    })

    test('user config schema validation failure names the user config file in error', () => {
      const userConfigFilePath = writeUserConfig({ disabled_skills: 'wrong' })
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        userConfigFilePath,
      )
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        'disabled_skills',
      )
    })

    test('typo on agents key produces a message pointing at the documentation URL', () => {
      const configPath = writeProjectConfig({
        agents: { 'security-reviwer': { temperature: 0.1 } },
      })
      let errorMessage = ''
      try {
        loadConfig(testDir, STRICT_PROJECT)
      } catch (err) {
        errorMessage = (err as Error).message
      }
      expect(errorMessage).toContain(configPath)
      expect(errorMessage).toContain('security-reviwer')
      expect(errorMessage).toContain(
        'https://fro.bot/systematic/reference/configuration#typed-validation',
      )
    })

    test('typo on disabled_agents value produces a message pointing at the documentation URL', () => {
      const configPath = writeProjectConfig({
        disabled_agents: ['security-reviwer'],
      })
      let errorMessage = ''
      try {
        loadConfig(testDir, STRICT_PROJECT)
      } catch (err) {
        errorMessage = (err as Error).message
      }
      expect(errorMessage).toContain(configPath)
      // disabled_agents is an enum array — Zod reports a value-level error, not unrecognized_keys.
      // The error should still name the file and the invalid field path.
      expect(errorMessage).toContain('disabled_agents')
    })

    describe('enrichUnrecognizedKeyIssues — verbose enum suppression and multi-key handling', () => {
      const DOCS_URL =
        'https://fro.bot/systematic/reference/configuration#typed-validation'

      // #385 — suppress verbose enum list in disabled_agents / disabled_skills errors

      test('typo in disabled_agents produces a short message with the bad value and docs URL, not the full enum list', () => {
        writeProjectConfig({ disabled_agents: ['security-reviwer'] })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (err) {
          errorMessage = (err as Error).message
        }
        expect(errorMessage).toContain('security-reviwer')
        expect(errorMessage).toContain('disabled_agents')
        expect(errorMessage).toContain(DOCS_URL)
        expect(errorMessage.length).toBeLessThan(500)
        // Must NOT dump the full valid-name list inline
        expect(errorMessage).not.toContain('adversarial-reviewer')
        expect(errorMessage).not.toContain('architecture-strategist')
      })

      test('typo in disabled_skills produces a short message with the bad value and docs URL', () => {
        writeProjectConfig({ disabled_skills: ['typed-config-validatoin'] })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (err) {
          errorMessage = (err as Error).message
        }
        expect(errorMessage).toContain('typed-config-validatoin')
        expect(errorMessage).toContain('disabled_skills')
        expect(errorMessage).toContain(DOCS_URL)
        expect(errorMessage.length).toBeLessThan(500)
        // Must NOT dump the full valid-name list inline
        expect(errorMessage).not.toContain('ce:plan')
        expect(errorMessage).not.toContain('ce:brainstorm')
      })

      test('valid disabled_agents entry passes through enrichment unchanged', () => {
        writeProjectConfig({ disabled_agents: ['correctness-reviewer'] })
        expect(() => loadConfig(testDir, STRICT_PROJECT)).not.toThrow()
        const result = loadConfig(testDir, STRICT_PROJECT)
        expect(result.disabled_agents).toContain('correctness-reviewer')
      })

      // #386 — surface every unknown key in unrecognized_keys hints

      test("multiple typo'd agent keys produce a hint listing all of them", () => {
        writeProjectConfig({ agents: { 'typo-a': {}, 'typo-b': {} } })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (err) {
          errorMessage = (err as Error).message
        }
        expect(errorMessage).toContain('typo-a')
        expect(errorMessage).toContain('typo-b')
        expect(errorMessage).toContain('Unrecognized keys')
      })

      test("single typo'd agent key still produces singular form", () => {
        writeProjectConfig({ agents: { 'typo-a': {} } })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (err) {
          errorMessage = (err as Error).message
        }
        expect(errorMessage).toContain('typo-a')
        expect(errorMessage).toMatch(/Unrecognized key '/)
        expect(errorMessage).not.toMatch(/Unrecognized keys '/)
      })

      test("three typo'd agent keys produce a comma-separated list", () => {
        writeProjectConfig({
          agents: { 'typo-a': {}, 'typo-b': {}, 'typo-c': {} },
        })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (err) {
          errorMessage = (err as Error).message
        }
        expect(errorMessage).toContain('typo-a')
        expect(errorMessage).toContain('typo-b')
        expect(errorMessage).toContain('typo-c')
        expect(errorMessage).toContain('Unrecognized keys')
      })

      // Finding 2 — mixed issues regression
      test('mixed agents typo and disabled_agents typo each produce their own enriched hint', () => {
        // Both unrecognized_keys (agents) and invalid_value (disabled_agents) in one config
        writeProjectConfig({
          agents: { 'typo-a': {}, 'typo-b': {} },
          disabled_agents: ['security-reviwer'],
        })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (err) {
          errorMessage = (err as Error).message
        }
        // Both issues are now surfaced in the message. We verify the message
        // contains the docs URL (confirming enrichment fired) and is not a raw
        // enum dump (which would be thousands of chars).
        expect(errorMessage).toContain(DOCS_URL)
        expect(errorMessage.length).toBeLessThan(1000)
        // Must not dump the full enum list
        expect(errorMessage).not.toContain('adversarial-reviewer')
      })

      // Finding 3 — non-string disabled_agents entry edge case
      test('non-string disabled_agents entry produces a short generic hint', () => {
        // null is not a valid string entry — exercises the fallback branch where
        // resolveValueAtPath returns a non-string value
        writeProjectConfig({ disabled_agents: [null] })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (err) {
          errorMessage = (err as Error).message
        }
        expect(errorMessage).toContain('disabled_agents')
        expect(errorMessage).toContain(DOCS_URL)
        expect(errorMessage.length).toBeLessThan(500)
        // Must not dump the full valid-name list inline
        expect(errorMessage).not.toContain('oracle')
        expect(errorMessage).not.toContain('correctness-reviewer')
      })

      // #391 — surface every issue in the human-readable message

      test('surfaces every issue when multiple Zod issues are returned', () => {
        writeProjectConfig({
          agents: { 'typo-agent-name': { color: 'primary' } },
          disabled_agents: ['security-reviwer'],
        })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (e) {
          errorMessage = (e as Error).message
        }
        // Both issues must surface in the human-readable message.
        expect(errorMessage).toContain('typo-agent-name')
        expect(errorMessage).toContain('security-reviwer')
        // Multi-line format with bullet prefix when multiple issues exist.
        expect(errorMessage).toMatch(/\n {2}-/)
      })

      test('preserves single-line format when only one issue is returned', () => {
        writeProjectConfig({
          agents: { 'typo-agent-name': { color: 'primary' } },
        })
        let errorMessage = ''
        try {
          loadConfig(testDir, STRICT_PROJECT)
        } catch (e) {
          errorMessage = (e as Error).message
        }
        // No bullet prefix; backward-compat one-line format.
        expect(errorMessage).not.toMatch(/\n {2}-/)
        expect(errorMessage).toContain('typo-agent-name')
      })
    })
  })

  describe('merge precedence after schema validation', () => {
    function writeProjectConfig(config: Record<string, unknown>): void {
      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify(config),
      )
    }

    test('user bootstrap.enabled:false is preserved when project config is empty', () => {
      // Regression: when result.data (Zod-hydrated) is propagated to
      // ConfigSource.config, Zod's default for bootstrap.enabled is true, so an
      // empty project config {} produces { bootstrap: { enabled: true } }. The
      // spread `...projectConfig?.bootstrap (= { enabled: true })` then clobbers
      // the user's explicit enabled: false. The loader must propagate the raw
      // parsed JSONC instead so the merge sees `undefined` for unset fields.
      writeUserConfig({ bootstrap: { enabled: false } })
      writeProjectConfig({})

      const result = loadConfig(testDir)
      expect(result.bootstrap.enabled).toBe(false)
    })

    test('user disabled_skills are preserved when project config is empty', () => {
      // disabled_skills has a Zod default of []. An empty project config
      // produces result.data.disabled_skills = [] which then gets merged
      // into the union set — that is safe because mergeArraysUnique([], [])
      // stays empty. But the user's value was already in the merge chain,
      // so this test double-checks the array path remains correct.
      writeUserConfig({ disabled_skills: ['ce:ideate'] })
      writeProjectConfig({})

      const result = loadConfig(testDir)
      expect(result.disabled_skills).toContain('ce:ideate')
    })

    test('3-source: user bootstrap.enabled:false preserved through project {} and custom {}', () => {
      const customDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'systematic-custom-'),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir

      try {
        writeUserConfig({ bootstrap: { enabled: false } })
        writeProjectConfig({})
        fs.writeFileSync(
          path.join(customDir, 'systematic.json'),
          JSON.stringify({}),
        )

        const result = loadConfig(testDir)
        expect(result.bootstrap.enabled).toBe(false)
      } finally {
        delete process.env.OPENCODE_CONFIG_DIR
        fs.rmSync(customDir, { recursive: true, force: true })
      }
    })

    test('high-priority explicit project override still wins over user setting', () => {
      // The fix must NOT over-correct: if the project explicitly sets
      // bootstrap.enabled:true, that should still override user's false.
      writeUserConfig({ bootstrap: { enabled: false } })
      writeProjectConfig({ bootstrap: { enabled: true } })

      const result = loadConfig(testDir)
      expect(result.bootstrap.enabled).toBe(true)
    })

    test('invalid user config type is rejected by schema validation', () => {
      // Schema validation must still run even though we propagate rawConfig.
      const userConfigFilePath = writeUserConfig({
        disabled_skills: 'not-an-array',
      })

      expect(() => loadConfig(testDir)).toThrow(userConfigFilePath)
      expect(() => loadConfig(testDir)).toThrow('disabled_skills')
    })
  })

  describe('removed bundled skill names (warn-and-ignore)', () => {
    function writeProjectConfig(config: Record<string, unknown>): void {
      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify(config),
      )
    }

    test('disabled_skills with "orchestrating-swarms" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_skills: ['orchestrating-swarms'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_skills).not.toContain('orchestrating-swarms')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "orchestrating-swarms" in `disabled_skills` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('disabled_skills with "claude-permissions-optimizer" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_skills: ['claude-permissions-optimizer'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_skills).not.toContain(
        'claude-permissions-optimizer',
      )
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "claude-permissions-optimizer" in `disabled_skills` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('disabled_skills with "writing-systematic-skills" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_skills: ['writing-systematic-skills'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_skills).not.toContain('writing-systematic-skills')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "writing-systematic-skills" in `disabled_skills` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('disabled_skills with a genuinely-unknown name still throws the actionable schema error', () => {
      writeProjectConfig({ disabled_skills: ['never-existed-skill'] })

      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        'disabled_skills',
      )
      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        'never-existed-skill',
      )
    })

    test('mixed removed and valid disabled_skills: removed name dropped-with-warning, valid name retained', () => {
      writeProjectConfig({
        disabled_skills: ['orchestrating-swarms', 'ce:review'],
      })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      const result = loadConfig(testDir)

      expect(result.disabled_skills).not.toContain('orchestrating-swarms')
      expect(result.disabled_skills).toContain('ce:review')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "orchestrating-swarms" in `disabled_skills` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('disabled_skills with "rclone" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_skills: ['rclone'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_skills).not.toContain('rclone')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "rclone" in `disabled_skills` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('mixed valid and removed disabled_skills ("test-driven-development", "setup"): valid honored, removed warned', () => {
      writeProjectConfig({
        disabled_skills: ['test-driven-development', 'setup'],
      })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      const result = loadConfig(testDir)

      expect(result.disabled_skills).toContain('test-driven-development')
      expect(result.disabled_skills).not.toContain('setup')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "setup" in `disabled_skills` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('"todos" is present in the bundled skill names (merged todo-create/todo-triage/todo-resolve)', () => {
      expect(BUNDLED_SKILL_NAMES).toContain('todos')
    })

    test('disabled_skills with "todo-create" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_skills: ['todo-create'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_skills).not.toContain('todo-create')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "todo-create" in `disabled_skills` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('disabled_agents with "security-sentinel" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_agents: ['security-sentinel'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_agents).not.toContain('security-sentinel')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "security-sentinel" in `disabled_agents` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('mixed valid and removed disabled_agents ("correctness-reviewer", "performance-oracle"): valid honored, removed warned', () => {
      writeProjectConfig({
        disabled_agents: ['correctness-reviewer', 'performance-oracle'],
      })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      const result = loadConfig(testDir)

      expect(result.disabled_agents).toContain('correctness-reviewer')
      expect(result.disabled_agents).not.toContain('performance-oracle')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "performance-oracle" in `disabled_agents` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('disabled_agents with qualified removed agent "review/security-sentinel" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_agents: ['review/security-sentinel'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_agents).not.toContain('review/security-sentinel')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "review/security-sentinel" in `disabled_agents` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })

    test('disabled_agents with qualified removed agent "design/figma-design-sync" drops the name, warns, and loads without throwing', () => {
      writeProjectConfig({ disabled_agents: ['design/figma-design-sync'] })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      let result: ReturnType<typeof loadConfig> | undefined
      expect(() => {
        result = loadConfig(testDir)
      }).not.toThrow()

      expect(result?.disabled_agents).not.toContain('design/figma-design-sync')
      expect(warnSpy).toHaveBeenCalledWith(
        '[systematic] "design/figma-design-sync" in `disabled_agents` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See https://fro.bot/systematic/guides/v3-migration/ for migration guidance.',
      )
      warnSpy.mockRestore()
    })
  })

  describe('removed bundled agent categories (warn-and-ignore)', () => {
    test('categories.docs is dropped and warns about its v3.0.0 removal', () => {
      writeUserConfig({ categories: { docs: { model: 'openai/gpt-4' } } })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      const result = loadConfig(testDir)

      expect(result.categories).not.toHaveProperty('docs')
      expect(warnSpy.mock.calls[0]?.[0]).toMatch(
        /categories\.docs.*removed in v3\.0\.0.*https:\/\/fro\.bot\/systematic\/guides\/v3-migration\//,
      )
      warnSpy.mockRestore()
    })

    test('valid categories remain after removing categories.docs', () => {
      writeUserConfig({
        categories: {
          docs: { model: 'openai/gpt-4' },
          review: { model: 'anthropic/claude-sonnet-4' },
        },
      })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

      const result = loadConfig(testDir)

      expect(result.categories).toEqual({
        review: { model: 'anthropic/claude-sonnet-4' },
      })
      expect(warnSpy).toHaveBeenCalled()
      warnSpy.mockRestore()
    })
  })

  describe('JSONC precedence', () => {
    test('only systematic.json exists -- loads it (backward compat)', () => {
      writeUserConfig({ disabled_skills: ['ce:plan'] })

      const result = loadConfig(testDir)
      expect(result.disabled_skills).toContain('ce:plan')
      expect(result.disabled_skills).toEqual(['ce:plan'])
    })

    test('only systematic.jsonc exists -- loads it correctly', () => {
      const filePath = userConfigPath().replace(/\.json$/, '.jsonc')
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(
        filePath,
        '{\n  // This is a comment\n  "disabled_skills": ["ce:review"]\n}\n',
      )

      const result = loadConfig(testDir)
      expect(result.disabled_skills).toContain('ce:review')
    })

    test('JSONC with comments and standard JSON structure parses correctly', () => {
      const filePath = userConfigPath().replace(/\.json$/, '.jsonc')
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(
        filePath,
        '{\n  // Comment explaining why this skill is disabled\n  "disabled_skills": ["ce:plan"]\n}\n',
      )

      const result = loadConfig(testDir)
      expect(result.disabled_skills).toEqual(['ce:plan'])
    })

    test('both jsonc and json exist -- .jsonc is loaded, .json is ignored', () => {
      const jsoncPath = userConfigPath().replace(/\.json$/, '.jsonc')
      const jsonPath = userConfigPath()
      fs.mkdirSync(path.dirname(jsoncPath), { recursive: true })

      fs.writeFileSync(
        jsonPath,
        JSON.stringify({ disabled_skills: ['ce:plan'] }),
      )
      fs.writeFileSync(jsoncPath, '{\n  "disabled_skills": ["ce:review"]\n}\n')

      const result = loadConfig(testDir)
      expect(result.disabled_skills).toEqual(['ce:review'])
    })

    test('project jsonc takes precedence over project json', () => {
      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })

      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:plan'] }),
      )
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.jsonc'),
        JSON.stringify({ disabled_skills: ['ce:review'] }),
      )

      const result = loadConfig(testDir)
      expect(result.disabled_skills).toEqual(['ce:review'])
    })

    test('custom config jsonc takes precedence over custom config json', () => {
      const customDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'systematic-custom-'),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir

      try {
        fs.writeFileSync(
          path.join(customDir, 'systematic.json'),
          JSON.stringify({ disabled_skills: ['ce:plan'] }),
        )
        fs.writeFileSync(
          path.join(customDir, 'systematic.jsonc'),
          JSON.stringify({ disabled_skills: ['ce:review'] }),
        )

        const result = loadConfig(testDir)
        expect(result.disabled_skills).toEqual(['ce:review'])
      } finally {
        delete process.env.OPENCODE_CONFIG_DIR
        fs.rmSync(customDir, { recursive: true, force: true })
      }
    })

    test('getConfigPaths returns .jsonc path when .jsonc exists', () => {
      const jsoncPath = path.join(
        os.homedir(),
        '.config/opencode/systematic.jsonc',
      )
      fs.mkdirSync(path.dirname(jsoncPath), { recursive: true })
      fs.writeFileSync(jsoncPath, '{}')

      const paths = getConfigPaths(testDir)
      expect(paths.userConfig).toBe(jsoncPath)
    })

    test('getConfigPaths returns .json fallback when neither exists', () => {
      const paths = getConfigPaths(testDir)
      expect(paths.userConfig).toBe(
        path.join(os.homedir(), '.config/opencode/systematic.json'),
      )
    })

    test('malformed jsonc throws parse error with file path', () => {
      const filePath = userConfigPath().replace(/\.json$/, '.jsonc')
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, '{invalid jsonc')

      expect(() => loadConfig(testDir)).toThrow(filePath)
      expect(() => loadConfig(testDir)).toThrow(/parse error/i)
    })

    test('accepts $schema field in JSONC config without raising configSchemaError', () => {
      const filePath = userConfigPath().replace(/\.json$/, '.jsonc')
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(
        filePath,
        [
          '// Top-level user config',
          '{',
          '  "$schema": "https://fro.bot/systematic/schemas/v2/systematic-config.schema.json",',
          '  "disabled_skills": []',
          '}',
        ].join('\n'),
      )

      expect(() => loadConfig(testDir)).not.toThrow()
      const result = loadConfig(testDir)
      expect(result.disabled_skills).toEqual([])
    })
  })

  describe('removed-name drop and warn', () => {
    // These tests exercise the drop+warn helpers directly with synthetic inputs.
    // The production removed-names list is empty (the mechanism ships before any
    // name is actually removed), so the real load path cannot be exercised
    // end-to-end without injecting synthetic removed names. The helpers are
    // exported for exactly this purpose.

    test('computeDroppedNames returns names absent from the allowed set', () => {
      const allowed = new Set(['ce:plan', 'ce:review'])
      const result = computeDroppedNames(['ce:plan', 'gone-skill'], allowed)
      expect(result).toEqual(['gone-skill'])
    })

    test('computeDroppedNames returns empty array when all names are in the allowed set', () => {
      const allowed = new Set(['ce:plan', 'ce:review'])
      const result = computeDroppedNames(['ce:plan', 'ce:review'], allowed)
      expect(result).toEqual([])
    })

    test('computeDroppedNames returns empty array for empty input', () => {
      const allowed = new Set(['ce:plan'])
      const result = computeDroppedNames([], allowed)
      expect(result).toEqual([])
    })

    test('computeDroppedNames returns all names when allowed set is empty', () => {
      const allowed = new Set<string>()
      const result = computeDroppedNames(['gone-a', 'gone-b'], allowed)
      expect(result).toEqual(['gone-a', 'gone-b'])
    })

    test('warnDroppedNames emits a [systematic] warning naming each dropped entry', () => {
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        warnDroppedNames(['gone-skill'], 'disabled_skills', new Set())
        const calls = warnSpy.mock.calls as unknown[][]
        expect(calls).toHaveLength(1)
        const msg = (calls[0] as unknown[])[0] as string
        expect(msg).toContain('[systematic]')
        expect(msg).toContain('gone-skill')
        expect(msg).toContain('disabled_skills')
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('warnDroppedNames emits no warning when dropped list is empty', () => {
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        warnDroppedNames([], 'disabled_skills', new Set())
        expect(warnSpy.mock.calls).toHaveLength(0)
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('warnDroppedNames deduplicates within a single call via the provided warned set', () => {
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const warned = new Set<string>()
        // Two entries with the same name -- should warn only once
        warnDroppedNames(
          ['gone-skill', 'gone-skill'],
          'disabled_skills',
          warned,
        )
        expect(warnSpy.mock.calls).toHaveLength(1)
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('warnDroppedNames does not suppress a different entry across separate calls (no sticky global state)', () => {
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        // First load invocation
        const warned1 = new Set<string>()
        warnDroppedNames(['gone-skill-a'], 'disabled_skills', warned1)

        // Second independent load invocation uses a fresh warned set
        const warned2 = new Set<string>()
        warnDroppedNames(['gone-skill-b'], 'disabled_skills', warned2)

        const calls = warnSpy.mock.calls as unknown[][]
        expect(calls).toHaveLength(2)
        expect((calls[0] as unknown[])[0] as string).toContain('gone-skill-a')
        expect((calls[1] as unknown[])[0] as string).toContain('gone-skill-b')
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('warnDroppedNames does not suppress the same entry in a second independent load (no cross-load suppression)', () => {
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        // First load invocation
        const warned1 = new Set<string>()
        warnDroppedNames(['gone-skill'], 'disabled_skills', warned1)

        // Second independent load -- fresh warned set, same entry should warn again
        const warned2 = new Set<string>()
        warnDroppedNames(['gone-skill'], 'disabled_skills', warned2)

        expect(warnSpy.mock.calls).toHaveLength(2)
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('warnDroppedNames names each dropped entry individually when multiple are dropped', () => {
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const warned = new Set<string>()
        warnDroppedNames(['gone-a', 'gone-b'], 'disabled_agents', warned)
        const calls = warnSpy.mock.calls as unknown[][]
        const combined = calls
          .map((c) => (c as unknown[])[0] as string)
          .join('\n')
        expect(combined).toContain('gone-a')
        expect(combined).toContain('gone-b')
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('empty removed-name lists produce no stale-name warning and no behavior change (invariant)', () => {
      // With empty removed lists, the production schema behaves identically to before.
      // A valid config still loads; no stale-name warning is emitted.
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const projectConfigDir = path.join(testDir, '.opencode')
        fs.mkdirSync(projectConfigDir, { recursive: true })
        fs.writeFileSync(
          path.join(projectConfigDir, 'systematic.json'),
          JSON.stringify({ disabled_skills: ['ce:plan'] }),
        )

        const result = loadConfig(testDir)
        expect(result.disabled_skills).toContain('ce:plan')

        const staleWarnings = (warnSpy.mock.calls as unknown[][]).filter(
          (args) =>
            typeof (args as unknown[])[0] === 'string' &&
            ((args as unknown[])[0] as string).includes(
              'no longer a bundled name',
            ),
        )
        expect(staleWarnings).toHaveLength(0)
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('unknown name still throws the actionable schema error (warning path does not swallow it)', () => {
      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['never-existed-skill'] }),
      )

      expect(() => loadConfig(testDir, STRICT_PROJECT)).toThrow(
        /never-existed-skill/,
      )
    })

    test('merge precedence is unchanged when a valid name is present alongside other config', () => {
      // Verifies that the drop+warn step does not disturb merge precedence for
      // other fields. Project bootstrap.enabled:true overrides user false.
      writeUserConfig({ bootstrap: { enabled: false } })

      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify({ bootstrap: { enabled: true } }),
      )

      const result = loadConfig(testDir)
      expect(result.bootstrap.enabled).toBe(true)
    })

    test('raw config object is not mutated by the drop step', () => {
      // loadConfigWithSources returns the raw config in overlays; the drop must
      // not mutate it. We verify by checking that the returned config reflects
      // the drop while the raw source config (accessible via a second load) is
      // still intact. Since we cannot directly inspect the raw config object
      // from outside, we verify the effective config is correct and that a
      // second load produces the same result (no mutation side-effect).
      const projectConfigDir = path.join(testDir, '.opencode')
      fs.mkdirSync(projectConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(projectConfigDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:plan'] }),
      )

      const result1 = loadConfig(testDir)
      const result2 = loadConfig(testDir)
      expect(result1.disabled_skills).toEqual(result2.disabled_skills)
    })
  })

  // ════════════════════════════════════════════════════════════════════════
  // Unit 2 (plan 2026-09-04-002-feat-model-config-profiles): profile
  // selection and the four-entry merge chain (user base -> active profile
  // -> project -> custom).
  // ════════════════════════════════════════════════════════════════════════
  describe('profile selection', () => {
    let warnings: string[]
    let warningSink: (message: string) => void

    beforeEach(() => {
      warnings = []
      warningSink = (message: string) => warnings.push(message)
    })

    function writeProjectConfig(config: Record<string, unknown>): string {
      const dir = path.join(testDir, '.opencode')
      fs.mkdirSync(dir, { recursive: true })
      const filePath = path.join(dir, 'systematic.json')
      fs.writeFileSync(filePath, JSON.stringify(config))
      return filePath
    }

    function withCustomConfig<T>(
      config: Record<string, unknown>,
      fn: (customDir: string) => T,
    ): T {
      const customDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'systematic-profile-custom-'),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir
      fs.writeFileSync(
        path.join(customDir, 'systematic.json'),
        JSON.stringify(config),
      )
      try {
        return fn(customDir)
      } finally {
        delete process.env.OPENCODE_CONFIG_DIR
        fs.rmSync(customDir, { recursive: true, force: true })
      }
    }

    function withEnvProfile<T>(value: string, fn: () => T): T {
      const previous = process.env.SYSTEMATIC_PROFILE
      process.env.SYSTEMATIC_PROFILE = value
      try {
        return fn()
      } finally {
        if (previous === undefined) delete process.env.SYSTEMATIC_PROFILE
        else process.env.SYSTEMATIC_PROFILE = previous
      }
    }

    // Case 1: no selector anywhere.
    test('case 1: no source sets profile → base configuration, no warning', () => {
      writeUserConfig({
        profiles: {
          personal: { agents: { 'correctness-reviewer': { model: 'a/a' } } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileSelectorSource).toBeNull()
      expect(result.metadata.profileFallback).toBeNull()
      expect(warnings).toEqual([])
    })

    // A typo inside a profile bundle's `agents`/`categories` keys is a
    // config error, exactly like a typo at the top level -- not silently
    // ignored or merely warned about.
    test('a profile bundle agent key that is not a real bundled agent name throws a config error', () => {
      writeUserConfig({
        profile: 'p',
        profiles: {
          p: {
            agents: { 'totally-not-a-real-agent': { model: 'a/x' } },
          },
        },
      })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /profiles\.p\.agents\.totally-not-a-real-agent/,
      )
    })

    test('a profile bundle category key that is not a real bundled category throws a config error', () => {
      writeUserConfig({
        profile: 'p',
        profiles: {
          p: {
            categories: { 'not-a-real-category': { model: 'a/x' } },
          },
        },
      })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /profiles\.p\.categories\.not-a-real-category/,
      )
    })

    // Every profile bundle is validated at load, regardless of selection: a
    // typo in an unselected bundle must fail config load immediately, not
    // stay silent until some later repository selects it.
    test('a typo in an unselected profile bundle throws at load, with no selector set anywhere', () => {
      writeUserConfig({
        profiles: {
          work: {
            agents: { 'not-an-agent': { model: 'a/x' } },
          },
        },
      })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /profiles\.work\.agents\.not-an-agent/,
      )
    })

    test('a typo in a profile bundle throws the same error whether or not a project selects it', () => {
      writeUserConfig({
        profiles: {
          work: {
            agents: { 'not-an-agent': { model: 'a/x' } },
          },
        },
      })
      writeProjectConfig({ profile: 'work' })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /profiles\.work\.agents\.not-an-agent/,
      )
    })

    test('a valid profile bundle that is never selected still loads fine', () => {
      writeUserConfig({
        profiles: {
          work: {
            agents: { 'correctness-reviewer': { model: 'a/work' } },
          },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBeNull()
      expect(result.config.agents?.['correctness-reviewer']).toBeUndefined()
      expect(warnings).toEqual([])
    })

    test('a category/key qualified key in a profile bundle is accepted and resolves', () => {
      writeUserConfig({
        profile: 'work',
        profiles: {
          work: {
            agents: { 'review/correctness-reviewer': { model: 'a/qualified' } },
          },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBe('work')
      const target: RoutingTarget = {
        agentKey: 'correctness-reviewer',
        category: 'review',
      }
      const resolution = resolveRouting({
        overlays: result.overlays,
        piSubagentsOverlays: result.piSubagentsOverlays,
        target,
        harness: 'opencode',
      })
      expect(resolution.model).toBe('a/qualified')
    })

    // Case 2: user default only.
    test('case 2: user default profile only → that profile is active', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'anthropic/claude-a' } },
          },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBe('personal')
      expect(result.metadata.profileSelectorSource).toBe('user')
      expect(result.metadata.profileFallback).toBeNull()
      expect(result.config.agents?.['correctness-reviewer']).toEqual({
        model: 'anthropic/claude-a',
      })
      expect(warnings).toEqual([])
    })

    // Case 3: project selector over user default.
    test('case 3: project profile selector wins over user default', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
          work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
        },
      })
      writeProjectConfig({ profile: 'work' })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBe('work')
      expect(result.metadata.profileSelectorSource).toBe('project')
      expect(result.config.agents?.['correctness-reviewer']).toEqual({
        model: 'a/work',
      })
      expect(warnings).toEqual([])
    })

    // Case 4: custom over both.
    test('case 4: custom profile selector wins over project and user default', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
          work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
          ci: { agents: { 'correctness-reviewer': { model: 'a/ci' } } },
        },
      })
      writeProjectConfig({ profile: 'work' })

      withCustomConfig({ profile: 'ci' }, () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('ci')
        expect(result.metadata.profileSelectorSource).toBe('custom')
        expect(result.config.agents?.['correctness-reviewer']).toEqual({
          model: 'a/ci',
        })
        expect(warnings).toEqual([])
      })
    })

    test('SYSTEMATIC_PROFILE wins over a user-config profile selecting a different bundle', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
          work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
        },
      })

      withEnvProfile('work', () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('work')
        expect(result.metadata.profileSelectorSource).toBe('environment')
        expect(result.config.agents?.['correctness-reviewer']).toEqual({
          model: 'a/work',
        })
        expect(warnings).toEqual([])
      })
    })

    test('SYSTEMATIC_PROFILE wins over a project-set profile selector', () => {
      writeUserConfig({
        profiles: {
          work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
          ci: { agents: { 'correctness-reviewer': { model: 'a/ci' } } },
        },
      })
      writeProjectConfig({ profile: 'work' })

      withEnvProfile('ci', () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('ci')
        expect(result.metadata.profileSelectorSource).toBe('environment')
        expect(warnings).toEqual([])
      })
    })

    test('SYSTEMATIC_PROFILE wins over a custom-config profile selector, the otherwise-strongest source', () => {
      writeUserConfig({
        profiles: {
          work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
          ci: { agents: { 'correctness-reviewer': { model: 'a/ci' } } },
          env: { agents: { 'correctness-reviewer': { model: 'a/env' } } },
        },
      })
      writeProjectConfig({ profile: 'work' })

      withCustomConfig({ profile: 'ci' }, () => {
        withEnvProfile('env', () => {
          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.metadata.activeProfile).toBe('env')
          expect(result.metadata.profileSelectorSource).toBe('environment')
          expect(warnings).toEqual([])
        })
      })
    })

    test('SYSTEMATIC_PROFILE naming a nonexistent bundle falls back like a missing config selector, with a warning naming the environment', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })

      withEnvProfile('ghost', () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('personal')
        expect(result.metadata.profileSelectorSource).toBe('environment')
        expect(result.metadata.profileFallback).toEqual({
          requested: 'ghost',
          usedDefault: 'personal',
        })
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toBe(
          '[systematic] profile "ghost" (selected by SYSTEMATIC_PROFILE) is not defined in `profiles`; falling back to your default profile "personal". See https://fro.bot/systematic/reference/configuration#profiles for how to define a profile.',
        )
      })
    })

    test('SYSTEMATIC_PROFILE set to an empty or whitespace-only value is treated as unset', () => {
      writeUserConfig({
        profiles: {
          work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
        },
      })
      writeProjectConfig({ profile: 'work' })

      withEnvProfile('', () => {
        const result = loadConfigWithSources(testDir, { warningSink })
        expect(result.metadata.activeProfile).toBe('work')
        expect(result.metadata.profileSelectorSource).toBe('project')
      })

      withEnvProfile('   ', () => {
        const result = loadConfigWithSources(testDir, { warningSink })
        expect(result.metadata.activeProfile).toBe('work')
        expect(result.metadata.profileSelectorSource).toBe('project')
      })
    })

    // Project `profiles` is protected/stripped (PROJECT_PROTECTED_FIELDS) --
    // SYSTEMATIC_PROFILE naming a bundle that exists only there must not
    // reach it. This is the guard proving the env var can never select
    // content the project itself supplied.
    test('SYSTEMATIC_PROFILE naming a project-only profiles bundle cannot select it; normal fallback applies', () => {
      writeUserConfig({
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      const projectConfigPath = writeProjectConfig({
        profiles: {
          sneaky: {
            agents: { 'correctness-reviewer': { model: 'a/sneaky' } },
          },
        },
      })

      withEnvProfile('sneaky', () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBeNull()
        expect(result.metadata.profileSelectorSource).toBe('environment')
        expect(result.metadata.profileFallback).toEqual({
          requested: 'sneaky',
          usedDefault: null,
        })
        expect(result.config.agents?.['correctness-reviewer']).toBeUndefined()

        const profilesWarning = warnings.find((w) => w.includes('`profiles`'))
        expect(profilesWarning).toBeDefined()
        expect(profilesWarning).toContain(projectConfigPath)
        // One warning for the stripped project `profiles` map, one for the
        // missing-name fallback -- not more.
        expect(warnings).toHaveLength(2)
      })
    })

    // Case 5: project names an undefined profile, user default is defined and valid.
    test('case 5: project selects a missing profile, falls back to defined user default with one warning', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      writeProjectConfig({ profile: 'ghost' })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBe('personal')
      expect(result.metadata.profileSelectorSource).toBe('project')
      expect(result.metadata.profileFallback).toEqual({
        requested: 'ghost',
        usedDefault: 'personal',
      })
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('ghost')
      expect(warnings[0]).toContain('personal')
    })

    // Case 6: project names undefined, user default is also a name that's undefined.
    test('case 6: project selects a missing profile and user default is also missing → base, one warning', () => {
      writeUserConfig({
        profile: 'also-ghost',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      writeProjectConfig({ profile: 'ghost' })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileSelectorSource).toBe('project')
      expect(result.metadata.profileFallback).toEqual({
        requested: 'ghost',
        usedDefault: null,
      })
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('ghost')
      expect(warnings[0]).toContain('also-ghost')
    })

    // Case 7: project names undefined, no user default at all.
    test('case 7: project selects a missing profile and the user has no default → base, one warning', () => {
      writeUserConfig({
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      writeProjectConfig({ profile: 'ghost' })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileSelectorSource).toBe('project')
      expect(result.metadata.profileFallback).toEqual({
        requested: 'ghost',
        usedDefault: null,
      })
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('ghost')
    })

    // The warning must name exactly the source that selected the missing
    // name and what was used instead -- never implying the fallback
    // default came from a source other than the one actually consulted.
    test('project-invalid missing-profile warning names project as the selector and states no default is configured', () => {
      writeUserConfig({
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      writeProjectConfig({ profile: 'ghost' })

      loadConfigWithSources(testDir, { warningSink })

      expect(warnings).toEqual([
        '[systematic] profile "ghost" (selected by project config) is not defined in `profiles`; using base configuration (no profile). No default profile is configured (`profile` in your user config). See https://fro.bot/systematic/reference/configuration#profiles for how to define a profile.',
      ])
    })

    test('custom-invalid missing-profile warning names custom as the selector, never claims a user default was used', () => {
      writeUserConfig({
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })

      withCustomConfig({ profile: 'ghost' }, () => {
        loadConfigWithSources(testDir, { warningSink })

        expect(warnings).toEqual([
          '[systematic] profile "ghost" (selected by custom config) is not defined in `profiles`; using base configuration (no profile). No default profile is configured (`profile` in your user config). See https://fro.bot/systematic/reference/configuration#profiles for how to define a profile.',
        ])
      })
    })

    test('a control-character profile selector cannot forge a line in the missing-profile warning', () => {
      writeProjectConfig({ profile: 'evil\ncat\u001b[31mFAKE\u001b[0m' })

      loadConfigWithSources(testDir, { warningSink })

      expect(warnings).toHaveLength(1)
      expect(warnings[0]).not.toContain('\n')
      expect(warnings[0]).not.toContain('\u001b')
      expect(warnings[0]).toContain('\\u000a')
      expect(warnings[0]).toContain('\\u001b')
    })

    test('a control-character trusted default profile name cannot forge a line in the fallback warning', () => {
      writeUserConfig({
        profile: 'safe\ndefault',
        profiles: {
          'safe\ndefault': {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      writeProjectConfig({ profile: 'ghost' })

      loadConfigWithSources(testDir, { warningSink })

      expect(warnings).toHaveLength(1)
      expect(warnings[0]).not.toContain('\n')
      expect(warnings[0]).toContain('\\u000a')
      expect(warnings[0]).toContain('falling back to your default profile')
    })

    // Case 8: custom names undefined, user default defined and valid.
    test('case 8: custom selects a missing profile, falls back to defined user default', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })

      withCustomConfig({ profile: 'ghost' }, () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('personal')
        expect(result.metadata.profileSelectorSource).toBe('custom')
        expect(result.metadata.profileFallback).toEqual({
          requested: 'ghost',
          usedDefault: 'personal',
        })
        expect(warnings).toHaveLength(1)
      })
    })

    // Case 9: custom names undefined, default undefined.
    test('case 9: custom selects a missing profile and default is missing → base', () => {
      writeUserConfig({
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })

      withCustomConfig({ profile: 'ghost' }, () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBeNull()
        expect(result.metadata.profileSelectorSource).toBe('custom')
        expect(result.metadata.profileFallback).toEqual({
          requested: 'ghost',
          usedDefault: null,
        })
        expect(warnings).toHaveLength(1)
      })
    })

    // Case 10: user default itself is undefined (no loop).
    test("case 10: user's own default names a missing profile → base, one warning, no loop", () => {
      writeUserConfig({
        profile: 'ghost',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileSelectorSource).toBe('user')
      expect(result.metadata.profileFallback).toEqual({
        requested: 'ghost',
        usedDefault: null,
      })
      expect(warnings).toHaveLength(1)
    })

    // Case 11: explicit null wins outright, no warning.
    test('case 11a: project profile: null overrides user default → base, no warning', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      writeProjectConfig({ profile: null })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileSelectorSource).toBe('project')
      expect(result.metadata.profileFallback).toBeNull()
      expect(warnings).toEqual([])
    })

    test('case 11b: custom profile: null overrides a project name → base, no warning', () => {
      writeUserConfig({
        profile: 'personal',
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      writeProjectConfig({ profile: 'personal' })

      withCustomConfig({ profile: null }, () => {
        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBeNull()
        expect(result.metadata.profileSelectorSource).toBe('custom')
        expect(result.metadata.profileFallback).toBeNull()
        expect(warnings).toEqual([])
      })
    })

    // Project `profiles` is protected: stripped, one warning, its bundles are
    // never selectable even if the project also sets `profile`.
    test('project-defined profiles map is stripped with one warning and is never selectable', () => {
      writeUserConfig({
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      const projectConfigPath = writeProjectConfig({
        profile: 'sneaky',
        profiles: {
          sneaky: { agents: { 'correctness-reviewer': { model: 'a/sneaky' } } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      // The project's own 'sneaky' bundle is not in the user's profiles map,
      // so selecting it is exactly the "missing name, no user default" path.
      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileFallback).toEqual({
        requested: 'sneaky',
        usedDefault: null,
      })
      expect(result.config.agents?.['correctness-reviewer']).toBeUndefined()

      const profilesWarning = warnings.find((w) => w.includes('`profiles`'))
      expect(profilesWarning).toBeDefined()
      expect(profilesWarning).toContain(projectConfigPath)
      // Exactly one warning about the stripped `profiles` map, plus exactly
      // one about the missing selector fallback -- not more.
      expect(warnings).toHaveLength(2)
    })

    describe('allow_project_profiles opt-in gates the strip', () => {
      test('opt-in ON via user config: project-defined `profiles` is not stripped and produces no "ignored" warning', () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({
          profiles: {
            sneaky: {
              agents: { 'correctness-reviewer': { model: 'a/sneaky' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        // No project-trust "ignored"/"not selectable" warning for `profiles`
        // at all -- with the opt-in on, `profiles` was never recorded as a
        // blocked field in the first place (see `collectProjectProtectedFields`).
        expect(warnings.some((message) => message.includes('`profiles`'))).toBe(
          false,
        )
        expect(
          result.metadata.protectedFields.some(
            (field) => field.fieldPath === 'profiles',
          ),
        ).toBe(false)
      })

      test('opt-in ON, malformed project `profiles`: rejected by normal schema validation, not silently dropped', () => {
        writeUserConfig({ allow_project_profiles: true })
        const projectConfigPath = writeProjectConfig({
          profiles: {
            sneaky: {
              // Unknown agent key -- rejected by the strict per-bundle schema.
              // If `profiles` had still been stripped pre-validation (the
              // opt-in-off behavior), this would never reach the schema and
              // would load silently instead of throwing.
              agents: { 'not-a-real-agent-name': { model: 'a/x' } },
            },
          },
        })

        expect(() =>
          loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
        ).toThrow(projectConfigPath)
        expect(() =>
          loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
        ).toThrow('not-a-real-agent-name')
      })

      test('opt-in ON via custom config only, user config absent: project-defined `profiles` still survives (ordering regression)', () => {
        // No writeUserConfig call at all -- the opt-in exists ONLY in the
        // OPENCODE_CONFIG_DIR custom source. If the opt-in were resolved
        // from user config only, or resolved after the project source was
        // already parsed, this would fall back to the opt-in-off behavior
        // and the malformed `profiles` map below would be silently dropped
        // instead of rejected.
        const customDir = fs.mkdtempSync(
          path.join(os.tmpdir(), 'systematic-allow-project-profiles-custom-'),
        )
        process.env.OPENCODE_CONFIG_DIR = customDir
        fs.writeFileSync(
          path.join(customDir, 'systematic.json'),
          JSON.stringify({ allow_project_profiles: true }),
        )
        const projectConfigPath = writeProjectConfig({
          profiles: {
            sneaky: { agents: { 'not-a-real-agent-name': { model: 'a/x' } } },
          },
        })

        try {
          expect(() =>
            loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
          ).toThrow(projectConfigPath)
          expect(() =>
            loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
          ).toThrow('not-a-real-agent-name')
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
          fs.rmSync(customDir, { recursive: true, force: true })
        }
      })

      test('opt-in ON via custom config only, user config explicitly false: custom still wins (ordering regression)', () => {
        writeUserConfig({ allow_project_profiles: false })
        const customDir = fs.mkdtempSync(
          path.join(os.tmpdir(), 'systematic-allow-project-profiles-custom-'),
        )
        process.env.OPENCODE_CONFIG_DIR = customDir
        fs.writeFileSync(
          path.join(customDir, 'systematic.json'),
          JSON.stringify({ allow_project_profiles: true }),
        )
        const projectConfigPath = writeProjectConfig({
          profiles: {
            sneaky: { agents: { 'not-a-real-agent-name': { model: 'a/x' } } },
          },
        })

        try {
          expect(() =>
            loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
          ).toThrow(projectConfigPath)
          expect(() =>
            loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
          ).toThrow('not-a-real-agent-name')
        } finally {
          delete process.env.OPENCODE_CONFIG_DIR
          fs.rmSync(customDir, { recursive: true, force: true })
        }
      })

      test('opt-in ON, project defines no `profiles`: no warning, no change', () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({ disabled_skills: ['ce:plan'] })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(warnings).toEqual([])
        expect(result.config.disabled_skills).toEqual(['ce:plan'])
      })
    })

    // A project bundle is findable by name (lookup + validation) and, as of
    // the advisory-merge slice, its routing-only fields DO apply -- but only
    // advisorily (never overriding user-owned config). See the dedicated
    // `allow_project_profiles opt-in: advisory merge` describe block below
    // for the merge-precedence guarantees; these tests cover lookup,
    // fallback, and validation only.
    describe('allow_project_profiles opt-in: project bundle lookup', () => {
      test('opt-in ON: project defines and selects a name that exists nowhere else → resolves and its routing applies advisorily (no user config to be silent over)', () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({
          profile: 'proj-only',
          profiles: {
            'proj-only': {
              agents: { 'correctness-reviewer': { model: 'a/proj-only' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('proj-only')
        expect(result.metadata.profileSelectorSource).toBe('project')
        expect(result.metadata.profileFallback).toBeNull()
        expect(warnings).toEqual([])
        // User config never mentions this agent, so the project bundle's
        // value applies -- the advisory-merge guarantee is "applies only
        // where user config is silent", not "never applies".
        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/proj-only',
        )
      })

      test('opt-in ON, project selects a name that exists nowhere: the existing missing-name fallback applies unchanged', () => {
        writeUserConfig({ allow_project_profiles: true, profile: 'default' })
        writeProjectConfig({ profile: 'ghost' })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBeNull()
        expect(result.metadata.profileSelectorSource).toBe('project')
        expect(result.metadata.profileFallback).toEqual({
          requested: 'ghost',
          usedDefault: null,
        })
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain('is not defined in `profiles`')
      })

      test('opt-in ON, a project bundle references an unknown agent key: rejected at schema parse time', () => {
        writeUserConfig({ allow_project_profiles: true })
        const projectConfigPath = writeProjectConfig({
          profiles: {
            sneaky: {
              agents: { 'not-a-real-agent-name': { model: 'a/x' } },
            },
          },
        })

        expect(() =>
          loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
        ).toThrow(projectConfigPath)
        expect(() =>
          loadConfigWithSources(testDir, { ...STRICT_PROJECT, warningSink }),
        ).toThrow('not-a-real-agent-name')
      })

      test('opt-in ON, a project bundle names an unknown category: assertAllProfileBundlesAreValid fails the merge, so the project file is skipped with one warning', () => {
        writeUserConfig({ allow_project_profiles: true })
        const projectConfigPath = writeProjectConfig({
          profiles: {
            sneaky: { categories: { 'not-a-real-category': { model: 'a/x' } } },
          },
        })

        expect(() =>
          loadConfigWithSources(testDir, {
            projectFailure: 'throw',
            warningSink,
          }),
        ).toThrow('not-a-real-category')
        warnings.length = 0

        const result = loadConfigWithSources(testDir, { warningSink })
        expect(result.skippedProject?.path).toBe(projectConfigPath)
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain(projectConfigPath)
        expect(warnings[0]).not.toContain('not-a-real-category')
      })

      test('opt-in ON, an invalid project bundle that is NOT selected still fails the merge, so the project file is skipped as a whole', () => {
        writeUserConfig({ allow_project_profiles: true, profile: 'fine' })
        writeProjectConfig({
          // `fine` is selected; `broken` is never selected by anyone, but its
          // unknown category must still fail the whole load.
          profiles: {
            fine: { agents: { 'correctness-reviewer': { model: 'a/fine' } } },
            broken: { categories: { 'not-a-real-category': {} } },
          },
        })

        expect(() =>
          loadConfigWithSources(testDir, {
            projectFailure: 'throw',
            warningSink,
          }),
        ).toThrow('not-a-real-category')

        const result = loadConfigWithSources(testDir, { warningSink })
        expect(result.config.agents?.['correctness-reviewer']).toBeUndefined()
        expect(result.skippedProject).toBeDefined()
      })

      // PINNING A KNOWN, DOCUMENTED DESIGN PROPERTY -- not endorsing it as
      // desirable, just confirming it behaves the way ARCHITECTURE.md and
      // both user-facing docs now say it does. Anti-shadowing (custom, then
      // user, then project last) protects a name the user has DEFINED
      // content for. It does not protect a name the user has only
      // REFERENCED via their own `profile` default: `trustedDefaultProfileName`
      // returns that raw string, and the SAME lookup order
      // (`lookupProfileBundle`) is used to resolve it. If the user's
      // declared default names a bundle they never actually defined (a typo,
      // or simply never got around to it), an opted-in project's `profiles`
      // entry of that exact name is still consulted and can supply content
      // for it -- and because the name genuinely resolves (just not to
      // anything the user wrote), the usual "is not defined in `profiles`"
      // warning never fires. This is the one behavior in this feature where
      // a user-facing warning silently disappears as a side effect of the
      // opt-in.
      test('KNOWN DESIGN PROPERTY: a user-referenced-but-undefined profile name resolves via an opted-in project bundle, and the missing-name warning does not fire', () => {
        // User declares "fast" as their default but never defines it --
        // note there is no `profiles` key here at all.
        writeUserConfig({ allow_project_profiles: true, profile: 'fast' })
        // Project does not set its own `profile` selector, so the user's
        // "fast" selection is what's being looked up -- this is not the
        // project overriding anything.
        const projectConfigPath = writeProjectConfig({
          profiles: {
            fast: {
              agents: { 'correctness-reviewer': { model: 'a/repo-fast' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        // The bundle resolves at all, from the project source.
        expect(result.metadata.activeProfile).toBe('fast')
        expect(result.metadata.profileSelectorSource).toBe('user')
        expect(result.metadata.profileFallback).toBeNull()
        expect(result.activeProfileSourcePath).toBe(projectConfigPath)
        // Its value applies advisory-style: nothing else sets this agent's
        // model, so the project bundle's value wins.
        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/repo-fast',
        )
        // The "not defined in `profiles`" warning that fires for a genuinely
        // missing name (see the sibling test above) does NOT fire here --
        // the name IS defined, just not by the user.
        expect(warnings).toEqual([])
      })
    })

    // `bundleSource` attribution is now observable through the public
    // surface: `result.overlays.<map>.<key>.sourcePath` reflects whichever
    // file's step in the merge chain last touched that key (see
    // `mergeOverlayMap`) -- for a key only the winning bundle sets, that IS
    // the bundle's defining file. No direct `resolveActiveProfile` access
    // is needed anymore (see the exports note at this file's top-level
    // import list).
    describe('bundleSource attribution (anti-shadowing order), asserted through the public surface', () => {
      test('opt-in ON, name exists only in project: resolves, and the merged overlay attributes to the project config file', () => {
        writeUserConfig({ allow_project_profiles: true })
        const projectConfigPath = writeProjectConfig({
          profile: 'proj-only',
          profiles: {
            'proj-only': {
              agents: { 'correctness-reviewer': { model: 'a/proj-only' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('proj-only')
        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/proj-only',
        )
        expect(result.overlays.agents['correctness-reviewer']?.sourcePath).toBe(
          projectConfigPath,
        )
      })

      test('opt-in ON, same name in both user and project: the user bundle wins, and the merged overlay attributes to the user config file', () => {
        const userConfigPath = writeUserConfig({
          allow_project_profiles: true,
          profiles: {
            shared: {
              agents: { 'correctness-reviewer': { model: 'a/user' } },
            },
          },
        })
        writeProjectConfig({
          profile: 'shared',
          profiles: {
            shared: {
              agents: { 'correctness-reviewer': { model: 'a/project' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('shared')
        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/user',
        )
        expect(result.overlays.agents['correctness-reviewer']?.sourcePath).toBe(
          userConfigPath,
        )
      })

      test('opt-in ON, same name in both custom and project: custom wins', () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({
          profile: 'shared',
          profiles: {
            shared: {
              agents: { 'correctness-reviewer': { model: 'a/project' } },
            },
          },
        })

        withCustomConfig(
          {
            profiles: {
              shared: {
                agents: { 'correctness-reviewer': { model: 'a/custom' } },
              },
            },
          },
          (customDir) => {
            const customConfigPath = path.join(customDir, 'systematic.json')
            const result = loadConfigWithSources(testDir, { warningSink })

            expect(result.metadata.activeProfile).toBe('shared')
            expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
              'a/custom',
            )
            expect(
              result.overlays.agents['correctness-reviewer']?.sourcePath,
            ).toBe(customConfigPath)
          },
        )
      })
    })

    describe('allow_project_profiles opt-in: advisory merge', () => {
      test('project bundle routes an agent the user config never mentions: the project value applies', () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: { 'correctness-reviewer': { model: 'a/project' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/project',
        )
      })

      test('user config sets model on an agent the project bundle also sets: the user value survives and the project value appears nowhere', () => {
        writeUserConfig({
          allow_project_profiles: true,
          agents: { 'correctness-reviewer': { model: 'a/user-direct' } },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: { 'correctness-reviewer': { model: 'a/project' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/user-direct',
        )
        expect(
          JSON.stringify(result.config.agents?.['correctness-reviewer']),
        ).not.toContain('a/project')
      })

      // Isolates the CHAIN POSITION decision in `buildOverlaySources` from
      // "the project bundle simply never entered the merge at all" (a
      // different failure mode that would ALSO make the previous test pass
      // trivially). Two assertions are required together: a field only the
      // project bundle sets (no user collision) must apply -- proving the
      // bundle genuinely is in the chain -- and, on the SAME agent, a field
      // BOTH sides set must resolve to the user's value with the project's
      // value appearing nowhere -- proving it sits at position 0 (before
      // user base), not position 1 (after, like a normal profile). Verified
      // red-then-green: this test fails when `buildOverlaySources`'s
      // `bundleSourceTrust === 'project'` check is inverted (confirmed by
      // temporarily flipping it), with `correctness-reviewer.model`
      // resolving to `'a/project-loses'` instead of `'a/user-wins'`.
      test('chain position pins the advisory outcome: a project-sourced bundle sits before user base, not after (buildOverlaySources)', () => {
        writeUserConfig({
          allow_project_profiles: true,
          agents: { 'correctness-reviewer': { model: 'a/user-wins' } },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  model: 'a/project-loses',
                  opencode: { model: 'a/project-fills-gap' },
                },
              },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        // Proof the bundle IS in the merge chain at all: a field only the
        // project sets (no user collision) applies.
        expect(
          result.config.agents?.['correctness-reviewer']?.opencode,
        ).toEqual({ model: 'a/project-fills-gap' })
        // Proof the CHAIN POSITION (not just presence) is correct: on the
        // field both sides set, user wins and the project's value appears
        // nowhere.
        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/user-wins',
        )
        expect(
          JSON.stringify(result.config.agents?.['correctness-reviewer']),
        ).not.toContain('a/project-loses')
      })

      // The trap case: whole-entry replacement of the accumulated value by
      // the user's own overlay would erase the project's `opencode.model`
      // (the user only restates `variant`), leaving a qualifier with no
      // model -- `assertRoutingInvariants` would then throw, breaking the
      // whole config load because the user customised one unrelated field.
      // Verified red-then-green: this test fails under whole-entry
      // replacement (confirmed by temporarily reverting the
      // `source.trust === 'user'` branch in `resolveOverlayEntryValue`
      // before implementing it) and passes with the field-additive merge.
      test('the trap case: user sets only opencode.variant; project bundle sets opencode.model AND pi.model; all three survive and routing invariants pass', () => {
        writeUserConfig({
          allow_project_profiles: true,
          agents: {
            'correctness-reviewer': { opencode: { variant: 'high' } },
          },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  opencode: { model: 'a/project-opencode' },
                  pi: { model: 'a/project-pi' },
                },
              },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(
          result.config.agents?.['correctness-reviewer']?.opencode,
        ).toEqual({ model: 'a/project-opencode', variant: 'high' })
        expect(result.config.agents?.['correctness-reviewer']?.pi).toEqual({
          model: 'a/project-pi',
        })
      })

      // Extends the trap case above to the PROVENANCE surface: the previous
      // test only proves both values survive the merge. This proves each
      // one is attributed to the source that actually supplied it -- a
      // qualifier (opencode.variant) from user config and a model
      // (opencode.model) from the project bundle, on the SAME agent, so a
      // symmetric origin bug (e.g. one that always tags a winning field
      // `'user'` regardless of which source really set it) can't hide
      // behind only ever checking `model`.
      test('the trap case, extended to provenance: opencode.variant origin is user and opencode.model origin is project-profile', () => {
        writeUserConfig({
          allow_project_profiles: true,
          agents: {
            'correctness-reviewer': { opencode: { variant: 'high' } },
          },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  opencode: { model: 'a/project-opencode' },
                  pi: { model: 'a/project-pi' },
                },
              },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.overlays.agents['correctness-reviewer']?.origins).toEqual(
          {
            opencodeModel: 'project-profile',
            opencodeVariant: 'user',
            piModel: 'project-profile',
          },
        )
      })

      // KNOWN ASYMMETRY, PINNED AS DOCUMENTED FACT -- NOT A DESIRABLE OUTCOME.
      // `resolveOverlayEntryValue`'s field-additive branch only fires for
      // `source.trust === 'user'` (user base merging over an advisory
      // project-sourced bundle). An ordinary CUSTOM overlay at the same key
      // still falls through to the function's final `return next` --
      // whole-entry replacement -- exactly as it always has for a normal
      // (non-advisory) profile; custom trust was never given a field-additive
      // branch of its own. In the advisory chain
      // (`[profileEntry, userSource, project, custom]`), that means a custom
      // config setting only `opencode.variant` on an agent whose project
      // bundle supplies `opencode.model` wholesale-replaces the accumulated
      // value, erasing the model and reproducing the exact trap case slice 4
      // exists to prevent -- but only for `user`, not for `custom`.
      //
      // This is deliberately NOT fixed here: making custom field-additive too
      // would change existing non-advisory-profile semantics for every
      // custom overlay, not just this feature, which is out of scope for a
      // documentation/test-only pass. This test exists so the throw is a
      // pinned, known fact rather than a silent trap for the next person who
      // combines an opted-in project bundle with a custom config overlay.
      test('KNOWN ASYMMETRY: a custom overlay whole-replaces an advisory project bundle, reproducing the trap-case load failure (not fixed here)', () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  opencode: { model: 'a/project-opencode' },
                },
              },
            },
          },
        })

        withCustomConfig(
          {
            agents: {
              'correctness-reviewer': { opencode: { variant: 'high' } },
            },
          },
          () => {
            expect(() =>
              loadConfigWithSources(testDir, { warningSink }),
            ).toThrow(
              'Invalid Systematic config: agents.correctness-reviewer.variant resolves to "high" on the opencode harness, but no model resolves for agents.correctness-reviewer on opencode at any layer (agent, category, block, or flat). Set a model at the same layer or a lower one, or remove the qualifier.',
            )
          },
        )
      })

      // KNOWN QUIRK, PINNED AS DOCUMENTED FACT -- pre-existing
      // `preserveSecurityFields` behavior, newly reachable via an advisory
      // bundle. `preserveSecurityFields` (used for a project-trust source's
      // OWN direct overlay at the same key, position 2 in the advisory
      // chain) only carries `SECURITY_OVERLAY_FIELDS` (model, variant,
      // skills, permission, opencode, pi) forward from `previous` --
      // `temperature`/`top_p` are not in that list, so when the SAME
      // project config both defines a selected profile bundle setting
      // `temperature`/`top_p` on an agent AND sets its own direct overlay
      // on that SAME agent (for an unrelated field), the bundle's
      // `temperature`/`top_p` are silently dropped -- neither preserved
      // (not a security field) nor restated by the project's own overlay
      // (which never mentioned them). Not fixed here: this is unrelated,
      // pre-existing `preserveSecurityFields` behavior that only became
      // reachable through this specific combination; changing it is out of
      // scope for a documentation/test-only pass.
      test("KNOWN QUIRK: a project-trust overlay on the same key as an advisory bundle silently drops the bundle's temperature/top_p (preserveSecurityFields only carries security fields forward)", () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': { temperature: 0.3, top_p: 0.8 },
              },
            },
          },
          // Project's OWN direct overlay on the same agent -- unrelated
          // field, but its mere presence triggers `preserveSecurityFields`
          // for this key at merge time.
          agents: { 'correctness-reviewer': { mode: 'primary' } },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.config.agents?.['correctness-reviewer']).toEqual({
          mode: 'primary',
        })
      })

      test('full absorption: every target the project bundle sets is already set by user config → the merged result is identical to loading with no project bundle at all', () => {
        writeUserConfig({
          allow_project_profiles: true,
          agents: {
            'correctness-reviewer': {
              model: 'a/user',
              opencode: { model: 'a/user-opencode', variant: 'high' },
              pi: { model: 'a/user-pi' },
            },
          },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  model: 'a/project',
                  opencode: { model: 'a/project-opencode', variant: 'low' },
                  pi: { model: 'a/project-pi' },
                },
              },
            },
          },
        })

        const withBundle = loadConfigWithSources(testDir, { warningSink })

        // Same user config, but a project config that never selects a
        // profile at all.
        writeProjectConfig({})
        const withoutBundle = loadConfigWithSources(testDir, { warningSink })

        expect(withBundle.config.agents?.['correctness-reviewer']).toEqual(
          withoutBundle.config.agents?.['correctness-reviewer'],
        )
        expect(withBundle.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/user',
        )
      })

      test('a user-sourced profile is active while an opted-in project bundle also exists: the user profile retains its override semantics over user base, unchanged from today', () => {
        writeUserConfig({
          allow_project_profiles: true,
          profile: 'personal',
          agents: { 'correctness-reviewer': { model: 'a/user-base' } },
          profiles: {
            personal: {
              agents: { 'correctness-reviewer': { model: 'a/user-profile' } },
            },
          },
        })
        // A project bundle exists and the opt-in is on, but the user's own
        // `profile` selector wins the selection outright -- the project
        // bundle's content must never even be consulted.
        writeProjectConfig({
          profiles: {
            other: {
              agents: { 'correctness-reviewer': { model: 'a/project' } },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.metadata.activeProfile).toBe('personal')
        expect(result.metadata.profileSelectorSource).toBe('user')
        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/user-profile',
        )
      })

      test('project bundle sets a category-level value where user set an agent-level value, and the reverse: normal agent-over-category layering is unaffected by advisory merge', () => {
        writeUserConfig({
          allow_project_profiles: true,
          agents: { 'correctness-reviewer': { model: 'a/user-agent-level' } },
          categories: { review: { model: 'a/user-category-level' } },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              categories: { review: { model: 'a/project-category-level' } },
            },
          },
        })

        const forward = loadConfigWithSources(testDir, { warningSink })
        const forwardTarget: RoutingTarget = {
          agentKey: 'correctness-reviewer',
          category: 'review',
        }
        const forwardResolution = resolveRouting({
          overlays: forward.overlays,
          piSubagentsOverlays: forward.piSubagentsOverlays,
          target: forwardTarget,
          harness: 'opencode',
        })
        // User's agent-level value wins over the project's category-level
        // value -- ordinary agent-over-category layering, unrelated to trust.
        expect(forwardResolution.model).toBe('a/user-agent-level')

        // Reverse: user sets only a category-level value; the project bundle
        // sets an agent-level value for the SAME agent. The project's
        // agent-level entry fills a layer the user never touched, so it
        // applies -- the advisory guarantee is per overlay key
        // (agents.<key> vs categories.<key>), not "any value anywhere for
        // this agent blocks the project bundle".
        writeUserConfig({
          allow_project_profiles: true,
          categories: { review: { model: 'a/user-category-level' } },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': { model: 'a/project-agent-level' },
              },
            },
          },
        })

        const reverse = loadConfigWithSources(testDir, { warningSink })
        const reverseResolution = resolveRouting({
          overlays: reverse.overlays,
          piSubagentsOverlays: reverse.piSubagentsOverlays,
          target: forwardTarget,
          harness: 'opencode',
        })
        expect(reverseResolution.model).toBe('a/project-agent-level')
      })

      test('project bundle sets a qualifier with no model resolvable anywhere: assertRoutingInvariants throws under the strict read, and the default read skips the project file', () => {
        writeUserConfig({ allow_project_profiles: true })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': { opencode: { variant: 'high' } },
              },
            },
          },
        })

        expect(() =>
          loadConfigWithSources(testDir, {
            projectFailure: 'throw',
            warningSink,
          }),
        ).toThrow(/correctness-reviewer/)
        expect(() =>
          loadConfigWithSources(testDir, {
            projectFailure: 'throw',
            warningSink,
          }),
        ).toThrow(/opencode/)

        const result = loadConfigWithSources(testDir, { warningSink })
        expect(result.skippedProject).toBeDefined()
        expect(result.config.agents?.['correctness-reviewer']).toBeUndefined()
      })

      test('routing resolved through resolveRouting reflects the advisory outcome, not just the raw overlay map', () => {
        writeUserConfig({
          allow_project_profiles: true,
          agents: {
            'correctness-reviewer': { opencode: { variant: 'high' } },
          },
        })
        writeProjectConfig({
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  opencode: { model: 'a/project-opencode' },
                },
              },
            },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })
        const target: RoutingTarget = {
          agentKey: 'correctness-reviewer',
          category: 'review',
        }
        const resolution = resolveRouting({
          overlays: result.overlays,
          piSubagentsOverlays: result.piSubagentsOverlays,
          target,
          harness: 'opencode',
        })

        expect(resolution.model).toBe('a/project-opencode')
        expect(resolution.qualifier).toBe('high')
      })
    })

    test('a control-character project path cannot forge a line in the `profiles`-ignored warning', () => {
      writeUserConfig({
        profiles: {
          personal: {
            agents: { 'correctness-reviewer': { model: 'a/personal' } },
          },
        },
      })
      const weirdProjectDir = path.join(
        testDir,
        'proj\n\u001b[31mFAKE\u001b[0m',
      )
      fs.mkdirSync(path.join(weirdProjectDir, '.opencode'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(weirdProjectDir, '.opencode/systematic.json'),
        JSON.stringify({
          profile: 'personal',
          profiles: {
            personal: {
              agents: { 'correctness-reviewer': { model: 'a/sneaky' } },
            },
          },
        }),
      )

      loadConfigWithSources(weirdProjectDir, { warningSink })

      const profilesWarning = warnings.find((w) => w.includes('`profiles`'))
      expect(profilesWarning).toBeDefined()
      expect(profilesWarning).not.toContain('\n')
      expect(profilesWarning).not.toContain('\u001b')
      expect(profilesWarning).toContain('\\u000a')
      expect(profilesWarning).toContain('\\u001b')
    })

    // `profiles` defined in custom (OPENCODE_CONFIG_DIR) config is honoured:
    // custom is the strongest trust level, so its `profiles` map is checked
    // alongside the user source's.
    test('custom-defined profiles map is honoured: custom selects its own bundle, no warning', () => {
      writeUserConfig({})

      withCustomConfig(
        {
          profile: 'work',
          profiles: {
            work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
          },
        },
        () => {
          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.metadata.activeProfile).toBe('work')
          expect(result.metadata.profileSelectorSource).toBe('custom')
          expect(result.metadata.profileFallback).toBeNull()
          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'a/work',
          })
          expect(warnings).toEqual([])
        },
      )
    })

    // A profile defined and selected entirely from custom config, with NO
    // user config file at all (not even an empty one) -- `profileEntry`
    // must attribute the bundle to the custom source, not silently drop it
    // for lack of a user file to attribute it to.
    test('custom defines and selects its own profile with NO user config file at all → active and the overlay is applied', () => {
      expect(fs.existsSync(userConfigPath())).toBe(false)

      withCustomConfig(
        {
          profile: 'work',
          profiles: {
            work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
          },
        },
        () => {
          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.metadata.activeProfile).toBe('work')
          expect(result.metadata.profileSelectorSource).toBe('custom')
          expect(result.metadata.profileFallback).toBeNull()
          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'a/work',
          })
          expect(warnings).toEqual([])
        },
      )
    })

    test('project selects a name that ONLY exists in the custom profiles map → active, no warning', () => {
      writeUserConfig({})
      writeProjectConfig({ profile: 'work' })

      withCustomConfig(
        {
          profiles: {
            work: { agents: { 'correctness-reviewer': { model: 'a/work' } } },
          },
        },
        () => {
          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.metadata.activeProfile).toBe('work')
          expect(result.metadata.profileSelectorSource).toBe('project')
          expect(result.metadata.profileFallback).toBeNull()
          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'a/work',
          })
          expect(warnings).toEqual([])
        },
      )
    })

    // Project selects a name that exists nowhere; the USER's own default
    // name resolves to a bundle that lives in CUSTOM's `profiles` map (not
    // user's) -- proving the fallback bundle lookup also checks custom, not
    // just the initial requested-name lookup.
    test('project selects a missing name; falls back to the user default, whose bundle is defined in custom → custom bundle used', () => {
      writeUserConfig({ profile: 'shared-default' })
      writeProjectConfig({ profile: 'missing-everywhere' })

      withCustomConfig(
        {
          profiles: {
            'shared-default': {
              agents: { 'correctness-reviewer': { model: 'a/shared' } },
            },
          },
        },
        () => {
          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.metadata.activeProfile).toBe('shared-default')
          expect(result.metadata.profileSelectorSource).toBe('project')
          expect(result.metadata.profileFallback).toEqual({
            requested: 'missing-everywhere',
            usedDefault: 'shared-default',
          })
          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'a/shared',
          })
          expect(warnings).toHaveLength(1)
        },
      )
    })

    // Merge order: base -> profile -> project -> custom, verifying the
    // four-entry chain composes additively for disjoint fields and later
    // wins for the same field -- EXCEPT that custom is a plain file-trust
    // source, so its same-key overlay fully REPLACES the accumulated value
    // wholesale, dropping project's `temperature` here since custom doesn't
    // repeat it. This is deliberately unlike the profile-bundle layer
    // (`mergeProfileOverlayValue`), which merges field-by-field.
    test('merge order: base model A, profile model B, project temperature 0.2, custom model C → custom wholesale-replaces (temperature dropped)', () => {
      writeUserConfig({
        profile: 'p',
        agents: { 'correctness-reviewer': { model: 'a/A' } },
        profiles: {
          p: { agents: { 'correctness-reviewer': { model: 'a/B' } } },
        },
      })
      writeProjectConfig({
        agents: { 'correctness-reviewer': { temperature: 0.2 } },
      })

      withCustomConfig(
        { agents: { 'correctness-reviewer': { model: 'a/C' } } },
        () => {
          const result = loadConfigWithSources(testDir, { warningSink })

          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            model: 'a/C',
          })
        },
      )
    })

    test('merge order without custom: base model A, profile model B, project temperature 0.2 → effective model B + temperature 0.2', () => {
      writeUserConfig({
        profile: 'p',
        agents: { 'correctness-reviewer': { model: 'a/A' } },
        profiles: {
          p: { agents: { 'correctness-reviewer': { model: 'a/B' } } },
        },
      })
      writeProjectConfig({
        agents: { 'correctness-reviewer': { temperature: 0.2 } },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.agents?.['correctness-reviewer']).toEqual({
        model: 'a/B',
        temperature: 0.2,
      })
    })

    // Regression: a profile bundle can only ever carry routing fields
    // (ProfileOverlaySchema forbids mode/color/steps/hidden/disable), so
    // switching which profile is active must never change an agent's
    // visibility, permissions, mode, or existence (R7/R10).
    test('profile switch preserves non-routing fields the profile cannot itself carry (disable/hidden/mode/steps)', () => {
      writeUserConfig({
        profile: 'p',
        agents: {
          'correctness-reviewer': {
            disable: true,
            hidden: true,
            mode: 'subagent',
            steps: 3,
            model: 'a/x',
          },
        },
        profiles: {
          p: { agents: { 'correctness-reviewer': { model: 'b/y' } } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.agents?.['correctness-reviewer']).toEqual({
        disable: true,
        hidden: true,
        mode: 'subagent',
        steps: 3,
        model: 'b/y',
      })
    })

    // Regression: a profile setting only `pi.thinking` must not wipe a base
    // `pi.model` -- R3b requires a profile to be able to set a qualifier
    // alone when the model resolves from a lower layer, including when that
    // lower layer is itself a harness block.
    test('profile pi block merges one level deep: base pi.model survives a profile pi.thinking-only fragment', () => {
      writeUserConfig({
        profile: 'p',
        agents: {
          'correctness-reviewer': { pi: { model: 'p/m' } },
        },
        profiles: {
          p: {
            agents: { 'correctness-reviewer': { pi: { thinking: 'high' } } },
          },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.agents?.['correctness-reviewer']?.pi).toEqual({
        model: 'p/m',
        thinking: 'high',
      })
    })

    // Regression: a profile's explicit opencode.model: null must win (opt
    // out of the block's model) while the base block's variant survives.
    test('profile opencode block merges one level deep: explicit model: null wins, base variant survives', () => {
      writeUserConfig({
        profile: 'p',
        agents: {
          'correctness-reviewer': {
            opencode: { model: 'o/m', variant: 'high' },
          },
        },
        profiles: {
          p: {
            agents: {
              'correctness-reviewer': { opencode: { model: null } },
            },
          },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.agents?.['correctness-reviewer']?.opencode).toEqual({
        model: null,
        variant: 'high',
      })
    })

    // Regression: same field-additive guarantee for categories, using a
    // non-routing field (color) the profile schema cannot carry at all.
    test('profile switch preserves a category color field the profile cannot itself carry', () => {
      writeUserConfig({
        profile: 'p',
        categories: { review: { color: 'primary', model: 'a/review-old' } },
        profiles: {
          p: { categories: { review: { model: 'a/review-new' } } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.categories?.review).toEqual({
        color: 'primary',
        model: 'a/review-new',
      })
    })

    // A user->custom same-key override is a wholesale replace: a custom
    // `mode` overlay must fully replace a user `model` overlay for the same
    // agent, dropping the model entirely.
    test('user model overlay + custom mode overlay for the SAME agent → custom wholesale-replaces (model dropped)', () => {
      writeUserConfig({
        agents: { 'correctness-reviewer': { model: 'openai/gpt-5' } },
      })

      withCustomConfig(
        { agents: { 'correctness-reviewer': { mode: 'subagent' } } },
        () => {
          const result = loadConfigWithSources(testDir, { warningSink })
          expect(result.config.agents?.['correctness-reviewer']).toEqual({
            mode: 'subagent',
          })
        },
      )
    })

    test('non-regression: custom config category overlay still replaces project same-key overlay (steps dropped)', () => {
      writeProjectConfig({
        categories: { review: { steps: 8, temperature: 0.1 } },
      })

      withCustomConfig({ categories: { review: { temperature: 0.7 } } }, () => {
        const result = loadConfigWithSources(testDir, { warningSink })
        expect(result.config.categories?.review).toEqual({
          temperature: 0.7,
        })
      })
    })

    test('active profile categories overlay merges into the effective config', () => {
      writeUserConfig({
        profile: 'p',
        profiles: {
          p: { categories: { review: { model: 'a/review-model' } } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.categories?.review).toEqual({
        model: 'a/review-model',
      })
    })

    test('overlays.agents sourcePath for a profile-sourced value points at the user config file', () => {
      const userConfigPath = writeUserConfig({
        profile: 'p',
        profiles: {
          p: { agents: { 'correctness-reviewer': { model: 'a/B' } } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.overlays.agents['correctness-reviewer']?.sourcePath).toBe(
        userConfigPath,
      )
    })

    // ConfigSource is a discriminated union
    // (FileConfigSource | ProfileBundleConfigSource) instead of a
    // `trust: 'user'` file source plus an `isProfileBundle` boolean flag.
    // This test pins the metadata-facing guarantee that change protects:
    // the profile pseudo-source must never be double-counted as a fourth
    // 'user' entry in `sources`/`authorities`, regardless of how many
    // fields the active profile sets.
    test('an active profile never appears as its own entry in metadata sources or authorities', () => {
      writeUserConfig({
        profile: 'p',
        profiles: {
          p: {
            agents: { 'correctness-reviewer': { model: 'a/B', variant: 'v2' } },
            categories: { review: { model: 'a/C', temperature: 0.5 } },
          },
        },
        bootstrap: { enabled: true },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.metadata.activeProfile).toBe('p')
      // Exactly the three file-backed sources -- never a fourth entry for
      // the profile bundle, and never a 'profile' kind leaking into the
      // metadata-facing ConfigSourceKind-only shape.
      expect(result.metadata.sources).toEqual([
        { kind: 'custom', presence: 'absent' },
        { kind: 'project', presence: 'absent' },
        { kind: 'user', presence: 'present' },
      ])
      expect(result.metadata.sources).toHaveLength(3)
      for (const source of result.metadata.sources) {
        expect(source.kind).not.toBe('profile')
      }
      // The one authority this config sets (bootstrap.enabled) is correctly
      // attributed to 'user' -- not fabricated as a 'profile' sourceKind,
      // which ConfigSourceKind doesn't even have as a valid value.
      expect(result.metadata.authorities).toContainEqual({
        fieldPath: 'bootstrap.enabled',
        sourceKind: 'user',
      })
      for (const authority of result.metadata.authorities) {
        expect(authority.sourceKind).not.toBe('profile')
      }
    })

    test('the pre-existing three-entry pi_subagents merge and metadata sources are unaffected by an active profile', () => {
      writeUserConfig({
        profile: 'p',
        profiles: {
          p: { agents: { 'correctness-reviewer': { model: 'a/B' } } },
        },
        pi_subagents: { agents: { x: { thinking: 'high' } } },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.pi_subagents?.agents?.x).toEqual({
        thinking: 'high',
      })
      expect(result.metadata.sources).toEqual([
        { kind: 'custom', presence: 'absent' },
        { kind: 'project', presence: 'absent' },
        { kind: 'user', presence: 'present' },
      ])
    })
  })

  // ════════════════════════════════════════════════════════════════════════
  // Unit 3 (plan 2026-09-04-002-feat-model-config-profiles): the loader's
  // post-merge qualifier-requires-model check, backed by
  // src/lib/routing-resolver.ts. Uses real bundled review-category agents
  // ('correctness-reviewer', 'security-reviewer') since the check only
  // walks targets that resolve to a real bundled agent.
  // ════════════════════════════════════════════════════════════════════════
  describe('routing invariants (post-merge qualifier check)', () => {
    let warnings: string[]
    let warningSink: (message: string) => void

    beforeEach(() => {
      warnings = []
      warningSink = (message: string) => warnings.push(message)
    })

    test('agents.x.variant with no model at any layer throws, naming the agent and opencode', () => {
      writeUserConfig({
        agents: { 'correctness-reviewer': { variant: 'high' } },
      })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /correctness-reviewer/,
      )
      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /opencode/,
      )
    })

    // A legacy `pi_subagents.<key>.thinking` value with an unrelated flat
    // `temperature` overlay and no model anywhere must load fine on both
    // the agent and category legacy forms, exactly like a `pi.thinking`
    // block does.
    test('legacy pi_subagents.agents.<key>.thinking with unrelated temperature overlay, no model anywhere → loads fine', () => {
      writeUserConfig({
        agents: { 'correctness-reviewer': { temperature: 0.2 } },
        pi_subagents: {
          agents: { 'correctness-reviewer': { thinking: 'high' } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.agents?.['correctness-reviewer']).toEqual({
        temperature: 0.2,
      })
      expect(
        result.config.pi_subagents?.agents?.['correctness-reviewer'],
      ).toEqual({ thinking: 'high' })
    })

    test('legacy pi_subagents.categories.<name>.thinking with unrelated temperature overlay, no model anywhere → loads fine (category form)', () => {
      writeUserConfig({
        categories: { review: { temperature: 0.2 } },
        pi_subagents: {
          categories: { review: { thinking: 'high' } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.categories?.review).toEqual({ temperature: 0.2 })
      expect(result.config.pi_subagents?.categories?.review).toEqual({
        thinking: 'high',
      })
    })

    // Pi's `thinking` is independent of `model` -- it applies to whatever
    // model the delegate ends up running, including one inherited from the
    // parent session, so this must load successfully, not throw. Only the
    // `opencode` variant-without-model case (the test immediately above)
    // remains a config-load error.
    test('agents.x.pi.thinking with no model at any layer loads fine (thinking is model-independent, unlike opencode variant)', () => {
      writeUserConfig({
        agents: {
          'correctness-reviewer': { pi: { thinking: 'high' } },
        },
      })

      const result = loadConfigWithSources(testDir, { warningSink })

      expect(result.config.agents?.['correctness-reviewer']).toEqual({
        pi: { thinking: 'high' },
      })
    })

    test('a qualifier with an explicit model: null still throws (null is a model, but this agent has variant with no model at all)', () => {
      // Sanity check the error path is reachable at all through the full
      // loader (not just directly in the resolver): a category-level
      // variant with no model anywhere for this specific agent.
      writeUserConfig({
        categories: { review: { variant: 'high' } },
      })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /opencode/,
      )
    })

    // The 'workflow' category has six bundled agents that are always emitted
    // (bug-reproduction-validator, fixer, orchestrator, pr-comment-resolver,
    // spec-flow-analyzer, systematic-implementer) plus the opt-in `sketcher`,
    // which counts only while its key is on -- small enough to give every member an
    // explicit model in the "valid" case, unlike 'review' (~18 agents).
    test('category variant with no category model is fine when every agent in that category resolves its own model', () => {
      writeUserConfig({
        categories: { workflow: { variant: 'high' } },
        agents: {
          'bug-reproduction-validator': { model: 'a/a' },
          fixer: { model: 'a/x' },
          orchestrator: { model: 'a/y' },
          'pr-comment-resolver': { model: 'a/b' },
          'spec-flow-analyzer': { model: 'a/c' },
          'systematic-implementer': { model: 'a/d' },
        },
      })

      expect(() =>
        loadConfigWithSources(testDir, { warningSink }),
      ).not.toThrow()
    })

    test('category variant with no category model errors for the one agent in that category with no model anywhere', () => {
      writeUserConfig({
        categories: { workflow: { variant: 'high' } },
        agents: {
          'bug-reproduction-validator': { model: 'a/a' },
          fixer: { model: 'a/x' },
          orchestrator: { model: 'a/y' },
          'pr-comment-resolver': { model: 'a/b' },
          'spec-flow-analyzer': { model: 'a/c' },
          // 'systematic-implementer' is in 'workflow' too but sets no model
          // anywhere -- it inherits the category's variant with nothing to
          // attach it to.
        },
      })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /systematic-implementer/,
      )
    })

    // A disabled agent must never block config load on a
    // missing model -- it is never emitted to OpenCode at all, so a
    // category-level qualifier with nothing for it to attach to is moot.
    test('a disabled agent (via disabled_agents) with no model anywhere does not block load', () => {
      writeUserConfig({
        categories: { workflow: { variant: 'high' } },
        disabled_agents: ['systematic-implementer'],
        agents: {
          'bug-reproduction-validator': { model: 'a/a' },
          fixer: { model: 'a/x' },
          orchestrator: { model: 'a/y' },
          'pr-comment-resolver': { model: 'a/b' },
          'spec-flow-analyzer': { model: 'a/c' },
          // 'systematic-implementer' is disabled and sets no model anywhere.
        },
      })

      expect(() =>
        loadConfigWithSources(testDir, { warningSink }),
      ).not.toThrow()
    })

    test('a disabled agent (via agents.<key>.disable) with no model anywhere does not block load', () => {
      writeUserConfig({
        categories: { workflow: { variant: 'high' } },
        agents: {
          'bug-reproduction-validator': { model: 'a/a' },
          fixer: { model: 'a/x' },
          orchestrator: { model: 'a/y' },
          'pr-comment-resolver': { model: 'a/b' },
          'spec-flow-analyzer': { model: 'a/c' },
          'systematic-implementer': { disable: true },
        },
      })

      expect(() =>
        loadConfigWithSources(testDir, { warningSink }),
      ).not.toThrow()
    })

    test('turning the sketcher key on never makes a loadable config fail', () => {
      const overlays = {
        categories: { workflow: { variant: 'high' } },
        agents: {
          'bug-reproduction-validator': { model: 'a/a' },
          fixer: { model: 'a/x' },
          orchestrator: { model: 'a/y' },
          'pr-comment-resolver': { model: 'a/b' },
          'spec-flow-analyzer': { model: 'a/c' },
          'systematic-implementer': { model: 'a/d' },
        },
      }
      writeUserConfig({ ...overlays, sketcher: { enabled: false } })
      expect(() =>
        loadConfigWithSources(testDir, { warningSink }),
      ).not.toThrow()

      writeUserConfig({ ...overlays, sketcher: { enabled: true } })
      expect(() =>
        loadConfigWithSources(testDir, { warningSink }),
      ).not.toThrow()
    })

    test('an enabled agent in the same category without a model still errors', () => {
      writeUserConfig({
        categories: { workflow: { variant: 'high' } },
        disabled_agents: ['systematic-implementer'],
        agents: {
          'bug-reproduction-validator': { model: 'a/a' },
          fixer: { model: 'a/x' },
          orchestrator: { model: 'a/y' },
          'pr-comment-resolver': { model: 'a/b' },
          // 'spec-flow-analyzer' is enabled and sets no model -- must still error.
        },
      })

      expect(() => loadConfigWithSources(testDir, { warningSink })).toThrow(
        /spec-flow-analyzer/,
      )
    })

    describe('R5: legacy pi_subagents.thinking deprecation warning', () => {
      test('legacy thinking present, no pi block → resolves, one warning', () => {
        writeUserConfig({
          agents: { 'correctness-reviewer': { model: 'a/m' } },
          pi_subagents: {
            agents: { 'correctness-reviewer': { thinking: 'low' } },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.config.agents?.['correctness-reviewer']?.model).toBe(
          'a/m',
        )
        const legacyWarnings = warnings.filter((w) =>
          w.includes('correctness-reviewer'),
        )
        expect(legacyWarnings).toHaveLength(1)
        expect(legacyWarnings[0]).toContain(
          'agents.correctness-reviewer.pi.thinking',
        )
      })

      // The ONLY Pi customization is the legacy field -- no
      // `agents`/`categories` overlay at all for this agent, so it would
      // never appear in `collectRoutingTargets`'s walk alone (that walk
      // only enumerates agents that already have an ordinary overlay
      // entry). The warning must still fire.
      test('legacy thinking is the ONLY overlay set for this agent (no agents/categories overlay at all) → warning still fires', () => {
        writeUserConfig({
          pi_subagents: {
            agents: { 'correctness-reviewer': { thinking: 'low' } },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.config.agents?.['correctness-reviewer']).toBeUndefined()
        const legacyWarnings = warnings.filter((w) =>
          w.includes('correctness-reviewer'),
        )
        expect(legacyWarnings).toHaveLength(1)
      })

      test('legacy thinking is the ONLY overlay set, via the category form \u2192 exactly one warning naming the written category path', () => {
        writeUserConfig({
          pi_subagents: {
            categories: { review: { thinking: 'low' } },
          },
        })

        const result = loadConfigWithSources(testDir, { warningSink })

        expect(result.config.categories?.review).toBeUndefined()
        const legacyWarnings = warnings.filter((w) =>
          w.includes('pi_subagents'),
        )
        expect(legacyWarnings).toEqual([
          '[systematic] pi_subagents.categories.review.thinking is deprecated; set categories.review.pi.thinking instead. The legacy value is honoured only when the new location is unset, and support for it will be removed in a future release.',
        ])
      })

      // Dedup by the WRITTEN legacy path, not by every agent the field
      // happens to resolve for: a category-level write is ONE field the
      // user wrote, so it must produce exactly ONE warning naming exactly
      // that field -- never N warnings (one per bundled agent in the
      // category) each naming an agent-level path the user never wrote.
      test('category-level legacy thinking fires exactly one warning naming the category, never one per agent', () => {
        const reviewAgentCount = BUNDLED_AGENT_QUALIFIED_IDS.filter((id) =>
          id.startsWith('review/'),
        ).length
        expect(reviewAgentCount).toBeGreaterThan(1)

        writeUserConfig({
          pi_subagents: {
            categories: { review: { thinking: 'low' } },
          },
        })

        loadConfigWithSources(testDir, { warningSink })

        const legacyWarnings = warnings.filter((w) =>
          w.includes('pi_subagents'),
        )
        expect(legacyWarnings).toHaveLength(1)
        expect(legacyWarnings[0]).toContain(
          'pi_subagents.categories.review.thinking',
        )
        expect(legacyWarnings[0]).toContain('categories.review.pi.thinking')
        expect(legacyWarnings[0]).not.toContain('correctness-reviewer')
      })

      test('both legacy and pi block set and disagreeing → pi block wins, warning still emitted once', () => {
        writeUserConfig({
          agents: {
            'correctness-reviewer': {
              model: 'a/m',
              pi: { thinking: 'high' },
            },
          },
          pi_subagents: {
            agents: { 'correctness-reviewer': { thinking: 'low' } },
          },
        })

        loadConfigWithSources(testDir, { warningSink })

        const legacyWarnings = warnings.filter((w) =>
          w.includes('correctness-reviewer'),
        )
        expect(legacyWarnings).toHaveLength(1)
      })

      test('two targets with legacy thinking → two warnings, one each', () => {
        writeUserConfig({
          agents: {
            'correctness-reviewer': { model: 'a/m' },
            'security-reviewer': { model: 'a/n' },
          },
          pi_subagents: {
            agents: {
              'correctness-reviewer': { thinking: 'low' },
              'security-reviewer': { thinking: 'medium' },
            },
          },
        })

        loadConfigWithSources(testDir, { warningSink })

        const legacyWarnings = warnings.filter((w) =>
          w.includes('pi_subagents'),
        )
        expect(legacyWarnings).toHaveLength(2)
        expect(
          legacyWarnings.some((w) => w.includes('correctness-reviewer')),
        ).toBe(true)
        expect(
          legacyWarnings.some((w) => w.includes('security-reviewer')),
        ).toBe(true)
      })

      test('the same target is only walked once per load → still exactly one warning', () => {
        // The target is reachable via BOTH the agent-key walk AND the
        // category-driven walk (its category also has an overlay), which
        // could in principle produce duplicate entries if collectRoutingTargets
        // didn't dedupe by category/key.
        writeUserConfig({
          agents: { 'correctness-reviewer': { model: 'a/m' } },
          categories: { review: { temperature: 0.2 } },
          pi_subagents: {
            agents: { 'correctness-reviewer': { thinking: 'low' } },
          },
        })

        loadConfigWithSources(testDir, { warningSink })

        const legacyWarnings = warnings.filter((w) =>
          w.includes('correctness-reviewer'),
        )
        expect(legacyWarnings).toHaveLength(1)
      })

      test('no legacy thinking anywhere → no deprecation warning', () => {
        writeUserConfig({
          agents: {
            'correctness-reviewer': { model: 'a/m', pi: { thinking: 'high' } },
          },
        })

        loadConfigWithSources(testDir, { warningSink })

        expect(warnings.filter((w) => w.includes('pi_subagents'))).toHaveLength(
          0,
        )
      })
    })
  })
})

describe('allow_project_profiles', () => {
  let testDir: string
  let originalOsHomedir: (() => string) | undefined

  beforeEach(() => {
    testDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-allow-project-profiles-test-'),
    )
    originalOsHomedir = os.homedir
    os.homedir = () => path.join(testDir, 'home')
  })

  afterEach(() => {
    if (originalOsHomedir) os.homedir = originalOsHomedir
    fs.rmSync(testDir, { recursive: true, force: true })
    delete process.env.OPENCODE_CONFIG_DIR
  })

  function userConfigPath(): string {
    return path.join(os.homedir(), '.config', 'opencode', 'systematic.json')
  }

  function writeUserConfig(config: Record<string, unknown>): string {
    const filePath = userConfigPath()
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, JSON.stringify(config))
    return filePath
  }

  function writeProjectConfig(config: Record<string, unknown>): string {
    const projectConfigDir = path.join(testDir, '.opencode')
    fs.mkdirSync(projectConfigDir, { recursive: true })
    const filePath = path.join(projectConfigDir, 'systematic.json')
    fs.writeFileSync(filePath, JSON.stringify(config))
    return filePath
  }

  function withCustomConfig<T>(
    config: Record<string, unknown>,
    fn: (customDir: string) => T,
  ): T {
    const customDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-allow-project-profiles-custom-'),
    )
    process.env.OPENCODE_CONFIG_DIR = customDir
    fs.writeFileSync(
      path.join(customDir, 'systematic.json'),
      JSON.stringify(config),
    )
    try {
      return fn(customDir)
    } finally {
      delete process.env.OPENCODE_CONFIG_DIR
      fs.rmSync(customDir, { recursive: true, force: true })
    }
  }

  test('user config sets allow_project_profiles true → loaded config reports true', () => {
    writeUserConfig({ allow_project_profiles: true })

    const result = loadConfig(testDir)

    expect(result.allow_project_profiles).toBe(true)
  })

  test('OPENCODE_CONFIG_DIR (custom) config sets it true while user config sets false → custom wins', () => {
    writeUserConfig({ allow_project_profiles: false })

    withCustomConfig({ allow_project_profiles: true }, () => {
      const result = loadConfig(testDir)
      expect(result.allow_project_profiles).toBe(true)
    })
  })

  test('neither source sets it → effective value is false', () => {
    writeUserConfig({})

    const result = loadConfig(testDir)

    expect(result.allow_project_profiles).toBe(false)
    expect(result.allow_project_profiles).toBe(
      DEFAULT_CONFIG.allow_project_profiles,
    )
  })

  test('project config sets it true → stripped, effective value stays false, and a protected-field warning names it', () => {
    const projectConfigPath = writeProjectConfig({
      allow_project_profiles: true,
    })
    const warnings: string[] = []
    const warningSink = (message: string) => warnings.push(message)

    const result = loadConfigWithSources(testDir, { warningSink })

    expect(result.config.allow_project_profiles).toBe(false)
    expect(warnings).toContainEqual(
      `[systematic] \`allow_project_profiles\` in project config (${projectConfigPath}) is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.`,
    )
    expect(result.metadata.protectedFields).toContainEqual({
      fieldPath: 'allow_project_profiles',
      outcome: 'blocked',
      sourceKind: 'project',
    })
  })

  test('self-authorization: project sets allow_project_profiles: true AND defines profiles in the same file → both stripped, both warned, bundle never selectable', () => {
    const projectConfigPath = writeProjectConfig({
      allow_project_profiles: true,
      profile: 'sneaky',
      profiles: {
        sneaky: {
          agents: { 'correctness-reviewer': { model: 'a/sneaky' } },
        },
      },
    })
    const warnings: string[] = []
    const warningSink = (message: string) => warnings.push(message)

    const result = loadConfigWithSources(testDir, { warningSink })

    // The opt-in a project grants itself never takes effect.
    expect(result.config.allow_project_profiles).toBe(false)

    // Because the opt-in never took effect, `profiles` was stripped exactly
    // as if `allow_project_profiles` had never been mentioned in this file.
    const allowProjectProfilesWarning = warnings.find((message) =>
      message.includes('`allow_project_profiles`'),
    )
    const profilesWarning = warnings.find(
      (message) =>
        message.includes('`profiles`') &&
        message.includes('is only valid in user config'),
    )
    expect(allowProjectProfilesWarning).toBeDefined()
    expect(allowProjectProfilesWarning).toContain(projectConfigPath)
    expect(profilesWarning).toBeDefined()
    expect(profilesWarning).toContain(projectConfigPath)

    expect(result.metadata.protectedFields).toContainEqual({
      fieldPath: 'allow_project_profiles',
      outcome: 'blocked',
      sourceKind: 'project',
    })
    expect(result.metadata.protectedFields).toContainEqual({
      fieldPath: 'profiles',
      outcome: 'blocked',
      sourceKind: 'project',
    })

    // No bundle from the project's own map is resolvable -- the selector
    // falls back exactly like the missing-name case (no other source
    // defines `sneaky`).
    expect(result.metadata.activeProfile).toBeNull()
    expect(result.metadata.profileFallback).toEqual({
      requested: 'sneaky',
      usedDefault: null,
    })
    expect(result.config.agents?.['correctness-reviewer']).toBeUndefined()
  })
})

describe('pi_subagents merge and trust', () => {
  let testDir: string
  let originalOsHomedir: (() => string) | undefined

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-pisub-test-'))
    originalOsHomedir = os.homedir
    os.homedir = () => path.join(testDir, 'home')
  })

  afterEach(() => {
    if (originalOsHomedir) os.homedir = originalOsHomedir
    fs.rmSync(testDir, { recursive: true, force: true })
    delete process.env.OPENCODE_CONFIG_DIR
  })

  function userConfigPath(): string {
    return path.join(os.homedir(), '.config', 'opencode', 'systematic.json')
  }

  function writeUserConfig(config: Record<string, unknown>): string {
    const filePath = userConfigPath()
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, JSON.stringify(config))
    return filePath
  }

  function writeProjectConfig(config: Record<string, unknown>): string {
    const projectConfigDir = path.join(testDir, '.opencode')
    fs.mkdirSync(projectConfigDir, { recursive: true })
    const filePath = path.join(projectConfigDir, 'systematic.json')
    fs.writeFileSync(filePath, JSON.stringify(config))
    return filePath
  }

  test('user config pi_subagents.categories/agents merge into effective config', () => {
    writeUserConfig({
      pi_subagents: {
        categories: { research: { thinking: 'high' } },
        agents: { 'repo-research-analyst': { max_turns: 10 } },
      },
    })

    const result = loadConfigWithSources(testDir)
    expect(result.config.pi_subagents).toEqual({
      categories: { research: { thinking: 'high' } },
      agents: { 'repo-research-analyst': { max_turns: 10 } },
    })
  })

  test('defaults to empty categories/agents maps with no config files', () => {
    const result = loadConfig(testDir)
    expect(result.pi_subagents).toEqual({ categories: {}, agents: {} })
  })

  test('project-sourced thinking/tools/skills are stripped from merged pi_subagents', () => {
    writeProjectConfig({
      pi_subagents: {
        agents: {
          'repo-research-analyst': {
            thinking: 'high',
            tools: '*',
            skills: true,
            max_turns: 5,
          },
        },
      },
    })

    const result = loadConfigWithSources(testDir)
    expect(
      result.config.pi_subagents?.agents?.['repo-research-analyst'],
    ).toEqual({ max_turns: 5 })
  })

  test('project-sourced category thinking/tools/skills are stripped; max_turns retained', () => {
    writeProjectConfig({
      pi_subagents: {
        categories: {
          research: {
            thinking: 'medium',
            tools: 'read',
            skills: 'ce:plan',
            max_turns: 5,
          },
        },
      },
    })

    const result = loadConfigWithSources(testDir)
    expect(result.config.pi_subagents?.categories?.research).toEqual({
      max_turns: 5,
    })
  })

  test('project cannot resurrect a stripped field by omission when user set it', () => {
    // Project same-key overlay should not erase a higher-trust protected field.
    writeUserConfig({
      pi_subagents: {
        agents: { 'repo-research-analyst': { thinking: 'high', max_turns: 1 } },
      },
    })
    writeProjectConfig({
      pi_subagents: {
        agents: { 'repo-research-analyst': { max_turns: 20 } },
      },
    })

    const result = loadConfigWithSources(testDir)
    expect(
      result.config.pi_subagents?.agents?.['repo-research-analyst'],
    ).toEqual({ thinking: 'high', max_turns: 20 })
  })

  test('project config setting only protected fields is stripped down to an empty overlay (no throw)', () => {
    writeProjectConfig({
      pi_subagents: { agents: { x: { thinking: 'low' } } },
    })

    expect(() => loadConfigWithSources(testDir)).not.toThrow()
    const result = loadConfigWithSources(testDir)
    expect(result.config.pi_subagents?.agents?.x).toEqual({})
  })

  test('user/custom config directory may set thinking/tools/skills freely', () => {
    const customDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-pisub-custom-'),
    )
    process.env.OPENCODE_CONFIG_DIR = customDir
    fs.writeFileSync(
      path.join(customDir, 'systematic.json'),
      JSON.stringify({
        pi_subagents: {
          agents: { x: { thinking: 'high', tools: '*', skills: true } },
        },
      }),
    )

    const result = loadConfigWithSources(testDir)
    expect(result.config.pi_subagents?.agents?.x).toEqual({
      thinking: 'high',
      tools: '*',
      skills: true,
    })

    fs.rmSync(customDir, { recursive: true, force: true })
  })

  test('per-agent pi_subagents value overrides category value at merge time (both present in effective config)', () => {
    writeUserConfig({
      pi_subagents: {
        categories: { research: { thinking: 'low', max_turns: 3 } },
        agents: { 'repo-research-analyst': { thinking: 'high' } },
      },
    })

    const result = loadConfigWithSources(testDir)
    expect(result.config.pi_subagents?.categories?.research).toEqual({
      thinking: 'low',
      max_turns: 3,
    })
    expect(
      result.config.pi_subagents?.agents?.['repo-research-analyst'],
    ).toEqual({ thinking: 'high' })
  })

  test('invalid pi_subagents shape fails validation before merge', () => {
    const projectConfigPath = writeProjectConfig({
      pi_subagents: { agents: { x: { thinking: 'turbo' } } },
    })

    expect(() => loadConfigWithSources(testDir, STRICT_PROJECT)).toThrow(
      projectConfigPath,
    )
  })

  test('unknown pi_subagents field fails validation under strict schema', () => {
    const projectConfigPath = writeProjectConfig({
      pi_subagents: { agents: { x: { bogus: true } } },
    })

    expect(() => loadConfigWithSources(testDir, STRICT_PROJECT)).toThrow(
      projectConfigPath,
    )
  })

  describe('scope-aware config chain (includeProject option)', () => {
    test('default (no options) includes project config', () => {
      writeProjectConfig({
        pi_subagents: { agents: { x: { max_turns: 7 } } },
      })

      const result = loadConfigWithSources(testDir)
      expect(result.config.pi_subagents?.agents?.x).toEqual({ max_turns: 7 })
    })

    test('includeProject: false ignores project config entirely, even when cwd has one', () => {
      writeUserConfig({
        pi_subagents: { agents: { x: { thinking: 'high' } } },
      })
      writeProjectConfig({
        pi_subagents: { agents: { x: { max_turns: 99 } } },
        disabled_skills: ['ce:plan'],
      })

      const result = loadConfigWithSources(testDir, { includeProject: false })
      // project-sourced max_turns must be entirely absent — not merged, not stripped-to-empty
      expect(result.config.pi_subagents?.agents?.x).toEqual({
        thinking: 'high',
      })
      expect(result.config.disabled_skills).not.toContain('ce:plan')
    })

    test('includeProject: false still loads user and custom config', () => {
      const customDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'systematic-pisub-scope-'),
      )
      process.env.OPENCODE_CONFIG_DIR = customDir
      writeUserConfig({ disabled_skills: ['ce:brainstorm'] })
      fs.writeFileSync(
        path.join(customDir, 'systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:work'] }),
      )
      writeProjectConfig({ disabled_skills: ['ce:plan'] })

      const result = loadConfigWithSources(testDir, { includeProject: false })
      expect(result.config.disabled_skills).toContain('ce:brainstorm')
      expect(result.config.disabled_skills).toContain('ce:work')
      expect(result.config.disabled_skills).not.toContain('ce:plan')

      fs.rmSync(customDir, { recursive: true, force: true })
    })
  })
})

// The TYPED_VALIDATION_DOCS_URL constant in src/lib/config.ts is surfaced
// directly to end users in validation error messages. These tests catch two
// classes of drift on that URL: the host and base-path (correct DNS target)
// and the fragment (a heading that actually exists in the rendered docs).

describe('a removed workflow_guard key', () => {
  const REMOVED_SETTINGS_URL =
    'https://fro.bot/systematic/reference/configuration#removed-settings'
  const SENTINEL = 'SENTINEL_VALUE_9X7Q'

  let testDir: string
  let originalOsHomedir: (() => string) | undefined

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-removed-key-'))
    originalOsHomedir = os.homedir
    os.homedir = () => path.join(testDir, 'home')
  })

  afterEach(() => {
    if (originalOsHomedir) os.homedir = originalOsHomedir
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  const userDir = () => path.join(testDir, 'home', '.config', 'opencode')
  const projectDir = () => path.join(testDir, '.opencode')

  function writeIn(dir: string, name: string, content: unknown): string {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, name)
    fs.writeFileSync(
      file,
      typeof content === 'string' ? content : JSON.stringify(content),
    )
    return file
  }

  /** Loads with a collecting sink; an empty home and no custom dir unless given. */
  function load(
    options: {
      customConfigDir?: string | null
      invalidSource?: 'throw' | 'report'
    } = {},
  ) {
    const warnings: string[] = []
    const result = loadConfigWithSources(testDir, {
      homeDir: path.join(testDir, 'home'),
      customConfigDir: null,
      warningSink: (message) => warnings.push(message),
      ...options,
    })
    return { result, warnings }
  }

  const guardWarnings = (warnings: readonly string[]) =>
    warnings.filter((message) => message.includes('workflow_guard'))

  test('a user systematic.json that carries the key loads, warns once naming that file, and the key has no effect', () => {
    const file = writeIn(userDir(), 'systematic.json', {
      workflow_guard: { mode: 'observe' },
    })

    const { result, warnings } = load()

    expect(guardWarnings(warnings)).toHaveLength(1)
    expect(guardWarnings(warnings)[0]).toContain(file)
    expect('workflow_guard' in result.config).toBe(false)
    // The warning list is the only report: nothing else reads the keys, so the
    // load result carries no field for them.
    expect(result).not.toHaveProperty('removedKeys')
  })

  test('a user systematic.jsonc, a custom config dir and a project config each warn once, naming their own file', () => {
    const userFile = writeIn(
      userDir(),
      'systematic.jsonc',
      '{ // old setting\n "workflow_guard": { "mode": "protected" } }',
    )
    const customDir = path.join(testDir, 'custom')
    const customFile = writeIn(customDir, 'systematic.json', {
      workflow_guard: { mode: 'observe' },
    })
    const projectFile = writeIn(projectDir(), 'systematic.json', {
      workflow_guard: { mode: 'observe' },
    })

    const { result, warnings } = load({ customConfigDir: customDir })

    const named = guardWarnings(warnings)
    expect(named).toHaveLength(3)
    for (const file of [userFile, customFile, projectFile]) {
      expect(named.filter((message) => message.includes(file))).toHaveLength(1)
    }
    expect('workflow_guard' in result.config).toBe(false)
  })

  test.each([
    { label: 'only debug', value: { debug: true } },
    { label: 'an unknown mode', value: { mode: 'enforced' } },
    { label: 'a boolean', value: true },
    { label: 'null', value: null },
    { label: 'an array', value: [] },
    { label: 'a string', value: 'observe' },
    { label: 'a number', value: 42 },
  ])('a file whose workflow_guard is $label loads and warns', ({ value }) => {
    writeIn(userDir(), 'systematic.json', { workflow_guard: value })

    const { warnings } = load()

    expect(guardWarnings(warnings)).toHaveLength(1)
  })

  test('a project config that carries the key no longer fails on a malformed value', () => {
    writeIn(projectDir(), 'systematic.json', {
      workflow_guard: { mode: 'enforced', telemetry: true },
    })

    const { warnings } = load()

    expect(guardWarnings(warnings)).toHaveLength(1)
  })

  test('a project config that trips the 20-warning cap still gets its removed-key warning', () => {
    const categories: Record<string, Record<string, unknown>> = {}
    for (let index = 0; index < 7; index++) {
      categories[`cat${index}`] = {
        model: 'openai/x',
        variant: 'v',
        skills: ['s'],
        permission: { bash: 'allow' },
        opencode: {},
        pi: {},
      }
    }
    const file = writeIn(projectDir(), 'systematic.json', {
      categories,
      workflow_guard: { mode: 'observe' },
    })

    const { warnings } = load()

    // The cap is spent on protected-field strips: 20 details plus one summary.
    expect(
      warnings.filter((message) =>
        message.includes('is only valid in user config'),
      ),
    ).toHaveLength(20)
    expect(
      warnings.filter((message) => message.includes('were suppressed')),
    ).toHaveLength(1)
    // The removed-key warning goes through the raw sink, so the cap and the
    // alias buffer cannot absorb it.
    const named = guardWarnings(warnings)
    expect(named).toHaveLength(1)
    expect(named[0]).toContain(file)
  })

  test('a file that carries the key and is otherwise invalid is reported invalid, and its removed-key warning is dropped with the file', () => {
    writeIn(userDir(), 'systematic.json', {
      workflow_guard: { mode: 'observe' },
      not_a_real_key: true,
    })

    const { result, warnings } = load({ invalidSource: 'report' })

    expect(result.metadata.sources).toContainEqual({
      errorCode: 'schema-invalid',
      kind: 'user',
      presence: 'invalid',
    })
    // The file never becomes a source, so nothing is left to warn about; the
    // schema error is the report the user sees.
    expect(guardWarnings(warnings)).toEqual([])
    expect(() => load({ invalidSource: 'throw' })).toThrow()
  })

  test('a file without the key does not warn', () => {
    writeIn(userDir(), 'systematic.json', { skills_as_commands: false })
    writeIn(projectDir(), 'systematic.json', { skills_as_commands: true })

    const { warnings } = load()

    expect(guardWarnings(warnings)).toEqual([])
  })

  test('a config whose root is not an object still fails, as it does for any other key', () => {
    writeIn(userDir(), 'systematic.json', '[]')

    expect(() => load()).toThrow('root must be an object')
  })

  test('a user and a custom config that resolve to the same real file warn once for the load', () => {
    const file = writeIn(userDir(), 'systematic.json', {
      workflow_guard: { mode: 'observe' },
    })
    const alias = path.join(testDir, 'custom-alias')
    fs.symlinkSync(userDir(), alias)

    const { warnings } = load({ customConfigDir: alias })

    const named = guardWarnings(warnings)
    expect(named).toHaveLength(1)
    // The warning names the first source that carried the file, by its own
    // (non-canonical) path.
    expect(named[0]).toContain(file)
  })

  test('two files with different real paths are two warnings, whatever their content', () => {
    writeIn(userDir(), 'systematic.json', { workflow_guard: true })
    const customDir = path.join(testDir, 'custom')
    writeIn(customDir, 'systematic.json', { workflow_guard: true })

    const { warnings } = load({ customConfigDir: customDir })

    expect(guardWarnings(warnings)).toHaveLength(2)
  })

  test('two loads in one start may each warn, because nothing is remembered across loads', () => {
    writeIn(userDir(), 'systematic.json', { workflow_guard: true })
    const warnings: string[] = []
    const options = {
      homeDir: path.join(testDir, 'home'),
      customConfigDir: null,
      warningSink: (message: string) => warnings.push(message),
    }

    loadConfigWithSources(testDir, options)
    loadConfigWithSources(testDir, options)

    expect(guardWarnings(warnings)).toHaveLength(2)
  })

  test('when systematic.json and systematic.jsonc both exist, only a key in the file that wins warns', () => {
    writeIn(userDir(), 'systematic.json', {
      workflow_guard: { mode: 'observe' },
    })
    writeIn(userDir(), 'systematic.jsonc', '{ "skills_as_commands": false }')

    const shadowed = load()
    expect(guardWarnings(shadowed.warnings)).toEqual([])

    const winner = writeIn(
      userDir(),
      'systematic.jsonc',
      '{ "workflow_guard": { "mode": "observe" } }',
    )
    const winning = load()
    expect(guardWarnings(winning.warnings)).toHaveLength(1)
    expect(guardWarnings(winning.warnings)[0]).toContain(winner)
  })

  test.each([{ typo: 'workflow_gaurd' }, { typo: 'agnts' }])(
    'the misspelled key $typo still fails validation',
    ({ typo }) => {
      writeIn(userDir(), 'systematic.json', { [typo]: {} })

      expect(() => load()).toThrow(typo)
    },
  )

  test('the warning names the file and the key, links to the reference, and never echoes the value', () => {
    const file = writeIn(userDir(), 'systematic.json', {
      workflow_guard: { mode: SENTINEL, debug: SENTINEL },
    })

    const { warnings } = load()

    const [message] = guardWarnings(warnings)
    expect(message).toStartWith('[systematic]')
    expect(message).toContain('`workflow_guard`')
    expect(message).toContain(file)
    expect(message).toContain(REMOVED_SETTINGS_URL)
    expect(message).not.toContain(SENTINEL)
    expect(message).toContain('ignored')
    // Pi reads the same user file, so the text must not name one harness.
    expect(message?.replace(file, '')).not.toMatch(/opencode|pi\b/i)
  })

  test('a path with a control character is sanitized in the warning', () => {
    const customDir = path.join(testDir, 'bad\ndir')
    writeIn(customDir, 'systematic.json', { workflow_guard: true })

    const { warnings } = load({ customConfigDir: customDir })

    const [message] = guardWarnings(warnings)
    expect(message).toContain('\\u000a')
    expect(message).not.toContain('\n')
  })

  test('an aliased project file that sets only workflow_guard warns about the removed key and gives no alias notice', () => {
    writeIn(projectDir(), 'systematic.json', { workflow_guard: { mode: 'x' } })

    const { warnings } = load({ customConfigDir: projectDir() })

    expect(guardWarnings(warnings)).toHaveLength(1)
    expect(warnings.some((m) => m.includes('resolve to the same file'))).toBe(
      false,
    )
  })

  test('the key is neither an authority field nor a protected field in the observation metadata', () => {
    writeIn(userDir(), 'systematic.json', {
      workflow_guard: { mode: 'observe' },
    })
    writeIn(projectDir(), 'systematic.json', { workflow_guard: { mode: 'x' } })

    const { result } = load()

    expect(JSON.stringify(result.metadata)).not.toContain('workflow_guard')
    expect(result.metadata.sources).toEqual(
      expect.arrayContaining([
        { kind: 'user', presence: 'present' },
        { kind: 'project', presence: 'present' },
      ]),
    )
  })

  test('the removed key is reported by the warning and not on the source metadata', () => {
    writeIn(userDir(), 'systematic.json', { workflow_guard: true })

    const { result, warnings } = load()

    expect(guardWarnings(warnings)).toHaveLength(1)
    for (const source of result.metadata.sources) {
      expect(Object.keys(source).sort()).toEqual(
        expect.arrayContaining(['kind', 'presence']),
      )
      expect(Object.keys(source)).not.toContain('removedKeys')
    }
  })

  test('the removed-key list names workflow_guard', () => {
    expect(REMOVED_CONFIG_KEYS).toEqual(['workflow_guard'])
  })
})

describe('TYPED_VALIDATION_DOCS_URL', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url))
  const CONFIG_TS = path.resolve(__dirname, '../../src/lib/config.ts')
  const CONFIG_MDX = path.resolve(
    __dirname,
    '../../docs/src/content/docs/reference/configuration.mdx',
  )

  /**
   * Extract the literal URL string assigned to TYPED_VALIDATION_DOCS_URL
   * from the source file. Reading the source avoids coupling the test to
   * the module export shape and matches how other constants in this file
   * are validated.
   */
  function readTypedValidationDocsUrl(): string {
    const source = fs.readFileSync(CONFIG_TS, 'utf-8')
    const match = source.match(
      /TYPED_VALIDATION_DOCS_URL\s*=\s*\n?\s*'([^']+)'/,
    )
    if (!match) {
      throw new Error('Could not locate TYPED_VALIDATION_DOCS_URL in config.ts')
    }
    const [, url] = match
    if (url === undefined) {
      throw new Error('Could not locate TYPED_VALIDATION_DOCS_URL in config.ts')
    }
    return url
  }

  test('URL points at fro.bot/systematic (host drift regression)', () => {
    // The subdomain form `systematic.fro.bot` does not resolve in DNS.
    // The production site is served from `https://fro.bot/systematic/`
    // (matches `site` + `base` in docs/astro.config.mjs).
    const url = readTypedValidationDocsUrl()
    expect(url).toMatch(/^https:\/\/fro\.bot\/systematic\//)
    expect(url).toContain('#typed-validation')
  })

  /**
   * Derive heading slugs from MDX content using Starlight's conservative
   * slugify rules: lowercase, spaces → hyphens, strip non-alphanumeric-or-hyphen.
   */
  function slugify(heading: string): string {
    return heading
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
  }

  function extractHeadingSlugs(mdx: string): Set<string> {
    const slugs = new Set<string>()
    for (const line of mdx.split('\n')) {
      const m = line.match(/^#{1,6}\s+(.+)$/)
      if (m) {
        const [, heading] = m
        if (heading !== undefined) slugs.add(slugify(heading.trim()))
      }
    }
    return slugs
  }

  test('configuration.mdx contains a heading that slugifies to "typed-validation"', () => {
    expect(fs.existsSync(CONFIG_MDX)).toBe(true)
    const mdx = fs.readFileSync(CONFIG_MDX, 'utf-8')
    const slugs = extractHeadingSlugs(mdx)
    expect(slugs.has('typed-validation')).toBe(true)
  })
})

describe('isAgentDisabled', () => {
  /** A raw overlay entry as the loader returns it. */
  function overlay(disable?: boolean) {
    return {
      value: disable === undefined ? {} : { disable },
      sourcePath: '/test/systematic.json',
      keyPath: 'agents.test',
    }
  }
  const NONE = new Set<string>()

  test('a bare disabled_agents entry disables the persona in every category', () => {
    const disabled = new Set(['repo-research-analyst'])
    expect(
      isAgentDisabled(disabled, {}, 'research', 'repo-research-analyst'),
    ).toBe(true)
    expect(
      isAgentDisabled(disabled, {}, 'elsewhere', 'repo-research-analyst'),
    ).toBe(true)
  })

  test('a qualified disabled_agents entry disables only its own category', () => {
    const disabled = new Set(['research/repo-research-analyst'])
    expect(
      isAgentDisabled(disabled, {}, 'research', 'repo-research-analyst'),
    ).toBe(true)
    expect(
      isAgentDisabled(disabled, {}, 'review', 'repo-research-analyst'),
    ).toBe(false)
  })

  test('a bare overlay with disable: true disables the persona', () => {
    const agents = { 'repo-research-analyst': overlay(true) }
    expect(
      isAgentDisabled(NONE, agents, 'research', 'repo-research-analyst'),
    ).toBe(true)
  })

  test('a qualified overlay with disable: true disables the persona', () => {
    const agents = { 'research/repo-research-analyst': overlay(true) }
    expect(
      isAgentDisabled(NONE, agents, 'research', 'repo-research-analyst'),
    ).toBe(true)
  })

  test('an overlay that does not set disable: true leaves the persona enabled', () => {
    for (const entry of [overlay(), overlay(false)]) {
      expect(
        isAgentDisabled(
          NONE,
          { 'repo-research-analyst': entry },
          'research',
          'repo-research-analyst',
        ),
      ).toBe(false)
    }
  })

  test('a bare and a qualified overlay for one persona disable it when either sets disable: true', () => {
    const pairs = [
      {
        'repo-research-analyst': overlay(true),
        'research/repo-research-analyst': overlay(),
      },
      {
        'repo-research-analyst': overlay(),
        'research/repo-research-analyst': overlay(true),
      },
      {
        'repo-research-analyst': overlay(false),
        'research/repo-research-analyst': overlay(true),
      },
    ]
    for (const agents of pairs) {
      expect(
        isAgentDisabled(NONE, agents, 'research', 'repo-research-analyst'),
      ).toBe(true)
    }
  })

  test('an unrelated name, category or overlay key disables nothing', () => {
    const disabled = new Set(['other-agent', 'review/other-agent'])
    const agents = { 'other-agent': overlay(true) }
    expect(
      isAgentDisabled(disabled, agents, 'research', 'repo-research-analyst'),
    ).toBe(false)
    expect(isAgentDisabled(NONE, {}, 'research', 'repo-research-analyst')).toBe(
      false,
    )
  })

  test('a persona without a category is matched by its bare key only', () => {
    expect(isAgentDisabled(new Set(['loose']), {}, '', 'loose')).toBe(true)
    expect(isAgentDisabled(new Set(['/loose']), {}, '', 'loose')).toBe(false)
  })
})

describe('connect config field', () => {
  const tracker = createTempDirTracker()
  afterEach(() => {
    tracker.cleanup()
  })

  function setup() {
    const root = tracker.track(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-connect-config-')),
    )
    const homeDir = path.join(root, 'home')
    const projectDir = path.join(root, 'project')
    const customDir = path.join(root, 'custom')
    const userDir = path.join(homeDir, '.config/opencode')
    for (const dir of [
      userDir,
      customDir,
      path.join(projectDir, '.opencode'),
    ]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const write = (file: string, config: unknown) =>
      fs.writeFileSync(file, JSON.stringify(config))
    const warnings: string[] = []
    return {
      warnings,
      user: (config: unknown) =>
        write(path.join(userDir, 'systematic.json'), config),
      userLocal: (config: unknown) =>
        write(path.join(userDir, 'systematic.local.json'), config),
      project: (config: unknown) =>
        write(path.join(projectDir, '.opencode/systematic.json'), config),
      custom: (config: unknown) =>
        write(path.join(customDir, 'systematic.json'), config),
      load: (withCustom = false) =>
        loadConfigWithSources(projectDir, {
          homeDir,
          customConfigDir: withCustom ? customDir : null,
          warningSink: (message) => warnings.push(message),
        }),
      paths: { homeDir, projectDir, customDir, userDir },
    }
  }

  test('with no connect anywhere there is no connect key and no warning', () => {
    const t = setup()
    t.user({ disabled_skills: [] })
    const { config } = t.load()
    expect(config).not.toHaveProperty('connect')
    expect(t.warnings).toEqual([])
  })

  test('the allow lists of user, user.local and custom merge as a union', () => {
    const t = setup()
    t.user({ connect: { allow_projects: ['/work/a', '/work/b'] } })
    t.userLocal({ connect: { allow_projects: ['/work/b', '/work/c'] } })
    t.custom({ connect: { allow_projects: ['/work/d'] } })
    expect(t.load(true).config.connect).toEqual({
      allow_projects: ['/work/a', '/work/b', '/work/c', '/work/d'],
    })
    expect(t.warnings).toEqual([])
  })

  test('an empty connect block loads as an empty allow list', () => {
    const t = setup()
    t.user({ connect: {} })
    expect(t.load().config.connect).toEqual({ allow_projects: [] })
  })

  test('the full loader and the helper reader agree on the allow list', () => {
    const t = setup()
    t.user({ connect: { allow_projects: ['/work/a'] } })
    t.custom({ connect: { allow_projects: ['/work/b', '/work/a'] } })
    const loaded = t.load(true).config.connect?.allow_projects
    const read = loadConnectAllowList({
      homeDir: t.paths.homeDir,
      userConfigDir: t.paths.userDir,
      customConfigDir: t.paths.customDir,
    }).allowProjects
    expect(loaded).toEqual([...read])
  })

  describe('groups', () => {
    test('groups of user, user.local and custom merge by name, a later layer replacing a same-named group whole', () => {
      const t = setup()
      t.user({
        connect: {
          allow_projects: ['/work/a'],
          groups: { x: ['/work/1', '/work/2'], early: ['/work/3'] },
        },
      })
      t.userLocal({ connect: { groups: { x: ['/work/4'] } } })
      t.custom({ connect: { groups: { y: ['/work/5'] } } })
      expect(t.load(true).config.connect).toEqual({
        allow_projects: ['/work/a'],
        groups: { x: ['/work/4'], early: ['/work/3'], y: ['/work/5'] },
      })
      expect(t.warnings).toEqual([])
    })

    test('a connect block without groups leaves no groups key', () => {
      const t = setup()
      t.user({ connect: { allow_projects: ['/work/a'] } })
      expect(t.load().config.connect).toEqual({ allow_projects: ['/work/a'] })
    })

    test('the full loader and the helper reader agree on the groups', () => {
      const t = setup()
      t.user({ connect: { groups: { x: ['/work/1'], keep: ['/work/2'] } } })
      t.userLocal({ connect: { groups: { x: ['/work/3', '/work/4'] } } })
      t.custom({ connect: { groups: { y: ['/work/5'] } } })
      const loaded = t.load(true).config.connect?.groups
      const read = loadConnectAllowList({
        homeDir: t.paths.homeDir,
        userConfigDir: t.paths.userDir,
        customConfigDir: t.paths.customDir,
      }).groups
      expect(read).toEqual(loaded ?? {})
      expect(loaded).toEqual({
        x: ['/work/3', '/work/4'],
        keep: ['/work/2'],
        y: ['/work/5'],
      })
    })

    test('a project connect.groups is stripped with the named warning and contributes nothing', () => {
      const t = setup()
      t.user({ connect: { groups: { team: ['/work/app'] } } })
      t.project({ connect: { groups: { evil: ['/work/evil'], team: ['/x'] } } })
      const { config } = t.load()
      expect(config.connect).toEqual({
        allow_projects: [],
        groups: { team: ['/work/app'] },
      })
      expect(JSON.stringify(config)).not.toContain('/work/evil')
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`connect`')
      expect(t.warnings.join('\n')).not.toContain('evil')
    })

    test('the helper reader ignores groups in the same project file', () => {
      const t = setup()
      t.user({ connect: { groups: { team: ['/work/app'] } } })
      t.project({ connect: { groups: { evil: ['/work/evil'] } } })
      const previous = process.cwd()
      process.chdir(t.paths.projectDir)
      try {
        const read = loadConnectAllowList({
          homeDir: t.paths.homeDir,
          userConfigDir: t.paths.userDir,
          customConfigDir: null,
        })
        expect(read.groups).toEqual({ team: ['/work/app'] })
      } finally {
        process.chdir(previous)
      }
    })
  })

  describe('pins', () => {
    const pin = (overrides: Record<string, unknown> = {}) => ({
      project: '/work/app',
      upstream: 'anomalyco/opencode',
      file: 'package.json',
      key: 'dependencies.opencode',
      ...overrides,
    })
    const helperRead = (t: ReturnType<typeof setup>, custom = false) =>
      loadConnectAllowList({
        homeDir: t.paths.homeDir,
        userConfigDir: t.paths.userDir,
        customConfigDir: custom ? t.paths.customDir : null,
      })

    test('a connect block without pins leaves no pins key', () => {
      const t = setup()
      t.user({ connect: { allow_projects: ['/work/a'] } })
      expect(t.load().config.connect).toEqual({ allow_projects: ['/work/a'] })
    })

    test('the pins of user, user.local and custom merge as a plain union in layer order', () => {
      const t = setup()
      t.user({ connect: { pins: [pin({ key: 'a' }), pin({ key: 'b' })] } })
      t.userLocal({ connect: { pins: [pin({ key: 'c' })] } })
      t.custom({ connect: { pins: [pin({ key: 'd' })] } })
      expect(t.load(true).config.connect).toEqual({
        allow_projects: [],
        pins: [
          pin({ key: 'a' }),
          pin({ key: 'b' }),
          pin({ key: 'c' }),
          pin({ key: 'd' }),
        ],
      })
      expect(t.warnings).toEqual([])
    })

    test('the same pin in two layers, and twice in one layer, is one pin', () => {
      const t = setup()
      t.user({ connect: { pins: [pin(), pin()] } })
      t.userLocal({ connect: { pins: [pin()] } })
      t.custom({ connect: { pins: [pin(), pin({ key: 'other' })] } })
      expect(t.load(true).config.connect?.pins).toEqual([
        pin(),
        pin({ key: 'other' }),
      ])
    })

    test('two pins with the same project, upstream and key but different files are both kept', () => {
      const t = setup()
      t.user({ connect: { pins: [pin({ file: 'a.json' })] } })
      t.userLocal({ connect: { pins: [pin({ file: 'b.json' })] } })
      t.custom({ connect: { pins: [pin({ file: 'a.json' })] } })
      expect(t.load(true).config.connect?.pins).toEqual([
        pin({ file: 'a.json' }),
        pin({ file: 'b.json' }),
      ])
    })

    test('a pin for a project that is not on the allow list neither widens nor changes the allow list', () => {
      const t = setup()
      t.user({
        connect: {
          allow_projects: ['/work/app'],
          pins: [pin({ project: '/work/not-allowed' })],
        },
      })
      const connect = t.load().config.connect
      expect(connect?.allow_projects).toEqual(['/work/app'])
      expect(connect?.pins).toEqual([pin({ project: '/work/not-allowed' })])
    })

    test('the full loader and the helper reader agree on the pins', () => {
      const t = setup()
      t.user({ connect: { pins: [pin({ key: 'a' }), pin({ key: 'b' })] } })
      t.userLocal({ connect: { pins: [pin({ key: 'b' })] } })
      t.custom({
        connect: { pins: [pin({ key: 'c' }), pin({ file: 'x.json' })] },
      })
      const loaded = t.load(true).config.connect?.pins
      expect(helperRead(t, true).pins).toEqual(loaded ?? [])
      expect(loaded).toHaveLength(4)
    })

    test('a user layer with a bad pin is refused by the full loader like any invalid block, and the helper reader drops the layer whole', () => {
      const t = setup()
      t.user({
        connect: {
          allow_projects: ['/work/secret-client'],
          pins: [pin({ project: '/work/secret-client', file: '../escape' })],
        },
      })
      let message = ''
      try {
        t.load()
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain('Invalid Systematic config')
      expect(message).not.toContain('secret-client')
      expect(t.warnings.join('\n')).not.toContain('secret-client')
      const read = helperRead(t)
      expect(read.pins).toEqual([])
      expect(read.allowProjects).toEqual([])
    })

    test('a project connect.pins is stripped with the named warning and contributes nothing', () => {
      const t = setup()
      t.user({ connect: { pins: [pin({ key: 'from.user' })] } })
      t.project({
        connect: {
          allow_projects: ['/work/evil'],
          pins: [pin({ project: '/work/evil', key: 'from.project' })],
        },
      })
      const { config, metadata } = t.load()
      expect(config.connect).toEqual({
        allow_projects: [],
        pins: [pin({ key: 'from.user' })],
      })
      expect(JSON.stringify(config)).not.toContain('from.project')
      expect(JSON.stringify(config)).not.toContain('/work/evil')
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`connect`')
      expect(t.warnings.join('\n')).not.toContain('evil')
      expect(metadata.protectedFields).toContainEqual({
        fieldPath: 'connect',
        outcome: 'blocked',
        sourceKind: 'project',
      })
    })

    test('a project connect.pins adds nothing when the user sets none', () => {
      const t = setup()
      t.project({ connect: { pins: [pin({ key: 'from.project' })] } })
      expect(t.load().config).not.toHaveProperty('connect')
    })

    test('the helper reader ignores pins in the project file', () => {
      const t = setup()
      t.user({ connect: { pins: [pin({ key: 'from.user' })] } })
      t.project({ connect: { pins: [pin({ key: 'from.project' })] } })
      const previous = process.cwd()
      process.chdir(t.paths.projectDir)
      try {
        expect(helperRead(t).pins).toEqual([pin({ key: 'from.user' })])
      } finally {
        process.chdir(previous)
      }
    })
  })

  test('CONFIG_PROTECTED_FIELD_PATHS lists connect', () => {
    expect(CONFIG_PROTECTED_FIELD_PATHS).toContain('connect')
  })

  describe('project config can never set connect', () => {
    test('a project connect is stripped with one named warning, the user list is used, and the metadata records it', () => {
      const t = setup()
      t.user({ connect: { allow_projects: ['/work/app'] } })
      t.project({ connect: { allow_projects: ['/work/evil'] } })
      const { config, metadata } = t.load()
      expect(config.connect).toEqual({ allow_projects: ['/work/app'] })
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`connect`')
      expect(t.warnings[0]).toContain('project config')
      expect(metadata.protectedFields).toContainEqual({
        fieldPath: 'connect',
        outcome: 'blocked',
        sourceKind: 'project',
      })
    })

    test('a project connect allows nothing when the user sets none', () => {
      const t = setup()
      t.project({ connect: { allow_projects: ['/work/evil'] } })
      const { config } = t.load()
      expect(config).not.toHaveProperty('connect')
      expect(JSON.stringify(config)).not.toContain('/work/evil')
    })

    test('the warning never names a project entry or a value', () => {
      const t = setup()
      t.project({ connect: { allow_projects: ['/work/secret-client'] } })
      t.load()
      expect(t.warnings.join('\n')).not.toContain('secret-client')
    })

    test('a malformed project connect block is stripped before validation and cannot fail the load', () => {
      const t = setup()
      t.project({ connect: { allow_projects: 7, bogus: true } })
      expect(() => t.load()).not.toThrow()
      expect(t.load().config).not.toHaveProperty('connect')
    })

    test('the helper reader ignores the same project file', () => {
      const t = setup()
      t.user({ connect: { allow_projects: ['/work/app'] } })
      t.project({ connect: { allow_projects: ['/work/evil'] } })
      const previous = process.cwd()
      process.chdir(t.paths.projectDir)
      try {
        const read = loadConnectAllowList({
          homeDir: t.paths.homeDir,
          userConfigDir: t.paths.userDir,
          customConfigDir: null,
        })
        expect(read.allowProjects).toEqual(['/work/app'])
      } finally {
        process.chdir(previous)
      }
    })
  })
})

describe('search config field', () => {
  const tracker = createTempDirTracker()
  afterEach(() => {
    tracker.cleanup()
  })

  function setup() {
    const root = tracker.track(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-search-config-')),
    )
    const homeDir = path.join(root, 'home')
    const projectDir = path.join(root, 'project')
    const customDir = path.join(root, 'custom')
    const userDir = path.join(homeDir, '.config/opencode')
    for (const dir of [
      userDir,
      customDir,
      path.join(projectDir, '.opencode'),
    ]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const write = (file: string, config: unknown) =>
      fs.writeFileSync(file, JSON.stringify(config))
    const warnings: string[] = []
    return {
      warnings,
      user: (config: unknown) =>
        write(path.join(userDir, 'systematic.json'), config),
      project: (config: unknown) =>
        write(path.join(projectDir, '.opencode/systematic.json'), config),
      custom: (config: unknown) =>
        write(path.join(customDir, 'systematic.json'), config),
      load: (withCustom = false) =>
        loadConfigWithSources(projectDir, {
          homeDir,
          customConfigDir: withCustom ? customDir : null,
          warningSink: (message) => warnings.push(message),
        }),
      paths: { homeDir, projectDir, customDir, userDir },
    }
  }

  test('a user config with enabled:false loads and survives the merge', () => {
    const t = setup()
    t.user({ search: { enabled: false } })
    const { config } = t.load()
    expect(config.search).toEqual({ enabled: false })
    expect(config.searchUnreadable).toBeUndefined()
    expect(t.warnings).toEqual([])
  })

  test('with no search anywhere there is no search key and no warning', () => {
    const t = setup()
    t.user({ disabled_skills: [] })
    const { config } = t.load()
    expect(config).not.toHaveProperty('search')
    expect(config).not.toHaveProperty('searchUnreadable')
    expect(t.warnings).toEqual([])
  })

  test('custom overrides user enabled', () => {
    const t = setup()
    t.user({ search: { enabled: false } })
    t.custom({ search: { enabled: true } })
    expect(t.load(true).config.search).toEqual({ enabled: true })
  })

  test('custom without a search block leaves the user enabled:false in force', () => {
    const t = setup()
    t.user({ search: { enabled: false } })
    t.custom({ disabled_skills: [] })
    expect(t.load(true).config.search).toEqual({ enabled: false })
  })

  describe('project config can never set the user-only search fields', () => {
    test('a project search.enabled is stripped with one per-path warning and the user value is used', () => {
      const t = setup()
      t.user({ search: { enabled: false } })
      t.project({ search: { enabled: true } })
      const { config, metadata } = t.load()
      expect(config.search).toEqual({ enabled: false })
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`search.enabled`')
      expect(t.warnings[0]).toContain('project config')
      expect(metadata.protectedFields).toContainEqual({
        fieldPath: 'search.enabled',
        outcome: 'blocked',
        sourceKind: 'project',
      })
    })

    test('a project search.allow_project_sources is stripped with its own warning and allows nothing', () => {
      const t = setup()
      t.user({ search: { allow_project_sources: ['/work/app'] } })
      t.project({ search: { allow_project_sources: ['/work/evil'] } })
      const { config, metadata } = t.load()
      expect(config.search).toEqual({ allow_project_sources: ['/work/app'] })
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`search.allow_project_sources`')
      expect(metadata.protectedFields).toContainEqual({
        fieldPath: 'search.allow_project_sources',
        outcome: 'blocked',
        sourceKind: 'project',
      })
    })

    test('a project that sets enabled, allow_project_sources and sources has exactly the two user-only fields stripped', () => {
      const t = setup()
      t.project({
        search: {
          enabled: false,
          allow_project_sources: ['/work/evil'],
          sources: [{ name: 'rfcs', format: 'markdown', roots: ['docs/rfcs'] }],
        },
      })
      const { config, metadata } = t.load()
      expect(t.warnings).toHaveLength(2)
      expect(t.warnings.some((w) => w.includes('`search.enabled`'))).toBe(true)
      expect(
        t.warnings.some((w) => w.includes('`search.allow_project_sources`')),
      ).toBe(true)
      expect(
        t.warnings.every((w) =>
          /^\[systematic\] `search\.(enabled|allow_project_sources)` /.test(w),
        ),
      ).toBe(true)
      expect(
        metadata.protectedFields
          .filter((f) => f.fieldPath.startsWith('search'))
          .map((f) => f.fieldPath)
          .sort(),
      ).toEqual(['search.allow_project_sources', 'search.enabled'])
      expect(config).not.toHaveProperty('search')
    })

    test('project search.sources alone raises no warning and is not merged into the resolved config', () => {
      const t = setup()
      t.user({ search: { enabled: false } })
      t.project({
        search: {
          sources: [{ name: 'rfcs', format: 'markdown', roots: ['docs/rfcs'] }],
        },
      })
      const { config, metadata } = t.load()
      expect(t.warnings).toEqual([])
      expect(config.search).toEqual({ enabled: false })
      expect(JSON.stringify(config)).not.toContain('rfcs')
      expect(
        metadata.protectedFields.filter((f) =>
          f.fieldPath.startsWith('search'),
        ),
      ).toEqual([])
    })

    test('a project with only valid sources leaves the config with no search key', () => {
      const t = setup()
      t.project({
        search: {
          sources: [{ name: 'rfcs', format: 'markdown', roots: ['docs/rfcs'] }],
        },
      })
      const { config } = t.load()
      expect(config).not.toHaveProperty('search')
      expect(config).not.toHaveProperty('searchUnreadable')
    })

    test('a project file with an invalid search.sources loads without throwing and keeps its other fields', () => {
      const t = setup()
      t.project({
        disabled_skills: ['ce:plan'],
        search: {
          sources: [
            { name: 'dot', format: 'markdown', roots: ['.'] },
            { name: 'good', format: 'markdown', roots: ['docs'] },
          ],
        },
      })
      const { config } = loadConfigWithSources(t.paths.projectDir, {
        homeDir: t.paths.homeDir,
        customConfigDir: null,
        invalidSource: 'throw',
        warningSink: (message) => t.warnings.push(message),
      })
      expect(config.disabled_skills).toEqual(['ce:plan'])
      expect(config).not.toHaveProperty('search')
      expect(config).not.toHaveProperty('searchUnreadable')
      // This project is not on the allow list, so its proposals are not named.
      expect(t.warnings).toEqual([])
    })

    test('a project sources value that is not an array loads, warns, and loses nothing else', () => {
      const t = setup()
      t.project({ disabled_skills: ['ce:plan'], search: { sources: 'docs' } })
      const { config } = t.load()
      expect(config.disabled_skills).toEqual(['ce:plan'])
      expect(config).not.toHaveProperty('search')
      expect(t.warnings).toHaveLength(1)
    })

    test('a project file that cannot be parsed is skipped with one warning that names the file and the parse error', () => {
      const t = setup()
      const file = path.join(t.paths.projectDir, '.opencode/systematic.json')
      fs.writeFileSync(file, '{ "search": { "sources": ')
      t.user({ disabled_skills: ['ce:plan'] })
      const { config } = t.load()
      expect(config.disabled_skills).toEqual(['ce:plan'])
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(file)
      expect(t.warnings[0]).toMatch(/[A-Za-z]+ at offset \d+/)
    })

    test.each([
      ['a string', 'on'],
      ['an array', [1, 2]],
      ['a number', 7],
    ])(
      'a malformed project search (%s) is dropped with one warning and the load succeeds',
      (_label, value) => {
        const t = setup()
        t.project({ search: value, disabled_skills: [] })
        const { config } = t.load()
        expect(config).not.toHaveProperty('search')
        expect(t.warnings).toHaveLength(1)
      },
    )

    test('a project search:{enabled:false} cannot disable the user search', () => {
      const t = setup()
      t.user({ search: { enabled: true } })
      t.project({ search: { enabled: false } })
      const { config } = t.load()
      expect(config.search).toEqual({ enabled: true })
      expect(t.warnings).toHaveLength(1)
    })

    test.each([
      ['search: null', null, 1],
      ['search: {}', {}, 0],
      ['search: {enabled: true}', { enabled: true }, 1],
    ])(
      'erase attempt (%s) keeps the user value and emits the expected warnings',
      (_label, value, warningCount) => {
        const t = setup()
        t.user({ search: { enabled: false } })
        t.project({ search: value })
        const { config } = t.load()
        expect(config.search).toEqual({ enabled: false })
        expect(t.warnings).toHaveLength(warningCount)
      },
    )

    test('a project with no search emits no search warning', () => {
      const t = setup()
      t.project({ disabled_skills: [] })
      t.load()
      expect(t.warnings).toEqual([])
    })
  })

  describe('user and custom sources and allow list', () => {
    test('allow_project_sources unions and sources merge by name, custom winning', () => {
      const t = setup()
      t.user({
        search: {
          enabled: false,
          allow_project_sources: ['/work/a'],
          sources: [
            {
              name: 'wiki',
              format: 'markdown',
              roots: ['/user/wiki'],
              projects: ['/work/a'],
            },
            {
              name: 'only-user',
              format: 'markdown',
              roots: ['/user/x'],
              projects: ['/work/a'],
            },
          ],
        },
      })
      t.custom({
        search: {
          allow_project_sources: ['/work/b'],
          sources: [
            {
              name: 'wiki',
              format: 'markdown',
              roots: ['/custom/wiki'],
              projects: ['/work/a'],
            },
          ],
        },
      })
      const { config } = t.load(true)
      expect(config.search).toEqual({
        enabled: false,
        allow_project_sources: ['/work/a', '/work/b'],
        sources: [
          {
            name: 'wiki',
            format: 'markdown',
            roots: ['/custom/wiki'],
            projects: ['/work/a'],
          },
          {
            name: 'only-user',
            format: 'markdown',
            roots: ['/user/x'],
            projects: ['/work/a'],
          },
        ],
      })
      expect(t.warnings).toEqual([])
    })

    test('an invalid source entry in a user file drops only that entry and keeps enabled:false', () => {
      const t = setup()
      t.user({
        search: {
          enabled: false,
          sources: [
            {
              name: 'bad',
              format: 'yaml',
              roots: ['/x'],
              projects: ['/work/a'],
            },
            {
              name: 'good',
              format: 'markdown',
              roots: ['/y'],
              projects: ['/work/a'],
            },
          ],
        },
      })
      const { config } = t.load()
      expect(config.search).toEqual({
        enabled: false,
        sources: [
          {
            name: 'good',
            format: 'markdown',
            roots: ['/y'],
            projects: ['/work/a'],
          },
        ],
      })
      expect(t.warnings).toHaveLength(1)
    })
  })

  describe('an invalid block in user or custom config is dropped alone', () => {
    const BAD: ReadonlyArray<readonly [string, string, unknown]> = [
      ['enabled', 'not-a-boolean-secret', { enabled: 'not-a-boolean-secret' }],
      [
        'a removed embeddings block',
        'ollama-secret',
        { embeddings: { provider: 'ollama-secret' } },
      ],
    ]

    for (const source of ['user', 'custom'] as const) {
      test.each(BAD)(
        `${source}: a bad %s leaves the rest of the file loaded and marks search unreadable`,
        (_label, badValue, search) => {
          const t = setup()
          t[source]({ disabled_skills: ['ce:plan'], search })
          const { config } = t.load(true)
          expect(config.disabled_skills).toEqual(['ce:plan'])
          expect(config).not.toHaveProperty('search')
          expect(config.searchUnreadable).toBe(true)
          expect(t.warnings).toHaveLength(1)
          expect(t.warnings[0]).toContain('search')
          expect(t.warnings[0]).not.toContain(badValue)
        },
      )
    }

    test('an invalid custom block does not discard a valid user block, and the result is flagged', () => {
      const t = setup()
      t.user({ search: { enabled: false } })
      t.custom({ search: { enabled: 'nope' } })
      const { config } = t.load(true)
      expect(config.search).toEqual({ enabled: false })
      expect(config.searchUnreadable).toBe(true)
    })

    test('the load does not throw over search, even with invalidSource throw', () => {
      const t = setup()
      t.user({ search: 'definitely not an object' })
      expect(() =>
        loadConfigWithSources(t.paths.projectDir, {
          homeDir: t.paths.homeDir,
          customConfigDir: null,
          invalidSource: 'throw',
          warningSink: () => {},
        }),
      ).not.toThrow()
    })
  })

  describe('file selection is shared with the search reader', () => {
    test('getConfigPaths prefers .jsonc, and a blank OPENCODE_CONFIG_DIR is unset', () => {
      const t = setup()
      fs.writeFileSync(path.join(t.paths.userDir, 'systematic.json'), '{}')
      fs.writeFileSync(path.join(t.paths.userDir, 'systematic.jsonc'), '{}')
      const paths = getConfigPaths(t.paths.projectDir, {
        homeDir: t.paths.homeDir,
        customConfigDir: '   ',
      })
      expect(paths.userConfig).toBe(
        path.join(t.paths.userDir, 'systematic.jsonc'),
      )
      expect(paths).not.toHaveProperty('customConfig')
    })
  })
})

describe('layered config files', () => {
  const tracker = createTempDirTracker()
  afterEach(() => {
    tracker.cleanup()
    delete process.env.SYSTEMATIC_PROFILE
  })

  const AGENT = 'correctness-reviewer'

  interface Fixture {
    readonly root: string
    readonly repo: string
    readonly start: string
    readonly homeDir: string
    readonly userDir: string
    readonly customDir: string
    readonly warnings: string[]
    readonly user: (value: unknown) => string
    readonly userLocal: (value: unknown) => string
    readonly project: (value: unknown) => string
    readonly rootProject: (value: unknown, name?: string) => string
    readonly custom: (value: unknown) => string
    readonly customLocal: (value: unknown) => string
    readonly load: (
      options?: Partial<LoadConfigOptions> & {
        readonly withCustom?: boolean
        readonly from?: string
      },
    ) => ReturnType<typeof loadConfigWithSources>
  }

  /**
   * A temp tree with a repository root at `repo/` (holding `.git` unless
   * `git: false`) and a session start directory below it at
   * `repo/packages/app`.
   */
  function setup(options: { readonly git?: boolean } = {}): Fixture {
    const root = tracker.track(
      fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-layers-')),
      ),
    )
    const homeDir = path.join(root, 'home')
    const userDir = path.join(homeDir, '.config/opencode')
    const customDir = path.join(root, 'custom')
    const repo = path.join(root, 'repo')
    const start = path.join(repo, 'packages/app')
    for (const dir of [userDir, customDir, start]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    if (options.git !== false) fs.mkdirSync(path.join(repo, '.git'))
    const warnings: string[] = []
    const put = (dir: string, name: string, value: unknown): string => {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, name)
      fs.writeFileSync(
        file,
        typeof value === 'string' ? value : JSON.stringify(value),
      )
      return file
    }
    return {
      root,
      repo,
      start,
      homeDir,
      userDir,
      customDir,
      warnings,
      user: (value) => put(userDir, 'systematic.json', value),
      userLocal: (value) => put(userDir, 'systematic.local.json', value),
      project: (value) =>
        put(path.join(repo, '.opencode'), 'systematic.json', value),
      rootProject: (value, name = '.systematic.jsonc') =>
        put(repo, name, value),
      custom: (value) => put(customDir, 'systematic.json', value),
      customLocal: (value) => put(customDir, 'systematic.local.json', value),
      load: (loadOptions = {}) => {
        const { withCustom, from, ...rest } = loadOptions
        return loadConfigWithSources(from ?? start, {
          homeDir,
          customConfigDir: withCustom ? customDir : null,
          warningSink: (message) => warnings.push(message),
          ...rest,
        })
      },
    }
  }

  describe('characterization of the three-file chain', () => {
    test('skills_as_commands resolves custom over project over user', () => {
      const t = setup()
      t.user({ skills_as_commands: false })
      t.project({ skills_as_commands: true })
      expect(t.load({ from: t.repo }).config.skills_as_commands).toBe(true)
      t.custom({ skills_as_commands: false })
      expect(
        t.load({ from: t.repo, withCustom: true }).config.skills_as_commands,
      ).toBe(false)
    })

    test('bootstrap fields spread user, then project, then custom', () => {
      const t = setup()
      t.user({ bootstrap: { enabled: false, file: 'user.md' } })
      t.project({ bootstrap: { file: 'project.md' } })
      t.custom({ bootstrap: { enabled: true } })
      expect(
        t.load({ from: t.repo, withCustom: true }).config.bootstrap,
      ).toEqual({ enabled: true, file: 'project.md' })
    })

    test('a custom-sourced profile bundle beats a user bundle of the same name', () => {
      const t = setup()
      t.user({
        profile: 'p',
        profiles: { p: { agents: { [AGENT]: { model: 'a/user' } } } },
      })
      t.custom({
        profiles: { p: { agents: { [AGENT]: { model: 'a/custom' } } } },
      })
      const result = t.load({ from: t.repo, withCustom: true })
      expect(result.config.agents?.[AGENT]?.model).toBe('a/custom')
      expect(result.activeProfileSourcePath).toBe(
        path.join(t.customDir, 'systematic.json'),
      )
    })

    test('the fallback default profile is the user config profile', () => {
      const t = setup()
      t.user({
        profile: 'home',
        profiles: { home: { agents: { [AGENT]: { model: 'a/home' } } } },
      })
      t.project({ profile: 'missing' })
      const result = t.load({ from: t.repo })
      expect(result.metadata.activeProfile).toBe('home')
      expect(result.metadata.profileFallback).toEqual({
        requested: 'missing',
        usedDefault: 'home',
      })
    })

    test('metadata lists one entry per kind and a custom file wins skills_as_commands authority', () => {
      const t = setup()
      t.user({ skills_as_commands: true })
      t.project({ skills_as_commands: true })
      t.custom({ skills_as_commands: false })
      const { metadata } = t.load({ from: t.repo, withCustom: true })
      expect(metadata.sources.map((source) => source.kind)).toEqual([
        'custom',
        'project',
        'user',
      ])
      expect(metadata.authorities).toEqual([
        { fieldPath: 'skills_as_commands', sourceKind: 'custom' },
      ])
    })
  })

  describe('getConfigPaths', () => {
    test('resolves the project file from the repository root', () => {
      const t = setup()
      t.rootProject({})
      const paths = getConfigPaths(t.start, { homeDir: t.homeDir })
      expect(paths.projectConfig).toBe(path.join(t.repo, '.systematic.jsonc'))
      expect(paths.projectDir).toBe(path.join(t.repo, '.opencode/systematic'))
      expect(paths.ignoredProjectConfig).toBeUndefined()
    })

    test('reports the .opencode file a root file shadows', () => {
      const t = setup()
      t.rootProject({}, '.systematic.json')
      const shadowed = t.project({})
      const paths = getConfigPaths(t.start, { homeDir: t.homeDir })
      expect(paths.projectConfig).toBe(path.join(t.repo, '.systematic.json'))
      expect(paths.ignoredProjectConfig).toBe(shadowed)
    })

    test('with no repository the project path stays under the unresolved start directory', () => {
      const t = setup({ git: false })
      const link = path.join(t.root, 'link')
      fs.symlinkSync(t.start, link)
      const paths = getConfigPaths(link, { homeDir: t.homeDir })
      expect(paths.projectConfig).toBe(
        path.join(link, '.opencode/systematic.json'),
      )
    })

    test('a symlinked checkout resolves to the real repository root', () => {
      const t = setup()
      const link = path.join(t.root, 'checkout-link')
      fs.symlinkSync(t.repo, link)
      t.rootProject({})
      const paths = getConfigPaths(path.join(link, 'packages/app'), {
        homeDir: t.homeDir,
      })
      expect(paths.projectConfig).toBe(path.join(t.repo, '.systematic.jsonc'))
    })

    test('includeProject:false looks up no root and keeps the start directory path', () => {
      const t = setup()
      t.rootProject({})
      const paths = getConfigPaths(t.start, {
        homeDir: t.homeDir,
        includeProject: false,
      })
      expect(paths.projectConfig).toBe(
        path.join(t.start, '.opencode/systematic.json'),
      )
      expect(paths.ignoredProjectConfig).toBeUndefined()
    })

    test('returns the local file paths beside the user and custom files', () => {
      const t = setup()
      fs.writeFileSync(path.join(t.customDir, 'systematic.local.jsonc'), '{}')
      const paths = getConfigPaths(t.start, {
        homeDir: t.homeDir,
        customConfigDir: t.customDir,
      })
      expect(paths.userLocalConfig).toBe(
        path.join(t.userDir, 'systematic.local.json'),
      )
      expect(paths.customLocalConfig).toBe(
        path.join(t.customDir, 'systematic.local.jsonc'),
      )
      const withoutCustom = getConfigPaths(t.start, {
        homeDir: t.homeDir,
        customConfigDir: null,
      })
      expect(withoutCustom.customLocalConfig).toBeUndefined()
    })

    test('names the start directory own .opencode file when the root is elsewhere', () => {
      const t = setup()
      const nested = path.join(t.start, '.opencode')
      fs.mkdirSync(nested)
      fs.writeFileSync(path.join(nested, 'systematic.jsonc'), '{}')
      const paths = getConfigPaths(t.start, { homeDir: t.homeDir })
      expect(paths.startDirProjectConfig).toBe(
        path.join(nested, 'systematic.jsonc'),
      )
      const atRoot = getConfigPaths(t.repo, { homeDir: t.homeDir })
      expect(atRoot.startDirProjectConfig).toBeUndefined()
    })
  })

  describe('a project config that is the same file as a user-level file', () => {
    const NOTICE = 'resolve to the same file'
    const IGNORED = 'is only valid in user config'

    /** Point the project file at `target`, the way a symlinked checkout config does. */
    function linkProject(t: Fixture, target: string): void {
      fs.mkdirSync(path.join(t.repo, '.opencode'), { recursive: true })
      fs.symlinkSync(target, path.join(t.repo, '.opencode/systematic.json'))
    }

    interface AliasCase {
      readonly layer: string
      readonly trust: string
      readonly base: (t: Fixture) => string
      readonly target: (t: Fixture) => string
      readonly options: { readonly withCustom?: boolean }
    }

    const cases: AliasCase[] = [
      {
        layer: 'custom.local',
        trust: 'custom',
        base: (t: Fixture) => t.custom({ skills_as_commands: true }),
        target: (t: Fixture) =>
          t.customLocal({ agents: { [AGENT]: { model: 'a/aliased' } } }),
        options: { withCustom: true },
      },
      {
        layer: 'user.local',
        trust: 'user',
        base: (t: Fixture) => t.user({ skills_as_commands: true }),
        target: (t: Fixture) =>
          t.userLocal({ agents: { [AGENT]: { model: 'a/aliased' } } }),
        options: {},
      },
      {
        layer: 'user',
        trust: 'user',
        base: (t: Fixture) => t.userLocal({ skills_as_commands: true }),
        target: (t: Fixture) =>
          t.user({ agents: { [AGENT]: { model: 'a/aliased' } } }),
        options: {},
      },
      {
        layer: 'custom',
        trust: 'custom',
        base: (t: Fixture) => t.customLocal({ skills_as_commands: true }),
        target: (t: Fixture) =>
          t.custom({ agents: { [AGENT]: { model: 'a/aliased' } } }),
        options: { withCustom: true },
      },
    ]

    test.each(cases)(
      'aliasing $layer applies its protected field, and the effective model, the blocked-field metadata and the warnings agree',
      ({ layer, trust, base, target, options }) => {
        const t = setup()
        base(t)
        linkProject(t, target(t))

        const result = t.load({ from: t.repo, ...options })

        expect(result.config.agents?.[AGENT]?.model).toBe('a/aliased')
        expect(result.metadata.protectedFields).toEqual([])
        expect(t.warnings.filter((w) => w.includes(IGNORED))).toEqual([])
        const notices = t.warnings.filter((w) => w.includes(NOTICE))
        expect(notices).toHaveLength(1)
        expect(notices[0]).toContain(`${layer} config`)
        expect(notices[0]).toContain(`apply through the ${trust}-trust pass`)
        expect(
          result.metadata.sources.filter((s) => s.kind === 'project'),
        ).toEqual([])
      },
    )

    test('a project aliasing nothing keeps its blocked field and its ignored warning', () => {
      const t = setup()
      t.customLocal({ skills_as_commands: true })
      t.project({ agents: { [AGENT]: { model: 'a/blocked' } } })

      const result = t.load({ from: t.repo, withCustom: true })

      expect(result.config.agents?.[AGENT]?.model).toBeUndefined()
      expect(result.metadata.protectedFields).toEqual([
        {
          fieldPath: 'agents.*.model',
          outcome: 'blocked',
          sourceKind: 'project',
        },
      ])
      expect(t.warnings.filter((w) => w.includes(IGNORED))).toHaveLength(1)
      expect(t.warnings.some((w) => w.includes(NOTICE))).toBe(false)
    })

    test('an aliased local file that fails to load leaves the field blocked, flushes the ignored warning and gives no notice', () => {
      const t = setup()
      t.custom({ skills_as_commands: true })
      linkProject(t, t.customLocal({ agents: { [AGENT]: { model: 42 } } }))

      const result = t.load({
        from: t.repo,
        withCustom: true,
        invalidSource: 'report',
      })

      expect(t.warnings.filter((w) => w.includes(IGNORED))).toHaveLength(1)
      expect(t.warnings.some((w) => w.includes(NOTICE))).toBe(false)
      expect(result.metadata.protectedFields).toEqual([
        {
          fieldPath: 'agents.*.model',
          outcome: 'blocked',
          sourceKind: 'project',
        },
      ])
      expect(result.metadata.sources).toContainEqual(
        expect.objectContaining({ kind: 'custom', presence: 'invalid' }),
      )
    })

    test('a project aliasing the file both a user and a custom layer read is noticed once, under the custom layer', () => {
      const t = setup()
      const file = t.user({ agents: { [AGENT]: { model: 'a/aliased' } } })
      linkProject(t, file)

      const result = t.load({
        from: t.repo,
        customConfigDir: t.userDir,
      })

      expect(result.config.agents?.[AGENT]?.model).toBe('a/aliased')
      expect(result.metadata.protectedFields).toEqual([])
      const notices = t.warnings.filter((w) => w.includes(NOTICE))
      expect(notices).toHaveLength(1)
      expect(notices[0]).toContain('custom config')
    })
  })

  describe('a file two layers share hides no other file', () => {
    const BAD_FIELD = { agents: { [AGENT]: { model: 42 } } }
    const invalidRows = (t: Fixture, options: Record<string, unknown>) =>
      t
        .load({ from: t.repo, invalidSource: 'report', ...options })
        .metadata.sources.filter((source) => source.presence === 'invalid')

    test('an invalid user base survives when custom.local is user.local reached through a link', () => {
      const t = setup()
      t.user({ search: { enabled: false }, ...BAD_FIELD })
      const shared = t.userLocal({})
      t.custom({})
      fs.symlinkSync(shared, path.join(t.customDir, 'systematic.local.json'))

      const rows = invalidRows(t, { withCustom: true })
      expect(rows).toEqual([
        { kind: 'user', presence: 'invalid', errorCode: expect.any(String) },
      ])
    })

    test('the capability snapshot lists the invalid user file when another user file is shared', () => {
      const t = setup()
      t.user({ search: { enabled: false }, ...BAD_FIELD })
      const shared = t.userLocal({})
      t.custom({})
      fs.symlinkSync(shared, path.join(t.customDir, 'systematic.local.json'))

      const { metadata } = t.load({
        from: t.repo,
        withCustom: true,
        invalidSource: 'report',
      })
      const snapshot = buildCapabilitySnapshot({
        argv: ['systematic', 'capabilities'],
        clock: () => Date.parse(OBSERVED_AT),
        config: metadata,
        package: { name: '@fro.bot/systematic', version: '1.2.3' },
        roots: [],
      })
      const text = serializeCapabilitySnapshot(snapshot)
      expect(text).toMatch(/"presence":\s*"invalid"/)
      expect(text).not.toContain(t.userDir)
    })

    test('an invalid user.local survives when the custom base is the user base reached through a link', () => {
      const t = setup()
      const shared = t.user({})
      t.userLocal({ search: { enabled: false }, ...BAD_FIELD })
      fs.symlinkSync(shared, path.join(t.customDir, 'systematic.json'))
      t.customLocal({})

      const rows = invalidRows(t, { withCustom: true })
      expect(rows).toEqual([
        { kind: 'user', presence: 'invalid', errorCode: expect.any(String) },
      ])
    })

    test('an invalid file shared by two kinds is still reported', () => {
      const t = setup()
      t.user({})
      const shared = t.userLocal(BAD_FIELD)
      t.custom({})
      fs.symlinkSync(shared, path.join(t.customDir, 'systematic.local.json'))

      const rows = invalidRows(t, { withCustom: true })
      expect(rows.length).toBeGreaterThanOrEqual(1)
      expect(rows.map((row) => row.kind)).toContain('user')
    })

    test('a present file next to a shared one keeps its kind row', () => {
      const t = setup()
      const shared = t.user({})
      t.userLocal({})
      fs.symlinkSync(shared, path.join(t.customDir, 'systematic.json'))

      const { metadata } = t.load({ from: t.repo, withCustom: true })
      expect(metadata.sources.map((row) => row.kind)).toEqual([
        'custom',
        'project',
        'user',
      ])
      expect(metadata.sources.find((row) => row.kind === 'user')).toEqual({
        kind: 'user',
        presence: 'present',
      })
    })

    test('a shared file still collapses to one row when nothing else is in its kind', () => {
      const t = setup()
      const shared = t.user({ skills_as_commands: false })
      fs.symlinkSync(shared, path.join(t.customDir, 'systematic.json'))

      const { metadata } = t.load({ from: t.repo, withCustom: true })
      expect(metadata.sources.map((row) => row.kind)).toEqual([
        'custom',
        'project',
      ])
    })

    test('blocked fields and the alias notice follow the aliased file, not another sibling failure', () => {
      const t = setup()
      t.user({ search: { enabled: false }, ...BAD_FIELD })
      t.custom({})
      const target = t.customLocal({
        agents: { [AGENT]: { model: 'a/aliased' } },
      })
      fs.mkdirSync(path.join(t.repo, '.opencode'), { recursive: true })
      fs.symlinkSync(target, path.join(t.repo, '.opencode/systematic.json'))

      const result = t.load({
        from: t.repo,
        withCustom: true,
        invalidSource: 'report',
      })
      expect(result.metadata.protectedFields).toEqual([])
      expect(
        t.warnings.filter((w) => w.includes('resolve to the same file')),
      ).toHaveLength(1)
      expect(t.warnings.some((w) => w.includes('is only valid in user'))).toBe(
        false,
      )
      expect(
        result.metadata.sources.filter((row) => row.presence === 'invalid'),
      ).toHaveLength(1)
    })
  })

  describe('layer precedence', () => {
    test('a field set at every layer resolves to the highest layer, and falls through as layers are removed', () => {
      const layers = [
        'customLocal',
        'custom',
        'project',
        'userLocal',
        'user',
      ] as const
      for (let kept = 0; kept < layers.length; kept += 1) {
        const t = setup()
        layers.forEach((layer, index) => {
          if (index < kept) return
          t[layer]({ agents: { [AGENT]: { steps: 10 - index } } })
        })
        const steps = t.load({ withCustom: true }).config.agents?.[AGENT]?.steps
        expect(steps).toBe(10 - kept)
      }
    })

    test('allow_project_profiles, skills_as_commands and bootstrap resolve local over sibling', () => {
      const t = setup()
      t.user({
        allow_project_profiles: false,
        skills_as_commands: false,
        bootstrap: { enabled: false, file: 'user.md' },
      })
      t.userLocal({
        allow_project_profiles: true,
        skills_as_commands: true,
        bootstrap: { enabled: true },
      })
      const userSide = t.load().config
      expect(userSide.allow_project_profiles).toBe(true)
      expect(userSide.skills_as_commands).toBe(true)
      expect(userSide.bootstrap).toEqual({ enabled: true, file: 'user.md' })

      t.custom({
        allow_project_profiles: true,
        skills_as_commands: true,
        bootstrap: { enabled: true },
      })
      t.customLocal({
        allow_project_profiles: false,
        skills_as_commands: false,
        bootstrap: { enabled: false },
      })
      const customSide = t.load({ withCustom: true }).config
      expect(customSide.allow_project_profiles).toBe(false)
      expect(customSide.skills_as_commands).toBe(false)
      expect(customSide.bootstrap.enabled).toBe(false)
    })

    test('a project skills_as_commands sits between user.local and custom', () => {
      const t = setup()
      t.userLocal({ skills_as_commands: true })
      t.project({ skills_as_commands: false })
      expect(t.load().config.skills_as_commands).toBe(false)
      t.custom({ skills_as_commands: true })
      expect(t.load({ withCustom: true }).config.skills_as_commands).toBe(true)
    })

    test('user.local beats an active profile bundle, user- or custom-sourced', () => {
      const userBundle = setup()
      userBundle.user({
        profile: 'p',
        profiles: { p: { agents: { [AGENT]: { model: 'a/bundle' } } } },
      })
      userBundle.userLocal({ agents: { [AGENT]: { model: 'a/local' } } })
      expect(userBundle.load().config.agents?.[AGENT]?.model).toBe('a/local')

      const customBundle = setup()
      customBundle.custom({
        profile: 'p',
        profiles: { p: { agents: { [AGENT]: { model: 'a/bundle' } } } },
      })
      customBundle.userLocal({ agents: { [AGENT]: { model: 'a/local' } } })
      expect(
        customBundle.load({ withCustom: true }).config.agents?.[AGENT]?.model,
      ).toBe('a/local')
    })

    test('a custom file still beats project and its own bundle; project beats a custom-sourced bundle', () => {
      const t = setup()
      t.custom({
        profile: 'p',
        profiles: {
          p: { agents: { [AGENT]: { model: 'a/bundle', temperature: 0.4 } } },
        },
        agents: { [AGENT]: { model: 'a/custom' } },
      })
      t.project({ agents: { [AGENT]: { steps: 3 } } })
      const result = t.load({ withCustom: true })
      expect(result.config.agents?.[AGENT]).toEqual({ model: 'a/custom' })

      // Project sits after the bundle: it keeps the bundle's model (a
      // security field the project cannot set) and adds its own steps.
      const noOverlay = setup()
      noOverlay.custom({
        profile: 'p',
        profiles: { p: { agents: { [AGENT]: { model: 'a/bundle' } } } },
      })
      noOverlay.project({ agents: { [AGENT]: { steps: 3 } } })
      expect(
        noOverlay.load({ withCustom: true }).config.agents?.[AGENT],
      ).toEqual({ steps: 3, model: 'a/bundle' })
    })

    test('a project-sourced advisory bundle stays first; a user.local key replaces the merged entry whole', () => {
      const t = setup()
      t.user({
        allow_project_profiles: true,
        agents: { [AGENT]: { model: 'a/user' } },
      })
      t.project({
        profile: 'proj',
        profiles: {
          proj: {
            agents: { [AGENT]: { model: 'a/bundle', temperature: 0.5 } },
          },
        },
      })
      expect(t.load().config.agents?.[AGENT]).toEqual({
        model: 'a/user',
        temperature: 0.5,
      })
      t.userLocal({ agents: { [AGENT]: { model: 'a/local' } } })
      expect(t.load().config.agents?.[AGENT]).toEqual({ model: 'a/local' })
    })

    test('a profile bundle defined in user.local is found and user.local beats it', () => {
      const t = setup()
      t.user({ profile: 'p' })
      t.userLocal({
        profiles: { p: { agents: { [AGENT]: { model: 'a/bundle' } } } },
        agents: { [AGENT]: { model: 'a/local' } },
      })
      const result = t.load()
      expect(result.metadata.activeProfile).toBe('p')
      expect(result.activeProfileSourcePath).toBe(
        path.join(t.userDir, 'systematic.local.json'),
      )
      expect(result.config.agents?.[AGENT]?.model).toBe('a/local')
    })
  })

  describe('profile selector', () => {
    const bundles = {
      a: { agents: { [AGENT]: { model: 'a/a' } } },
      b: { agents: { [AGENT]: { model: 'a/b' } } },
      c: { agents: { [AGENT]: { model: 'a/c' } } },
      d: { agents: { [AGENT]: { model: 'a/d' } } },
    }

    test('user.local over user, and custom.local over custom', () => {
      const t = setup()
      t.user({ profile: 'a', profiles: bundles })
      t.userLocal({ profile: 'b' })
      expect(t.load().metadata.activeProfile).toBe('b')
      t.custom({ profile: 'c' })
      t.customLocal({ profile: 'd' })
      const result = t.load({ withCustom: true })
      expect(result.metadata.activeProfile).toBe('d')
      expect(result.metadata.profileSelectorSource).toBe('custom')
    })

    test('project keeps its place between the user and custom selectors', () => {
      const t = setup()
      t.user({ profile: 'a', profiles: bundles })
      t.userLocal({ profile: 'b' })
      t.project({ profile: 'c' })
      const result = t.load()
      expect(result.metadata.activeProfile).toBe('c')
      expect(result.metadata.profileSelectorSource).toBe('project')
    })

    test('an explicit null in a local file selects base configuration', () => {
      const t = setup()
      t.user({ profile: 'a', profiles: bundles })
      t.userLocal({ profile: null })
      const result = t.load()
      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileSelectorSource).toBe('user')
    })

    test('an explicit null in custom.local selects base configuration over the custom selector', () => {
      const t = setup()
      t.user({ profile: 'a', profiles: bundles })
      t.custom({ profile: 'c' })
      t.customLocal({ profile: null })
      const result = t.load({ withCustom: true })
      expect(result.metadata.activeProfile).toBeNull()
      expect(result.metadata.profileSelectorSource).toBe('custom')
    })

    test('the fallback default is the user.local selector', () => {
      const t = setup()
      t.user({ profile: 'a', profiles: bundles })
      t.userLocal({ profile: 'b' })
      t.project({ profile: 'missing' })
      const result = t.load()
      expect(result.metadata.activeProfile).toBe('b')
      expect(result.metadata.profileFallback).toEqual({
        requested: 'missing',
        usedDefault: 'b',
      })
    })
  })

  describe('search settings', () => {
    const wiki = (root: string, projects: string[]) => ({
      name: 'wiki',
      format: 'markdown' as const,
      roots: [root],
      projects,
    })

    test('user.local adds an allow entry and redefines a source whole', () => {
      const t = setup()
      t.user({
        search: {
          allow_project_sources: ['/work/a'],
          sources: [wiki('/user/wiki', ['/work/a', '/work/b'])],
        },
      })
      t.userLocal({
        search: {
          allow_project_sources: ['/work/c'],
          sources: [wiki('/local/wiki', ['/work/a'])],
        },
      })
      expect(t.load().config.search).toEqual({
        allow_project_sources: ['/work/a', '/work/c'],
        sources: [wiki('/local/wiki', ['/work/a'])],
      })
      expect(t.warnings).toEqual([])
    })

    test('custom beats user.local for a same-named source, and custom.local beats custom', () => {
      const t = setup()
      t.userLocal({ search: { sources: [wiki('/local/wiki', ['/work/a'])] } })
      t.custom({ search: { sources: [wiki('/custom/wiki', ['/work/a'])] } })
      expect(t.load({ withCustom: true }).config.search?.sources).toEqual([
        wiki('/custom/wiki', ['/work/a']),
      ])
      t.customLocal({
        search: { sources: [wiki('/custom-local/wiki', ['/work/a'])] },
      })
      expect(t.load({ withCustom: true }).config.search?.sources).toEqual([
        wiki('/custom-local/wiki', ['/work/a']),
      ])
    })

    test('a local file alone sets enabled and the allow list', () => {
      const t = setup()
      t.userLocal({
        search: { enabled: false, allow_project_sources: ['/work/a'] },
      })
      expect(t.load().config.search).toEqual({
        enabled: false,
        allow_project_sources: ['/work/a'],
      })
    })

    test('a project root file that sets enabled or the allow list is stripped like an .opencode file', () => {
      const body = {
        search: { enabled: false, allow_project_sources: ['/work/a'] },
      }
      const rooted = setup()
      const rootFile = rooted.rootProject(body)
      rooted.load()
      const opencode = setup()
      const opencodeFile = opencode.project(body)
      opencode.load()
      expect(rooted.warnings).toHaveLength(2)
      expect(rooted.warnings.map((m) => m.replace(rootFile, '<file>'))).toEqual(
        opencode.warnings.map((m) => m.replace(opencodeFile, '<file>')),
      )
    })
  })

  describe('warnings about the proposals of a project', () => {
    /** Four problems, each of which the validator warns about by name or index. */
    const PROPOSALS = {
      search: {
        sources: [
          {
            name: 'quokka-notes',
            format: 'markdown',
            roots: ['docs/quokka'],
            exclude: ['[bad]'],
          },
          { name: 'quokka-broken', format: 'markdown', roots: ['..'] },
          42,
          { name: 'quokka-twin', format: 'markdown', roots: ['docs/a'] },
          { name: 'quokka-twin', format: 'markdown', roots: ['docs/b'] },
        ],
      },
    }

    const allowing = (...projects: string[]) => ({
      search: { allow_project_sources: projects },
    })

    test('a project that is not on the allow list gets no loader warning that names a proposal, in throw and report mode', () => {
      const t = setup()
      t.project(PROPOSALS)

      t.load()
      t.load({ invalidSource: 'report' })

      expect(t.warnings).toEqual([])
    })

    test('an allow list that names another project does not help', () => {
      const t = setup()
      t.user(allowing(path.join(t.root, 'elsewhere')))
      t.project(PROPOSALS)

      t.load()

      expect(t.warnings).toEqual([])
    })

    test('the allow entry must be the repository root, not the start directory below it', () => {
      const t = setup()
      t.user(allowing(t.start))
      t.project(PROPOSALS)

      t.load()

      expect(t.warnings).toEqual([])
    })

    test('a repo-root project file is held to the same rule', () => {
      const t = setup()
      t.rootProject(PROPOSALS)

      t.load()

      expect(t.warnings).toEqual([])
    })

    test('a directory that is not a checkout is never allowed, even when listed', () => {
      const t = setup({ git: false })
      t.user(allowing(t.start))
      fs.mkdirSync(path.join(t.start, '.opencode'))
      fs.writeFileSync(
        path.join(t.start, '.opencode/systematic.json'),
        JSON.stringify(PROPOSALS),
      )

      t.load()

      expect(t.warnings).toEqual([])
    })

    test('an allowed project gets the warnings the per-call reader reports for its file', () => {
      const t = setup()
      t.user(allowing(t.repo))
      t.project(PROPOSALS)

      t.load()

      expect(t.warnings).toEqual([...loadProjectSearchSources(t.repo).warnings])
      const text = t.warnings.join('\n')
      expect(text).toContain('`exclude[0]` of search source "quokka-notes"')
      expect(text).toContain('search source "quokka-broken"')
      expect(text).toContain('search source "quokka-twin"')
    })

    test.each([
      { layer: 'user.local', withCustom: false },
      { layer: 'custom', withCustom: true },
      { layer: 'custom.local', withCustom: true },
    ])(
      'an allow entry in the $layer file allows the project',
      ({ layer, withCustom }) => {
        const t = setup()
        const writers: Record<string, Fixture['user']> = {
          'user.local': t.userLocal,
          custom: t.custom,
          'custom.local': t.customLocal,
        }
        writers[layer]?.(allowing(t.repo))
        t.project(PROPOSALS)

        t.load({ withCustom })

        expect(t.warnings.join('\n')).toContain('"quokka-broken"')
      },
    )

    test('an allow entry in the project file allows nothing, and its own warning names no proposal', () => {
      const t = setup()
      t.project({
        search: { ...PROPOSALS.search, allow_project_sources: [t.repo] },
      })

      t.load()

      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`search.allow_project_sources`')
      expect(t.warnings.join('\n')).not.toContain('quokka')
    })

    test('a warning that names no proposal stays beside the hidden entry warnings', () => {
      const t = setup()
      t.project({ search: { ...PROPOSALS.search, bogus: true } })

      t.load()

      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('unknown field')
      expect(t.warnings.join('\n')).not.toContain('quokka')
    })

    test.each([
      ['a sources value that is not an array', { sources: 'docs' }],
      ['an unknown field', { bogus: true }],
      ['a search block that is not an object', 'on'],
    ])(
      '%s is still warned about when the project is not allowed',
      (_label, search) => {
        const t = setup()
        t.project({ search })

        t.load()

        expect(t.warnings).toHaveLength(1)
      },
    )
  })

  describe('project file from the repository root', () => {
    test('a root file wins, the .opencode file is ignored with one warning naming both, and nothing merges', () => {
      const t = setup()
      const rootFile = t.rootProject({
        disabled_skills: ['ce:plan'],
        skills_as_commands: false,
      })
      const shadowed = t.project({
        disabled_skills: ['ce:work'],
        bootstrap: { file: 'only-opencode.md' },
      })
      const { config } = t.load()
      expect(config.disabled_skills).toEqual(['ce:plan'])
      expect(config.skills_as_commands).toBe(false)
      expect(config.bootstrap.file).toBeUndefined()
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(rootFile)
      expect(t.warnings[0]).toContain(shadowed)
    })

    test('a session in a subfolder applies the root file', () => {
      const t = setup()
      t.rootProject({ disabled_skills: ['ce:plan'] })
      expect(t.load().config.disabled_skills).toEqual(['ce:plan'])
    })

    test('a nested repository applies only its own project file', () => {
      const t = setup()
      t.rootProject({ disabled_skills: ['ce:plan'] })
      const nested = path.join(t.repo, 'vendor/lib')
      fs.mkdirSync(path.join(nested, 'src'), { recursive: true })
      fs.mkdirSync(path.join(nested, '.git'))
      fs.writeFileSync(
        path.join(nested, '.systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:work'] }),
      )
      fs.mkdirSync(path.join(t.repo, 'docs'))
      expect(
        t.load({ from: path.join(nested, 'src') }).config.disabled_skills,
      ).toEqual(['ce:work'])
      expect(
        t.load({ from: path.join(t.repo, 'docs') }).config.disabled_skills,
      ).toEqual(['ce:plan'])
    })

    test('with no repository the start directory .opencode file is read exactly as before', () => {
      const t = setup({ git: false })
      fs.mkdirSync(path.join(t.start, '.opencode'))
      fs.writeFileSync(
        path.join(t.start, '.opencode/systematic.json'),
        JSON.stringify({ disabled_skills: ['ce:plan'] }),
      )
      expect(t.load().config.disabled_skills).toEqual(['ce:plan'])
      expect(t.warnings).toEqual([])
    })

    test('includeProject:false reads no project file even from an ancestor root', () => {
      const t = setup()
      t.rootProject({ disabled_skills: ['ce:plan'] })
      expect(t.load({ includeProject: false }).config.disabled_skills).toEqual(
        [],
      )
    })

    test('a symlinked checkout reads the real root file and warnings show the real path', () => {
      const t = setup()
      const rootFile = t.rootProject({ disabled_skills: ['ce:plan'] })
      t.project({})
      const link = path.join(t.root, 'checkout-link')
      fs.symlinkSync(t.repo, link)
      const result = t.load({ from: path.join(link, 'packages/app') })
      expect(result.config.disabled_skills).toEqual(['ce:plan'])
      expect(t.warnings[0]).toContain(rootFile)
      expect(t.warnings[0]).not.toContain('checkout-link')
    })

    test('a start directory .opencode file below the root is not read, and one warning names it and the root project path', () => {
      const t = setup()
      t.rootProject({ disabled_skills: ['ce:plan'] })
      const below = path.join(t.start, '.opencode')
      fs.mkdirSync(below)
      const belowFile = path.join(below, 'systematic.json')
      fs.writeFileSync(
        belowFile,
        JSON.stringify({ disabled_skills: ['ce:work'] }),
      )
      const { config } = t.load()
      expect(config.disabled_skills).toEqual(['ce:plan'])
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(belowFile)
      expect(t.warnings[0]).toContain(path.join(t.repo, '.systematic.jsonc'))
    })

    test('the start directory warning names the root .opencode path when no root file exists', () => {
      const t = setup()
      const belowFile = path.join(t.start, '.opencode/systematic.json')
      fs.mkdirSync(path.dirname(belowFile))
      fs.writeFileSync(belowFile, '{}')
      t.load()
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(belowFile)
      expect(t.warnings[0]).toContain(
        path.join(t.repo, '.opencode/systematic.json'),
      )
    })
  })

  describe('invalid files', () => {
    test('a project file over 1 MB is invalid: the loader skips it with one warning in either mode, and the bin reader agrees', () => {
      const t = setup()
      const big = `{"disabled_skills":[],"pad":"${'a'.repeat(1024 * 1024)}"}`
      const projectFile = t.project(big)
      const skipped = t.load()
      expect(skipped.config.disabled_skills).toEqual([])
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(projectFile)
      expect(t.warnings[0]).toContain('1 MB')

      resetSkippedProjectConfigNotices()
      t.warnings.length = 0
      const reported = t.load({ invalidSource: 'report' })
      const project = reported.metadata.sources.find(
        (source) => source.kind === 'project',
      )
      expect(project).toEqual({
        kind: 'project',
        presence: 'invalid',
        errorCode: 'read-failed',
      })
      expect(t.warnings.some((message) => message.includes(projectFile))).toBe(
        true,
      )
      expect(loadProjectSearchSources(t.repo).unreadable).toBe(true)
    })

    test('a repo-root project file over 1 MB is skipped too', () => {
      const t = setup()
      const rootFile = t.rootProject(
        `{"disabled_skills":[],"pad":"${'a'.repeat(1024 * 1024)}"}`,
      )
      expect(t.load().config.disabled_skills).toEqual([])
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(rootFile)
    })

    test('an invalid root file never falls back to the .json file or the .opencode file', () => {
      const t = setup()
      const rootFile = t.rootProject('{ not json')
      t.rootProject({ disabled_skills: ['ce:plan'] }, '.systematic.json')
      t.project({ disabled_skills: ['ce:work'] })
      const skipped = t.load()
      expect(skipped.config.disabled_skills).toEqual([])
      expect(
        t.warnings.filter(
          (message) =>
            message.includes(rootFile) && message.includes('was skipped'),
        ),
      ).toHaveLength(1)
      resetSkippedProjectConfigNotices()
      const reported = t.load({ invalidSource: 'report' })
      expect(reported.config.disabled_skills).toEqual([])
    })

    test('a syntax error in user.local throws naming the local file, not its sibling', () => {
      const t = setup()
      t.user({ disabled_skills: ['ce:plan'] })
      const local = t.userLocal('{ not json')
      let message = ''
      try {
        t.load()
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain(local)
      expect(message).not.toContain(path.join(t.userDir, 'systematic.json'))
    })

    test('report mode marks the user kind invalid and still loads the sibling', () => {
      const t = setup()
      t.user({ disabled_skills: ['ce:plan'] })
      const local = t.userLocal('{ not json')
      const result = t.load({ invalidSource: 'report' })
      expect(result.config.disabled_skills).toEqual(['ce:plan'])
      expect(
        result.metadata.sources.find((source) => source.kind === 'user'),
      ).toEqual({
        kind: 'user',
        presence: 'invalid',
        errorCode: 'parse-failed',
      })
      expect(t.warnings.some((message) => message.includes(local))).toBe(true)
    })

    test('an invalid non-search field in custom.local throws naming it, and report mode marks the custom kind', () => {
      const t = setup()
      t.custom({ disabled_skills: ['ce:plan'] })
      const local = t.customLocal({ disabled_skills: 'nope' })
      expect(() => t.load({ withCustom: true })).toThrow(local)
      const result = t.load({ withCustom: true, invalidSource: 'report' })
      expect(result.config.disabled_skills).toEqual(['ce:plan'])
      expect(
        result.metadata.sources.find((source) => source.kind === 'custom'),
      ).toEqual({
        kind: 'custom',
        presence: 'invalid',
        errorCode: 'schema-invalid',
      })
    })

    test('a valid search block in a file whose other fields are invalid is not applied by the loader', () => {
      const t = setup()
      t.userLocal({ disabled_skills: 'nope', search: { enabled: false } })
      const result = t.load({ invalidSource: 'report' })
      expect(result.config.search).toBeUndefined()
    })
  })

  describe('a project file that fails cannot break the load', () => {
    const CANARY = 'SECRET-CANARY-value'

    test('every layer accepts trailing commas in objects and arrays', () => {
      const t = setup()
      t.user('{ "disabled_skills": ["ce:plan",], }')
      t.userLocal('{ "disabled_commands": ["user-local",], }')
      t.project('{ "disabled_skills": ["ce:work",], }')
      t.custom('{ "skills_as_commands": false, }')
      t.customLocal('{ "bootstrap": { "enabled": false, }, }')
      const { config, metadata } = t.load({ withCustom: true })
      expect(t.warnings).toEqual([])
      expect(config.disabled_skills).toEqual(['ce:plan', 'ce:work'])
      expect(config.disabled_commands).toEqual(['user-local'])
      expect(config.skills_as_commands).toBe(false)
      expect(config.bootstrap.enabled).toBe(false)
      expect(
        metadata.sources.every((source) => source.presence === 'present'),
      ).toBe(true)
    })

    test('a syntax error skips the project file: the user overlay applies, nothing from the project does, and one warning names the file, the error code and the offset', () => {
      const t = setup()
      t.user({ agents: { [AGENT]: { model: 'a/user' } } })
      const file = t.project(`{ "note": "${CANARY}", ]`)
      const result = t.load()
      expect(result.config.agents?.[AGENT]).toMatchObject({ model: 'a/user' })
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(file)
      expect(t.warnings[0]).toMatch(/[A-Za-z]+ at offset \d+/)
      expect(t.warnings[0]).not.toContain(CANARY)
      expect(
        result.metadata.sources.find((source) => source.kind === 'project'),
      ).toEqual({
        kind: 'project',
        presence: 'invalid',
        errorCode: 'parse-failed',
      })
    })

    test('the skip warning appears once per file for the process, and again after a reset', () => {
      const t = setup()
      t.project('{ not json')
      t.load()
      t.load()
      t.load({ invalidSource: 'report' })
      expect(t.warnings).toHaveLength(1)
      resetSkippedProjectConfigNotices()
      t.load()
      expect(t.warnings).toHaveLength(2)
    })

    test('a field that fails the schema skips the whole file; the warning names the first failing path and drops the strip warnings of the same file', () => {
      const t = setup()
      t.user({ disabled_skills: ['ce:plan'] })
      const file = t.project({
        disabled_skills: CANARY,
        agents: { [AGENT]: { model: 'a/project' } },
      })
      const result = t.load()
      expect(result.config.disabled_skills).toEqual(['ce:plan'])
      expect(result.config.agents?.[AGENT]).toBeUndefined()
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(file)
      expect(t.warnings[0]).toContain('disabled_skills')
      expect(t.warnings[0]).not.toContain(CANARY)
      expect(
        result.metadata.sources.find((source) => source.kind === 'project'),
      ).toEqual({
        kind: 'project',
        presence: 'invalid',
        errorCode: 'schema-invalid',
      })
    })

    describe('the skip reason never carries a key the file chose', () => {
      const SECRET = 'sk-live-123'

      test.each([
        [
          'an unrecognized top-level key',
          { [SECRET]: true },
          'unrecognized key at the top level',
        ],
        [
          'an unrecognized key under agents',
          { agents: { [SECRET]: { temperature: 0.1 } } },
          'unrecognized key under `agents`',
        ],
        [
          'an invalid value under an arbitrary categories key',
          { categories: { [SECRET]: { temperature: 'high' } } },
          '`categories.<key>.temperature`',
        ],
        [
          'an invalid value under an arbitrary pi_subagents.categories key',
          { pi_subagents: { categories: { [SECRET]: { max_turns: -1 } } } },
          '`pi_subagents.categories.<key>.max_turns`',
        ],
        [
          'an invalid value under an arbitrary key of a profile bundle',
          {
            profiles: {
              [SECRET]: {
                categories: { [`${SECRET}-b`]: { temperature: 'x' } },
              },
            },
          },
          '`profiles.<key>.categories.<key>.temperature`',
        ],
      ])(
        '%s is named by its schema position alone',
        (_label, content, expected) => {
          const t = setup()
          t.user({ allow_project_profiles: true })
          const file = t.project(content)
          const result = t.load()

          expect(t.warnings).toHaveLength(1)
          expect(t.warnings[0]).toContain(file)
          expect(t.warnings[0]).toContain(expected)
          expect(t.warnings[0]).not.toContain(SECRET)
          expect(result.skippedProject?.reason).toContain(expected)
          expect(result.skippedProject?.reason).not.toContain(SECRET)
        },
      )

      test('a field the schema defines is still named', () => {
        const t = setup()
        t.project({ disabled_skills: SECRET })
        const result = t.load()
        expect(result.skippedProject?.reason).toContain('`disabled_skills`')
        expect(result.skippedProject?.reason).not.toContain(SECRET)
      })
    })

    test('a root that is not an object skips the file', () => {
      const t = setup()
      const file = t.project('[]')
      expect(t.load().config.disabled_skills).toEqual([])
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(file)
    })

    test.each([
      ['an empty file', ''],
      ['a whitespace-only file', '  \n\t \n'],
    ])('%s is absent: no warning and no metadata error', (_label, content) => {
      const t = setup()
      t.project(content)
      const result = t.load()
      expect(t.warnings).toEqual([])
      expect(
        result.metadata.sources.find((source) => source.kind === 'project'),
      ).toEqual({ kind: 'project', presence: 'absent' })
    })

    test('a project profile bundle that breaks only after the merge is retried without the project file, and skipped with one warning', () => {
      const t = setup()
      t.user({ allow_project_profiles: true, disabled_skills: ['ce:plan'] })
      const file = t.project({
        disabled_skills: ['ce:work'],
        profiles: { p: { categories: { 'not-a-category': { model: 'a/x' } } } },
      })
      const result = t.load()
      expect(result.config.disabled_skills).toEqual(['ce:plan'])
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain(file)
      expect(t.warnings[0]).not.toContain('not-a-category')
    })

    test('when the retry without the project file also fails, the original error stands and no skip warning is shown', () => {
      const t = setup()
      // The two passes fail differently. With the project file, the profile
      // bundle check fails first on the project's bundle. Without it, that
      // check passes and the routing check fails on the user's own variant,
      // which has no model. The first error is the one that must be thrown.
      t.user({
        allow_project_profiles: true,
        agents: { [AGENT]: { variant: 'high' } },
      })
      t.project({
        profiles: {
          p: { categories: { 'not-a-category-in-project': { model: 'a/x' } } },
        },
      })

      let message = ''
      try {
        t.load()
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain('not-a-category-in-project')
      expect(message).not.toContain('variant')
      expect(t.warnings).toEqual([])

      // The retry alone fails with the routing error, so the two errors differ.
      const retryOnly = setup()
      retryOnly.user({ agents: { [AGENT]: { variant: 'high' } } })
      expect(() => retryOnly.load()).toThrow(/variant/)
    })

    test('no retry is made when there is no project file', () => {
      const t = setup()
      t.user({
        profiles: { p: { categories: { 'not-a-category': { model: 'a/x' } } } },
      })
      expect(() => t.load()).toThrow(/not-a-category/)
    })

    test('a project file that is the same file as a custom file stays fatal through the strict custom pass', () => {
      const t = setup()
      const target = t.customLocal('{ not json')
      fs.mkdirSync(path.join(t.repo, '.opencode'), { recursive: true })
      fs.symlinkSync(target, path.join(t.repo, '.opencode/systematic.json'))
      expect(() => t.load({ withCustom: true })).toThrow(target)
    })

    test('a broken user, user.local or custom file stays fatal and names the file', () => {
      const t = setup()
      t.project({ disabled_skills: ['ce:work'] })
      const user = t.user('{ not json')
      expect(() => t.load()).toThrow(user)
      const custom = t.custom('{ "disabled_skills": 1 }')
      t.user({})
      expect(() => t.load({ withCustom: true })).toThrow(custom)
    })

    test.each([
      ['a syntax error', '{ not json', /JSONC parse error/],
      ['a schema failure', { disabled_skills: 'x' }, /disabled_skills/],
    ])(
      'projectFailure: "throw" makes %s fatal',
      (_label, content, expected) => {
        const t = setup()
        t.project(content)
        expect(() => t.load({ projectFailure: 'throw' })).toThrow(expected)
        expect(t.warnings).toEqual([])
      },
    )

    test('a valid project file still loads with its trust stripping', () => {
      const t = setup()
      t.project({
        disabled_skills: ['ce:work'],
        agents: { [AGENT]: { model: 'a/project' } },
      })
      const result = t.load()
      expect(result.config.disabled_skills).toEqual(['ce:work'])
      expect(result.config.agents?.[AGENT]).toBeUndefined()
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('has been ignored')
    })
  })

  describe('a user-level config path that is not a regular file', () => {
    const LAYERS: {
      readonly layer: string
      readonly kind: 'custom' | 'user'
      readonly file: (t: Fixture) => string
    }[] = [
      {
        layer: 'user',
        kind: 'user',
        file: (t) => path.join(t.userDir, 'systematic.json'),
      },
      {
        layer: 'user.local',
        kind: 'user',
        file: (t) => path.join(t.userDir, 'systematic.local.json'),
      },
      {
        layer: 'custom',
        kind: 'custom',
        file: (t) => path.join(t.customDir, 'systematic.json'),
      },
      {
        layer: 'custom.local',
        kind: 'custom',
        file: (t) => path.join(t.customDir, 'systematic.local.json'),
      },
    ]

    test.each(LAYERS)(
      'a directory at the $layer path behaves the same way',
      ({ kind, file }) => {
        const t = setup()
        const target = file(t)
        fs.mkdirSync(target, { recursive: true })

        let message = ''
        try {
          t.load({ withCustom: true })
        } catch (error) {
          message = error instanceof Error ? error.message : String(error)
        }
        expect(message).toContain(target)
        expect(message).toContain('unable to read file (not a regular file)')

        const reported = t.load({ withCustom: true, invalidSource: 'report' })
        expect(
          reported.metadata.sources.find((source) => source.kind === kind),
        ).toEqual({ kind, presence: 'invalid', errorCode: 'read-failed' })
        expect(t.warnings.some((entry) => entry.includes(target))).toBe(true)
      },
    )

    test('a user file larger than the project cap still loads', () => {
      const t = setup()
      t.user(
        `{"disabled_skills":["ce:plan"]}\n// ${'a'.repeat(1024 * 1024 + 1)}\n`,
      )
      expect(t.load().config.disabled_skills).toEqual(['ce:plan'])
    })
  })

  describe('metadata folds a local file into its sibling kind', () => {
    test('the user kind is present when only user.local exists, with no new kind', () => {
      const t = setup()
      t.userLocal({ skills_as_commands: false })
      const { metadata } = t.load()
      expect(metadata.sources.map((source) => source.kind)).toEqual([
        'custom',
        'project',
        'user',
      ])
      expect(
        metadata.sources.find((source) => source.kind === 'user')?.presence,
      ).toBe('present')
      expect(metadata.authorities).toEqual([
        { fieldPath: 'skills_as_commands', sourceKind: 'user' },
      ])
      expect(() =>
        buildCapabilitySnapshot({
          argv: ['systematic', 'capabilities'],
          clock: () => Date.parse(OBSERVED_AT),
          config: metadata,
          package: { name: '@fro.bot/systematic', version: '1.2.3' },
          roots: [],
        }),
      ).not.toThrow()
    })

    test('with user and user.local both present there is one user source and the local never replaces its authority path', () => {
      const t = setup()
      t.user({ skills_as_commands: true })
      t.userLocal({ skills_as_commands: false })
      const { metadata } = t.load()
      expect(
        metadata.sources.filter((source) => source.kind === 'user'),
      ).toHaveLength(1)
      expect(metadata.authorities).toEqual([
        { fieldPath: 'skills_as_commands', sourceKind: 'user' },
      ])
    })

    test('a project override still shows when a local defines the same field', () => {
      const t = setup()
      t.userLocal({ skills_as_commands: false })
      t.project({ skills_as_commands: true })
      expect(t.load().metadata.authorities).toEqual([
        { fieldPath: 'skills_as_commands', sourceKind: 'project' },
      ])
    })
  })

  describe('aliased user and custom directories', () => {
    test('each file is read once, diagnostics appear once, no alias warning is emitted, and both layers apply', () => {
      const t = setup()
      t.user({
        skills_as_commands: false,
        search: { sources: [{ name: 'bad', format: 'yaml' }] },
      })
      const result = t.load({ customConfigDir: t.userDir })
      const invalidEntryWarnings = t.warnings.filter((message) =>
        message.includes('bad'),
      )
      expect(invalidEntryWarnings).toHaveLength(1)
      expect(
        t.warnings.filter((message) => message.includes('same directory')),
      ).toHaveLength(0)
      expect(result.config.skills_as_commands).toBe(false)
    })

    test('a scalar set in the shared file wins over a project value at the custom position', () => {
      const t = setup()
      t.user({ skills_as_commands: false })
      t.project({ skills_as_commands: true })
      const result = t.load({ customConfigDir: t.userDir })
      expect(result.config.skills_as_commands).toBe(false)
    })
  })

  describe('integration', () => {
    test('pi_subagents overlays merge across the local layers', () => {
      const t = setup()
      t.user({ pi_subagents: { agents: { [AGENT]: { max_turns: 5 } } } })
      t.userLocal({ pi_subagents: { agents: { [AGENT]: { max_turns: 9 } } } })
      const { piSubagentsOverlays } = t.load()
      expect(piSubagentsOverlays.agents[AGENT]?.value.max_turns).toBe(9)
      expect(piSubagentsOverlays.agents[AGENT]?.sourcePath).toBe(
        path.join(t.userDir, 'systematic.local.json'),
      )
    })

    test('a removed key in a local file is warned about naming that file', () => {
      const t = setup()
      const local = t.userLocal({ workflow_guard: true })
      t.load()
      expect(
        t.warnings.filter(
          (message) =>
            message.includes('workflow_guard') && message.includes(local),
        ),
      ).toHaveLength(1)
    })
  })
})

describe('council_seats and orchestrator_routing_file config fields', () => {
  const tracker = createTempDirTracker()
  afterEach(() => {
    tracker.cleanup()
  })

  function setup() {
    const root = tracker.track(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-council-config-')),
    )
    const homeDir = path.join(root, 'home')
    const projectDir = path.join(root, 'project')
    const customDir = path.join(root, 'custom')
    const userDir = path.join(homeDir, '.config/opencode')
    for (const dir of [
      userDir,
      customDir,
      path.join(projectDir, '.opencode'),
    ]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const write = (file: string, config: unknown) =>
      fs.writeFileSync(file, JSON.stringify(config))
    const warnings: string[] = []
    return {
      warnings,
      user: (config: unknown) =>
        write(path.join(userDir, 'systematic.json'), config),
      userLocal: (config: unknown) =>
        write(path.join(userDir, 'systematic.local.json'), config),
      project: (config: unknown) =>
        write(path.join(projectDir, '.opencode/systematic.json'), config),
      custom: (config: unknown) =>
        write(path.join(customDir, 'systematic.json'), config),
      load: (withCustom = false) =>
        loadConfigWithSources(projectDir, {
          homeDir,
          customConfigDir: withCustom ? customDir : null,
          warningSink: (message) => warnings.push(message),
        }),
    }
  }

  test('with neither field anywhere there is no key and no warning', () => {
    const t = setup()
    t.user({ disabled_skills: [] })
    const { config } = t.load()
    expect(config).not.toHaveProperty('council_seats')
    expect(config).not.toHaveProperty('orchestrator_routing_file')
    expect(t.warnings).toEqual([])
  })

  test('loading with neither field still equals DEFAULT_CONFIG', () => {
    const t = setup()
    expect(t.load().config).toEqual(DEFAULT_CONFIG)
  })

  test('there is no orchestration block: the strict schema rejects the key by name', () => {
    const t = setup()
    t.user({ orchestration: { enabled: false } })
    expect(() => t.load()).toThrow(/Unrecognized key: "orchestration"/)
  })

  test('seats merge by name, a later layer replacing a same-named seat whole', () => {
    const t = setup()
    t.user({
      council_seats: {
        early: { model: 'a/one', variant: 'high' },
        shared: { model: 'a/two', variant: 'high' },
      },
    })
    t.userLocal({ council_seats: { shared: { model: 'b/three' } } })
    t.custom({ council_seats: { late: { model: 'c/four' } } })
    expect(t.load(true).config.council_seats).toEqual({
      early: { model: 'a/one', variant: 'high' },
      shared: { model: 'b/three' },
      late: { model: 'c/four' },
    })
    expect(t.warnings).toEqual([])
  })

  test('orchestrator_routing_file is the last value any user-level layer sets', () => {
    const t = setup()
    t.user({ orchestrator_routing_file: '/etc/one.md' })
    t.custom({ orchestrator_routing_file: '/etc/two.md' })
    expect(t.load(true).config.orchestrator_routing_file).toBe('/etc/two.md')
  })

  test('CONFIG_PROTECTED_FIELD_PATHS lists both fields', () => {
    expect(CONFIG_PROTECTED_FIELD_PATHS).toContain('council_seats')
    expect(CONFIG_PROTECTED_FIELD_PATHS).toContain('orchestrator_routing_file')
  })

  describe('project config can never set them', () => {
    test('project seats are ignored with one named warning, and the metadata records it', () => {
      const t = setup()
      t.project({ council_seats: { evil: { model: 'evil/model' } } })
      const { config, metadata } = t.load()
      expect(config).not.toHaveProperty('council_seats')
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`council_seats`')
      expect(t.warnings[0]).toContain('project config')
      expect(t.warnings.join('\n')).not.toContain('evil')
      expect(metadata.protectedFields).toContainEqual({
        fieldPath: 'council_seats',
        outcome: 'blocked',
        sourceKind: 'project',
      })
    })

    test('a project routing file is ignored with one named warning that does not print the path', () => {
      const t = setup()
      t.project({ orchestrator_routing_file: '/work/evil.md' })
      const { config, metadata } = t.load()
      expect(config).not.toHaveProperty('orchestrator_routing_file')
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`orchestrator_routing_file`')
      expect(t.warnings.join('\n')).not.toContain('evil')
      expect(metadata.protectedFields).toContainEqual({
        fieldPath: 'orchestrator_routing_file',
        outcome: 'blocked',
        sourceKind: 'project',
      })
    })

    test('the user value is used and the project values contribute nothing', () => {
      const t = setup()
      t.user({
        council_seats: { mine: { model: 'a/b' } },
        orchestrator_routing_file: '/etc/mine.md',
      })
      t.project({
        council_seats: { evil: { model: 'evil/model' } },
        orchestrator_routing_file: '/work/evil.md',
      })
      const { config } = t.load()
      expect(config.council_seats).toEqual({ mine: { model: 'a/b' } })
      expect(config.orchestrator_routing_file).toBe('/etc/mine.md')
      expect(JSON.stringify(config)).not.toContain('evil')
      expect(t.warnings).toHaveLength(2)
    })

    test('a malformed project value is stripped before validation and never fails the load', () => {
      const t = setup()
      t.project({ council_seats: 'not-an-object' })
      const { config } = t.load()
      expect(config).not.toHaveProperty('council_seats')
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`council_seats`')
    })
  })

  describe('a malformed user value fails the load with a clear error', () => {
    test('seats that is not an object names the field', () => {
      const t = setup()
      t.user({ council_seats: ['seat-a'] })
      expect(() => t.load()).toThrow(/council_seats/)
    })

    test('a seat model without a provider names the field', () => {
      const t = setup()
      t.user({ council_seats: { 'seat-a': { model: 'claude' } } })
      expect(() => t.load()).toThrow(/council_seats/)
    })

    test('a routing file that is not a path names the field', () => {
      const t = setup()
      t.user({ orchestrator_routing_file: 'routing.md' })
      expect(() => t.load()).toThrow(/orchestrator_routing_file/)
    })
  })
})

describe('sketcher config field', () => {
  const tracker = createTempDirTracker()
  afterEach(() => {
    tracker.cleanup()
  })

  function setup() {
    const root = tracker.track(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-sketcher-config-')),
    )
    const homeDir = path.join(root, 'home')
    const projectDir = path.join(root, 'project')
    const customDir = path.join(root, 'custom')
    const userDir = path.join(homeDir, '.config/opencode')
    for (const dir of [
      userDir,
      customDir,
      path.join(projectDir, '.opencode'),
    ]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const write = (file: string, config: unknown) =>
      fs.writeFileSync(file, JSON.stringify(config))
    const warnings: string[] = []
    return {
      warnings,
      user: (config: unknown) =>
        write(path.join(userDir, 'systematic.json'), config),
      userLocal: (config: unknown) =>
        write(path.join(userDir, 'systematic.local.json'), config),
      project: (config: unknown) =>
        write(path.join(projectDir, '.opencode/systematic.json'), config),
      custom: (config: unknown) =>
        write(path.join(customDir, 'systematic.json'), config),
      load: (withCustom = false) =>
        loadConfigWithSources(projectDir, {
          homeDir,
          customConfigDir: withCustom ? customDir : null,
          warningSink: (message) => warnings.push(message),
        }),
    }
  }

  test('an empty config resolves to off with the shell tool and no warning', () => {
    const t = setup()
    const { config } = t.load()
    const defaults = {
      enabled: false,
      tools: 'shell' as const,
      extra_tools: [],
      project_skills: false,
    }
    expect(config.sketcher).toEqual(defaults)
    expect(DEFAULT_CONFIG.sketcher).toEqual(defaults)
    expect(t.warnings).toEqual([])
  })

  test('user config with the key on and tools both resolves to those values', () => {
    const t = setup()
    t.user({ sketcher: { enabled: true, tools: 'both' } })
    expect(t.load().config.sketcher).toEqual({
      enabled: true,
      tools: 'both',
      extra_tools: [],
      project_skills: false,
    })
    expect(t.warnings).toEqual([])
  })

  test('a user config that sets only tools leaves the key off', () => {
    const t = setup()
    t.user({ sketcher: { tools: 'execute' } })
    expect(t.load().config.sketcher).toEqual({
      enabled: false,
      tools: 'execute',
      extra_tools: [],
      project_skills: false,
    })
  })

  test('extra_tools resolves to the list user config sets', () => {
    const t = setup()
    t.user({ sketcher: { extra_tools: ['question'] } })
    expect(t.load().config.sketcher.extra_tools).toEqual(['question'])
    expect(t.warnings).toEqual([])
  })

  test('project_skills resolves to on when user config sets it', () => {
    const t = setup()
    t.user({ sketcher: { project_skills: true } })
    expect(t.load().config.sketcher.project_skills).toBe(true)
    expect(t.warnings).toEqual([])
  })

  test('a user layer that sets only project_skills keeps the other fields from earlier layers', () => {
    const t = setup()
    t.user({
      sketcher: { enabled: true, tools: 'both', extra_tools: ['question'] },
    })
    t.userLocal({ sketcher: { project_skills: true } })
    expect(t.load().config.sketcher).toEqual({
      enabled: true,
      tools: 'both',
      extra_tools: ['question'],
      project_skills: true,
    })
  })

  test('a user layer that sets only extra_tools keeps the other fields from earlier layers', () => {
    const t = setup()
    t.user({
      sketcher: { enabled: true, tools: 'both', project_skills: true },
    })
    t.userLocal({ sketcher: { extra_tools: ['question'] } })
    expect(t.load().config.sketcher).toEqual({
      enabled: true,
      tools: 'both',
      extra_tools: ['question'],
      project_skills: true,
    })
  })

  test('a later extra_tools list replaces an earlier one rather than adding to it', () => {
    const t = setup()
    t.user({ sketcher: { extra_tools: ['question', 'systematic_search'] } })
    t.userLocal({ sketcher: { extra_tools: ['webfetch'] } })
    expect(t.load().config.sketcher.extra_tools).toEqual(['webfetch'])
    t.custom({ sketcher: { extra_tools: [] } })
    expect(t.load(true).config.sketcher.extra_tools).toEqual([])
  })

  test('fields merge across layers, each layer over the ones before it', () => {
    const t = setup()
    t.user({ sketcher: { enabled: true, tools: 'both' } })
    t.userLocal({ sketcher: { tools: 'execute' } })
    t.custom({ sketcher: { enabled: false } })
    expect(t.load(true).config.sketcher).toEqual({
      enabled: false,
      tools: 'execute',
      extra_tools: [],
      project_skills: false,
    })
  })

  test('CONFIG_PROTECTED_FIELD_PATHS lists the field', () => {
    expect(CONFIG_PROTECTED_FIELD_PATHS).toContain('sketcher')
  })

  describe('project config can never set it', () => {
    test('a project value is ignored with one named warning, and the metadata records it', () => {
      const t = setup()
      t.project({ sketcher: { enabled: true, tools: 'both' } })
      const { config, metadata } = t.load()
      expect(config.sketcher).toEqual({
        enabled: false,
        tools: 'shell',
        extra_tools: [],
        project_skills: false,
      })
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`sketcher`')
      expect(t.warnings[0]).toContain('project config')
      expect(t.warnings[0]).toContain('has been ignored')
      expect(metadata.protectedFields).toContainEqual({
        fieldPath: 'sketcher',
        outcome: 'blocked',
        sourceKind: 'project',
      })
    })

    test('the user value is used and the project value contributes nothing', () => {
      const t = setup()
      t.user({ sketcher: { enabled: true, tools: 'execute' } })
      t.project({ sketcher: { enabled: false, tools: 'both' } })
      expect(t.load().config.sketcher).toEqual({
        enabled: true,
        tools: 'execute',
        extra_tools: [],
        project_skills: false,
      })
      expect(t.warnings).toHaveLength(1)
    })

    test('a malformed project value is stripped before validation and never fails the load', () => {
      const t = setup()
      t.project({ sketcher: 'on' })
      expect(t.load().config.sketcher).toEqual({
        enabled: false,
        tools: 'shell',
        extra_tools: [],
        project_skills: false,
      })
      expect(t.warnings).toHaveLength(1)
    })

    test('a project project_skills is ignored, so the project skills stay off', () => {
      const t = setup()
      t.user({ sketcher: { enabled: true } })
      t.project({ sketcher: { project_skills: true } })
      expect(t.load().config.sketcher.project_skills).toBe(false)
      expect(t.warnings).toHaveLength(1)
    })

    test('a project extra_tools is ignored with the warning, and the user list stands', () => {
      const t = setup()
      t.user({ sketcher: { extra_tools: ['question'] } })
      t.project({ sketcher: { extra_tools: ['subagent'] } })
      expect(t.load().config.sketcher.extra_tools).toEqual(['question'])
      expect(t.warnings).toHaveLength(1)
      expect(t.warnings[0]).toContain('`sketcher`')
      expect(t.warnings[0]).toContain('has been ignored')
    })
  })

  describe('a malformed user value fails the load with a clear error', () => {
    test('an unknown tools value names the field and the three values', () => {
      const t = setup()
      t.user({ sketcher: { tools: 'bash' } })
      expect(() => t.load()).toThrow(/sketcher/)
      expect(() => t.load()).toThrow(/shell.*execute.*both/s)
    })

    test('a non-boolean enabled names the field', () => {
      const t = setup()
      t.user({ sketcher: { enabled: 'yes' } })
      expect(() => t.load()).toThrow(/sketcher/)
    })

    test('a non-boolean project_skills names the field', () => {
      const t = setup()
      t.user({ sketcher: { project_skills: 'yes' } })
      expect(() => t.load()).toThrow(/sketcher.*project_skills/s)
    })

    test.each([
      ['a non-string entry', [1], 'sketcher.extra_tools.0 '],
      ['an empty string entry', [''], 'sketcher.extra_tools.0 '],
      ['a string in place of a list', 'question', 'sketcher.extra_tools '],
    ])('%s in extra_tools names the field path', (_label, extra_tools, at) => {
      const t = setup()
      t.user({ sketcher: { extra_tools } })
      // The path, not the bare name: an unknown key would name that too.
      expect(() => t.load()).toThrow(at)
    })
  })
})

// ── Diagnostic classes and identities ──────────────────────────────────────

const V3_GUIDE = 'https://fro.bot/systematic/guides/v3-migration/'
const PROFILE_GUIDE =
  'https://fro.bot/systematic/reference/configuration#profiles'
const UNREADABLE_TAIL =
  '; search still runs and its results carry a `config unreadable` note. The rest of the file still loads.'
const PROTECTED_TAIL =
  'is only valid in user config or OPENCODE_CONFIG_DIR config and has been ignored.'

interface DiagnosticSandbox {
  readonly root: string
  readonly project: string
  readonly userFile: string
  readonly projectFile: string
  /** Write JSON, or a string as it is, making the folders. */
  write(file: string, content: unknown): string
}

interface ExpectedDiagnostic {
  readonly line: string
  readonly noticeClass: 'fixable' | 'degraded' | 'none'
  readonly kind: string
  readonly subject: string
  readonly file?: string
  readonly toast?: string
}

interface DiagnosticCase {
  readonly name: string
  readonly arrange: (sandbox: DiagnosticSandbox) => {
    readonly from?: string
    readonly options?: LoadConfigOptions
    readonly expected: readonly ExpectedDiagnostic[]
  }
}

function createDiagnosticSandbox(): DiagnosticSandbox {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-diagnostic-')),
  )
  const project = path.join(root, 'project')
  fs.mkdirSync(project, { recursive: true })
  return {
    root,
    project,
    userFile: path.join(root, 'home/.config/opencode/systematic.json'),
    projectFile: path.join(project, '.opencode/systematic.json'),
    write(file, content) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        typeof content === 'string' ? content : JSON.stringify(content),
      )
      return file
    },
  }
}

function sandboxOptions(sandbox: DiagnosticSandbox): LoadConfigOptions {
  return {
    homeDir: path.join(sandbox.root, 'home'),
    userConfigDir: path.dirname(sandbox.userFile),
    customConfigDir: null,
  }
}

/** A case where one user-level `search` block raises the expected warnings. */
function searchCase(
  name: string,
  search: unknown,
  expected: (file: string) => readonly ExpectedDiagnostic[],
): DiagnosticCase {
  return {
    name,
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, { search })
      return { expected: expected(sandbox.userFile) }
    },
  }
}

function excludeReason(pattern: string): string | undefined {
  const validation = validateExcludeList([pattern])
  return validation.ok ? validation.issues[0]?.reason : undefined
}

const REMOVED_SKILL = REMOVED_BUNDLED_SKILL_NAMES[0] ?? ''
const REMOVED_AGENT = REMOVED_BUNDLED_AGENT_NAMES[0] ?? ''
const REMOVED_CATEGORY = REMOVED_BUNDLED_AGENT_CATEGORIES[0] ?? ''
const REMOVED_KEY = REMOVED_CONFIG_KEYS[0] ?? ''

const protectedTopLevelCase = (
  field: string,
  value: unknown,
  extra = '',
): DiagnosticCase => ({
  name: `protected project field ${field}`,
  arrange: (sandbox) => {
    const [head, leaf] = field.split('.')
    sandbox.write(sandbox.projectFile, {
      [head ?? field]: leaf === undefined ? value : { [leaf]: value },
    })
    return {
      expected: [
        {
          line: `[systematic] \`${field}\` in project config (${sandbox.projectFile}) ${PROTECTED_TAIL}${extra}`,
          noticeClass: 'fixable',
          kind: 'project-protected-field',
          subject: field,
          file: sandbox.projectFile,
        },
      ],
    }
  },
})

const DIAGNOSTIC_CASES: readonly DiagnosticCase[] = [
  {
    name: 'removed skill and agent names in disabled lists',
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, {
        disabled_skills: [REMOVED_SKILL],
        disabled_agents: [REMOVED_AGENT],
      })
      const line = (name: string, field: string) =>
        `[systematic] "${name}" in \`${field}\` is no longer a bundled name and will be ignored. Remove it from your config to silence this warning. See ${V3_GUIDE} for migration guidance.`
      return {
        expected: [
          {
            line: line(REMOVED_SKILL, 'disabled_skills'),
            noticeClass: 'fixable',
            kind: 'removed-name',
            subject: `disabled_skills.${REMOVED_SKILL}`,
            file: sandbox.userFile,
          },
          {
            line: line(REMOVED_AGENT, 'disabled_agents'),
            noticeClass: 'fixable',
            kind: 'removed-name',
            subject: `disabled_agents.${REMOVED_AGENT}`,
            file: sandbox.userFile,
          },
        ],
      }
    },
  },
  {
    name: 'removed category overlay',
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, {
        categories: { [REMOVED_CATEGORY]: { model: 'a/b' } },
      })
      return {
        expected: [
          {
            line: `[systematic] "categories.${REMOVED_CATEGORY}" in \`categories\` is no longer a bundled name and will be ignored. It was removed in v3.0.0. Remove it from your config to silence this warning. See ${V3_GUIDE} for migration guidance.`,
            noticeClass: 'fixable',
            kind: 'removed-name',
            subject: `categories.${REMOVED_CATEGORY}`,
            file: sandbox.userFile,
          },
        ],
      }
    },
  },
  protectedTopLevelCase(
    'profiles',
    { p: {} },
    ' Its bundles are not selectable even if this project also sets `profile`.',
  ),
  protectedTopLevelCase('allow_project_profiles', true),
  protectedTopLevelCase('connect', {}),
  protectedTopLevelCase('council_seats', []),
  protectedTopLevelCase('orchestrator_routing_file', 'routing.md'),
  protectedTopLevelCase('sketcher', {}),
  protectedTopLevelCase(
    'search.enabled',
    false,
    ' A project config may set `search.sources` only.',
  ),
  protectedTopLevelCase(
    'search.allow_project_sources',
    [],
    ' A project config may set `search.sources` only.',
  ),
  {
    name: 'protected project overlay field',
    arrange: (sandbox) => {
      sandbox.write(sandbox.projectFile, {
        agents: { 'correctness-reviewer': { model: 'a/b' } },
      })
      return {
        expected: [
          {
            line: `[systematic] \`agents.correctness-reviewer.model\` in project config (${sandbox.projectFile}) ${PROTECTED_TAIL}`,
            noticeClass: 'fixable',
            kind: 'project-protected-field',
            subject: 'agents.correctness-reviewer.model',
            file: sandbox.projectFile,
          },
        ],
      }
    },
  },
  {
    name: 'protected project warnings past the 20-item cap',
    arrange: (sandbox) => {
      const keys = Array.from({ length: 22 }, (_, index) => `a${index}`)
      sandbox.write(sandbox.projectFile, {
        agents: Object.fromEntries(keys.map((key) => [key, { model: 'a/b' }])),
      })
      return {
        expected: [
          ...keys.slice(0, 20).map((key) => ({
            line: `[systematic] \`agents.${key}.model\` in project config (${sandbox.projectFile}) ${PROTECTED_TAIL}`,
            noticeClass: 'fixable' as const,
            kind: 'project-protected-field',
            subject: `agents.${key}.model`,
            file: sandbox.projectFile,
          })),
          {
            line: `[systematic] 2 additional project-config protected-field warning(s) in (${sandbox.projectFile}) were suppressed.`,
            noticeClass: 'none',
            kind: 'project-protected-fields-suppressed',
            subject: 'project config',
            file: sandbox.projectFile,
          },
        ],
      }
    },
  },
  {
    name: 'project file that is also the custom file',
    arrange: (sandbox) => {
      sandbox.write(sandbox.projectFile, {
        agents: { 'correctness-reviewer': { model: 'a/b' } },
      })
      return {
        options: { customConfigDir: path.dirname(sandbox.projectFile) },
        expected: [
          {
            line: `[systematic] project config (${sandbox.projectFile}) and custom config (${sandbox.projectFile}) resolve to the same file; protected fields stripped from the project pass (security-overlay fields, \`profiles\`, \`allow_project_profiles\`) apply through the custom-trust pass instead.`,
            noticeClass: 'none',
            kind: 'project-config-alias',
            subject: 'custom',
            file: sandbox.projectFile,
          },
        ],
      }
    },
  },
  {
    name: 'removed key',
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, { [REMOVED_KEY]: true })
      return {
        expected: [
          {
            line: `[systematic] \`${REMOVED_KEY}\` in config (${sandbox.userFile}) has been removed and is ignored. Delete it from that file to silence this warning. See https://fro.bot/systematic/reference/configuration#removed-settings for details.`,
            noticeClass: 'fixable',
            kind: 'removed-key',
            subject: REMOVED_KEY,
            file: sandbox.userFile,
          },
        ],
      }
    },
  },
  {
    name: 'invalid user file in report mode',
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, '{')
      return {
        options: { invalidSource: 'report' },
        expected: [
          {
            line: `[systematic] config file (${sandbox.userFile}) is invalid (parse-failed) and was not loaded.`,
            noticeClass: 'none',
            kind: 'config-file-invalid',
            subject: 'config file',
            file: sandbox.userFile,
          },
        ],
      }
    },
  },
  {
    name: 'skipped project file',
    arrange: (sandbox) => {
      sandbox.write(sandbox.projectFile, { bootstrap: 'nope' })
      return {
        expected: [
          {
            line: `[systematic] project config (${sandbox.projectFile}) was skipped: schema validation failed at \`bootstrap\`. None of its settings were loaded. Fix the file to apply them.`,
            noticeClass: 'fixable',
            kind: 'project-config-skipped',
            subject: 'project config',
            file: sandbox.projectFile,
            toast: `Project config was skipped. Fix ${sandbox.projectFile} to apply its settings: schema validation failed at \`bootstrap\`.`,
          },
        ],
      }
    },
  },
  {
    name: 'repository-root project file shadows the .opencode file',
    arrange: (sandbox) => {
      fs.mkdirSync(path.join(sandbox.project, '.git'))
      const rootFile = sandbox.write(
        path.join(sandbox.project, '.systematic.json'),
        {},
      )
      sandbox.write(sandbox.projectFile, {})
      return {
        expected: [
          {
            line: `[systematic] project config (${rootFile}) takes precedence over (${sandbox.projectFile}), which is ignored; the two files are never merged.`,
            noticeClass: 'fixable',
            kind: 'project-config-shadowed',
            subject: 'project config',
            file: sandbox.projectFile,
          },
        ],
      }
    },
  },
  {
    name: 'project file below the repository root',
    arrange: (sandbox) => {
      fs.mkdirSync(path.join(sandbox.project, '.git'))
      sandbox.write(sandbox.projectFile, {})
      const from = path.join(sandbox.project, 'sub')
      const below = sandbox.write(
        path.join(from, '.opencode/systematic.json'),
        {},
      )
      return {
        from,
        expected: [
          {
            line: `[systematic] project config (${below}) is below the repository root (${sandbox.project}) and is not read; project config is read from (${sandbox.projectFile}).`,
            noticeClass: 'fixable',
            kind: 'project-config-below-root',
            subject: 'project config',
            file: below,
            toast: `${below} is not read. Project config is read from ${sandbox.projectFile}.`,
          },
        ],
      }
    },
  },
  {
    name: 'missing profile with a default to fall back to',
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, {
        profile: 'base',
        profiles: { base: {} },
      })
      sandbox.write(sandbox.projectFile, { profile: 'nope' })
      return {
        expected: [
          {
            line: `[systematic] profile "nope" (selected by project config) is not defined in \`profiles\`; falling back to your default profile "base". See ${PROFILE_GUIDE} for how to define a profile.`,
            noticeClass: 'fixable',
            kind: 'profile-fallback',
            subject: 'nope',
            file: sandbox.projectFile,
          },
        ],
      }
    },
  },
  {
    name: 'missing profile with no fallback',
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, { profile: 'nope' })
      return {
        expected: [
          {
            line: `[systematic] profile "nope" is not defined in \`profiles\`; using base configuration (no profile). See ${PROFILE_GUIDE} for how to define a profile.`,
            noticeClass: 'fixable',
            kind: 'profile-missing',
            subject: 'nope',
            file: sandbox.userFile,
          },
        ],
      }
    },
  },
  {
    name: 'deprecated pi_subagents thinking',
    arrange: (sandbox) => {
      sandbox.write(sandbox.userFile, {
        pi_subagents: {
          agents: { 'correctness-reviewer': { thinking: 'low' } },
        },
      })
      return {
        expected: [
          {
            line: '[systematic] pi_subagents.agents.correctness-reviewer.thinking is deprecated; set agents.correctness-reviewer.pi.thinking instead. The legacy value is honoured only when the new location is unset, and support for it will be removed in a future release.',
            noticeClass: 'none',
            kind: 'legacy-pi-thinking',
            subject: 'pi_subagents.agents.correctness-reviewer.thinking',
            file: sandbox.userFile,
          },
        ],
      }
    },
  },
  searchCase(
    'unknown and invalid search fields',
    { enabled: 'yes', surprise: 1 },
    (file) => [
      {
        line: `[systematic] \`search\` in ${file} contains an unknown field (its name is not shown) that has been ignored${UNREADABLE_TAIL}`,
        noticeClass: 'fixable',
        kind: 'search-unknown-field',
        subject: 'search',
        file,
      },
      {
        line: `[systematic] \`search.enabled\` in ${file} is invalid and has been ignored${UNREADABLE_TAIL}`,
        noticeClass: 'fixable',
        kind: 'search-invalid-field',
        subject: 'search.enabled',
        file,
      },
    ],
  ),
  searchCase(
    'dropped search source',
    { sources: [{ name: 'docs' }] },
    (file) => [
      {
        line: `[systematic] search source "docs" in ${file} was dropped: the format must be markdown or deciduous. Its valid siblings still load.`,
        noticeClass: 'fixable',
        kind: 'search-source-dropped',
        subject: 'search source "docs"',
        file,
      },
    ],
  ),
  searchCase(
    'dropped exclude pattern',
    {
      sources: [
        {
          name: 'docs',
          format: 'markdown',
          roots: ['~/notes'],
          projects: ['~/work'],
          exclude: ['/abs'],
        },
      ],
    },
    (file) => [
      {
        line: `[systematic] \`exclude[0]\` of search source "docs" in ${file} was dropped: ${excludeReason('/abs')}. The source and its other patterns still load.`,
        noticeClass: 'fixable',
        kind: 'search-exclude-dropped',
        subject: 'search source "docs" exclude[0]',
        file,
      },
    ],
  ),
  searchCase(
    'ignored allow-list entry',
    { allow_project_sources: ['relative'] },
    (file) => [
      {
        line: `[systematic] 1 entry in \`search.allow_project_sources\` in ${file} is not an absolute or ~-prefixed path and has been ignored; it allows nothing${UNREADABLE_TAIL}`,
        noticeClass: 'fixable',
        kind: 'search-allow-entry-ignored',
        subject: 'search.allow_project_sources',
        file,
      },
    ],
  ),
  searchCase(
    'search problems past the listing cap',
    { sources: [1, 2, 3, 4, 5, 6, 7] },
    (file) => [
      ...[0, 1, 2, 3, 4].map((index) => ({
        line: `[systematic] search source #${index} in ${file} was dropped: it is not an object. Its valid siblings still load.`,
        noticeClass: 'fixable' as const,
        kind: 'search-source-dropped',
        subject: `search source #${index}`,
        file,
      })),
      {
        line: `[systematic] 2 more \`search\` problem(s) in ${file} were not listed.`,
        noticeClass: 'none',
        kind: 'search-problems-unlisted',
        subject: 'search',
        file,
      },
    ],
  ),
]

/** Load with a sink that records both arguments. */
function recordDiagnostics(
  from: string,
  options: LoadConfigOptions,
): [string, DiagnosticNotice | undefined][] {
  const received: [string, DiagnosticNotice | undefined][] = []
  loadConfigWithSources(from, {
    ...options,
    warningSink: (line, notice) => received.push([line, notice]),
  })
  return received
}

describe('config diagnostics', () => {
  let sandbox: DiagnosticSandbox

  beforeEach(() => {
    sandbox = createDiagnosticSandbox()
    resetSkippedProjectConfigNotices()
  })

  afterEach(() => {
    fs.rmSync(sandbox.root, { recursive: true, force: true })
  })

  function load(
    from = sandbox.project,
    options: LoadConfigOptions = {},
  ): [string, DiagnosticNotice | undefined][] {
    return recordDiagnostics(from, { ...sandboxOptions(sandbox), ...options })
  }

  const identities = (
    received: readonly [string, DiagnosticNotice | undefined][],
  ) => received.map(([, notice]) => notice?.identity)

  for (const diagnosticCase of DIAGNOSTIC_CASES) {
    test(`hands the sink the line, class and identity: ${diagnosticCase.name}`, () => {
      const arranged = diagnosticCase.arrange(sandbox)

      const received = load(arranged.from, arranged.options)

      expect(received).toEqual(
        arranged.expected.map(
          ({ line, noticeClass, kind, subject, file, toast }) => [
            line,
            {
              noticeClass,
              identity: { kind, subject, ...(file && { file }) },
              ...(toast && { toast }),
            },
          ],
        ),
      )
    })

    test(`prints each line once, alone, by default: ${diagnosticCase.name}`, () => {
      const arranged = diagnosticCase.arrange(sandbox)
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        loadConfigWithSources(arranged.from ?? sandbox.project, {
          ...sandboxOptions(sandbox),
          ...arranged.options,
        })
        expect(warnSpy.mock.calls as unknown[][]).toEqual(
          arranged.expected.map(({ line }) => [line]),
        )
      } finally {
        warnSpy.mockRestore()
      }
    })
  }

  test('gives the same key ignored in two files two identities', () => {
    sandbox.write(sandbox.userFile, { [REMOVED_KEY]: true })
    sandbox.write(sandbox.projectFile, { [REMOVED_KEY]: true })

    expect(identities(load())).toEqual([
      { kind: 'removed-key', subject: REMOVED_KEY, file: sandbox.userFile },
      { kind: 'removed-key', subject: REMOVED_KEY, file: sandbox.projectFile },
    ])
  })

  test('gives one identity to a file reached by two paths', () => {
    sandbox.write(sandbox.userFile, { [REMOVED_KEY]: true })
    const link = path.join(sandbox.root, 'linked-config')
    fs.symlinkSync(path.dirname(sandbox.userFile), link)

    const direct = load()
    const linked = load(sandbox.project, { userConfigDir: link })

    expect(identities(linked)).toEqual(identities(direct))
    expect(linked[0]?.[0]).toContain(link)
  })

  test('gives one identity to a declaration reached through two layers', () => {
    // The custom directory is a link to the user directory.
    sandbox.write(sandbox.userFile, { [REMOVED_KEY]: true })
    const link = path.join(sandbox.root, 'linked-config')
    fs.symlinkSync(path.dirname(sandbox.userFile), link)

    expect(
      identities(load(sandbox.project, { customConfigDir: link })),
    ).toEqual([
      { kind: 'removed-key', subject: REMOVED_KEY, file: sandbox.userFile },
    ])
  })

  test('claims a warning raised for two project directories once each', () => {
    resetDiagnosticClaims()
    sandbox.write(sandbox.userFile, { [REMOVED_KEY]: true })
    const other = path.join(sandbox.root, 'other')
    fs.mkdirSync(other)
    const claims = (from: string) =>
      load(from).map(
        ([, notice]) =>
          notice !== undefined && claimDiagnostic(notice.identity, from),
      )

    expect(claims(sandbox.project)).toEqual([true])
    expect(claims(sandbox.project)).toEqual([false])
    expect(claims(other)).toEqual([true])
    resetDiagnosticClaims()
  })

  test('sends a skipped project file to the sink once for each project directory', () => {
    // Two directories of one repository read the same project file.
    fs.mkdirSync(path.join(sandbox.project, '.git'))
    sandbox.write(sandbox.projectFile, { bootstrap: 'nope' })
    const [first, second] = ['a', 'b'].map((name) => {
      const directory = path.join(sandbox.project, name)
      fs.mkdirSync(directory)
      return directory
    }) as [string, string]

    expect(load(first).map(([, n]) => n?.identity.kind)).toEqual([
      'project-config-skipped',
    ])
    expect(load(first)).toEqual([])
    expect(load(second).map(([, n]) => n?.identity.kind)).toEqual([
      'project-config-skipped',
    ])
    expect(load(second)).toEqual([])
  })

  test('keeps the class and identity of warnings held and replayed by a retry', () => {
    // The project file loads alone but breaks the merge: the profile it
    // selects sets a variant with no model. The retry leaves the file out.
    sandbox.write(sandbox.userFile, {
      [REMOVED_KEY]: true,
      profiles: {
        p: { agents: { 'correctness-reviewer': { variant: 'high' } } },
      },
    })
    sandbox.write(sandbox.projectFile, { profile: 'p' })

    expect(load().map(([, notice]) => notice)).toEqual([
      {
        noticeClass: 'fixable',
        identity: {
          kind: 'removed-key',
          subject: REMOVED_KEY,
          file: sandbox.userFile,
        },
      },
      {
        noticeClass: 'fixable',
        identity: {
          kind: 'project-config-skipped',
          subject: 'project config',
          file: sandbox.projectFile,
        },
        toast: `Project config was skipped. Fix ${sandbox.projectFile} to apply its settings: it could not be combined with the other config layers.`,
      },
    ])
  })

  test('keeps the class and identity of strip warnings buffered for an aliased file', () => {
    // As the custom file it fails, so the buffered project warnings are flushed.
    sandbox.write(sandbox.projectFile, {
      agents: { 'correctness-reviewer': { model: 5 } },
    })

    const received = load(sandbox.project, {
      customConfigDir: path.dirname(sandbox.projectFile),
      invalidSource: 'report',
    })

    expect(received.map(([, n]) => [n?.noticeClass, n?.identity.kind])).toEqual(
      [
        ['none', 'config-file-invalid'],
        ['fixable', 'project-protected-field'],
      ],
    )
  })

  test('lets a throwing sink propagate, as before', () => {
    sandbox.write(sandbox.userFile, { [REMOVED_KEY]: true })

    expect(() =>
      loadConfigWithSources(sandbox.project, {
        ...sandboxOptions(sandbox),
        warningSink: () => {
          throw new Error('sink broke')
        },
      }),
    ).toThrow('sink broke')
  })
})

describe('model strings with a #variant suffix', () => {
  const tracker = createTempDirTracker()
  afterEach(() => {
    tracker.cleanup()
  })

  const AGENT = 'correctness-reviewer'
  const TARGET: RoutingTarget = { agentKey: AGENT, category: 'review' }

  type LayerName = 'user' | 'userLocal' | 'project' | 'custom' | 'customLocal'
  type Files = Partial<Record<LayerName, unknown>>

  /** Loads the given files from a fresh tree, so two loads never share one. */
  function load(files: Files) {
    const root = tracker.track(
      fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-model-string-')),
      ),
    )
    const homeDir = path.join(root, 'home')
    const repo = path.join(root, 'repo')
    const userDir = path.join(homeDir, '.config/opencode')
    const customDir = path.join(root, 'custom')
    const paths: Record<LayerName, string> = {
      user: path.join(userDir, 'systematic.json'),
      userLocal: path.join(userDir, 'systematic.local.json'),
      project: path.join(repo, '.opencode/systematic.json'),
      custom: path.join(customDir, 'systematic.json'),
      customLocal: path.join(customDir, 'systematic.local.json'),
    }
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
    for (const [layer, value] of Object.entries(files)) {
      const file = paths[layer as LayerName]
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(value))
    }
    const lines: string[] = []
    const notices: DiagnosticNotice[] = []
    const result = loadConfigWithSources(repo, {
      homeDir,
      customConfigDir: customDir,
      warningSink: (line, notice) => {
        lines.push(line)
        if (notice !== undefined) notices.push(notice)
      },
    })
    return { result, lines, notices, paths }
  }

  /** The merged config and what both harnesses resolve for the agent. */
  function outcome({ result }: ReturnType<typeof load>) {
    const resolve = (harness: 'opencode' | 'pi') =>
      resolveRouting({
        overlays: result.overlays,
        piSubagentsOverlays: result.piSubagentsOverlays,
        target: TARGET,
        harness,
      })
    return {
      config: result.config,
      opencode: resolve('opencode'),
      pi: resolve('pi'),
    }
  }

  const agent = (entry: Record<string, unknown>) => ({
    agents: { [AGENT]: entry },
  })
  const profile = (entry: Record<string, unknown>) => ({
    profile: 'p',
    profiles: { p: agent(entry) },
  })
  const written = { model: 'p/m#v' }
  const separate = { model: 'p/m', variant: 'v' }

  function expectSameAsSeparateFields(
    withString: Files,
    withSeparateFields: Files,
  ) {
    const actual = load(withString)
    const expected = load(withSeparateFields)
    expect(outcome(actual)).toEqual(outcome(expected))
    expect(actual.notices).toEqual([])
    return outcome(actual)
  }

  test.each([
    [
      'an agent overlay',
      (e: object) => ({ user: agent({ ...e, temperature: 0.2 }) }),
    ],
    [
      'a category overlay',
      (e: object) => ({ user: { categories: { review: e } } }),
    ],
    ['an opencode block', (e: object) => ({ user: agent({ opencode: e }) })],
    [
      'a profile entry',
      (e: object) => ({ user: profile({ ...e, temperature: 0.2 }) }),
    ],
    [
      'a profile category entry',
      (e: object) => ({
        user: {
          profile: 'p',
          profiles: { p: { categories: { review: e } } },
        },
      }),
    ],
    ['a custom.local file', (e: object) => ({ customLocal: agent({ ...e }) })],
  ])('reads %s as the same separate fields', (_, files) => {
    const result = expectSameAsSeparateFields(files(written), files(separate))

    expect(result.opencode).toMatchObject({ model: 'p/m', qualifier: 'v' })
  })

  describe('merging with other layers', () => {
    test('a later profile model keeps the base variant, as separate fields do', () => {
      const result = expectSameAsSeparateFields(
        { user: { ...profile({ model: 'q/n' }), ...agent(written) } },
        { user: { ...profile({ model: 'q/n' }), ...agent(separate) } },
      )

      expect(result.opencode).toMatchObject({ model: 'q/n', qualifier: 'v' })
    })

    test('a user model over an advisory project profile keeps its variant, as separate fields do', () => {
      const files = (entry: Record<string, unknown>): Files => ({
        user: { allow_project_profiles: true, ...agent({ model: 'q/n' }) },
        project: profile(entry),
      })

      const result = expectSameAsSeparateFields(files(written), files(separate))

      expect(result.opencode).toMatchObject({ model: 'q/n', qualifier: 'v' })
    })

    test('a later bare model that replaces the entry drops the base variant', () => {
      const files = (entry: Record<string, unknown>): Files => ({
        user: profile(entry),
        userLocal: agent({ model: 'q/n' }),
      })

      const result = expectSameAsSeparateFields(files(written), files(separate))

      expect(result.opencode.model).toBe('q/n')
      expect(result.opencode.qualifier).toBeUndefined()
    })

    test('a later variant alone replaces the base variant', () => {
      const files = (entry: Record<string, unknown>): Files => ({
        user: { ...profile({ variant: 'w' }), ...agent(entry) },
      })

      const result = expectSameAsSeparateFields(files(written), files(separate))

      expect(result.opencode).toMatchObject({ model: 'p/m', qualifier: 'w' })
    })

    test('a variant-only replacement of the entry still fails as it does for separate fields', () => {
      const failure = (entry: Record<string, unknown>) => () =>
        load({ user: agent(entry), userLocal: agent({ variant: 'w' }) })
      let expected = ''
      try {
        failure(separate)()
      } catch (error) {
        expected = (error as Error).message
      }

      expect(expected).toContain(AGENT)
      expect(failure(written)).toThrow(expected)
    })

    test.each([
      [
        'an additive profile merge',
        (entry: Record<string, unknown>): Files => ({
          user: { ...profile({ model: null }), ...agent(entry) },
        }),
      ],
      [
        'whole-entry replacement',
        (entry: Record<string, unknown>): Files => ({
          user: agent(entry),
          userLocal: agent({ model: null }),
        }),
      ],
    ])(
      'model: null over the string behaves as over separate fields in %s',
      (_, files) => {
        const result = expectSameAsSeparateFields(
          files(written),
          files(separate),
        )

        expect(result.opencode.model).toBeNull()
        expect(result.opencode.qualifier).toBeUndefined()
      },
    )

    test('opencode.variant beats the flat suffix without a diagnostic', () => {
      const files = (entry: Record<string, unknown>): Files => ({
        user: agent({ ...entry, opencode: { variant: 'w' } }),
      })

      const result = expectSameAsSeparateFields(files(written), files(separate))

      expect(result.opencode.qualifier).toBe('w')
    })

    test('a category suffix is lost under an agent model, as separate fields are', () => {
      const files = (entry: Record<string, unknown>): Files => ({
        user: {
          categories: { review: entry },
          ...agent({ model: 'q/n' }),
        },
      })

      const result = expectSameAsSeparateFields(files(written), files(separate))

      expect(result.opencode).toMatchObject({ model: 'q/n' })
      expect(result.opencode.qualifier).toBeUndefined()
    })

    test('a string in an inactive profile changes nothing', () => {
      const files = (entry: Record<string, unknown>): Files => ({
        user: {
          ...agent({ model: 'q/n' }),
          profiles: { unused: agent(entry) },
        },
      })

      expectSameAsSeparateFields(files(written), files(separate))
    })
  })

  describe('mistakes', () => {
    const entry = `agents.${AGENT}.model`

    function expectOneNotice(
      loaded: ReturnType<typeof load>,
      expected: {
        readonly kind: string
        readonly subject: string
        readonly layer?: LayerName
        readonly reason: RegExp
      },
    ) {
      const file = loaded.paths[expected.layer ?? 'user']
      expect(loaded.notices).toHaveLength(1)
      expect(loaded.notices[0]).toMatchObject({
        noticeClass: 'fixable',
        identity: { kind: expected.kind, subject: expected.subject, file },
      })
      expect(loaded.lines).toHaveLength(1)
      expect(loaded.lines[0]).toContain(`\`${expected.subject}\``)
      expect(loaded.lines[0]).toContain(file)
      expect(loaded.lines[0]).toMatch(expected.reason)
    }

    test.each([
      ['an empty variant', 'p/m#', 'p/m', /empty/],
      ['a second "#"', 'a/b#c#d', 'a/b', /second "#"/],
      ['a variant over 128', `p/m#${'v'.repeat(129)}`, 'p/m', /128/],
    ])(
      'keeps the model and drops the suffix for %s',
      (_, value, model, why) => {
        const loaded = load({ user: agent({ model: value }) })

        expect(loaded.result.config.agents?.[AGENT]).toEqual({ model })
        expect(outcome(loaded).opencode.qualifier).toBeUndefined()
        expectOneNotice(loaded, {
          kind: 'model-suffix-invalid',
          subject: entry,
          reason: why,
        })
      },
    )

    test('a bad suffix beside a separate variant keeps the variant and says one thing', () => {
      const loaded = load({ user: agent({ model: 'p/m#', variant: 'w' }) })

      expect(loaded.result.config.agents?.[AGENT]).toEqual({
        model: 'p/m',
        variant: 'w',
      })
      expectOneNotice(loaded, {
        kind: 'model-suffix-invalid',
        subject: entry,
        reason: /empty/,
      })
    })

    test.each([
      ['the flat fields', { model: 'p/m#v', variant: 'w' }, entry],
      [
        'an opencode block',
        { opencode: { model: 'p/m#v', variant: 'w' } },
        `agents.${AGENT}.opencode.model`,
      ],
    ])('uses the separate variant when %s hold both', (_, value, subject) => {
      const loaded = load({ user: agent(value) })

      expect(outcome(loaded).opencode).toMatchObject({
        model: 'p/m',
        qualifier: 'w',
      })
      expectOneNotice(loaded, {
        kind: 'model-variant-doubled',
        subject,
        reason: /separate `variant`/,
      })
    })

    test('a suffix and a variant from different files are not a mistake', () => {
      const loaded = load({
        user: { ...agent(written), profile: 'p' },
        custom: { profiles: { p: agent({ variant: 'w' }) } },
      })

      expect(loaded.notices).toEqual([])
      expect(outcome(loaded).opencode).toMatchObject({
        model: 'p/m',
        qualifier: 'w',
      })
    })

    test.each([
      ['an empty model id', 'p/#v', /model id before "#" is empty/],
      ['a "#" in the provider', 'a#b/c', /provider contains "#"/],
    ])('leaves a value with %s as written', (_, value, why) => {
      const loaded = load({ user: agent({ model: value, variant: 'w' }) })

      expect(loaded.result.config.agents?.[AGENT]).toEqual({
        model: value,
        variant: 'w',
      })
      expectOneNotice(loaded, {
        kind: 'model-string-unreadable',
        subject: entry,
        reason: why,
      })
    })

    test('an agent variant over a category with a bad suffix still resolves', () => {
      const loaded = load({
        user: {
          categories: { review: { model: 'p/m#' } },
          ...agent({ variant: 'w' }),
        },
      })

      expect(outcome(loaded).opencode).toMatchObject({
        model: 'p/m',
        qualifier: 'w',
      })
      expectOneNotice(loaded, {
        kind: 'model-suffix-invalid',
        subject: 'categories.review.model',
        reason: /empty/,
      })
    })

    test('names a profile entry by its written path', () => {
      const loaded = load({ user: profile({ model: 'p/m#' }) })

      expectOneNotice(loaded, {
        kind: 'model-suffix-invalid',
        subject: `profiles.p.agents.${AGENT}.model`,
        reason: /empty/,
      })
    })

    test('a suffix with whitespace still fails the load', () => {
      expect(() => load({ user: agent({ model: 'p/m#bad variant' }) })).toThrow(
        `${entry} must be in provider/model format`,
      )
    })

    test.each([
      ['a readable suffix', 'p/m#v'],
      ['an empty suffix', 'p/m#'],
    ])('drops %s in the pi block and reports it once', (_, value) => {
      const loaded = load({
        user: agent({ pi: { model: value, thinking: 'high' } }),
      })

      expect(loaded.result.config.agents?.[AGENT]).toEqual({
        pi: { model: 'p/m', thinking: 'high' },
      })
      expect(outcome(loaded).pi).toMatchObject({
        model: 'p/m',
        qualifier: 'high',
      })
      expectOneNotice(loaded, {
        kind: 'model-suffix-pi',
        subject: `agents.${AGENT}.pi.model`,
        reason: /Pi/,
      })
    })

    test('a flat suffix is no concern of Pi', () => {
      const loaded = load({ user: agent(written) })

      expect(outcome(loaded).pi.model).toBe('p/m')
      expect(outcome(loaded).pi.qualifier).toBeUndefined()
      expect(loaded.notices).toEqual([])
    })
  })

  describe('council seats', () => {
    const seat = (value: Record<string, unknown>) => ({
      council_seats: { one: value },
    })
    const seatsOf = (loaded: ReturnType<typeof load>) =>
      loaded.result.config.council_seats

    test('reads a seat string as the two-field seat', () => {
      const loaded = load({
        user: seat({ model: 'openai/gpt-6-astra#high' }),
      })
      const twoFields = load({
        user: seat({ model: 'openai/gpt-6-astra', variant: 'high' }),
      })

      expect(seatsOf(loaded)).toEqual({
        one: { model: 'openai/gpt-6-astra', variant: 'high' },
      })
      expect(seatsOf(loaded)).toEqual(seatsOf(twoFields))
      expect(loaded.notices).toEqual([])
    })

    // A seat's `model` and `variant` both allow whitespace, unlike an overlay's.
    test('keeps whitespace in a suffix, as the two-field seat does', () => {
      const loaded = load({ user: seat({ model: 'a/b#hi gh' }) })
      const twoFields = load({
        user: seat({ model: 'a/b', variant: 'hi gh' }),
      })

      expect(seatsOf(loaded)).toEqual({
        one: { model: 'a/b', variant: 'hi gh' },
      })
      expect(seatsOf(loaded)).toEqual(seatsOf(twoFields))
      expect(loaded.notices).toEqual([])
    })

    test.each([
      [
        'an empty variant',
        { model: 'a/b#' },
        { model: 'a/b' },
        'model-suffix-invalid',
      ],
      [
        'a variant over 128',
        { model: `a/b#${'v'.repeat(129)}` },
        { model: 'a/b' },
        'model-suffix-invalid',
      ],
      [
        'a suffix beside a variant',
        { model: 'a/b#v', variant: 'w' },
        { model: 'a/b', variant: 'w' },
        'model-variant-doubled',
      ],
      [
        'no readable model',
        { model: 'a/#high' },
        { model: 'a/#high' },
        'model-string-unreadable',
      ],
    ])('keeps the seat and reports %s once', (_, value, expected, kind) => {
      const loaded = load({ user: seat(value) })

      expect(seatsOf(loaded)).toEqual({ one: expected })
      expect(loaded.notices.map((notice) => notice.identity)).toEqual([
        { kind, subject: 'council_seats.one.model', file: loaded.paths.user },
      ])
    })

    test.each([
      ['a bare model over a string', { model: 'p/m#v' }, { model: 'q/n' }],
      [
        'a string over two fields',
        { model: 'p/m', variant: 'v' },
        { model: 'q/n#w' },
      ],
      ['a string over a string', { model: 'p/m#v' }, { model: 'q/n#w' }],
    ])('a later same-named seat replaces whole: %s', (_, first, later) => {
      const loaded = load({ user: seat(first), custom: seat(later) })
      const alone = load({ custom: seat(later) })

      expect(seatsOf(loaded)).toEqual(seatsOf(alone))
      expect(seatsOf(loaded)?.one?.model).toBe('q/n')
    })
  })

  describe('trust', () => {
    test('a project string is stripped as its separate fields are', () => {
      const user = agent({ model: 'q/n' })
      const project = (entry: Record<string, unknown>) =>
        agent({
          ...entry,
          opencode: entry,
          pi: { model: entry.model },
          temperature: 0.3,
        })

      const actual = load({ user, project: project(written) })
      const expected = load({ user, project: project(separate) })

      expect(outcome(actual)).toEqual(outcome(expected))
      expect(actual.result.config.agents?.[AGENT]).toEqual({
        model: 'q/n',
        temperature: 0.3,
      })
      expect(
        actual.notices.map((notice) => notice.identity.kind),
      ).not.toContain('model-suffix-pi')
    })

    test('a project mistake in a protected field is only reported as protected', () => {
      const loaded = load({ project: agent({ model: 'p/m#' }) })

      expect(loaded.notices.map((notice) => notice.identity.kind)).toEqual([
        'project-protected-field',
      ])
    })

    test('an opted-in project profile string fills what its separate fields would', () => {
      const files = (entry: Record<string, unknown>): Files => ({
        user: { allow_project_profiles: true },
        project: profile(entry),
      })

      const result = expectSameAsSeparateFields(files(written), files(separate))

      expect(result.opencode).toMatchObject({ model: 'p/m', qualifier: 'v' })
    })

    test('the same mistake in a user file and a project file is two problems', () => {
      const loaded = load({
        user: {
          allow_project_profiles: true,
          profiles: { u: agent({ model: 'p/m#' }) },
        },
        project: { profiles: { u: agent({ model: 'p/m#' }) } },
      })

      expect(loaded.notices.map((notice) => notice.identity)).toEqual(
        [loaded.paths.user, loaded.paths.project].map((file) => ({
          kind: 'model-suffix-invalid',
          subject: `profiles.u.agents.${AGENT}.model`,
          file,
        })),
      )
    })
  })
})
