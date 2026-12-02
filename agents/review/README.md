# Shared Review Persona Pool

`agents/review/` is a shared persona pool, not a single workflow roster.
Workflow-specific rosters live in the relevant skill catalogs.

These agents are not dispatched by `ce:review`:

- `systematic:review:architecture-strategist` — dispatched by `deepen-plan` and the `ce:plan` deepening workflow.
- `systematic:review:pattern-recognition-specialist` — dispatched by `deepen-plan`, the `ce:plan` deepening workflow, and `ce:compound`.
- `systematic:review:code-simplicity-reviewer` — dispatched by `ce:compound`.

The roles `oracle` and `councillor` also live here. They are dispatched by the `orchestrator` (see the native orchestration guide), or directly by a user, not by a review workflow. `councillor` is read-only: it carries the same permission block as every reviewer, plus a written `bash: deny`. Unlike the reviewers it has no shell: its `tools:` line is `Read, Grep, Glob` (no `Bash`), the file denies `bash`, the plugin re-writes that deny after every overlay on OpenCode v1, and the v2 tool guard refuses it. `oracle` is an advisor, not a reviewer, and does not carry the reviewer block: it may run commands, reads the web and loads skills, and denies only `edit` (every file writer) and dispatch (`task`). It has no `tools:` line: the file-based hosts give it every tool less `disallowedTools`, which blocks edit, write, notebook editing and dispatch.
