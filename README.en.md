# Arkiri

A reading-first Astro personal blog, plus a writing workbench that mounts only during local development.

[中文](README.md) · [English](README.en.md)

[![Build and Check](https://github.com/Carlorine/Arkiri/actions/workflows/build.yml/badge.svg)](https://github.com/Carlorine/Arkiri/actions/workflows/build.yml)
[![Code quality](https://github.com/Carlorine/Arkiri/actions/workflows/biome.yml/badge.svg)](https://github.com/Carlorine/Arkiri/actions/workflows/biome.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Live demo: [https://arkiri.pages.dev/](https://arkiri.pages.dev/)

![Light homepage](docs/assets/home-light.png)

![Dark article page](docs/assets/post-dark.png)

![Local writing workbench at /_studio](docs/assets/studio.png)

- Visual language, type, layout, and stylesheet conventions: [UI notes](docs/UI.md).
- Install, configure, write, and publish: [Arkiri usage and writing guide](src/content/posts/guide/index.md) (Chinese).
- Markdown, code, math, media, and syntax boundaries: [content and format overview](src/content/posts/content-format-guide/index.md) (Chinese).
- Documentation index: [docs/README.md](docs/README.md).

## Features

- **Reading layout and theme**: top navigation; wide screens keep a main column plus a right-hand table of contents and widgets; narrow screens collapse to one column. Light and dark themes are switched manually, and the article TOC stays sticky.
- **Chinese / English UI**: interface strings are rendered in both languages at build time. Switching only changes `<html data-ui-lang>`; it does not reload the page or duplicate routes. Post bodies are not translated.
- **Page transitions**: client-side navigation (Swup) plays a single shutter animation when the new content appears.
- **Four content collections**, defined once in `src/content/schema.ts`: `posts` (Page Bundles as `<slug>/index.md`, plus `pin`), `notes` (list page and detail routes at `/notes/<slug>/`), `projects`, and `links`.
- **Static indexes and pages**: `/blog/`, `/archive/`, tag pages at `/tags/<tag>/`, category pages at `/categories/<category>/` (including `/categories/uncategorized/`), `/about/`, and a custom `404`.
- **Search, SEO, and feeds**: Pagefind full-text search (`/search/`), `canonical` plus `og:image` / `twitter:image` metadata, rendered RSS (`/rss.xml`), sitemap (`/sitemap-index.xml`), and `robots.txt`.
- **Optional comments**: `commentsConfig` in `src/config.ts` defaults to `{ enable: false }` and emits neither markup nor scripts when disabled. Switch to Giscus or Waline when needed.
- **Local writing workbench `@arkiri/studio`**: mounted at `/_studio` only during `pnpm dev` (never emitted into production `dist/`). It manages all four collections, `Source` / `Live` views, interactive GFM tables, `/` slash commands, `sharp` compression to WebP, and an unsaved live-preview `<iframe>`.

## Architecture

`@arkiri/studio` is an Astro integration that mounts only for the development command. Production builds skip the integration, so the static output contains the reading site alone.

```mermaid
flowchart LR
    Dev["pnpm dev"] --> Server["Astro dev server"]
    Server --> Site["Public site routes"]
    Server --> Studio["/_studio and /_studio/api"]
    Site --> Content["src/content and media files"]
    Studio --> Content
    Build["pnpm build"] --> Dist["dist/ static output"]
    Dist -.->|"excludes"| Studio
```

Package boundaries, data flow, and the development API are documented in the [Studio architecture notes](docs/architecture/studio-architecture.md).

## Requirements

- Node.js 22 or later (CI covers 22, 24, and 26)
- pnpm 9.14.4 (`packageManager` in `package.json`; `preinstall` enforces pnpm through `only-allow pnpm`)

## Development

```bash
pnpm install             # install the site and @arkiri/studio workspace packages
pnpm dev                 # local development, including the /_studio workbench
pnpm check               # template and type checks (astro check)
pnpm type-check          # tsc --noEmit --isolatedDeclarations
pnpm build               # build to dist/ and generate the Pagefind index
pnpm preview             # preview the production build
pnpm new-post my-post/index.md  # scaffold a post from the command line
```

Primary configuration files:

- `astro.config.mjs`: deployed `site` URL, `base`, and `trailingSlash: "always"`.
- `src/config.ts`: site metadata, navigation, profile, license, `toc`, default `ogImage`, code themes, and optional `commentsConfig`.

## Deployment

Arkiri emits a static site and can be hosted anywhere that serves files. On Cloudflare Pages:

| Setting | Value |
| :--- | :--- |
| Build command | `pnpm install --frozen-lockfile && pnpm build` |
| Output directory | `dist` |
| Node.js | 22 or later |
| Package manager | pnpm 9.14.4 |

Set `site` in `astro.config.mjs` to the real domain before deploying. `pnpm build` runs `astro build && pagefind --site dist`; running `astro build` alone leaves `/search/` without a fresh index. Production builds do not write `/_studio` into `dist/`.

## Project layout

```text
docs/
  README.md              documentation index
  UI.md                  UI language, type, and stylesheet conventions
  architecture/          Studio architecture notes
  specs/                 Studio MVP specification
  assets/                README screenshots from a running site
packages/
  studio/                @arkiri/studio local workbench (dev-only Astro integration)
scripts/
  new-post.js            command-line post scaffold (src/content/posts/)
src/
  components/            UI components (ef/ homepage, widget/ sidebar and settings, misc/ shared and comments)
  content/               four Markdown collections plus spec/about.md; schema.ts is the field source of truth
  layouts/               Layout.astro (shell and SEO) and MainGridLayout.astro (main column and margin grid)
  pages/                 paginated home, blog, archive, posts/, notes/, tags/, categories/,
                         projects, links, about, search, 404, rss.xml, robots.txt
  plugins/               remark / rehype and custom Expressive Code plugins
  styles/                endfield.css, endfield-project.css, fonts-harmonyos.css,
                         markdown.css, and transition styles
public/
  fonts/                 HarmonyOS Sans subset fonts and license
  contours/              background contour SVGs
  media/                 static audio, video, and guide assets
```

## Documentation

- [Documentation index](docs/README.md)
- [Changelog](CHANGELOG.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Credits and license

- Built on [Fuwari](https://github.com/saicaca/fuwari) (MIT). Arkiri keeps the original blog foundations and rebuilds the interface and interaction. The original copyright and license notice remain in `LICENSE`.
- Early visual design and base styles referenced the [endfield-ui skill](https://github.com/hhikr/endfield-ui-skill). Later maintenance follows this repository’s [UI notes](docs/UI.md).
- Typefaces: Outfit (OFL, license shipped with the Fontsource package) and HarmonyOS Sans (Huawei Device Co., Ltd., see `public/fonts/harmonyos-sc/LICENSE.txt`).
- **Source code** is licensed under [MIT](LICENSE) and retains the original copyright notice for `saicaca`.
- **Sample and site article content** is licensed through `licenseConfig` in `src/config.ts`. The default is [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Change that setting to match the content you publish.
