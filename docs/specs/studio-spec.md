# Arkiri Studio 一期规格说明书（MVP）

本文档基于已锁定的架构文档 [studio-architecture.md](../architecture/studio-architecture.md)，明确一期（MVP）的内容模型、Markdown 语法边界、媒体与图床抽象以及编辑工作台界面与交互规格。

---

## 1. 内容模型规格（4 大 Markdown 集合）

四个板块全部采用标准 **Markdown 文件集合**，统一由 `src/content/schema.ts` 定义字段，同时驱动 Astro Content Collections 校验与 `@arkiri/studio` 属性表单。

### 1.1 集合与字段定义

#### `posts`（文章）
- 目录：`src/content/posts/`（新建文章默认采用 Page Bundle `<slug>/index.md`，兼容既有单文件 `<slug>.md`）
- 预览路由：`/posts/<slug>/`
- 字段：
  | 字段 | 类型 | 必填 | 默认值 | 说明 |
  | :--- | :--- | :---: | :--- | :--- |
  | `title` | `string` | 是 | — | 文章标题 |
  | `published` | `date` | 是 | 当天日期 | 发布日期（`YYYY-MM-DD`） |
  | `updated` | `date` | 否 | — | 更新日期 |
  | `draft` | `boolean` | 否 | `true`（新建） | 草稿状态，生产构建自动过滤 |
  | `description` | `string` | 否 | `""` | 摘要与 SEO 描述 |
  | `image` | `string` | 否 | `""` | 封面图路径或图床 URL |
  | `category` | `string` | 否 | `""` | 分类 |
  | `tags` | `string[]` | 否 | `[]` | 标签列表 |
  | `lang` | `string` | 否 | `""` | 语言标记（如 `zh_CN`、`en`） |

#### `notes`（笔记 / 短记）
- 目录：`src/content/notes/`（`<slug>.md` 或 `<slug>/index.md`）
- 预览路由：`/notes/`（列表页，后续按需扩展详情页）
- 字段：
  | 字段 | 类型 | 必填 | 默认值 | 说明 |
  | :--- | :--- | :---: | :--- | :--- |
  | `title` | `string` | 是 | — | 笔记标题 |
  | `published` | `date` | 是 | 当天日期 | 记录日期 |
  | `updated` | `date` | 否 | — | 更新日期 |
  | `draft` | `boolean` | 否 | `true` | 草稿状态 |
  | `description` | `string` | 否 | `""` | 简短摘要 |
  | `tags` | `string[]` | 否 | `[]` | 标签列表 |

#### `projects`（项目）
- 目录：`src/content/projects/`（`<slug>.md` 或 `<slug>/index.md`）
- 预览路由：`/projects/`
- 字段：
  | 字段 | 类型 | 必填 | 默认值 | 说明 |
  | :--- | :--- | :---: | :--- | :--- |
  | `title` | `string` | 是 | — | 项目名称 |
  | `published` | `date` | 是 | 当天日期 | 收录/发布日期 |
  | `draft` | `boolean` | 否 | `true` | 草稿状态 |
  | `description` | `string` | 否 | `""` | 一句话简介 |
  | `image` | `string` | 否 | `""` | 项目封面/预览图 |
  | `repo` | `string` | 否 | `""` | 源码仓库链接 |
  | `demo` | `string` | 否 | `""` | 在线演示/主页链接 |
  | `status` | `enum` | 否 | `"active"` | `active` \| `wip` \| `archived` |
  | `featured` | `boolean` | 否 | `false` | 是否精选置顶 |
  | `tags` | `string[]` | 否 | `[]` | 技术栈或标签 |

#### `links`（友链 / 书签）
- 目录：`src/content/links/`（`<slug>.md`）
- 预览路由：`/links/`
- 字段：
  | 字段 | 类型 | 必填 | 默认值 | 说明 |
  | :--- | :--- | :---: | :--- | :--- |
  | `title` | `string` | 是 | — | 站点/作者名称 |
  | `url` | `string` | 是 | — | 目标链接（需为合法 `http(s)://`） |
  | `published` | `date` | 是 | 当天日期 | 添加日期 |
  | `draft` | `boolean` | 否 | `false` | 草稿/隐藏状态 |
  | `description` | `string` | 否 | `""` | 站点简介 |
  | `avatar` | `string` | 否 | `""` | 头像或图标路径/URL |
  | `group` | `string` | 否 | `"Friends"` | 分组（如 `Friends`、`Tools` 等） |

---

## 2. Markdown 语法边界与精简规则

### 2.1 正式支持并维护的语法
1. **标准 GFM**：标题、段落、强调、删除线、有序/无序/嵌套列表、任务列表、表格、引用、分隔线、脚注。
2. **Expressive Code 代码块**：语法高亮、文件名（`title="..."`）、行号、行/词高亮、增删 diff 标记、代码折叠与复制按钮。
3. **统一提示块（GitHub 风格）**：
   - 统一采用 `> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]`；
   - 在 GitHub / Typora / Obsidian 中均可自然降级阅读，且在 Studio 中通过 `/` 斜杠命令一键插入。
4. **KaTeX 数学公式**：行内 `$...$` 与块级 `$$...$$`。

### 2.2 计划清理的遗留扩展
- 移除 Fuwari 遗留的 `::github{repo="..."}` 卡片指令及相关客户端请求逻辑（避免 GitHub API 限流与不可控渲染）。
- 后续在 [TODO.md](../../TODO.md) 推进示范文章翻新时，按上述正式支持清单同步更新。

---

## 3. 媒体处理与图床抽象（`MediaAdapter`）

图床具体服务商暂不锁死，按 **「统一压缩管道 + 可插拔存储适配器」** 实现：

1. **统一本地预处理（上传前由 `sharp` 处理）**：
   - 位图格式（PNG / JPEG / WebP 等）：限制最大宽度 `1920px`（不放大），自动转为 `WebP`（quality `82`），去除多余 EXIF。
   - 动图/矢量格式（GIF / SVG）：保持原格式直通，不破坏动画与矢量精度。
   - 文件名规范化：`<timestamp>-<sanitized-name>.<ext>`，防止中文/空格路径问题。
2. **存储适配器接口（`MediaAdapter`）**：
   - 一期默认提供 **`local` 适配器**：
     - Page Bundle 条目存放在同级目录（如 `src/content/posts/<slug>/<file>.webp`），返回 `./<file>.webp`；
     - 单文件条目存放在 `public/media/<collection>/<slug>/<file>.webp`，返回 `/media/...`。
   - 预留 **外部图床适配器接口**（如 S3 / Cloudflare R2）：后续只需通过 `.env` 配置对应凭证与域名即可切换，前端粘贴/拖拽流程零改动。

---

## 4. Studio 一期（MVP）界面与交互规格

### 4.1 视觉风格与整体布局
- **风格**：完全独立的 Notion 极简工具风（无衬线界面字体、高留白、弱分割线、克制的交互高亮），自带浅色/深色切换，**零耦合 `endfield.css`**。
- **三栏布局**：
  1. **左侧文档树（可折叠，约 240–260px）**：
     - 顶部集合切换器：`Posts` / `Notes` / `Projects` / `Links`；
     - 搜索框（按标题/slug/标签实时过滤）+ 草稿筛选开关（全部 / 仅草稿 / 已发布）；
     - 文档列表（显示标题、日期、草稿圆点标识）；
     - 新建按钮（输入标题自动建议 slug、校验重名）与删除操作（带二次确认）。
  2. **中央写作区（自适应居中，正文最佳阅读宽度）**：
     - 顶部状态栏：当前路径、未保存红点、`Cmd/Ctrl+S` 保存按钮、预览区展开/收起按钮、Studio 主题切换按钮；
     - **可折叠属性面板（Notion Properties 风格）**：以简洁键值对行动态展示当前集合的 frontmatter 字段（支持日期选择、标签回车新增/删除、草稿开关、封面粘贴/上传）；
     - **CodeMirror 6 编辑器**：Markdown 语法高亮、软换行、居中排版。
  3. **右侧真实预览区（可折叠，支持拖拽或预设宽度切换）**：
     - 顶部工具条：桌面宽度 / 移动端宽度（390px）切换、手动刷新、在新标签页打开前台真实页面；
     - 主体：`<iframe>` 加载对应真实 Astro 路由，**保存后自动刷新**。

### 4.2 Typora / Notion 式辅助编辑（一期必做）
目标是用编辑器快捷键与斜杠菜单替代手记复杂语法，写入文件始终保持 100% 标准 Markdown：

- **快捷工具栏 + 键盘快捷键**：
  - `Cmd/Ctrl + S`：保存当前文档并刷新右侧预览
  - `Cmd/Ctrl + B` / `I` / `E` / `K`：加粗 / 斜体 / 行内代码 / 链接
  - `Cmd/Ctrl + 1~4`：快速切换 H1–H4 标题
  - `Cmd/Ctrl + Shift + C`：插入代码块
  - `Tab` / `Shift + Tab`：列表缩进与反缩进
- **`/` 斜杠命令面板**（行首输入 `/` 唤起，支持键盘上下选择与回车插入）：
  - 提示块：`Note` / `Tip` / `Important` / `Warning` / `Caution`（自动插入标准 `> [!TYPE]` 模板）
  - 代码块（带语言与可选 `title` 占位）
  - 数学公式块（`$$ ... $$`）
  - 表格模板（3×2 GFM 表格）
  - 任务列表（`- [ ] `）
  - 分隔线（`---`）
- **图片粘贴 / 拖拽**：
  - 在编辑器内直接粘贴剪贴板图片或拖入图片文件 → 自动调用 `POST /_studio/api/media` → 在光标位置插入 `![](...)`。

### 4.3 明确不做（留待二期）
- 媒体管理抽屉（查看/清理未引用图片）
- 草稿级未保存内存实时预览
- Git 状态查看 / 一键提交
- 线上 GitHub OAuth 存储适配器

---

## 5. 分阶段实施路线与验收标准

| 阶段 | 交付内容 | 验收标准 |
| :--- | :--- | :--- |
| **M1：工程分包与内容模型** | 新增 `pnpm-workspace.yaml`、`packages/studio` 包骨架、`src/content/schema.ts`；将 `notes/projects/links` 前台页接入真实集合；清理 `::github` 遗留插件 | `pnpm install`、`pnpm check`、`pnpm build` 全部通过；`dist/` 不含任何 Studio 产物 |
| **M2：Studio 存储与 API** | 实现 `local-fs` StorageAdapter、`sharp` 压缩管道、`MediaAdapter` 接口与 `/_studio/api/*` 中间件 | 可通过 API 完成四集合 CRUD 与图片压缩上传，写入文件符合标准 frontmatter |
| **M3：Studio 前端工作台** | 实现 Notion 极简风三栏 UI、动态属性面板、CodeMirror 6、快捷键与 `/` 斜杠命令、图片粘贴上传、右侧真实预览 iframe | 本地 `pnpm dev` 打开 `/_studio` 可顺畅完成新建、编辑、插图、保存与真实预览 |
| **M4：端到端回归测试** | 新增 `tests/studio.browser.mjs`，用 `ego-browser` 自动化验证核心编辑与预览闭环；全量复跑现有回归测试 | `biome ci`、`pnpm check`、`pnpm build` 与全部 `ego-browser` 测试通过 |
