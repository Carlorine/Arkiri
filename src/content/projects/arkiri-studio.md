---
title: "@arkiri/studio"
published: 2026-04-10
draft: false
description: Local dev-only Markdown authoring workbench with Source/Live dual views, interactive GFM tables, slash commands, sharp WebP pipeline, and real Astro iframe preview.
image: ""
repo: "https://github.com/Carlorine/Arkiri"
demo: ""
status: active
featured: false
tags: [CodeMirror 6, Sharp, pnpm Workspace, Astro Integration]
---

Maintained as an isolated workspace package under `packages/studio` and mounted at `/_studio` only during `astro dev` (never emitted to `dist/`). It pairs a CodeMirror 6 editor—supporting `Source`/`Live` dual views, an in-place interactive GFM table editor, and `/` slash commands—with a `sharp` WebP media pipeline and an unsaved, in-memory Astro iframe live preview (desktop/mobile widths and light/dark theme sync).
