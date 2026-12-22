---
title: "GFM tables in `.mdx` pages rendering as raw pipe text: check the built HTML before adding `remark-gfm`"
date: 2026-07-18
last_updated: 2026-12-22
category: ui-bugs
module: docs
problem_type: ui_bug
component: documentation
symptoms:
  - "Hand-authored pipe tables in `.mdx` pages rendered as literal `<p>| Col | Col |` text"
  - "Built HTML contained zero `<table>` elements for authored `.mdx` tables"
  - "Generated `.md` reference pages rendered real tables, masking the bug"
root_cause: missing_include
resolution_type: config_change
severity: medium
tags:
  - mdx
  - remark-gfm
  - starlight
  - astro
  - tables
  - docs-site
---

# GFM tables in `.mdx` pages rendering as raw pipe text

## Problem

Hand-authored GitHub-Flavored-Markdown (GFM) pipe tables in `.mdx` content pages can render as literal pipe text inside a `<p>` element instead of as `<table>` elements. Generated `.md` reference pages can render correctly at the same time, which hides the fault.

The docs site showed this on 2026-07-18 with Astro 6.4.2, Starlight 0.39.2 and `@astrojs/mdx` 5.0.6 (the versions locked at the commit for PR #663). That commit added `remark-gfm` to `markdown.remarkPlugins` and records table counts going from zero to one or more on the affected pages. The record does not show why that stack did not apply GFM to `.mdx`.

The docs site needs no plugin for GFM on its current stack, and `docs/astro.config.mjs` adds none.

## How `.mdx` Gets GFM

- Starlight adds the `@astrojs/mdx` integration itself, unless the Astro config already lists it (`@astrojs/starlight/dist/index.js`).
- `.mdx` inherits the site's `markdown` configuration, including the configured processor.
- GFM is on by default. Only `gfm: false` turns it off, whether set on the processor, on `mdx()` or through the deprecated `markdown.gfm`.
- Astro 7's default Markdown processor is Sätteri.
- `markdown.remarkPlugins`, `markdown.rehypePlugins` and `markdown.remarkRehype` are deprecated in Astro 7. Setting any of them runs the build on the `unified` processor from `@astrojs/markdown-remark` instead of Sätteri. This site sets `markdown.rehypePlugins` for `rehype-mermaid`, so it builds on `unified` and the build log carries the deprecation warning.

## Evidence

Four builds with Astro 7.5.1, Starlight 0.43.3 and `@astrojs/mdx` 8.2.0, each with `astro build --force`. A rehype plugin that does nothing stood in for `rehype-mermaid`. Table counts are for `reference/configuration`, `guides/main-loop`, `guides/v3-migration` and `getting-started/installation`, in that order.

| `markdown` settings | `<table>` elements | `<p>\|` paragraphs |
|---|---|---|
| `remarkPlugins: [remarkGfm]` and the rehype plugin | 3, 1, 2, 1 | 0, 0, 0, 0 |
| The rehype plugin only | 3, 1, 2, 1 | 0, 0, 0, 0 |
| No `markdown` block (Sätteri) | 3, 1, 2, 1 | 0, 0, 0, 0 |
| `gfm: false` and the rehype plugin (control) | 0, 0, 0, 0 | 3, 1, 2, 1 |

The control row shows that the counts detect the fault. With the real config, `rehype-mermaid` included, the built HTML is byte-identical with and without the `remarkGfm` entry.

`remark-gfm` stays in `docs/package.json` because `docs/scripts/generate-release-notes.ts` imports it to parse release notes. That use is separate from the Astro config.

## Prevention

- **Check the built HTML for `<table>` before adding a plugin.** Source that looks correct can still render as raw text. Run `bun run docs:build`, then `grep -o '<table' docs/dist/<page>/index.html | wc -l`. `docs:generate` alone does not parse MDX.
- **Re-check a workaround when the framework's major version moves.** Build once with the workaround and once without it, then compare the built HTML. Add a control that reproduces the fault, so that identical results mean something.

## Related Issues

- `docs/solutions/best-practices/auto-generated-install-commands-mdx-pitfalls-2026-06-06.md`: sibling MDX-pipeline pitfalls (`<name>` in table cells parses as JSX; copy buttons only attach to fenced blocks). Same "verify built HTML, not source" discipline.
- `docs/solutions/build-errors/mdx-heading-anchor-crashes-astro-build-2026-05-22.md`: another Astro/MDX parse-behavior gap.
- `docs/solutions/workflow-issues/verify-installed-artifacts-not-just-build-gates-2026-07-18.md`: "build passed" is not "artifact is correct."
