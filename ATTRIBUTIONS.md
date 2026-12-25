# Attributions

Systematic ships bundled skills and agents adapted from third-party sources. This file records the provenance, license, and pin point for each derivative work in the published package.

## License Conventions

This file is the authoritative attribution surface for every derived file, including agents and sub-files, which carry no `license:` field. The entry-point `SKILL.md` of a derived skill may declare a `license:` field in its YAML frontmatter. The field names the primary upstream license of that skill and holds one value, even when the skill derives from more than one source. For example, `frontend-design` carries `Apache-2.0` from `pbakaus/impeccable`, and its compound-engineering lineage (MIT) is recorded only in that source's section below. A skill vendored from a single upstream, such as `agent-browser`, carries no field and is attributed only here. A missing `license:` field never means that attribution is not required: check the sections below. A file not listed in any section below is not recorded as derived from a third-party source.

The full repository license is in `LICENSE` at the repository root.

## obra/superpowers — MIT

**Source repository:** [`obra/superpowers`](https://github.com/obra/superpowers)
**Pinned commit:** `f2cbfbefebbfef77321e4c9abc9e949826bea9d7` (tag `v5.1.0`)
**License:** MIT
**Copyright:** Copyright (c) 2025 Jesse Vincent
**Cloned at:** `.slim/clonedeps/repos/obra__superpowers/`, recreated on demand from `.slim/clonedeps.json` (gitignored; development inspection only; not shipped)

### Files derived

The following bundled skills are adaptations of the upstream `obra/superpowers` source:

- `skills/test-driven-development/SKILL.md`
- `skills/test-driven-development/references/testing-anti-patterns.md`
- `skills/writing-skills/SKILL.md`
- `skills/writing-skills/references/persuasion-principles.md`
- `skills/writing-skills/references/graphviz-conventions.dot`
- `skills/writing-skills/references/testing-skills-with-subagents.md`
- `skills/writing-skills/references/examples/skill-testing-walkthrough.md` (renamed from upstream's `examples/CLAUDE_MD_TESTING.md`)
- `skills/writing-skills/scripts/render-graphs.js`

The two `SKILL.md` files (`skills/test-driven-development/SKILL.md` and `skills/writing-skills/SKILL.md`) carry `license: MIT` in their frontmatter to make the licensing inheritance explicit at the file level. The reference files, script, and graphviz definition inherit MIT licensing from this attribution file — frontmatter `license:` is a YAML-only convention.

### Adaptation notes

- Adaptation was light: rewrote upstream's `@filename` force-load syntax to repo-local `references/` paths; rewrote `superpowers:<skill-name>` namespace cross-references to bare names (matching Systematic's runtime convention where the `systematic:` prefix is applied at load time); swapped `~/.claude/skills` path mentions to the canonical OpenCode path `~/.agents/skills/`; renamed the `CLAUDE_MD_TESTING.md` worked example to `skill-testing-walkthrough.md` to fit Systematic's descriptive-filename convention.
- `skills/test-driven-development/SKILL.md` diverges from upstream in its test-run examples and wording: the Verify RED and Verify GREEN commands run one test file with the project's own runner instead of `npm test <path>`, and the skill says to run the wider suite once before submitting. The RED-GREEN-REFACTOR discipline is unchanged. Re-apply this when refreshing.
- Per-file copyright comments are deliberately omitted. Frontmatter `license: MIT` plus this attribution file constitute the full attribution surface.
- These files are load-bearing for `ce:work`, `ce:plan`, and the "Systematic Bundled Skills" section of `writing-skills` itself. Future contributors editing them should preserve the discipline-enforcing prose (e.g., the Iron Law, the rationalization tables, the RED-GREEN-REFACTOR cycle).

### Future refresh discipline

Future upstream refreshes from `obra/superpowers` are explicit human-reviewed events, not automatic syncs. Bumping the pinned commit requires re-running the adaptation pass and re-validating the two-layer originality check for the Anthropic-distilled reference (see below). The pinned commit above is the stable source-of-truth for the currently-shipped versions.

### Upstream MIT license text

The following is the full MIT license text from `obra/superpowers@v5.1.0`, reproduced here in compliance with the MIT license's notice requirements:

```
MIT License

Copyright (c) 2025 Jesse Vincent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## pbakaus/impeccable — Apache 2.0

**Source repository:** [https://github.com/pbakaus/impeccable](https://github.com/pbakaus/impeccable)
**Pinned commit:** `642f03d5a10eb3deb91bd511241e387e23b9aa39`
**License:** Apache 2.0
**Copyright:** Paul Bakaus

### Files derived

- `skills/frontend-design/SKILL.md` — Design Laws section

### Adaptation notes

Verbatim merge of the `## Shared design laws` section. Register-specific qualifiers ("both registers") replaced with register-agnostic phrasing ("every design"). The `{{model}}` placeholder found in the section intro was removed (not substituted). No other `{{placeholder}}` syntax was present in the imported section.

Impeccable itself incorporates Anthropic's frontend-design skill content (CC-BY-4.0). The Apache 2.0 license from Impeccable governs this derived work per its own attribution chain.

### Upstream Apache 2.0 license text

The following is the full Apache License, Version 2.0 text, reproduced here in compliance with the license's notice requirements:

```
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to the Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by the Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding any notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS
```

## vercel-labs/agent-browser — Apache-2.0

**Source repository:** [`vercel-labs/agent-browser`](https://github.com/vercel-labs/agent-browser)
**Pinned version:** `v0.45.1` (npm `agent-browser@0.45.1`)
**License:** Apache-2.0
**Copyright:** Copyright 2025 Vercel Inc.

### Files derived

- `skills/agent-browser/SKILL.md`

### Adaptation notes

Vendored verbatim from the pinned npm package (`node_modules/agent-browser/skills/agent-browser/SKILL.md`) except for one deterministic transform: upstream's `hidden: true` frontmatter line is stripped. Upstream uses `hidden: true` to suppress the skill in its own discovery-install model; Systematic ships it as a visible catalog skill. Content is a thin discovery stub that points agents to the `agent-browser` CLI for runtime instructions (`agent-browser skills get core`). No other modifications are made.

### Refresh discipline

Refresh is **automated** via the pinned `devDependency` + `agent-browser:build` regeneration + `agent-browser:drift` CI gate:

1. Renovate opens a version-bump PR when upstream releases a new `agent-browser` version.
2. The `postUpgradeTasks` in `renovate.json5` runs `bun run postupgrade` (which runs `bun run agent-browser:build`), which regenerates `skills/agent-browser/SKILL.md` from the newly pinned version and lands the updated stub in the same PR.
3. The CI `agent-browser:drift` step verifies the committed file matches the pinned package and fails the PR if it does not.

This is fully automated — no human adaptation pass is required, in contrast to `obra/superpowers` which is manually refreshed because its content is hand-adapted on each bump.

### Upstream Apache-2.0 license text

The following is the full Apache License, Version 2.0 text from `agent-browser@0.45.1`, reproduced here in compliance with the license's notice requirements:

```
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

1.  Definitions.

    "License" shall mean the terms and conditions for use, reproduction,
    and distribution as defined by Sections 1 through 9 of this document.

    "Licensor" shall mean the copyright owner or entity authorized by
    the copyright owner that is granting the License.

    "Legal Entity" shall mean the union of the acting entity and all
    other entities that control, are controlled by, or are under common
    control with that entity. For the purposes of this definition,
    "control" means (i) the power, direct or indirect, to cause the
    direction or management of such entity, whether by contract or
    otherwise, or (ii) ownership of fifty percent (50%) or more of the
    outstanding shares, or (iii) beneficial ownership of such entity.

    "You" (or "Your") shall mean an individual or Legal Entity
    exercising permissions granted by this License.

    "Source" form shall mean the preferred form for making modifications,
    including but not limited to software source code, documentation
    source, and configuration files.

    "Object" form shall mean any form resulting from mechanical
    transformation or translation of a Source form, including but
    not limited to compiled object code, generated documentation,
    and conversions to other media types.

    "Work" shall mean the work of authorship, whether in Source or Object
    form, made available under the License, as indicated by a copyright
    notice that is included in or attached to the work (an example is
    provided in the Appendix below).

    "Derivative Works" shall mean any work, whether in Source or Object
    form, that is based on (or derived from) the Work and for which the
    editorial revisions, annotations, elaborations, or other modifications
    represent, as a whole, an original work of authorship. For the purposes
    of this License, Derivative Works shall not include works that remain
    separable from, or merely link (or bind by name) to the interfaces of,
    the Work and Derivative Works thereof.

    "Contribution" shall mean any work of authorship, including the
    original version of the Work and any modifications or additions to
    that Work or Derivative Works thereof, that is intentionally submitted
    to Licensor for inclusion in the Work by the copyright owner or by an
    individual or Legal Entity authorized to submit on behalf of the
    copyright owner. For the purposes of this definition, "submitted"
    means any form of electronic, verbal, or written communication sent to
    the Licensor or its representatives, including but not limited to
    communication on electronic mailing lists, source code control systems,
    and issue tracking systems that are managed by, or on behalf of, the
    Licensor for the purpose of discussing and improving the Work, but
    excluding communication that is conspicuously marked or otherwise
    designated in writing by the copyright owner as "Not a Contribution."

    "Contributor" shall mean Licensor and any individual or Legal Entity
    on behalf of whom a Contribution has been received by Licensor and
    subsequently incorporated within the Work.

2.  Grant of Copyright License. Subject to the terms and conditions of
    this License, each Contributor hereby grants to You a perpetual,
    worldwide, non-exclusive, no-charge, royalty-free, irrevocable
    copyright license to reproduce, prepare Derivative Works of, publicly
    display, publicly perform, sublicense, and distribute the Work and
    such Derivative Works in Source or Object form.

3.  Grant of Patent License. Subject to the terms and conditions of this
    License, each Contributor hereby grants to You a perpetual, worldwide,
    non-exclusive, no-charge, royalty-free, irrevocable (except as stated
    in this section) patent license to make, have made, use, offer to
    sell, sell, import, and otherwise transfer the Work, where such
    license applies only to those patent claims licensable by such
    Contributor that are necessarily infringed by their Contribution(s)
    alone or by combination of their Contribution(s) with the Work to
    which such Contribution(s) was submitted. If You institute patent
    litigation against any entity (including a cross-claim or counterclaim
    in a lawsuit) alleging that the Work or a Contribution incorporated
    within the Work constitutes direct or contributory patent infringement,
    then any patent licenses granted to You under this License for that
    Work shall terminate as of the date such litigation is filed.

4.  Redistribution. You may reproduce and distribute copies of the Work
    or Derivative Works thereof in any medium, with or without
    modifications, and in Source or Object form, provided that You meet
    the following conditions:

    (a) You must give any other recipients of the Work or Derivative Works
    a copy of this License; and

    (b) You must cause any modified files to carry prominent notices
    stating that You changed the files; and

    (c) You must retain, in the Source form of any Derivative Works that
    You distribute, all copyright, patent, trademark, and attribution
    notices from the Source form of the Work, excluding those notices that
    do not pertain to any part of the Derivative Works; and

    (d) If the Work includes a "NOTICE" text file as part of its
    distribution, then any Derivative Works that You distribute must
    include a readable copy of the attribution notices contained within
    such NOTICE file, excluding any notices that do not pertain to any
    part of the Derivative Works, in at least one of the following places:
    within a NOTICE text file distributed as part of the Derivative Works;
    within the Source form or documentation, if provided along with the
    Derivative Works; or, within a display generated by the Derivative
    Works, if and wherever such third-party notices normally appear. The
    contents of the NOTICE file are for informational purposes only and do
    not modify the License. You may add Your own attribution notices
    within Derivative Works that You distribute, alongside or as an
    addendum to the NOTICE text from the Work, provided that such
    additional attribution notices cannot be construed as modifying the
    License.

    You may add Your own copyright statement to Your modifications and may
    provide additional or different license terms and conditions for use,
    reproduction, or distribution of Your modifications, or for any such
    Derivative Works as a whole, provided Your use, reproduction, and
    distribution of the Work otherwise complies with the conditions stated
    in this License.

5.  Submission of Contributions. Unless You explicitly state otherwise,
    any Contribution intentionally submitted for inclusion in the Work by
    You to the Licensor shall be under the terms and conditions of this
    License, without any additional terms or conditions. Notwithstanding
    the above, nothing herein shall supersede or modify the terms of any
    separate license agreement you may have executed with Licensor
    regarding such Contributions.

6.  Trademarks. This License does not grant permission to use the trade
    names, trademarks, service marks, or product names of the Licensor,
    except as required for reasonable and customary use in describing the
    origin of the Work and reproducing the content of the NOTICE file.

7.  Disclaimer of Warranty. Unless required by applicable law or agreed
    to in writing, Licensor provides the Work (and each Contributor
    provides its Contributions) on an "AS IS" BASIS, WITHOUT WARRANTIES
    OR CONDITIONS OF ANY KIND, either express or implied, including,
    without limitation, any warranties or conditions of TITLE,
    NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A PARTICULAR
    PURPOSE. You are solely responsible for determining the
    appropriateness of using or redistributing the Work and assume any
    risks associated with Your exercise of permissions under this License.

8.  Limitation of Liability. In no event and under no legal theory,
    whether in tort (including negligence), contract, or otherwise,
    unless required by applicable law (such as deliberate and grossly
    negligent acts) or agreed to in writing, shall any Contributor be
    liable to You for damages, including any direct, indirect, special,
    incidental, or exemplary, or consequential damages of any character
    arising as a result of this License or out of the use or inability
    to use the Work (including but not limited to damages for loss of
    goodwill, work stoppage, computer failure or malfunction, or all
    other commercial damages or losses), even if such Contributor has
    been advised of the possibility of such damages.

9.  Accepting Warranty or Additional Liability. While redistributing the
    Work or Derivative Works thereof, You may choose to offer, and charge
    a fee for, acceptance of support, warranty, indemnity, or other
    liability obligations and/or rights consistent with this License.
    However, in accepting such obligations, You may act only on Your own
    behalf and on Your sole responsibility, not on behalf of any other
    Contributor, and only if You agree to indemnify, defend, and hold
    each Contributor harmless for any liability incurred by, or claims
    asserted against, such Contributor by reason of your accepting any
    such warranty or additional liability.

END OF TERMS AND CONDITIONS

Copyright 2025 Vercel Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## EveryInc/compound-engineering-plugin — MIT

**Source repository:** [`EveryInc/compound-engineering-plugin`](https://github.com/EveryInc/compound-engineering-plugin)
**Pinned commit:** `59dbaef37607354d103113f05c13b731eecbb690` (upstream `main`, committed 2026-04-17T09:00:37Z)
**Later ports:** `8cc07acb5299db5331c359395738d5fe32df50c5` (2026-04-28T05:17:02Z) for ten reference files added in #319; `debc915c5886a22c049e871304b7f991363e1155` (2026-06-05T05:31:36Z) for six reference files and the phases merged into `ce-brainstorm` and `ce-plan` in #486
**License:** MIT
**Copyright:** Copyright (c) 2025 Kieran Klaassen (`plugins/compound-engineering/LICENSE`); Copyright (c) 2025 Every (`LICENSE` at the repository root)

### Provenance

- Systematic imported compound-engineering content from its first commit (2026-01-23). Bulk syncs ran from February to April 2026 through a converter and a `sync-manifest.json` that recorded an upstream commit for each definition (for example #62, #63 and #261).
- #290 (2026-04-17) ran one last reconciliation sync of 63 definitions, then deleted the sync tooling and the manifest. No upstream SHA was recorded for that sync, so the pinned commit above is reconstructed. It is upstream `main` when #290 began: the PR's first commit is 2026-04-17T16:11:45Z, and the next upstream commit (`12aaad31ebd17686db1a75d1d3575da79d1dad2b`, 2026-04-17T18:40:54Z) is not reflected in the shipped files. Across upstream's commits from 2026-04-01 to 2026-04-19, line-level comparison of the files that changed in that window peaks at this commit. The previous upstream commit, `e7cf0ae9571e260a00db458dd8e2281c37f1ec8b`, differs from it only in files Systematic did not import.
- Five files were deleted upstream before the pinned commit. For these, the SHA below is the one the manifest recorded, and the shipped text matches that upstream version:

| Shipped file | Upstream commit |
|---|---|
| `agents/workflow/bug-reproduction-validator.md` | `f744b797efca368c986e4c8595e09a4f75e57a11` |
| `skills/compound-docs/SKILL.md` | `56b174a0563107b3084d780a1e6ae5a909ebeef3` |
| `skills/deepen-plan/SKILL.md` | `54bea268f2b5b9056607a75dd7ffccab8903ae77` |
| `skills/reproduce-bug/SKILL.md` | `0fdc25a36cabea4ce9e2ae47ff69c1a9a2de8f0b` |
| `skills/slfg/SKILL.md` | `fed9fd68db283c64ec11293f88a8ad7a6373e2fe` |

- The `assets/` and `references/` files of `skills/compound-docs/` were replaced in 2026-10 (#1228) with adapted copies of the `ce-compound` files at the pinned commit.

### Files derived

The list is grouped by directory because it covers 133 files. Every file under a listed skill directory is derived unless a bullet says otherwise.

Agents (36 files):

- `agents/design/`: `design-iterator`
- `agents/document-review/`: `adversarial-document-reviewer`, `coherence-reviewer`, `design-lens-reviewer`, `feasibility-reviewer`, `product-lens-reviewer`, `scope-guardian-reviewer`, `security-lens-reviewer`
- `agents/research/`: `best-practices-researcher`, `framework-docs-researcher`, `git-history-analyzer`, `issue-intelligence-analyst`, `learnings-researcher`, `repo-research-analyst`, `slack-researcher`
- `agents/review/`: `adversarial-reviewer`, `agent-native-reviewer`, `api-contract-reviewer`, `architecture-strategist`, `cli-readiness-reviewer`, `code-simplicity-reviewer`, `correctness-reviewer`, `data-migrations-reviewer`, `deployment-verification-agent`, `kieran-typescript-reviewer`, `maintainability-reviewer`, `pattern-recognition-specialist`, `performance-reviewer`, `previous-comments-reviewer`, `project-standards-reviewer`, `reliability-reviewer`, `security-reviewer`, `testing-reviewer`
- `agents/workflow/`: `bug-reproduction-validator`, `pr-comment-resolver`, `spec-flow-analyzer`

Skills (97 files in 26 directories):

- `skills/agent-native-architecture/` (15 files), `skills/agent-native-audit/`, `skills/ce-brainstorm/` (8), `skills/ce-compound/` (4), `skills/ce-compound-refresh/` (8), `skills/ce-ideate/` (2), `skills/ce-work/` (2), `skills/compound-docs/` (4), `skills/deepen-plan/`, `skills/deploy-docs/`, `skills/document-review/` (5), `skills/frontend-design/`, `skills/git-clean-gone-branches/` (2), `skills/git-commit/`, `skills/git-commit-push-pr/`, `skills/git-worktree/` (2), `skills/lfg/`, `skills/onboarding/` (2), `skills/report-bug-ce/`, `skills/reproduce-bug/`, `skills/resolve-pr-feedback/` (5), `skills/slfg/`, `skills/test-browser/`, `skills/todos/` (2; it merges upstream's `todo-create`, `todo-triage` and `todo-resolve`)
- `skills/ce-plan/`: all files except `references/prior-art-survey-schema.json`, which was written in Systematic
- `skills/ce-review/`: `SKILL.md` and `references/` `ce-agent-dispatch.md`, `diff-scope.md`, `findings-schema.json`, `headless-mode.md`, `headless-output.md`, `persona-catalog.md`, `re-ask.md`, `report-only-mode.md`, `resolve-base.sh`, `review-output-template.md`, `scope-branch.md`, `scope-pr.md` and `subagent-template.md`. The other files in the directory were written in Systematic.

Five of these files were imported from upstream and have since been largely rewritten here: `agents/research/learnings-researcher.md`, `skills/git-worktree/SKILL.md`, `skills/git-worktree/scripts/worktree-manager.sh`, `skills/ce-review/references/findings-schema.json` and `skills/ce-brainstorm/references/visual-communication.md` (modelled on the `ce-plan` file of the same name). They are listed because their lineage is upstream, not because much upstream text remains.

`skills/frontend-design/SKILL.md` also carries Apache 2.0 material from `pbakaus/impeccable` (see above).

### Adaptation notes

- The sync converter and a batch pass rewrote upstream's harness-specific text: `compound-engineering:<category>:<name>` agent references became `systematic:<category>:<name>`, `.compound-engineering/` and `.context/compound-engineering/` paths became Systematic paths, `plugins/compound-engineering/` path examples and `ai:compound-engineering` identity strings were rewritten, `Claude Code` became `OpenCode` (later harness-neutral wording), `CLAUDE.md` became `AGENTS.md`, `.claude/` became `.opencode/`, `${CLAUDE_PLUGIN_ROOT}` paths became relative paths, and tool names such as `AskUserQuestion` and `TaskCreate` were mapped to harness equivalents.
- Model fields were removed from every bundled agent (#336), so the agents are model-free. Frontmatter was otherwise mapped to the fields Systematic's loader reads.
- Systematic did not follow upstream's 2026-04-18 rename to a `ce-` prefix (#503). Some names differ from upstream's current ones, for example `document-review` (`ce-doc-review`), `git-commit` (`ce-commit`), `git-commit-push-pr` (`ce-commit-push-pr`), `git-clean-gone-branches` (`ce-clean-gone-branches`), `git-worktree` (`ce-worktree`) and `report-bug-ce` (`ce-report-bug`).
- The `.mjs` scripts under `skills/` are formatted by Biome (single quotes, no semicolons), so they differ from upstream line by line while keeping the same logic. A CodeQL fix in #261 also changed some regexes in `skills/onboarding/scripts/inventory.mjs`.
- The files have been edited in Systematic, not re-synced, since #290. Measured by line overlap with the version shipped at #290, 68 of the 95 derived files that existed then still match at least 90% of their lines, and 21 more match 50% to 90%. Six fall below 50%: `skills/ce-compound-refresh/SKILL.md`, `skills/ce-review/SKILL.md`, `skills/ce-review/references/persona-catalog.md`, `skills/document-review/references/review-output-template.md`, and two `skills/compound-docs/` files that were replaced with the `ce-compound` versions. The five largely rewritten files above are counted separately. The other 33 derived files were added after #290 (in #319, #486 and later).
- Per-file copyright comments are not used. The 24 entry-point `SKILL.md` files of derived skills carry `license: MIT` in their frontmatter: every skill listed above except `skills/frontend-design/` (`Apache-2.0`, from `pbakaus/impeccable`) and `skills/git-worktree/` (lineage only). Agents and sub-files carry no field, so this section is their attribution surface.

### Future refresh discipline

Future refreshes from compound-engineering are explicit human-reviewed events, not automatic syncs. No sync tooling remains (it was removed in #290). To refresh, diff the pinned commit above against the new upstream commit and apply that diff onto Systematic's copy. Do not copy upstream files over Systematic's. Record the new pinned commit here.

### Upstream MIT license text

The following are the full MIT license texts from `EveryInc/compound-engineering-plugin@59dbaef37607354d103113f05c13b731eecbb690`, reproduced here in compliance with the license's notice requirements. The two files are identical except for the copyright holder on the third line. Neither file changed in upstream between 2026-01-23 and the pinned commit.

`plugins/compound-engineering/LICENSE`, the directory the derived files were copied from:

```
MIT License

Copyright (c) 2025 Kieran Klaassen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

`LICENSE`, at the upstream repository root:

```
MIT License

Copyright (c) 2025 Every

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## microsoft/FreeHand — MIT

**Source repository:** [`microsoft/FreeHand`](https://github.com/microsoft/FreeHand)
**Pinned commit:** `50ffa8842478ff61982d1b2b543fe8486412566c` (tag `v0.1.5`)
**License:** MIT
**Copyright:** Copyright (c) Microsoft Corporation.

### Files derived

- `agents/workflow/sketcher.md`: the body is adapted from `src/freehand/prompt.md` and from the interactive-session note (`INTERACTIVE_NOTE`) in `src/freehand/session.py`.
- `src/lib/sketcher.ts`: the shape of the `<skills>` block follows the one in `session.context_block()` in `src/freehand/session.py`.
- `src/lib/sketcher-meter.ts`: the meter line follows the format of `status_line()` in `src/freehand/runtime/agent.py`.

### Adaptation notes

- Prompt: the line `Tool: bash.` became a placeholder that Systematic fills with the tool line of the `sketcher.tools` setting (`Tool: shell.`, `Tool: execute.` or `Tools: shell and execute.`). The paragraph about the editable transcript file and image parts was removed, because Systematic does not keep a model-editable transcript. The remaining paragraphs are unchanged. The interactive-session note is added as the last paragraph.
- Skills block: the entry format `- name: description (path)` and the opening of the explanatory sentence are kept. The sentence now says to read a file "with the shell". Descriptions are collapsed to one line and cut at 500 characters. Entries are sorted by name. FreeHand's project-instruction and MCP parts of the context block are not carried over.
- Meter line: the text layout is the same. The code is rewritten in TypeScript and reads stored OpenCode step data. The context window part, the cost part and the elapsed part are left out when unknown. The line is inserted into each request and is not stored.
- Per-file copyright comments are not used. This file is the attribution surface for the derived files above.

### Future refresh discipline

A refresh from FreeHand is an explicit human-reviewed event, not an automatic sync. Diff the pinned commit above against the new upstream commit and apply that diff onto Systematic's files. Do not copy upstream files over Systematic's. Record the new pinned commit here.

### Upstream MIT license text

The following is the full MIT license text from `microsoft/FreeHand@v0.1.5`, reproduced here in compliance with the license's notice requirements:

```
MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Anthropic — CC-BY-4.0

**Source page:** [Skill authoring best practices](https://docs.claude.com/en/docs/agents-and-tools/agent-skills/best-practices)
**License:** [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) (Creative Commons Attribution 4.0 International). The distilled file is a **modified derivative work** of Anthropic's source under the CC-BY-4.0 grant — reorganized by Systematic-relevant authoring tasks (per the Distillation Outline below) rather than mirroring the upstream document structure.
**Publisher:** Anthropic
**Retrieved:** 2026-05-17

### File derived

- `skills/writing-skills/references/anthropic-best-practices-distilled.md`

This file is a distillation of Anthropic's published Skills authoring guidance. CC-BY-4.0 permits derivative works with attribution; this file's first paragraph carries the attribution line and source URL.

### Distillation Outline

The distilled file is organized around 6 Systematic-relevant authoring tasks rather than mirroring upstream's section structure. This ordering and category list is the authoritative outline for any future re-distillation pass:

1. **Triggering Skills Through Precise Descriptions** — when to use this skill / when not / triggering language patterns. Source signal: upstream's "Writing effective descriptions" section.
2. **Organizing Content for Progressive Disclosure** — when to inline content vs split into `references/`, how to keep SKILL.md scannable, naming conventions. Source signal: upstream's "Progressive disclosure patterns" and "Avoid deeply nested references" sections.
3. **Writing Concise Prose** — what to cut, what to keep, how to balance detail vs. agent context budget. Source signal: upstream's "Concise is key" + "Core principles" sections.
4. **Matching Skill Rigidity to Task Variance** — when skills are prescriptive vs flexible, how to match skill rigidity to task variance. Source signal: upstream's "Set appropriate degrees of freedom" section.
5. **Testing Skills Through Evaluation** — how to test that a skill changes agent behavior, evaluation patterns, falsifiable success criteria. Source signal: upstream's evaluation-related content (scattered, not in one named section).
6. **Common Content Patterns and Naming** — naming conventions, file structure conventions, when to use code examples vs prose. Source signal: upstream's "Naming conventions" + "Skill structure" sections.

**Wholesale drops** (not included in the distillation): model-specific testing matrix; advanced executable-code patterns (PDF processing, BigQuery, DOCX); MCP-tool-specific references; package dependency guidance; runtime environment guidance; YAML technical reference notes; Anthropic compliance / checklist sections; marketing-card / cross-link footers.

**Acceptance bar applied at distillation time:**

- Size in 3500–6000 bytes.
- CC-BY-4.0 attribution + `docs.claude.com` link in first 3 lines.
- Zero 1:1 heading matches with upstream.
- Heading sequence does not map 1:1 to upstream order.
- No paragraph contains a >120-character contiguous substring shared with upstream.
- At least 2 Systematic-specific organizing categories introduced (4 confirmed: triggering, freedom, evaluation, patterns).
- At least 3 upstream topic areas dropped wholesale (8 confirmed; see drops above).

If Anthropic's source page is restructured or relocated after this attribution date, the retrieval date above plus the page title triangulate the canonical replacement.
