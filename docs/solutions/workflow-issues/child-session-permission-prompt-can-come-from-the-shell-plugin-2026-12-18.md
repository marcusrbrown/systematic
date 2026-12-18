---
title: A permission prompt in a child session can come from the shell plugin, not from your rules
date: 2026-12-18
category: workflow-issues
module: plugin-permissions
problem_type: workflow_issue
component: tooling
severity: high
applies_when:
  - "A subagent or validator child waits on a Permission required prompt that its own rules should have allowed"
  - "A plugin replaces the host shell and the child agent's rules begin with a blanket deny"
  - "Traces show an open shell call with no permission request or reason"
symptoms:
  - "Six ce:review validator children each waited 30 minutes on a prompt for git -C <worktree> diff -U10"
  - "A sibling child that read the same files with cd <worktree> && sed finished in seconds"
resolution_type: dependency_update
related_components:
  - dependencies
  - development_workflow
tags:
  - permissions
  - aft
  - shell-plugin
  - subagents
  - ce-review
  - code-mode
  - diagnosis
environment: "OpenCode 2.5.1 and 2.6.1; AFT 0.72.0 (prompts) and 0.74.0 (does not)"
---

# A permission prompt in a child session can come from the shell plugin, not from your rules

## Context

An `orchestrator` session ran `ce:review` and started seven validator children as the host's built-in `explore` agent. The validator template in `skills/ce-review/references/validator-template.md` tells each child to read one path of the pinned scope with `git -C <checkout> diff -U10 <base> <head> -- <path>`.

Six children ran that command first. Each waited 30 minutes on a "Permission required" prompt shown on the parent's row, then was cut off with no verdict. The seventh read the same worktree with `cd <worktree> && sed …`, was never asked, and returned in 13 seconds.

Four explanations were wrong, and each was plausible:

1. **Parent permissions do not reach the child.** True, and not the cause. A child is evaluated under its own agent's rules on either dispatch route.
2. **`explore` has a narrow shell allowlist.** False. Its rules are a blanket deny, then `shell: allow` and `external_directory: allow`.
3. **The user's `external_directory: ask` rule fired on the worktree path.** False. A linked worktree under the project directory is internal, and no `external_directory` request was raised.
4. **`git -C`, or dispatching through Code Mode `agent()` and not `subagent`, made the difference.** False. `git diff -U10` asks without `-C`, and both routes behave the same.

The trace store could not settle it. It records the shell call as open and nothing about the permission request or why it asked.

## Guidance

When a child stalls on a prompt that its rules should allow, find out which component raised the request before reasoning about rules.

**Check the shell plugin first.** AFT replaces the host `shell` tool and runs its own command scanner. On AFT 0.72.0:

- The scanner cannot read some commands and reports them with resource `*`.
- For an agent with a blanket non-allow rule that covers shell, AFT turns that agent's `shell` allow into an ask for such a command.
- A user config rule `shell: * → allow` does not release it.
- An agent with no blanket deny is not asked.

Commands that prompt on AFT 0.72.0 for such an agent, observed on OpenCode 2.5.1 and 2.6.1:

| Command | Prompts |
|---|---|
| `git diff -U10 <a> <b> -- f`, `git diff -U 10 …` | yes |
| `git show -U5 HEAD`, `git log -U3 -1` | yes |
| `git diff -M <a> <b>` | yes |
| `sed -n1p f` | yes |
| `git diff --unified=10 …` | no |
| `git diff -w`, `git diff --stat`, `git diff <a> <b>` | no |
| `git -C <worktree> status`, `cd <worktree> && sed -n 1,5p f` | no |

AFT 0.74.0 prompts for none of them on OpenCode 2.6.1. The upstream report is cortexkit/aft#1755, which says the change landed in 0.73.0. Version 0.73.0 was not run here.

**Then reproduce on a scripted host.** No paid model is needed:

1. Start a real OpenCode binary against a scripted model with the helpers in `tests/integration/fixtures/opencode-host.ts`.
2. Load a probe plugin that logs every permission `evaluate` event. This is the same hook that `installSkillAccess` in `src/lib/opencode-v2-skill-access.ts` registers.
3. Poll the host's pending permission list for the session and its children, record each request, and reject it so nothing hangs.
4. Run one command per case and change one factor per pair: command shape, agent, dispatch route, shell implementation, host version.

The signature of this case is a `shell` request with resource `*` and the command in `metadata.input.command`, followed by a pending ask, while the agent's own rule says allow.

## Why This Matters

A child session has nobody to answer a prompt. It waits until it is cut off, and the workflow that started it loses that child's result. Here a review sat for 30 minutes and six of seven validations never ran.

The rules are the wrong place to look first, because they can be correct while the prompt still appears. The host shell alone never asks for any command in the table. Editing permission config to fix a prompt that a plugin raises changes nothing and can loosen rules that were right.

## When to Apply

- A child session's shell call stays open with no error.
- A prompt names a read-only command that the agent's rules allow.
- An agent's rules start with a blanket deny followed by specific allows. The host's `explore` has that shape. Systematic's `explorer` and the reviewer agents do not.
- A plugin in the session replaces a host tool.

## Examples

The probe plugin:

```js
export default {
  id: 'permission-probe',
  setup(ctx) {
    ctx.permission.hook('evaluate', (event) => {
      fs.appendFileSync(LOG, `${JSON.stringify({
        action: event.action,
        resources: event.resources,
        metadata: event.metadata ?? null,
        sessionID: event.sessionID ?? null,
        effect: event.effect,
      })}\n`)
    })
  },
}
```

The controlled pair that isolates the cause. Both agents allow shell. Only the first has a blanket deny in front of it:

```json
{
  "agents": {
    "stubdeny": {
      "mode": "subagent",
      "permissions": [
        { "action": "*", "resource": "*", "effect": "deny" },
        { "action": "shell", "resource": "*", "effect": "allow" }
      ]
    },
    "stubshell": {
      "mode": "subagent",
      "permissions": [{ "action": "shell", "resource": "*", "effect": "allow" }]
    }
  }
}
```

With AFT 0.72.0 and `git diff -U10 <a> <b> -- f.txt`, `stubdeny` asks and `stubshell` does not. With the host shell, neither asks.

A separate observation from the same probe, on OpenCode 2.6.1 with the user rule `external_directory: * → ask`. The rule is enforced for `read`, `grep` and `glob` in every configuration. For shell commands it is enforced only in part:

| Command | Host shell | AFT 0.72.0 | AFT 0.74.0 |
|---|---|---|---|
| `cd /etc && sed -n 1p hosts` | asks | no prompt | asks |
| `cat /etc/hosts` | no prompt | asks | asks |
| `sed -n 1p /etc/hosts` | no prompt | no prompt | no prompt |
| `ls ~/.ssh` | no prompt | no prompt | no prompt |
| `git -C <other repo> status` | no prompt | no prompt | asks |

The host shell checks only `cd` targets. An `external_directory` rule is a rule for file tools, not a boundary for shell commands.

## Related

- `docs/solutions/best-practices/pin-the-review-scope-once-and-fingerprint-it-2026-11-16.md`: where the per-path `git -C <checkout> diff -U10` command comes from.
- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: a different permission-order failure.
- `docs/solutions/integration-issues/opencode-v1-headless-external-directory-auto-reject-2026-11-09.md`: a real `external_directory` refusal, for contrast.
- `docs/solutions/best-practices/prove-a-dispatched-subagent-reached-a-plugin-tool-on-a-real-host-2026-10-31.md`: the scripted real-host method this diagnosis reuses.
- `docs/solutions/test-failures/agent-allowed-web-search-stalls-opencode-v2-host-contract-tests-for-60s-2026-12-04.md`: another silent wait on a host prompt.
