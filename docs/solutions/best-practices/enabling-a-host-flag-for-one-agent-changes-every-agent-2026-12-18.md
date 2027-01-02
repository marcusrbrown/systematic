---
title: A host-wide flag enabled for one agent changes every agent's request
date: 2026-12-18
category: best-practices
module: opencode-v2-adapter
problem_type: best_practice
component: configuration
severity: medium
applies_when:
  - "Enabling a host-level experimental flag so that one agent gains a capability"
  - "A workflow step tells an agent to start a subagent without naming which agent"
  - "Other agents on the same host have the tool the flag extends"
related_components:
  - assistant
  - development_workflow
tags:
  - opencode-host
  - experimental-flag
  - codemode-agents
  - sketcher
  - ce-review
  - subagent-dispatch
environment: "OpenCode v2 hosts that have experimental.codemode_agents"
---

# A host-wide flag enabled for one agent changes every agent's request

## Context

OpenCode's `experimental.codemode_agents` lets a Code Mode script start subagents with `agent()`, `agent.start()` and `llm()`. It was turned on so that `sketcher` could start children from a script, as `docs/src/content/docs/guides/sketcher.mdx` describes.

The flag is a host setting with no per-agent scope. With it on, the host adds its guide for those functions to the request of every agent that has `execute`. The `orchestrator` is one. The guide suggests the host's `explore` agent for read-only work and suggests fanning work out in a single script.

`ce:review` tells the parent to start one validator per finding and names no agent for it, because no validator agent exists. Before the flag, the orchestrator used the `subagent` tool and usually chose `explorer`. After it, an orchestrator session started seven validators in one `execute` call as `agent(..., { agent: 'explore' })`. In the two weeks before the flag, traces hold one `execute` call containing `agent(` against about 3,500 `subagent` calls.

Nothing was changed in response. This learning records the behaviour.

## Guidance

Before enabling a host-level flag for one agent, find out what it adds to every other agent's request: instruction text and tools. Then look for workflow steps that leave a choice open, because the new instruction will fill it.

For this flag, an agent other than `sketcher` that takes the `agent()` route gets:

| Effect | Why |
|---|---|
| Children run as a host agent on the host's model for it | `agents.<name>.model` in the Systematic config covers bundled agents only. A host agent takes its model from the OpenCode config. |
| No session id comes back | A workflow that continues a child, such as the re-ask of a rejected reviewer return in `ce:review`, has nothing to continue. |
| The plugin's tool guard and child-control tools do not see the dispatch | `agent()` is not a tool call, so no plugin tool hook fires for it. |
| The defaults fail when a host agent is disabled | The host's guide names `general` and `explore` whether or not they are enabled, and the call answers `Unknown agent`. |

Three checks before turning such a flag on:

1. Read which instruction keys and tools the flag adds, on a scripted host if the documentation does not say.
2. Check which host agents are enabled and which model each is mapped to.
3. Search the workflow skills for a dispatch step that names no agent, and decide whether the open choice matters.

## Why This Matters

The effect lands on an agent nobody meant to touch, and nothing at the point of change signals it. Here a review's validators moved to a different agent on a smaller model, outside the guard, with no way to re-ask, and the only visible sign was a different tool name in a trace.

A lever exists for one agent only. `decideSketcherRequest` in `src/lib/opencode-v2-sketcher.ts` cuts the host's Code Mode agents guide from a `sketcher` request when its `tools` setting is `shell`. It returns nothing for any other agent, so no other agent's request is trimmed. Cutting the guide for every agent would also take it from an agent whose owner wants it, which is why the behaviour was left as it is.

## When to Apply

- Before enabling any host-wide `experimental` setting to serve one agent.
- Before disabling a host agent or changing its model.
- When a trace shows an agent using `execute` with `agent(` where it used `subagent`.
- When writing a workflow step that says to start a subagent and names none.

## Examples

Detecting the change in traces: count, per agent, `execute` calls whose input contains `agent(` against `subagent` calls, for a window before and after the setting changed.

The same workflow step on the two routes:

```text
flag off: subagent({ agent: "explorer", ... })            a bundled agent, its configured model, a session id
flag on:  execute -> agent(prompt, { agent: "explore" })   a host agent, the host's model for it, no session id
```

## Related

- `docs/solutions/integration-issues/ce-review-re-review-must-dispatch-fresh-reviewers-2026-12-04.md`: the re-ask depends on a child id recorded at dispatch.
- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: why the tool guard exists. It guards tool calls, and `agent()` is not one.
- `docs/solutions/workflow-issues/child-session-permission-prompt-can-come-from-the-shell-plugin-2026-12-18.md`: a prompt met in children started this way.
- anomalyco/opencode#72252: the host guide names `general` and `explore` when they are disabled.
- [A probe of what a host offers an agent needs every class of tool in its fixture](probe-host-tool-offers-with-every-class-of-tool-2027-01-02.md): scoping a fix for an opt-in flag without changing default users' requests.
