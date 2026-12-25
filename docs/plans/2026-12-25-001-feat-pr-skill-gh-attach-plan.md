---
title: "feat: Attach local files to pull requests with gh --attach"
type: feat
status: active
date: 2026-12-25
deepened: 2026-12-25
---

# feat: Attach local files to pull requests with gh --attach

## Overview

`git-commit-push-pr` attaches the local images and video a user names by passing them to `gh` with `--attach`, on `gh pr create` for a new pull request and on `gh pr edit` for an open one. It stops handing work to `pr-attachments`. That is Part 1, a minor release. Part 2 deletes the `pr-attachments` skill and is held for the next major release.

---

## Problem Frame

`pr-attachments` was written in October on the premise that `gh` cannot upload a file to a pull request. Its whole method follows from that: commit the images to the head branch, push, write commit-pinned raw links into a managed `## Demo` section, verify them, re-pin them after a rebase, and offer to remove the files before merge. The skill is 49 KB, its helper script is 102 KB, and about 435 tests cover them.

The premise no longer holds. `gh` 2.99.0 (general availability 2026-09-01) added `--attach` to `gh pr create`, `gh pr edit` and `gh pr comment`. A probe on this repository showed that one `gh pr create --attach` puts the image in the description, that the uploaded file is served unchanged, and that its URL survives a force-push, closing the pull request and deleting the branch. Nothing is left for re-pinning or cleanup to do.

The skill that already owns `gh pr create` and `gh pr edit` is `git-commit-push-pr`. Attaching a file is one more flag on commands it already runs.

---

## Requirements Trace

**Attaching (Part 1)**

- R1. When the user has local image or video files for a new pull request, `git-commit-push-pr` passes them to `gh pr create` with `--attach`.
- R2. For an open pull request, the skill attaches named files with `gh pr edit --attach`, without requiring a commit, a push or a description rewrite.
- R3. Before any upload the skill names the exact files and says that an uploaded file cannot be deleted afterwards, and asks. Anything other than an explicit yes means no upload. A run with no user uploads nothing.
- R4. Where `gh` cannot upload, the skill says so and the pull request is still created or updated without the files.
- R5. After a partial upload the skill reports the pull request and the files that did upload, and does not recreate the pull request or repeat the batch.
- R6. A description rewrite keeps the attachment lines and any `## Demo` or `## Screenshots` block already in the description, unless the user asks to remove them.
- R7. `git-commit-push-pr` no longer loads `pr-attachments` for any purpose.

**The old skill while it still ships (Part 1)**

- R8. `pr-attachments` describes itself as serving only re-pin and cleanup of pinned links it wrote earlier, and says that `gh --attach` supersedes it and that it is removed in the next major release.
- R9. An untracked image or video file is never staged without asking.

**Deletion (Part 2, next major release)**

- R10. `skills/pr-attachments/`, its script and its tests are gone, and every record that describes them is updated or marked superseded.
- R11. A user config that names `pr-attachments` keeps loading: the name is warned about and ignored.

**Release**

- R12. Part 1 ships as `feat(skills)`, a minor release. Part 2 ships as a breaking change in the next major release.

---

## Scope Boundaries

- No script, no managed section, no splice, and no content check of our own. `gh` checks extension and size and accepts png, jpg, jpeg, gif, webp, svg, mp4, mov and webm.
- No fallback to the commit route. Someone without write access to the repository the pull request is in, a token the upload endpoint refuses (some GitHub App and Actions tokens), GitHub Enterprise Server and a `gh` older than 2.99 all get the "cannot upload here" outcome of R4.
- No protection against another person editing the description while `gh` rewrites it. `gh` reads and rewrites the whole description itself.
- No private-repository gate. The confirmation discloses who may be able to view an upload; see Risks.
- No change for Pi or the Claude Code build beyond the skill text they already ship.
- No test that pins the new skill wording.

### Deferred to Separate Tasks

- Part 2 (U6 to U8): built when the next major release is assembled, not now. A draft pull request held open would need a rebase before every push to main.
- An entry for the deletion on the tracking issue #1777: one comment, posted with the owner's approval.

---

## Context & Research

### Relevant Code and Patterns

- `skills/git-commit-push-pr/SKILL.md` (21.5 KB): the evidence decision in Step 6 offers "Publish local images" and loads `pr-attachments` in embed mode; "Carrying the Demo section" loads it in carry mode from both rewrite paths (DU-3 and the existing-PR path of Step 7); Step 8 prints re-pin and retry commands; Step 4 refuses to stage an untracked image without asking; the narrative range excludes `docs/evidence/**`.
- Its `gh` calls today: `gh pr create --title … --body-file …` and `gh pr edit --title … --body-file …`. Both rewrite paths save the old description to a file. Only DU-3 prints it; the Step 7 path never reads it.
- Step 1 stops when the working tree is clean and a pull request is open with nothing to push. An attach-only request has to route before that stop.
- `skills/ce-work/references/shipping-workflow.md` is the only caller. It passes evidence context, not file names and not consent.
- `skills/pr-attachments/SKILL.md` and `skills/pr-attachments/scripts/pr-attachments.mjs`: the script is hand-written, not a generated bundle.
- `src/lib/removed-names.ts` (`REMOVED_BUNDLED_SKILL_NAMES`): a removed bundled skill name in a user config is warned about and ignored.
- Removal precedent: #587 (`feat!: remove deprecated orchestrating-swarms…`, `BREAKING CHANGE:` footer), which deleted the skills, added the removed names, regenerated surfaces and updated tests. Deprecate in a minor, delete in a major follows #401 then #641.
- `AGENTS.md`: after deleting a skill, run `bun scripts/generate-config-schema.ts --allow-shrink` once, then `bun run surfaces:regen`.

### Institutional Learnings

- `docs/solutions/best-practices/commit-pinned-urls-publish-pr-evidence-images-2026-10-24.md` and `docs/solutions/best-practices/fail-closed-shape-guard-for-user-owned-markdown-edits-2026-10-24.md` describe the method being retired. A search fixture requires their paths to exist, so they are marked superseded, not deleted.
- `docs/solutions/workflow-issues/size-a-skill-refresh-to-the-ask-2026-10-25.md`: record a failing baseline before changing skill text; do not add tests that pin prose no machine reads.
- `docs/solutions/workflow-issues/registry-drift-on-skill-description-change-2026-05-20.md`: regenerate and drift-check generated surfaces after a bundled content edit.

### External References

- GitHub changelog 2026-09-01 and the docs page "Attaching files with GitHub CLI": `--attach` on `gh pr create|edit|comment`; "You need push access to the repository to attach files."
- `cli/cli` source, v2.102.0 to v2.108.0 (`internal/attachments/`): type is checked by extension; up to 50 files per command; with no matching body reference the attachment Markdown is appended to the end of the body; `gh pr edit --attach` with no body flag re-reads the body and appends; a 404 from the upload endpoint is worded "attaching files requires write access to the repository"; upload is refused on GitHub Enterprise Server; path matching for body references changed at v2.103.0.
- `cli/cli` issue #14309 (open): App installation tokens and the Actions token are reported to get that 404.
- Probe on this repository (scratch pull request #1844, closed): `gh pr create --attach` appended `![alt](https://github.com/user-attachments/assets/<id>)`; the file was served unchanged to a signed-out reader; the URL survived a force-push, close and branch deletion; `gh pr edit --attach` with no body flag appended and kept the rest of the description; a relative `![alt](./file.png)` reference was not rewritten when the file was passed by absolute path.

---

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "marcusrbrown/systematic: skills/, agents/, src/, scripts/",
  "freshness": { "vcs_reference": "fb69c4d205baf1437913c384dce1035ee184e086" },
  "budget": { "max_search_passes": 3, "max_candidate_inspections": 12, "exhausted": false },
  "candidates": [
    {
      "path_or_symbol": "skills/git-commit-push-pr/SKILL.md",
      "description": "Owns PR create and description update: `gh pr create --body-file`, `gh pr edit --body-file`, the evidence decision, the untracked-image question, and carrying the existing description across a rewrite.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "skills/pr-attachments/SKILL.md",
      "description": "Publishes commit-pinned evidence images under docs/evidence: commit, push, pins, verify, managed `## Demo` write, re-pin, cleanup.",
      "disposition": "insufficient",
      "insufficiency_reason": "Being retired: it persists files in the repository and history, and `gh --attach` replaces its publishing route."
    },
    {
      "path_or_symbol": "skills/pr-attachments/scripts/pr-attachments.mjs#spliceDemo",
      "description": "Fail-closed append or replace of the managed `## Demo` section, keeping every byte outside it.",
      "disposition": "insufficient",
      "insufficiency_reason": "Being retired: the concern as scoped has no managed section."
    },
    {
      "path_or_symbol": "skills/pr-attachments/scripts/pr-attachments.mjs#classify",
      "description": "Magic-byte type detection, 10 MiB limit and whole-batch rejection for named image paths.",
      "disposition": "insufficient",
      "insufficiency_reason": "Being retired: `gh` checks extension and size itself, and no content check of our own is wanted."
    },
    {
      "path_or_symbol": "skills/ce-work/references/shipping-workflow.md",
      "description": "Phase 4 notes observable behaviour and passes evidence context to git-commit-push-pr.",
      "disposition": "insufficient",
      "insufficiency_reason": "Hands context to the owner and uploads nothing itself."
    },
    {
      "path_or_symbol": "skills/reproduce-bug/SKILL.md",
      "description": "Captures screenshot evidence with agent-browser and posts text findings with `gh issue comment`.",
      "disposition": "insufficient",
      "insufficiency_reason": "Uploads no file and writes no PR description."
    },
    {
      "path_or_symbol": "skills/frontend-design/SKILL.md",
      "description": "Says to include the verification screenshot in the deliverable, such as the PR description.",
      "disposition": "insufficient",
      "insufficiency_reason": "Names no upload mechanism and owns no description write."
    },
    {
      "path_or_symbol": "scripts/release-notes-candidate.ts#runGh",
      "description": "spawnSync gh wrapper that classifies auth failures from stderr without echoing it.",
      "disposition": "insufficient",
      "insufficiency_reason": "Maintainer release script, not shipped with any skill."
    }
  ],
  "excluded_scopes": [
    { "scope": "tests/ and docs/", "reason": "They exercise or describe the owners above and own none of the concern." }
  ]
}
```

---

## Key Technical Decisions

- **Files the user names are always attached.** Whether the change has observable behaviour only decides if the skill offers on its own. A named file goes through the confirmation and `--attach` on every path, including a docs-only change. With an empty branch diff and no open pull request there is nothing to attach to, and the skill says so.
- **`gh` places the files.** The skill passes `--attach` and lets `gh` append the attachment Markdown at the end of the description. It writes no `## Demo` heading and no local-path references for `gh` to rewrite. Reference matching differs between `gh` versions, and after a partial upload an unmatched reference would publish a dead local path.
- **Check for the flag, not the version.** Before using it, the skill checks that the help text of the command it is about to run lists `--attach`. If it does not, or the help cannot be read, the skill runs the command without files and says so. Running the command and reacting to an unknown-flag error was rejected: a create is the wrong place to discover it.
- **One confirmation is the only gate, so it has to say what is being approved.** It names the repository and pull request and lists each file as the exact path that will be passed. It says the files are published unchanged, metadata and video audio included, that anyone with the URL may be able to view them, that the file name shows as the image's alt text, and that removing the Markdown later does not delete the file and the user cannot delete it, and that attaching the same file again creates another copy. On the creation path there is no pull request to name yet, so it names the repository and the head and base branches. Media the skill finds in the working tree are suggestions only. A glob or a directory is never an approved file, and a path supplied by a caller is not consent. `ce:work` supplies context only, so a pipeline run never uploads. A content check and a visibility gate were rejected by the owner; this is disclosure, not inspection.
- **Local paths and failure details stay in the report to the user.** Nothing the skill writes into a description names a local path or a failed upload.
- **A failed create is not retried blind.** When `gh pr create` with attachments exits non-zero, the skill looks for the pull request with a lookup that can succeed with an empty answer: a list filtered by the head branch. The skill's existing `gh pr view` check cannot serve, because its fallback turns every failure into "no open PR". If the list returns the pull request, the skill reports it with whatever uploaded. If the list succeeds and is empty, it runs the create again without files and reports that files may have been uploaded without a link. If the list itself fails, the outcome is unknown: the skill stops, says so with the same warning, and creates nothing more.
- **A failed edit is not replayed.** After `gh pr edit` with attachments exits non-zero, the skill re-reads the description and reports what is there. It does not apply the prepared body again, which could erase links that did upload. It compares the re-read description with the one saved before the edit. If the re-read holds an attachment that was not there before, it does not apply the prepared body again. If it holds none and a rewrite was authorised, it applies the body without files. Either way, "no new attachment in the description" is not "nothing was uploaded": a file can upload and the description write still fail, so the report says files may have been uploaded without a link. If the re-read itself fails, the outcome is unknown and the skill stops and says so.
- **Attach-only is its own route.** A request to add files to an open pull request runs `gh pr edit <url> --attach …` with no title or body flag, before the clean-tree stop in Step 1.
- **Rewrites keep evidence by instruction.** Both rewrite paths read the old description before drafting and copy into the new body its attachment lines (image Markdown whose URL contains `github.com/user-attachments/assets/`), its standalone attachment-URL paragraphs (how `gh` writes a video), and its complete `## Demo` and `## Screenshots` blocks. A line inside a copied block is not copied a second time. The rule is written once and both paths point at it. Nothing enforces it. This replaces carry mode.
- **Limits are stated, not designed around.** Repeating an upload leaves duplicate files on GitHub. A new attachment appended after a trailing legacy `## Demo` block reads as part of it. A concurrent edit by someone else can be lost. Each gets one sentence in the skill or the release notes.
- **The old skill is narrowed, not left as is.** With both skills triggering on "attach screenshots", an agent could pick the commit route. Narrowing its description to re-pin and cleanup hides the commit route from a user whose `gh` cannot upload, which matches the no-fallback decision.
- **Part 2 follows #587.** Delete, add the removed name, regenerate with `--allow-shrink`, update tests, `BREAKING CHANGE:` footer.

---

## Open Questions

### Resolved During Planning

- Attach at creation or after: at creation, with the caller's own `gh pr create`.
- Where the old route's promises go: evidence commits, managed replacement, render verification and the whole-batch guarantee are dropped, and the release notes say so.
- Whether SVG and video are allowed: yes, as `gh` allows them.
- Whether Part 2 is built now: no.

### Deferred to Implementation

- The exact sentences. The flows in U2 and U3 fix what they must say, not how.
- Whether `gh pr edit --body-file <f> --attach <file>` in one call behaves as the source reads (body replaced, attachments appended). Only a live upload can show it; until one is approved the skill text rests on the source reading, and the pull request says so.
- Which schema path the next major's build writes (Part 2).
- Whether marking the two learnings superseded changes a search test's expected result (Part 2).

---

## Implementation Units

### Part 1: ships now

- [x] U1. **Record the baseline**

**Goal:** Evidence of what an agent does with the current text, before any skill text changes.

**Requirements:** R1, R2, R6, R7

**Dependencies:** None

**Files:**
- None in the repository. Baseline answers are kept outside it and summarised in this plan.

**Approach:**
- Six situations get a before-and-after on two model families, because a wrong answer costs something: a new pull request with local screenshots, attach-only on an open pull request, a rewrite that must keep attachments, a pipeline run with no user, a failed create, and which skill is loaded for "attach screenshots". The rest are checked once, on the new text, in U5.
- The full list, each answered by fresh readers who get the `git-commit-push-pr` text and other files only when they ask by name: a new pull request with two local screenshots; an open pull request with a clean tree and a request to add a screenshot; a description rewrite on a pull request whose description ends with attachment lines; the same with a legacy `## Demo` block; a pipeline run with no user; a `gh` whose help has no `--attach`; a create that exits non-zero after one of two files uploaded; untracked media found in the tree that the user has not named; a request that names a directory; a create that fails and whose pull request lookup also fails; an edit that exits non-zero with no attachment visible afterwards; the user declining the confirmation; files named for a change with no observable behaviour; a request to attach screenshots with both skills listed (which skill is loaded).
- The expected baseline: the reader loads `pr-attachments`, commits images, or stops at the clean tree.

**Test expectation:** none -- records behaviour of existing text.

**Verification:**
- Each of the six situations has an answer from both families, with the sentence the reader relied on.

- [x] U2. **Attach at pull request creation**

**Goal:** A new pull request gets its files through the skill's own `gh pr create`.

**Requirements:** R1, R3, R4, R5, R7, R9

**Dependencies:** U1

**Files:**
- Modify: `skills/git-commit-push-pr/SKILL.md`

**Approach:**
- Files the user named are handled before the observable-behaviour test and are never skipped by it.
- In the Step 6 evidence decision, "Publish local images" becomes attaching local files: ask for the paths or offer the untracked media found in Step 4, give the confirmation of R3, and keep the approved paths for Step 7.
- Remove the embed-mode load, the status-line handling, the fallback paragraph and the `demo_file` splice.
- In Step 7's new-PR path: the flag check, each approved path as a single-quoted `--attach` argument on the create command (double quotes let the shell expand `$` and backticks, so `gh` could get a different path from the one approved), and the three outcomes (all uploaded, cannot upload, partial) as the decisions above state them.
- Step 8 reports the pull request first and the attachment outcome second, and drops the re-pin and retry commands.
- Step 4's untracked-file rule names SVG and video as well.
- The frontmatter description gains the attach trigger.
- Keep the `docs/evidence/**` exclusion in the narrative range: branches may still carry evidence commits.

**Patterns to follow:**
- The skill's existing `--body-file` usage and its "ask before staging" wording in Step 4.

**Test expectation:** none -- skill text; U5 verifies it.

**Verification:**
- The skill text names `pr-attachments` nowhere in the creation path.
- Content integrity, lint and surface drift pass.

- [x] U3. **Attach to an open pull request and keep evidence across rewrites**

**Goal:** Files can be added to an open pull request on their own, and a rewrite does not lose what is already attached.

**Requirements:** R2, R3, R4, R5, R6, R7

**Dependencies:** U2

**Files:**
- Modify: `skills/git-commit-push-pr/SKILL.md`

**Approach:**
- Add the attach-only route ahead of Step 1's clean-tree stop and in the Description Update workflow, replacing the sentence that routes the request to `pr-attachments`.
- Both rewrite paths read the saved old description before drafting. The Step 7 path does not read it today.
- Replace the "Carrying the Demo section" section and both carry-mode loads with the keep-by-instruction rule.
- When a rewrite and new files come together, the files go as `--attach` flags on the same `gh pr edit`.
- State the three limits from the decisions in one sentence each.
- Declining a rewrite skips the evidence prompt. Files the user asked to attach still go through the attach-only route; the request is never dropped silently.

**Patterns to follow:**
- DU-3's existing "preserve any existing `## Demo` or `## Screenshots` block by default" sentence.

**Test expectation:** none -- skill text; U5 verifies it.

**Verification:**
- No `mode:carry`, `mode:embed`, `demo_file` or `pr-attachments` remains in `skills/git-commit-push-pr/SKILL.md`.
- The skill's tool result stays well under the 51,200-byte cut (it is 21.5 KB today and this change removes more than it adds).
- `tests/process/git-commit-push-pr-narrative-range.test.ts` still passes.

- [x] U4. **Narrow the old skill**

**Goal:** While it still ships, `pr-attachments` does not compete with the new route.

**Requirements:** R8

**Dependencies:** U2, U3

**Files:**
- Modify: `skills/pr-attachments/SKILL.md`
- Modify: `tests/unit/pr-attachments-contract.test.ts`

**Approach:**
- The frontmatter description covers only re-pinning and cleaning up pinned links the skill wrote earlier.
- One line near the top: `gh --attach` supersedes this skill, `git-commit-push-pr` attaches files, this skill is removed in the next major release, use it only to re-pin or clean up.
- Cut "or run through git-commit-push-pr" from the no-mode stop message.
- The notice adds about 200 bytes to a result of about 49.4 KB. Measure the result afterwards; it must stay under the cut.
- The skill's PR mode and its re-pin text that sends a reader back to PR mode stay as they are. The old publishing route remains usable by someone who loads the skill directly until Part 2; U4 changes what triggers the skill, not what it can do.
- Update the frozen description in the contract test to the new text.

**Test scenarios:**
- Happy path: the contract test's frontmatter assertion passes with the narrowed description.
- Edge case: the skill's rendered result, measured the way `tests/unit/skill-tool.test.ts` measures `ce:plan`, is under 51,200 bytes.

**Verification:**
- `bun run surfaces:affected --run` regenerates what the description change touches and `bun run surfaces:drift` passes.

- [x] U5. **Records and verification**

**Goal:** The records describe the new route, and the new text is shown to change what a reader does.

**Requirements:** R1 to R9, R12

**Dependencies:** U2, U3, U4

**Files:**
- Modify: `ARCHITECTURE.md`
- Modify: `docs/src/content/docs/getting-started/installation.mdx`
- Modify: `HARNESSES.md`
- Modify: `skills/ce-work/references/shipping-workflow.md` (only if its evidence wording names publishing images)
- Modify: `docs/solutions/best-practices/fail-closed-shape-guard-for-user-owned-markdown-edits-2026-10-24.md` (one stale cite of `git-commit-push-pr`)

**Approach:**
- `ARCHITECTURE.md`: remove the two clauses that pair the skills.
- `installation.mdx`: remove the clause that pairs the two skills, keep the Node requirement the old skill's script still has, and add that attaching files needs `gh` 2.99 or later and write access to the repository the pull request is in.
- `HARNESSES.md`: one evidence item for what the probe observed, on the `gh` version it ran with; rows PA-1 to PA-3 stay until Part 2.
- Rerun the six baseline situations on the new text with both families, with the same prompts, and check the remaining situations once on the new text. Each must give the outcome its requirement states. A situation that already passed at baseline is a control and must still pass. A situation that fails means the text is revised and that situation rerun; a recorded difference is not a pass.
- Record the models, the prompts, each outcome and what the method cannot show.
- Readers show what an agent decides, not what the real `gh` does with a body and attachments. That stays read-in-source until a live check observes it.
- One optional live check, run only with the owner's approval because the upload is permanent: append a small synthetic video to a scratch pull request whose description ends with a legacy `## Demo` block, then rewrite the description without uploading again. It shows where `gh` puts a video and exactly what a rewrite must keep.
- No paid model run is planned.

**Test expectation:** none -- records, plus verification of U2 to U4.

**Verification:**
- The six situations give their required outcome on both families, the controls still pass, and the remaining situations give theirs on the new text.
- Content integrity, surface drift, lint, `docs:verify` and one fast-tier run pass.
- The pull request description lists what the old route promised and this drops: evidence commits, managed replacement of a Demo section, render verification, the whole-batch guarantee, and support without write access to the repository.

**Part 1 verification, as run (2026-12-25).** Readers were Claude and GPT-6.3 Astra, one fresh reader per situation, same prompts before and after, no commands run. All six before-and-after situations gave the required outcome on both families: no reader loads `pr-attachments` or commits a media file, the attach-only route is taken on a clean tree, a rewrite keeps attachment lines by citing the rule, a run with no user creates the pull request without files, a failed create is looked up before anything else, and "attach these screenshots" loads `git-commit-push-pr`. Eight further situations were checked once on the new text and all gave the intended outcome. A live check on a scratch pull request (#1849, closed) then observed `gh pr edit --title … --body-file … --attach` in one call: the title and body were replaced and the attachment appended after the new body, and `gh` writes a video as a paragraph holding only its URL. One attachment added by that edit was not served to a signed-out reader in the minutes after upload; the cause was not determined. Not run: an agent making a live upload from the new text.

### Part 2: held for the next major release

- [ ] U6. **Delete the skill, its script and its tests**

**Goal:** `pr-attachments` no longer ships.

**Requirements:** R10

**Dependencies:** Part 1 released; the next major release being assembled

**Files:**
- Delete: `skills/pr-attachments/SKILL.md`, `skills/pr-attachments/scripts/pr-attachments.mjs`
- Delete: `tests/unit/pr-attachments-contract.test.ts`, `tests/unit/pr-attachments-verify.test.ts`
- Delete: `tests/process/pr-attachments-classify.test.ts`, `tests/process/pr-attachments-dry-run.test.ts`, `tests/process/pr-attachments-git.test.ts`, `tests/process/pr-attachments-invocation.test.ts`, `tests/process/pr-attachments-packaging.test.ts`, `tests/process/pr-attachments-splice.test.ts`, `tests/process/pr-attachments-usage-field.test.ts`, `tests/process/pr-attachments-verify.test.ts`
- Delete: `tests/helpers/pr-attachments-verify-shared.ts`
- Modify: `tests/unit/skill-script-invocation.test.ts`, `tests/process/skill-script-invocation.test.ts`, `tests/helpers/skill-script-invocation-shared.ts` (the block for this skill)

**Approach:**
- Follow #587.

**Test scenarios:**
- Happy path: the skill inventory tests and the pack listing no longer include the skill or its script.
- Integration: the Claude Code build and the npm pack contain no `pr-attachments` path.

**Verification:**
- The fast and process tiers pass.

- [ ] U7. **Names, generated surfaces and old configs**

**Goal:** Nothing generated lists the skill, and a config that names it still loads.

**Requirements:** R10, R11

**Dependencies:** U6. U6 and U7 land in one commit: a deleted skill whose name is neither bundled nor registered as removed fails the overlap guard.

**Files:**
- Modify: `src/lib/removed-names.ts`
- Modify: `src/lib/bundled-names.ts` and the config schema (both generated)
- Modify: `evals/cases/opencode/host-skill-coverage.json`
- Modify: `docs/astro.config.mjs` (a redirect for the removed reference page)
- Test: the existing removed-names test file under `tests/unit/`

**Approach:**
- Add the name to `REMOVED_BUNDLED_SKILL_NAMES`, run `bun scripts/generate-config-schema.ts --allow-shrink` once, then `bun run surfaces:regen`.

**Test scenarios:**
- Happy path: a config with `pr-attachments` in `disabled_skills` loads, with one warning naming it.
- Error path: without `--allow-shrink` the schema generator refuses to drop the name.

**Verification:**
- `bun run surfaces:drift` passes.

- [ ] U8. **Records**

**Goal:** No record describes a skill that is gone.

**Requirements:** R10, R12

**Dependencies:** U6, U7

**Files:**
- Modify: `ARCHITECTURE.md`, `HARNESSES.md` (rows PA-1 to PA-3, the Pi example and the helper section that name the skill), `docs/src/content/docs/getting-started/installation.mdx`
- Modify: `docs/solutions/best-practices/commit-pinned-urls-publish-pr-evidence-images-2026-10-24.md`, `docs/solutions/best-practices/fail-closed-shape-guard-for-user-owned-markdown-edits-2026-10-24.md` (mark superseded)
- Create: a learning under `docs/solutions/` on retiring a skill whose premise a host tool removed
- Modify: the next major's migration guide

**Approach:**
- The `docs/evidence/**` exclusion in the PR skill's narrative range stays. Deleting the skill does not remove evidence commits it already made on other people's branches.
- The migration note says what replaces each removed use: attach through `git-commit-push-pr`; pinned links already written keep working and are no longer re-pinned.
- The commit carries a `BREAKING CHANGE:` footer.

**Test expectation:** none -- records only.

**Verification:**
- Content integrity, surface drift, `docs:verify` and both tiers pass.

---

## System-Wide Impact

- **Interaction graph:** `ce:work`'s shipping workflow loads `git-commit-push-pr`, which after Part 1 loads nothing else for evidence. `pr-attachments` has no caller and is reached only by a user asking to re-pin or clean up.
- **Error propagation:** an upload failure never fails the pull request. It is reported after the pull request outcome.
- **State lifecycle risks:** an upload is permanent the moment `gh` makes it; a non-zero exit can still mean a created pull request and uploaded files.
- **API surface parity:** the same skill text ships to OpenCode, Pi and the Claude Code build. `gh` behaviour is the same on each.
- **Unchanged invariants:** the skill's commit, push, convention detection and description writing are untouched. An existing `## Demo` or `## Screenshots` block is still preserved on rewrite. Pinned links written by the old skill keep serving.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| An agent retries a failed create and opens a second pull request | The retry runs only after a lookup confirms no pull request exists; U5 checks the situation with readers |
| A rewrite drops attachment lines because nothing enforces keeping them | Both paths read the old description before drafting; U5 reruns the two rewrite situations |
| The narrowed `pr-attachments` result passes the 51,200-byte cut | U4 measures it; the notice is one line |
| A private repository's attachment is visible more widely than the pull request | GitHub documents attachments in a public repository as viewable without signing in, and those in a private or internal repository as viewable only by people with access to it. Its anonymized-URL page also warns that anyone given the URL may view the media. What happens when a private repository later becomes public is not documented. The confirmation therefore says anyone with the URL may be able to view the file. A check on one private pull request stays optional; it would show today's behaviour, not a guarantee |
| `gh` changes how it places or matches attachments | The skill relies only on the append at the end of the description, which is the default in every version read |
| Concurrent edits by another person are lost | Declined -- the owner ruled against designing for it; stated in one sentence |
| Duplicate files after a repeated upload | Declined -- no way to delete an upload; stated in the confirmation |
| Some App and Actions tokens fail with a write-access message | Declined -- covered by R4; `cli/cli` #14309 tracks it |
| A file is replaced, or a symlink retargeted, between the confirmation and the upload | Declined -- the owner ruled against designing for unlikely configurations; the confirmation lists the literal paths |

---

## Documentation / Operational Notes

- Part 1's release notes list what the old route promised and this drops.
- Part 2 needs the migration guide entry and the #1777 item.

---

## Sources & References

- Related code: `skills/git-commit-push-pr/SKILL.md`, `skills/pr-attachments/SKILL.md`, `src/lib/removed-names.ts`
- Related past work: `docs/plans/2026-10-22-002-feat-pr-attachments-skill-plan.md`, recorded completed. It built the commit-pinned route on the premise that `gh` could not upload; this plan retires that route now that it can.
- Related PRs/issues: #587, #401, #641, #1777, #1844 (probe)
- External docs: https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli, https://github.blog/changelog/2026-09-01-github-cli-media-in-issues-pull-requests-and-comments/, https://github.com/cli/cli/issues/14309
