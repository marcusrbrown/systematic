---
title: "feat: Accept provider/model#variant as one string in model settings"
type: feat
status: completed
date: 2026-12-29
---

# feat: Accept provider/model#variant as one string in model settings

## Overview

Every Systematic setting that takes a model also accepts OpenCode v2's short form `provider/model#variant`, with the same meaning as writing `model` and `variant` separately. Systematic splits the string itself when it loads a config file, so the form works on OpenCode v1, OpenCode v2 and Pi. The separate `variant` field keeps working.

---

## Problem Frame

OpenCode v2 names a model and its variant in one string (`anthropic/claude-opus-5-6#xhigh`), and its own config, `subagent` tool and Code Mode accept that form. Systematic's config still needs two fields. A user who writes the host's form in `systematic.jsonc` gets a file that loads and an agent that does not route: the schema's pattern allows `#`, and each host then treats the suffix as part of the model id. OpenCode v2's plugin agent editor takes a model reference with the variant inside it, not the string, so the host does not parse it for a plugin either.

---

## Requirements Trace

**Accepting the string**

- R1. A `model` value in an agent overlay, a category overlay, a named profile entry, an `opencode` block and a council seat may be written `provider/model#variant`. It means the same as `model: provider/model` with `variant: variant` on that same written object.
- R2. The grammar is the host's: the provider ends at the first `/`, the variant starts at the first `#` after it, the model id may contain more `/`, and no part is empty or contains `#`. A variant longer than 128 characters is malformed, for seats too.
- R3. A config that contains no `#` in any model value behaves exactly as before. The separate `variant` field keeps working everywhere it works today.

**Mistakes**

- R4. A mistake never fails the file and never removes a setting. A string with a readable model and a bad suffix (`a/b#`, `a/b#c#d`, a suffix over 128 characters) keeps the model and drops the suffix. A string with a `#variant` beside a separate `variant` on the same written object uses the separate `variant` and ignores the suffix. A string with no readable model (`a/#high`) is left exactly as written and fails to route as it does today. Each case raises one diagnostic that names the file, the entry and the problem. A value today's schema already rejects (one containing whitespace, for example) still fails as it does today.
- R5. A flat `model: provider/model#variant` with a different variant in a more specific place (`opencode.variant`, or an agent overlay over a category) is not a mistake. The more specific value wins, as it does for separate fields.

**Hosts**

- R6. On OpenCode v1 and v2 the agent is registered with the split model and variant. No host receives a model id containing `#`.
- R7. On Pi the suffix of a shared `model` is dropped without notice, and `thinking` is unchanged. Any suffix written inside the `pi` block is dropped, the model kept, and the suffix reported once.
- R8. Council seats accept the string, under the same rules. A seat's variant keeps its current limit: it takes effect on OpenCode v2 only.

**Trust, display and docs**

- R9. Trust rules are unchanged. A project file still cannot set a model or a variant, in either form. An opted-in project profile follows the same rule for the string as for the separate fields.
- R10. The resolved views of `systematic config show` and its `--json` form print the split model and variant. Where `config show` prints a file's own text, it prints it as written.
- R11. The published JSON schema, the generated config reference and the guides that describe model routing show the string form.

**The ce:connect workflow**

- R12. The `researcher-model` input of `.github/workflows/connect.yaml` accepts `provider/model#variant`, where the suffix passes the check the `variant` input already has. Giving a suffix and a non-empty `variant` input together fails the step with a message that names both.

---

## Scope Boundaries

- No check that a variant exists for a model. Hosts own that.
- No string emitted to a host. Hosts get the split pair in the shape each one takes today.
- A discovered skill's frontmatter `model` is unchanged. It has no variant today.
- Claude Code is unaffected: the build emits no models.
- Pi's own `provider/model:thinking` form is not accepted in Systematic config.
- CLI flags and environment variables are unaffected: none takes a model.

### Deferred to Separate Tasks

- The `parent-model` input of `.github/workflows/connect.yaml`: it is passed to the `fro-bot/agent` action's `model` input, which keeps a `#variant` inside the model id. It can accept the string after that action does. A feature request to `fro-bot/agent` covers it.

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/config-schema.ts`: `modelSchema` (pattern `^[^\s/]+\/\S+$`, accepts `#` today), `variantSchema` (no whitespace, at most 128 characters), `CouncilSeatSchema` with its own patterns, and the comment block on the qualifier-without-model rule.
- `src/lib/config.ts`: `loadConfigSource` validates each file; the loader then merges the raw JSONC, not parsed output. Profile and advisory-bundle merges are field-additive; `user.local`, custom and `custom.local` replace an entry whole. The qualifier-without-model check runs after merging.
- `src/lib/agent-overlays.ts` re-parses the merged overlay, so a check there sees pairs that came from different layers.
- `src/lib/routing-resolver.ts`: `resolveOpencodeModelAndVariant` takes a variant only from the model's own layer or a more specific one.
- `src/lib/asset-plan.ts` `collectSeatAgents`: seats are copied onto planned councillors without passing through the resolver.
- Emission: `src/lib/config-handler.ts` (v1, separate `model` and `variant`), `src/lib/opencode-v2.ts` `parseModel` (v2 model reference, variant passed in separately), `src/lib/pi-delegate-tool.ts` `splitModelString` and `src/lib/pi-subagents-export.ts` (Pi).
- `src/lib/diagnostics.ts` and the classification table in `src/lib/AGENTS.md`: the loader's internal sinks require a class and identity for each new diagnostic.
- `scripts/check-model-ids.ts` reads `provider/model+variant` tokens in docs; it flags `#` in structured examples.
- `docs/src/content/docs/guides/native-orchestration.mdx` already describes the host's `#variant` form on v2.

### Institutional Learnings

- `docs/solutions/best-practices/merge-chain-position-as-a-structural-guarantee-2026-09-20.md`: field-additive merges keep a model when another layer supplies only a variant; whole-entry replacement can orphan a qualifier.
- `docs/solutions/best-practices/layered-trust-boundaries-overlay-config-2026-05-09.md`: project-owned protected fields are stripped before validation.
- `docs/solutions/integration-issues/pi-subagents-export-config-security-lifecycle-2026-07-30.md`: an OpenCode variant is never translated into a Pi field.

### External References

- OpenCode `Model.Ref.parse`, `packages/schema/src/model.ts` at `v2.6.7` and `v2.4.2`: the grammar in R2.
- OpenCode `packages/schema/src/agent.ts` at `v2.6.7`: an agent's model is `{ providerID, id, variant? }`.
- OpenCode `packages/opencode/src/provider/provider.ts` at `v1.19.6`: `parseModel` keeps a `#` suffix in the model id; the agent config has a separate `variant`.

---

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "systematic repo: src/lib, src/cli.ts, scripts, .github/workflows/connect.yaml",
  "freshness": { "vcs_reference": "origin/main@6603229dc85ed9459c1f774a2e63929d6a78ef9a" },
  "budget": { "max_search_passes": 3, "max_candidate_inspections": 20, "exhausted": false },
  "candidates": [
    { "path_or_symbol": "src/lib/config-schema.ts (modelSchema, variantSchema, MODEL_FORMAT_REGEX)", "description": "Validates an overlay `model` as provider/model (regex, nullable) and `variant` as non-whitespace, max 128. Validation only; loader merges the raw JSONC, not parsed output.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/routing-resolver.ts resolveOpencodeModelAndVariant / resolveModel", "description": "Owns the merged (model, qualifier) pair per harness and layer; binds variant to the model layer. Takes separate fields, parses no strings.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/config.ts resolveOverlayEntryValue / mergeProfileOverlayValue", "description": "Merges raw overlay entries across sources; profile and advisory-bundle merges are field-additive, custom/local replace whole entry.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/config-schema.ts CouncilSeatSchema + src/lib/asset-plan.ts collectSeatAgents", "description": "Seat `model` (its own regex) and `variant`, copied onto the planned councillor without passing through resolveRouting.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/opencode-v2.ts parseModel", "description": "Splits provider/model on first `/` into {providerID,id,variant}; variant is passed in separately. Emission only.", "disposition": "insufficient", "insufficiency_reason": "Never reads a qualifier from the string; a `#` stays in `id`." },
    { "path_or_symbol": "src/lib/pi-delegate-tool.ts splitModelString", "description": "Splits provider/model on first `/` for ctx.modelRegistry.find; throws on bad shape.", "disposition": "insufficient", "insufficiency_reason": "Pi only, no qualifier; `#` stays in id." },
    { "path_or_symbol": "src/lib/orchestrator.ts providerOf", "description": "Returns the provider prefix of a seat model for roster grouping.", "disposition": "insufficient", "insufficiency_reason": "Reads only the prefix before `/`." },
    { "path_or_symbol": "src/lib/config-handler.ts modelProblem", "description": "Shape check for a discovered skill's `model` before it is set on a v1 command.", "disposition": "insufficient", "insufficiency_reason": "Checks shape only; `#` passes through." },
    { "path_or_symbol": "src/lib/config-handler.ts readForeignRouting; src/lib/opencode-v2.ts readForeignModel", "description": "Copy another definition's model and variant onto a read-only agent.", "disposition": "insufficient", "insufficiency_reason": "Host-resolved values, not Systematic config input." },
    { "path_or_symbol": "scripts/check-model-ids.ts TOKEN_BODY / findModelIds", "description": "Parses `provider/model+variant` tokens in docs and JSON `model` values for catalog checking.", "disposition": "insufficient", "insufficiency_reason": "Repo lint script using `+`, not `#`; not runtime code." },
    { "path_or_symbol": ".github/workflows/connect.yaml model_re / VARIANT regex", "description": "Bash validation of parent-model, researcher-model and variant inputs; writes model/variant into systematic.jsonc.", "disposition": "insufficient", "insufficiency_reason": "CI input guard; rejects `#`, splits nothing." },
    { "path_or_symbol": "src/lib/review-pipeline.ts reviewerFromInputId", "description": "Splits `<persona>#<index>` input IDs on first `#`.", "disposition": "insufficient", "insufficiency_reason": "Unrelated ID format; returns only the prefix." }
  ],
  "excluded_scopes": [
    { "scope": "OpenCode and Pi host sources", "reason": "No clone present in .slim/clonedeps/repos; host parsers are outside this repo's ownership." }
  ]
}
```

---

## Key Technical Decisions

- **Split each written object before merging.** Each file's overlay objects, profile entries, `opencode` blocks and seats are rewritten from the string to the separate pair right after that file validates. Everything downstream (merge, the qualifier-without-model check, the resolver, emission, `config show`) keeps reading two fields and needs no change. Splitting after the merge would lose a base suffix under a later bare `model`, and would read a base `variant` plus a profile's string as a conflict.
- **The split is not a schema transform.** The loader merges raw JSONC, and the JSON Schema generator is not set up for transforms. The schema keeps accepting `#` in a model value so that no file starts to fail.
- **One parser, the host's grammar.** A single pure function beside `modelSchema` in `src/lib/config-schema.ts` owns the grammar in R2 and is the only place that reads `#` in a model string. The seat path and the overlay path both call it. It does not earn a module of its own.
- **"Same entry" means one written object.** The doubled-variant check looks at the flat fields of one object, or at one `opencode` block, as written in one file. It does not look at the merged result.
- **A mistake never removes anything.** A bad suffix is dropped, a doubled variant resolves to the separate field, and an unreadable model is left as written; each raises a `fixable` diagnostic. Removing the model instead would orphan variants set elsewhere: the qualifier-without-model check works on resolved targets, so a skip would have to be tracked through profile selection and whole-entry replacement to keep the file loading. Seats would have the same problem with an earlier seat of the same name. Keeping the model avoids all of it, and the agent runs on the model the user plainly meant.
- **Pi needs no new rule for the shared field.** After the split the suffix is a flat `variant`, which is already OpenCode-only. Only the `pi` block needs handling: its suffix is removed and reported.
- **The connect workflow splits and checks the string itself.** It already writes `model` and `variant` separately into the runner config, so it splits the suffix into that variant and Systematic never sees the string there. A suffix beside a `variant` input fails the step: an unattended run should not pick a winner between two inputs.

---

## Open Questions

### Resolved During Planning

- Should a bad or doubled string fail the file, or cost the entry its routing? Neither: the model is kept, the suffix dropped or overridden, and the mistake reported.
- Does `pi.model` with a suffix warn? Yes, once; the model is kept.
- Is flat `model#v` beside `opencode.variant` a conflict? No; they are different written objects' fields and the block wins.
- Is the `ce:connect` workflow in scope? Yes for `researcher-model`. `parent-model` is handed to the `fro-bot/agent` action, which has no variant input, so it cannot work until that action accepts the form.
- What happens to a seat with a bad string? The same as an overlay: it keeps its model.
- Is skill frontmatter `model` in scope? No.

### Deferred to Implementation

- Where exactly in the loader the per-file rewrite runs, and whether opted-in project profile entries pass through the same function as user profile entries. The trust rule in R9 decides the outcome either way.
- The diagnostic's identity fields, so that the same mistake in user and project files counts as two problems and one mistake reports once per project.
- How `scripts/check-model-ids.ts` should read a `#variant` in a structured example, given that it reads `+variant` in prose.

---

## Implementation Units

### U1. Parser and per-file split for overlays, profiles and host blocks

- **Goal:** A model string with a suffix in an agent overlay, category overlay, profile entry, `opencode` block or `pi` block becomes the separate pair before merging, and mistakes are reported without failing the file.
- **Requirements:** R1, R2, R3, R4, R5, R7, R9
- **Dependencies:** None
- **Files:**
  - Modify: `src/lib/config.ts`, `src/lib/config-schema.ts`, `src/lib/diagnostics.ts`, `src/lib/AGENTS.md`
  - Test: `tests/unit/config.test.ts`, `tests/unit/config-schema.test.ts`
- **Approach:**
  - The parser returns the pair, or a reason: empty part, second `#`, variant too long.
  - The rewrite runs once per file on the validated raw value. It leaves `model: null` and suffix-free models untouched.
  - In the `pi` block the suffix is removed, the model kept, and one diagnostic raised.
  - The rewrite runs in `loadConfigSource` on the validated value, before it is returned; every user-level file, the project file and opted-in profile entries pass through it.
  - New diagnostics are classed `fixable` and added to the classification table in `src/lib/AGENTS.md`.
- **Execution note:** Implement the parser and the merge cases test-first.
- **Patterns to follow:** removed-name handling in the loader (warn and ignore, never throw); the notice-carrying sinks added for visible diagnostics.
- **Test scenarios:**
  - Happy path: `anthropic/claude-opus-5-6#xhigh` parses to the pair; `openrouter/anthropic/claude-x#high` keeps the extra `/` in the model id.
  - Happy path: an agent overlay with the string resolves to the same routing as the same overlay with separate fields.
  - Edge case: a base profile entry with `p/m#v` and a later layer with a bare `model` keeps the behaviour separate fields have under a field-additive merge, and under whole-entry replacement.
  - Edge case: a later layer that sets only `variant` over a base `p/m#v` replaces the variant.
  - Edge case: `model: null` over a base `p/m#v` behaves as it does over a base with separate fields, in an additive profile merge and under whole-entry replacement.
  - Edge case: a string in an inactive profile changes nothing that profile would not change with separate fields.
  - Edge case: flat `p/m#v` with `opencode.variant: w` resolves to `w` on OpenCode; a category `p/m#v` under an agent `model` loses its variant, as today.
  - Error path: `p/m#`, `a/b#c#d` and a 129-character suffix each load as the bare model with no variant, and raise one diagnostic naming file, entry and reason.
  - Error path: `model: p/m#v` with `variant: w` on the same object loads as `p/m` with variant `w` and raises one diagnostic; the pair in different files or layers raises none.
  - Error path: `p/#v` is left as written, raises one diagnostic, and does not change what the post-merge check sees.
  - Error path: an agent `variant` over a category whose model has a bad suffix still resolves; nothing is orphaned.
  - Error path: `p/m#bad variant` fails validation exactly as it does today.
  - Error path: `pi.model: p/m#v` and `pi.model: p/m#` each keep `p/m` for Pi, leave `pi.thinking` alone, and raise one diagnostic; a flat `p/m#v` raises none for Pi.
  - Integration: a project file with the string in a protected field is stripped exactly as its separate fields are; an opted-in project profile's string fills the same leaves its separate fields would.
  - Integration: the same mistake in a user file and a project file yields two diagnostics from the loader. Once-per-project display is the host sinks' job and is tested there.
- **Verification:** A config written with strings and the same config written with separate fields load to identical merged config and identical resolved routing on OpenCode and Pi.

### U2. Council seats

- **Goal:** A seat's `model` accepts the string.
- **Requirements:** R1, R4, R8
- **Dependencies:** U1
- **Files:**
  - Modify: `src/lib/config.ts`, `src/lib/config-schema.ts`
  - Test: `tests/unit/config.test.ts`, `tests/unit/config-schema.test.ts`
- **Approach:** Seats go through the same per-file rewrite, so seat merging, seat planning and the roster receive two fields and do not change. No seat is ever removed. The seat schema's description keeps saying the variant applies on OpenCode v2 only.
- **Patterns to follow:** `collectSeatAgents`; the seat collision check for `council_seats.sketcher`.
- **Test scenarios:**
  - Happy path: a seat `openai/gpt-6-astra#high` loads as model `openai/gpt-6-astra` with variant `high`, identical to the two-field seat.
  - Error path: a seat `a/b#` loads with model `a/b` and no variant; a seat with a suffix and a `variant` uses the `variant`; each raises one diagnostic.
  - Edge case: a later file's seat of the same name still replaces an earlier one whole, whichever way each is written.
- **Verification:** The loaded seats are identical for string and two-field seats.

### U3. Host proof on OpenCode v1 and v2

- **Goal:** Show on real hosts that an overlay written as a string registers the agent with the split pair.
- **Requirements:** R6, R10
- **Dependencies:** U1
- **Files:**
  - Modify: `HARNESSES.md`
  - Test: `tests/integration/opencode-v2.test.ts`, `tests/integration/opencode-v1.test.ts`, `tests/process/cli.test.ts`
- **Approach:** No emission code changes: every emitter reads the merged pair, and U1 proves string and two-field files merge identically. One real-host scenario per OpenCode major reads back the registered agent. Pi needs no host run, because its export and delegate read the same merged config. `HARNESSES.md` gets one evidence line with the host versions.
- **Patterns to follow:** the existing overlay scenarios in the two host-contract files; version-gated assertions read the pin file.
- **Test scenarios:**
  - Integration: on v2, an agent overlay `p/m#high` is listed with a model reference of provider, id and variant `high`, and no `#` in the id.
  - Integration: on v1, the host's resolved config shows `model: p/m` and `variant: high` on the agent.
  - Happy path: `config show --json` prints model and variant separately for a string overlay.
- **Verification:** Both host-contract scenarios pass at the pinned versions and at the v2 and v1 floors.

### U4. Schema, reference and guides

- **Goal:** The published schema, generated reference and guides show the string form, and the docs model check reads it.
- **Requirements:** R11
- **Dependencies:** U1, U2
- **Files:**
  - Modify: `src/lib/config-schema.ts`, `scripts/check-model-ids.ts`, `docs/src/content/docs/reference/configuration.mdx`, `docs/src/content/docs/guides/model-profiles.mdx`, `docs/src/content/docs/guides/native-orchestration.mdx`
  - Test: `tests/unit/check-model-ids.test.ts`, `tests/unit/config-schema.test.ts`
- **Approach:** Field descriptions and one example per model field name the string form and the mistake rule. The generated schema and config reference are regenerated, not hand-edited. The guides say that the suffix is dropped on Pi.
- **Patterns to follow:** `.meta({ description, examples })` on schema leaves; the generated-surface commands in `scripts/lib/generated-surfaces.ts`.
- **Test scenarios:**
  - Happy path: the docs model check reads `provider/model#variant` in a structured example as that model with that variant.
  - Edge case: the check still reads the `+variant` prose token as before.
- **Verification:** `bun run surfaces:affected --run` regenerates `schema` and `config-reference`, and `bun run surfaces:drift` passes; the docs build succeeds.

### U5. `researcher-model` input of the ce:connect workflow

- **Goal:** A caller can pass `researcher-model: provider/model#variant`.
- **Requirements:** R12
- **Dependencies:** None
- **Files:**
  - Modify: `.github/workflows/connect.yaml`, `docs/src/content/docs/guides/cross-project-connections.mdx`
  - Test: `tests/process/connect-workflow.test.ts`
- **Approach:** The input check accepts an optional suffix on `researcher-model` only, held to the `variant` input's existing pattern. A suffix with a non-empty `variant` input fails the step. The workflow splits the suffix into the variant it already writes, so the generated config keeps its current shape and no Systematic release is needed first. `parent-model` keeps rejecting `#`.
- **Patterns to follow:** the existing `fail` checks in the `prepare` job; no `inputs.` expression inside `run:`.
- **Test scenarios:**
  - Happy path: `researcher-model: a/b#high` with an empty `variant` writes model `a/b` and variant `high`.
  - Error path: `researcher-model: a/b#high` with `variant: low` fails with a message naming both inputs.
  - Error path: `researcher-model: a/b#` and `parent-model: a/b#high` each fail the input check.
  - Edge case: `researcher-model: a/b` with `variant: high` behaves as today.
- **Verification:** The workflow's pinned tests pass, and one manual dispatch with a suffixed `researcher-model` runs the researcher on the named variant.

---

## System-Wide Impact

- **Interaction graph:** The config loader feeds the v1 config hook, the v2 agent registration, the Pi delegate, the Pi export and `config show`. All read the split pair.
- **Error propagation:** A mistake becomes a `fixable` diagnostic through the loader's sink: a toast and the host log on v1, a toast and the diagnostics list on v2, standard error on the CLI and Pi.
- **API surface parity:** The JSON schema's model pattern is unchanged, so editors accept the same values as before.
- **Integration coverage:** The two host-contract scenarios in U3 are the proof that no host sees `#` in a model id.
- **Unchanged invariants:** Bundled agents stay model-free. A project file cannot set a model. A variant without a model in the merged result is still an error of the existing kind; this plan creates no new way to reach it. Pi's `thinking` is never derived from a variant.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A file that loads today starts failing | The schema is not tightened, and a mistake never removes a setting (R4). |
| The split happens at the wrong merge stage and changes layering | Split per file before merging; the merge cases in U1 compare string and two-field configs. |
| A model id that legitimately contains `#` on v1 or Pi | Declined — not established at the current pin: OpenCode v2's grammar forbids it and no catalog entry is known. |
| A dropped or overridden suffix goes unnoticed in an unattended run | The connect workflow rejects a doubled variant itself (U5); other unattended runs print the diagnostic to standard error. |
| `parent-model` users expect the string | The input keeps rejecting `#` with its current message until `fro-bot/agent` accepts the form. |

---

## Documentation / Operational Notes

- The change is a `feat`: a minor release.
- U5 changes a reusable workflow that other repositories call. It accepts strictly more input than before.

---

## Sources & References

- Related code: `src/lib/config.ts`, `src/lib/config-schema.ts`, `src/lib/routing-resolver.ts`, `src/lib/asset-plan.ts`, `.github/workflows/connect.yaml`
- Related past work: `docs/plans/2026-09-04-002-feat-model-config-profiles-plan.md`, recorded completed. It set the layering this plan keeps; this plan adds a second spelling of the same pair.
- Related past work: `docs/plans/2026-05-09-001-feat-agent-model-configuration-plan.md`, recorded completed. It defined `model` and `variant` as separate validated fields.
- Related past work: `docs/brainstorms/2026-09-05-model-id-validation-gate-requirements.md`, recorded unspecified. It excludes validating variants, as this plan does.
- External docs: https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/model.ts
