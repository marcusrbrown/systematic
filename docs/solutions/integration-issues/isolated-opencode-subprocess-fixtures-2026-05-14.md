---
title: Isolate harness subprocess and packaged-runtime fixtures
date: 2026-05-14
last_updated: 2026-12-04
category: integration-issues
module: harness integration tests
problem_type: integration_issue
component: testing_framework
symptoms:
  - Live OpenCode integration tests can read user-installed Systematic plugins instead of the checkout under test
  - Test runs can write sessions or state into the real project `.opencode` directory
  - Pi can accept a raw tarball during install but fail when the next process tries to load it as an extension
  - Packaged-runtime tests can exercise stale `dist` output when `npm pack` runs without an explicit build
  - OpenCode can catch a plugin initialization failure and exit successfully, making exit code alone a false success signal
  - Rebuilding the plugin and restarting OpenCode can still reproduce a persisted `guard-unavailable` transition when the same conversation is resumed
  - "A test fails only on a developer machine with `orchestrator_routing_file \"~/.config/opencode/orchestrator-routing.md\" does not exist` while CI passes"
root_cause: test_isolation
resolution_type: test_fix
severity: medium
tags: [opencode, pi, integration-tests, fixture-isolation, subprocess, npm-pack, packaged-artifact, plugin-loader]
---

# Isolate harness subprocess and packaged-runtime fixtures

> **Two hosts.** The recipe below is for OpenCode v1. The fixture also drives a v2 host; see [OpenCode v2](#opencode-v2).

## Problem

Live harness tests need to verify the current checkout, not whatever Systematic version is installed in user config. They also must not leave session, config, or cache artifacts in real project or user directories. Packaged-runtime tests add another boundary: the harness's own installer and loader must accept the tarball, not merely a direct import of one built file.

## Symptoms

- Running the tests creates OpenCode sessions visible in the project TUI session list.
- A globally installed `@fro.bot/systematic` can participate in a test unintentionally.
- A test that appears to verify local behavior may actually be observing mixed local + installed plugin behavior.
- Containment checks that only compare top-level `.opencode` entries miss nested writes or file modifications.

## What Didn't Work

- Setting only `OPENCODE_CONFIG_DIR` is too narrow. OpenCode and plugins also resolve paths through `HOME` and XDG base directories.
- Letting user config load implicitly creates accidental mixed-version coverage instead of a controlled compatibility test.
- Top-level `.opencode` snapshots miss mutations inside existing directories.
- Capturing only final prompt text cannot distinguish normal chat transforms from title-generation transforms.
- Running `npm pack` without first building can package stale `dist` files; this repository's `prepublishOnly` script is not an `npm pack` build guarantee.
- Loading `dist/index.js` directly does not exercise package-root resolution or prove that the expected files reached the tarball.
- Requiring a nonzero child-process exit for invalid plugin config does not match OpenCode 1.17.18. The host catches plugin-factory failures, logs them, omits the hooks, and exits zero.
- Restarting OpenCode alone is not a clean validation step: it reloads plugin code in a fresh process, but resuming the same conversation replays persisted message and tool metadata, including a pre-fix `guard-unavailable` transition.
- For Pi 0.80.6, `pi install <raw-tarball.tgz> -l --approve` exits successfully but records the tarball as an extension path. The next Pi process then fails with `Failed to load extension` because a bare `.tgz` is not a managed package spec.
- Checking `pi.extensions` paths or directly importing `dist/pi.js` proves package shape and module validity, but bypasses Pi's package installer and manifest-driven extension loader.
- Isolating the child does not isolate config the test process reads itself. See [In-process config reads](#in-process-config-reads).
- Under Bun, assigning `process.env.HOME` at runtime does not move `os.homedir()`, which keeps the HOME the process started with.
- A preload that stubs `os.homedir` for every suite hides a production bug instead of fixing it; a stub assigned to the default `os` export also leaves `import * as os` callers unchanged.

## Solution

Use a per-test temp project and fully isolated OpenCode environment for every live subprocess test:

```ts
const childEnv = buildChildEnv({
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_PRUNE: '1',
  ...extraEnv,
  HOME: fixture.homeDir,
  XDG_CONFIG_HOME: fixture.xdgConfigHome,
  XDG_DATA_HOME: fixture.xdgDataHome,
  XDG_CACHE_HOME: fixture.xdgCacheHome,
  XDG_STATE_HOME: fixture.xdgStateHome,
  OPENCODE_CONFIG_DIR: fixture.configDir,
  OPENCODE_CONFIG_CONTENT: configContent,
})
```

The important ordering is deliberate: caller-provided `extraEnv` can add fixture-scoped values such as npm cache/prefix paths, but mandatory fixture roots and `OPENCODE_CONFIG_CONTENT` are written last so parent env poison cannot override them.

Default integration tests should load the current checkout explicitly:

```ts
function buildSourceLocalConfig(): string {
  return JSON.stringify({
    plugin: [`file://${path.join(REPO_ROOT, 'src/index.ts')}`],
  })
}
```

Add a separate packaged-artifact path when the package boundary is the behavior under test. Build explicitly, pack once for the suite, then extract the same tarball into a fresh fixture for each test:

```ts
beforeAll(() => {
  assertSuccessful(Bun.spawnSync(['bun', 'run', 'build'], { cwd: REPO_ROOT }))
  packedTarballPath = npmPackOnce()
})

beforeEach(() => {
  fixture = createIsolatedFixture()
  pluginUrl = extractPackageRootIntoFixture(fixture, packedTarballPath)
})
```

Load the extracted package directory rather than `dist/index.js` so Node resolves the package's real `main` entry. Read runtime dependency names from the extracted `package.json`, create scoped parent directories when needed, and link those dependencies into the isolated fixture. This keeps the test offline and verifies packaged files, package metadata, and runtime loading. It does **not** verify registry dependency resolution or a clean consumer install.

Prove successful registration through behavior, not just the absence of errors. The packaged-runtime fixture uses a probe plugin's `tool.definition` hook to capture the `systematic_skill` description, then asserts both surviving catalog membership and removed-name absence. It also invokes a surviving skill through the real OpenCode model path.

Match failure assertions to the host contract. For OpenCode 1.17.18, invalid plugin config is caught at the plugin boundary:

```ts
expect(result.exitCode).toBe(0)
expect(result.stderr).toContain('failed to load plugin')
expect(result.stderr).toContain('Invalid Systematic config in')
```

Keep direct unit coverage for Systematic's own throw contract. The black-box test verifies how the pinned OpenCode host reports that failure.

### Exercise Pi's managed package loader

Pi local packages must use its npm package-spec form, including scoped package names:

```ts
const installSpec = `npm:@fro.bot/systematic@file:${packedTarballPath}`
const result = runPi(['install', installSpec, '-l', '--approve'])
expect(result.exitCode).toBe(0)
```

Run Pi through Node 24, not Bun, because Pi 0.80.6 declares Node `>=22.19`. Isolate `HOME`, all four XDG roots, the project directory, and npm cache/prefix before invoking its CLI. Pin Pi exactly as a dev dependency so the gate runs offline against the lockfile; keep it an optional peer dependency so OpenCode-only consumers retain the package's Node `>=18` floor. Pin Node 24 in the CI job that runs this test instead of relying on the runner's ambient Node version.

Systematic's Pi entry (`systematicPiExtension` in `src/pi.ts`) registers tools (`pi.registerTool`) and a `before_agent_start` hook, and registers no command a test can use as a load marker. Production extensions should stay free of test-only hooks, so add a second test-only package whose extension registers a unique command. Install both packages through Pi's managed installer, invoke Pi's RPC `get_commands`, and require the control command to report `source: 'extension'`:

```ts
const rpc = runPiCommand(
  ['--mode', 'rpc', '--no-session', '--approve'],
  '{"type":"get_commands","id":"commands-1"}\n',
  fixtureRoot,
)

const commands = readRpcResult<CommandsResult>(rpc.stdout, 'commands-1')
expect(commands?.commands).toContainEqual(
  expect.objectContaining({ name: commandName, source: 'extension' }),
)
```

The assertions work together:

1. The checkout's built `dist/pi.js` is imported directly and must export only a default function, and `package.json` must declare `pi.extensions` as `./dist/pi.js`. The tarball path check only lists archive contents for `package/dist/pi.js`; it does not import the archived factory.
2. Installing that tarball through `npm:@fro.bot/systematic@file:<tgz>` proves Pi accepts the real package spec without aborting startup.
3. The control package's unique command proves Pi executed a manifest-discovered extension in the same isolated process.
4. A raw-tarball negative control preserves the observed `Failed to load extension` failure, so future Pi loader changes cannot silently invalidate the premise.

The control package does not prove that the Systematic factory's tools and hook behave correctly; it proves the real installer/loader path executes package-manifest extensions while the separately checked Systematic entry remains load-safe. This avoids adding a test hook or command to production code.

Keep mixed installed-version checks explicit and gated:

```ts
const MIXED_VERSION_ENABLED = process.env.SYSTEMATIC_MIXED_VERSION_TEST === '1'

function buildMixedVersionConfig(probePluginUrl: string): string {
  return JSON.stringify({
    plugin: ['@fro.bot/systematic@2.14.1', localSource, probePluginUrl],
  })
}
```

Add a probe plugin when asserting hook behavior. For OpenCode v1.14.41, normal chat system transforms receive `{ sessionID, model }`, while title-generation transforms receive `{ model }`. Capture enough metadata to assert the contract separately:

- chat transforms contain exactly one `SYSTEMATIC_WORKFLOWS` block in `system[0]`
- title-generation transforms contain zero `SYSTEMATIC_WORKFLOWS` blocks
- `systematic_skill` tool definitions stay deterministic across duplicate registrations

Finally, protect the real repo by snapshotting `.opencode` recursively with content hashes and symlink targets. Compare sorted snapshot entries after the subprocess run. If `.opencode` did not exist before the test, assert it still does not exist afterward.

### OpenCode v2

The same fixture module (`tests/integration/fixtures/opencode-host.ts`) drives both hosts, chosen by `SYSTEMATIC_OPENCODE_HOST`. The v2 isolation recipe is in HARNESSES.md: OC2-HOST for the isolation variables, `TMPDIR` and `run --standalone`, and OC2-LOADER for how the packed plugin loads. What differs from the v1 recipe above: a v2 host does not take `OPENCODE_CONFIG_CONTENT`. The fixture gives it the project's `opencode.json`, lists the plugin under `plugins` rather than `plugin`, and adds a per-fixture `TMPDIR` (`buildIsolatedOpencodeEnv` and `withScriptedProvider` in `tests/integration/fixtures/opencode-host.ts`). A v2 server also answers before its plugins finish loading, so the fixture waits until every expected plugin is active (`awaitPluginsActive` in the same file) before it treats the host as ready; see [OpenCode v2 2.2.7 `agent.list` stopped waiting for plugins](../test-failures/opencode-v2-agent-list-stops-waiting-for-plugins-2026-11-16.md).

### In-process config reads

Some tests build the config hook in the test process (`createConfigHandler`), not in the child. Those reads follow whatever home the code resolves, so the fix belongs in the code: a function that accepts an injected home or config dir must pass it to every config read. `createConfigHandler` in `src/lib/config-handler.ts` used its injected `homeDir` and `opencodeConfigDir` for the asset plan but loaded config with a bare `loadConfigWithSources(directory)`, which resolves the user layer through `os.homedir()`. A developer's `systematic.jsonc` with a `~`-relative `orchestrator_routing_file` was then read and expanded against the test's temp home. The call now passes the same dirs, as `src/lib/opencode-v2.ts` already did:

```ts
loadConfigWithSources(directory, { homeDir, userConfigDir: opencodeConfigDir })
```

`tests/unit/config-handler.test.ts` (`user config from the injected home`) mocks `os.homedir()` to the process home and injects a different home. Three tests: one applies the config under the injected home; one shows a config under the process home is not read; one shows an explicit `opencodeConfigDir` wins over the injected home's default.

## Why This Works

OpenCode subprocesses inherit their filesystem and plugin identity from environment variables. Isolating only one config variable leaves fallback paths open through `HOME`, XDG directories, cache directories, or project `.opencode` state. A complete fixture makes the subprocess operate inside a disposable sandbox while still allowing authentication variables required by the selected test model.

Explicit source-local and mixed-version scenarios keep the test's claim honest. The default path verifies the checkout under test. The gated mixed-version path verifies interoperability with the globally published version only when intentionally requested.

The packaged-artifact scenario closes a different gap: it validates the output of the real build-and-pack pipeline through package-root resolution. Building before packing prevents stale `dist` state from masquerading as a passing package test. Reusing one tarball controls setup cost, while per-test extraction preserves runtime isolation.

OpenCode's successful process exit only describes the host process. It does not prove that a plugin factory or hook completed. Exact loader diagnostics plus positive registration probes distinguish a healthy plugin from a caught-and-logged failure. Each probe starts a fresh OpenCode process because active processes cache loaded plugin instances, so rebuilt plugin behavior is not observed reliably until the process is restarted. A process restart does not create a new conversation or session: resuming the same conversation replays persisted message and tool metadata. A conversation that already persisted a pre-fix `guard-unavailable` transition is therefore not a clean acceptance baseline; restarting alone correctly continues that contaminated state.

Pi splits install from load. A raw tarball can install successfully while persisting the wrong resource kind and fail only in the next process. The managed npm spec drives package installation and manifest discovery; the isolated Node 24 RPC probe supplies observable extension-execution evidence.

## Prevention

- Treat live CLI integration tests as subprocess sandbox tests, not just command-output assertions.
- Override `HOME`, all XDG roots, `OPENCODE_CONFIG_DIR`, and `OPENCODE_CONFIG_CONTENT` together.
- Thread an injected home or config dir into every config read in the same function. If a test fails only with local user config, check whether an in-process config read bypassed the injected dirs.
- Inject dirs through the API rather than setting `process.env.HOME` in a Bun test.
- Use an env allowlist; never forward parent `npm_config_*`, OpenCode config, or token-bearing values by default.
- Redact token-like env values from failure diagnostics and test the redaction path directly.
- Make mixed installed-version probes opt-in and fixture-scoped.
- When guarding against project contamination, snapshot recursively and compare file contents, not just top-level entries.
- Run the build explicitly before `npm pack`; do not infer freshness from a lifecycle script name.
- Pack once per suite, but extract into a fresh fixture for each test.
- Load the package root so package metadata participates in resolution.
- Assert a positive registration marker such as `tool.definition`; process exit zero is not proof that plugin initialization succeeded.
- For clean-start acceptance, start a brand-new conversation under the updated plugin; do not use a resumed pre-fix conversation as the baseline.
- For restart-recovery acceptance, start that brand-new post-fix conversation, execute enough protected workflow activity to persist valid receipts and progression, restart OpenCode, then resume the same post-fix conversation and verify recovery.
- Do not require a new conversation for every recovery test: distinguish the clean baseline from same-session restart recovery.
- Keep the offline dependency-linking boundary explicit: it validates the packed plugin, not registry installation behavior.
- Use a fresh OpenCode process when validating a rebuilt plugin.
- Drive third-party package tests through the tool's real installer and loader; direct imports prove only module validity.
- For local Pi tarballs, use `npm:<package-name>@file:<absolute-tarball>` rather than a bare `.tgz` path.
- Keep test-only hooks and commands out of production extensions; use a disposable control package for observable loader evidence.
- Run Pi gates under its supported Node floor with isolated HOME/XDG/npm state and an exact dev-dependency pin.
- Retain the rejected raw-tarball case as a negative control so upstream loader changes fail loudly.

## Related Issues

- `tests/integration/opencode.test.ts`
- `tests/integration/opencode-v1.test.ts`, `tests/integration/opencode-v2.test.ts` and `tests/integration/fixtures/opencode-host.ts`
- `docs/plans/2026-05-14-001-fix-isolated-opencode-integration-plan.md`
- `docs/plans/2026-07-06-002-feat-v3-cleanup-release-plan.md`
- `docs/plans/2026-07-06-003-feat-pi-harness-support-plan.md`
- `docs/solutions/integration-issues/opencode-plugin-hook-silent-defect-swallow-2026-05-19.md`
- `docs/solutions/integration-issues/opencode-plugin-named-exports-break-loader-2026-05-11.md`
- `tests/process/package-exports.test.ts`
- [PR #617: Validate the packaged v3 runtime](https://github.com/marcusrbrown/systematic/pull/617)
- [PR #1629: Load config from the injected home and config dir in createConfigHandler](https://github.com/marcusrbrown/systematic/pull/1629)
- [Test packaged harness extensions against the real Pi runtime](../best-practices/pi-real-runtime-integration-harness-2026-07-16.md) — the Pi sibling of this recipe (RPC/JSONL spawn with a mocked model instead of the OpenCode server+SDK spawn)
