---
title: Content-integrity gate should mirror runtime drop rules, not check raw YAML
module: scripts/content-integrity.ts
date: 2026-05-17
problem_type: best_practice
component: tooling
severity: medium
tags:
  - content-integrity
  - frontmatter-validation
  - skill-loader
  - gate-discipline
  - bundled-skills
applies_when:
  - Adding a new frontmatter field that the runtime parser handles permissively (silent drops on malformed values)
  - Extending content-integrity to validate that bundled assets are usable at runtime
  - Designing a CI gate that checks a subset of fields without modeling the runtime's full validation rules
---

# Content-integrity gate should mirror runtime drop rules, not check raw YAML

## Context

Systematic's runtime skill-frontmatter parser (`extractFrontmatterFromContent` in `src/lib/skills.ts`, wrapped by `extractFrontmatter` for file paths) is intentionally permissive: it parses YAML, reads each field it knows, and silently drops malformed values rather than throwing. This protects third-party skill consumers from crashes when a user's hand-edited SKILL.md has a malformed sub-field.

The content-integrity gate (`scripts/content-integrity.ts`) runs in CI against bundled skills only (`skills/<name>/SKILL.md`) and enforces stricter contracts that the runtime parser does not.

When the gate checks a field that the runtime drops on a malformed value, but does not apply the same drop rule, the two disagree silently: a bundled skill can pass CI cleanly and still have the field ignored at runtime. The author sees a green build and assumes the field works.

## Scope limit (2026-07-17)

This rule applies when the gate protects a **runtime behavior** — the mirror
exists so CI-green implies the runtime effect actually happens. It does NOT
apply when a frontmatter marker's only consumer is the gate itself: check #13
(`harness-portability: neutral-v1`, PR #653) deliberately keys off the single
marker key instead of mirroring `parseMetadata`'s all-string drop rule,
because mirroring would let one unrelated non-string metadata key silently
disable the gate with no runtime signal to compensate. Derive the predicate
from what the marker's consumer needs. See
[neutral-v1 marker + migrated-set identifier gate](neutral-v1-marker-migrated-set-identifier-gate-2026-07-17.md).

## Guidance

**When a content-integrity gate validates a field that the runtime parser handles permissively, the gate must enforce the same minimum shape that the runtime requires to NOT silently drop the value. Otherwise the gate gives false confidence — CI passes but the runtime behavior the gate is meant to protect (the field's value reaching the loaded skill) doesn't actually happen.**

Concretely: do not check only the raw `data['field']` shape the gate cares about while ignoring whatever the runtime requires for the value to survive parsing. Read the runtime parser's drop rules and mirror them at the gate.

Mechanics for a clean gate rule:

1. Give the runtime-mirror check its own violation rule (so the message is specific to "the runtime would drop this value", not conflated with any gate-only requirement).
2. Run the runtime-mirror check first; continue to any gate-only check after. An author with multiple gaps sees all of them in one CI run instead of having to fix them in sequence.
3. Use the existing bundled-skill predicate (here: `isSkillEntryFile`) so the rule scope stays bundled-only — third-party skills retain runtime-permissive behavior.

## Why This Matters

A gate that doesn't match the runtime's invariants is worse than no gate — it actively misleads. The author trusts the green CI and ships frontmatter that the runtime silently ignores. Two failure modes follow:

1. **Silent feature-non-delivery**: The value the gate approved never reaches the loaded skill. Consumers of that field see nothing, and the author has no signal.
2. **Compounding drift**: Future contributors copy the working-looking pattern. Each new entry is dead data on the runtime side. By the time someone notices, fixing it means auditing every bundled skill that uses the field.

The cost of mirroring runtime drop rules at the gate is small: a handful of lines that mirror the runtime's own check (for example `typeof value === 'string'`). The cost of not mirroring is dressed-up dead data shipping in production.

## When to Apply

- Whenever a new frontmatter (or config) field is added to a runtime parser that uses **permissive drop-on-malformed** semantics, plan the matching gate rule before merging the runtime change.
- When extending an existing gate, audit the runtime parser for fields it now silently drops. If the gate doesn't catch those, write a regression test that fails the gate against a fixture with the dropped field omitted.
- When reviewing a PR that adds a frontmatter field, ask: "what does the runtime do with a malformed value here? what does the gate do? are they consistent for bundled skills?"

## Current instance

The `unknown-field` rule in `scripts/content-integrity.ts` builds its allow-list from `SKILL_FRONTMATTER_FIELDS`, imported from `src/lib/skills.ts`, instead of keeping a second copy of the allow-list in the gate. That does not make the gate and the parser agree: the parser reads each key directly rather than consulting the list, and the rule checks key names only, so `model: 42` passes it while the parser drops the value. Mirroring value drop rules still takes its own gate check.

## Related

- `docs/solutions/best-practices/typed-config-validation-build-time-codegen-2026-05-16.md` — adjacent precedent for build-time codegen + runtime validation alignment
- [Behavior-first AJV contract verification for agent outputs](behavior-first-ajv-contract-verification-2026-07-21.md) — applies the same consumer-semantic rule to schema-governed agent outputs.
- `docs/solutions/integration-issues/reconciliation-sync-reference-integrity-20260417.md` — moderate adjacency on the broader theme of CI catching post-write integrity gaps
- [`docs/solutions/best-practices/vendor-npm-packaged-skill-as-generated-artifact-2026-07-28.md`](vendor-npm-packaged-skill-as-generated-artifact-2026-07-28.md) — a drift gate whose second signal (attribution version sync) exists precisely so the gate catches what a byte-identical stub would otherwise hide
