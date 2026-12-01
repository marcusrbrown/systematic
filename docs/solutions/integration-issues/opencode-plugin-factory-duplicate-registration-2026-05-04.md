---
title: 'OpenCode plugin multi-source loading: per-load registration with marker-based bootstrap'
date: 2026-05-04
last_refreshed: 2026-10-28
category: integration-issues
module: systematic-plugin
problem_type: integration_issue
component: tooling
severity: medium
symptoms:
  - "`systematic_skill` appeared twice in the LLM-visible tool catalog"
  - "`experimental.chat.system.transform` ran twice on every prompt, stacking the bootstrap block N times"
  - Under the singleton guard, only the first-loaded source's behavior was visible and the second was silently shadowed
  - A contributor with both npm and local-source configs saw the npm version, never their local changes
  - No error surfaced; OpenCode reported a healthy plugin
root_cause: logic_error
resolution_type: code_fix
applies_when:
  - Designing an OpenCode plugin that may be loaded from multiple opencode.json sources in the same process
  - A plugin must inject content into the system prompt array idempotently across multiple registrations
  - A previous singleton pattern needs to be replaced with per-load registration without breaking single-source consumers
tags:
  - opencode
  - plugin-registration
  - multi-source-loading
  - bootstrap-injection
  - idempotency
  - marker-based
  - system-prompt
related_components:
  - tooling
  - plugin-runtime
---

# OpenCode plugin multi-source loading: per-load registration with marker-based bootstrap

> **OpenCode v1.** Unless a section says v2, this doc describes the v1 host. The v1 factory body is no longer in `src/index.ts`: the entry exports an object whose `server` member calls `createOpenCodeV1Hooks` in `src/lib/opencode-v1.ts`, which loads config, composes the bootstrap and registers the hooks on every call. `initializePlugin` in the snippets is that body as it was written. The marker-based `applyBootstrapContent` is unchanged and still runs from the v1 `experimental.chat.system.transform` hook (`src/lib/opencode-v1.ts:140-191`). A v2 host does not use any of this; see `## OpenCode v2`.

## Problem

OpenCode plugins can be configured from multiple sources in the same process — typically a user-level
`~/.config/opencode/opencode.json` plus a project-level `<repo>/.opencode/opencode.json`. When a plugin
is referenced in both, OpenCode's plugin loader invokes the plugin factory once per source. For Systematic
specifically, a contributor working in the Systematic repo may have `@fro.bot/systematic` installed in
their user config AND `./src/index.ts` configured in their project config — different code, different
bundled assets, but the same plugin identity from OpenCode's perspective.

Originally (PR #335), Systematic guarded the factory with `plugInOnce` — a process-level singleton that
returned the same hooks reference for every invocation. This prevented duplicate tool registration in the
TUI catalog, but it also collapsed both invocations onto whichever loaded first. In the contributor
scenario, that meant the user-config (npm) version silently shadowed the project (local source) version —
the dev workflow was broken in a way that looked like "it works" because OpenCode reported no errors.

PR #352 (v2.13.0) removed `plugInOnce` entirely. The current model is **per-load registration** with
**marker-based bootstrap idempotency**.

## Symptoms

**Pre-singleton (before PR #335):**

- `systematic_skill` appeared twice in the LLM-visible tool catalog
- `experimental.chat.system.transform` ran twice on every prompt
- Bootstrap content (`<SYSTEMATIC_WORKFLOWS>` block) stacked N times in the system prompt

**With the singleton (PR #335, before PR #352):**

- Only the first-loaded plugin's behavior was visible — the second source's code was silently shadowed
- A contributor with both npm and local-source configs saw the npm version's skills and bootstrap, never
  their local changes
- No error was surfaced; OpenCode reported a healthy plugin

**Root symptom that motivated the original singleton:**

```bash
# Before PR #335, dual-source config produced:
mise run opencode:doctor --only tools --full --format json \
  | jq '.[] | select(.label == "Tools").data | map(.id)
        | map(select(. == "systematic_skill")) | length'
# Output: 2
```

## Root Cause

The correct mental model: **each plugin source is a distinct registration**. Tools, hooks, and config
handlers should register N times — that is OpenCode's natural behavior. The one piece that genuinely
cannot be multiplied is bootstrap content in the chat system prompt, because it lands in the same
`output.system` array once per `experimental.chat.system.transform` invocation. N registrations stacking
the same block in every chat turn is the only real problem; everything else is fine when registrations
run independently.

PR #335's `plugInOnce` was an over-correction. It solved the bootstrap-stacking symptom by collapsing
every registration onto one — but at the cost of multi-source code visibility. The singleton's
deduplication of init work had no visible effect on the TUI tool catalog (OpenCode registers tools
per-source regardless of hooks reference identity), but it did collapse all loads onto whichever ran
first, silently shadowing later sources.

The actual problem was never "multiple registrations." It was "multiple bootstrap injections without a
replacement strategy."

## Solution

PR #352 (v2.13.0) removed `plugInOnce` entirely and introduced marker-based bootstrap idempotency.

### Per-load registration

Each factory invocation runs `initializePlugin(input)` independently:

```typescript
// src/index.ts
const SystematicPlugin: Plugin = async (input) => {
  return initializePlugin(input)  // Runs every time. No singleton.
}

export default SystematicPlugin
```

`initializePlugin` performs the full init sequence — `loadConfig`, `getBootstrapContent`,
`createConfigHandler`, `createSkillTool` — for every source that lists the plugin. No process-level
state, no `globalThis` slots, no shared mutable references.

*Update 2026-11-30:* "every tool and hook" means the enabled set for that load. The v1 adapter
registers `systematic_search` only when `search.enabled` is on, and while the plan emits the
orchestrator (the default) it adds the three child-control tools and the `tool.execute.before`
resume hook; with the orchestrator disabled none of those exist (`src/lib/opencode-v1.ts`). Whether
the orchestrator is emitted is decided by the config callback's own plan, which then attaches or
removes the tools and the hook on the returned hooks object, so one load never emits the orchestrator
without its tools or the tools without the orchestrator. (An earlier design pinned the answer at init.)

### Marker-based bootstrap idempotency

`applyBootstrapContent` in `src/lib/bootstrap.ts` handles the one piece that must not multiply:

```typescript
// src/lib/bootstrap.ts
export const applyBootstrapContent = (
  output: { system: string[] },
  content: string,
): void => {
  // 1. Strip every complete <SYSTEMATIC_WORKFLOWS>...</SYSTEMATIC_WORKFLOWS> block
  //    from all system entries — including blocks from prior plugin invocations.
  for (let i = 0; i < output.system.length; i++) {
    output.system[i] = removeCompleteBootstrapBlocks(output.system[i])
  }

  // 2. Append one canonical block to output.system[0].
  //    Marker-based replacement is idempotent: N invocations converge on exactly
  //    one block in output.system[0], regardless of registration order.
  if (output.system.length === 0) {
    output.system.push(content)
    return
  }

  const first = output.system[0]
  output.system[0] = first.length > 0 ? `${first}\n\n${content}` : content
}
```

The system prompt array itself is the coordination point. The `<SYSTEMATIC_WORKFLOWS>` sentinel is unique
to Systematic; no other writer produces that tag. Strip-and-append is therefore safe and unambiguous.

## Why This Works

Each plugin source registers its own tools and hooks — OpenCode handles composition at the host level.
The only multiplied work is bootstrap injection, and marker-based replacement handles that idempotently:

- **First transform invocation:** no existing marker in `output.system`, append the block.
- **Second transform invocation:** existing marker found, strip the old block from all entries, append
  the new one to `output.system[0]`.
- **Last transform wins** (per OpenCode's FIFO transform-handler iteration), so the most-recently-loaded
  plugin's bootstrap content lands in the final prompt.

For multi-source contributors (e.g., npm + local source): the project-level `./src/index.ts` is declared
second in source order, so its `experimental.chat.system.transform` handler runs second. Its bootstrap
content wins. The contributor's local changes are visible.

For single-source consumers: per-load registration is transparent. One invocation, one registration, one
bootstrap block — identical to the pre-singleton behavior.

## OpenCode v2

A v2 host (2.2.5 and later) calls the entry's `setup(ctx)` instead of `server`, and it removes the problem this doc is about rather than solving it again.

- **No shared prompt array.** The bootstrap is not appended to the system prompt, so there is nothing to strip or mark. The adapter puts one keyed instruction entry, `systematic.bootstrap`, per primary session (one with no parent). The host puts the entry in the first system message as `<context key="...">` (OC2-INSTR; local probe, OpenCode 2.2.0), and putting the same key and value again changes nothing (`src/lib/opencode-v2-bootstrap.ts:1-30`). The stable key plays the part the `<SYSTEMATIC_WORKFLOWS>` sentinel plays on v1: it names the one entry that may exist. A bootstrap that changes between runs is not replaced silently. The host keeps the old text in the system block and adds a `<system-update>` message with the new text (OC2-INSTR; local probe, OpenCode 2.2.0).
- **Trigger.** The entry is put from `ctx.session.hook('prompt')`, which fires for new, resumed and subagent sessions. A session with a parent gets no entry (`src/lib/opencode-v2-bootstrap.ts`, `installBootstrap`). The adapter does not use the `session.created` event, because the first session after a service start never sees it (OC2-INSTR; local probe, OpenCode 2.2.0). The adapter keeps a bounded set of sessions already done (512) only to skip redundant puts; the host owns the idempotency.
- **One instance per location.** The host creates one plugin instance per location, with a fresh module instance and its own `setup` (OC2-TRUST; local probe, OpenCode 2.2.0). `setup` builds one frozen snapshot, passes it to every installer, and keeps no module-scope state (`src/lib/opencode-v2.ts:448-454,466-475`). That is the same per-load independence as v1 without a process-level slot.
- **Both hosts, one object.** A v1 host that receives the object default also calls `setup`, with a reduced context that has no `location` or `session`. The entry returns without doing anything there, so only `server` registers on v1 (`src/index.ts:25-33`).
- **Evidence.** CI job `Host Contract v2 shard N/4` (the pinned v2 CLI) runs `tests/integration/opencode-v2.test.ts` › "the first request of a new session carries the bootstrap with the v2 profile, once" and "a second turn does not duplicate the bootstrap or announce a change". The unit test `tests/unit/opencode-v2.test.ts` › "default export wiring" › "setup does nothing for the reduced context a v1 host passes" covers the no-op. `HARNESSES.md` records the probes as `OC2-INSTR` and `OC2-TRUST`.

## Prevention

- **Trust the system prompt array as a coordination point.** Don't reach for `globalThis` or
  module-level singletons to enforce bootstrap idempotency. The mutable state you're trying to coordinate is
  already in the array.

- **Mark injected content with a unique sentinel string.** `<SYSTEMATIC_WORKFLOWS>` is unique to
  Systematic; no other writer produces that tag. Replacement is then a deterministic strip-and-append.

- **Per-invocation independence is OpenCode's default.** Plugins should not fight it unless they have a
  specific shared resource (a singleton DB client, a long-lived TCP connection) — and even then, scope
  the sharing to that resource, not to the plugin factory itself.

- **Single-source consumers see no behavior change.** Per-load registration is transparent when there's
  only one source. Verify both the single-source and dual-source cases when changing registration logic.

- **Verify against the LLM-visible tool catalog, not just diagnostic logs.** The
  `opencode:doctor --only tools` command queries `client.tool.list({ provider, model })` — exactly what
  the LLM sees. Internal fingerprint probes only tell you a guard fired; they don't tell you the host
  stopped registering twice.

- **Don't transfer plugin singleton patterns from precedent without dual-source verification.** A pattern
  that works for a plugin listed only in user-level config will pass its own internal tests yet fail
  under dual-source listing. Always set up the dual-source case explicitly.

## Verification

The pattern is verified by:

1. **`tests/integration/opencode.test.ts`** — a `pinned package plus local source` test exercises the
   multi-source scenario and asserts that bootstrap content appears exactly once in the system prompt
   after both transform handlers have run.

2. **CI smoke test in `.github/workflows/main.yaml`** — runs the plugin under Node.js and asserts
   `Object.keys(import('./dist/index.js'))` equals `['default']` only (no named exports leak the
   singleton's old import pattern).

3. **`grep -rn plugInOnce src/`** returns 0 hits — sanity check that the singleton is fully gone.

```bash
# Confirm singleton is absent
grep -rn plugInOnce src/
# Expected: (no output)

# Confirm factory shape
node -e "import('./dist/index.js').then(m => console.log(Object.keys(m)))"
# Expected: [ 'default' ]
```

## Related

- `docs/solutions/best-practices/provider-availability-source-defaults-2026-05-12.md` — uses the same
  per-load registration model; provides Pattern 8 (discovery before validation), a sibling lifecycle
  ordering pattern
- `docs/solutions/integration-issues/opencode-plugin-named-exports-break-loader-2026-05-11.md` —
  orthogonal export-shape contract at the same plugin boundary
- `docs/solutions/developer-experience/local-systematic-overrides-global-2026-05-14.md` — applies the
  per-load registration model to the project-overrides-user case
- `docs/solutions/documentation-gaps/opencode-plugin-config-key-is-singular-plugin-not-plugins-2026-07-18.md` —
  the config key that feeds this loader is `plugin` on v1 and `plugins` on v2; v1 docs/registry that used
  plural `plugins` silently failed to load the plugin at all
- `docs/brainstorms/2026-05-10-multi-load-plugin-registration-requirements.md` — design rationale
  (per-load registration; bootstrap idempotency via `<SYSTEMATIC_WORKFLOWS>` marker; system prompt array
  as coordination point; no global state)
- `docs/solutions/best-practices/pi-extension-warnings-once-per-process-2026-10-22.md` — Pi counterpart;
  process-wide once-only output uses a `globalThis` flag
- PR #335 — introduced `plugInOnce` singleton (later removed by PR #352)
- PR #352 (v2.13.0) — removed `plugInOnce`, introduced marker-based bootstrap idempotency
- `src/lib/opencode-v1.ts:createOpenCodeV1Hooks` — the v1 per-invocation factory body (called from `server` in `src/index.ts`)
- `src/lib/opencode-v2-bootstrap.ts:installBootstrap` — the v2 keyed instruction entry
- `src/lib/bootstrap.ts:applyBootstrapContent` — marker-based strip-and-replace
