---
title: "feat: Add sketcher, a minimal primary agent for OpenCode v2"
type: feat
status: active
date: 2026-12-11
origin: docs/brainstorms/2026-12-11-sketcher-minimal-primary-agent-requirements.md
---

# feat: Add sketcher, a minimal primary agent for OpenCode v2

## Overview

Add an opt-in primary agent named `sketcher` on OpenCode v2. It carries a short prompt ported from microsoft/FreeHand, a tool surface limited to the host shell tool, the Code Mode `execute` tool, or both, a skills list in its system text, and a usage meter line after each step. The Systematic bootstrap does not reach its requests.

## Problem Frame

Systematic's only primary agent is the orchestrator, which carries a long prompt, the bootstrap and the host's full tool list. FreeHand argues the opposite design for frontier models: a short descriptive prompt and one shell tool. Systematic has no way to run a session in that style, and its bootstrap reaches every primary session (see origin: `docs/brainstorms/2026-12-11-sketcher-minimal-primary-agent-requirements.md`).

## Requirements Trace

- R1. A primary agent named `sketcher` on OpenCode v2, never offered as a subagent.
- R2. Off until turned on in Systematic's configuration; absent from the host while off.
- R3. Turning it on changes nothing about the orchestrator, other bundled agents, or the default agent.
- R4. The prompt is FreeHand's at v0.1.5 plus its interactive-session note, with the tool names substituted and the editable-transcript paragraph removed.
- R5. The prompt replaces the host base prompt; no Systematic bootstrap, skill-tool guidance or workflow text reaches a `sketcher` request.
- R6. The host's environment block and instruction files still reach the session.
- R7. A setting selects `shell`, `execute` or `both`; every other tool is absent from the request.
- R8. Where the shell is offered directly, the model can set a timeout and start a background job.
- R9. Limiting the tool surface does not change whether a command needs approval.
- R10. The agent stops after 1,000 steps for one user message.
- R11. The model receives a list of available skills (name, description, file path) once; there is no skill tool.
- R12. After every step the model sees one meter line in FreeHand's format.
- R13. Each meter line keeps its text and position in every later request, so it stays in the cached prefix. The origin asked for a line stored in the session; Unit 1 showed the host cannot store one during a turn without extending the turn.
- R14. `ATTRIBUTIONS.md` credits FreeHand; the docs say what differs.

## Scope Boundaries

- OpenCode v1, Pi and Claude Code never receive `sketcher`.
- No model-edited transcript, cost budget, FreeHand hooks, or FreeHand shell behaviours beyond R8 (see origin).
- No change to the orchestrator's prompt, routing or child-control tools.
- No control over what other plugins add to a session.
- No evaluation harness; the comparison with orchestrator sessions is done by hand from the trace store.

## Context & Research

### Relevant Code and Patterns

- `agents/workflow/orchestrator.md`: the existing `mode: primary` markdown agent.
- `src/lib/asset-plan.ts`: `buildAssetPlan`, `collectAgents`, `composeOrchestrator`, `withChildControlDenies`, `isNominatableDefault`. Takes a `host` input. `withChildControlDenies` already denies the child-control tools to every agent except the orchestrator, and nothing nominates a second default.
- `src/lib/opencode-v2.ts`: `setupOpenCodeV2`, `V2Installers`, `DEFAULT_INSTALLERS`, `INSTALLER_ORDER`, `installAgents`, `applyPlannedAgent`, `writeAgentFields` (sets `system`, `mode`, `hidden`, `steps`, `permissions`).
- `src/lib/opencode-v2-bootstrap.ts`: `installBootstrap` puts the `systematic.bootstrap` instruction entry per session from the `prompt` hook, which is not told the agent.
- `src/lib/opencode-v2-skills.ts`: `installSkills` registers a `context` hook, whose input carries the agent, the tools and a mutable system; `readBundledSkills` returns enabled skills with name, description and path.
- `src/lib/skills.ts` `findSkillsInDir` and `src/lib/discovered-skills.ts` `discoverSkills`: bundled, user and project skill discovery with file paths.
- `src/lib/config-schema.ts` (`BootstrapSchema`, `trustProtected`), `src/lib/config.ts` (merge functions, `PROJECT_ALWAYS_PROTECTED_FIELDS`, `collectProjectProtectedFields`), `src/lib/config-protected-fields.ts`, `docs/scripts/generate-config-reference.ts` (`TOP_LEVEL_KEYS`): the path for one new user-only config key.
- `scripts/content-integrity.ts`: `isPrimaryAgentFile` and `checkAgentMode` allow exactly one primary agent by name; new `src/lib/` modules need an `ARCHITECTURE.md` codemap entry and a `src/lib/AGENTS.md` table row.
- `tests/integration/orchestration-tool-scope.test.ts` and `tests/integration/fixtures/opencode-host.ts` (`startProgrammableModelServer`, `chatToolNames`, `createV2AgentProbe`): real-host tests that assert what a request contains.
- `scripts/host-contract-guard.ts` lists integration files per host profile; `scripts/opencode-host-pins.json` pins v2 `2.4.6` with floor `2.2.5`. The host source for this plan was read at `2.4.4`.
- Nothing in `src/` reads session events, usage or cost, or writes a stored message today.

### Institutional Learnings

- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: v2 permission rules are last-match-wins and later rule sources follow the agent's. An agent-level allow can override a user's ask, and a later allow can reveal a tool an agent denied.
- `docs/solutions/integration-issues/cross-harness-tools-frontmatter-divergence-2026-08-16.md`: do not treat frontmatter as proof of the offered tools; inspect the request.
- `docs/solutions/logic-errors/pi-chained-bootstrap-composition-2026-07-14.md`: when removing injected text, remove only the exact text Systematic owns.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "src/lib (OpenCode v2 adapter, asset plan, config, skills discovery), agents/workflow, scripts/content-integrity.ts, scripts/lib/generated-surfaces.ts",
  "freshness": {
    "vcs_reference": "32678e1a920bc9356df03a6a891e24c003418f5e"
  },
  "budget": {
    "max_search_passes": 3,
    "max_candidate_inspections": 12,
    "exhausted": false
  },
  "candidates": [
    {
      "path_or_symbol": "src/lib/opencode-v2.ts#installAgents / applyPlannedAgent / writeAgentFields",
      "description": "Registers every planned agent through ctx.agent.transform: system prompt, mode, hidden, steps, permissions, default agent.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/asset-plan.ts#buildAssetPlan / collectAgents / isNominatableDefault",
      "description": "Plans bundled agents from agents/**/*.md for every host. Opt-out only; names the orchestrator as the only default.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-bootstrap.ts#installBootstrap",
      "description": "Puts the systematic.bootstrap instruction entry per session from the prompt hook. Its only exemption is a session with a parent.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-skills.ts#installSkills",
      "description": "Registers a context hook whose input carries the agent name; today it only restores truncated skill output.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-tool-guard.ts#buildGuardTable / decideToolCall",
      "description": "Agent-name-keyed execute.before guard that refuses calls.",
      "disposition": "insufficient",
      "insufficiency_reason": "It refuses calls after the tool is offered; it cannot remove schemas from the request."
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-skills.ts#readBundledSkills",
      "description": "Enabled bundled skills as v2 records with id, name, description and absolute path.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/discovered-skills.ts#discoverSkills",
      "description": "User and project skill discovery with name, description and skillPath.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/skill-catalog.ts#buildCatalogEntries / renderCatalogCompact",
      "description": "Filtered name and description list for tool descriptions.",
      "disposition": "insufficient",
      "insufficiency_reason": "Carries no file path, which the skills list requires."
    },
    {
      "path_or_symbol": "src/lib/config-schema.ts#BootstrapSchema / CouncilSeatsSchema",
      "description": "Existing opt-in and user-only config-key patterns with trust tagging.",
      "disposition": "extend"
    }
  ]
}
```

## Key Technical Decisions

- **One permission rule for `sketcher`: deny the `skill` tool.** The host builds its own skills guidance from the permission rules before the `context` hook runs, and drops that guidance when the skill tool is denied. The rule cannot affect shell approvals.
- **Every other tool is removed from each request in the `context` hook, not by rules.** Rules cannot meet R7 and R9 together: a user rule placed after the plugin's can reveal a denied tool, and a plugin allow can override a user's ask.
- **Markdown agent with a plan gate.** `sketcher` is `agents/workflow/sketcher.md`, emitted by the asset plan only when the host is OpenCode v2 and the config key is on. This keeps the prompt beside the other agents for attribution and reuses registration, overlays and name validation. Pi and Claude Code already exclude any `mode: primary` file.
- **Behaviour follows the agent making the request.** The `context` hook is the only place the agent is known per request, so tool pruning and bootstrap removal happen there. Switching agents mid-session switches behaviour on the next request; stored history is never rewritten.
- **Project skills are listed only when the user turns that on.** By default the list holds bundled and user skills. A user-only `project_skills` setting adds the project's own, as FreeHand lists a project's skills only in a trusted folder. `sketcher` replaces the host's skills block, so the plugin alone decides what a checkout can put in this agent's system text.
- **The skills list is part of the agent's system text**, composed when the agent is planned. It is stable for the session, so it stays in the cached prefix, and it sits where the host puts the environment block.
- **The meter lines are inserted by the `context` hook, not stored.** For every completed `sketcher` step the hook inserts that step's line directly after the step's tool results, or after the assistant message for a final text step. Each request is then the previous request plus appended messages, which is what a provider cache hit requires. This holds while the session keeps its original history: another agent's requests omit the lines, and compaction can remove the points they attach to.
- **Each line is a pure function of the session's stored step data.** The hook reads each step's tokens and cost from the session context, where step N is already present when request N+1 is built. The step-ended event arrives one request later and is not used. Nothing is kept in plugin storage, and the lines recompute identically after a restart.
- **The line keeps FreeHand's `turn` label and counts `sketcher` model steps for the life of the session.** Elapsed time runs from the first counted step to the end of the step the line describes, so a line never changes once rendered.
- **No host version check is added.** Unit 1 found every behaviour the `shell` setting needs on the floor, 2.2.5. The shell inside `execute` needs the host's full Code Mode flag, which takes effect from 2.3.2; below that, `execute` reaches no shell, as when the flag is off.
- **Ownership is decided per request by the system text.** User config overlays a same-named agent after plugin setup, so the asset plan cannot see it. A request whose agent is `sketcher` and whose system text is the bundled agent's composed text is the bundled agent, including when a user overlay changes its model or permissions; it gets `sketcher` behaviour. A request with any other system text is the user's own agent and is left alone: no tool pruning, no bootstrap removal, no meter.
- **The agent is published only after its hook registers.** If the `context` hook cannot be installed, `sketcher` is not offered, as with the existing tool guard.
- **Through `execute` the model reaches what the host's catalog offers under the user's permissions, and none of Systematic's tools.** The skill, search and child-control tools are not reachable from a `sketcher` session by any path.
- **An unrealizable setting is reported, not substituted**, except the one substitution the origin defines: `both` behaves as `execute` when the host has moved the shell inside it.
- **Config changes apply on restart.** The v2 adapter closes over a setup-time snapshot and a reload replays transforms only.
- **The config key is user-only**, because it changes which tools an agent is offered.
- **Host behaviour is tested first and recorded.** Unit 1 runs the open host behaviours on a real host and records the results in `HARNESSES.md`.

## Open Questions

### Resolved During Planning

- Does OpenCode's shell tool meet R8? Yes for the direct tool, which takes a timeout and a background flag. The shell reached through `execute` takes neither.
- Does the host's `steps` field meet R10? Yes. At the limit the host makes the final step text-only; it does not error. There is no host default.
- Can the shell be reached through `execute`? Only when the host's global full Code Mode flag is on. It ships off and a plugin cannot set it per agent. The `execute` setting is documented with that dependency.
- Where does the bootstrap skip go? In the `context` hook; the `prompt` hook is not told the agent.
- Stored or inserted meter? Inserted per request at a fixed position. A stored message during a turn extends the turn on every option tried; a clean store is possible only at turn end.
- Is the bootstrap a separate system part? No. All instruction entries share one text part, with a metadata list of key and text. The bootstrap is cut by its own key's exact text.
- Does Code Mode catalog text remain when `execute` is removed? Yes. It lists none of Systematic's tools and is cut by its key when the setting is `shell`.
- What does `execute` reach? Host Code Mode tools only. Systematic's tools are unknown to it on every version tested.

### Deferred to Implementation

- The role of the inserted meter message. A user-role text message leaves two user messages adjacent on the Anthropic wire; a system-role message is folded by the host into the tool-result message. Neither was sent to a real provider.
- How the hook tells which stored steps were `sketcher`'s, for sessions that switch agents.
- Whether a non-zero cost appears on stored steps; the scripted provider has no price.
- The `temperature` value for the agent file. The content-integrity gate requires one, and FreeHand sets none.
- The exact tool-line wording of the prompt under each setting.

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

| Setting | Host state | Tools in the request | Outcome |
|---|---|---|---|
| `shell` | shell offered directly | shell | as configured |
| `shell` | shell moved inside `execute` | none usable | reported as unrealizable |
| `execute` | Code Mode on | `execute` | shell reachable only with host full Code Mode |
| `execute` | Code Mode off | none usable | reported as unrealizable |
| `both` | shell direct, Code Mode on | shell, `execute` | as configured |
| `both` | shell moved inside `execute` | `execute` | behaves as `execute` |
| `both` | Code Mode off | shell | reported; shell still offered |
| any | user denies the shell | whatever the host offers | user's deny honoured |

Per request for a `sketcher` session: the `context` hook keeps only the selected tools, removes Systematic's bootstrap text from the system text, cuts the Code Mode catalog text when `execute` is not selected, and inserts one meter line after each completed `sketcher` step.

## Implementation Units

- [ ] **Unit 1: Test and record the open host behaviours**

**Goal:** Run the host behaviours that source reading left open on a real v2 host with a scripted model, and record the results.

**Requirements:** R5, R7, R9, R10, R13

**Dependencies:** None

**Files:**
- Create: `tests/integration/sketcher-probe.test.ts`
- Modify: `scripts/host-contract-guard.ts`, `HARNESSES.md`

**Approach:**
- Use a throwaway plugin fixture that registers a primary agent and exercises each behaviour in isolation.
- Record each result as a `HARNESSES.md` evidence entry; mark anything not observed as unverified.
- Run against the pinned host and the floor. A behaviour that holds only above the floor sets the minimum host version for `sketcher`.
- Report the results to the owner.

**Execution note:** Characterization first. These tests record what the host does before any product code exists.

**Patterns to follow:**
- `tests/integration/orchestration-probe.test.ts`, `tests/integration/orchestration-tool-scope.test.ts`

**Test scenarios:**
- Integration: a `context` hook that keeps one tool key yields a request whose tool list is exactly that tool.
- Integration: a call to a pruned tool is refused.
- Integration: with a user rule that asks for shell commands and no plugin rules, a shell call from the pruned agent still asks.
- Integration: with a user global ask-everything rule, the pruned request still lists one tool.
- Integration: a `context` hook removes the bootstrap text from the system text for one agent, and another agent's request in the same session still has it.
- Integration: record where a message stored from a step-ended handler lands and whether the turn is extended. Observed: one request late, and every option extends the turn (`OC2-SK-STORE`).
- Integration: record whether a message stored at the end of a turn, with the session left asleep, is present when the next user message is sent. Observed: yes (`OC2-SK-STORE`).
- Integration: record whether a message inserted by the `context` hook after a step's tool results keeps each request append-only. Observed: yes when built from the session's step data (`OC2-SK-OVERLAY`).
- Integration: a step with two parallel tool calls yields one step-ended event.
- Integration: an agent with a step limit of 3 makes a text-only third step and stops.
- Integration: with `execute` pruned, record whether Code Mode catalog text remains in the system text.
- Integration: an agent that denies the `skill` tool gets no host skills block and no instruction to use a skill tool, including after a later session-level allow.
- Integration: with `execute` as the only tool, record which tools a call inside `execute` can reach, and whether Systematic's skill, search and child-control tools are among them.
- Integration: with the host's full Code Mode on, a shell call made inside `execute` asks under a user ask rule and is refused under a user deny rule.
- Integration: record whether a step-ended event can be tied to the request that produced it.

**Verification:**
- Every scenario has a recorded outcome on the pinned host, and on the floor or a stated reason it could not run there.

- [ ] **Unit 2: Add the `sketcher` config key**

**Goal:** A user-only config key that turns the agent on and selects the tool setting.

**Requirements:** R2, R7

**Dependencies:** None

**Files:**
- Modify: `src/lib/config-schema.ts`, `src/lib/config.ts`, `src/lib/config-protected-fields.ts`, `docs/scripts/generate-config-reference.ts`
- Modify (generated): `docs/public/schemas/`, `docs/src/content/docs/reference/configuration.mdx`
- Test: `tests/unit/config-schema.test.ts`, `tests/unit/config.test.ts`, `tests/unit/generate-config-reference.test.ts`

**Approach:**
- One object key with an `enabled` boolean (default off), a `tools` enum of `shell`, `execute`, `both` (default `shell`), and a `project_skills` boolean (default off).
- Register it as user-only: the `trustProtected` tag in `src/lib/config-schema.ts`, both protected-field lists in `src/lib/config.ts` with the warning text for a project-level attempt, and `src/lib/config-protected-fields.ts`. Add it to `TOP_LEVEL_KEYS` in the docs generator.

**Patterns to follow:**
- `BootstrapSchema`, `CouncilSeatsSchema`, `mergeCouncilSeats`

**Test scenarios:**
- Happy path: an empty config resolves to off with `shell`.
- Happy path: user config with the key on and `tools: both` resolves to those values.
- Error path: an unknown `tools` value is rejected with a message naming the three values.
- Error path: the key in project config is ignored with the protected-field warning.
- Happy path: `project_skills` defaults to off and resolves to on when user config sets it.
- Happy path: the generated reference lists the key and its three sub-fields.

**Verification:**
- `surfaces:affected --run` then `surfaces:drift` pass.

- [ ] **Unit 3: Define the agent and gate its emission**

**Goal:** The `sketcher` agent exists in the plan only on OpenCode v2 with the key on, with its composed system text.

**Requirements:** R1, R2, R3, R4, R6, R10, R11

**Dependencies:** Unit 2. Read FreeHand's licence file at the pin before creating the agent file.

**Files:**
- Create: `agents/workflow/sketcher.md`, `src/lib/sketcher.ts`
- Modify: `src/lib/asset-plan.ts`, `scripts/content-integrity.ts`, `ARCHITECTURE.md`, `src/lib/AGENTS.md`
- Modify (generated): `src/lib/bundled-names.ts`, `docs/public/schemas/`
- Test: `tests/unit/sketcher.test.ts`, `tests/unit/asset-plan.test.ts`, `tests/unit/content-integrity.test.ts`, `tests/unit/orchestration-agents.test.ts`

**Approach:**
- The agent file holds the ported prompt, `mode: primary`, a step limit of 1,000, and one permission rule that denies the `skill` tool.
- `src/lib/sketcher.ts` composes the system text: the prompt with the tool line for the setting, followed by the skills list.
- The skills list covers enabled bundled skills and discovered user skills, plus discovered project skills when `project_skills` is on, one entry per name, leaving out disabled skills, those that opt out of model invocation, and any skill the user's own permission rules deny. That last filter is the one the host applies to its own skills block, which `sketcher` replaces. With no skills, the block is omitted.
- The asset plan drops the agent unless the host is OpenCode v2 and the key is on.
- Extend the content-integrity primary-agent check and the tests that assert a single primary agent.
- Confirm the Pi and Claude Code builds still exclude it by mode.

**Patterns to follow:**
- `composeOrchestrator` in `src/lib/asset-plan.ts`, `src/lib/orchestrator.ts`

**Test scenarios:**
- Happy path: host v2 with the key on yields a `sketcher` agent with mode primary and a step limit of 1,000.
- Happy path: the key off yields no `sketcher` agent on any host.
- Happy path: the key on with host v1 yields no `sketcher` agent.
- Happy path: with the key on, the orchestrator's prompt, permissions and the default agent are identical to the key-off plan.
- Happy path: the composed text for `shell` names the shell tool; for `execute` names `execute`; for `both` names both.
- Happy path: the composed text contains each enabled skill's name, description and path once.
- Edge case: a disabled skill and a skill that opts out of model invocation are absent from the list.
- Happy path: with `project_skills` off and no deny rule, a project skill's description and path are absent from the composed text and a bundled skill is present.
- Happy path: with `project_skills` on, the project skill is listed.
- Edge case: with `project_skills` on, a project skill the user's permission rules deny is absent from the list, and an undenied bundled skill is present.
- Edge case: with no skills, the text has no skills block.
- Happy path: the composed text contains none of the bootstrap text and no mention of `systematic_skill`.
- Happy path: the Pi persona list and the Claude Code agent list do not contain `sketcher`.
- Happy path: the content-integrity gate accepts two primary agents by name and still rejects a third.

**Verification:**
- `bun scripts/content-integrity.ts` passes, and `surfaces:regen` then `surfaces:drift` pass.

- [ ] **Unit 4: Limit the request for `sketcher` on v2**

**Goal:** A `sketcher` request offers only the selected tools and carries no Systematic bootstrap.

**Requirements:** R5, R6, R7, R8, R9

**Dependencies:** Unit 3

**Files:**
- Create: `src/lib/opencode-v2-sketcher.ts`
- Modify: `src/lib/opencode-v2.ts`, `scripts/host-contract-guard.ts`, `ARCHITECTURE.md`, `src/lib/AGENTS.md`, `HARNESSES.md`
- Test: `tests/unit/opencode-v2-sketcher.test.ts`, `tests/integration/sketcher.test.ts`

**Approach:**
- A new installer registers a `context` hook that acts only when the request's agent is `sketcher` and its system text is the bundled agent's composed text.
- The installer runs before the agents installer. If the hook does not register, the agents installer does not publish `sketcher`, and a diagnostic says why.
- It keeps the tool keys for the setting, following the table in High-Level Technical Design, and removes only Systematic's own bootstrap text from the system text.
- When the setting is `shell`, it also cuts the Code Mode catalog text by its key.
- An unrealizable setting produces one diagnostic per session.
- The installer is absent when the plan has no `sketcher` agent.

**Patterns to follow:**
- `installSkills` in `src/lib/opencode-v2-skills.ts`, `installBootstrap`

**Test scenarios:**
- Integration: with `shell`, the first request has the `sketcher` prompt, the host environment block, exactly one tool, and no bootstrap text.
- Integration: with `both`, the request offers the shell and `execute` and nothing else.
- Integration: the shell tool in a `sketcher` request still has its timeout and background fields.
- Integration: with `execute`, the request offers `execute` alone.
- Integration: with the key off, the host's agent list has no `sketcher` and the orchestrator's request is unchanged.
- Integration: a session started in the orchestrator and switched to `sketcher` has no bootstrap text in the `sketcher` request, and has it again after switching back.
- Integration: a user rule that asks for shell commands still asks under `sketcher`.
- Integration: a subagent dispatch naming `sketcher` does not run it.
- Integration: with the key on and a user-configured agent named `sketcher` that has its own prompt, that agent's request keeps its own tools and the bootstrap, and no meter line is stored.
- Integration: with a user overlay that changes only the model of `sketcher`, the request keeps the bundled prompt and gets the selected tools only, no bootstrap, and a meter line.
- Integration: a call inside `execute` cannot reach Systematic's skill, search or child-control tools.
- Error path: when the `context` hook fails to register, the host's agent list has no `sketcher`.
- Happy path: the hook leaves a request for any other agent untouched.
- Edge case: `shell` when the host offers no direct shell yields a diagnostic and no substituted tool.
- Edge case: `both` when the shell is inside `execute` yields `execute` alone and no diagnostic.
- Edge case: system text from another plugin is preserved when the bootstrap text is removed.

**Verification:**
- The real-host tests pass on the pinned host; the unit suite, type check and lint pass.

- [ ] **Unit 5: Insert the meter line after each step**

**Goal:** One meter line per completed `sketcher` step, at a fixed position in every request.

**Requirements:** R12, R13

**Dependencies:** Unit 4

**Files:**
- Create: `src/lib/sketcher-meter.ts`
- Modify: `src/lib/opencode-v2-sketcher.ts`, `ARCHITECTURE.md`, `src/lib/AGENTS.md`, `HARNESSES.md`
- Test: `tests/unit/sketcher-meter.test.ts`, `tests/unit/opencode-v2-sketcher.test.ts`, `tests/integration/sketcher.test.ts`

**Approach:**
- `src/lib/sketcher-meter.ts` is pure: from an ordered list of step records it returns each step's line in FreeHand's format.
- In the `context` hook, read the session's steps from the session context, keep `sketcher`'s, and insert each line after the tool message that answers its step, or after the assistant message for a final text step.
- A line is rendered only from stored step data and never from the clock or from events.
- The lines are not written to the session and do not show in the session view.
- If the session context cannot be read, the request goes out without new lines and the failure is reported once.

**Technical design:** *(directional)* `[harness] turn N | context C / W tokens | total in I (cached K) out O | $X.XX | M.M min elapsed`, with ` / W` and the cost part omitted when unknown.

**Test scenarios:**
- Happy path: the first step renders step 1 with that step's context size and totals.
- Happy path: a second step adds its tokens to the totals and increments the step.
- Edge case: a step with no known cost renders no cost part.
- Edge case: an unknown context window renders the context size without a denominator.
- Edge case: rendering the same step list twice gives byte-identical lines.
- Edge case: a step made by another agent is not counted and gets no line.
- Edge case: an aborted model call with no completed step gets no line.
- Error path: when the session context cannot be read, the request is sent without new lines and one diagnostic is reported.
- Integration: over a five-step turn, each request is the previous request's messages plus appended messages only, and step N's line is in request N+1.
- Integration: a step with two parallel tool calls gets one line, placed after the tool message.
- Integration: on a second user turn and after a host restart, the earlier lines are byte-identical and in the same positions.
- Integration: after switching to the orchestrator, its requests carry no meter lines; after switching back, the earlier lines return unchanged.

**Verification:**
- The real-host tests pass on the pinned host; a manual `sketcher` session shows one meter line per step in the recorded requests.

- [ ] **Unit 6: Attribution and documentation**

**Goal:** Credit the source and document the agent, its settings and its limits.

**Requirements:** R14

**Dependencies:** Units 2 to 5

**Files:**
- Create: `docs/src/content/docs/guides/sketcher.mdx`
- Modify: `ATTRIBUTIONS.md`, `README.md`, `STRUCTURE.md`, `src/lib/AGENTS.md`, `HARNESSES.md`

**Approach:**
- The attribution entry follows the existing per-source format: repository, pinned tag and commit, licence, copyright, files derived, adaptation notes, licence text.
- The guide covers how to enable it, the three settings and what each can reach, the full Code Mode dependency of `execute`, the differences from FreeHand, and that it suits frontier models.
- Correct the statements that the orchestrator is the only primary agent.

**Test scenarios:**
- Test expectation: none -- documentation and attribution only. The content-integrity gate and docs build cover links and references.

**Verification:**
- `bun run docs:verify` and `bun scripts/content-integrity.ts` pass.

## System-Wide Impact

- **Interaction graph:** A new v2 installer adds a `context` hook. The existing skills `context` hook and the bootstrap `prompt` hook are unchanged.
- **Error propagation:** Diagnostics for an unrealizable setting, a withheld agent and an unreadable session context are reported and never fail a turn.
- **State lifecycle risks:** None held by the plugin. Meter lines are recomputed from the session on every request.
- **API surface parity:** v1, Pi and Claude Code are unaffected by design. The plan gate and the mode-based exclusions are both tested.
- **Integration coverage:** Request contents, approvals, and append-only message lists are shown only on a real host.
- **Unchanged invariants:** The bootstrap still reaches every other primary session. The orchestrator stays the only agent nominated as default and the only one with child-control tools.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A real provider rejects the inserted meter message | Choose the message role in Unit 5 from one live request through an approved route |
| A late or changed line breaks the cached prefix | Lines come only from stored step data and are checked for append-only requests on the real host |
| `execute` exposes host tools that can run commands outside the shell tool, such as scheduled automations | Documented: through `execute` the model reaches the host's catalog under the user's permissions |
| A host update changes tool keys or the step event | The real-host tests run on every host pin bump |
| FreeHand's licence does not permit reusing the prompt text as assumed | Read the licence at the pin before creating the agent file in Unit 3 |
| Declined — withholding a tool setting until a host test shows each guarantee | Covered by Unit 1's results: tool removal, call refusal and unchanged approvals held on the pinned host and the floor |
| Declined — a session-level allow re-enabling a pruned tool | Covered by request pruning: the host refuses calls to tools absent from the request |

## Documentation / Operational Notes

- A `feat` title publishes a minor release.
- Enabling, disabling or changing the setting takes effect on restart.

## Sources & References

- **Origin document:** `docs/brainstorms/2026-12-11-sketcher-minimal-primary-agent-requirements.md`. This path is not tracked in the repository; the requirements are restated in Requirements Trace.
- Related code: `src/lib/opencode-v2.ts`, `src/lib/asset-plan.ts`, `src/lib/opencode-v2-bootstrap.ts`, `src/lib/opencode-v2-skills.ts`
- Related past work: `docs/plans/2026-11-30-001-feat-native-orchestration-plan.md`, recorded completed. It registered the first primary agent; this plan adds a second that is opt-in and never the default.
- Related past work: `docs/plans/2026-10-27-001-feat-opencode-v2-support-plan.md`, recorded completed. It required the bootstrap in every v2 session; this plan adds one exception.
- Related past work: `docs/plans/2026-08-13-001-refactor-bitter-lesson-harness-plan.md`, recorded superseded. It reduced the default bootstrap; this plan changes no default.
- External: microsoft/FreeHand at tag `v0.1.5`; arXiv 2612.02442 v2.
