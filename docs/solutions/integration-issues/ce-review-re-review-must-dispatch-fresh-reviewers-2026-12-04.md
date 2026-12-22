---
title: A ce:review re-review must dispatch fresh reviewers; the re-ask is keyed to the pass, not the turn
date: 2026-12-04
category: integration-issues
module: ce-review
problem_type: integration_issue
component: development_workflow
symptoms:
  - "A re-review returns CONDITIONAL with every persona `malformed` (continuation refused) and no code finding"
  - "The host refuses the continuation with `Session reuse is disabled in this environment. Start a new task and include the context it needs.`"
root_cause: wrong_api
resolution_type: documentation_update
severity: high
tags: [ce-review, subagent-dispatch, session-reuse, continuation, re-review, async-dispatch, fro-bot-agent]
last_updated: 2026-12-18
---

# A ce:review re-review must dispatch fresh reviewers; the re-ask is keyed to the pass, not the turn

## Problem

On a re-review, ce:review continued the previous pass's reviewer sessions by their recorded ids. A host that refuses session reuse rejected every continuation, ce:review treated each refusal as final, and the review produced no coverage and withheld approval.

## Symptoms

- Fro Bot re-reviews of Systematic PRs came back CONDITIONAL with all three personas marked `malformed` ("continuation refused") and no code issue.
- The child-dispatch call failed with `Session reuse is disabled in this environment. Start a new task and include the context it needs.`
- Only re-reviews failed; a first review dispatches new sessions and has nothing to continue.

## What Didn't Work

- **Banning ids "from an earlier conversation turn".** On a host with background dispatch, a reviewer's return arrives in a new parent turn. A turn-keyed ban blocks the one legitimate continuation, the re-ask after a `screen` rejection in the same pass.
- **Repeating the rule in `orchestrator.md` or the harness profile.** Both defer to the workflow's own dispatch rules; a copy would drift.
- **A live-dispatch regression test.** No harness drives real dispatch, so the skill wording is the whole contract.

## Solution

`skills/ce-review/SKILL.md` (Spawning):

> Every review pass dispatches fresh persona sessions, including a re-review of new commits. Launching a pass never passes a task id or `sessionID` from an earlier review pass, even when it names the same persona and is still in view.

`skills/ce-review/SKILL.md` ("Re-ask a rejected return") and `skills/ce-review/references/pipeline-invocation.md`:

> Only a persona this pass dispatched is re-asked; an id from an earlier review pass is never a continuation target. The id recorded at this pass's dispatch stays valid when the return arrives in a later turn.

That holds for a child whose dispatch returns an id. A child started with Code Mode `agent()` returns no session id, so there is no task id or `sessionID` to record and the re-ask is not available for it ([a host-wide flag enabled for one agent changes every agent's request](../best-practices/enabling-a-host-flag-for-one-agent-changes-every-agent-2026-12-18.md)).

No test pins these sentences; review checks them. `tests/process/ce-review-reask-contract.test.ts` covers the helper behind them: a rejected return, a corrected return and a return with no continuation each run through the real `screen`, `prepare` and `finalize` phases.

## Why This Works

When Fro Bot re-reviews, it restores the previous run's session store and continues the same root session, so the earlier pass's reviewer ids are still in view. fro-bot/agent's plugin (`task-reuse-guard.ts`) refuses to continue those restored children. A fresh dispatch is not a reuse, so the guard never fires. A same-pass re-ask targets a session this pass created, not a restored child, and a refused continuation is still final. The rule is keyed to the pass because turns are not stable: background returns land in later turns.

## Prevention

- A workflow that dispatches subagents across passes must not assume continuation survives a pass. Key any reuse rule to the pass, never to conversation turns.
- When a rule bans a handle, check that it still allows the async path, where a return arrives in a later turn.
- Shipping a skill fix to Fro Bot takes three releases: a Systematic release with the fix (3.40.2), a fro-bot/agent release that pins it (v0.161.0), and the consumer repo's Action pin (`.github/actions/fro-bot-agent/action.yml`). Re-reviews keep failing until all three land.

## Related Issues

- [The reviewer return schema and the bounded re-ask](../logic-errors/reviewer-return-schema-root-required-parent-only-fields-2026-11-16.md): the same-pass re-ask this rule preserves.
- [The Fro Bot Action runtime differs from a plain runner](fro-bot-agent-action-runtime-differs-from-a-plain-runner-2026-11-13.md)
- PR #1621.
