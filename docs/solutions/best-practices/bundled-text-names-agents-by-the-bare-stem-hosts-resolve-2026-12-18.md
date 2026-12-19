---
title: Bundled text names an agent by the bare stem the dispatching host resolves
date: 2026-12-18
category: best-practices
module: content-integrity
problem_type: convention
component: documentation
severity: high
applies_when:
  - Writing or editing skill or agent text that names another agent
  - Importing upstream text that names agents in a namespaced form
  - Changing how a harness build rewrites agent identifiers in bundled text
  - Considering a gate or a dispatch-time rewrite to validate or normalize agent names
symptoms:
  - "Code Mode agent() calls fail with Unknown agent for names of the form systematic:<category>:<name>"
  - "A workflow's reviewer personas never run for an agent that reads the skill text without the bootstrap"
related_components:
  - tooling
  - assistant
tags:
  - agent-naming
  - bare-stem
  - qualified-persona-ids
  - unknown-agent
  - code-mode
  - claude-code-harness
  - content-integrity
---

# Bundled text names an agent by the bare stem the dispatching host resolves

## Context

Bundled skill and agent text named agents as `systematic:<category>:<name>`, for example `systematic:review:correctness-reviewer`. That form was kept because a content-integrity rule could validate it against `agents/<category>/<name>.md`.

No OpenCode dispatch path resolves it. The v1 `task` tool, the v2 `subagent` tool and Code Mode `agent()` all take the bare filename stem. Only Pi's `resolveAgent` in `src/lib/agent-resolver.ts` translates the qualified form.

The orchestrator never showed the problem, because its bootstrap carries a rule that translates the form: in 14 days of traces, none of 3,478 `subagent` calls used a qualified name. An agent without that bootstrap has only the skill text. A `sketcher` session ran `ce:review` through `agent()` and made 14 calls with qualified names. All 14 failed with `Unknown agent`, and the reviewer personas never ran. Two of those names were in the skill text. The model composed the other twelve from the same prefix and the persona stems, so descriptive mentions teach the pattern as much as dispatch instructions do.

## Guidance

Name an agent by its bare filename stem, in backticks, everywhere in `skills/` and `agents/`:

```markdown
| `correctness-reviewer` | Logic errors, edge cases, state bugs |
```

Rules that follow from it:

- Do not tell the reader how to spell an agent name for a dispatch call ("use fully-qualified names", "use the bare stem inside Task calls"). The listed names are already the names to use, and such a sentence is wrong on at least one host.
- Do not put a bare word that equals an agent stem in backticks for another purpose, such as a queue or a field. The Claude Code build would prefix it. Write a dotted path such as `report.queues.fixer`.
- Skill ids keep their own forms (`ce:review`, `systematic:<skill>`). This rule is about agents only.
- When upstream text names an agent as `compound-engineering:<category>:<name>`, convert it to the backticked bare stem during the import.

Claude Code is the one host that needs another form: it dispatches a plugin agent by its scoped name. The build adds that prefix. `translateIdentifiers` in `scripts/build-claude-code-plugin.ts` rewrites a single-backtick span that exactly equals a bundled agent stem into `systematic:<stem>`, outside frontmatter. Primary agents are not in the build's agent inventory, so they are never rewritten.

Pi still accepts the qualified form in `systematic_delegate` for compatibility. Bundled text does not use it.

## Why This Matters

A reader that follows the text literally dispatches to an agent that does not exist, and the failure is quiet: the calls error, and the workflow continues without its reviewers.

The alternatives do not reach every reader:

- A rewrite when the skill is served misses an agent that reads `SKILL.md` from disk.
- A dispatch-time rewrite misses `agent()`, which fires no plugin tool hook.
- Hidden aliases need their own permission and guard handling for every agent.
- The bootstrap rule reaches only agents that receive the bootstrap.

Writing the form the host resolves needs none of that.

The cost is stated, not hidden. No build-time rule checks that a bare stem names a real agent. A misspelled stem can reach dispatch. Two rules in `scripts/content-integrity.ts` still cover part of that: a `subagent_type` value must be a bundled stem, and a backticked token that ends in `-<stem>` without being a stem fails as a near miss. Everything else shows up as `Unknown agent` errors in traces, which are counted after a release.

## When to Apply

- Any edit to bundled text that mentions an agent.
- Any upstream refresh: search for a three-part form before committing.
- Any change to the Claude Code build's identifier translation.
- Any proposal to bring back a namespaced agent form so that a gate can validate it. Weigh it against the readers that would copy the form into a dispatch.

## Examples

Search for the old form. It returns nothing on a clean tree:

```bash
git grep -n -E 'systematic:(design|document-review|research|review|workflow):[a-z0-9-]+' -- skills agents
```

Source text and what the Claude Code bundle contains after the build:

```markdown
<!-- skills/ce-review/SKILL.md -->
| `correctness-reviewer` | Logic errors, edge cases, state bugs |

<!-- claude-code/skills/ce-review/SKILL.md -->
| `systematic:correctness-reviewer` | Logic errors, edge cases, state bugs |
```

The bundle check in `tests/unit/build-claude-code-plugin.test.ts`, in the suite `real repo: agent names in the Claude Code bundle`, asserts three things over every translated Markdown file: no backticked bare agent stem remains, the number of prefixed stems is greater than zero, and `report.queues.fixer` is unchanged. The second assertion is what makes the first one mean something. Without it, a prefix pass that does nothing would pass.

## Related

- `docs/solutions/best-practices/qualified-persona-ids-are-canonical-validated-references-2026-07-17.md`: the earlier decision to keep the qualified form. This learning reverses it.
- `docs/solutions/integration-issues/reconciliation-sync-reference-integrity-20260417.md`: a reference to an agent that was never imported. A different failure: there the agent was missing, here it existed under a name the host could not resolve.
- `docs/solutions/best-practices/claude-code-plugin-build-and-publish-architecture-2026-07-18.md`: the build that carries the identifier translation.
- `docs/solutions/best-practices/an-allowlist-is-a-claim-the-content-is-correct-2026-08-17.md`: examples that work only for one reader.
- PR #1778 made the change. Issue #1777 tracks removing Pi's qualified-name compatibility.
