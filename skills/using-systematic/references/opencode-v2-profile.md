# OpenCode v2 Capability Profile

Evidence registry: see [`HARNESSES.md`](../../../HARNESSES.md).

| Capability | Mechanism | Status | Fallback |
|---|---|---|---|
| Subagent delegation | `subagent` tool; `agent` selects a specialist, `sessionID` continues a running or finished child; before 2.3.0, `background: true` runs it asynchronously | supported; from 2.3.0 every dispatch returns a handle and the answer arrives later as a report (below); before that, foreground by default | Dispatch serially or in small batches |
| Blocking user interaction | `question` tool | supported | Present numbered options in chat and wait |
| Task tracking | `todowrite` tool | conditional: only offered when the host's experimental `todo` option is on | Maintain a visible task list in responses |
| Skill loading | `systematic_skill` for bundled skills, with arguments; `skill` tool (by `id`) for non-Systematic skills | supported | Read the skill instructions listed by the active harness |
| Durable-output search | `systematic_search` tool over `docs/solutions/`; absent when `search.enabled` is false | supported | Grep `docs/solutions/` |

## Invocation examples

### Subagent delegation

```typescript
subagent({
  agent: "systematic-implementer",
  description: "Implement auth module",
  prompt: "Implement the auth module and return the changed files.",
})

// Background dispatch, before 2.3.0 (2.3.0 and later always return a handle at once):
subagent({
  agent: "repo-research-analyst",
  description: "Map fixture patterns",
  prompt: "…",
  background: true,
})

// Continue a prior specialist session:
subagent({ agent: "systematic-implementer", sessionID: "<prior-session-id>", description: "Resume the implementation task", prompt: "…" })
```

Skill text that names OpenCode's `task` tool with `subagent_type` means the `subagent` tool with `agent` on this host, and `task_id` means `sessionID`.

`agent` takes a bare agent stem — OpenCode registers bundled agents under
their filename stem, not a namespaced identifier. Prose that *refers* to an agent
uses the canonical `systematic:<category>:<name>` form instead, which the
content-integrity gate validates against real agent files. Leave `model` unset
unless the user names a model.

### Dispatch results and continuation

From 2.3.0, `subagent` returns immediately with a handle, not the child's answer: a `sessionID` and `status: "running"`. Record the `sessionID` against the task at dispatch. The answer arrives later as a report message that starts a new parent turn: `<background-result kind="subagent" sessionID="…" state="…" …>` from 2.4, `<subagent sessionID="…" state="…" …>` before, and the message body is the child's answer. Do not poll, sleep or dispatch the same work again while the child runs.

- `state="completed"` ends that round of work. `error` and `cancelled` are final failures. `state="running"` means the child went idle with background work still going: it is not final, so wait for the next report.
- To follow up a running or finished child, call `subagent` again with its `sessionID`, plus `agent` (the specialist it was dispatched as), `description` and `prompt` (the follow-up only; the child keeps its context). The `sessionID` must name a child of the current session.
- A host or plugin may refuse a `sessionID` follow-up with an error. Do not retry the call. A refusal that says session reuse is disabled leads to a fresh dispatch replacing only that child, unless the workflow forbids a replacement child, whatever the error text suggests. Wait for its report or confirmed stop first, and brief the replacement with the child's scope, tool limits and earlier findings. A later follow-up continues the replacement.
- Before 2.3.0, a foreground dispatch returned the `state="completed"` report inline, `background: true` returned a handle, and a follow-up behaved the same way. 2.3.0 always returns a handle and has no `background` input.

**Wait path.** From 2.3.0 a report wakes the parent: after a dispatch the parent may end its turn, and each report starts a new parent turn. Before 2.3.0 a foreground dispatch blocks until the child answers, so there is nothing to wait for.

### Blocking user interaction

```typescript
question({
  questions: [{ question: "Which deployment target should I use?", header: "Deployment target",
    options: [{ label: "Staging", description: "Deploy to staging" }] }],
})
```

### Task tracking

```typescript
todowrite({
  todos: [{ content: "Run validation", status: "pending" }],
})
```

`status` is one of `pending`, `in_progress`, `completed`, `cancelled`. When `todowrite` is not offered, keep the task list in your responses instead.

### Skill loading

```typescript
systematic_skill({ name: "systematic:using-systematic" })
systematic_skill({ name: "systematic:reproduce-bug", arguments: "ISSUE-123" })
skill({ id: "external-skill" })
```

Pass `arguments` to `systematic_skill` only when the user supplied them; the `skill` tool takes no arguments.
