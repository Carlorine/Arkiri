# Changelog

All notable changes to Arkiri are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The project has not published a numbered GitHub release yet; the first milestone below describes the capabilities currently on `check_project_progress` (including [PR #8](https://github.com/Carlorine/Arkiri/pull/8)).

## [Unreleased]

### Added

- Bilingual repository READMEs (`README.md` and `README.en.md`) with language switching, CI and MIT badges, a Studio architecture diagram, environment requirements, Cloudflare Pages deployment notes, and live screenshots in `docs/assets/`.
- Documentation index at `docs/README.md`, plus this changelog and `SECURITY.md`.

### Fixed

- Cleared the remaining `pnpm type-check` (`tsc --noEmit --isolatedDeclarations`) errors in `src/constants/constants.ts`, `src/content/config.ts`, Expressive Code plugins, and `src/utils/setting-utils.ts`.
- Removed unused declarations reported by `astro check` in `PostCard.astro`, `Layout.astro`, the homepage, the post page, and the language-badge plugin.

## First milestone — current capabilities

This milestone is the reading site plus the local Studio workbench as they exist after PR #8, still awaiting a numbered GitHub release.

### Added

- Reading-first Astro 5 + Svelte 5 blog with light/dark themes, bilingual UI switching, Swup page transitions, Pagefind search, and a custom 404 page.
- Four Markdown collections (`posts`, `notes`, `projects`, `links`) defined in `src/content/schema.ts`, including post pinning, static tag pages `/tags/<tag>/`, category pages `/categories/<category>/` (including uncategorized), and note detail pages `/notes/<slug>/`.
- SEO metadata (`canonical`, Open Graph, Twitter cards), rendered RSS, sitemap, and `robots.txt`.
- Optional Giscus or Waline comments through `commentsConfig` in `src/config.ts`, disabled by default.
- `@arkiri/studio`, a pnpm workspace package mounted at `/_studio` only during `pnpm dev`. It provides collection management, Source/Live editing, interactive GFM tables, slash commands, `sharp` WebP conversion, and unsaved iframe preview. Production `dist/` does not include Studio artifacts.
- CSS migration off Stylus (`src/styles/endfield-project.css`, `src/styles/markdown.css`).
- GitHub Actions for Biome (`biome.yml`) and Astro check/build (`build.yml`) on Node.js 22, 24, and 26.
- Rewritten usage guide at `src/content/posts/guide/index.md`.

### Changed

- README refreshed to describe the current commands, configuration entry points, and directory layout.

### Credits

- Derived from [Fuwari](https://github.com/saicaca/fuwari). Code remains MIT-licensed with the original `saicaca` copyright notice.
