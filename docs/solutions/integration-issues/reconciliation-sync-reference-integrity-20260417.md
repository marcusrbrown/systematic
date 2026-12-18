---
title: 'Reconciliation-Only Sync Creates Phantom References When Upstream Adds New Agents'
date: 2026-04-17
module: content-integrity
problem_type: integration_issue
severity: high
category: integration-issues
component: tooling
tags:
  - reference-integrity
  - phantom-references
  - slack-researcher
  - content-integrity
  - content-integrity-gate
last_refreshed: 2026-11-05
last_updated: 2026-12-18
environment: 'Systematic plugin / CEP upstream sync / reconciliation-only policy'
symptoms:
  - 'Three bundled skills (`ce-brainstorm`, `ce-ideate`, `ce-plan`) dispatch `systematic:research:slack-researcher` but no such agent exists in `agents/research/`'
  - 'Runtime failure when user has Slack MCP tools configured and the skill triggers the dispatch branch'
  - 'No build-time or test-time signal — markdown content is not validated against filesystem'
  - 'Issue not surfaced by any CI check; caught only by a ce:review pass post-hoc'
root_cause: missing_workflow_step
resolution_type: workflow_improvement
confidence: verified
related:
  - docs/solutions/integration-issues/zsh-for-loop-word-splitting-silent-failure-20260417.md
  - docs/solutions/workflow-issues/truth-reset-scope-split-20260417.md
  - docs/solutions/best-practices/qualified-persona-ids-are-canonical-validated-references-2026-07-17.md
---

# Reconciliation-Only Sync Creates Phantom References When Upstream Adds New Agents

## Problem

The April 17, 2026 final CEP reconciliation sync executed the brainstorm's "reconciliation only — skip the 12 new upstream items" policy. The sync pulled 63 hash updates (definitions already tracked, content drifted) but skipped 12 new definitions that CEP had added upstream since the previous sync.

Three of the 63 updated skills (`ce-brainstorm`, `ce-ideate`, `ce-plan`) had been modified upstream to add new dispatch branches referencing a `systematic:research:slack-researcher` agent. That agent was in the skipped "new upstream" bucket. Result: three skills now contained executable dispatch directives pointing to an agent file that doesn't exist on disk.

## Symptoms

- Skill content contains `` Dispatch `systematic:research:slack-researcher` with ... `` in conditional branches
- `find agents -name '*slack*'` returns empty
- Agent-native reviewer flagged this as P1 during `ce:review` on the PR
- Runtime effect: when a user has Slack MCP tools and triggers the "Tools available + user asked" branch in the skill, the dispatch will fail (tool-not-found) or throw
- No test catches it because skill content is not validated against the filesystem

## What Didn't Work

**Assumption: "reconciliation-only means no new content."** True at the per-definition level, but false at the reference-graph level. The reconciliation policy focused on which *definitions* to import, but ignored that updated definitions could contain *references* to skipped definitions.

**Assumption: "the batch sed / grep verification would catch dangling refs."** The verification grep only looked for stale CEP strings (e.g., `compound-engineering:`, `Claude Code`, `CLAUDE.md`). It had no check that every `systematic:*` reference on the "Systematic side" of a converted skill resolves to an existing file.

**Assumption: "if content is syntactically valid markdown, it's fine to ship."** Markdown validity says nothing about whether the dispatch targets it instructs an orchestrator to use actually exist.

## Solution

**Short-term fix applied:** imported the missing agent from CEP upstream (`agents/research/slack-researcher.md`), applied CEP→Systematic conversions (`Claude Code` → `OpenCode`, `model: sonnet` dropped so the agent has no `model` field, per the convention that bundled agents omit `model`), and verified the three dispatch refs now resolve.

```bash
# Fetch upstream agent
curl -sL https://raw.githubusercontent.com/EveryInc/compound-engineering-plugin/main/plugins/compound-engineering/agents/research/slack-researcher.md

# Apply conversions, save to agents/research/slack-researcher.md
# Verify resolution
for skill in skills/ce-brainstorm skills/ce-ideate skills/ce-plan; do
  grep -l 'systematic:research:slack-researcher' "$skill/SKILL.md" && \
    [ -f agents/research/slack-researcher.md ] && echo "RESOLVED"
done
```

## Why This Works

The agent file's presence satisfies the orchestrator's lookup path when one of the three skills triggers the dispatch branch. Dropping `model: sonnet` aligns with Systematic's convention: bundled agents omit `model` and inherit the invoking model. (The original fix wrote `model: inherit`. That value is not supported; see AGENTS.md Conventions.)

## Prevention

**Validate reference integrity after any sync or bulk conversion.** Add a post-sync step that greps updated definitions for `systematic:*` agent/skill refs and verifies each resolves to an existing file:

```bash
# Reference integrity check (bash/zsh compatible)
MISSING=0
while IFS= read -r ref; do
  # Extract the systematic:category:name part
  # Examples:
  #   systematic:research:slack-researcher → agents/research/slack-researcher.md
  #   systematic:review:correctness-reviewer → agents/review/correctness-reviewer.md
  #   systematic:workflow:pr-comment-resolver → agents/workflow/pr-comment-resolver.md
  path=$(echo "$ref" | sed 's|^systematic:|agents/|; s|:|/|' | awk '{print $1".md"}')
  if [ ! -f "$path" ]; then
    echo "MISSING: $ref (expected at $path)"
    MISSING=$((MISSING+1))
  fi
done < <(grep -rhoE 'systematic:(research|review|workflow|design|docs|document-review):[a-z0-9-]+' skills/ agents/ | sort -u)

[ $MISSING -gt 0 ] && echo "FAIL: $MISSING phantom refs" && exit 1
```

`scripts/content-integrity.ts` does not contain this script's check: there is no `checkReferenceIntegrity`, and no rule validates a `systematic:<category>:<name>` reference against `agents/<category>/<name>.md`. What the gate checks for agent and skill references is listed below.

**If doing future reconciliation-only syncs**, always include this step — either in the sync tooling itself, or as a post-sync verification in the calling workflow. The sync tooling that previously existed (`convert-cc-defs` skill, `check-cep-upstream.ts` script) never had a reference-integrity step, and neither did the CLI `convert` command (removed in v3.0.0, commit `a8dd8763`). Imports now follow `.agents/skills/importing-upstream-content/SKILL.md`, which ends with `bun scripts/content-integrity.ts`.

**CI drift gate should include reference integrity** (not just string patterns). `scripts/content-integrity.ts` runs on every CI build and asserts:

1. Zero known-stale CEP/CC patterns in actionable source files
2. Every `subagent_type` value in `skills/` and `agents/` text is a bundled agent stem, and a backticked token that ends in `-<stem>` without being a stem fails as a near miss (`checkDispatchIdentifiers`). A bare agent name in prose is not validated.
3. Every `ce:<name>` reference resolves to a `skills/ce-<name>/` directory (`checkSkillReferenceIntegrity`)
4. Every sub-file path in a `SKILL.md`, and every backticked `references/`, `scripts/` or `assets/` path in a nested skill file, resolves to a real file (`checkSubfileReferences`, `checkSkillResourcePaths`)

**Prefer explicit import over implicit reference** when pulling upstream updates. If an update introduces a new reference that doesn't resolve locally, either:
- Import the referenced definition (and its transitive refs), or
- Scrub the reference from the updated content

Leaving a dangling reference and hoping runtime catches it is the failure mode this doc exists to prevent.

> **Note (2026-12-17):** The corollary below is superseded. Bundled text names an agent by its bare filename stem in backticks, and `checkReferenceIntegrity` was removed. When a sync brings in a qualified name, convert it to the bare stem.

**Corollary — the qualified form is the form to preserve.** Because `checkReferenceIntegrity` validates `systematic:<category>:<name>` against real agent files, that qualified form must not be "cleaned up" to bare names during unrelated refactors — doing so silently removes the validation coverage this doc established. See `docs/solutions/best-practices/qualified-persona-ids-are-canonical-validated-references-2026-07-17.md`.

**Descendant — skill-reference integrity.** The same reference-integrity discipline was extended to skill references: `checkSkillReferenceIntegrity` asserts every `ce:<name>` reference resolves to a real `skills/ce-<name>/` directory, catching phantom refs (`ce:debug`, `ce:polish-beta`) that had dangled on every harness. See `docs/solutions/best-practices/claude-code-plugin-build-and-publish-architecture-2026-07-18.md` for the build that surfaced them.
