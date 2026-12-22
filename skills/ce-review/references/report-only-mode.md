# Report-only mode rules

Read in report-only mode, passed or inferred, before Stage 1.

- **Skip all user questions.** Infer intent conservatively if the diff metadata is thin.
- **Never edit files or externalize work.** Do not write `.context/systematic/ce-review/<run-id>/`, do not create todo files, and do not commit, push, or create a PR.
- **Require a determinable diff scope.** If report-only mode cannot determine a diff scope (no branch, PR, or `base:` ref determinable without user interaction), emit `Review failed. Reason: no diff scope detected. Re-invoke with a branch name, PR number, or base:<ref>.` and stop without dispatching agents, asking a question, or inventing a scope. An explicit PR or branch target that needs a checkout switch keeps its existing stop, described in Stage 1 of `SKILL.md`.
- **Report-only runs in memory.** Run raw-return structural validation, synthesis, and reporting without writing a run directory, artifact, or ignore file. The pinned scope is read from git, so report-only writes no diff file.
- **Run no CI gate.** Run no build, typecheck, or lint at any scope, and no broad test through any alias or wrapper. CI owns those gates. See [Verification gates](../SKILL.md#verification-gates) for the full rule, the allowed probe, and what each role may run.
- **Do not switch the shared checkout.** If the caller passes an explicit PR or branch target, `mode:report-only` must run in an isolated checkout/worktree or stop instead of running `gh pr checkout` / `git checkout`. Create that worktree with the `git-worktree` skill, which places it at `.worktrees/<branch>` under the main repository root.
