---
title: Arkiri 使用与写作指南
published: 2026-04-01
updated: 2026-12-29
description: 从环境准备、核心配置、四类内容集合，到使用 @arkiri/studio 或命令行写作、排版与构建发布的完整流程。
image: "./cover.jpeg"
tags: [Arkiri, 教程, 写作]
category: Guides
pin: false
draft: false
lang: zh_CN
---

这篇指南说明如何在本地运行、配置 Arkiri，并完成从新建内容到构建发布的完整流程。如果你只需要查找 Markdown、代码块、公式、媒体或提示块的写法与边界，可以直接参阅[内容与格式全览](/posts/content-format-guide/)。

## 环境准备与常用命令

仓库使用 `pnpm` 管理依赖与工作区子包（`package.json` 指定 `pnpm@9.14.4`，`preinstall` 钩子会通过 `only-allow pnpm` 限制包管理器）。在项目根目录执行：

```bash title="常用命令"
pnpm install    # 安装主站与 @arkiri/studio 工作区依赖
pnpm dev        # 启动本地开发服务器（同时挂载仅开发环境的 /_studio）
pnpm check      # 运行 astro check 检查模板与类型
pnpm build      # 构建静态产物到 dist/ 并生成 Pagefind 全文搜索索引
pnpm preview    # 本地预览 dist/ 构建结果
```

开发和提交前还可以按需使用以下命令：

| 命令 | 作用 |
| :--- | :--- |
| `pnpm start` | 等同于 `pnpm dev` |
| `pnpm type-check` | 运行 `tsc --noEmit --isolatedDeclarations` |
| `pnpm lint` | 使用 Biome 检查并修复 `./src`、`./packages/studio/src`、`./tests/studio.browser.mjs` |
| `pnpm format` | 使用 Biome 格式化上述范围的文件 |
| `pnpm new-post <filename>` | 通过 `scripts/new-post.js` 在 `src/content/posts/` 创建文章模板 |
| `pnpm test:studio` | 运行 `tests/studio.browser.mjs` 工作台回归脚本 |

> [!NOTE]
> `pnpm build` 会执行 `astro build && pagefind --site dist`。如果只运行 `astro build`，站内 `/search/` 页面将缺少最新的 Pagefind 搜索索引。

## 核心配置

站点的构建与运行配置集中在两个文件中：`astro.config.mjs` 与 `src/config.ts`。

### 部署域名与路由（`astro.config.mjs`）

部署前首先修改 `site`，它会用于生成页面 `canonical` URL、`og:image` 绝对地址、RSS、sitemap 以及 `robots.txt`：

```js title="astro.config.mjs"
export default defineConfig({
	site: "https://arkiri.pages.dev/",
	base: "/",
	trailingSlash: "always",
	// ...
});
```

仓库启用了 `trailingSlash: "always"`，编写站内链接时请保留末尾斜杠（例如 `/posts/content-format-guide/`、`/notes/`、`/about/`）。

### 站点、导航与功能开关（`src/config.ts`）

| 导出对象 | 主要字段与作用 |
| :--- | :--- |
| `siteConfig` | 站点 `title`、`subtitle`、默认语言 `lang`、可选横幅 `banner`、文章目录 `toc`（`enable` 与 `depth: 1 \| 2 \| 3`）、`favicon` 以及默认分享图 `ogImage` |
| `navBarConfig` | 顶部导航 `links`（默认包含 `Blog` `/blog/`、`Notes` `/notes/`、`Projects` `/projects/`、`Links` `/links/`、`About` `/about/`） |
| `profileConfig` | 侧栏作者 `avatar`、`name`、`bio` 与社交 `links` |
| `licenseConfig` | 文章底部的许可协议卡片（`enable`、`name`、`url`） |
| `expressiveCodeConfig` | 代码块浅色/深色主题（默认 `github-light` / `github-dark`） |
| `commentsConfig` | 可选文章评论配置，默认 `{ enable: false }`，关闭时不渲染节点也不注入客户端脚本 |

#### 默认 `ogImage` 与文章封面

`siteConfig.ogImage` 为默认 Open Graph 分享图（留空 `""` 时不输出默认图）。文章设置了 `image` 时会优先用于 `og:image` / `twitter:image`，否则回退到 `siteConfig.ogImage`。图片路径支持三种形式：

1. `http://` 或 `https://` 开头的远程图片地址；
2. `/` 开头的 `public/` 目录静态资源路径（如 `/images/og.png`）；
3. 无前缀的相对路径，相对于当前 Markdown 文件（如 `./cover.jpeg`）。

#### 文章目录（TOC）

目录仅通过 `siteConfig.toc` 全站配置，不支持在文章 frontmatter 中单独填写 `toc` 字段。目录从正文最浅标题层级起算，显示 `depth` 层（文章标题是 H1，正文建议从 `##` 开始）；窄屏下隐藏侧栏目录，标题锚点仍保留。

#### 可选评论（`commentsConfig`）

评论系统默认关闭；需要启用时，在 `src/config.ts` 中将 `commentsConfig` 切换为 `giscus` 或 `waline` 并填入你自己的仓库或服务参数：

```ts title="src/config.ts（配置示例）"
// Giscus 示例
export const commentsConfig: CommentsConfig = {
	enable: true,
	provider: "giscus",
	repo: "owner/repo",
	repoId: "YOUR_REPO_ID",
	category: "Announcements",
	categoryId: "YOUR_CATEGORY_ID",
	mapping: "pathname",
	reactionsEnabled: true,
	inputPosition: "bottom",
};

// Waline 示例
export const commentsConfig: CommentsConfig = {
	enable: true,
	provider: "waline",
	serverURL: "https://your-waline.example.com",
	pageview: false,
	reaction: false,
};
```

> [!TIP]
> 界面文案通过 `UiText` 与 `<html data-ui-lang>` 切换中英文，文章正文不会被自动翻译。关于页正文位于 `src/content/spec/about.md`，可直接编辑 Markdown 更新 `/about/`。

## 内容集合与 Frontmatter 模型

Arkiri 将四个主要板块全部管理为标准 Markdown 文件集合，字段定义集中于 `src/content/schema.ts`，同时驱动 `src/content/config.ts` 的构建校验与 `@arkiri/studio` 的属性表单。

```text title="src/content/ 目录结构"
src/content/
├── config.ts         # 基于 schema.ts 生成 Astro Content Collections
├── schema.ts         # 四集合唯一字段源（posts / notes / projects / links）
├── posts/
│   ├── guide/
│   │   ├── cover.jpeg
│   │   └── index.md  # 推荐：Page Bundle（图文同目录）
│   └── draft.md      # 兼容：单文件文章
├── notes/            # 短记与随笔（支持单文件或 <slug>/index.md）
├── projects/         # 项目卡片与说明
├── links/            # 友链与书签
└── spec/
    └── about.md      # /about/ 页面正文
```

### `posts`（文章）

路由：`/posts/<slug>/`。新建文章推荐使用 Page Bundle 形式 `<slug>/index.md`，方便把封面和配图放在同级目录；也继续兼容单文件 `<slug>.md`。

```yaml title="src/content/posts/my-article/index.md"
---
title: 我的第一篇文章
published: 2026-12-29
updated: 2026-12-29
description: 用一句话概括文章要解决的问题。
image: "./cover.webp"
category: Notes
tags: [Astro, Arkiri]
pin: false
draft: true
lang: zh_CN
---

从这里开始写正文。
```

| 字段 | 类型 | 必填 | 默认值 / 说明 |
| :--- | :--- | :---: | :--- |
| `title` | `string` | 是 | 文章标题（页面一级标题） |
| `published` | `date` | 是 | 发布日期，格式 `YYYY-MM-DD` |
| `updated` | `date` | 否 | 更新日期 |
| `draft` | `boolean` | 否 | Studio 新建默认 `true`；历史文件省略该字段时按 `false` 解析；生产构建排除 `true` |
| `pin` | `boolean` | 否 | 置顶标记，默认 `false`；置顶文章排在普通文章之前，再按发布日期降序 |
| `description` | `string` | 否 | 列表摘要与 SEO 描述，默认 `""` |
| `image` | `string` | 否 | 封面图路径或 URL，默认 `""` |
| `category` | `string` | 否 | 分类名称，默认 `""`（空值归入未分类） |
| `tags` | `string[]` | 否 | 标签数组，默认 `[]` |
| `lang` | `string` | 否 | 正文语言标记（如 `zh_CN`、`en`），默认 `""` |

`prevTitle`、`prevSlug`、`nextTitle`、`nextSlug` 由站点在构建时自动计算，无需手动填写。

### `notes`、`projects` 与 `links`

| 集合 | 目录与路由 | 主要字段（`*` 为必填） |
| :--- | :--- | :--- |
| `notes` | `src/content/notes/`<br>列表 `/notes/`、详情 `/notes/<slug>/` | `title*`、`published*`、`updated`、`draft`、`description`、`tags` |
| `projects` | `src/content/projects/`<br>页面 `/projects/` | `title*`、`published*`、`draft`、`description`、`image`、`repo`、`demo`、`status`（`active` / `wip` / `archived`）、`featured`、`tags` |
| `links` | `src/content/links/`<br>页面 `/links/` | `title*`、`url*`（须为 `http://` 或 `https://`）、`published*`、`draft`（默认 `false`）、`description`、`avatar`、`group`（默认 `"Friends"`） |

### 归档、标签、分类与辅助路由

- `/blog/` 与 `/archive/`：文章列表与筛选视图；
- `/tags/<tag>/`：按标签静态聚合的文章列表页；
- `/categories/<category>/`：按分类静态聚合的文章列表页（未分类文章汇聚于 `/categories/uncategorized/`）；
- `/search/`：基于 Pagefind 的站内全文检索；
- `/rss.xml`、`/sitemap-index.xml`、`/robots.txt` 与 `404`：订阅、站点地图、抓取规则与未找到页面。

## 两种写作方式

无论采用哪种方式，磁盘上的内容始终保持纯 Markdown 与标准 YAML frontmatter。

### 方式一：使用内置工作台 `@arkiri/studio`（推荐）

执行 `pnpm dev` 后，在浏览器打开 `/_studio`。`@arkiri/studio` 是独立的本地开发环境集成，不会出现在 `pnpm build` 生成的 `dist/` 产物中。

- **三栏布局**：左侧管理 `Posts` / `Notes` / `Projects` / `Links` 文档树（搜索、草稿筛选、嵌套子页面、新建、重命名、复制草稿副本、发布/转草稿与删除）；中央是可折叠属性面板和 CodeMirror 6 编辑器；右侧是真实前台样式的 `<iframe>` 预览区（窄屏 `<= 1024px` 时侧栏与预览转为抽屉）。
- **Source / Live 双视图**：通过工具栏分段按钮、`Cmd/Ctrl + Shift + E`，或斜杠命令 `/live`・`/source` 即时切换（偏好持久化在 `localStorage["arkiri-studio-view-mode"]`）。`Source` 保持统一等宽纯源码高亮；`Live` 在光标移出时实时渲染标题、列表、任务复选框、多层引用、五种提示块、代码块、KaTeX 公式、图片与内联格式。
- **交互式 GFM 表格**：在 `Live` 视图下点击表格即可按对齐网格直接编辑，支持 `Tab` / `Shift+Tab` / `Enter` / 方向键导航（末格 `Tab` 自动新增行）、悬浮工具栏增删行列与设置对齐，也可一键 `</>` 切回原始管道源码；写回磁盘仍是标准 Markdown 表格。
- **`/` 斜杠命令与快捷键**：在行首或引用行首输入 `/` 即可按中英文别名插入 `H1`–`H4`、列表、任务、五种提示块（`> [!TYPE]`）、代码块 / `diff` / 折叠代码 / 终端块、行内与块级 KaTeX 公式、表格、`<details>` 折叠块、上传或外链图片及视图切换。常用快捷键包括 `Cmd/Ctrl + S` 保存、`Cmd/Ctrl + B` / `I` / `K` / `E`、`Cmd/Ctrl + Shift + X` / `M` / `C` / `Q` / `H`、`Cmd/Ctrl + 1–4` / `0`，右上角 `?` 可查看完整速查表。
- **图片自动转 WebP**：在编辑器或封面字段粘贴剪贴板图片、或拖拽本地图片时，后端通过 `sharp` 自动处理位图（最大宽 `1920px`，转为 `WebP`，quality `82`），`GIF` 与 `SVG` 保持原格式直通。Page Bundle 条目存入同级目录并返回 `./<file>.webp`；单文件条目存入 `public/media/<collection>/<slug>/` 并返回 `/media/...`。
- **免保存实时预览**：编辑正文或属性时，右侧 `<iframe>` 会通过内存渲染原地更新（无需写盘、保留滚动位置），支持切换桌面 / `390px` 移动端宽度，并与浅色/深色主题实时同步。

### 方式二：命令行 `pnpm new-post` 与本地编辑器

习惯使用 VS Code、Neovim、Typora 或 Obsidian 等外部编辑器时，可以用脚本快速生成文章骨架：

```bash title="生成 Page Bundle 文章"
pnpm new-post my-post/index.md
```

脚本会在 `src/content/posts/my-post/index.md` 创建模板文件（若省略 `.md` 扩展名，如 `pnpm new-post my-post`，会自动补全为 `src/content/posts/my-post.md`）。若目标文件已存在，脚本会报错退出而不会覆盖原文件。

> [!WARNING]
> `scripts/new-post.js` 当前生成的默认 frontmatter 为 `draft: false`（与 `@arkiri/studio` 新建默认 `draft: true` 不同），且仅用于 `posts` 集合。撰写尚未完成的文章时请手动改为 `draft: true`；创建 `notes`、`projects`、`links` 条目可直接在工作台新建，或在对应目录下按上文 schema 手写 `.md` 文件。

## 排版与扩展语法边界

完整的排版样例、可复制代码以及边界说明统一维护在[内容与格式全览](/posts/content-format-guide/)；补充样例可参考[基础排版](/posts/markdown-basics/)、[扩展组件](/posts/markdown-extended/)与[代码功能](/posts/expressive-code/)。

以下是写作时最常用的几项约定与边界：

- **提示块**：统一使用 GitHub 风格 `> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]` 五种语法，由 `src/plugins/remark-github-admonitions.mjs` 转换为本站提示块，并在 GitHub、Typora、Obsidian 中保持可读。
- **Expressive Code 代码块**：支持多语言与 ANSI 高亮、`title="..."` 文件名、窗口栏、`showLineNumbers` 行号与起始行、行/词/正则标记、diff 增删标记、折行/横向滚动、`collapse={...}` 折叠与复制按钮。
- **KaTeX 数学公式**：支持行内 `$...$` 与块级 `$$...$$`（宽公式支持块内横向滚动），可用 `\tag{1}` 手动编号；不支持自动连续编号与 `\label` / `\ref` 交叉引用。
- **媒体与交互元素**：独立 Markdown 图片支持点击放大（PhotoSwipe），放在链接中的图片保留跳转；音视频使用原生 HTML `<audio>` / `<video>` 并把本地文件放在 `public/media/`；折叠补充内容使用 HTML `<details>`，行内剧透 `:spoiler[...]` 仅支持悬停揭示（触屏与键盘长内容请优先用 `<details>`）。
- **不支持或已移除**：不渲染 Mermaid 图表（保持为纯文本代码块），未启用 MDX 组件导入、定义列表、Pandoc 表格与 `Table:` 图注；已移除上游 Fuwari 遗留的 `::github{repo="..."}` 仓库卡片指令。

```markdown title="统一 GitHub 提示块示例"
> [!NOTE]
> 这是一条补充说明，在 Arkiri 与其他 Markdown 编辑器中均可正常阅读。
```

## 发布前检查

正式构建与部署前，建议逐项确认：

- [ ] 文章已将 `draft` 设为 `false`（`pnpm dev` 会展示草稿，`pnpm build` 会排除 `draft: true`）。
- [ ] Frontmatter 中 `title`、`published`、`description`、`tags`、`category`（以及需要时的 `updated`、`pin`、`lang`）填写准确。
- [ ] 封面 `image` 与正文中的相对路径图片、本地音视频均可正常访问，并为图片补充了清晰的 `alt` 文本。
- [ ] 运行 `pnpm check` 与 `pnpm build` 通过，确认 `dist/` 与 Pagefind 搜索索引均已生成。
- [ ] 运行 `pnpm preview`，抽查桌面与窄屏下的浅/深色主题、目录锚点、代码复制、搜索结果、`/tags/` 与 `/categories/` 路由以及 `/rss.xml`。

[^cover]: 本文封面图 `cover.jpeg` 沿用自仓库既有资源（[原图来源](https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/208fc754-890d-4adb-9753-2c963332675d/width=2048/01651-1456859105-(colour_1.5),girl,_Blue,yellow,green,cyan,purple,red,pink,_best,8k,UHD,masterpiece,male%20focus,%201boy,gloves,%20ponytail,%20long%20hair,.jpeg)）。
