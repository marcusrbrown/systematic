# Shared Review Persona Pool

`agents/review/` is a shared persona pool, not a single workflow roster.
Workflow-specific rosters live in the relevant skill catalogs.

These agents are not dispatched by `ce:review`:

- `systematic:review:architecture-strategist` — dispatched by `deepen-plan` and the `ce:plan` deepening workflow.
- `systematic:review:pattern-recognition-specialist` — dispatched by `deepen-plan`, the `ce:plan` deepening workflow, and `ce:compound`.
- `systematic:review:code-simplicity-reviewer` — dispatched by `ce:compound`.

The read-only roles `oracle` and `councillor` also live here. They are dispatched by the `orchestrator` (see the native orchestration guide), or directly by a user, not by a review workflow. They carry the same permission block as every reviewer, plus a written `bash: deny`. Unlike the reviewers they have no shell: their `tools:` line is `Read, Grep, Glob` (no `Bash`), the file denies `bash`, the plugin re-writes that deny after every overlay on OpenCode v1, and the v2 tool guard refuses it.
