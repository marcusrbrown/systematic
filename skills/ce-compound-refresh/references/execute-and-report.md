# Execution and Reporting

Read this file before the first write to or deletion of a document under review, or before reporting a completed review that changed nothing, once per run.

### Keep Flow

No file edit by default. Summarize why the learning remains trustworthy.

### Update Flow

Apply in-place edits only when the solution is still substantively correct.

Examples of valid in-place updates:

- Rename `src/auth/auth-token.ts` reference to `src/auth/session-token.ts`
- Update `module: AuthToken` to `module: SessionToken`
- Fix outdated links to related docs
- Refresh implementation notes after a directory move

Examples that should **not** be in-place updates:

- Fixing a typo with no effect on understanding
- Rewording prose for style alone
- Small cleanup that does not materially improve accuracy or usability
- The old fix is now an anti-pattern
- The system architecture changed enough that the old guidance is misleading
- The troubleshooting path is materially different

Those cases require **Replace**, not Update.

An Update also clears any stale marker on the doc: see Lifecycle Consistency. Preserve legacy values (Core Rule 11).

### Consolidate Flow

The orchestrator handles consolidation directly (no subagent needed — the docs are already read and the merge is a focused edit). Process Consolidate candidates by topic cluster. On a `path:` run, check the canonical doc and every cross-reference update against the scope rule in "Exact path scope" of `SKILL.md` before the first write. In every mode, apply Lifecycle Consistency ("Read-only pointers") before the first write. For each cluster identified in Phase 1.75:

1. **Confirm the canonical doc** — the broader, more current, more accurate doc in the cluster.
2. **Extract unique content** from the subsumed doc(s) — anything the canonical doc does not already cover. This might be specific edge cases, additional prevention rules, or alternative debugging approaches.
3. **Merge unique content** into the canonical doc in a natural location. Do not just append — integrate it where it logically belongs. If the unique content is small (a bullet point, a sentence), inline it. If it is a substantial sub-topic, add it as a clearly labeled section.
4. **Update cross-references** — if any other docs reference the subsumed doc, update those references to point to the canonical doc. Retarget any `superseded_by` pointer to the subsumed doc as described in Lifecycle Consistency.
5. **Delete the subsumed doc**, but only once the safeguards in Lifecycle Consistency ("Retarget before removing") hold. Do not archive it, do not add redirect metadata — just delete the file. Git history preserves it.

If a doc cluster has 3+ overlapping docs, process pairwise: consolidate the two most overlapping docs first, then evaluate whether the merged result should be consolidated with the next doc.

**Structural edits beyond merge:** Consolidate also covers the reverse case. If one doc has grown unwieldy and covers multiple distinct problems that would benefit from separate retrieval, it is valid to recommend splitting it. Only do this when the sub-topics are genuinely independent and a maintainer might search for one without needing the other.

### Replace Flow

Process Replace candidates **one at a time, sequentially**. Each replacement is written by a subagent to protect the main context window. Apply Lifecycle Consistency ("Read-only pointers") before the first write.

The three support files (the frontmatter schema, the category mapping and the section template) are read when Phase 4 of `SKILL.md` says to, before a replacement writer is dispatched.

Do not let replacement subagents invent frontmatter fields, enum values, or section order from memory.

**When evidence is sufficient:**

1. Spawn a single subagent to write the replacement learning. Pass it:
   - The old learning's full content
   - A summary of the investigation evidence (what changed, what the current code does, why the old guidance is misleading)
   - The target path. File the new learning in the directory that the category mapping in `references/yaml-schema.md` gives for its `problem_type`, not simply the old learning's directory. Create that directory on first use (`mkdir -p`).
   - The relevant contents of the three support files that Phase 4 of `SKILL.md` lists
2. The subagent writes the new learning using the support files as the source of truth, and uses only the offered `values` for enum fields, never a `legacy_values` entry: `references/schema.yaml` for frontmatter fields and enum values, `references/yaml-schema.md` for category mapping, and `assets/resolution-template.md` for section order. It should use dedicated file search and read tools if it needs additional context beyond what was passed.
3. After the subagent's final report arrives, the orchestrator retargets any `superseded_by` pointer to the old learning at the new one, then deletes the old learning file, subject to the safeguards in Lifecycle Consistency ("Retarget before removing"). Do not write a `supersedes` field or any other back-pointer into the new learning — the git history and commit message record the replacement.

**When evidence is insufficient:**

1. Mark the learning as stale in place (subject to the stale guard in Lifecycle Consistency):
   - Add to frontmatter: `status: stale`, `stale_reason: [what you found]`, `stale_date: YYYY-MM-DD`
2. Report what evidence was found and what is missing
3. Recommend the user run `systematic:ce-compound` after their next encounter with that area

### Delete Flow

Delete only when a learning is clearly obsolete, redundant (with no unique content to merge), or its problem domain is gone. Do not delete a document just because it is old — age alone is not a signal.

Before deleting, apply the Delete cascade in Lifecycle Consistency.

## Output Format

**The full report MUST be printed as markdown output.** Do not summarize findings internally and then output a one-liner. The report is the deliverable — print every section in full, formatted as readable markdown with headers, tables, and bullet points.

Output the following report:

```text
Compound Refresh Summary
========================
Scanned: N learnings

Kept: X
Updated: Y
Consolidated: C
Replaced: Z
Deleted: W
Skipped: V
Marked stale: S
```

Then for EVERY file processed, list:
- The file path
- The classification (Keep/Update/Consolidate/Replace/Delete/Stale)
- What evidence was found -- tag any memory-sourced findings with "(auto memory [claude])" to distinguish them from codebase-sourced evidence
- What action was taken (or recommended)
- For Consolidate: which doc was canonical, what unique content was merged, what was deleted
- For Consolidate and Replace: any docs whose `superseded_by` was retargeted to the surviving doc
- For Delete: any superseded docs deleted with it
- For a superseded doc skipped by the stale guard: its path, listed as superseded and left unchanged

For **Keep** outcomes that edited no file, list them under a reviewed-without-edits section so the result is visible without creating git churn. A Keep that removed a stale marker is listed as a change.

In both modes, list every action that was not carried out under **Recommended**: a failed write, a deferred Delete, or an action that a read-only pointer or the `path:` scope rule did not let start.

The report also carries what the Discoverability Check produced:
- A recommendation that was not applied because the check only recommends: a `Discoverability recommendation` line of its own, not an entry under **Recommended**, with the proposed text and where it would go
- A consented instruction-file edit: the path and what was added, stated as made and not yet committed, and as left unstaged when Phase 5 of `SKILL.md` will not run

### Autofix mode report

In autofix mode, the report is the primary deliverable — there is no user present to ask follow-up questions, so the report must be self-contained and complete. **Print the full report. Do not abbreviate, summarize, or skip sections.**

Split actions into two sections:

**Applied** (writes that succeeded):
- For each **Updated** file: the file path, what references were fixed, and why
- For each **Consolidated** cluster: the canonical doc, what unique content was merged from each subsumed doc, and the subsumed docs that were deleted
- For each **Replaced** file: what the old learning recommended vs what the current code does, and the path to the new successor
- For each **Deleted** file: the file path, why it was removed (problem domain gone, fully redundant, etc.), and the superseded docs deleted with it
- For each **Marked stale** file: the file path, what evidence was found, and why it was ambiguous

**Recommended** (actions that were not carried out — e.g., permission denied):
- Same detail as above, but framed as recommendations for a human to apply
- Include enough context that the user can apply the change manually or re-run the skill interactively

If every action is carried out, no action is listed under Recommended. If no writes succeed (e.g., read-only invocation), all actions appear under Recommended — the report becomes a maintenance plan.

**Legacy cleanup** (if `docs/solutions/_archived/` exists):
- List archived files found and recommend disposition: restore (if still relevant), delete (if truly obsolete), or consolidate (if overlapping with active docs)

**Commit** (what Phase 5 of `SKILL.md` produced or decided):
- The branch name and the commit, the PR link or why there is none, and any failure
- When Phase 5 did not run, why: the run is stopped, or no document under `docs/solutions/` changed
