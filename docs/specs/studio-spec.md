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
- **风格**：完全独立的 Notion 极简工具风（无衬线界面字体、高留白、弱分割线、克制的交互高亮），自带浅色/深色切换，**零耦合 `endfield.css`**；三栏顶部统一对齐 `50px` 高度与清晰字号（品牌 `15px`、面包屑 `14px`、操作按钮 `13px–13.5px`）。
- **三栏布局（含 `<= 1024px` 响应式抽屉适配）**：
  1. **左侧文档树（可折叠，支持 `210–480px` 拖拽调整与 `localStorage` 持久化，双击重置 `260px`）**：
     - 顶部集合切换器：`Posts` / `Notes` / `Projects` / `Links`（自适应比例分布，不截断标签）；
     - 搜索框（按标题/slug/标签/分类/分组实时过滤）+ 草稿筛选开关（全部 / 仅草稿 / 已发布）；
     - **多级嵌套文档树**：支持在条目行点击 `+` 创建子页面（单文件父级自动升级为 Page Bundle）、展开/折叠子页面，以及 Notion 风格 `...` 菜单（新建子页面、重命名标题、复制草稿副本、发布/转草稿、复制链接、复制路径、新标签页打开、删除及级联子页面风险提示）；
     - 单个文件存在损坏 YAML 时自动容错跳过并记录告警，不阻断集合列表加载；
     - 新建按钮（输入标题自动建议 slug、校验重名）；切换集合/文档、新建、新建子页面与复制均受未保存变更保护弹窗拦截。
  2. **中央写作区（自适应居中，正文最佳阅读宽度）**：
     - 顶部状态栏：当前路径、未保存红点（基于键序无关的规范化脏状态对比，清空可选字段可正确恢复已保存状态）、`Cmd/Ctrl+S` 保存按钮（保存过程不失焦、不跳动光标）、预览区展开/收起按钮、Studio 主题切换按钮；
     - **可折叠属性面板（Notion Properties 风格）**：以简洁键值对行动态展示当前集合的 frontmatter 字段（支持日期选择、标签回车/逗号新增与删除、**集合内已有 `tags` / `category` / `group` 按使用频次排序的自动补全下拉与 `+ Create` 快捷新建**、草稿开关［省略 `draft:` 的历史文件一致显示为已发布］、封面粘贴/上传）；
     - **CodeMirror 6 双视图编辑器（`Source` / `Live`）**：通过工具栏分段按钮、`Mod+Shift+E` 或 `/live`・`/source` 命令即时切换，持久化于 `localStorage["arkiri-studio-view-mode"]`（默认 `"source"`）。
  3. **右侧实时预览区（可折叠，支持拖拽调整宽度）**：
     - 顶部工具条：桌面宽度 / 移动端宽度（390px）切换、`Live` / `Updating…` / `Unsaved` 状态标识、手动刷新、在新标签页打开已保存的前台真实页面；
     - 主体：`<iframe>` 加载 dev-only `/_studio/preview/` 壳页面（注入真实前台样式），编辑正文或属性时通过防抖 `POST /_studio/api/preview` 内存渲染并 `postMessage` 原地更新（**无需保存即可实时预览、零写盘、保留滚动位置、浅/深色主题即时同步**）；Page Bundle 相对图片经 `GET /_studio/api/media` 实时呈现。
- **响应式窄屏适配**：视口 `<= 1024px` 时侧栏与预览区自动收起并转为互斥浮层抽屉（位于 `50px` 顶栏下方，支持点击遮罩或 `Escape` 关闭）；`<= 768px` / `<= 640px` 进一步压缩边距与次要徽标，避免顶栏重叠与属性截断。

### 4.2 双视图模式与 Typora / Notion 式辅助编辑
目标是用双视图模式、智能工具栏、快捷键与斜杠菜单替代手记复杂语法，写入文件始终保持 100% 标准 Markdown：

- **双视图模式（均 100% 忠实于原始 Markdown 源码）**：
  - **Pure Source（`"source"`，默认）**：严格统一的等宽字体（`var(--st-font-mono)`、`14px`、`lineHeight: 1.7`）与纯配色语法高亮，无放大标题、无删除线、无代码胶囊背景、无隐藏标记。
  - **Obsidian 风格 Live Preview（`"live"`）**：光标移出时渲染、移入时即时揭示原始语法：
    - **原地交互式 GFM 表格编辑器（`live-table.ts`）**：点击表格保持对齐的网格编辑体验，支持单元格直接编辑（IME 安全、不跳焦点）、`Tab`/`Shift+Tab`/`Enter`/`↑`/`↓`/`Escape` 导航（末格 `Tab` 自动新增行）、悬浮工具栏（增删行列、左/中/右列对齐、一键 `</>` 切换原始管道源码），并按 CJK 宽字符对齐写回标准 Markdown；
    - **空行独立块与确定性键盘导航**：空行具备明确块高度与激活态提示，`↑`/`↓`/`←`/`→` 在标题、列表、引用、提示块、表格（无缝进出首/末行）、代码块、公式块、图片与分隔线间逐块步进，无跳过、无瞬移、无隐藏光标陷阱；
    - **结构与内联实时渲染**：嵌套无序列表（`•`/`◦`/`▪` 与缩进参考线）、有序列表（等宽数字）、无残留 `- ` 的可点击任务复选框、多级嵌套引用（`> > ` 多条竖线）、5 种 GitHub 提示块（编辑时保持卡片背景，仅当前行揭示 `> `）、代码块容器与语言标题条、编辑 `$$...$$` 时下方实时 KaTeX 预览、编辑 `![alt](src)` 时下方实时图片预览、以及加粗/斜体/删除线/行内代码/链接/`:spoiler[]`/行内公式/脚注角标。
- **光标感知快捷工具栏 + 键盘快捷键**：
  - 所有切换类按钮实时展示光标位置的 `.is-active` / `aria-pressed` 激活态，且一/二次点击语义一致：
    - 行内格式（`Cmd/Ctrl + B` / `I` / `Shift+X` / `E` / `Shift+M`）：空行插入无占位符成对标记（二次点击清空）、词中自动包裹整词、格式内再次点击反包裹、选区自动剔除首尾空格；
    - 链接（`Cmd/Ctrl + K`）：已有链接内自动解包，不发生嵌套破坏；
    - 标题与结构（`Cmd/Ctrl + 1~4` / `0`，工具栏保留 `H1`–`H3`；`Mod+Shift+Q` 引用、`Mod+Shift+8/7/9` 无序/有序/任务列表、`Mod+Enter` 切换复选框、`Tab`/`Shift+Tab` 缩进或表格跳转）；
    - 块级格式（`Cmd/Ctrl + Shift + C` 代码块、`Mod+Alt+M` 公式块、5 种 Callout 下拉［同类型取消/异类型原地切换］、表格［空模板二次点击撤销、已有内容安全不破坏］、`Mod+Shift+H` 分隔线［光标自动落至下方空行、二次点击撤销］），选中文本时均包裹或插入其下方，不误删选区；
    - 视图与保存：`Cmd/Ctrl + Shift + E` 切换 `Source` / `Live`；`Cmd/Ctrl + S` 保存（保持焦点与光标）；右上角 `?` 弹窗提供完整快捷键与智能配对速查。
- **`/` 斜杠命令面板**（行首或引用行首输入 `/` 唤起，支持中英文别名、上下选择与回车插入）：
  - 基础与结构：`H1`–`H4`、引用、分隔线、链接、动态自增脚注、今日日期、无序/有序/任务列表；
  - 提示块：`Note` / `Tip` / `Important` / `Warning` / `Caution`（标准 `> [!TYPE]`）；
  - 代码与公式：带 `title` 代码块、`diff` 差异块、折叠代码块、终端命令块、块级/行内 KaTeX 公式；
  - 块与媒体：3×2 / 2×2 GFM 表格、`<details>` 折叠块、上传图片、外链图片；
  - 视图切换：`/live`（`实时预览`）/ `/source`（`源码`）。
- **智能自动配对与图片粘贴 / 拖拽**：
  - 自动闭合中英文括号/引号与 Markdown 成对符号（单 `~` 保持字面输出，`~~` 展开删除线）、跳过闭合符、成对退格、智能回车续写列表/引用/表格、选区粘贴 URL 自动转链接；
  - 在编辑器或封面图字段直接粘贴剪贴板图片或拖入图片文件 → 自动调用 `POST /_studio/api/media` → 压缩为 WebP 并在光标位置插入 `![](...)`。

### 4.3 明确不做（留待后续演进）
- 媒体管理抽屉（查看/清理未引用图片）
- Git 状态查看 / 一键提交
- 线上 GitHub OAuth 多人协作存储适配器

---

## 5. 分阶段实施路线与验收标准

| 阶段 | 交付内容 | 验收标准 |
| :--- | :--- | :--- |
| **M1：工程分包与内容模型** | 新增 `pnpm-workspace.yaml`、`packages/studio` 包骨架、`src/content/schema.ts`；将 `notes/projects/links` 前台页接入真实集合；清理 `::github` 遗留插件 | `pnpm install`、`pnpm check`、`pnpm build` 全部通过；`dist/` 不含任何 Studio 产物 |
| **M2：Studio 存储与 API** | 实现 `local-fs` StorageAdapter、`sharp` 压缩管道、`MediaAdapter` 接口与 `/_studio/api/*` 中间件 | 可通过 API 完成四集合 CRUD 与图片压缩上传，写入文件符合标准 frontmatter |
| **M3：Studio 前端工作台** | 实现 Notion 极简风三栏 UI、动态属性面板、CodeMirror 6、快捷键与 `/` 斜杠命令、图片粘贴上传、右侧真实预览 iframe | 本地 `pnpm dev` 打开 `/_studio` 可顺畅完成新建、编辑、插图、保存与真实预览 |
| **M4：端到端回归测试** | 新增 `tests/studio.browser.mjs`，用 `ego-browser` 自动化验证核心编辑与预览闭环；全量复跑现有回归测试 | `biome ci`、`pnpm check`、`pnpm build` 与全部 `ego-browser` 测试通过 |
