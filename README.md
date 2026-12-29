# Arkiri

面向阅读的 Astro 个人博客，以及仅在本地开发时启用的写作工作台。

[中文](README.md) · [English](README.en.md)

[![Build and Check](https://github.com/Carlorine/Arkiri/actions/workflows/build.yml/badge.svg)](https://github.com/Carlorine/Arkiri/actions/workflows/build.yml)
[![Code quality](https://github.com/Carlorine/Arkiri/actions/workflows/biome.yml/badge.svg)](https://github.com/Carlorine/Arkiri/actions/workflows/biome.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

演示站点：[https://arkiri.pages.dev/](https://arkiri.pages.dev/)

![浅色首页](docs/assets/home-light.png)

![深色文章页](docs/assets/post-dark.png)

![本地写作工作台 /_studio](docs/assets/studio.png)

- 界面风格、字体、布局和样式维护约定见 [UI 文档](docs/UI.md)。
- 完整安装、配置、写作与发布流程见 [Arkiri 使用与写作指南](src/content/posts/guide/index.md)。
- Markdown、代码块、公式、媒体与语法边界样例见 [内容与格式全览](src/content/posts/content-format-guide/index.md)。
- 仓库文档导航见 [docs/README.md](docs/README.md)。

## 功能

- **阅读布局与主题**：顶部导航，宽屏主栏与右侧目录/小组件，窄屏单栏；默认浅色与深色两态手动切换；文章页目录吸顶。
- **中英界面切换**：界面文案在构建时双语渲染，切换只改 `<html data-ui-lang>`，不重新加载、不复制路由；文章正文不翻译。
- **换页动效**：单页跳转（Swup）只在新内容出现时播一次快门动画。
- **四类内容集合**（统一由 `src/content/schema.ts` 定义）：`posts`（文章，支持 Page Bundle `<slug>/index.md` 与 `pin` 置顶）、`notes`（笔记，含列表与独立详情页 `/notes/<slug>/`）、`projects`（项目）与 `links`（友链）。
- **静态聚合与页面**：`/blog/`、`/archive/`、独立静态标签页 `/tags/<tag>/`、分类页 `/categories/<category>/`（含 `/categories/uncategorized/`）、`/about/` 与自定义 `404` 页面。
- **搜索、SEO 与订阅**：Pagefind 全文检索（`/search/`）、`canonical` 与 `og:image` / `twitter:image` 元数据、正文渲染 RSS（`/rss.xml`）、sitemap（`/sitemap-index.xml`）与 `robots.txt`。
- **可选评论配置**：在 `src/config.ts` 导出 `commentsConfig`，默认 `{ enable: false }`（关闭时不输出节点与脚本），可按需切换为 Giscus 或 Waline。
- **本地写作工作台 `@arkiri/studio`**：仅在 `pnpm dev` 时挂载于 `/_studio`（不进入生产构建 `dist/`），支持四集合管理、`Source` / `Live` 双视图、交互式 GFM 表格、`/` 斜杠命令、`sharp` 自动压缩转 WebP 以及免保存的实时预览 `<iframe>`。

## 架构

`@arkiri/studio` 作为 Astro Integration 只在开发命令中挂载。生产构建跳过该集成，静态产物只包含博客前台。

```mermaid
flowchart LR
    Dev["pnpm dev"] --> Server["Astro 开发服务器"]
    Server --> Site["博客前台路由"]
    Server --> Studio["/_studio 与 /_studio/api"]
    Site --> Content["src/content 与媒体文件"]
    Studio --> Content
    Build["pnpm build"] --> Dist["dist/ 静态产物"]
    Dist -.->|"不包含"| Studio
```

更完整的分包边界、数据流与 API 契约见 [Studio 架构设计](docs/architecture/studio-architecture.md)。

## 环境要求

- Node.js 22 或更高版本（CI 覆盖 22、24、26）
- pnpm 9.14.4（`package.json` 的 `packageManager` 字段；`preinstall` 会通过 `only-allow pnpm` 限制包管理器）

## 开发

```bash
pnpm install             # 安装主站与 @arkiri/studio 依赖
pnpm dev                 # 本地开发（含 /_studio 写作工作台）
pnpm check               # 类型与模板检查（astro check）
pnpm type-check          # tsc --noEmit --isolatedDeclarations
pnpm build               # 构建到 dist/ 并生成 Pagefind 索引
pnpm preview             # 预览构建产物
pnpm new-post my-post/index.md  # 命令行新建文章模板
```

常用配置入口：

- `astro.config.mjs`：`site` 部署域名、`base` 与 `trailingSlash: "always"`。
- `src/config.ts`：站点信息、导航栏、作者资料、许可协议、`toc`、默认 `ogImage`、代码主题与可选 `commentsConfig`。

## 部署

Arkiri 产出纯静态文件，可部署到任意静态托管。以 Cloudflare Pages 为例：

| 设置 | 值 |
| :--- | :--- |
| 构建命令 | `pnpm install --frozen-lockfile && pnpm build` |
| 输出目录 | `dist` |
| Node.js | 22 或更高 |
| 包管理器 | pnpm 9.14.4 |

部署前把 `astro.config.mjs` 中的 `site` 改成实际域名。`pnpm build` 会执行 `astro build && pagefind --site dist`；只运行 `astro build` 时，`/search/` 会缺少最新索引。生产构建不会把 `/_studio` 写入 `dist/`。

## 项目结构

```text
docs/
  README.md              文档导航
  UI.md                  UI 风格、字体与样式维护约定
  architecture/          Studio 架构设计文档
  specs/                 Studio 一期功能规格说明
  assets/                README 实机截图
packages/
  studio/                @arkiri/studio 本地写作工作台（dev-only Astro 集成）
scripts/
  new-post.js            命令行新建文章脚本（src/content/posts/）
src/
  components/            界面组件（ef/ 首页展示、widget/ 侧栏与设置、misc/ 通用与评论）
  content/               四集合 Markdown 内容与 spec/about.md；schema.ts 为唯一字段源
  layouts/               Layout.astro（全局外壳与 SEO）与 MainGridLayout.astro（主栏与页边栅格）
  pages/                 首页分页、blog、archive、posts/、notes/、tags/、categories/、
                         projects、links、about、search、404、rss.xml、robots.txt
  plugins/               remark / rehype 与 Expressive Code 自定义插件
  styles/                endfield.css、endfield-project.css、fonts-harmonyos.css、
                         markdown.css 与过渡样式等
public/
  fonts/                 HarmonyOS Sans 分片字体及授权文件
  contours/              背景等高线 SVG
  media/                 静态音视频与指南示例资源
```

## 文档

- [文档导航](docs/README.md)
- [更新日志](CHANGELOG.md)
- [安全策略](SECURITY.md)
- [贡献指南](CONTRIBUTING.md)

## 致谢与许可

- 本项目基于 [Fuwari](https://github.com/saicaca/fuwari)（MIT）开发，沿用其博客基础能力，并重做了界面与交互。原作者版权与许可声明保留在仓库的 `LICENSE` 中。
- 早期界面设计与基础样式参考 [endfield-ui skill](https://github.com/hhikr/endfield-ui-skill)，后续按本项目的 [UI 约定](docs/UI.md)独立维护。
- 字体：Outfit（OFL，许可证随 Fontsource 包提供）、HarmonyOS Sans（Huawei Device Co., Ltd.，见 `public/fonts/harmonyos-sc/LICENSE.txt`）。
- **代码**采用 [MIT](LICENSE) 协议，并保留原作者 `saicaca` 的版权声明。
- **示例与站点文章内容**的许可见 `src/config.ts` 中的 `licenseConfig`，默认是 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)。部署自己的站点时，请按实际内容改写该配置。
