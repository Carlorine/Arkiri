---
title: Content Collections as Single Source of Truth
published: 2026-04-12
updated: 2026-04-14
draft: false
description: Keeping Astro frontmatter validation and local editor metadata synchronized from one schema definition.
tags: [Astro, Architecture, Studio]
---

Defining collection fields once in `src/content/schema.ts` avoids drift between static build validation and the local `@arkiri/studio` property panel.

- **Build-time safety**: `src/content/config.ts` derives Zod schemas directly from the shared field metadata.
- **Zero lock-in**: Every entry remains plain Markdown with standard YAML frontmatter, so the blog builds cleanly with or without the studio package.
- **Production purity**: Studio routes and APIs only mount during `astro dev` and never appear in `dist/`.
