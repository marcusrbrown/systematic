---
title: A presence gate on living docs does not limit their size
date: 2026-12-25
category: best-practices
module: content-integrity
problem_type: best_practice
component: documentation
severity: low
applies_when:
  - "Adding a module under src/lib/ and writing its ARCHITECTURE.md and src/lib/AGENTS.md entries"
  - "Extending an existing codemap entry or module-table row during feature work"
  - "Adding a completeness gate that requires an entry in a hand-written document"
tags:
  - content-integrity
  - living-docs
  - codemap
  - module-table
  - documentation-growth
---

# A presence gate on living docs does not limit their size

## Context

The content-integrity gate (`scripts/content-integrity.ts`, run by the `Content integrity gate` step in `.github/workflows/main.yaml`) requires each TypeScript module under `src/lib/` to be registered in two hand-written documents:

- `checkCodemapCompleteness`: the module path appears in the `## Codemap` section of `ARCHITECTURE.md`, or in its `## Codemap exclusions` section.
- `checkLibModuleTableCompleteness`: a table row in `src/lib/AGENTS.md` starts with the bare filename, or the file is listed under `## Module table exclusions`.

Both checks also report an entry whose module no longer exists. Neither reads what an entry says or how long it is.

The two files grew much faster than the module count. Between `1c80d4be` (the last commit before 2026-10-01) and `56db7c32`:

| | `1c80d4be` | `56db7c32` |
|---|---|---|
| `.ts` modules under `src/lib/` | 40 | 78 |
| `ARCHITECTURE.md` bytes | 36,737 | 136,460 |
| `src/lib/AGENTS.md` bytes | 25,880 | 131,248 |

At `56db7c32` the longest single line is about 5 KB in `ARCHITECTURE.md` and about 9 KB in `src/lib/AGENTS.md`.

## Guidance

The gate sets a minimum. A module path in the codemap and a filename in a table row satisfy it, so it gives no reason to write a long entry and no protection against one.

- Keep an entry to what the module is for and what a reader needs to find it.
- Put rationale, incident history and symbol-level detail next to the code in a doc comment, or in a learning under `docs/solutions/`, and do not repeat it in both living documents.

This is advice, not an adopted rule. When this was written, neither the gate, the root `AGENTS.md` nor the `.agents/skills/generating-project-docs` skill set a length limit for a codemap entry or a module-table row.

## Why This Matters

A gate that only checks presence reports a clean run at any size. Each change can add a few sentences to both files, and nothing fails as they accumulate.

## When to Apply

- Writing or extending an entry that the completeness checks require.
- Designing a new completeness gate: decide whether the document also needs a size or summary rule, because a presence check does not supply one.

## Related

- [Content-integrity has no non-failing warning channel](content-integrity-has-no-warning-channel-2026-06-06.md): a size rule in this gate would have to fail the run, not warn.

Origin: `ce:connect` candidate 36 in issue #1838, a lesson recorded by a sibling project.
