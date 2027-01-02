# Architecture

> Systematic provides compound-engineering loops (brainstorm, plan, work, review) for AI-powered development, delivered natively
> to three harnesses — OpenCode, Pi, and Claude Code — from one source tree.
> This document describes the high-level structure; for file locations and naming conventions see `STRUCTURE.md`,
> and for contributor guidelines see `AGENTS.md`.

## Bird's Eye Overview

Systematic ships as an npm package with two distinct parts:

1. **TypeScript source** (`src/`) — plugin logic, tools, config handling
2. **Bundled assets** (`skills/`, `agents/`) — Markdown content shipped alongside the compiled code

At runtime, OpenCode loads the plugin via its default export (`src/index.ts`): a plain object with a
string `id` and `setup` and `server` functions. One npm package serves both hosts: OpenCode v1
(1.18.29 and later) reads the `plugin` config key and calls `server`; OpenCode v2 (2.4.2 and later)
reads the `plugins` key and calls `setup`. A shared core (config loading, `buildAssetPlan`,
bootstrap composition, the skill resolver) feeds both adapters, and neither adapter imports the other.

The package has a second entry, `./tui` (`src/tui.ts`), which a TUI loads. On v2 it shows the
diagnostics the server part keeps, as toasts and through `/systematic-diagnostics`. On v1 it does
nothing: the server plugin sends the toasts.

A v1 host calls `server`, and the plugin registers these hooks:

- **`config`** — discovers bundled agents, skills, and commands, then merges them into the OpenCode
  config. Existing user config wins; Systematic fills in what's missing.
- **`tool`** — registers the `systematic_skill` tool, which lets agents load skill content on demand
  (an optional `arguments` string is text-substituted into `$ARGUMENTS`/`$N` placeholders via
  `substituteSkillArguments` in `src/lib/skill-resolver.ts`, or appended when none exist).
- **`tool.execute.before`** — registered only while the plan emits the orchestrator: refuses a `task` call whose `task_id` is
  not a child session of the calling session (`createResumeGuard` in `src/lib/child-control.ts`). With the orchestrator
  disabled it is absent and the plugin registers the five hooks it registers without it.
- **`tool.execute.after`** — restores the full `systematic_skill` output when OpenCode truncated it,
  unless the user set `tool_output` limits. Best effort; never blocks the host.
- **`experimental.chat.messages.transform`** — clears the prune placeholder flag on completed
  `systematic_skill` results in the request being assembled, so the model receives the stored body.
  Request-only: nothing is written to storage. Best effort; never blocks the host.
- **`experimental.chat.system.transform`** — injects a bootstrap prompt into the system message of a
  primary session (one with no parent) and suppresses title generation for internal agents.

The registered set is authoritative in `REGISTERED_PLUGIN_HOOKS` in `src/lib/opencode-v1.ts` (the OpenCode v1 adapter that `src/index.ts` calls); do not restate a count here.

A v2 host calls `setup(ctx)`. A v1 host also calls `setup` on an object default, with a reduced bridge
that has no `ctx.location` or `ctx.session`; `setup` returns at once there. On a real v2 context,
`setupOpenCodeV2` (`src/lib/opencode-v2.ts`) loads config once for `ctx.location.directory`, builds one
frozen snapshot (the asset plan plus the composed bootstrap), and runs the installers in order: tool
guard, skills, skill access, search, child control, agents, commands, bootstrap. The order is `INSTALLER_ORDER` in that file. Child control comes before the agents because a tool registration the host rejects withholds the orchestrator and its default (the tools register from the plan, and each replay adds them only while the agent transform did not find the orchestrator held by another plugin). Each
installer lives in its own module and registers through a native v2 domain, not a mutable config object:

- **toolGuard** (`opencode-v2-tool-guard.ts`) — runs first. One `ctx.tool.hook('execute.before')` refuses every tool call
  from a read-only agent that is not on its allowlist: read, grep, glob, skill, `systematic_search` and
  `systematic_skill`, plus the host's `webfetch` (where the host has it) unless the agent's
  planned `webfetch` rules deny the call's URL. The roles and seats may also call AFT's four read tools, a plugin
  tool with no namespace that a planned rule allows by exact name (never a reserved host or Systematic name),
  and a namespaced MCP tool the operator granted (never one in a host namespace: `opencode`, `automation`,
  `machine`, `browser` or `console_watch`, or any under one). A tool with no namespace passes only on a direct
  call, and a planned rule that names one of the built-ins and denies it refuses it. Who is
  read-only, and with which allowlist, comes from `read-only-policy.ts`: `connections-researcher` always,
  and `councillor` and every seat the plan emits. For the roles and seats, an agent of one of those names that
  another plugin defined first is the other plugin's: the agent transform records it and the hook leaves it alone.
  The researcher is the exception: an earlier definition of it is replaced, as "What enforces the researcher's tool limits" says.
  The hook runs for direct calls and for calls made from inside Code Mode, and a session-level allow rule
  does not reach it. The writer roles `designer` and `fixer` and the scouts `explorer` and `oracle` are guarded for dispatch only: they are
  refused `subagent`, the three child-control tools, `automation_create`, `automation_update`, `automation_resume` (an automation can start a child of its creator on each run, a resume runs a due one-shot at once, and an update can rewrite one to prompt another session), `opencode_session_create`, `opencode_session_prompt` and `opencode_session_interrupt` (the host's own tools that start, instruct or stop another session), because their own `task` deny is an agent rule that
  a permissive session lifts, and nothing else of theirs is refused (shell, write and edit stay with their
  agent rules). Other agents are left alone. If the hook cannot register, every guarded agent (these roles
  included) is left out of the plan.
- **agents** (`opencode-v2.ts`) — one `ctx.agent.transform` creates the planned agents. Permissions go
  through `opencode-v2-permissions.ts`, which turns the plan's ordered triples into v2
  `{action, resource, effect}` rules and appends them to the host defaults.
- **skills** (`opencode-v2-skills.ts`) — `ctx.skill.transform` registers the enabled bundled skills so the
  host's own `skill` tool lists and loads them. `systematic_skill` is ported through `ctx.tool.transform`
  because the host tool takes only an id and cannot pass `$ARGUMENTS`. The host cuts tool output at 2000
  lines or 50 KiB after the plugin returns it, so the full text is kept by call id and put back in the
  `context` hook. A bundled skill whose id is already registered is not added. From OpenCode 2.7.0 the
  user's own disk skills are registered by then, so a copy in a project, home or user config skill folder
  is left alone without a notice; anything else raises `skill-name-taken`.
- **search** (`search-tool.ts`) — `ctx.tool.transform` registers `systematic_search` with
  `codemode:false`, unless `search.enabled` is false or another plugin already holds the name. A second
  definition, `search` in the `systematic.code` namespace, is the Code Mode catalog copy that a script
  calls as `tools.systematic.code.search`; a `context` and a `compaction` hook delete its id from a
  request's direct tool list, which an agent that denies `execute` would otherwise be offered. The hooks
  register first, the copy is added only if they did, and they act only while Systematic's own copy is the
  registered one, so a tool another plugin holds under that id is left in place.
- **commands** (`opencode-v2-commands.ts`) — `ctx.command.transform` registers the planned commands. A v2
  command receives only the typed text, so the module expands `$ARGUMENTS` and positionals itself and
  submits one prompt on the invoking session. It never runs `!`-backtick blocks. A v2 plugin command cannot
  choose an agent or model, so a bundled command that declares `agent`, `model` or `subtask` is refused with
  an error instead of being half-honored. A discovered skill's fields are dropped with a note and the skill
  is never refused.
- **bootstrap** (`opencode-v2-bootstrap.ts`) — one instruction entry (`systematic.bootstrap`) per primary
  session (one with no parent), put from the `prompt` hook.
- **skillAccess** (`opencode-v2-skill-access.ts`) — three hooks that let `read`, `grep`, `glob` and four read-only code tools reach the packaged
  `skills/` directory without asking. A pair of `ctx.tool.hook('execute.before')` and `execute.after` records which tool
  a call is (and, for `read`, the file path its input names); one `ctx.permission.hook('evaluate')` then turns an `ask`
  for `external_directory` into `allow` when every resource resolves, by real path, inside the real
  `<packageRoot>/skills` (itself required to be a real child of the real package root), the call is a read-class tool
  and, for `read`, the file itself resolves inside it too (a file symlink that leads out keeps its ask). A `deny`, a call it
  cannot identify and every other tool (`write`, `edit`, `shell`, a plugin's own) keep their result. It exists because a
  rule published on an agent is evaluated before the user's top-level rules and loses to a user rule that asks for every
  external directory. A path the file system will not resolve (other than a missing one) is never inside, a location with a workspace id registers nothing, and a host without the hook registries is reported and the directory asks as before.
- **roleAccess** (`opencode-v2-role-access.ts`) — one `ctx.permission.hook('evaluate')` for the host API route. A Code
  Mode script's `fetch("opencode:///api/...")` is not a tool call, so the tool guard never sees it; the host checks it as
  `opencode_api` on `METHOD /api/path` (from 2.7.0). For every bundled agent whose own definition denies dispatch the
  hook turns that request into a deny, unless the agent's Systematic rules name `opencode_api` and allow it (a bare `*`
  allow does not). The plan also emits an `opencode_api` deny before the overlays; a session allow lifts that rule and
  not the hook. It registers for workspace locations too, never throws (a fault refuses the request it was deciding),
  and a hook that does not
  register is reported, with the deny rule left in place. A host with no permission hook is left alone, silently.
- **sketcher** (`opencode-v2-sketcher.ts`) — one `context` hook that acts only on a request whose agent is
  `sketcher` and whose system text holds the bundled agent's composed prompt. It keeps the tool keys the
  `sketcher.tools` setting selects and the offered ids `sketcher.extra_tools` lists, cuts the bootstrap entry
  (and, for `shell`, the Code Mode catalog entry) from the system text by exact text, and reports a setting
  the host cannot offer once per session. It also reports a listed id the request does not offer, once per
  session per id, and, under `execute` or `both`, an MCP server that stays out of Code Mode and lost tools,
  once per session per server. For the
  same requests it inserts one meter line per finished `sketcher` step after that step's tool results, built
  from `ctx.session.context` and never stored; a failure there leaves the messages as they were and is
  reported once per session. A `sketcher` with another prompt, and every other agent, is left alone. It
  installs before the agents installer outside the never-throw wrapper; if the hook does not register,
  `sketcher` is left out of the plan.

Two rules hold across the v2 adapter. An invalid user-level `systematic.json` (user, user.local,
custom, custom.local) rejects `setup` with the same `Invalid Systematic config in <path>` message v1
throws, and the host then logs that the plugin failed to load and carries on without it. An invalid
project file never does: the loader skips it with one warning. Everything else is guarded: a throwing transform disables the whole
plugin and a throwing hook breaks the turn it runs in, so every ordinary installer and every callback it
registers runs through `createSafeGuard`, which reports to `console.error` with a `systematic:` prefix and
never throws. The tool guard is the one exception and fails closed: it installs first and outside that
wrapper, and if its registration fails, setup reports one line and leaves the read-only agents out of the
plan, so they are never callable without their allowlist.

The plugin builds no workflow guard: it registers no workflow tools and no guard hooks, and takes no
repository snapshot. A `workflow_guard` key in config is still accepted and has no effect, and each file
that carries it logs one warning per load.

The CLI (`src/cli.ts`) is a separate entry point; `systematic --help` lists its commands. It does not
participate in the plugin hook lifecycle. `setup --harness opencode|pi` performs project-local,
atomic, idempotent config writes for those two harnesses; Claude Code has no equivalent CLI setup
step because it is delivered as a prebuilt plugin (see below), not a runtime config write.

Systematic is delivered to three harnesses from this same source tree, with different packaging per
harness:

- **OpenCode** — the npm package itself is the OpenCode plugin, loaded directly via its default export.
  On v1 (1.18.29 and later) it goes in the `plugin` array; on v2 (2.4.2 and later) it goes in the
  `plugins` array. Older v1 and v2 versions are unsupported and get no shim. `setup --harness opencode`
  writes only the v1 key.
- **Pi** — the same npm package, loaded as a Pi extension via `setup --harness pi`, which writes an
  entry into `.pi/settings.json`. The package also declares `pi.subagents.agents`, pointing at
  `dist/pi-subagents/agents/`. `scripts/build-pi-package-agents.ts` generates that directory at build
  time from the same render as the persona export, so pi-subagents 0.22 or newer loads the curated
  personas from an installed package as plain defaults. Overlays reach a persona only through the
  opt-in export, whose local files outrank the packaged ones; `src/pi.ts` warns once at startup when
  an overlay or a disable cannot reach the packaged files.
- **Claude Code** — a separate, self-contained plugin bundle built in CI from `skills/` and `agents/`
  by `scripts/build-claude-code-plugin.ts`. The build flattens agent personas, composes an output
  style from the using-systematic skill body, the worktree placement rule and the Claude Code
  profile, emits a declarative `SessionStart` hook, and translates internal identifiers
  (`ce:<name>` for skills, a backticked bare `<agent-stem>` for agents) into Claude Code's
  plugin-namespaced form. The
  generated bundle is never committed to `main` — CI publishes it to the orphan
  `claude-code-plugin` branch when a release is published. Users install it through Claude Code's
  plugin marketplace, pointed at `.claude-plugin/marketplace.json`.

## Codemap

Coarse module pipeline, roughly in dependency order:

```
Config loading
  src/lib/config.ts          — loadConfig: JSONC loading, layered merge (user < user.local < project < custom < custom.local); the project file is read from the repository root
  src/lib/diagnostics.ts     — host-neutral diagnostic record: the line, its class (`fixable`/`degraded`/`none`) and identity, and the bounded once-per-problem-and-project claim; every emit site on an OpenCode v1 or v2 path passes a class, and printed text is unchanged
  src/lib/opencode-v1-diagnostics.ts — the OpenCode v1 sink: each diagnostic goes to the host log, to standard error unless the screen is interactive (the local TUI's worker, or `--mini`), and, when fixable or degraded, to one paced toast per problem and project; nothing is awaited and nothing it does reaches the caller
  src/lib/config-schema.ts   — SystematicConfigSchema (Zod), validateConfig, SECURITY_OVERLAY_FIELDS
  src/lib/config-protected-fields.ts — CONFIG_PROTECTED_FIELD_PATHS: dependency-free (imports nothing), shared verbatim by config.ts and capability-snapshot.ts so the two never drift
  src/lib/connect-config.ts  — the user-only `connect` block for `ce:connect`: `loadConnectAllowList` reads the four user-level layers with plain guards (no zod; the helper bundle inlines `jsonc-parser`), merges `allow_projects` by union, `groups` (name to member list, shape-checked only) by name with a later layer replacing a same-named group whole, and `pins` (`{ project, upstream, file, key }`, shape-checked only; `unionPins` is a plain union with no conflict logic, which `begin` decides after resolving each project) by union, fails closed so a bad block contributes no entries, groups or pins, and refuses a custom config directory inside a checkout or an allowed root (a directory counts as a checkout when it or an ancestor holds a `.git` file, a `.git` symlink or a `.git` directory with a `HEAD`; an empty `.git` directory does not); `resolveAllowEntry` says why an entry matched no project (`stale`, `not-a-repository`, `not-main-root`, `not-absolute`, `unreadable`); `HOST_SUPPORT_TABLE` lists one floor per host, the lowest version with evidence that the shipped agent's tool limits hold, each row naming its proof (the table is the one place the floors live, and rows do not follow the host pins). `checkHostSupport` supports a floor and any newer same-major release, and refuses an older version, a prerelease, a higher major version, an unknown host, an unreadable version and a pair on `KNOWN_BAD_HOST_VERSIONS`. The evidence is: a real-host deny test for OpenCode v1 and v2, a test of the allowlist reaching the delegate session for Pi, and a recorded manual observation for Claude Code. Imports only `jsonc-parser`, node builtins, `opencode-config-dir.ts`, `search-bounded-read.ts` and `search-project-identity.ts`; project config is never read
  src/lib/connect-evidence.ts — the evidence boundary for `ce:connect`: `inventoryProject` resolves an allow entry to a main checkout, lists the index with hardened `git ls-files`, drops symlinks (120000) and submodules (160000), keeps eligible corpus, workflow, config (the extensionless `Dockerfile`, `Makefile` and `Caddyfile` at any depth included) and code files up to provisional `CONNECT_BOUNDS` caps, filters ignored paths with `check-ignore`, and hashes each file within a cap; `runGit` runs only `ls-files`, `cat-file` and `check-ignore` with `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.untrackedCache=false`, a scrubbed environment and `GIT_OPTIONAL_LOCKS=0`; `readContainedFile` lstats every ancestor and the final component, opens with `O_NOFOLLOW` and compares dev/inode; `checkCitation` returns `passed`, `not-in-span` (with `foundElsewhere`) or `unchecked` for an explicit (path, span, symbol), and `reportProjectCitations` flags a project with no path-and-line citations `unsupported`. Imports only node builtins and `connect-config.ts`
  src/lib/connect-state.ts    — run state for `ce:connect` under a state root (directories 0700, files 0600; refused when it is a symlink, sits in a checkout or sits in an allowed project): the lock is a directory made with `mkdir` whose holder file (pid, process start time, `crypto.randomUUID` nonce) is renamed into place, reclaimed only when the holder is dead or its pid was reused, by renaming the stale directory aside and checking the moved nonce (a start time that cannot be read means busy; a holderless lock is reclaimable after ten minutes; `forceUnlock` is the manual escape); `publishRun` stages `runs/<id>.tmp/`, renames it to `runs/<id>/` as the commit, then rewrites `ledger.json` with temp-and-rename; `pruneRuns` removes runs older than 30 days and leftover staging directories and never the ledger; the ledger keeps candidate identity (kind, target, source role and path, rule id; a `code-mismatch` adds its reason and a hash of its claim excerpt), the recorded evidence files with their fingerprints, source and target-evidence fingerprints, status and reason, no excerpt text, plus rule coverage (rule id, learning hash, run id and time, and the run's selection id when it had one; written in the same ledger rewrite as the commit, kept only for rules the run indexed in its own selection, removed with `clearLedger`; a record is unique by selection and rule, a run with no selection owns the records that carry no selection, and a version 1 ledger reads as version 2 and is replaced by one on its first write while any other version is unreadable and never replaced); `readRunRecord` reads a kept run's bounded `run.json`; a CI workflow marks a run by writing `ci-run.json` into the state root (`{"version":1,"marker":"<name>"}`, read through the contained reader, and any other shape or a symlink means no CI run), and `writeInvocationRecord` then leaves `invocation.json` (owner-only, temp-and-rename, named fields only) with the marker, the phase (`begun` or `terminal`) and the outcome, which `readInvocationRecord` reads back; `insertImportRun` takes the lock, hands a plan the ledger and the kept `import-` runs, and publishes the run the plan returns the way `publishRun` does with no coverage (a plan that returns nothing leaves the state root as it was, and a busy lock writes nothing); `classifyCandidate` turns that into new, suppressed, reopened ("sources changed", "target changed" or, for a `code-mismatch` whose evidence file changed or is gone, "evidence changed") or unresolved; an entry written new or reopened stores its optional `revision` (12 hex characters of a hash of its source, target-evidence and recorded-evidence fingerprints; the same content always has the same revision, and the shipped reader ignores the field), and `decideLedgerEntry` can refuse a decision made against another one (`stale-revision`). Imports only node builtins, `connect-config.ts` and `connect-evidence.ts`
  src/lib/connect-repo-identity.ts — the portable identity of a checkout for `ce:connect`: `isGithubOwnerRepo` is the one shape rule for an `owner/repo` that is printed into a command, put in an API path or recorded as provenance (the helper's `import` request, the render request's `repo` and the identity below all use it); `readRepoIdentity` reads `.git/config`, `.git/HEAD`, a loose ref and `packed-refs` through `readContainedFile` and returns the lowercase `owner/repo` of the first `url` of the origin remote and the commit HEAD names (a detached hash, or a branch resolved through its loose ref and then `packed-refs`); `normalizeGithubRemote` reads only the https, `git@github.com:` and `ssh://` forms and drops userinfo, so no credential reaches a run record; a root whose `.git` is a file or a symlink, another host, an unborn branch or an unreadable file leaves the field absent. `readTagAtHead(mainRoot, head)` names the one tag whose commit is HEAD, or `unknown`, from `.git` files alone: it walks `refs/tags` with `lstat` on every entry (no symlink, no leaving the directory, entry-count and depth caps), matches a loose lightweight tag by id, inflates a loose annotated tag object under size, count and total-byte caps, and matches `packed-refs` lines by id or by the peeled `^` line. No tag, several tags, a tag object that is not a readable loose object (in a pack, oversize, nested, malformed), a cap reached and a name outside `TAG_NAME_PATTERN` (letters, digits, `.`, `_`, `+`, `-` and `/`, at most 64 characters) all give `unknown`; a clone made with `--no-tags` is always `unknown`. No git process and no network. Imports only node builtins, `connect-evidence.ts` and `connect-config.ts` (which now defines `isGithubOwnerRepo` and which this module re-exports)
  src/lib/connect-pins.ts    — dependency pins for `ce:connect`: `readPinValue(root, file, key)` reads one pin value live from a project's working tree through `readContainedFile` (safe relative path, no symlink, default size cap), parses JSON or JSONC with `jsonc-parser`, and walks the dotted key one segment at a time, each step needing a plain object and an own property (`Object.hasOwn`), so an array, `null`, `__proto__` and `constructor` never resolve. Only a string that passes `PIN_VALUE_PATTERN` (`^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$`) is returned; any other value is rejected, never cleaned. There are two named charsets: `TAG_NAME_PATTERN` (in `connect-repo-identity.ts`) allows `/`, because a tag such as `release/1.2` is a real nested ref, and `PIN_VALUE_PATTERN` does not, because a pinned version names no path. A failure is one fixed code (`pin-file-missing`, `pin-file-too-large`, `pin-file-invalid`, `pin-key-absent`, `pin-value-invalid`) and carries no file content. `resolvePins(pins, projects, readers?)` turns the declared pins into the `begin` answer's `pinHints` (a map from project key to lines) and `pinNotes`: a pin matches only a project the run selected and scanned, by its allow-list entry as written and then by its resolved root, and a path a pin declares is never resolved. It groups the matched entries by (resolved root, upstream, key), drops a group whose entries name different files with one `pin-conflict` note, finds the selected checkouts whose `origin` equals the lowercase upstream, and opens nothing until one matches. It then reads the pin value once and each checkout's tag, and renders one fixed line per pair from slots that passed their charsets, naming both projects by the roots the `projects` block lists (`/` plus `[A-Za-z0-9._/-]`, at most 256 characters, else a `pin-value-invalid` note and no line for that pair); a checkout with an unknown tag still gets its line. The line ends with a constant sentence that tells the researcher to check claims about the upstream at both versions and to report a `code-mismatch` with reason `unscoped`. Lines are sorted byte-wise by pinning key, upstream, key and checkout key and capped at `MAX_PIN_HINTS` (8); notes are capped at `MAX_PIN_NOTES` (8). A cut adds `hints-truncated` or `notes-truncated`, which carry no key or count. A note is `{ code, project? }` with a project key only: `pin-file-missing`, `pin-file-too-large`, `pin-file-invalid`, `pin-key-absent`, `pin-value-invalid`, `pin-conflict`, `hints-truncated` and `notes-truncated`; it never degrades a run and never echoes a path, key, value or upstream. `readPinNotes` re-checks the notes of a stored snapshot, and `renderPinsLine` writes the fixed `Pins:` summary line. May import only node builtins, `jsonc-parser` and sibling connect modules; never zod, `config.ts` or `config-schema.ts` (the helper bundle inlines it)
  src/lib/connect-provenance.ts — the provenance decision of a named `ce:connect` fetch: `verifyProvenance({referencedWorkflows, status?})` takes the text of an attempt's `referenced_workflows` and, when the commit was compared, the compare status. It refuses (`provenance-unprovable`) a value that is not JSON, not a list or empty, an entry with no string `path`, two matching entries, a `sha` that is not 40 lowercase hex characters and any status but `behind` or `identical`; it refuses `not-a-connect-run` when no entry's path, before the `@`, is `<owner>/<repo>/.github/workflows/connect.yaml` with the owner and repository equal to `marcusrbrown/systematic` without regard to case and the file path exact; otherwise it answers `selected` with the `sha` (no status given) or `accepted` (a status that proves the commit is in `main`). The verdict is a status, a reason or a hash and never any of the input. Pure: no network, no file, no state. Imports nothing, because the helper bundles it
  src/lib/connect-import.ts   — the `import` side of `ce:connect`: `readImportRecord` opens only `run.json` of a downloaded directory (resolved once to a real path, read through the contained reader: a missing record, a symlink, a non-regular file and a record over 2 MiB each get their own reason) and `parseImportRecord` checks the schema version, the project list (each root absolute, each key equal to the key of its root, each `repo` and `commit` well formed) and the candidate count; `mapProject` matches a recorded `owner/repo` to exactly one allowed local checkout (none, two or more, and a project with no remote each refuse the candidates that depend on it); `verifyRecord` checks each candidate on its own: the recorded id must match a recomputation from the recorded roots, with a `code-mismatch`'s reason and claim hash (so an edited record is detected, and the id is then discarded; an evidence project with no allowed local checkout is refused with a remedy line), the paths must be safe (sources and counterevidence under `docs/solutions`, `docs/plans` or `docs/brainstorms`), the recorded rule id must belong to one of the candidate's sources, every cited file must be tracked, a regular file and have the recorded fingerprint (a changed file is refused by name), and the candidate is rewritten with local roots and a local rule id and passed through `checkCandidate`, so excerpts, spans, text caps and counts are the ones a local run applies; the candidate id, roles and target root come out of local roots; refusals carry a fixed reason and text, and a title only after display cleaning. Renders the import digest and the chat summary with the quoting and promotion lines a local run uses. Imports only node builtins and the `connect-*` modules; never zod, `config.ts` or `config-schema.ts`
  src/lib/connect-ci.ts       — the CI side of `ce:connect`: one module defines the report a scheduled run posts and reads the ticks left on it. `renderReport` (the `render-report` op) writes `report.md` from the ledger's open candidates that have a bundle for their live revision, oldest first, as many as fit under 60,000 characters (whole blocks only, with a count of the hidden ones, which stay open); the others are counted and at most 20 ids named, oldest first, in one trailing `## No verified details` section that is outside the manifest and counted in the cap (the rows fit into the cap minus the section, and its id list shrinks, down to a count-only line, if the oldest row would not fit beside it); each candidate gets a heading, a fetch line for the GitHub run that found it (bare `<run>.<attempt>` for Systematic, and `<owner>/<repo>:<run>.<attempt>` when the render request's `repo` names any other caller, because a bare word always means Systematic; a code mismatch adds its reason and each evidence as `project:path:span:HEAD`), its text in a fence and two generated checkbox lines inside one delimited section, and the body carries a `connect-manifest` marker whose hash names the ids that have boxes. The text of each open candidate is kept in `ci-payloads.json` (bounded, display-safe fields, deleted when the candidate is settled, first-shown date and originating run kept) because the ledger holds none, and the manifests of the last fourteen reports in `ci-manifests.json`, which a render adds to and never replaces, so a report whose post failed still resolves its ticks against its own manifest. The run record, the invocation record, both stores and the body are untrusted input: bounded reads, typed fields, unknown keys dropped (a manifest with an unknown key or a wrong hash is refused). Model text is neutralised (control characters stripped; `@`, `#n`, `GH-n` and comment delimiters broken with a zero-width space) and fenced with a fence longer than any backtick run inside it. `applyTicks` (the `apply-ticks` op) parses only generated checkbox lines inside the one section and outside any code fence, resolves them against the manifest the body names, and records a tick through `decideLedgerEntry` only when the id is in that manifest and the candidate is open; both boxes ticked is a conflict, a repeat is skipped, an id the ledger does not know is reported as unresolved, and a body whose manifest is missing resolves nothing. Neither operation reads the network or the clock. Imports only node builtins and the `connect-*` modules; never zod, `config.ts` or `config-schema.ts`
  src/lib/connect-helper-core.ts — the deterministic core of the `ce:connect` helper: `extractRule` indexes a learning's title, `applies_when`, Guidance and Prevention sections (line bounds, truncation flags, missing sections and frontmatter parse errors reported); a rule id depends on project and path only, so an edited learning keeps its id; `parseBatch` reads one rule family's report; `checkCandidate` publishes a candidate only when every path is a tracked, contained file of an allowed project, every fingerprint equals the hash taken when the run began, every excerpt is verbatim in its file, every code citation still holds and the rule id is one the index issued (a vanished source is `unresolved`, not dropped); a `code-mismatch` candidate names one learning in the target and a `stale` or `unscoped` reason, carries span-checked `counterevidence` from any allowed project, and is held to provenance only, since the helper cannot see a version, a pin or what the text means, and the digest and handoff show each evidence project's checkout HEAD and the evidence to recheck; `planOffer` orders every indexed rule (never covered or changed first, then least recently covered, counting only the coverage of the run's selection; round-robin across projects, then path) and offers the head of that order as the run's slice; for a run with a recheck window it puts never covered before changed, and offers an unchanged rule only once its coverage is the window old, so the slice can be short or empty, `checkCoverage` requires every offered rule in a complete batch and every project that holds a learning touched (a rule not offered, and a project read only as evidence, are not degrade reasons), `sweepProgress` and `renderSweepLine` report how much of the index is covered; `resolveSelection` turns the `group:` and `projects:` words of a request into the projects a run reads (pure: it takes the groups, the resolved allow list and a member resolver; it only narrows the allow list, removes identical repeats, refuses conflicts, unknown names and group members off the allow list, and `selectionIdFor` hashes the sorted project keys); `findRecorded` is the deterministic "already recorded" test (a target learning that cites the same source or names the rule id; the ledger decides a `code-mismatch` instead, because its source is the target's own learning); `renderDigest` renders all free text as block quotes and excerpts in fences longer than any inside, control characters stripped; the work-directory helpers keep a run's snapshot and the researcher's batch files at 0700/0600. Imports only node builtins, `frontmatter.ts` (js-yaml), `connect-evidence.ts` and `connect-state.ts`; never zod, `config.ts` or `config-schema.ts`
  src/ce-connect-helper.ts   — the entry of the generated `ce:connect` helper (`skills/ce-connect/scripts/connect.mjs`, bundled by `scripts/generate-ce-connect-helper.ts`): `begin` (selection words resolved against the allow list and the user's groups, host check, lock, prune, inventory, rule index, citation report, provenance scan, then the pin hints: its answer carries `pinHints`, keyed by project key, and `pinNotes`, and every `rules.tsv` line ends with its rule's project key), `validate`, `publish` (or abort), `decide` (it may carry the `revision` the digest showed for the candidate, and a candidate with other evidence is refused as `stale-revision`), `import` (a scheduled run's downloaded record checked against local checkouts, then inserted as an `import-` run under the lock; nothing is written until the record, the request and every candidate have been read, and it never touches coverage), `render-report` and `apply-ticks` (the report a scheduled run posts and the ticks left on it, in `connect-ci.ts`), `allowed-origins` (read-only: the lowercase GitHub origins of the allowed checkouts, the origins two or more checkouts share, and whether the configuration was unreadable; it takes no lock, writes nothing and prints no path), `verify-provenance` (read-only: decides the provenance of a named fetch from the text `gh` printed, in `connect-provenance.ts`; the text is its stdin and an optional `--status <compare status>` its only argument, it answers the commit to compare (`stage: selected`) or, given the compare status, accepts it (`stage: accepted`), and a refusal is `provenance-unprovable` or `not-a-connect-run`; it takes no lock, reads no network or configuration, writes nothing and prints no path), `idle-run` (only in a run with the workflow's `ci-run.json`, no request: with no rule due it records the run under the lock with no host and no batch; with rules due it writes nothing; it holds the lock under its own pid, unlike the turns of an agent run) and `ledger show|clear|unlock`; each call is one JSON request on stdin and one JSON line out (`verify-provenance` takes the raw `gh` text instead of JSON), and the lock holder is the nearest non-shell ancestor because the helper exits after each call; the researcher's batch is a file in the run's work directory, read as a regular file through the bounded reader

Asset discovery
  src/lib/walk-dir.ts        — walkDir: recursive directory walker (foundation for all discovery)
  src/lib/skills.ts          — findSkillsInDir, SKILL_FRONTMATTER_FIELDS
  src/lib/agents.ts          — findAgentsInDir (category derived from subdirectory name)
  src/lib/commands.ts        — findCommandsInDir (backward-compat; project .opencode/commands/ only)

Supporting utilities
  src/lib/frontmatter.ts     — parseFrontmatter: YAML extraction (most-imported function)
  src/lib/agent-colors.ts    — isValidAgentColor, OPENCODE_AGENT_COLOR_TOKENS
  src/lib/validation.ts      — agent config validation + type guards

Shared asset plan (host-neutral)
  src/lib/asset-plan.ts      — buildAssetPlan: agents, commands, enabled skills and ordered permission triples from loaded config + bundled assets; never touches a host config object. An agent's rules are a list in written order (frontmatter, category, agent); v2 receives it less repeats, and the v1 adapter lowers it: a rule named `*` is copied into a named entry written before it, and with no `*` rule the output is the grouping by name. It also keeps that grouping, with a warning, when a copy is needed and two names can match one tool (a wildcard name that may match another name, two wildcard names, or names that differ only by case), an integer-like pattern would be reordered, or the copies would change a deny of the host's tool-output directory. On each of those paths a tool name whose last written rule denies it outright, with no later rule that can apply to it, is emitted last so that the deny holds; an integer-like name is the exception, because the language lists it first. When two names that can match one tool have rules written in between each other and neither ends on such a deny, the output is unchanged and the same warning is given.

OpenCode v1 adapter
  src/lib/opencode-v1.ts     — createOpenCodeV1Hooks: the five v1 hooks and the REGISTERED_PLUGIN_HOOKS inventory; takes the package root from the entry point; sends the plugin-start and hook diagnostics through opencode-v1-diagnostics.ts

OpenCode v2 adapter
  src/tui.ts                 — the package's `./tui` entry, one module for both hosts (`{ id, tui, setup }`), built on its own with no chunk shared with the server entry and no runtime import of a host package; `tui` is the v1 no-op (v1 toasts come from its server plugin) and `setup` adapts the v2 context to `src/lib/tui-diagnostics.ts`
  src/lib/opencode-v2.ts     — setupOpenCodeV2: loads config once, builds one frozen snapshot (asset plan + bootstrap content), runs the per-domain installer slots in order, tool guard first; every installer except the tool guard runs through createSafeGuard; installAgents registers the planned agents through one ctx.agent.transform; invalid config rejects; registers the diagnostics RPC first and hands every emit site the location's reporter
  src/lib/diagnostic-toast.ts — the words of a diagnostic toast (short paths, no `See <url>` sentence, the length limit, one problem or a summary), used by the v1 server sink and the v2 TUI part
  src/lib/tui-diagnostics.ts — the v2 TUI part's behavior over a small host interface: pull the viewed project's list, toast each new problem once per server start, and show the list on `/systematic-diagnostics`; bounded retries, and nothing throws into the host
  src/lib/opencode-v2-diagnostics.ts — the OpenCode v2 list for one location: each diagnostic goes to standard error as before and is kept (last 200 lines, and up to 100 distinct fixable or degraded notices with their full lines) with a server-process epoch; defines the plain JSON Schema RPC (one `diagnostics` method, one empty `changed` event) the `./tui` part pulls; nothing is persisted
  src/lib/opencode-v2-tool-guard.ts — installToolGuard: one execute.before hook that refuses any tool call from a read-only agent that its policy does not admit (the base tools and `webfetch`; for the roles and seats also AFT's read tools and operator-granted tools), direct or from Code Mode, whatever the session's permission rules say; the guarded agents and allowlists come from read-only-policy.ts, and `designer`, `fixer`, `explorer` and `oracle` are refused dispatch only
  src/lib/child-control.ts — child control for the orchestrator: `createChildControl` (host-neutral: ownership by `session.get` `parentID`, one fixed refusal for a confirmed foreign or unknown child and a different "could not be verified" answer, with one retry allowed, when the lookup itself failed, a deadline on every host call, results that say only what is known, no resend of an uncertain write), a v1 port and a v2 port, the three tools `systematic_task_message`, `systematic_task_status` and `systematic_task_cancel` for each host, the v1 `tool.execute.before` resume guard and the v2 `installChildControl` installer; registers only while the plan emits the orchestrator; imports no `@opencode-ai/*` module at runtime
  src/lib/slim-preflight.ts — createSlimPreflight: the v1 config hook's check for `oh-my-opencode-slim` in the host's merged `plugin` list (a package name with or without a version or tag, or a local path whose basename or nearest package.json name is Slim); with the orchestrator emitted it writes one warning per plugin init naming the declaration and both fixes (remove Slim, or disable Systematic's agents with `disabled_agents`), and never blocks; reads no package cache; imports only node builtins
  src/lib/orchestrator.ts — composeOrchestratorPrompt: the orchestrator's system prompt, built once per host at init from the agent file body, the council roster (seats in sorted order with providers, shared-provider groups marked), a host section naming only that host's child-control tools, and the operator's routing append; pure, no date, id or count, so the prefix is the same bytes every turn; imports nothing at runtime
  src/lib/sketcher.ts — composeSketcherPrompt: the `sketcher` agent's system text, built once when the plan is built from the agent file body with the tool line for `sketcher.tools`, then a skills block (enabled bundled and user skills, project skills only with `sketcher.project_skills`; one entry per name; skills that opt out of model invocation or that the user's `skill` permission rules deny are left out); pure, so the text is the same bytes every request; imports nothing at runtime
  src/lib/read-only-policy.ts — the one source of who is read-only (researcher, `councillor`, every seat) and what each may call; v1 turns it into explicit denies after overlays for the orchestration roles and seats only (the researcher's v1 permissions are its own frontmatter plus the operator's overlays, as before), v2 into the guard's allowlist and its grant rules for plugin and MCP tools; imports nothing at runtime
  src/lib/opencode-v2-skills.ts — installSkills: registers the enabled bundled skills via ctx.skill.transform, ports systematic_skill through ctx.tool.transform, and restores the host-truncated skill output in the context hook (from memory, and after a restart from loads kept, best effort, in the plugin's `ctx.storage`)
  src/lib/opencode-v2-skill-access.ts — installSkillAccess: the `evaluate` permission hook and the tool tracker behind it; `allowsSkillAccess` is the pure decision (action `external_directory`, effect `ask`, every resource a wildcard-free directory glob whose real path is inside the skills root, source call a `READ_CLASS_TOOLS` tool, and for `read` an absolute input path whose real path is inside it), `skillsRootOf` resolves the skills root and refuses one that leaves the package, `isInsideSkillsRoot` compares real paths, `createToolTracker` maps session, message and call id to the tool name and, for `read`, its path
  src/lib/opencode-v2-role-access.ts — installRoleAccess: the `evaluate` permission hook that refuses a script's host API request (`opencode_api`) to a bundled agent barred from dispatch; `allowsHostApiRequest` is the pure decision over the agent's Systematic rules (the last matching rule that names `opencode_api` must allow, and no later blanket deny or ask)
  src/lib/opencode-v2-commands.ts — installCommands: registers the planned commands through ctx.command.transform; expands arguments and submits one prompt on the invoking session; refuses a command that declares agent, model or subtask, which v2 plugin commands cannot route; never runs !-backtick blocks
  src/lib/opencode-v2-bootstrap.ts — installBootstrap: puts the composed bootstrap as one keyed instruction entry per session from the prompt hook; OPENCODE_V2_USAGE_TEMPLATE names only tools registered on v2; an entry over 256 KiB is skipped with a diagnostic
  src/lib/opencode-v2-sketcher.ts — installSketcher: the `context` hook for a bundled `sketcher` request (agent `sketcher` and its composed system text); decideSketcherRequest is the pure choice of tool keys kept (the `sketcher.tools` selection plus the offered `sketcher.extra_tools` ids) and instruction entries cut, the hook reports missing ids and removed direct-only MCP servers, cutInstructionEntries removes an entry by its exact text, and the same hook inserts the meter lines; fails closed, so a hook that does not register withholds the agent
  src/lib/sketcher-meter.ts — the `sketcher` meter line in FreeHand's format: readMeterSteps reads the stored assistant steps, buildMeterLines renders one line per finished step of one agent from step data alone, placeMeterLines puts each line after the tool messages that answer its step; pure, so a line has the same bytes on every later request and after a restart; imports nothing at runtime
  src/lib/opencode-v2-permissions.ts — translatePermissionRules: ordered permission triples to v2 {action, resource, effect} rules (bash to shell, task to subagent, doom_loop and lsp dropped)

Config handling (plugin config hook)
  src/lib/config-handler.ts  — createConfigHandler: builds the asset plan, folds its ordered permission triples into the v1 map, merges the result into OpenCode config

Skill tool (plugin tool hook)
  src/lib/skill-loader.ts    — loadSkill: content loading + XML wrapping
  src/lib/skill-tool.ts      — createSkillTool: systematic_skill tool factory; createSkillToolDescriptor: the same tool as a zod-free JSON Schema descriptor for OpenCode v2; SkillOutputStore (put, take, peek)

Bootstrap injection (plugin transform hook)
  src/lib/bootstrap.ts       — getBootstrapContent (body, usage template, worktree placement rule, harness profile), composeBootstrapContent (host-neutral entry taking a profile name and usage template), readWorktreePlacementRule, INTERNAL_AGENT_SIGNATURES

Config overlays and validation
  src/lib/agent-overlays.ts — buildBundledAgentInventory, validateAgentOverlays, resolveAgentOverlaySet
  src/lib/routing-resolver.ts — resolveRouting: per-target/harness model+qualifier precedence and legacy pi_subagents.thinking fallback

Supporting utilities
  src/lib/bundled-names.ts        — generated bundled agent and skill name sets for typed config validation
  src/lib/capability-snapshot.ts  — normalize and serialize capability and config-observation snapshots
  src/lib/removed-names.ts        — compatibility lists of removed bundled names and removed config keys accepted by config validation

Skill discovery and resolution
  src/lib/discovered-skills.ts — discover user and project skills across external and OpenCode config roots
  src/lib/skill-catalog.ts     — build and render the filtered bundled skill catalog
  src/lib/skill-resolver.ts    — resolve bundled skills and build shared skill-tool output

Pi adapter
  src/lib/agent-resolver.ts        — flatten bundled agent personas into Pi's runtime catalog and resolve tool allowlists (read-only built-ins plus `systematic_search`)
  src/lib/pi-delegate-session.ts   — construct isolated in-memory Pi delegate child sessions (parent-supplied `customTools` pass through; re-entry guarded)
  src/lib/pi-delegate-tool.ts      — create the bounded sequential `systematic_delegate` tool
  src/lib/pi-subagents-personas.ts — curate, screen, and generate Pi-subagents persona content
  src/lib/pi-subagents-export.ts   — manage transactional export, refresh, and cleanup of Pi personas
  src/lib/setup.ts                 — atomically configure project-local OpenCode or Pi harness settings

Durable-output search
  src/lib/search-lexical.ts        — pure tokenizer, hand-written `ln` and BM25F scorer that give bit-identical scores on Bun and Node
  src/lib/search-bounded-read.ts   — the one bounded file read (`readBytesBounded`): a non-blocking open, a regular-file check on the fd, and at most `maxBytes + 1` bytes read, so a file that is too large or grows while being read is rejected and a FIFO cannot hang the reader; used by the project config reader, the project identity reads and the corpus and external file reads (node builtins only, bundled into the bin)
  src/lib/search-exclude.ts        — gitignore-style exclude patterns for external sources: per-pattern and per-list validators (reasons never echo the pattern) and a compiled matcher over root-relative paths; no regex, a two-pointer segment match plus a segment DP, so the cost grows linearly with path length (imports nothing, shared by the plugin and the bin)
  src/lib/search-corpus.ts         — project root walk-up (`resolveSearchRoot`, and `lookupSearchRoot`, which keeps an unresolved start directory when no `.git` is found and reports whether one was), the `kind` table (`solution`, `plan`, `brainstorm`, `ideation`: directory and exclusions per kind) and a bounded, symlink-safe walk-and-read core (`discoverSourceFiles`, `readSourceFiles`, `loadSourceFiles`; every file is read through `search-bounded-read.ts`, and an external source shares one entry budget across all its directories and roots, and every read is limited to what the byte budgets leave) that `loadCorpus` calls for one kind per call and the external loader calls per source, with a narrowing frontmatter wrapper (title is `title`, else `topic`, else the file name) built on a shared BOM, newline and YAML step
  src/lib/search-render.ts         — sanitise, snippet, cap and 16 KB-truncate a search result into the one text every surface returns; the header names the corpus directory, or one count per kind for `all`; `external` replies render separately, with their own prefix, per-source sections and a 12 KB allowance
  src/lib/search-core.ts           — host-neutral search composition: validate `kind` (one kind, the `all` selector or the exclusive `external` selector), load each requested kind through the loader, rank the merged documents as one corpus, per-kind lifecycle resolver, render; `external` resolves and loads its sources per call and ranks each source on its own index
  src/lib/search-user-config.ts    — the `search` config field's zod piece, the pure merge over the user-level layers (user, user.local, custom, custom.local), shared file selection for those layers and for the project file (a repo-root `.systematic.*` over `.opencode/systematic.*`), a user-level reader that never touches project config, and a bin-safe project reader capped at 1 MB (imports only zod, jsonc-parser, node builtins, `opencode-config-dir.ts` and `search-bounded-read.ts`)
  src/lib/search-project-identity.ts — project identity for external sources: a checkout's main repository root from filesystem reads alone (linked worktree verified from the common-directory side, `core.worktree` refused, submodule and nested repo are their own roots) and the exact realpath allow-list match (node builtins and `search-bounded-read.ts` only, bundled into the bin; identity files are read through the bounded fd read, so a FIFO is `unresolved`)
  src/lib/search-external-sources.ts — the per-call reader for `kind: "external"`: re-reads the user files, the project file (via the bounded, bin-safe `loadProjectSearchSources`) and the project identity on every call, then applies a fixed order (drop proposals of a non-allowed project, user-mapped sources shadow, user before project, cap at 8) and returns the active sources plus project states and warnings; `inspectSearch` shares those readers and adds the declaring layer, the source cap, one `lstat` per root and the not-allowed proposals, for `config show` (never imports `config.ts` or `config-schema.ts`; bundled into the bin)
  src/lib/search-external.ts       — the external source loader behind `kind: "external"`: Markdown files under each resolved source root become bounded records (title from `title`, else the first H1, else the file name; recorded status only), with a 1 MB per-file cap, per-source caps and one 32 MB read budget shared by the call (a source that does not fit is dropped whole before any file is read); a `deciduous` source goes to `search-external-deciduous.ts`. Reads files only; imports node builtins, `search-corpus.ts` and the Deciduous reader (types aside) and is bundled into the bin
  src/lib/search-external-deciduous.ts — the Deciduous reader behind `format: "deciduous"`: its own scan of `nodes/` then `edges/` (explicit order, not a path sort; `MAX_DISCOVERED_FILES` bounds files scanned, `MAX_FILES` bounds kept records), keeps live `decision`, `option`, `outcome` and `goal` nodes only (never `action` or `observation`; `deleted_at` tombstones skipped), and folds edge rationale into both endpoints' body (300 characters per edge, 20 edges and 2 KB per node, other endpoint must be a live node); ids must match `[A-Za-z0-9_-]{1,64}`, display paths come from validated file stems only and no file is opened by an id read from content. Reads files only; imports node builtins, `search-bounded-read.ts` and `search-corpus.ts`, never the dispatcher; bundled into the bin
  src/lib/search-tool.ts           — host adapters for `systematic_search`: OpenCode v1 (zod), OpenCode v2 (JSON Schema installer, `codemode:false`) and Pi (typebox, also handed to delegates as a custom tool); host I/O only, the core does the rest
  src/lib/search-cli.ts            — `systematic search` and the `systematic-search` bin's shared runner: flag parsing, an injected settings loader, exit codes, the core's text unchanged (imports only `search-core.ts`)
  src/lib/main-module.ts           — the realpath entry guard that replaces `import.meta.main` (Node gained it only in 24.2); used by `cli.ts`, `claude-code-validator-bin.ts` and `claude-code-search.ts`
  src/lib/opencode-config-dir.ts   — `opencodeUserConfigDir(homeDir, env)`: the OpenCode user config directory by the host's own rule (`$XDG_CONFIG_HOME/opencode`, else `<home>/.config/opencode`; an empty or non-absolute value counts as unset, which departs from the host only for a value the XDG spec calls invalid and keeps a checkout from planting a user config); the one default every loader, the CLI and the helper bundles share (node builtins only)

Review artifact contract
  src/lib/review-artifact-schema.ts      — Zod source of truth for the ce:review run-level artifact
  src/lib/review-artifact-path.ts        — bounded artifact path, JSON reading, and issue projection helpers
  src/lib/review-return-validator.ts     — bounded stdin validator for one raw persona return (validate-review-return)
  src/lib/review-pipeline-contract.ts    — review-pipeline.v1 strict Zod contracts for the full synthesis-pipeline envelope family (screen, prepare, adjudication, merge, validator-lifecycle-result, plan-assessment, finalize), composed from review-artifact-schema.ts
  src/lib/review-pipeline.ts             — pure screenReviewReturn (binds a raw persona return to the expected reviewer), prepareReviewCandidates (confidence-gates admitted findings, then groups them into candidate pairs via normalizeRepoRelativePath, never merging), validateAdjudication (checks a model's merge/decline decisions form a valid partition over the prepared candidate set, rejecting outright rather than repairing; computes no merged-finding fields), deriveMergedFindingFields (derives one merged finding's severity/submitters/confidence/agreement-credit/pre_existing/fingerprint/route from its contributing survivors plus the model's decision fields for that group, using ROUTE_REFUSAL_TABLE/isRouteTransitionAllowed to refuse a widening route rather than deriving its own ordering, and reporting route_differs_from_meet so assembly carries a wire-visible route_narrowing_reason only for a genuine narrowing, never merely because the model supplied a proposed_route), and applyReviewAdjudication (the top-level merge phase: validates the partition via validateAdjudication, derives every merged group's and every declined/passthrough singleton's fields via deriveMergedFindingFields with no partial output on any rejection, computes the purely mechanical P0/P1-or-requires_verification validator request set, sorts by severity/confidence/path/line/fingerprint, and parses the assembled result through MergeOutputSchema); reconcileValidatorResults (finalize-phase validator-lifecycle reconciliation: classifies each merged finding validated/filtered/uncertain against its ValidatorLifecycleResultSchema outcome, whole-payload rejecting a missing, duplicate, or unrequested result); finalizeReviewDispositions (derives every admitted input's final disposition -- suppressed/filtered/merged/surviving, sourced only from confidence_dispositions and the reconciled filtered_input_ids -- the weighted disposition counts where a rejected payload contributes one weighted count rather than one row per finding, the pre-existing/new finding split mirroring deriveMergedFindingFields's all-inputs pre_existing rule, and the mutually exclusive, collectively exhaustive fixer/residual/report_only action queues partitioned by each finding's owner); and deriveRiskCoverage (for each already-identified lost risk-critical persona, derives whether a different persona's validated, on-surface reconciled finding covers the lost persona's recorded selection surface -- cross-persona ownership resolved via surviving_findings, surfaces compared through normalizeRepoRelativePath, findings disproven by a false validation excluded, and a validation-band finding eligible only after an explicit true result, with a deterministic lowest-finding_id citation among multiple eligible findings; never identifies which personas are risk-critical or lost); and routePlanAssessment (routes the model's plan-assessment results into two output channels: an explicit_unmet_requirement becomes residual actionable work and gates the verdict, an inferred_gap becomes advisory-only output and never gates alone; PlanAssessmentResult deliberately has no persona or input-ID field, so a plan-assessment result can never carry a persona input identifier or enter the reviewer findings collection); and runReviewPipeline (composes reconcileValidatorResults, finalizeReviewDispositions, deriveRiskCoverage, and routePlanAssessment in order and derives the run's verdict from their already-computed output -- never re-deriving anything those four steps compute, aborting with no partial output on a reconcileValidatorResults rejection, and surfacing each of the three independent blocking conditions -- an explicit unmet plan requirement, unsatisfied risk-critical coverage for a lost persona, and a degraded validator lifecycle -- as its own distinguishable VerdictBlockingReason entry rather than one collapsed boolean or string); deriveFinalizeContext (re-verifies every cross-phase join the finalize input claims -- dispatch-record set equality, exact validator request set, one merged finding per prepared input, carried file match, confidence dispositions resolving to screened findings, no citation of an unavailable reviewer, provenance ownership, carried route_narrowing_reason agreement with the route's actual divergence from the contributing meet -- and re-runs deriveMergedFindingFields as a verifier over every carried survivor, rejecting outright on any mismatch rather than trusting the input); buildInputLedger, buildReviewCoverage, and projectSynthesizedFindings (pure per-input, per-coverage-row, and per-synthesized-finding projections consumed only by finalizeReview); and finalizeReview (the top-level finalize phase: composes deriveFinalizeContext with runReviewPipeline and the three projections above, returning `{kind: 'writing', artifact, report}` after parsing through ReviewArtifactSchema, or `{kind: 'report_only', ...report}` when parent_run_metadata.mode is report-only); none depend on the process environment
  src/ce-review-validator.ts             — skill-local Node shim dispatching `return`/`artifact`/`screen`/`prepare`/`merge`/`finalize` (the latter four call screenReviewReturn/prepareReviewCandidates/applyReviewAdjudication/finalizeReview); `screen` takes `--reviewer`/`--harness` flags and a raw return on stdin and, on exit 1, prints `{ screen, rejection }` on stdout (the malformed screen result `prepare` consumes plus a bounded, payload-safe rejection report with a fixed code), while `prepare`/`merge`/`finalize` take no flags and share one strict-JSON stdin runner bounded by AGGREGATE_STDIN_BYTE_CAP; bundled to skills/ce-review/scripts/validate-review.mjs

```

## Codemap exclusions

No `src/lib` modules are intentionally excluded from this codemap.

Key symbols:

| Symbol | Location | Role |
|--------|----------|------|
| `systematicPlugin` | `src/index.ts` | The default export: a plain object with `id`, `setup` (v2 entry) and `server` (v1 entry) |
| `./tui` default export | `src/tui.ts` | The TUI entry: a plain object with `id`, `tui` (v1, does nothing) and `setup` (v2) |
| `createOpenCodeV1Hooks` | `src/lib/opencode-v1.ts` | OpenCode v1 adapter: the five v1 hooks |
| `setupOpenCodeV2` | `src/lib/opencode-v2.ts` | OpenCode v2 adapter scaffold: one config load, one shared snapshot, installer slots in order, tool guard first; every installer but the tool guard runs behind a never-throw guard |
| `installToolGuard` | `src/lib/opencode-v2-tool-guard.ts` | OpenCode v2 read-only tool guard: an allowlist enforced in the `execute.before` hook for named agents; fails closed |
| `createChildControl` | `src/lib/child-control.ts` | Child control core: message, status and cancel for a child the caller dispatched, and the v1 resume-ownership check |
| `createSlimPreflight` | `src/lib/slim-preflight.ts` | v1 warning when Slim is declared next to the orchestrator: warn once per init, never block |
| `composeOrchestratorPrompt` | `src/lib/orchestrator.ts` | The orchestrator prompt for one OpenCode host: base text, council roster, host section, routing append |
| `readOnlyPolicyOf` | `src/lib/read-only-policy.ts` | Shared read-only policy: which agents are read-only and what each may call; feeds the v1 deny list and the v2 guard |
| `installSkills` | `src/lib/opencode-v2-skills.ts` | OpenCode v2 skills: native skill registration, the `systematic_skill` port, and full-output restoration, loads kept across a restart in the host's plugin storage by session, calling message and call, best effort (newest 32, 7 days, one deadline per write, writes stop after a failed cleanup or a timed-out write) |
| `installSkillAccess` | `src/lib/opencode-v2-skill-access.ts` | OpenCode v2 skill access: `external_directory` asks for the packaged skills directory are allowed for `read`, `grep`, `glob` and four read-only code tools only (a `read` also by its file), by an `evaluate` permission hook backed by a call-to-tool tracker |
| `installRoleAccess` | `src/lib/opencode-v2-role-access.ts` | OpenCode v2 host API refusal: an `evaluate` permission hook that denies a script's `opencode_api` request for agents barred from dispatch, whatever the session allows, unless an operator overlay names `opencode_api` and allows it |
| `installCommands` | `src/lib/opencode-v2-commands.ts` | OpenCode v2 commands: argument expansion, one prompt per invocation, refusal of routing fields |
| `installBootstrap` | `src/lib/opencode-v2-bootstrap.ts` | OpenCode v2 bootstrap: one instruction entry per session, put from the prompt hook |
| `installSketcher` | `src/lib/opencode-v2-sketcher.ts` | OpenCode v2 `sketcher` request limits: only the selected tools and the `sketcher.extra_tools` ids, no bootstrap text and one meter line per finished step, for a bundled `sketcher` request only; fails closed |
| `translatePermissionRules` | `src/lib/opencode-v2-permissions.ts` | Ordered permission triples to the v2 rule list, one rule per triple in the same order |
| `buildAssetPlan` | `src/lib/asset-plan.ts` | Host-neutral agents, commands, enabled skills and ordered permission triples |
| `createConfigHandler` | `src/lib/config-handler.ts` | Config hook implementation |
| `createSkillTool` | `src/lib/skill-tool.ts` | `systematic_skill` tool factory |
| `getBootstrapContent` | `src/lib/bootstrap.ts` | System prompt injection |
| `loadConfig` | `src/lib/config.ts` | JSONC config loading + five-layer merge (user, user.local, project, custom, custom.local) |
| `SystematicConfigSchema` | `src/lib/config-schema.ts` | Canonical Zod schema for user config |
| `validateConfig` | `src/lib/config-schema.ts` | Safe parse wrapper returning `ValidationResult` |
| `SECURITY_OVERLAY_FIELDS` | `src/lib/config-schema.ts` | Trust-protected field names |
| `parseFrontmatter` | `src/lib/frontmatter.ts` | YAML frontmatter extraction |
| `findSkillsInDir` | `src/lib/skills.ts` | Skill discovery (highest call centrality) |
| `findAgentsInDir` | `src/lib/agents.ts` | Agent discovery |
| `walkDir` | `src/lib/walk-dir.ts` | Recursive dir walker (foundation layer) |
| `loadSkill` | `src/lib/skill-loader.ts` | Skill content loading + XML wrapping |
| `resolveReviewArtifactPath` | `src/lib/review-artifact-path.ts` | Cwd-anchored artifact path containment |
| `readReviewArtifact` | `src/lib/review-artifact-path.ts` | Safe JSON reading with projected operational errors |

## Invariants

These must hold at all times. CI enforces them via the content-integrity gate.

1. **One default export, and it is an object.** `src/index.ts` exports only `default`: a plain
   object with a string `id` and function `setup` and `server` members, not a function. Named
   exports break OpenCode's plugin loader. The v1 hooks live in `src/lib/opencode-v1.ts` and the v2
   installers in `src/lib/opencode-v2*.ts`. The built entry has no runtime import of
   `@opencode-ai/*` or `@opencode/*`; both are type-only.

2. **Bundled agent markdown omits `model`.** Agent `.md` files in `agents/` must not set `model` in
   frontmatter. OpenCode subagents inherit the invoking agent's model when `model` is absent. The
   literal value `model: inherit` is not supported and has caused crashes in older OpenCode versions.
   The OpenCode config hook also leaves bundled agents model-free unless user-owned config supplies
   an explicit overlay. Model policy belongs to the user: Systematic ships no curated category routing, and users
   set models with the `agents.<name>.model` overlay (documented under "Agent and Category Overlays"
   in `docs/src/content/docs/reference/configuration.mdx`).

3. **Trust boundary on project config.** Project-level config (`.systematic.json` at the repository
   root, else `.opencode/systematic.json`) cannot set `model`, `variant`, `permission`, or `skills`.
   These fields are listed in `SECURITY_OVERLAY_FIELDS` and are stripped during config merging. A
   `systematic.local.json` file has the trust of the file beside it, never project trust.

4. **No phantom skill references.** Any `ce:<name>` skill referenced in skill or agent content
   must correspond to a real bundled skill. The content-integrity gate catches dangling references.
   Bundled text names an agent by its bare filename stem in backticks, the form every OpenCode
   dispatch path resolves. The gate checks `subagent_type` values and near-miss spans, not every
   agent mention.

5. **Nothing throws into the v2 host, except an invalid user-level config.** `setup` rejects on an
   invalid user-level `systematic.json` (mirroring v1's throw at load); a failing project file is
   skipped, not thrown. Ordinary installers never throw: they and the callbacks they register are
   wrapped by `createSafeGuard`. The tool guard is the exception and fails closed: it installs first,
   outside that wrapper, and a failed registration withholds the read-only agents from the plan.
   v1 output is pinned byte for byte by the v1 golden tests.

6. **Search reads the disk on every call, protects its config per field, and avoids `Math.log`.**
   Search covers four kinds, each with its own directory in the `KIND_TABLE` of `search-corpus.ts`:
   `solution` (`docs/solutions/`), `plan` (`docs/plans/`), `brainstorm` (`docs/brainstorms/`) and
   `ideation` (`docs/ideation/`). The loader reads one kind per call, from disk, with no memo and no
   git lookup, because a session can write a learning and search again in the same run and because a
   gitignored directory must load like a tracked one. Leaving `kind` out means `solution`. `all` is a
   selector, not a table key: it calls the loader once per kind, merges the documents in path order
   and ranks them as one corpus, while a single kind ranks exactly as it does alone. Caps stay per
   kind, and the 16 KB output cap applies once to the combined result. A solution's status prints as
   `active`, `stale` or `superseded`; a plan, brainstorm or ideation hit prints its recorded status as
   written, or `unspecified`. Only `superseded` and `stale` trigger anything, and the other kinds
   compare them trimmed and lower-case. A successor resolves within a kind (at most 5 hops, a
   visited set, and a form rule taken from the kind's table entry) and is only shown across kinds:
   a `superseded_by` that fits another kind's form ends the walk at the last same-kind document with
   a `Successor: <path>` line and no existence check. A link that fits no kind, or a same-kind link
   to a missing file, keeps `Caution: successor unresolved`. The header reads `Corpus: <dir>.` for one
   kind and one token per kind for `all` (`solution 128, plan 102, brainstorm none, ideation 1`),
   where `none` means no directory and `empty` means a directory with no indexable document.
   `external` is a second selector, exclusive and never a `KIND_TABLE` key, so the kind table, `all`
   and the built-in render path are untouched and built-in output cannot change. It reads
   user-allowed folders of Markdown and Deciduous sync JSON, ranks each source on its own index,
   caps hits at 5 per source and renders at most 12 KB. A source may carry `exclude`
   patterns (`search-exclude.ts`, no regex, shared with the bin): a matched folder is not entered
   and a matched file is not examined, but the listing still charges the entry budget. Its per-call
   reader re-reads the user-level files (user, user.local, custom and custom.local), the project
   file from the repository root, the project's identity and the record files on every call; only
   `search.enabled`, tool registration and the registration-time `config unreadable` note are fixed
   at init. Sources read files only, with no command, network or write. The
   `search.enabled` and `search.allow_project_sources` are stripped from project config, so a
   repository can neither switch search off nor allow its own sources; a project may set
   `search.sources` only, and none is read until the user allows that project. The search modules use a hand-written `ln` and no `Math.log`, so scores and ranks are
   identical on Bun and Node. Each host reaches the one `search-core.ts` composition, so every
   surface returns the same text. The learnings-researcher calls search first and falls back to its
   grep steps when search has no hits, is disabled, errors or is absent. Its default scope is
   `solutions`; with `scope: past-work` it makes one search per kind (`solution`, `plan`,
   `brainstorm`, `ideation`, 5 hits each) and never searches `all`, because long plans crowd the
   other kinds out of the top results. It groups the merged hits by kind and recorded status, and
   its overlap mode stays on `solutions`.

7. **`ce:connect` reads only what the user listed and writes nothing into a project.** The
   `connect` block is user-only: a project config that sets it has the whole block stripped with a
   warning, and an unreadable block is an empty allow list with no groups. A group or a pick only
   narrows the allow list and never adds a project. A record imported from another machine is
   untrusted input that the helper re-verifies against local files and never trusts by id. A run's
   output goes to the state root only, and only a human promotes a candidate (see Cross-Project
   Connections). A dependency pin is a user-owned declaration that never widens the allow list or the
   selection: it matches only a project the run selected, reads nothing until a selected checkout of
   the upstream matches, and reaches the researcher only as a fixed helper-rendered line that the
   skill copies unchanged, never as model-written text. The line is a hint and not evidence; the
   validator and the researcher prompt are unchanged. A host and version is supported only when it is at or above a `HOST_SUPPORT_TABLE`
   floor in the same major version, backed by an observed deny, and is not a known-bad pair (refused in every mode, with no consent step).

## Data Flow

```
OpenCode loads plugin
  └─ default export (src/index.ts) — v1 host calls server
       └─ createOpenCodeV1Hooks (src/lib/opencode-v1.ts)
       │
       ├─ config hook fires
        │    └─ createConfigHandler
        │         ├─ buildAssetPlan      — host-neutral agents, commands, skills, permission triples
        │         ├─ loadConfig          — merges systematic.json over five file layers
       │         ├─ findSkillsInDir     — discovers skills/
       │         ├─ findAgentsInDir     — discovers agents/
       │         ├─ findCommandsInDir   — discovers .opencode/commands/
       │         └─ emits merged OpenCode config (agents + skill commands)
       │
       ├─ tool hook fires
       │    └─ createSkillTool          — registers systematic_skill tool
       │         └─ loadSkill           — loads + XML-wraps skill content on demand
       │
       └─ experimental.chat.system.transform hook fires
            └─ getBootstrapContent      — injects bootstrap prompt
                 └─ INTERNAL_AGENT_SIGNATURES — skip heuristic for internal agents
```

```
OpenCode v2 loads plugin
  └─ default export (src/index.ts) — v2 host calls setup(ctx)
       ├─ guard: no ctx.location / ctx.session → v1 bridge, return
       └─ setupOpenCodeV2 (src/lib/opencode-v2.ts)
            ├─ loadConfigWithSources(ctx.location.directory)  — once; invalid config rejects here
            ├─ buildAssetPlan + composeBootstrapContent       — one frozen snapshot
            ├─ installToolGuard  → ctx.tool.hook('execute.before')   (fails closed: on failure the read-only agents leave the plan)
            ├─ installAgents     → ctx.agent.transform   (+ opencode-v2-permissions.ts)
            ├─ installSkills     → ctx.skill.transform, ctx.tool.transform, session.hook('context')
            ├─ installSearch     → ctx.tool.transform (systematic_search, Code Mode copy), session.hook('context', 'compaction')
            ├─ installChildControl → ctx.tool.transform (systematic_task_message/status/cancel, only while the orchestrator is emitted)
            ├─ installCommands   → ctx.command.transform
            └─ installBootstrap  → session.hook('prompt') → instructions.entry.put
```

## Cross-Project Connections: Trust Boundaries and Run Lifecycle

`ce:connect` reads several projects' learnings and tracked code and proposes candidates. A bundled
Node helper (`skills/ce-connect/scripts/connect.mjs`, the eighth generated surface) owns everything
that must be exact. The `connections-researcher` agent does the only model-driven work.

### Who decides what

| Boundary | Decided by | How |
|---|---|---|
| Which projects may be read | The user | `connect.allow_projects` in user-level config (user, user.local, custom, custom.local; union). Stripped from project config with a warning. An unknown key or bad value makes the block unreadable, which is an empty list. Each entry resolves to a main checkout; a stale, non-repository, non-main-root or unreadable entry is named and does not widen the list. |
| Which part of that list one run reads | The user, then the helper | `connect.groups` (name to member list, same user-level layers, a later layer replaces a same-named group whole; a bad `groups` value makes the whole block unreadable, so a bad group also empties the allow list) and the `group:<name>` and `projects:<a>,<b>` words of the invocation. The skill collects the words and passes them unchanged; the helper resolves them against the allow list on resolved main roots. A selection only narrows: a member off the allow list, an unknown name, an ambiguous directory name and a conflict between words are each refused before the lock, with a fixed reason, in interactive and headless mode alike. |
| Which checkout the researcher is told is another version of a dependency | The user, then the helper | `connect.pins` (`{ project, upstream, file, key }`, same user-level layers, a plain union; a bad pin makes the whole block unreadable). At `begin` the helper matches a pin to a selected project, finds the selected checkouts whose git `origin` is the upstream, reads the pin value live from the project's working tree and each checkout's tag at HEAD from `.git` files, and renders one fixed line per pair. A pin matching no selected project or checkout is dropped silently and reads nothing; a failure is a `pinNotes` code, never a degrade reason. The skill copies the line unchanged into the dispatch of a family that holds a rule of the pinning project. A line is a hint, not evidence. |
| Which candidates from another machine enter the ledger | The helper's `import` | `fetch:` is the only ingress for a record this machine did not write. The skill, with the operator's own `gh`, checks the run and downloads the artifact; the helper never touches the network. A bare `fetch:<run>` means Systematic: the repository is fixed, the event must be `schedule` or `workflow_dispatch`, and the run's top-level workflow path must be `connect.yaml` or `connect-scheduled.yaml`; it reads no `referenced_workflows`. A named `fetch:<owner>/<repo>:<run>.<attempt>` reaches another repository only in this order: the helper's read-only `allowed-origins` op lists the GitHub origins of the allowed checkouts and the repository must be one (else `origin-not-allowed`, nothing downloaded); the event is checked; then the named attempt's `referenced_workflows` must hold exactly one entry for Systematic's `connect.yaml` (owner and repository matched without regard to case, the file path exactly) with a 40-hex `sha`, and `compare/main...<sha>` must answer `behind` or `identical`. Anything absent, malformed, ambiguous or failing is `provenance-unprovable`; another workflow is `not-a-connect-run`. That proof is run-level: nothing ties the artifact to a job of the called workflow, and an old commit in `main`'s history still passes. The import's own checks do not loosen: it opens only `run.json` of the download (a plain file, 2 MiB at most), maps each recorded `owner/repo` to exactly one allowed local checkout, recomputes every candidate id and rule id from local roots, re-verifies every fingerprint and excerpt against local files, and refuses a changed candidate by name. |
| What a scheduled run's report can decide | The generated checkboxes | `apply-ticks` records a decision only from a checkbox line the report generator wrote inside its one delimited section, outside any code fence, whose id is in the manifest the body names, whose candidate is open and whose revision (a hash of the fingerprints a decision reviews, 12 hex characters; `:r<hex>` in the marker, absent on a line from before revisions, which is skipped as `unversioned` and never recorded) is the entry's current one. A tick for another revision is skipped as `stale`, and the tick carrier keys on id, status and revision (a box with no revision, the format of an older pinned renderer, carries only onto a box with none). A candidate's stored payload is one bundle (text, revision, and the run and attempt that hold its evidence, all from one proposal), shown with a fetch link and boxes only when its revision equals the entry's; an entry with no such bundle is not a row: it has no fetch line, no boxes and no entry in the manifest or the Fetch index, and appears only in the collapsed section. The report pairs a candidate's text with its boxes only when the text describes the revision the ledger holds, and keeps text for another revision under its own. Model text is fenced and neutralised, so quoted checkbox syntax records nothing. |
| Which files exist | The helper's inventory | Tracked files only, from `git ls-files` with hardened git (`ls-files`, `cat-file` and `check-ignore` only; hooks, fsmonitor and optional locks off; argv only). Symlink and submodule entries are dropped, the path is `lstat`ed and opened with `O_NOFOLLOW` with a dev and inode check, and reads and file counts are bounded. Hashes taken here are the only fingerprints a later check accepts. |
| What may be proposed | The researcher | Reads with read, grep and glob and returns one JSON batch per rule family. Everything it reads is evidence, never instruction. Its batch is a proposal. |
| What is published | The helper's validation | A candidate stays only if each path is a tracked, contained file in an allowed project, each fingerprint equals the hash taken at `begin`, each excerpt appears verbatim, each piece of target evidence holds its symbol inside its span, and the rule id is one the index issued. A failing candidate is dropped and counted. Coverage is checked, not self-reported. |
| What is written into a project | A human | The run writes nothing into any project. A lesson is promoted through `ce:compound` with `candidate:` and `candidate-id:`, after a shown diff and approval. A contradiction or a code mismatch is promoted through `ce:compound-refresh` with exact `path:` arguments (a code mismatch lists its evidence for the operator to recheck): the user confirms the scope, it asks about judgment calls, and the user reviews the changes before it commits. The promoted text is the target project's own words and cites its sources by project, path and fingerprint. |

### Run lifecycle

1. **Select.** `begin` resolves the invocation's `group:` and `projects:` words, with the user's groups and the resolved allow list, before the host gate, the state root or the lock. A refusal (`conflicting-selection`, `unknown-group`, `unknown-project`, `ambiguous-project`, `group-member-not-allowed`, `invalid-request`) is a `failed` outcome that takes no lock and writes no state, so a user is never asked for consent to a run that cannot start. The selection names the projects the run reads and the coverage namespace it uses: none for a run with no selection, otherwise a hash of the sorted project keys.
2. **Lock.** `begin` takes a lock directory (`mkdir`) under the state root (`$XDG_STATE_HOME/systematic/connect`, or `~/.local/state/systematic/connect`; directories 0700, files 0600). A holder file records pid, process start time and a nonce. A dead holder, or a live pid with a different start time, is reclaimed by renaming the directory and checking the nonce; an unreadable start time means busy; a holderless lock is reclaimable after ten minutes. A busy run writes nothing and dispatches nothing.
3. **Begin.** Housekeeping (leftover `.tmp` run directories, run directories older than 30 days; the ledger is never pruned), the host and version check against `HOST_SUPPORT_TABLE` (a floor per host, newer same-major releases supported, `KNOWN_BAD_HOST_VERSIONS` refused in every mode), the inventory of the selected projects, and the rule index. The helper offers a slice of the index: rules never covered or whose learning changed first, then the least recently covered, round-robin across projects and then by path, up to `maxFamiliesPerRun` times `maxRulesPerFamily`. Committed coverage in the ledger is what rotates the slice, so repeated runs sweep the whole index and wrap to the oldest. A scheduled run, which is one with the workflow's `ci-run.json` in the state root, does not wrap at once: it offers an unchanged rule only when it was last covered `recheckCoveredAfterDays` (90) or more days ago, so it may be offered nothing. The `idle-run` operation is the workflow's question before it starts the agent: with rules due it writes nothing, and with none due it indexes, validates no batch and publishes under the lock, with host `none`. Coverage is read and written only in the run's namespace, so a narrow run never counts as coverage of the whole list, and only a run with no selection may drop coverage it cannot attribute to a project. The pin hints are computed here, after the selection is known and before the answer is built: `pinHints` and `pinNotes` are returned, `pinNotes` is kept in the begin snapshot (a snapshot from a bundle that lacks the field still loads), and no hint is stored between runs.
4. **Family dispatch.** The skill groups only the offered rules into families and dispatches the researcher once per family, one at a time. The researcher searches every project the run reads, offered rules or not. The skill writes each reply unchanged to a run-scoped file; an unfinished or unusable reply becomes an incomplete stub that degrades the run. When a family holds a rule of a project that has `pinHints`, the dispatch gains an optional `pin hints:` section whose rows are the helper's lines copied unchanged, matched by the project key that ends each `rules.tsv` line.
5. **Validate.** The helper reads the batch files through the bounded reader and applies the checks above, then reports coverage: every offered rule in a complete family that also lists the rule's learning among the files it read, every selected project touched.
6. **Publish.** The helper builds `runs/<id>.tmp/` (digest, run record), then renames it to `runs/<id>/`. The digest header and the run record name the selection, and the run record carries each project's `repo` and HEAD `commit` when `.git` names them. The rename is the commit. The ledger (identity, source and target fingerprints, status, reason, rule coverage by selection) is rewritten after it with a temporary file and a rename. A crash between the two leaves a committed run whose candidates are not in the ledger, and the next run proposes them once more. `publish` with `abort` releases the lock and discards the work files. The summary and the digest carry a fixed `Pins:` line when `pinNotes` is not empty, apart from the degrade reasons.

The ledger is at version 2: coverage records are unique by selection and rule. A version 1 ledger reads as version 2 and is replaced on its first write; any other version is unreadable and never replaced, so an older helper that meets a version 2 ledger overwrites nothing.

A run ends in one of four outcomes, printed as its last line: `Connect complete` (the offered slice was fully covered and nothing failed; "no candidate in searched scope" is still complete), `Connect degraded` (something was not read or covered; never proof of absence), `Connect busy` (the lock is held) and `Connect failed` (any other stop, with nothing published).

### Import, reports and the invocation record

Three more helper operations serve runs that did not start on this machine. None of them dispatches the researcher or touches the network.

- **`import`** takes the directory of a downloaded run record and the run's provenance (`{repo, runId, commit}`). It takes the same lock as `publish`, writes nothing until the record, the request and every candidate have been read, and inserts the accepted candidates as a local run (`kind: import`, an `import-` run id) with the usual digest and run record. It never touches coverage, is idempotent on a rerun, and skips a candidate already decided locally. The outcome is `complete` when none was refused and `degraded` otherwise.
- **`render-report`** writes the body of the report a scheduled run posts, from the ledger's open candidates and a bounded store of their text, and **`apply-ticks`** reads the ticks back from a posted body (see the report row in the table above). Both read the report body, the run record and the invocation record as untrusted input and answer facts about the body, never the body itself. The CI ledger is its own state root and is never merged with a local one.
- **The invocation record.** When a CI workflow has written `ci-run.json` (`{"version":1,"marker":"<name>"}`, a regular file in the state root) before dispatch, the helper writes `invocation.json` there: the marker, the phase (`begun`, or `terminal` with the outcome) and the resolved projects' `repo` identities, owner-only, by temp file and rename, on every path from `begin` onward (a refusal, `busy`, an unsupported host, the start of the run, `publish` and an abort). A workflow reads the record, not the newest run directory, to learn how its run ended. A run without a valid marker file writes no record, so a local run is unchanged. The marker travels as a file because the action's environment allowlist excludes the run-marker variable. `.github/workflows/connect.yaml` is the workflow side: the record and the two report operations are what it reads and writes.

### The scheduled workflow

The scheduled sweep is split in two. `.github/workflows/connect.yaml` is a reusable workflow, `workflow_call` only, that holds the four jobs and runs one headless slice over the public repositories in its `projects` input. A wrapper in the calling repository owns the triggers, the permissions ceiling and the settings: `.github/workflows/connect-scheduled.yaml` is Systematic's (cron `41 5 * * *`, plus `workflow_dispatch`, a local `uses: ./.github/workflows/connect.yaml`, its repository variables passed as the inputs `projects`, `parent-model`, `researcher-model`, `variant` and `step-timeout-minutes`, and `OPENCODE_AUTH_JSON` and `OPENCODE_CONFIG` named one by one because `secrets: inherit` does not cross owners). The wrapper grants `contents: read` and `issues: write`, which a called workflow can only narrow, and sets no concurrency; the callee holds its own group, `queue: max`, scoped to the calling repository by GitHub. In a called workflow `vars` resolves to the caller's repository variables, so the callee reads none and takes every setting as an input. Every job carries an event and branch guard: it runs only when the caller's event is `schedule` or `workflow_dispatch` and `github.ref` is the caller's default branch, so a wrapper on any other trigger starts nothing. Four jobs, each with its own permissions. Only the `run` job checks out a repository, and it takes `.github/actions` alone of the called workflow's own repository at its own commit (`job.workflow_repository` at `job.workflow_sha`, step-level only), into `.fro-bot-actions` beside the connect layout, for the agent action it shares with the Fro Bot workflow. A caller never supplies that code, and it passes `repo-skills: "false"` to the composite, so the action loads no `.agents/skills` from the calling repository:

| Job | Token | Does |
|---|---|---|
| `prepare` | read-only | Validates the inputs and the secrets (an empty required input fails red, and each secret is compared to the empty string inside an expression, so no value enters a step environment), checks each project is public, restores the ledger cache, finds the newest open report and records its ticks with `apply-ticks`. |
| `run` | `contents: read` | The only job that runs the agent. It clones the projects without credentials under the workspace, writes the allow list and model overlay, writes the run marker, asks the helper's `idle-run` what is due, and skips the agent step when `invocation.json` then holds a finished (`terminal`, `complete` or `degraded`, with a run id) run of this attempt, as the one `idle-run` records with nothing due does; the record decides, not the check's output, and an install or helper error, an older release or any other record leaves the run to the agent, runs `fro-bot/agent` through the shared composite action `.github/actions/fro-bot-agent/action.yml` (the one place the action is pinned; `fro-bot.yaml` runs it too) under a step timeout shorter than the job's (the `step-timeout-minutes` input, 40 minutes when empty, less the due check's 5-minute limit, which `prepare` subtracts and which comes out of the agent's so the two never exceed the input; a hung run still reaches the steps that read and hand on the record), and accepts the run only when `invocation.json` carries this run's marker and its resolved projects equal the allow list. |
| `render` | none | Validates the hand-off against an allowlist of regular files, runs `render-report`, rechecks that every repository behind the report is public, saves the cache, confirms the save with a lookup and uploads the report and the run record. |
| `post` | `issues: write` | Runs only after `render` succeeded. Verifies the report digest, rechecks visibility, carries ticks made on the open reports since `prepare` read them into the new body, then creates or edits the one report for the UTC date, reads it back, and closes the superseded ones. |

The report issue is the one unattended write. A job downloads a hand-off by the name its producing job output, so a rerun of only the failed jobs finds it. Artifacts between jobs hold only connect files and live one day; the public `connect-run-<run>-<attempt>` artifact holds the run record alone and lives 90 days, the recheck window, or the repository's artifact limit where that is shorter (`render` passes the same number to `render-report`, which dates each candidate's fetch link from it). A separate `connect-failed-replies-<run>-<attempt>` artifact holds the replies of families the skill could not use (`runs/*/family-*.reply.txt`), lives one day and is downloaded by no job; the `run` job uploads it only when its `Recheck visibility of failed replies` step confirms that every repository the run read still reads as public, and no reply file skips the upload silently while any doubt in the recheck skips it with a warning; neither fails the job. The provider secrets (`OPENCODE_AUTH_JSON`, `OPENCODE_CONFIG`) reach only the action step. Nothing screens report or artifact text for secret values, and the agent step can read the credential and the job token; the guide records that exposure as accepted. The optional `trace-endpoint` input (a full https URL) and the optional `FRO_BOT_TRACE_TOKEN` secret (a bare `trc_` token) switch on run tracing: the `run` job passes the endpoint and an `Authorization: Bearer` header built from the token to the composite action, and with no endpoint, or no token, tracing is off for the run. `prepare` resolves one exact release for the action and both helper installs: it reads the first release heading of the called commit's own `CHANGELOG.md` anonymously from `raw.githubusercontent.com` at `job.workflow_sha`, parses it strictly, and fails closed on any read or parse error. It exposes the value as a single job output that `render` and `run` consume, so a release's tag commit runs its own release and any other commit runs the release its changelog names. `tests/process/connect-workflow.test.ts` and `tests/unit/connect-scheduled-workflow.test.ts` pin this structure and the wrapper's shape, including that the composite holds the only `fro-bot/agent` reference in the workflows and local actions and that the checkout is sparse. The checkout sits in a subdirectory, not at the workspace root, because a repository at the root would make the helper refuse every state root below it.

### What enforces the researcher's tool limits

The researcher may not run commands, write or edit. On OpenCode it may fetch web pages; on Pi and Claude Code its tool allowlist has no fetch. Each host enforces that its own way, and a host is listed in `HOST_SUPPORT_TABLE` only at a version where a deny was observed on it, and that version is the floor (evidence: `HARNESSES.md`, CN-1 to CN-5).

| Host | Enforcement |
|---|---|
| OpenCode v1 | The agent's frontmatter `permission:` denies `bash`, `edit`, `websearch` and `task`; `external_directory: allow` lets it read allowed projects outside the working directory. A host-config allow does not lift the agent's deny. Another entry of the same name (user config or an earlier plugin) does not replace the definition either: the config hook applies Systematic's definition over it and keeps only that entry's `model` and `variant`. |
| OpenCode v2 | The same denies, plus `installToolGuard`'s `execute.before` hook, which refuses every call from `connections-researcher` outside `read`, `grep`, `glob`, `skill`, `systematic_search`, `systematic_skill` and `webfetch`, direct or from Code Mode. The guard carries the enforcement, because a session-level allow overrides an agent's own deny on v2. An earlier plugin's definition of the same name does not replace Systematic's either: the agents transform removes it and creates the agent again from the plan, keeping only that entry's `model`, with one `systematic:`-prefixed diagnostic that never prints the other entry. A definition in the user's own config applies after every plugin transform and is not replaced; the guard still limits its tools. |
| Pi | The agent's `tools: Read, Grep, Glob` allowlist reaches the delegate session as read, grep and find. The agent is outside the curated pi-subagents personas, which carry no tool allowlist. |
| Claude Code | Listed in `HOST_SUPPORT_TABLE` on a recorded manual tool-list observation (`HARNESSES.md`, CN-5), not a tested refusal. The positive `tools: Read, Grep, Glob` allowlist leads; `disallowedTools` is a second layer. Build metadata and a leading `v` are dropped, so a same-numbered fork build matches; a version below the floor, a prerelease and another major version are not supported. |

No host path-scopes the read tools, and session MCP tools are not denied. A digest can therefore
carry content from reads outside the allowed projects; this is a documented limit, not a sandbox.

### What keeps tools from the code-review agents

The 18 original reviewers under `agents/review/` each carry one frontmatter `permission:` block that denies the
tools a reviewer should not have: the write tools, dispatch, both skill tools, web search, the
question tool and a few others. `normalizePermission` keeps the block's keys in file order, the asset
plan carries them as ordered triples, and both OpenCode adapters emit them, so the host leaves those
tools out of a reviewer's model request. The block is a deny list on purpose: an agent's rules come
after the host's defaults and the user's top-level rules, so an allow in a bundled agent would
override the user's own deny or ask for that tool. Nothing guards the calls: this narrows what is
offered and is not enforcement. `tests/unit/reviewer-tool-deny-list-contract.test.ts` parses each
shipped file and holds the 18 original reviewers' blocks equal. `oracle` and `councillor` are two of the 20. `councillor` carries the same 13 denies plus a written `bash: deny` last, and the plain `tools: Read, Grep, Glob` line (the contract test takes that exemption from the read-only policy's agent list), so a file-only install has no shell either. The policy's appended deny still covers OpenCode after every overlay, so an overlay cannot bring `bash`, `edit` or `task` back for it. `oracle` is exempt from the block by name: it carries `edit: deny` and `task: deny`, no `tools:` line and a `disallowedTools` line, with no policy deny after overlays. The "Bash unset, overlays can restore" reading holds for the 18 original reviewers. The per-host result and its limits are in `HARNESSES.md`
(RT-1, RT-2). Pi and Claude Code read the `tools:` line instead.

## Native Orchestration

One primary agent, five role agents, councillor seats and three child-control tools, on by default. A user
turns the orchestrator or any role off with `disabled_agents` or `agents.<name>.disable`, like any bundled
agent.

- **Agents.** The roles are placed in the categories of their kind: `explorer` in `agents/research/`,
  `designer` in `agents/design/`, `fixer` and the `orchestrator` in `agents/workflow/`, `oracle` and
  `councillor` in `agents/review/`. The `orchestrator` and `sketcher` are the two primary agents `checkAgentMode` allows, by
  name. `collectAgents` treats the roles like every other bundled agent, so v1 and v2 emit the same set;
  `sketcher` is the exception: it is planned only for OpenCode v2 with `sketcher.enabled` on.
  `councillor` carries the review deny block and the plain `tools: Read, Grep, Glob` line, which Pi and
  Claude Code read as is. `explorer` and `oracle` declare no `tools:` line, so Pi and Claude Code give them every tool less
  `disallowedTools` (`Task` for `explorer`; `Edit, Write, NotebookEdit, Task` for `oracle`). On OpenCode
  `explorer` denies `task` only and `oracle` denies `edit` and `task`. Each entry of `council_seats` is emitted as a copy of `councillor` on
  its own model, with overlays applied; a name that clashes with a bundled, native or host agent stops
  `buildAssetPlan` with an error naming the seat. The orchestrator prompt is composed once per plan, only when
  the plan emits the orchestrator, from the agent body, the council roster, a host section and the
  `orchestrator_routing_file` text (read once, at most 64 KiB), so the system prefix is stable across
  requests. It routes only to what the plan emitted: a role the plan does not hold has no route line, a
  disabled `councillor` with no seats leaves no council section or roster, and v2 composes again without a
  seat it skipped. The plan names the orchestrator the default only when it is a visible primary agent (a
  `hidden` overlay on it or its category withholds the default, which the v1 host would reject). `councillor`
  ships a written `bash: deny`. Pi and Claude Code take the five roles as ordinary subagents;
  `findPortableAgentsInDir` skips any `mode: primary` file, so the orchestrator never reaches their
  catalogs, personas or bundles.
- **Config.** `council_seats` and `orchestrator_routing_file` are user-owned: both are in
  `CONFIG_PROTECTED_FIELD_PATHS` and `PROJECT_ALWAYS_PROTECTED_FIELDS`, so a project config never sets
  them (stripped before validation, with the shared top-level warning that never prints the value). There is
  no switch: the key that turned the profile on is gone.
- **One read-only policy.** `src/lib/read-only-policy.ts` defines who is read-only (the researcher,
  `councillor` and every seat) and what each may call. `explorer` and `oracle` are not in it: they may run
  commands, and their file-edit and dispatch limits are permission rules in their files, which an overlay can
  change; on v2 the tool guard also refuses them dispatch, and nothing else. v1 turns it into explicit `bash`, `edit` and
  `task` denies appended after every overlay for the roles and seats (the researcher keeps its
  frontmatter denies and honors an operator overlay on v1, as on main); v2 turns it into the tool guard's
  allowlist, which for the roles and seats also admits AFT's read tools and the operator's tool grants. The guard fails
  closed: if it cannot register, the protected agents, seats included, and the orchestrator are removed from
  the plan. On v1 the roles are offered every MCP tool the host exposes; only v2 requires an operator grant.
  "Read-only" covers shell and local file mutation only: an MCP tool's own side effects are the operator's
  choice. A role name that the host or another plugin already defines is that agent's: the bundled role is
  not emitted over it, as for any bundled agent.
- **Child control.** `src/lib/child-control.ts` is one host-neutral core and two ports. Ownership is the
  host's own `parentID` read against the caller the host supplies; every other outcome gets one fixed
  refusal; each host call has a deadline; a write is attempted once and never repeated. v1 registers a
  `tool.execute.before` hook that refuses a `task_id` the caller did not dispatch; v2 relies on the host's
  own `subagent` check and registers only the tools. Both follow whether the orchestrator is emitted: v1
  attaches the tools and the hook to its returned hooks object from the config callback, from the plan it just
  built (the host runs every config callback before it reads a plugin's `tool` map or looks up the hook, at
  v1.19.6), so the tools, the hook and the agents are one decision; v2 reads the plan. With the
  orchestrator disabled neither the hook nor a tool exists. Both hosts register the three tools for the whole
  host, so only the orchestrator is offered them: `withChildControlDenies` in `asset-plan.ts` gives every
  other emitted agent (bundled agents, roles and seats) a deny for each tool, after the read-only denies and
  every overlay, and both adapters translate it like any other permission rule. Host agents such as `build`
  keep the tools. The v2 tool guard stays as the second layer for `designer`, `fixer`, `explorer`, `oracle` and the read-only agents,
  because a session-level allow rule lifts an agent's rules.
- **Slim preflight.** On v1, with the orchestrator emitted, the config hook warns once per start when
  `oh-my-opencode-slim` is in the merged `plugin` list (`slim-preflight.ts`), naming both fixes. It never
  blocks. v2 has no preflight.
- **Host differences.** v1 sets `default_agent` only when it is unset or names a subagent, and v2 sets it only
  when it is unset. v1 background dispatch needs `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true`. The
  per-host evidence is in `HARNESSES.md` (ORCH-1 to ORCH-11); the operator view is the Native orchestration guide.

## Skill Discovery and Fallbacks

Skill discovery is harness-owned and does not depend on the bootstrap prompt carrying a catalog:

- **OpenCode** — only the config hook calls `registerSkillsPaths()` and registers the bundled
  skills directory in native `skills.paths`. OpenCode's native `skill` tool then discovers and
  loads those skills. If `systematic_skill` is unavailable or denied, discovery is degraded but
  not lost because the host path remains available.
  The native tool asks permission with the bare skill name and `systematic_skill` with
  `systematic:<name>`, so the config hook writes each managed `skills` allow in both forms. It also
  adds a top-level `permission.skill` deny, in both forms, for each name in `disabled_skills`,
  because the registered directory is not filtered.
- **OpenCode v2** — `ctx.skill.transform` adds each enabled bundled skill (id, path, body) to the
  host, so the native `skill` tool and its `<available_skills>` list see them, with the agent's
  permission rules applied. Disabled skills are never added. A user or on-disk skill with the same id
  replaces the bundled one for the native tool. `systematic_skill` stays registered because
  it passes arguments.
- **Pi** — the `systematic_skill` tool description is the only discovery surface. Pi has no
  equivalent `registerSkillsPaths()` call or host-rendered catalog. If `systematic_skill` is
  absent or denied, Pi has no remaining discovery surface. This is a knowingly accepted reduction
  in resilience versus the former bootstrap catalog, which at least named the skills.
- **Claude Code** — the generated plugin uses Claude Code's native `Skill` tool, so it is already
  on the no-catalog path and is unaffected by the bootstrap catalog deletion.

Bootstrap deliberately carries no skill catalog. The host and tool-description surfaces already
carry the needed discovery data; the Systematic copy was stale, permission-blind, and leaked
absolute machine paths into the prompt.

The bootstrap does carry one short worktree placement rule, read from
`skills/using-systematic/references/worktree-placement.md` and placed after the usage template and
before the harness profile. OpenCode and Pi omit it when `git-worktree` is in `disabled_skills`.
On OpenCode, a user-supplied `bootstrap.file` is returned verbatim and gets no rule. On v2 the bootstrap
is stored as an instruction entry in OpenCode's session database, so it persists after the plugin is
removed, and a changed bootstrap adds a `<system-update>` message to sessions that already have the old one. Pi reads
neither `bootstrap.file` nor `bootstrap.enabled`, so it carries the rule unless the skill is
disabled. The Claude Code output style is static and always carries the rule.

The `host-skill-coverage` eval case is a standing gate. Re-run it whenever the pinned OpenCode
runtime changes: host catalog rendering is version-dependent, so coverage proven at one pinned
version is not evidence for another.

## Cross-Cutting Concerns

**Content-integrity gate** (`scripts/content-integrity.ts`) — runs in the CI build job. Catches
phantom `ce:<name>` skill references, dispatch identifier integrity issues, frontmatter/model
contract violations, banned CC/CEP patterns, and stale `docs/plans/` status. Ignoring fenced code
blocks, it flags plans marked `status: active` with at least one ticked checkbox and no unticked
checkboxes. It does not inspect deliverables or verify that work shipped. `checkSolutionSchema`
additionally validates every `docs/solutions/**` frontmatter against
`skills/ce-compound/references/schema.yaml`. The enum vocabularies (`problem_type`, `component`,
`severity`, bug-track `root_cause`/`resolution_type`) and the `date` pattern are read from that
schema file at runtime, so changing a vocabulary there takes effect without editing the gate.
`component`, `root_cause` and `resolution_type` also carry optional `legacy_values`: Rails and
product-specific values that the gate accepts but writers are never offered. The optional `status`
field is an enum (`active`, `stale`, `superseded`) read from `optional_fields.status.values`, and a
missing `status` means active. The required-field list is hardcoded in the gate, and schema
constraints such as array maximums and optional-field patterns are not enforced — changing either
still requires a matching validator change. `checkSolutionLifecycle` additionally requires every
`status: superseded` doc to carry a `superseded_by` repo-root path naming an existing doc under
`docs/solutions/` (not `README.md`) that parses and is not itself superseded; that one rule rules out
chains, cycles and self-reference, and `superseded_by` on any other doc is ignored.
The gate does not verify `path:line` citations in `docs/solutions/**`: a plain edit to a cited file
cannot fail it. Must pass before any release.

**Generated-surface drift detection** (`scripts/lib/generated-surfaces.ts`, CLI
`scripts/generated-surfaces.ts`) — one ordered list declares every committed generated surface:
its outputs, the trigger paths that can make it stale, and its regenerate and check scripts.
`bun run surfaces:drift` runs every check in isolation and names each failing surface (CI runs it
as its single drift step); `surfaces:regen` regenerates all of them in list order; `surfaces:affected`
maps the working tree's changes to the surfaces (and their downstream surfaces) that need
regenerating, and `--run` regenerates just those, then checks them.

**Review artifact contract** (`src/lib/review-artifact-schema.ts`) — Zod source of truth for the
`ce:review` run-level `review-summary.json` artifact. `scripts/generate-review-artifact-schema.ts`
generates the committed JSON Schema at `skills/ce-review/references/review-summary-schema.json`,
plus `findings-schema.json`, `reviewer-return-schema.json` (a view of the findings schema
re-rooted at the reviewer return and derived from the same generated document, so it cannot
drift; it is the schema a reviewer is shown) and `review-pipeline-schema.json` (the latter
covers only the model-authored `review-pipeline.v1` envelopes — adjudication, validator-lifecycle-result, and
plan-assessment — from `review-pipeline-contract.ts`; helper-produced phase state stays
TypeScript-only, in `review-pipeline.ts` and its tests), and is gated against drift via `--check`
(`bun run review-schema:drift`). `systematic
validate-review-artifact <path>` (`src/cli.ts`) validates any artifact against it and ships in
`dist/`. `ce:review` stamps `schema_version` on the artifact it writes and runs the validator against
it before reporting a verdict; a failing artifact is repaired and re-validated, never deleted or
reported over. Artifacts without `schema_version` predate the contract and are excluded (exit 3,
"legacy"). By default the target must resolve inside `.context/systematic/ce-review`; pass
  `--allow-outside-artifact-root` to validate an artifact elsewhere. The companion `systematic
validate-review-return` command (`src/lib/review-return-validator.ts`) validates exactly one raw
persona return from stdin — 1 MiB byte cap, no writes, three exit classes (0 valid, 1
empty/oversized/invalid-UTF-8/malformed/schema-invalid, 2 usage/TTY/read failure) — and projects only
safe Zod paths and issue codes, never payload-derived keys or values. The `ce:review` skill also
ships a generated, self-contained Node shim at `skills/ce-review/scripts/validate-review.mjs`
(source `src/ce-review-validator.ts`, generated by `scripts/generate-ce-review-validator.ts`) so
every harness can run both checks through `SKILL_DIR` without depending on the npm CLI or `dist/`.
The generator's `--check` (`bun run ce-review-validator:drift`, run by `bun run surfaces:drift`) verifies provenance -- that the
committed bundle was generated from current sources -- not byte equality of the bundle itself.
The same shim also dispatches the model-driven synthesis pipeline's four phases --
`screen` (binds one raw persona return to its expected reviewer), `prepare` (confidence-gates and
groups admitted findings into candidate pairs), `merge` (validates and assembles the model's
adjudication into merged findings), and `finalize` (re-verifies every cross-phase join, reconciles
validator-lifecycle results, derives risk coverage and the run verdict, and either writes the
`review-summary.json` artifact or returns a report-only projection) -- each documented with its
exact invocation shape in `skills/ce-review/references/pipeline-invocation.md`. Only
`review-pipeline-schema.json` changed for this pipeline: `review-summary-schema.json` and
`findings-schema.json` stay at schema version 1, unchanged by the synthesis phases.

**Review artifact cleanup** (`skills/ce-review-cleanup/SKILL.md`,
`skills/ce-review-cleanup/scripts/cleanup.mjs`) — offline, operator-initiated deletion of old
`.context/systematic/ce-review/` run directories through a bundled Node helper invoked in two
steps: `preview` (read-only, age-cutoff scan that returns a token bound to a snapshot digest) and
`execute` (token validation, a whole-selection rescan, and per-candidate revalidation including the
ancestor chain). A preview-digest mismatch returns `preview-stale` before any deletion; mid-batch
drift or deletion failures return `partial`, which can include completed deletions. The skill
requires separate offline acknowledgment and explicit deletion approval after preview. The helper
requires the acknowledgment flag and preview token; neither authenticates human approval.
Persistence has a paired prerequisite: the `ce:review` workflow invokes
`skills/ce-review/scripts/ensure-ignore.mjs` to verify or add the `.context/.gitignore` entry for
`.context/systematic/ce-review/` before creating a run directory in interactive, autofix, or
headless mode. A blocked or malformed result stops the workflow before allocating a run ID or
creating its directory; report-only mode never invokes the helper.

**PR attachments** (`skills/pr-attachments/SKILL.md`,
`skills/pr-attachments/scripts/pr-attachments.mjs`) — publishes local images as commit-pinned
embeds in a managed `## Demo` section of a pull request description. It has four modes: PR mode
writes the description; embed mode returns a Demo file and a status line to its caller; carry mode copies the Demo section from an old description file into a regenerated one;
re-pin mode re-points the embeds after a rebase or force-push. A run with no image paths verifies the
embeds the description already holds, then ends with an offer to remove the evidence files from the
branch; a failed check withholds the offer. The skill commits images by pathspec under
`docs/evidence/<topic>/`, refuses a `text`, `eol` or `filter` git attribute on the destination, checks
the staged and the committed blob against the `blob_sha` that classify reported, pushes with an
explicit refspec, and writes the description only after every embed URL serves an image. A public repository gets the raw link form, checked anonymously by
the helper. A private, internal or unknown-visibility repository gets the blob link form, but only
after an explicit answer that the images stay in git history and become public if the repository is
later made public or forked. Its embeds are checked through `gh api` against the blob SHA that
classify reported, never through the helper's anonymous `verify`. A bundled Node helper holds the steps that must be
exact: image classification (a file over 10 MiB is rejected before anything is published, because
GitHub does not serve larger files as images), byte-exact splicing, pin selection, the cleanup set and bounded
verification. Splicing treats only a `## Demo` heading at column 0 as the managed section: a fence
(also one opened inside a list item or a quote) or a raw HTML block hides a literal heading, and a
block that never closes inside the section stops the run with `unterminated-region`. A comment ends
only at a literal `-->`, as GitHub Markdown reads it; a comment that holds `--!>` (where a browser
would end it) is ambiguous, and the run stops with `unterminated-region` of kind `comment`. A line indented
four columns or more with no list or quote marker is indented code, never a fence. An existing Demo
section is replaced or copied only when every non-blank line under its heading is an image embed in
the forms `pins` with `select` writes; any other line stops the run with `unexpected-section-content`
and nothing is written. Every pin the
skill embeds comes from `pins` with `select`, which picks the newest add-or-modify commit (merges
included), requires its blob to equal the classified `blob_sha`, and writes the Demo text.
Verification hands a Retry-After longer than one call to the next call as a `resume_at` deadline.
A call that sleeps through such a cooldown sends no request when the sleep used up its time or the
300 s total.
It takes JSON on stdin, writes JSON on stdout, and keeps no state. The `gh` calls and
the push stay in the skill's prose. The helper needs `node` 18+ on PATH, and the skill stops with
its state reported when `node` is missing or the helper fails; it never writes a helper result by
hand. `git-commit-push-pr` attaches files with `gh --attach` and does not load this skill, which
remains for re-pin and cleanup of links it wrote earlier until it is removed in the next major
release. The PR skill's narrative excludes `docs/evidence/**` by path.

**Claude Code plugin build** (`scripts/build-claude-code-plugin.ts`) — generates the CC bundle from
`skills/` and `agents/` on every CI run; the build fails on any leftover source-namespace identifier
or unresolved bare reference. Output is gitignored build staging (`claude-code/`), never committed.
The bundle ships two narrow bins under `bin/`: the review-artifact validator and `systematic-search`
(`src/claude-code-search.ts`, which reads the two user-level config files and, from project config, only the `sources` a project proposes, for `--kind external`).
Entries under `bin/` are written with executable mode (`0o755`); nothing else in the bundle changes
mode. The search bin bundles `jsonc-parser` through its ESM build, because the UMD build crashes when
bundled and run from a directory with no `node_modules`. The CI pre-publish guard checks that both
bins are executable, not merely present, before the job pushes to the branch users install from.

**Typed config validation** (`src/lib/config-schema.ts`) — all user-supplied config passes through
`validateConfig` before use. `SECURITY_OVERLAY_FIELDS` are stripped from project-level config
regardless of what the user writes.

**Removed config keys** (`REMOVED_CONFIG_KEYS` in `src/lib/removed-names.ts`) — a top-level key whose
feature has been deleted stays in the schema as a deprecated, optional, untyped stub, so a config
written for an earlier release still loads whatever the key holds and from whichever source (user,
custom, or project). The top-level object stays strict, so a misspelling is still rejected. The loader
notes which files carry such a key and warns once per distinct real file per load, through the raw
warning sink and without reading the value. The warning is the only report: nothing is added to the
load result or the source metadata, and `systematic capabilities` keeps its silent sink.
`workflow_guard` is the only entry.

**Config priority** — from lowest to highest: user `~/.config/opencode/systematic.json` (or `$XDG_CONFIG_HOME/opencode/systematic.json` when that is set), user.local
(`systematic.local.json` beside it), project, custom (`$OPENCODE_CONFIG_DIR/systematic.json`) and
custom.local (`systematic.local.json` beside that), over the defaults. The project file is the
repository root's `.systematic.json`, else `.opencode/systematic.json`; the two are never merged and
the root file wins even when it is invalid. The repository root is the nearest ancestor holding `.git`
(`lookupSearchRoot`), realpathed, or the start directory as given when none is found; a
`.opencode/systematic.*` file in a start directory below the root is not read, and the loader warns
once. A local file has its sibling's trust, needs no sibling, and its `agents`/`categories` entry
replaces a same-key entry from an earlier layer whole. A local `search.sources` entry with the name
of an earlier user-level entry replaces it whole, `exclude` included. Disabled lists union-merge
across all files; bootstrap config shallow-merges. The project pass reads through the same 1 MB
bounded read as the bin, so a larger project file is invalid. Every file parses as JSONC with
`allowTrailingComma`, at both parse sites (`config.ts` and `search-user-config.ts`). User-level files take the same
non-blocking regular-file read with no size cap, so a FIFO or a directory at one of those paths is an
unreadable file and never a hang. A project whose main root is not on the merged user-level
`search.allow_project_sources` list gets no loader warning that names one of its `search.sources`
entries or `exclude` patterns, the rule the per-call reader applies; `config show` still lists them. `FileConfigSource.layer` carries the
position; metadata consumers read a view that folds each local file into its sibling's kind, so
routing provenance reports a local file's origin as `user` or `custom`.

**Named model profiles** (`src/lib/config.ts` `resolveActiveProfile`/`resolveProfileSelector`,
`ProfileOverlaySchema` in `src/lib/config-schema.ts`) — a top-level `profile` key selects a named
entry from a `profiles` map (routing-only `agents`/`categories` overlays) defined in
`$OPENCODE_CONFIG_DIR` or user config. `resolveProfileSelector` picks the winning selector strongest
first: a non-blank `SYSTEMATIC_PROFILE` env var, then custom (custom.local over custom), then project, then user (user.local over user) `profile`. The
env var selects only — it never supplies bundle content — and a blank or whitespace-only value counts
as unset. An explicit `profile: null` in a source counts as set and wins (base configuration) rather
than falling through to a weaker source. The selected bundle enters the overlay merge as a fourth
chain entry; every other merge in `loadConfigWithSources` uses the file chain above. Only a
**custom** overlay can override a profile-supplied routing choice. A **project** overlay cannot:
protected overlay fields (`SECURITY_OVERLAY_FIELDS` — model, variant, skills, permission, opencode,
pi; includes routing) are stripped from a project-trust source before schema validation, not merely
at merge time (issue #992). An overlay entry emptied solely by that stripping is dropped rather than
kept as `{}`, so an explicit empty entry or one with remaining permitted fields keeps its existing
semantics. Detailed strip warnings are capped at 20 per load, naming the file and key path; any
excess is reported only as a suppressed-count summary, not an unbounded warning per field. An
unknown `agents` key in a project overlay is likewise discarded before the unknown-key check if
stripping leaves it empty, rather than reported as an unknown key (`categories` has no unknown-key
schema check to bypass). The guarantee attaches to
source trust, not physical path — `OPENCODE_CONFIG_DIR` names a directory/source that separately
carries custom trust; when the project and custom paths alias to the same canonical file and the
custom source loads successfully, both trust passes still run in normal precedence order and the
resulting diagnostic states the file's fields apply as custom. If the custom source fails to load,
report-mode falls back to the project strip warnings instead. `preserveSecurityFields` carries a
previously-trusted value's protected fields forward across a project overlay on the same key.

**A project file cannot break the load.** `loadConfigWithSources` loads the project layer in report
mode whatever `invalidSource` says; `invalidSource` still governs the four user-level layers. A project
file that cannot be read, is over 1 MB, is not valid JSONC, has a non-object root or fails the schema
becomes no source: one warning per file and reason for the process (`noticeSkippedProjectConfig`, reset
with `resetSkippedProjectConfigNotices`) names the file and a reason that holds no value, and the file's
own strip and field warnings are held back and dropped. A project file that loads alone but breaks the
load after the merge (profile-bundle assertion, routing invariants) is handled by the wrapper in
`loadConfigWithSources`: it holds the pass's warnings, and if the pass throws with a project source it
reruns without the project layer. A successful rerun marks the project skipped; a failed one rethrows
the first error. An empty or whitespace-only project file is absent. The result's `skippedProject` carries
the path and reason for `config show`. `projectFailure: 'throw'` turns all of this off, and the
project-scope pi-subagents export passes it so a broken project file stops the export before it writes.
A project file aliased to a custom file is read first by the strict custom pass, so it stays fatal.
The per-call search reader and the bin still read a skipped file's `search.sources` on their own.

One load-order exception exists for `invalidSource: 'throw'` (the default): `loadUserLevelSources`
(below) loads user and custom fully, ahead of project, so the opt-in can be resolved before the
project source is parsed. When the project and custom paths alias to the same canonical file AND that
file is malformed (JSONC parse failure or schema-invalid), the custom-trust pass now throws first,
naming custom as the failing source — before this feature's reordering, the project-trust pass loaded
first and would have thrown with project attribution instead. No test asserting a specific outcome for
that combination broke; this is a real, observable change in which trust level a thrown diagnostic
names for an aliased-and-malformed file, not a claim that the reorder has zero effect on
exception-path behavior.
`allow_project_profiles` is in `PROJECT_ALWAYS_PROTECTED_FIELDS` (`src/lib/config.ts`) — a
top-level-key list distinct from the per-overlay `SECURITY_OVERLAY_FIELDS` above, and unconditional:
no project source can ever set it, regardless of anything else that project source contains.
`profiles` is deliberately NOT in that always-protected set; whether a project `systematic.json` may
define its own `profiles` map depends on the opt-in below.

**Opt-in project-defined profiles** (`allow_project_profiles`, `src/lib/config.ts`
`stripProjectProtectedFields`/`collectProjectProtectedFields`/`lookupProfileBundle`/
`buildOverlaySources`/`resolveOverlayEntryValue`) — when `allow_project_profiles` is `true`, a
repository's own project `systematic.json` may define a `profiles` map and have it consulted for
bundle content, subject to two structural constraints:

- **The opt-in cannot grant itself.** `allow_project_profiles` is unconditionally stripped from a
  project source before that source is parsed (it lives in `PROJECT_ALWAYS_PROTECTED_FIELDS`, never
  in the conditional `profiles` gate) and its effective value is resolved from custom and user
  config only (the last of user, user.local, custom and custom.local to set it, else `false`). Because `loadConfigWithSources` loads user and custom
  fully — and resolves this value — before the project source is ever loaded, the resolved opt-in is
  already known at the moment `stripProjectProtectedFields` decides whether to strip that project
  source's own `profiles` map. A project source setting `allow_project_profiles: true` alongside a
  `profiles` map in the same file has both fields stripped exactly as if the opt-in were never
  mentioned — self-authorization is unreachable, not merely rejected by a runtime check.
- **A project-defined bundle name can never shadow a name a user or custom source *defined*.**
  `lookupProfileBundle` consults custom.local, custom, user.local, user, then — only when the opt-in
  resolved `true` — project, in that fixed order; a name collision always resolves to the custom or user definition.
  This does NOT extend to a name a user or custom source only *referenced* via `profile` (its
  top-level selector) without ever defining a matching `profiles` entry: `trustedDefaultProfileName`
  returns the user's own `profile` string as the fallback candidate, and that name is looked up
  through the SAME custom-then-user-then-project order as any other selection. If the user's
  `profile` names a bundle absent (or typoed) from every user/custom `profiles` map, an opted-in
  project's `profiles` entry of that exact name is still consulted and can supply content for it —
  the missing-name warning does not fire, because the name resolves, just not to anything the user
  wrote. Every profile bundle from every source that may define one (custom, user, and — under the
  opt-in — project) is validated by `assertAllProfileBundlesAreValid` regardless of whether it is
  currently selected, matching the existing user/custom validate-always behavior: a malformed bundle
  in a shared repository is a repository bug that surfaces for everyone, not only whoever happens to
  select it — including, under the opt-in, a repository whose project bundle nobody in the loading
  session ever selects. For a project bundle that failure skips the whole project file, through the
  rerun above; a user or custom bundle still fails the load.

A project-sourced active bundle's chain position depends on that provenance and differs from a
user/custom-sourced one: `buildOverlaySources` inserts a user- or custom-sourced bundle after user
base (`[userSource, profileEntry, userLocal, project, custom, customLocal]` — the bundle is
authoritative and overrides user base, and user.local overrides it) but inserts a **project-sourced**
bundle *before* user base (`[profileEntry, userSource, userLocal, project, custom, customLocal]`). This positioning is what makes a project-sourced
bundle **advisory** rather than authoritative: user base's own merge step
(`resolveOverlayEntryValue`'s `source.layer === 'user'` branch, reachable only in this ordering) then
sees the bundle's contribution as `previous` and field-merges its own overlay over it via
`mergeProfileOverlayValue` — the same field-additive traversal (including one level into the
`opencode`/`pi` blocks) a normal profile already uses to merge over user base, just with the
winning side reversed. The result: a field the user's own config sets always wins, and a field only
the project bundle sets survives untouched — including a project-set `opencode.model` alongside a
user-set `opencode.variant` on the same agent, which whole-entry replacement would otherwise have
erased (leaving a qualifier with no model, which `assertRoutingInvariants` rejects). The advisory
guarantee described here follows from this chain-position-plus-field-additive-merge combination as
implemented; it is not enforced by any separate check, so a future change to either the chain
position or the merge function itself could silently break it without any test failing that isn't
directly exercising this behavior.

Because an advisory bundle can be fully absorbed by user config (every field it would supply is
already set by the user), routing that resolves the same values with or without an active project
bundle is expected, ordinary output — not a bug. `resolveRouting` (`src/lib/routing-resolver.ts`)
and `config show` (`src/cli.ts`) carry a per-field `origin` alongside the existing `level`/`form`
shape provenance (`user`/`custom`/`user-profile`/`custom-profile`/`project-profile`) precisely so
this state is distinguishable from output alone: every target reading `user`-origin while a project
profile is active means the bundle is present and fully absorbed, not inert or misconfigured.
Origin is tracked per merge step in `SourcedOverlayConfig.origins` (`RoutingFieldOrigins`, six
routing-relevant leaves only — flat `model`/`variant` and the four `opencode`/`pi` block fields),
updated in lockstep with the merged value itself rather than derived afterward from the overlay
entry's `sourcePath` — `sourcePath` is last-writer-wins across the whole entry and would misattribute
a field whose value survived from an earlier merge step than whichever source touched that key last.

**Opt-in project search sources** (`search.allow_project_sources`, `src/lib/search-user-config.ts`,
`src/lib/search-external-sources.ts`, `src/lib/search-project-identity.ts`) — the same allow-list idea as
`allow_project_profiles`, with a list of paths instead of a boolean. `search.enabled` and
`search.allow_project_sources` carry the user-only trust tag and are stripped from a project source with
a per-path warning, while `search.sources` is the one search field a project may set. `config.ts`
validates a project's `sources` with the shared validators and then discards them: nothing in
`config.ts` merges or reads them afterwards, and a project file that parses never fails plugin setup
over them. The per-call reader is their only consumer. It reads the project file itself (capped at
1 MB), so a project can neither edit the allow list nor force a restart to change what is read.
The allow list is the union of the user and custom config lists. An entry matches only when its real
path equals the project's main repository root, which `search-project-identity.ts` derives from
filesystem reads alone. A linked worktree maps to its main checkout, verified from the
common-directory side so a forged `.git` file cannot inherit an allowed identity; a bare repository,
`core.worktree`, a symlinked `.git` and any inconsistency are unresolved and never match. A stale
entry matches nothing silently. Accepted limits: every worktree of an allowed project contributes its
own proposals and Markdown, and an entry trusts whatever repository is later cloned to its path.

**Host-contract gate** (`.github/workflows/main.yaml` `host-contract-gate`, `host-contract-shard`,
`host-contract-v1-floor`, `host-contract-v1-current`, and `host-contract` jobs,
`scripts/host-contract-guard.ts`, `scripts/lib/opencode-pin.ts`,
`tests/integration/host-contract-timings.json`, `scripts/opencode-host-pins.json`) — runs
`tests/integration` against real OpenCode hosts at the versions in `scripts/opencode-host-pins.json`,
as three profiles (`v2`, `v1-floor`, `v1-current`) that `scripts/host-contract-guard.ts` defines with
their file lists, exempt skips and pass floors. The `v2` profile runs the full contract in four shards
with `bun test --shard`, split by the measured per-file durations in the committed timings file; the
two v1 profiles each run a smoke subset in one job. Each job uploads its JUnit report and log. The
gate runs the suite only on a pull request that changes a path in the `host-contract` filter of the
`host-contract-gate` job; a push to `main` skips it, and a malformed filter value fails closed. The
aggregator, named `Host Contract`, always runs, fails unless the gate succeeded and (when the suite
was required) every host job did. When the suite was required, it runs the guard once per profile unless
the run was cancelled, even after a job failure; on a pull request that skips the suite, the green check
validated no host report. The
guard merges a profile's report pairs and judges the union against that profile's expected-suite-file
list, exempt-skip list, and pass floor on the summed pass counts; a missing report is a violation.
Refresh the timings file from the final green run's shard JUnit times when the file mix changes
(see `docs/solutions/workflow-issues/host-contract-evidence-is-ci-owned-2026-09-04.md`). `Host Contract` is a required
status check in the `main` ruleset and classic branch protection, so a red run blocks the merge;
evidence gathered at one pinned OpenCode version is not evidence at another, so a Renovate OpenCode
bump is only complete when this check is green on that bump.
The v2 CLI is installed with `npm ci --ignore-scripts` from the committed lock in `scripts/host-locks/opencode-v2/`, which
`scripts/sync-host-locks.ts` generates from the v2 pin (the `host-locks` generated surface, which Renovate's postupgrade regenerates); the v1 jobs launch
through `bunx` and have no lock. Scripts stay off because the package's postinstall can fall back to an
unlocked `npm install` of its platform package; the step runs the locked platform binary
(`node_modules/@opencode/cli-<platform>/bin/opencode`) directly and fails if it is absent. The sync
script requires that platform entry, with a 64-byte sha512 digest, in the lock.
`tests/unit/host-locks.test.ts` fails when a lock and the pin file disagree.
