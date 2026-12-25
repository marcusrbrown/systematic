# Pi Capability Profile

Evidence registry: see [`HARNESSES.md`](../../../HARNESSES.md).

| Capability | Mechanism | Status | Fallback |
|---|---|---|---|
| Subagent delegation | Bounded built-in delegate via `systematic_delegate({agent, task})`, with no continuation; optional mature delegation via [pi-subagents](https://github.com/tintinweb/pi-subagents): installed package personas, opt-in export for overlays, `Agent` with `resume` continues a child | built-in: degraded (sequential only); pi-subagents path: outside Systematic's bounded-delegate guarantees | Dispatch sequentially in dependency order or do the work inline |
| Blocking user interaction | No native blocking tool | degraded | Present numbered options in chat and wait |
| Task tracking | No native task-tracking mechanism | unavailable | Maintain a visible task list in responses |
| Skill loading | `systematic_skill` tool or Pi-native skill activation | supported | Read the skill instructions listed by the active harness |
| Durable-output search | `systematic_search` tool, delegates included; absent when `search.enabled` is false | supported | Grep `docs/solutions/` |

## Invocation examples

### Subagent delegation (built-in)

```typescript
systematic_delegate({
  agent: "repo-research-analyst",
  task: "Map how the auth module is wired and list the files involved.",
})
```

`systematic_delegate` takes the bare name; the pi-subagents `Agent` tool takes `systematic-<name>`.

`systematic_delegate` is sequential, capped at 20 turns, depth-1, and spawns its child with `noExtensions: true`. The `noExtensions` guarantee bounds `systematic_delegate`'s own recursion — it does not bound end-to-end delegation depth across a combined pi-subagents + Systematic path.

### Dispatch results and continuation

`systematic_delegate` runs the child to completion, returns its answer in the call result and disposes its session, so `systematic_delegate` has no continuation. On pi-subagents, `Agent` returns an agent id at once; continue a child by calling `Agent` with `resume` set to that id and the follow-up as `prompt`.

**Dispatch path.** When a workflow calls for parallel batches or same-session follow-ups, prefer pi-subagents `Agent` for named types it provides, but only when the operator's model and tool requirements are met, including any needed export: a packaged persona gets every tool; an exported one is restricted only by a `pi_subagents` `tools` overlay (agent or category). Otherwise, where the workflow permits serial dispatch without continuation, use `systematic_delegate` to apply Systematic model overlays and the bundled persona's tool allowlist without an export.

**Wait path.** `systematic_delegate` is foreground: it blocks until the child answers, so there is nothing to wait for. A pi-subagents `Agent` call runs in the background by default, and its completion notification reaches an idle parent as a new turn, so the parent may end its turn; `run_in_background: false` blocks and returns inline. Both apply to `resume`. A completion notification is a signal and a preview; act on, or validate, the answer `get_subagent_result` returns.

### Optional: pi-subagents delegation

[pi-subagents](https://github.com/tintinweb/pi-subagents) (parallel/multi-model delegation) 0.22 or newer loads 33 curated personas from the installed package as `systematic-<name>` agent types with plain defaults; a project-scope install only after the project is trusted, and its first session may omit them from the `Agent` description, though dispatch works. Any other type falls back to `general-purpose` with an "Unknown agent type" note: the persona did not run. Export is needed only to apply `systematic.json` overlays; a local file outranks the packaged one. Nothing is written at extension load.

`disabled_agents` and `agents.<name>.disable` do not reach packaged personas. Turn one off with `/agents → Disable`, or all with `packageAgents: false` in `subagents.json`.

Tested against pi-subagents 0.27.0 on Pi 1.11.0. Versions outside the tested range are unsupported but nonfatal.

```bash
systematic pi-subagents preview [--scope project|global]
systematic pi-subagents export  [--scope project|global]
systematic pi-subagents refresh [--scope project|global]
systematic pi-subagents cleanup [--scope project|global]
```

- `project` (default) targets `<cwd>/.pi/agents/`.
- `global` targets `$PI_CODING_AGENT_DIR/agents/`, or `~/.pi/agent/agents/` if `$PI_CODING_AGENT_DIR` is unset.

Locking, ownership, config precedence and trust boundaries: see [`HARNESSES.md`](../../../HARNESSES.md) and the [pi-subagents pairing guide](https://fro.bot/systematic/guides/pi-subagents/).

### Blocking user interaction

```text
1. Deploy to staging
2. Deploy to production

Reply with the number of your choice.
```

### Task tracking

```text
Task list:
- [ ] Implement the auth module
- [ ] Run validation
```

### Skill loading

```typescript
systematic_skill({ name: "systematic:using-systematic" })
```
