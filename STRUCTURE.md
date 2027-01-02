# Structure

> This document describes where things live and why. For architectural decisions and data flow see
> `ARCHITECTURE.md`. For contributor conventions and anti-patterns see `AGENTS.md`.

## Directory Layout

```
systematic/
├── src/              # TypeScript plugin + CLI source
│   ├── index.ts      # OpenCode plugin entry — default export only
│   ├── pi.ts         # Pi extension entry — default export only
│   ├── cli.ts        # CLI entry (`systematic --help` lists the commands)
│   ├── claude-code-validator.ts # Claude Code bundled review-artifact validator logic
│   ├── claude-code-validator-bin.ts # Entry of the validator bin (holds the entry guard)
│   ├── claude-code-search.ts # Entry of the `systematic-search` Claude Code bin
│   └── lib/          # Core modules
├── skills/           # Bundled skills (one directory per skill, SKILL.md format)
├── agents/           # Bundled agents (one subdirectory per category)
├── docs/             # Starlight/Astro docs workspace (separate bun workspace)
│   ├── scripts/      # Content generation from bundled assets
│   ├── src/content/  # Manual guides + generated reference pages
│   └── solutions/    # Documented solutions to past problems
├── evals/            # Local OpenCode eval cases + runner output (source/installed mode harness checks)
├── scripts/          # Build-time + CI scripts (integrity, schema codegen, CC plugin build, evals)
├── assets/           # Static assets (banner SVG)
├── tests/
│   ├── unit/         # Unit tests (fast tier: no processes, builds, servers or real waits)
│   ├── process/      # Process tests (start processes, pack/build, serve, or wait on real time)
│   └── integration/  # Host-contract tests (listed in scripts/host-contract-guard.ts)
├── .opencode/        # Project-specific OpenCode config (TUI theme)
├── .claude-plugin/   # marketplace.json — Claude Code marketplace catalog entry
└── dist/             # Compiled output (generated, not committed); includes pi-subagents/agents/, the curated Pi personas the package declares under pi.subagents.agents
```

## Directory Purposes

### `src/`

**Purpose:** All TypeScript source for the npm package.

**Contains:** OpenCode plugin entry point, Pi extension entry point, CLI entry point, and the `lib/`
subdirectory of core modules.

**Key files:**
- `src/index.ts` — plugin entry: a default-export object with `id`, `setup` (v2 host) and `server`
  (v1 host). `server` registers every OpenCode hook Systematic provides (config, tool, the after
  hook, the messages transform, and the system transform) through `src/lib/opencode-v1.ts`.
  `setup` returns at once for the reduced context a v1 host passes, and otherwise runs
  `setupOpenCodeV2` (`src/lib/opencode-v2.ts`)
- `src/tui.ts` — the package's `./tui` entry, loaded by a TUI and not by the server: a
  default-export object with `id`, `tui` (v1, does nothing) and `setup` (v2). Built on its own, and
  it uses only what the host passes in
- `src/pi.ts` — Pi extension factory (`systematicPiExtension`), registers `before_agent_start` for
  bootstrap injection plus the `systematic_skill` and `systematic_delegate` tools.
- `src/cli.ts` — CLI commands: `list`, `capabilities`, `validate-review-artifact <path>`,
  `validate-review-return` (raw persona return from stdin), `config show/path`,
  `search <query...>`, `setup --harness opencode|pi`, `pi-subagents <subcommand>` (Claude Code has no
  CLI setup step — it installs as a prebuilt plugin via marketplace, see `scripts/`)
- `src/claude-code-validator.ts` — review-artifact validation for the Claude Code bundle; `src/claude-code-validator-bin.ts` is the bin's entry
- `src/claude-code-search.ts` — entry of the `systematic-search` Claude Code bin (user-level config; from project config only the proposed external `sources`)
- `src/lib/setup.ts` — `setupHarness`: atomic/backed-up/idempotent, project-local-only harness config writes
- `src/lib/config.ts` — JSONC config loading, five-layer merge (user, user.local, project, custom, custom.local)
- `src/lib/config-schema.ts` — canonical Zod schema, `validateConfig`, `SECURITY_OVERLAY_FIELDS`
- `src/lib/config-protected-fields.ts` — `CONFIG_PROTECTED_FIELD_PATHS`, dependency-free list shared
  by `config.ts` and `capability-snapshot.ts`
- `src/lib/config-handler.ts` — `createConfigHandler`: merges bundled assets into OpenCode config
  (the v1 half of the shared asset plan)
- `src/lib/asset-plan.ts` — `buildAssetPlan`: host-neutral agents, commands, enabled skills and
  ordered permission triples; both OpenCode adapters read it
- `src/lib/opencode-v1.ts` — `createOpenCodeV1Hooks`: the v1 adapter, pinned byte for byte by the
  v1 golden tests
- `src/lib/opencode-v2.ts` — `setupOpenCodeV2`: the v2 adapter (one config load, one frozen
  snapshot, the agents installer, and the never-throw `createSafeGuard`)
- `src/lib/opencode-v2-permissions.ts`, `opencode-v2-skills.ts`, `opencode-v2-commands.ts`,
  `opencode-v2-bootstrap.ts`, `opencode-v2-tool-guard.ts`, `opencode-v2-skill-access.ts` — the v2
  permission translation and the skills, commands, bootstrap, read-only tool guard and skill-access
  installers
- `src/lib/diagnostics.ts` — a diagnostic's class and identity, shared by both OpenCode versions
- `src/lib/opencode-v1-diagnostics.ts` — where v1 diagnostics go: the host log, standard error
  outside an interactive screen, and toasts
- `src/lib/opencode-v2-diagnostics.ts` — where v2 diagnostics go: standard error, and a bounded
  per-project list the TUI part pulls over the plugin RPC
- `src/lib/tui-diagnostics.ts` — what the v2 TUI part does with that list: toasts and
  `/systematic-diagnostics`
- `src/lib/diagnostic-toast.ts` — the words of a toast, shared by both versions
- `src/lib/skill-tool.ts` — `createSkillTool`: `systematic_skill` tool factory (and
  `createSkillToolDescriptor`, its zod-free form for v2)
- `src/lib/skill-loader.ts` — `loadSkill`: content loading + XML wrapping
- `src/lib/bootstrap.ts` — `getBootstrapContent`, `INTERNAL_AGENT_SIGNATURES`
- `src/lib/skills.ts` — `findSkillsInDir`, `SKILL_FRONTMATTER_FIELDS`
- `src/lib/agents.ts` — `findAgentsInDir` (category from subdirectory name)
- `src/lib/commands.ts` — `findCommandsInDir` (backward-compat; project commands only)
- `src/lib/frontmatter.ts` — `parseFrontmatter` (most-imported function in the codebase)
- `src/lib/walk-dir.ts` — `walkDir` (foundation for all asset discovery)
- `src/lib/validation.ts` — agent config validation + type guards
- `src/lib/agent-colors.ts` — `isValidAgentColor`, `OPENCODE_AGENT_COLOR_TOKENS`
- `src/lib/search-*.ts` — durable-output search over four kinds (`docs/solutions/`, `docs/plans/`,
  `docs/brainstorms/` and `docs/ideation/`, or all of them with `kind: all`), plus the opt-in
  `kind: external` selector over user-allowed Markdown and Deciduous folders
  (`search-external-sources.ts`, `search-external.ts`, `search-external-deciduous.ts` and
  `search-project-identity.ts`): `search-core.ts` is the
  one host-neutral composition (validate, load each kind, lexical lane, per-kind lifecycle resolver,
  render) that the host
  adapters in `search-tool.ts` (OpenCode v1, v2, Pi) and `search-cli.ts` (`systematic search` and
  the `systematic-search` bin) all call, and the learnings-researcher agent reaches through the tool
  or the bin (`scope: past-work` for plans, brainstorms and ideation as well); `search-corpus.ts`,
  `search-lexical.ts` and `search-render.ts` are its parts; `search-user-config.ts` holds the
  `search` config field's schema piece, the user-level reader and the bounded project-sources reader. See the `ARCHITECTURE.md` codemap
  for each module
- `src/lib/review-return-validator.ts` — bounded stdin validator for one raw `ce:review` persona
  return, backing `systematic validate-review-return` (`runReviewReturnValidator`,
  `validateReviewReturnValue`)
- `src/ce-review-validator.ts` — skill-local Node shim (`runCeReviewValidator`) dispatching six
  subcommands: `return`, `artifact`, `screen`, `prepare`, `merge`, `finalize`. `screen` takes
  `--reviewer`/`--harness` flags plus a raw return on stdin (1 MiB cap) and prints `{ screen,
  rejection }` on stdout for every exit 1; `prepare`, `merge`, and
  `finalize` take no flags and share one strict-JSON stdin runner bounded by
  `AGGREGATE_STDIN_BYTE_CAP`; all six share one exit-code vocabulary (0 ok, 1 rejection/oversized/
  invalid UTF-8, 2 usage/TTY/read failure) and one exception boundary. `screen`/`prepare`/`merge`/
  `finalize` run `screenReviewReturn`/`prepareReviewCandidates`/`applyReviewAdjudication`/
  `finalizeReview` from `src/lib/review-pipeline.ts` (`finalizeReview` composes
  `deriveFinalizeContext`, `buildInputLedger`, `buildReviewCoverage`, and
  `projectSynthesizedFindings` with `runReviewPipeline`); bundled to
  `skills/ce-review/scripts/validate-review.mjs`
- `src/ce-connect-helper.ts` — entry of the `ce:connect` helper: `begin`, `validate`, `publish`, `decide`, `import`,
  `apply-ticks`, `render-report`, `allowed-origins`, `verify-provenance` and `ledger show|clear|unlock`, each one JSON request on stdin (`verify-provenance`: the raw `gh` text) and one JSON line out; the rule index,
  candidate checks and digest live in `src/lib/connect-helper-core.ts`; bundled to
  `skills/ce-connect/scripts/connect.mjs`

### `skills/`

**Purpose:** Bundled skill content shipped with the npm package.

**Contains:** One subdirectory per skill. Each subdirectory contains a `SKILL.md` file with YAML
frontmatter (`name`, `description`) and the skill body.

**Key files:** `skills/<name>/SKILL.md` — the skill definition. The `name` field determines the
command name registered in OpenCode: a name with no namespace gets the `systematic:` prefix, and a
name that has one (`ce:plan`) keeps it.

### `agents/`

**Purpose:** Bundled agent definitions shipped with the npm package.

**Contains:** Five category subdirectories — `design/`, `document-review/`, `research/`,
`review/`, `workflow/`. Each agent is a single `.md` file with YAML frontmatter. The `orchestrator` and `sketcher` in `workflow/` are the two `mode: primary` agents; every other agent is a subagent. The `orchestrator` is the only default agent. `sketcher` is opt-in (`sketcher.enabled`), OpenCode v2 only, and never the default.

**Key constraint:** Agent frontmatter must NOT include a `model` field. The content-integrity gate
enforces this.

### `docs/`

**Purpose:** Starlight/Astro documentation site. Separate bun workspace — run commands from this
directory or via the root `bun run docs:*` scripts.

**Contains:**
- `docs/scripts/` — content generation scripts (`transform-content.ts`, `generate-config-reference.ts`;
  the latter has a write-free `--check`, `bun run config-reference:drift`)
- `docs/src/content/` — manual guides and generated reference pages
- `docs/solutions/` — documented solutions to past problems, organized by category with YAML
  frontmatter (`module`, `tags`, `problem_type`)
- `docs/astro.config.mjs` — Starlight site config

**Key workflow:** Run `bun run docs:generate` from the repo root to sync reference content from
bundled assets before editing or building the docs site.

### `scripts/`

**Purpose:** Build-time and CI automation scripts. Not shipped in the npm package.

**Key files:**
- `scripts/content-integrity.ts` — CI gate: validates frontmatter contracts, catches phantom refs
- `scripts/host-contract-guard.ts` — CI gate for the `host-contract` job: parses each shard's JUnit
  XML and console log (alternating `<junit> <log>` arguments), merges them, then fails on any
  unexpected test skip, a listed exempt skip that went missing, a listed integration suite file
  that produced no results in any shard, an unreadable report, or a summed pass count under
  `PASS_FLOOR`; invoked directly in `.github/workflows/main.yaml`, not via a `bun run` script
- `scripts/sync-host-locks.ts` — keeps the npm lockfile under `scripts/host-locks/opencode-v2/` in step with the
  v2 pin in `scripts/opencode-host-pins.json`, so the host-contract job installs the v2 CLI with a hash-pinned
  `npm ci` (OpenSSF Scorecard, Pinned-Dependencies); `bun run host-locks:sync` rewrites the lock (the `host-locks` generated surface, so
  `bun run postupgrade` runs it on every Renovate bump), and `--check` (`bun run host-locks:check`) is the offline drift check
- `scripts/generate-pi-subagents-personas.ts` — curates and writes the Pi-subagents persona fixture;
  pass `--check` for drift detection (`bun run pi-personas:generate` / `pi-personas:drift`)
- `scripts/build-pi-package-agents.ts` — last step of `bun run build`: writes the packaged Pi-subagents
  personas to `dist/pi-subagents/agents/`
- `scripts/generate-agent-browser-skill.ts` — generates the agent-browser skill content; pass
  `--check` for drift detection
- `scripts/generate-config-schema.ts` — JSON Schema codegen + drift check
- `scripts/generate-review-artifact-schema.ts` — regenerates
  `skills/ce-review/references/review-summary-schema.json`, `findings-schema.json`,
  `reviewer-return-schema.json` (the reviewer-rooted view), and `review-pipeline-schema.json`
  from the Zod schemas in `src/lib/review-artifact-schema.ts` and
  `src/lib/review-pipeline-contract.ts`; pass `--check` for drift detection (`bun run review-schema:drift`)
- `scripts/generate-ce-review-validator.ts` — bundles `src/ce-review-validator.ts` into the
  committed `skills/ce-review/scripts/validate-review.mjs`; pass `--check` for drift detection
  (`bun run ce-review-validator:drift`)
- `scripts/generate-ce-connect-helper.ts` — bundles `src/ce-connect-helper.ts` into the committed
  `skills/ce-connect/scripts/connect.mjs`; pass `--check` for drift detection
  (`bun run ce-connect-helper:drift`)
- `scripts/build-claude-code-plugin.ts` — generates the self-contained Claude Code plugin bundle
  (`claude-code/`, gitignored staging) from `skills/` and `agents/`; CI publishes the output to the
  orphan `claude-code-plugin` branch, never committed to `main`
- `scripts/run-evals.ts` — local eval CLI: creates isolated source/installed-mode fixtures, executes
  eval cases from `evals/cases/`, and persists privacy-checked results to `evals/runs/<runId>/`
- `scripts/check-model-ids.ts` — dev-only check of every `provider/model` ID in the config schema JSON and
  docs pages against the models.dev catalog (`bun run models:check`); not run in CI
- `scripts/dispatch-release-notes.sh` — invoked by `.github/workflows/release-notes.yaml`; dispatches the
  release-notes narrative-rewrite workflow
- `scripts/release-notes-candidate.ts` — stages, validates and applies the release-notes candidate for the
  two-job narration run in `.github/workflows/fro-bot.yaml`
- `scripts/validate-release-target.sh` — validates the release tag, author, and (for docs)
  latest-release status before `docs.yaml` or `release-notes.yaml` acts on a release
- `scripts/release/` — gated release pipeline: `render.ts` renders the pending release and its `CHANGELOG.md`
  entry (`release.yaml`; `main.yaml` as a check), `gate-decide.ts` decides the gate's approval
  (`release-gate.yaml`), and `verify-merge.ts` decides whether a merge may publish (`release.yaml`); the other
  files are their helpers. Procedure: `RELEASING.md`
- `scripts/generated-surfaces.ts` — CLI behind `bun run surfaces:regen`, `surfaces:drift` and
  `surfaces:affected` (`--run` regenerates the matched surfaces, then checks them); CI runs
  `surfaces:drift` as its one drift step
- `scripts/lib/generated-surfaces.ts` — the ordered list of the eight committed generated surfaces
  (outputs, triggers, regenerate and check scripts) plus the closure, glob and git change-set logic
- `scripts/lib/`, `scripts/eval-cases/` — shared helpers and eval case definitions consumed by
  `run-evals.ts`

### `evals/`

**Purpose:** Local eval harness for verifying host behavior (bootstrap loading, skill discovery
coverage, model inheritance) against a real OpenCode runtime, in both source and npm-installed mode.

**Contains:**
- `evals/cases/opencode/*.json` — eval case manifests (`bootstrap-loading`, `fixture-local-write`,
  `host-skill-coverage`, `model-inheritance`)
- `evals/runs/` — persisted run output, one directory per `runId`; `manifest.json` is the completion
  marker. Gitignored.
- `evals/README.md` — CLI invocation contract for `scripts/run-evals.ts`

**Key workflow:** Run via `bun scripts/run-evals.ts --case <id> --mode <source|installed> --seed <seed> --clock <ISO-timestamp>`. Persisted output is allowlisted and privacy-checked — no raw stdout/stderr, secrets, or absolute paths.

### `tests/`

**Purpose:** Test suite for the TypeScript source.

**Contains:**
- `tests/unit/` — unit tests covering `src/lib/` modules, `scripts/` build/codegen scripts,
  `docs/scripts/` generation scripts, and bundled skill helper scripts under `skills/*/scripts/`
  that run in-process. This is the fast tier (`bun test tests/unit`): no test in it starts a process,
  builds or packs the package, starts a server, or waits on real time beyond a short
  event-loop settle
- `tests/process/` — process tests: tests that start a process (`bash`, `bun`, `node`, `git`, `npm`),
  build or pack the package, start a server, or wait on real time. Examples are the CLI, the
  bundled skill helper scripts run under Node (e.g. `ce-review-cleanup-*.test.ts`,
  `ce-review-ensure-ignore.test.ts`), packaging checks, and the release scripts. Run with
  `bun run test:process`. It needs no OpenCode host, and it is not part of the host-contract guard.
  A file that has both kinds of test is split: the in-process tests stay in `tests/unit/<name>.test.ts`, the others
  go to `tests/process/<name>.test.ts`, and fixtures both halves need live in `tests/helpers/<name>-shared.ts`
- `tests/integration/` — integration tests (skip automatically if deps unavailable locally;
  `SYSTEMATIC_REQUIRE_OPENCODE_V1=1` or `SYSTEMATIC_REQUIRE_OPENCODE_V2=1` in the host-contract CI jobs,
  behind the required `Host Contract` check, turns those skips into failures against a real, pinned OpenCode host).
  The contract runs as three profiles listed in `scripts/host-contract-guard.ts`: the full contract
  on OpenCode v2 (four shards; `opencode-v2.test.ts` is its host test), and a v1 smoke subset at the
  v1 floor and at the current v1 pin. `scripts/opencode-host-pins.json` holds the four CLI
  versions (the v2 and v1 pins and each line's floor), and `SYSTEMATIC_OPENCODE_HOST` selects the host line for a local run.
  `host-contract-timings.json` holds the per-file durations that balance the v2 shards

**Pattern:** Tests use `bun:test` with `describe`/`it`. Filesystem tests use real temp directories;
no mocking libraries.

### `.opencode/`

**Purpose:** Project-specific OpenCode configuration. Not shipped in the npm package.

**Contains:** `themes/systematic.json`. Everything else under this directory is local tooling
state and is gitignored. OpenCode V2 ignores `.opencode/tui.json`, so `mise.toml` selects the
theme through `OPENCODE_CLI_CONFIG_CONTENT` for shells that run `mise activate`.

`findCommandsInDir` (`src/lib/commands.ts`) still discovers `.opencode/commands/` for
backward compatibility, but this repository ships no project commands of its own — the
directory is absent.

### `.claude-plugin/`

**Purpose:** Claude Code marketplace catalog, committed to `main`.

**Contains:** `marketplace.json` — points the `systematic` plugin entry at the `claude-code-plugin`
branch ref. Users install via `claude plugin marketplace add marcusrbrown/systematic` then
`claude plugin install systematic@systematic`.

## Key File Locations

### Entry Points

| File | Role |
|------|------|
| `src/index.ts` | OpenCode plugin entry — default-export object with `id`, `setup` and `server` |
| `src/tui.ts` | TUI entry (`./tui` export) — default-export object with `id`, `tui` and `setup` |
| `src/pi.ts` | Pi extension entry — `systematicPiExtension` default export |
| `src/cli.ts` | CLI entry — `list`, `capabilities`, `validate-review-artifact`, `validate-review-return`, `search`, `config`, `setup --harness`, `pi-subagents` commands |
| `src/claude-code-validator.ts` | Claude Code bundled validator logic — review-artifact validation with isolated dependencies |
| `src/claude-code-validator-bin.ts` | Entry of the validator bin; holds the entry guard so the logic module stays safe to bundle elsewhere |
| `src/claude-code-search.ts` | Entry of the `systematic-search` bin — durable-output search over the user-level config, plus the project's proposed external `sources` |

### Configuration

| File | Role |
|------|------|
| `src/lib/config-schema.ts` | Canonical Zod schema for all user config |
| `src/lib/config.ts` | JSONC loading + five-layer merge |
| `src/lib/config-handler.ts` | Plugin config hook — merges bundled assets |
| `biome.json` | Linter + formatter config |
| `tsconfig.json` | TypeScript compiler config |
| `tsconfig.scripts.json` | Required typecheck config covering `src/`, `scripts/`, `docs/scripts/` (`bun run typecheck:scripts`) |
| `tsconfig.tests.json` | Required typecheck config covering `src/`, `scripts/`, `tests/`, `docs/scripts/` (`bun run typecheck:all`) |
| `package.json` | Package metadata, scripts, dependencies |

### Core Logic

| File | Role |
|------|------|
| `src/lib/skill-tool.ts` | `systematic_skill` tool registration |
| `src/lib/skill-loader.ts` | Skill content loading + XML wrapping |
| `src/lib/bootstrap.ts` | Bootstrap composition (body, usage template, worktree rule, harness profile) |
| `src/lib/asset-plan.ts` | Host-neutral asset plan shared by both OpenCode adapters |
| `src/lib/opencode-v1.ts` | OpenCode v1 adapter (`server`) |
| `src/lib/opencode-v2.ts` | OpenCode v2 adapter (`setup`) and its installer modules |
| `src/lib/frontmatter.ts` | YAML frontmatter parsing |
| `src/lib/walk-dir.ts` | Recursive directory walker |
| `src/lib/validation.ts` | Agent config validation |
| `src/lib/agent-colors.ts` | Color token validation |

### Build / CI Scripts

| File | Role |
|------|------|
| `scripts/content-integrity.ts` | CI content-integrity gate |
| `scripts/generated-surfaces.ts` | `surfaces:regen` / `surfaces:drift` / `surfaces:affected` runner |
| `scripts/lib/generated-surfaces.ts` | The list of generated surfaces, their closure and git change-set logic |
| `scripts/generate-config-schema.ts` | JSON Schema codegen |
| `scripts/build-claude-code-plugin.ts` | Claude Code plugin bundle builder |
| `scripts/run-evals.ts` | Local eval CLI + fixture lifecycle |
| `.claude-plugin/marketplace.json` | Claude Code marketplace catalog entry |
| `docs/scripts/transform-content.ts` | Docs reference content generation |
| `docs/scripts/generate-config-reference.ts` | Docs config reference page codegen + write-free `--check` |

### Tests

| Path | Role |
|------|------|
| `tests/unit/` | Unit tests (fast tier) |
| `tests/process/` | Process tests: processes, builds or packs, servers, real waits |
| `tests/integration/` | Host-contract tests; every file must be listed in `scripts/host-contract-guard.ts` |

## Naming Conventions

- **Source files:** `kebab-case.ts` — e.g., `config-handler.ts`, `skill-loader.ts`
- **Test files:** `<module>.test.ts` — co-located under `tests/unit/`, mirroring `src/lib/`; a test that needs a process goes under `tests/process/` instead
- **Skill directories:** `skills/<kebab-name>/SKILL.md` — one directory per skill, fixed filename
- **Agent files:** `agents/<category>/<kebab-name>.md` — category is the subdirectory name
- **Functions:** `camelCase` — e.g., `findSkillsInDir`, `loadConfig`
- **Types/interfaces:** `PascalCase` — e.g., `SystematicConfigSchema`, `ValidationResult`
- **Constants:** `SCREAMING_SNAKE_CASE` for module-level constants — e.g., `SECURITY_OVERLAY_FIELDS`

## Where to Add New Code

- **New skill** → create `skills/<name>/SKILL.md` with `name` and `description` frontmatter fields.
  The `systematic:` prefix is auto-prepended if the name contains no colon.

- **New agent** → create `agents/<category>/<name>.md`. Choose an existing category subdirectory
  (`design`, `document-review`, `research`, `review`, `workflow`). Do NOT add a `model`
  field to frontmatter.

- **New config field** → add to `src/lib/config-schema.ts` (`SystematicConfigSchema`). If the field
  must be trust-protected (blocked from project-level config), add its name to `SECURITY_OVERLAY_FIELDS`.

- **New core module** → add `src/lib/<name>.ts`. Export only what other modules need. Add a
  corresponding `tests/unit/<name>.test.ts`, and register it on both gate-enforced surfaces: the
  `ARCHITECTURE.md` codemap and the matching module-table row in `src/lib/AGENTS.md`. If it is
  intentionally omitted from either, record it in that document's visible exclusions section
  instead. Verify both with `bun scripts/content-integrity.ts`.

- **New test** → `tests/unit/<module>.test.ts` for unit tests; `tests/process/<name>.test.ts` if it
  starts a process, builds or packs the package, starts a server, or waits on real time;
  `tests/integration/<name>.test.ts` only for host-contract tests (also list the file in
  `scripts/host-contract-guard.ts`). Use real temp directories for filesystem isolation.

- **New docs page** → `docs/src/content/docs/<section>/<name>.md` (or `.mdx`). Run
  `bun run docs:generate` first to ensure generated reference content is up to date.

- **New build/CI script** → `scripts/<name>.ts`. Wire it up in `package.json` scripts if it needs
  a named command.

- **New project-only command** (not shipped) → `.opencode/commands/<name>.md`.
