---
title: Harden converter-injected agent defaults before removing the converter
date: 2026-06-06
category: best-practices
module: agent-overlays
problem_type: best_practice
component: tooling
severity: medium
applies_when:
  - A runtime path secretly depends on a transform or heuristic that is going away
  - Making a runtime-injected default explicit and source-visible before deleting the inference layer
  - Adding a content-integrity gate that requires an explicit field value
tags:
  - converter-removal
  - agent-overlays
  - content-integrity
  - explicit-frontmatter
---

# Harden converter-injected agent defaults before removing the converter

## Context

Current state: there is no runtime temperature inference. Every bundled agent except `sketcher` declares an explicit frontmatter `temperature` (`sketcher` sets none, so the host and provider default applies), and `applyAgentOverlays` (`src/lib/asset-plan.ts`) applies only an effective overlay `temperature` (user and project config). The content-integrity temperature check (`checkAgentTemperature` in `scripts/content-integrity.ts`) requires a finite-number `temperature` in every bundled agent's frontmatter except `sketcher`'s (it skips `SKETCHER_AGENT`).

History: before v2.29.0, `temperature` was computed for every agent from a name/description regex (`inferBuiltInTemperature`, since removed) and the config hook unconditionally overwrote any explicit `temperature:` in agent frontmatter with that inferred value. The v3.0.0 plan removed a CLI converter the runtime depended on, so the resolved value was first made explicit and source-visible. The same shape applied earlier to agent `mode` (v2.27.0); `temperature` was the second instance (v2.29.0).

## Guidance

Harden each converter-injected default with the same shape:

1. **Derive the resolved value mechanically** from the *actual* runtime function — not by hand, not from the converter's copy. Import the real function, compute the value per agent, and diff against what's on disk.
2. **Write the value explicitly** into each agent's frontmatter.
3. **Stop the runtime from overriding or inferring it.** The only runtime writer left is the effective overlay layer (user and project config).
4. **Add a content-integrity gate** that requires the explicit value to be present *and usable*.

Two details that are easy to get wrong:

- **Precedence is `effective overlay (user and project config) > frontmatter`.** No inferred fallback exists. `temperature` is not a protected overlay field, so a project value replaces a user value (`tests/unit/config.test.ts`). The overlay layer that lets config override frontmatter must stay untouched.
- **A legitimate falsy value (e.g. `0`) must survive.** Check `typeof === 'number'` and finiteness, not truthiness; `||` would clobber `0`.

## Why This Matters

**Zero-behavior-change must be proven mechanically, not assumed.** The safe proof: import the real inference function, derive the expected value for every shipped agent, diff on-disk frontmatter against the derived values, and assert zero mismatches. For temperature this confirmed all 51 agents resolved identically before and after.

**A presence-only gate is a false lock.** A gate that checks only that a field *exists* lets present-but-invalid values through (`temperature: null`, `temperature: "0.3"`, empty `temperature:`). The runtime treats those as absent (its number extractor returns `undefined`), so the agent runs with no tuned value while the gate reports "explicit". The gate must verify the field is a *usable value* (a finite number), mirroring how the runtime actually consumes it. This exact gap was caught in review for temperature and is the same lesson as mirroring runtime drop rules in the gate.

## When to Apply

- Any time a runtime path secretly depends on a transform or heuristic that is being removed.
- Before deleting any inference/defaulting layer.
- When adding a "require explicit X" content-integrity gate — make it assert the value is usable, not merely present.

## Examples

### Runtime: effective overlay only

`applyAgentOverlays` (`src/lib/asset-plan.ts`) copies the agent's frontmatter config, then applies category and exact overlays through `applyOverlayObjectFields`:

```ts
if (typeof overlay.temperature === 'number') {
  target.temperature = overlay.temperature
}
```

A `temperature` set in user or project config overrides the frontmatter value; nothing else writes it.

Historical (v2.29.0): the runtime first moved from an unconditional `result.temperature = inferBuiltInTemperature(...)` overwrite to fill-if-absent (`result.temperature ?? inferBuiltInTemperature(...)`) while the frontmatter values were made explicit. The inference was removed afterwards.

### Gate evolution: presence-only → finite-number

`checkAgentTemperature` in `scripts/content-integrity.ts`:

```ts
if (
  !isRecord(parsed.data) ||
  !Object.hasOwn(parsed.data, 'temperature') ||
  typeof parsed.data.temperature !== 'number' ||
  !Number.isFinite(parsed.data.temperature)
) {
  // violation — fails closed on malformed frontmatter too
}
```

Presence-only (`Object.hasOwn` alone) would pass `temperature: null`; the finite-number check closes the bypass.

### Mechanical derivation

When hardening a future injected default, import the real runtime function that computes it, compute each agent's value, and assert the on-disk explicit value matches — proving the hardening is value-preserving before it ships. (`inferBuiltInTemperature` was that function for temperature; it no longer exists.)

## Related

- `docs/solutions/best-practices/content-integrity-mirror-runtime-drop-rules-2026-05-17.md` — the gate must model runtime behavior; this is the same lesson applied to a different field (the present-but-invalid bypass is a concrete instance of gate/runtime divergence).
- `docs/solutions/best-practices/layered-trust-boundaries-overlay-config-2026-05-09.md` — overlay precedence and which agent fields are project-tunable; the consolidation anchor if a separate `mode`-hardening doc is later created.
