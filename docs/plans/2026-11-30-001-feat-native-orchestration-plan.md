---
title: "feat: Replace oh-my-opencode-slim with native Systematic orchestration on OpenCode"
type: feat
status: completed
date: 2026-11-30
origin: docs/brainstorms/2026-08-01-systematic-native-orchestration-requirements.md
---

# feat: Replace oh-my-opencode-slim with native Systematic orchestration on OpenCode

> **Later change (2026-12-02):** `explorer` and `oracle` are no longer read-only. Usage evidence showed both running shell commands (and `explorer` writing scratch files), so `explorer` now has shell, write and edit and `oracle` has shell and no file edits. Only `councillor` and the seats stay read-only (R8 below now covers them). Both are kept from dispatching by a permission deny and, on v2, by the tool guard. The text below is the plan as built and is not rewritten.

> **Superseded in part (2026-11-30):** the opt-in `orchestration` category and the `orchestration.enabled` key described below were replaced by default-on placement of the roles and the orchestrator in the existing agent categories (`research`, `design`, `review`, `workflow`). Seats are now the top-level `council_seats`, and `routing_file` is the top-level `orchestrator_routing_file`.

## Overview

Add an opt-in orchestration profile for OpenCode in which Systematic supplies what oh-my-opencode-slim supplied: a primary orchestrator, five model-free role agents (explorer, oracle, designer, fixer, councillor) and three child-control tools (message, status, cancel). One new user-owned config key turns the whole profile on. Without it nothing changes on OpenCode. Pi and Claude Code gain the five roles additively; the orchestrator is excluded. *(Historical: opt-in, replaced by default-on; see the banner at the top.)*

A pinned-host probe (U1) has run. Its findings shape the child-control tools (U5) and the default-agent rule (U2).

---

## Problem Frame

Two plugins share one OpenCode session today, so there are two skill indexes, two "load me first" authorities and two places to configure models, skills and MCP access. Slim's read-only roles are read-only by prompt only. The case is consolidation onto one owned dependency, not cache repair: Slim 3.0.7 already builds its system prompt once.

Fourteen days of local OpenCode v1 usage show where the value sits: 1,931 task dispatches (91% in the background, 20% resumed through the host's `task_id`), 70 messages to running children, 21 status reads, 8 cancels, and 273 revive calls of which 21 of 23 errors were unknown or unowned ids. The wake (328 fires) and `wait_for_user` are accepted losses. The full table is in the origin document.

---

## Requirements Trace

**Product and migration**

- R1. On OpenCode v1 the full orchestration experience runs with Slim uninstalled. OpenCode v2 runs the same orchestrator and roles, with child control as R12 describes.
- R2. The orchestration profile is opt-in. On OpenCode, a user who does not enable it sees no change to agents, bootstrap or workflow behavior. Pi and Claude Code gain the five roles additively, with the orchestrator excluded. *(Historical: opt-in, replaced by default-on; see the banner at the top.)*
- R3. A documented cutover turns a Slim preset into `profiles` entries for role models, `orchestration.seats`, and permission rules for skills and MCP access, and ends with Slim absent and one Systematic bootstrap.

**Orchestrator**

- R4. A bundled primary orchestrator carries routing guidance in its agent prompt (when to delegate, to which role, serial or background, verify before acting) and names existing workflows as the procedural authority.
- R5. The bootstrap stays the only skill-loading authority. The orchestrator adds no skill index and no "load me first" instruction.
- R6. The operator can append routing guidance for user-defined agents without replacing the prompt.

**Roles**

- R7. Five model-free bundled roles: explorer, oracle, designer, fixer, councillor.
- R8. Explorer, oracle and councillors cannot modify local files or run mutating shell commands. Permissions and tool-call guards enforce this on every OpenCode host, including a v2 session-level allow. MCP tools are outside the guarantee.
- R9. Designer and fixer may write. No role dispatches further agents.
- R10. Workflow agents keep their names and contracts. The orchestrator chooses a role or a workflow agent by the artifact the work needs.
- R11. Council is a procedure the orchestrator runs over configured councillor seats. The result carries the synthesis and every seat's view.

**Child control (OpenCode)**

- R12. On both OpenCode hosts the orchestrator can message a running child it dispatched, read its status and cancel it. v1 is the cutover gate. v2 status reads `session.get` and `session.active()` and reports `unknown` only when those signals are missing or disagree.
- R13. Child-control tools act only on children the calling session dispatched. A foreign, unknown or malformed id is refused without naming other sessions. An uncertain message is never resent.
- R14. Follow-up to a finished child goes through the host's `task_id`. There is no revive identity.

**Configuration**

- R15. Slim configuration is expressible in Systematic and native OpenCode configuration: preset models through profiles, per-role model and variant, per-role skills (including non-bundled), per-role MCP access, user-defined agents (native config) and councillor seats (`orchestration.seats`).

**Cache stability**

- R16. For a fixed agent and resolved configuration the orchestrator's system prefix is constant across turns, tool calls, dispatches and completion notices. A unit check pins the composed prompt and one v1 multi-turn capture confirms it.

**Other hosts**

- R17. On Pi and Claude Code the five roles are available with host-appropriate read-only enforcement, and the bundled `councillor` dispatches directly. Seats are OpenCode-only. Neither host gets the orchestrator, the council procedure or child-control tools, and no guidance claims them.

---

## Acceptance Examples

- AE1. Covers R2. A user without the profile upgrades; their agent list, bootstrap and workflow behavior on OpenCode are unchanged.
- AE2. Covers R1, R3. Verified manually by the U8 runbook cutover. With a translated preset, Slim removed and a fresh session, the orchestrator and five roles resolve with the preset's models, skills and MCP access, and exactly one Systematic bootstrap is present.
- AE3. Covers R8. Oracle or explorer asked to edit a file or run a mutating command is refused by the host; reads, search and analysis still work, including on a v2 session with a session-level allow.
- AE4. Covers R12, R13. On v1 a message reaches a running child, status reflects it and cancel stops it. An id from another session is refused by each tool with a fixed message.
- AE5. Covers R12. A v2 status read reports the child's real state (running, finished, interrupted or gone), and reports `unknown` only when the signals are missing or disagree.
- AE6. Covers R14. A follow-up through a finished child's `task_id` resumes it. A refused follow-up ends there and is not replaced by a new dispatch.
- AE7. Covers R11. Three seats on different providers yield one synthesis plus three views; a dissenting view is preserved.
- AE8. Covers R16. Across a multi-turn v1 session with reads, edits, background dispatches and completion notices, every captured orchestrator system prefix is byte-identical to the first.
- AE9. Covers R17. In a Pi or Claude Code session the roles (the bundled `councillor` included) dispatch, a read-only role cannot write, and no guidance mentions message, status or cancel tools.

---

## Scope Boundaries

- No wake, auto-continuation or wait-for-user. Host completion notices drive continuation.
- No background job board, task aliases or activity tracker.
- No model fallback chains. Retry stays with the host.
- No Slim hooks (JSON error recovery, search-path guard, path rescue, patch preflight, loop guards, cache monitor). One is reconsidered only when a probe on the pinned host shows the failure it prevents.
- No observer, council agent, acp, marketplace, interview, child progress reports, child-question replies or runtime preset switching.
- No orchestrator or child-control tools on Pi or Claude Code.
- No Slim compatibility layer and no session in which both plugins load. Testing uses an isolated test environment with Slim disabled.
- No replacement or renaming of workflow researchers, reviewers or `systematic-implementer`. Fixer stays separate from the implementer.
- MCP tools are outside the read-only guarantee. A role reaches only the MCP tools the operator grants it.

### Deferred to Separate Tasks

- Rewiring `ce:plan`, `ce:brainstorm`, `ce:review` and `document-review` to name the new roles: a follow-up once the roles exist.

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/opencode-v2-tool-guard.ts`: `READ_ONLY_AGENT_NAMES`, one global allowlist, `decideToolCall`, `installToolGuard`; installed first and fail-closed (`src/lib/opencode-v2.ts`, `replaceReadOnlyAgent`, `INSTALLER_ORDER`).
- `src/lib/config-handler.ts`: `isSecuritySensitiveAgent` / `enforceSecuritySensitiveAgent`, the v1 counterpart; v1 agent emission including `mode`.
- `agents/research/connections-researcher.md`: the read-only agent pattern.
- `src/lib/asset-plan.ts`: `collectAgents` feeds both hosts; `src/lib/config.ts` and `src/lib/config-protected-fields.ts` hold user-owned fields; `src/lib/capability-snapshot.ts` imports the protected-field list.
- `src/lib/search-tool.ts` (tool registration on both hosts); `src/lib/opencode-v1.ts` (`readHasParent`, `REGISTERED_PLUGIN_HOOKS`); `src/lib/opencode-v2-bootstrap.ts` (`parentIdOf`).
- `src/pi.ts` (`buildAgentCatalog`), `src/lib/agent-resolver.ts` (Pi `tools:` set), `scripts/build-claude-code-plugin.ts`, `scripts/generate-registry.ts`.
- `scripts/content-integrity.ts`: `checkAgentMode` fails any bundled agent that is not `mode: subagent`.
- Test seams: `tests/integration/fixtures/opencode-host.ts` (`createProbePlugin`, `startScriptedSkillModelServer`), `tests/helpers/reviewer-tools-proof.ts`, `connect-delegated-proof.ts`, `permission-evaluator.ts`.

### Institutional Learnings

- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: a v2 session allow beats an agent deny, so read-only roles need an `execute.before` allowlist.
- `docs/solutions/integration-issues/security-guard-registration-must-fail-closed-2026-11-09.md`: install the guard before the agent, outside the never-throw wrapper.
- `docs/solutions/workflow-issues/subagent-skill-permission-scoping-2026-05-20.md`: per-role skill lists blocked Designer; use permission rules.
- `docs/solutions/integration-issues/opencode-plugin-hook-silent-defect-swallow-2026-05-19.md`: v1 hook failures can vanish; a throwing v2 hook can break the turn.
- `docs/solutions/integration-issues/v2-skill-restore-changed-result-shape-and-broke-prompt-cache-2026-11-19.md`: text-level unit tests missed a prefix break; capture request bodies.
- `HARNESSES.md` (reviewer withheld-tools section): a v1 deny list leaves unnamed tools and MCP offered; bundled agents must not ship a `'*': deny` allowlist.

### External References

- oh-my-opencode-slim v3.0.7 (`https://github.com/alvinunreal/oh-my-opencode-slim/tree/v3.0.7`): role prompts, orchestrator transforms and the boardless `native-task-control.ts`.
- `.slim/clonedeps/repos/anomalyco__opencode/` at the pinned v1 ref: `task.ts` resume path. The v2 adapter has no clone.

---

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "src/lib (OpenCode v1/v2 adapters, tool guard, config, asset plan, Pi delegate), agents/, scripts/ packaging",
  "freshness": {
    "vcs_reference": "2e996448c68a7b4f4b9d1780ad6f5361446c799a"
  },
  "budget": {
    "max_search_passes": 6,
    "max_candidate_inspections": 10,
    "exhausted": false
  },
  "candidates": [
    {
      "path_or_symbol": "src/lib/opencode-v2-tool-guard.ts:READ_ONLY_AGENT_NAMES/decideToolCall/installToolGuard",
      "description": "v2 execute.before guard: one global read-only allowlist keyed on an exact agent-name list, installed first and fail-closed",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/config-handler.ts:isSecuritySensitiveAgent/enforceSecuritySensitiveAgent",
      "description": "v1 enforcement of denies for security-sensitive agents at config time",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2.ts:applyPlannedAgent/replaceReadOnlyAgent/INSTALLER_ORDER",
      "description": "v2 agent install, read-only agent replacement and the installer ordering that puts the guard before agents",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "agents/research/connections-researcher.md",
      "description": "Bundled read-only subagent with explicit permission denies, the pattern the new roles follow",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/search-tool.ts:createSearchTool/createV2SearchTool/installSearch",
      "description": "Plugin tool registration on v1 (tool map) and v2 (tool.transform/editor.add), gated by a config flag",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v1.ts:readHasParent/hasParentBySession",
      "description": "v1 session.get parent lookup with a deadline and bounded memory",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-bootstrap.ts:parentIdOf",
      "description": "v2 ctx.session.get parentID read",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-commands.ts:ctx.session.prompt",
      "description": "v2 command forwarding through session.prompt",
      "disposition": "insufficient",
      "insufficiency_reason": "It forwards a command only to the current session, with no child addressing or ownership check."
    },
    {
      "path_or_symbol": "src/lib/pi-delegate-tool.ts:abort",
      "description": "Pi in-process delegate abort",
      "disposition": "insufficient",
      "insufficiency_reason": "It is Pi in-process only and holds no ids of dispatched children."
    }
  ]
}
```

---

## Key Technical Decisions

> *Historical (decisions below, through the roles bullet): written for the opt-in design. The `orchestration` key and the `agents/orchestration/` category were replaced by default-on placement; see the banner at the top.*

- **Config key: `orchestration`, user-owned, default off.** `orchestration.enabled` (boolean) turns on all six agents and the child-control tools. Two optional fields cover gaps native config cannot: `orchestration.seats` (`{ <name>: { model, variant? } }`) and `orchestration.routing_file` (a file whose text is appended to the orchestrator prompt, R6). `profiles` carry preset models; permission rules carry skills and MCP access. Project-level values are ignored.
- **Seats are planned agents, not native agents.** Systematic emits each seat as a copy of the bundled `councillor` (same prompt, permissions and `tools:`) with the seat's model and variant. A seat name that collides with any bundled or host agent name fails with a clear error. Seats therefore get the read-only policy, the v2 guard and fail-closed removal like any bundled role. On v1, enforcement replaces the emitted agents; on v2, a guard failure removes the protected planned agents.
- **Default agent only when safe.** On v1, with the key on, the orchestrator becomes `default_agent` only when it is unset or names a subagent; a named primary agent is left alone. On v2 the plugin default (`editor.default`) applies only when the user config sets no `default_agent`: the user value always wins, even when it names a subagent.
- **Resume ownership.** On v1 a `task` call that names a `task_id` is refused unless `session.get` on it succeeds and its `parentID` is the caller's session. A well-formed but unknown id is refused too, because the host would silently start a new child. It applies only with the key on, uses a fixed message and never falls back to a new dispatch. v2 `subagent` resume is already checked natively, and the v2 tools use the same `parentID` check.
- **Roles live in `agents/orchestration/`** (qualified id `systematic:orchestration:<name>`, overlay id `orchestration/<name>`). They are model-free `mode: subagent` files. The orchestrator is the one `mode: primary` file and needs a `checkAgentMode` exception.
- **One read-only policy source** (`src/lib/read-only-policy.ts`) feeds v1 (explicit `edit: deny` and `bash: deny`, enforced after overlays so an overlay cannot re-allow them; no `'*': deny`) and v2 (per-agent allowlist plus operator-granted MCP passthrough in the `execute.before` guard). It fails closed. `connections-researcher` behavior is unchanged.
- **No shell for read-only roles.** Explorer, oracle, councillor and every seat get no shell: `bash: deny` on v1 and nothing outside the guard allowlist on v2. They keep read, grep, glob, webfetch, `systematic_search` and operator-granted MCP. R8 is enforced, and repo history comes through MCP or file reads.
- **The orchestrator prompt is composed once per init, per host.** It is base routing text, the seat roster, a host section naming only the child-control tools that host has, and the operator's routing append. The roster lists seat names in sorted order, each with its provider (the prefix of its model); with no seats, the bundled `councillor` is the single seat. The prompt carries no skill index, no dates, no ids and no counts. Volatile state lives in messages.
- **Council is prompt procedure.** One attributed entry per seat (valid, failed, malformed, unavailable); synthesize usable entries only and label partial coverage; no usable entry means no recommendation; dissent stays attributed. Seats whose models share a provider run one at a time; the rest run in parallel. The grouping comes from the roster. An exhausted seat is recorded as failed.
- **Message, status and cancel are honest about uncertainty.** The caller session always comes from the host tool or hook context; the tools take only the target child id. A message to a child that is not busy or retrying is refused, since v1 stores it without running it and v2 refuses a settled child. Success reads "stored, consumption unconfirmed". A write with an uncertain outcome is never resent, because a timeout may already have stored it. On v1 the message passes the child's agent and model explicitly, read from its latest assistant message (a bare stored message runs as `build`); v1 does not apply a configured `variant` to a `task` child. An accepted abort is reported as "abort accepted" until status confirms a stop. Existence and ownership come from `session.get`, never from the status map.
- **Tool names carry the plugin prefix:** `systematic_task_message`, `systematic_task_status`, `systematic_task_cancel`, matching `systematic_search`.
- **Pi and Claude Code ship the five roles statically.** Their packages are build output, not per-user config, so the key cannot gate them. The roles are additive there and the orchestrator is excluded by its `mode: primary`. Seats are OpenCode-only. Role `tools:` lines stay inside Pi's accepted set (Read, Grep, Glob, Bash, Edit, Write, `systematic_search`) or the whole Pi catalog fails; read-only roles omit Bash, Edit and Write. The roles stay out of `CURATED_PERSONAS`.
- **Slim preflight is a v1 warning, not a block.** It reads the merged `plugin` array, not cache files, and names the Slim declaration and the fix: remove it and restart.

---

## Open Questions

### Resolved During Planning

- Role names and category (R4, R7): `explorer`, `oracle`, `designer`, `fixer`, `councillor` and `orchestrator` in `agents/orchestration/`. No collision with bundled names or skills; `explorer` is close to the v1 built-in `explore` but distinct.
- Non-bundled per-role skills and MCP access (R15): permission rules and `agents.*.skills` / `agents.*.permission` overlays carry them; `fast-generic` is native agent config and seats are `orchestration.seats`. No further schema is added for these. U3 proves it with a test, and a failed proof is the only trigger for a schema addition.
- Read-only on Pi and Claude Code (R8, R17): a positive `tools:` line (Read, Grep, Glob) on the read-only roles. Pi personas are not published for them.
- Designer without visual input: the designer prompt tells it to say plainly that it cannot see the image and not to infer visual detail from text. There is no runtime model detection.
- Prefix capture seam (R16): `createProbePlugin` JSONL per system transform plus a scripted model server, on v1. Operator routing append (R6): `orchestration.routing_file`, read once at setup.

### Deferred to Implementation

- Does a v1 message reach the child's current generation, or only the next round? The U1 probe records it; U5 sets the delivery mode.
- How a v2 `execute.before` call identifies an operator-granted MCP tool for the passthrough. Fail closed on anything unrecognized.

---

## Implementation Units

### Phase 1: Gate

- [x] **Unit 1: Pinned-host probe**

**Goal:** Answer the host questions that gate U4 to U6 and keep the answers as regression tests.

**Requirements:** R1, R8, R12, R13, R14

**Dependencies:** None

**Files:**
- Create: `tests/integration/orchestration-probe.test.ts`
- Modify: `tests/integration/fixtures/opencode-host.ts` (scripted provider helpers: a child that holds a permission wait, a child that runs several rounds)
- Modify: `scripts/host-contract-guard.ts` (the probe is listed in the V2 suite and the v1-current-only list); `tests/unit/host-contract-guard.test.ts` pins it

**Approach:**
- Run against OpenCode v1 1.19.6 and v2 2.4.2 with a scripted provider. No paid calls.
- Q1: does a plugin-supplied `mode: primary` agent appear, and does it work as `default_agent` when unset, when naming a subagent and when naming a primary?
- Q2: v1 `session.status` for busy, retry, finished, deleted and unknown ids; what an absent entry means.
- Q3: v1 `session.prompt` with `noReply` to a running child: when it is consumed (current generation or next round), which agent, model and variant a stored message carries when none is passed, behavior against a finished child, and behavior on a transport timeout.
- Q4: v1 `session.abort` on a running child and during a permission wait: whether a pending permission request survives, whether a late approval runs the tool, status afterward.
- Q5: does v1 `tool.execute.before` for `task` see `task_id` and the caller's `sessionID`, does a throw refuse the call without dispatching, and what the native resume does when its lookup fails.
- Q6: v2 child-state signals (`session.get` outcome, busy and idle timestamps, native `subagent` result) and steering a running versus a settled child.
- Stop rule: return to Marcus before building the U5 tools if the v1 host cannot do any one of these: deliver a message to a running child with the semantics in U5, report status, or abort.

**Execution note:** Probe-first. The assertions are the evidence; record "not supported" as a finding rather than skipping.

**Patterns to follow:**
- `runConnectIsolation`, local to `tests/integration/opencode-v1-isolation.test.ts`; `createToolHookProbe` in `connect-delegated-proof.ts`, v2-only.

**Test scenarios:**
- Integration: one test per Q1 to Q6 sub-question, each asserting the observed host behavior with the scripted provider.
- Error path: abort during a permission wait leaves no executable late approval; a lookup failure on resume is observed, not assumed.

**Verification:**
- Every Q has a recorded finding (observed, or not supported) that U8 carries into HARNESSES.md.
- Outcome: stop rule cleared; 23 v1 and 14 v2 tests pass.

### Phase 2: Opt-in foundation and roles

- [x] **Unit 2: Config key and opt-in agent gating** *(Historical: opt-in, replaced by default-on; see the banner at the top.)*

**Goal:** One user-owned key gates every orchestration agent on both OpenCode hosts, and sets the default agent safely.

**Requirements:** R2, R6, R15; AE1

**Dependencies:** None (U1 may drop the default-agent step)

**Files:**
- Modify: `src/lib/config-schema.ts` (the `orchestration` object)
- Modify: `src/lib/config-protected-fields.ts` (add `orchestration`)
- Modify: `src/lib/config.ts` (default, merge, project value ignored)
- Modify: `src/lib/capability-snapshot.ts` (verify it picks up the new protected path; edit only if it enumerates fields)
- Modify: `docs/scripts/generate-config-reference.ts` (`TOP_LEVEL_KEYS`)
- Modify: `src/lib/asset-plan.ts` (`collectAgents` gate), `src/lib/config-handler.ts` (v1 default agent), `src/lib/opencode-v2.ts` (v2 default agent)
- Regenerate: JSON Schema and `bundled-names.ts`, config reference in `docs/src/content/docs/reference/configuration.mdx`
- Test: `tests/unit/config.test.ts`, `config-schema.test.ts`, `asset-plan.test.ts`, `config-handler.test.ts`, `capability-snapshot.test.ts`, `generate-config-reference.test.ts`, `disable-parity.test.ts`, `tests/integration/opencode-v1.test.ts`, `opencode-v2.test.ts`

**Approach:**
- Five edits for a new top-level key: schema, `config.ts` protected field and merge, `capability-snapshot`, `TOP_LEVEL_KEYS`, then schema and reference regeneration.
- `collectAgents` skips the `orchestration` category unless `orchestration.enabled` is true, so both hosts agree.
- Default-agent rule: when enabled and the orchestrator is emitted, on v1 set `default_agent` only if unset or naming a subagent; on v2 set the plugin default and let a user `default_agent` win. Never when the orchestrator is in `disabled_agents`.
- `routing_file` is read once. `seats` is validated at parse time. `collectAgents` emits each seat as a planned agent copied from the bundled `councillor` with the seat's model and variant; a name that collides with a bundled or host agent fails with a clear error.
- Until U3 lands the real files, tests use a fixture bundle with an `orchestration/` category and a fixture `councillor`.

**Execution note:** Test-first.

**Patterns to follow:**
- `connect` and `search.enabled` in `src/lib/config-protected-fields.ts`; `isSearchEnabled` gating in `src/lib/opencode-v1.ts`.

**Test scenarios:**
- Happy path: key on emits six agents on v1 and v2 with identical names.
- Edge case (AE1): key off or absent leaves the agent inventory, bootstrap and goldens byte-identical to today.
- Error path: a project-level `orchestration.enabled: true` is ignored with the standard protected-field warning; a malformed `seats` or missing `routing_file` fails with a clear error.
- Happy path: a seat map of N entries emits N councillor copies carrying their models and variants; a seat name colliding with an existing agent fails with a clear error.
- Edge case: v1 `default_agent` unset, naming a subagent, naming a primary agent and naming `build`: set, set, preserved, preserved. v2: plugin default set with no user value, any user value wins. Orchestrator in `disabled_agents`: no agent and no default.
- Integration: schema, reference and bundled-name surfaces regenerate without drift.

**Verification:**
- A user without the key sees no difference in either host's agent list, and `bun run surfaces:affected --run` then `bun run surfaces:drift` pass.

- [x] **Unit 3: Role agents, read-only policy and guard generalization**

**Goal:** Five role files, with read-only roles enforced by one policy on v1 and v2.

**Requirements:** R7, R8, R9, R10, R15; AE3

**Dependencies:** U2

**Files:**
> *Historical: these paths and the opt-in registry bundle describe the first design; the roles now ship under `agents/review`, `agents/research`, `agents/design` and `agents/workflow`, and the registry bundle lists every portable agent.*

- Create: `agents/orchestration/explorer.md`, `oracle.md`, `designer.md`, `fixer.md`, `councillor.md`
- Create: `src/lib/read-only-policy.ts` (registration: a codemap entry in `ARCHITECTURE.md` and a row in `src/lib/AGENTS.md`)
- Modify: `src/lib/opencode-v2-tool-guard.ts`, `src/lib/opencode-v2.ts` (`replaceReadOnlyAgent`, `INSTALLER_ORDER`), `src/lib/config-handler.ts`
- Modify: `scripts/generate-registry.ts` (the `orchestration` category goes into a separate opt-in registry bundle, never the default agents bundle); `scripts/content-integrity.ts` only if the new category needs registering
- Regenerate: schema and bundled names, registry, docs reference pages
- Test: `tests/unit/read-only-policy.test.ts`, `opencode-v2-tool-guard.test.ts`, `config-handler.test.ts`, `generate-registry.test.ts`, `tests/integration/opencode-v1.test.ts`, `opencode-v2.test.ts`

**Approach:**
- Role files are model-free, `mode: subagent`, with explicit `temperature`. Every role denies dispatch (`task`, `subagent`). Read-only roles also deny `edit` and `bash` explicitly. No `'*': deny` block.
- Role prompts state the boundary, the brief-reading rule and the return shape. The councillor returns a structured verdict (stance, reasoning, uncertainty) so the orchestrator can tell malformed from valid. Designer states when it has no visual input.
- Policy: per agent, an allowlist (read, grep, glob, skill, `systematic_search`, `systematic_skill`, plus webfetch for explorer, oracle, councillor and seats) and an MCP passthrough for tools the operator granted. No shell. It covers explorer, oracle, councillor, every seat and `connections-researcher` (no webfetch or passthrough, unchanged verdicts).
- v1 applies the policy as explicit denies, re-asserted after overlays. v2 `decideToolCall` consults the same policy, including nested Code Mode calls the existing guard already handles. Both fail closed, and the guard installs before any policy agent.

**Execution note:** Characterization-first for `connections-researcher` verdicts, then test-first for the policy.

**Patterns to follow:**
- `agents/research/connections-researcher.md` and the reviewer `permission:` blocks.
- `tests/helpers/reviewer-tools-proof.ts` (`runReviewerOffer`, `throwawayAgentConfig`) and `permission-evaluator.ts`.

**Test scenarios:**
- Happy path: oracle reads, greps and fetches; a seat does the same.
- Error path (AE3): on v2 with a session allow for shell, edit and web, oracle, explorer and a seat refuse direct writes and Code Mode writes; no marker file appears and reads still succeed. A seat's write attempt is also refused on v1.
- Error path: a guard failure on v2 removes the seats and the other protected planned agents.
- Error path: on v1 the host request for oracle offers no `edit` or `bash`; an overlay setting `edit: allow` on oracle does not re-enable it.
- Edge case: an MCP tool the operator did not grant is refused; an unrecognized tool name is refused (fail closed).
- Integration: `connections-researcher` verdicts are identical before and after. An overlay giving explorer a non-bundled skill through a permission rule, and a native-config `fast-generic` agent, both resolve (R15).
- Edge case: designer and fixer can write but cannot dispatch.

**Verification:**
- The same policy source is the only place a read-only role's tools are defined.
- Content-integrity, registry and docs surfaces pass, including the `src/lib` registration checks, and the default OCX agents bundle is unchanged.

### Phase 3: Orchestrator and child control

- [x] **Unit 4: Orchestrator agent, routing, council and cache pin**

**Goal:** A primary orchestrator whose prompt carries routing and the council procedure, with a stable prefix.

**Requirements:** R4, R5, R6, R10, R11, R14, R16; AE7, AE8

**Dependencies:** U2, U3; U1 (default-agent finding)

**Files:**
- Create: `agents/orchestration/orchestrator.md` (`mode: primary`)
- Create: `src/lib/orchestration.ts` (prompt composition per host; registration in `ARCHITECTURE.md` and `src/lib/AGENTS.md`)
- Modify: `src/lib/asset-plan.ts` or the host emitters to call the composer; `scripts/content-integrity.ts` (`checkAgentMode` exception for the single primary orchestrator)
- Test: `tests/unit/orchestrator-prompt.test.ts` and its snapshot, `tests/unit/content-integrity.test.ts`, `tests/integration/opencode-v1.test.ts` (multi-turn capture)

**Approach:**
- Base prompt: when to delegate, role versus workflow agent by artifact, serial versus background, verify before acting, continue a finished child through `task_id`, treat a refused follow-up as final. It names workflows as authority and restates none.
- Host section lists only that host's child-control tools (three on each OpenCode host).
- Council procedure as in the Key Technical Decisions. Classification: unavailable (dispatch refused or agent missing), failed (child error, exhausted retry, cancel), malformed (empty or unusable output), valid.
- Compose once at init from base text, roster, host section and the routing append (read at setup, added last).
- Cache: a snapshot pins the composed prompt per host, with and without an append. One v1 integration test with a scripted model drives reads, edits, background dispatches and completion notices and compares every captured system prefix.

**Execution note:** Test-first for the snapshot and the content-integrity exception.

**Patterns to follow:**
- `tests/unit/bootstrap.test.ts` byte pins; `createProbePlugin` JSONL capture; the byte-identical history test in `opencode-v2.test.ts`.

**Test scenarios:**
- Happy path: the composed prompt contains routing for all five roles and the council procedure.
- Edge case (R5): it contains no skill index and no "load first" instruction.
- Edge case: a routing append is appended, never replaces; the snapshot differs only by the append.
- Edge case: the roster lists seats in sorted order with providers and is byte-stable across turns; with no seats it is the bundled `councillor`; seats sharing a provider are marked to run one at a time.
- Integration (AE8): a multi-turn v1 session produces byte-identical orchestrator prefixes across every request.
- Contract (AE7): the council text requires one entry per seat with a status, partial-coverage labeling, no recommendation with zero usable entries, attributed dissent, one-at-a-time seats within a shared provider, and "exhausted means failed".
- Contract (R17): the Pi and Claude Code outputs do not contain the orchestrator prompt.
- Error path: `checkAgentMode` still fails any other non-subagent bundled agent.

**Verification:**
- The pinned prompt and the byte-identical capture pass. Council behavior is verified at the prompt-contract level only (see Risks).

- [x] **Unit 5: Child-control tools and resume ownership**

**Goal:** Message, status and cancel on both OpenCode hosts for children the caller dispatched, plus the v1 resume refusal.

**Requirements:** R12, R13, R14; AE4, AE5, AE6

**Dependencies:** U1, U2

**Files:**
- Create: `src/lib/child-control.ts` (registration in `ARCHITECTURE.md` and `src/lib/AGENTS.md`)
- Modify: `src/lib/opencode-v1.ts` (tool map, add `tool.execute.before` to `REGISTERED_PLUGIN_HOOKS`), `src/lib/opencode-v2.ts` and `src/lib/opencode-v2-bootstrap.ts` (v2 tools)
- Modify: `scripts/content-integrity.ts` (hook assertion for `ARCHITECTURE.md`), `ARCHITECTURE.md` (hook table)
- Update: v1 goldens under `tests/fixtures/opencode-v1-goldens/` (use the goldens update switch)
- Test: `tests/unit/child-control.test.ts`, `tests/unit/opencode-v1-golden.test.ts`, `tests/integration/orchestration-child-control.test.ts`, `opencode-v2.test.ts`

**Approach:**
- Tools register only with the key on, so the off-state goldens do not change.
- Ownership (both hosts): `session.get` on the id, `parentID` must equal the caller's session. The caller comes from the host tool or hook context; the tool schemas take only the target child id. Every other outcome (foreign, unknown, deleted, grandchild, malformed, lookup failure) returns one fixed refusal that names no other session.
- v1 message: refuse a child that is not busy or retrying; read the child's agent and model from its latest assistant message; send through `session.prompt` with `noReply`, passing both explicitly.
- v1 status: `session.status` shows only busy and retry, and an absent entry looks the same for idle, finished, deleted and unknown. Report busy, retry, idle or gone, with existence from `session.get` (404 is gone).
- v1 cancel: `session.abort` cancels the model call and clears status but leaves pending permission requests, so cancel also replies `reject` to the child's pending requests. Then re-read status and report confirmed only when the child is not busy.
- v2: status reads `session.get` (`time.busy`, `time.idle`, `outcome`) plus `session.active()` and reports running, finished, interrupted or gone, and `unknown` only when the signals disagree or are missing. Message uses `session.prompt` with `delivery: 'queue'` to a running child; a settled child is refused and `resume:false` is never used to store into it. Cancel uses `session.interrupt`.
- The result strings are binding: "stored, consumption unconfirmed"; on a timeout or error "outcome uncertain, not resent"; "abort accepted, stop unconfirmed" when status is not idle.
- A terminal status read followed by a completion notice is the same completion.
- Resume hook: `tool.execute.before` on `task` with `task_id`, active only with the key on. It refuses any id whose `session.get` fails or whose `parentID` is not the caller, because any session can otherwise resume another's child and an unknown id starts a new one. A throw refuses cleanly and the model sees the message.

**Execution note:** Test-first.

**Patterns to follow:**
- `createSearchTool` / `createV2SearchTool` / `installSearch`; `readHasParent` for bounded lookups with a deadline.

**Test scenarios:**
- Happy path (AE4): on each host a direct child gets a message while running, status shows it running, cancel stops it and status then reads settled.
- Error path (AE4): foreign, unknown, well-formed-but-unknown, deleted, grandchild and malformed ids get the identical refusal from each tool and from v1 `task` resume, with no replacement session created.
- Error path: v1 message to a finished child is refused; a v2 settled child is refused and nothing is stored into it.
- Edge case: ownership holds for a direct child after compaction and after a server restart.
- Error path: message during execution, after finish, across a finish-and-resume race and on a transport timeout; none is resent.
- Error path: v1 cancel during a real permission wait rejects the pending request and no late mutation runs.
- Error path: with a stubbed client, an abort accepted while status is still busy reports "abort accepted, stop unconfirmed" (U1 could not produce this case on the host).
- Integration (AE6): a finished child resumed through its `task_id` continues; a refused resume ends there.
- Integration: terminal status read before the notice arrives, then the notice, counts once.
- Edge case (AE5): v2 status reports running, finished, interrupted and gone from real signals, and `unknown` when they are missing or disagree.
- Error path: a model-supplied caller or session argument is rejected (it is not in the schema) or ignored; ownership is still checked against the host context.
- Edge case: key off leaves `REGISTERED_PLUGIN_HOOKS` behavior and the goldens as today.

**Verification:**
- The real-host integration test passes on v1 and v2; the golden and hook-inventory gates pass.

### Phase 4: Coexistence, packaging and docs

- [x] **Unit 6: Slim warning on v1**

**Goal:** Warn on OpenCode v1 when Slim is declared alongside the orchestration profile.

**Requirements:** R1, R3

**Dependencies:** U1, U2

**Files:**
- Create: `src/lib/orchestration-preflight.ts` (registration in `ARCHITECTURE.md` and `src/lib/AGENTS.md`)
- Modify: `src/lib/opencode-v1.ts` (config hook)
- Test: `tests/unit/orchestration-preflight.test.ts`, `tests/integration/opencode-v1.test.ts`

**Approach:**
- Read the merged `plugin` array (singular key) and match Slim by package name, version and local path.
- With the key on and Slim present, log one warning naming the declaration and the fix: remove it and restart. Emission is not blocked.
- A Slim only in the package cache is not a declaration. With the key off, do nothing.

**Execution note:** Test-first.

**Test scenarios:**
- Error path: Slim declared in global config, in project config, and in either load order: one warning naming the declaration and the fix.
- Edge case: Slim present only in the cache: no warning.
- Happy path: clean opt-in loads with no warning.
- Edge case (AE1): key off with Slim declared: no warning and no change.
- Edge case: with the warning shown, the orchestration agents and tools are still emitted.

**Verification:**
- The warning text names the declaration and the fix.

- [x] **Unit 7: Pi and Claude Code packaging and role-only parity**

**Goal:** Roles ship on both hosts, the orchestrator and child-control guidance do not.

**Requirements:** R8, R17; AE9

**Dependencies:** U3, U4

**Files:**
- Modify: `src/pi.ts` (`buildAgentCatalog` excludes `mode: primary`), `scripts/build-pi-package-agents.ts`, `scripts/build-claude-code-plugin.ts` (skip the orchestrator, keep role `tools:`)
- Leave unchanged: `src/lib/pi-subagents-personas.ts` (`CURATED_PERSONAS`)
- Test: `tests/unit/build-claude-code-plugin.test.ts`, `build-pi-package-agents.test.ts`, `generate-registry.test.ts`, `generate-pi-subagents-personas.test.ts`, `tests/integration/pi.test.ts`, `claude-code.test.ts`

**Approach:**
- Exclude by the `mode: primary` predicate, not by name.
- Role `tools:` stays inside Pi's accepted set. Read-only roles list Read, Grep and Glob; designer and fixer add Bash, Edit and Write.
- Confirm no Pi or Claude Code guidance, bootstrap or profile reference mentions the child-control tools.

**Execution note:** Test-first for the exclusions.

**Test scenarios:**
- Happy path (AE9): all five roles dispatch on Pi and Claude Code, including the bundled `councillor` directly.
- Error path: a read-only role cannot write on either host.
- Edge case: the orchestrator is absent from the Pi catalog, `dist/pi-subagents/agents/` and the Claude Code build.
- Error path: a role with a `tools:` name outside Pi's set fails the catalog in a sentinel test, so the constraint is guarded.
- Edge case: persona fixtures are unchanged; no role is curated.
- Integration: built guidance on both hosts contains no `systematic_task_*` name or council procedure.

**Verification:**
- Packaging and persona-drift gates pass; the Pi catalog still registers `systematic_delegate`.

- [x] **Unit 8: Documentation and cutover runbook**

**Goal:** Record the evidence, the architecture and the operator runbook.

**Requirements:** R1, R2, R3, R15, R17

**Dependencies:** U1 to U7

**Files:**
- Modify: `HARNESSES.md` (role read-only rows by host, child-control rows, evidence IDs from U1)
- Modify: `ARCHITECTURE.md` (config key, agent category, hook table, host differences)
- Create: `docs/src/content/docs/guides/native-orchestration.mdx` (guide and cutover runbook; add it to the docs nav if the sidebar is explicit)
- Regenerate: `docs/src/content/docs/reference/configuration.mdx` (field reference)
- Modify: `tests/integration/host-contract-timings.json` (entries for the probe); `PROFILE_PASS_FLOORS` in `scripts/host-contract-guard.ts` if the floors should count the new passes

**Approach:**
- Runbook, in order: translate one Slim preset (preset model to `profiles`, per-role skills and MCP to permission rules, council presets to `orchestration.seats`, `fast-generic` to native agent config); in an isolated test environment with Slim disabled, exercise dispatch, follow-up, message, status, cancel and foreign-id refusal in a fresh session; drain the long-lived Slim sessions; enable v1 background dispatch where it is flagged; remove Slim; start fresh sessions; keep the old config for rollback.
- Rollback: drain, set the key off, restore the Slim config, restart fresh.
- State the accepted losses (wake, wait-for-user, child-question replies, model fallback chains) and that MCP writes are outside the read-only guarantee.
- Note that the `routing_file` contents are sent to the model provider with every request, and that scripted models show what the host offers, not what a live model does.

**Test scenarios:**
- Test expectation: none -- documentation only; the docs build, content-integrity and surface drift gates check it.

**Verification:**
- The docs build succeeds, `bun scripts/content-integrity.ts` passes, and every HARNESSES row cites a U1 or test evidence ID.
- AE2 is verified manually by running the runbook cutover.

---

## System-Wide Impact

- **Interaction graph:** a new `tool.execute.before` hook on v1, three tools, one guard policy shared by both OpenCode hosts, and a v1 config-time warning.
- **Error propagation:** every child-control refusal is a fixed message that names no other session. A guard failure fails closed.
- **State lifecycle risks:** session-parent lookups are cached with a bounded map and never written. The composed orchestrator prompt is built once per init, so a config reload is the only way it changes.
- **API surface parity:** both OpenCode hosts get three tools, Pi and Claude Code get none. Each host's guidance names only what it has.
- **Integration coverage:** the probe, the v1 multi-turn capture and the v2 session-allow proof are real-host tests that unit mocks cannot replace.
- **Unchanged invariants:** with the key off, agents, bootstrap, goldens and workflow agents are unchanged on OpenCode. `connections-researcher` verdicts are unchanged. The bootstrap remains the only skill-loading authority.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A v1 deny list leaves MCP and unnamed tools offered | MCP is outside the guarantee by decision; v2 allowlist plus doc note; no `'*': deny` blocks |
| An overlay re-allows `edit` or `bash` on a read-only role on v1 | Enforcement runs after overlays; tested |
| Council synthesis quality is model behavior, not code | Verified at the prompt-contract level only; scripted tests do not prove live model synthesis |
| A new `tool.execute.before` hook perturbs the off state | Registered behind the key; goldens and hook-inventory gate pin the off state |
| OCX ships the orchestration agents to users who did not opt in | U3 emits the category as a separate opt-in registry bundle *(Historical: opt-in, replaced by default-on; see the banner at the top.)* |
| Slim and Systematic load together on v2, which has no preflight | The runbook's remove-Slim-and-start-fresh step; the v2 inventory check is declined |

Declined, with the reason in one line each:

- A v2 Slim check from the plugin inventory after activation: no v2 failure is recorded from its absence, and the runbook's remove-Slim-and-start-fresh step covers it.
- A separate ownership store: the persisted `session.get` `parentID` covers it.
- Separate Code Mode machinery: v2 `execute.before` covers it, and pinned v1 `execute` exposes MCP only.
- Session migration at cutover: draining plus fresh sessions covers it.
- Custom rate-limit recovery for the council: the host retry plus serializing seats that share a provider covers it.
- Slim's idle nudge for unfinished todos: not established as needed at the current pin (wake dropped).
- MCP write enforcement: outside the guarantee by decision; doc note only.
- `routing_file` contents reaching the model provider: covered by the user-owned key (project values ignored); it is the operator's own file.

---

## Documentation / Operational Notes

- The cutover is an operator runbook, not code (U8). Regenerate surfaces before the PR (`bun run surfaces:affected --run`, then `bun run surfaces:drift`).

---

## Sources & References

- **Origin document:** `docs/brainstorms/2026-08-01-systematic-native-orchestration-requirements.md`. This path is gitignored and untracked, so a clone will not contain it. The requirements, acceptance examples, scope boundaries and decisions it holds are carried into this plan.
- Related code: `src/lib/opencode-v2-tool-guard.ts`, `src/lib/config-handler.ts`, `src/lib/asset-plan.ts`, `src/lib/opencode-v1.ts`, `src/lib/opencode-v2.ts`, `src/pi.ts`, `scripts/build-claude-code-plugin.ts`, `scripts/content-integrity.ts`.
- Related past work: `docs/plans/2026-05-05-001-feat-ce-work-beta-graduation-plan.md` (native task dispatch for `ce:work`), completed. `docs/plans/2026-11-29-001-fix-bootstrap-primary-sessions-only-plan.md` (bootstrap on primary sessions only), completed. `docs/ideation/2026-10-25-open-ideation.md` recorded this work as parked pending the decision to drop the external orchestrator; that decision is made.
- Host evidence: `HARNESSES.md`; OpenCode v1 1.19.6 and v2 2.4.2 as pinned in `package.json`. External: oh-my-opencode-slim v3.0.7, `https://github.com/alvinunreal/oh-my-opencode-slim/tree/v3.0.7`.
