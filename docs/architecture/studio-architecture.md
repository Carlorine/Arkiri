# Arkiri Studio 架构设计文档

本文档记录 Arkiri 博客编辑侧（`@arkiri/studio`）的已锁定架构决策、分包边界、数据流与维护原则。具体字段、图片参数与一期交互细节将在后续规格文档中定义。

---

## 1. 背景与核心决策

Arkiri 是一个基于 Astro 5 + Svelte 5 的静态博客站点，阅读端采用定制的 `endfield-ui` 设计规范与完整的 Markdown 渲染管线（GFM、Expressive Code、KaTeX、自定义提示块等）。

编辑侧采用 **自研轻量本地工作台（`@arkiri/studio`）** 方案，已锁定以下核心架构约束：

1. **起步即分包**：使用 `pnpm workspace`，将编辑器作为独立包维护，与博客前台解耦。
2. **开发态内嵌运行**：作为 Astro Integration 仅在 `pnpm dev` 中挂载 `/_studio` 与 `/_studio/api/*`，无额外端口与启动命令。
3. **草稿级内存实时预览（复用 Astro 渲染配置）**：不维护第二套独立分叉的 Markdown 渲染规则；服务端通过 `server/preview-renderer.ts` 复用 Astro `config.markdown`（GFM、Expressive Code、KaTeX、提示块、剧透、滚动表格等）在内存中即时渲染未保存草稿（零写盘、不触发 Vite HMR），并通过 `postMessage` 原地更新右侧 `/_studio/preview/` 预览壳（保留滚动位置并实时同步浅/深色主题）；保存后亦可在新标签页打开真实前台路由。
4. **不介入 Git**：Studio 只负责本地内容文件与媒体资源读写，版本控制与发布完全交给用户的 Git 工作流。
5. **前后台视觉彻底隔离**：Studio 拥有完全独立的极简工具风 UI（Notion 风格：高留白、低饱和度灰线、表格化属性区、专注写作），不引用博客前台的 `endfield.css`。
6. **生产构建零污染**：`pnpm build` 完全跳过 Studio，不向静态构建产物 `dist/` 输出任何编辑器代码、样式或 API。

---

## 2. 仓库与分包结构

采用 **「根目录保留博客本体 + `packages/studio` 独立包」** 的 `pnpm workspace` 结构，保持现有 Cloudflare Pages 部署目录、GitHub Actions 工作流和博客源码路径零改动：

```text
Arkiri/
├── pnpm-workspace.yaml            # packages: ['.', 'packages/*']
├── package.json                   # 博客本体，devDependencies 引入 "@arkiri/studio": "workspace:*"
├── astro.config.mjs               # 挂载 arkiriStudio({ ... })
├── docs/
│   └── architecture/
│       └── studio-architecture.md # 本架构文档
├── src/                           # 纯博客前台（Endfield UI，零编辑器代码）
│   ├── content/
│   │   ├── schema.ts              # 内容集合定义（博客前台与 Studio 配置的单一真相源）
│   │   ├── config.ts              # Astro Content Collections（引用 schema.ts）
│   │   ├── posts/                 # 文章
│   │   ├── notes/                 # 笔记
│   │   ├── projects/              # 项目
│   │   └── links/                 # 友链
│   └── ...
├── packages/
│   └── studio/                    # 独立包 @arkiri/studio
│       ├── package.json           # 独立管理 @codemirror/* 等编辑器依赖
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts           # 包导出入口
│           ├── integration.ts     # Astro Integration（仅 dev 模式生效，含资源清理保护与样式虚拟模块）
│           ├── types.ts           # Collection 配置、StorageAdapter & MediaAdapter 接口
│           ├── storage/
│           │   ├── frontmatter.ts # 纯 Markdown / YAML 解析、校验与序列化（无 FS 依赖）
│           │   ├── local-fs.ts    # 本地文件系统读写、嵌套子页面树、单文件容错解析
│           │   └── media.ts       # sharp 图片压缩预处理与本地媒体适配器
│           ├── server/
│           │   ├── api.ts         # /_studio/api/* 开发态中间件（CRUD / 媒体读写 / 内存预览）
│           │   └── preview-renderer.ts # 复用 Astro config.markdown 的内存实时渲染器
│           └── ui/                # 独立 Svelte 5 + CodeMirror 6 界面（Notion 极简工具风）
│               ├── StudioPage.astro        # /_studio 编辑器壳页面（加载 KaTeX 与 studio.css）
│               ├── StudioPreviewPage.astro # /_studio/preview 实时预览壳（加载前台真实样式）
│               ├── api-client.ts           # 前端 API 客户端与 slug 建议
│               ├── styles/studio.css       # 独立工具风 CSS 变量（浅/深主题与提示块色板）
│               ├── editor/                 # CM6 主题、双模式即时预览、交互表格、命令与斜杠菜单
│               └── components/             # 侧栏、属性面板（含标签自动补全）、编辑器、预览与弹窗
└── tests/                         # ego-browser 端到端回归测试（前台 + Studio）
```

---

## 3. 依赖方向与集成机制

### 3.1 单向依赖（控制反转）

```mermaid
flowchart LR
    Blog["博客根目录 (arkiri)"] -->|devDependency| Studio["@arkiri/studio (packages/studio)"]
    Blog -->|通过 astro.config.mjs 注入 collections / previewUrl 规则| Studio
    Studio -->|只读写标准文件| Content["src/content/ & 媒体目录"]
    Blog -->|Astro Content Collections 读取| Content
```

- **`packages/studio` 严禁反向 import 博客 `src/` 下的任何模块**，保证其可随时抽离复用于其他 Astro 站点。
- 博客侧在 `astro.config.mjs` 中调用 `arkiriStudio(options)`，注入内容目录、集合 schema、预览路由映射函数和媒体策略。

### 3.2 Dev-Only 挂载机制
- `integration.ts` 通过 Astro 的 `astro:config:setup`（仅在 `command === "dev"` 时通过 `injectRoute` 注入 `/_studio` 与 `/_studio/preview` 页面，并注册开发态样式虚拟模块 `virtual:arkiri-studio/preview-styles` 与 Vite 6 `createDeletedAssetGuardPlugin` 硬失效保护插件）、`astro:config:done`（捕获站点完整的 `config.markdown` 渲染配置供内存预览复用）以及 `astro:server:setup`（挂载 `/_studio/api/*` Connect/Vite 中间件）完成接入。
- 删除含本地图片的 Page Bundle 时，后端先卸载 `.md` 再删目录，并结合 `watchChange` 钩子与保存前后对 `.astro/content-assets.mjs` 的清理与 Vite 6 环境级硬失效，防止 Astro 5 遗留资产引用触发 `ImageNotFound` 错误遮罩。
- 当执行 `pnpm build` 或 `pnpm preview` 时，Integration 直接空返回，确保生产构建产物零侵入。

---

## 4. 核心子系统边界

### 4.1 编辑界面（`packages/studio/src/ui`）
- **技术选型**：Svelte 5 + CodeMirror 6（支持 `source` 纯源码与 `live` Obsidian 风格即时预览双视图模式，均 100% 忠实于原始 Markdown 源码；提供光标感知工具栏、原地交互式 GFM 表格编辑器、确定性键盘块导航、中英文 `/` 斜杠命令、智能配对与粘贴/拖拽图片上传）。
- **视觉规范**：独立 Notion 风格工具界面（支持浅/深主题、`50px` 统一三栏顶栏与 `<= 1024px` 响应式抽屉布局），与博客前台 `endfield.css` 彻底隔离。
- **属性与检索增强**：Schema 驱动的 Notion 属性面板支持集合内已有 `tags` / `category` / `group` 的频率匹配自动补全；规范化脏状态对比确保新建/复制/切页前均有未保存提醒。
- **零写盘实时预览容器**：右侧以 `<iframe>` 加载 `/_studio/preview/`（通过开发态虚拟模块注入真实前台样式），编辑正文或属性时防抖调用 `POST /_studio/api/preview` 并通过 `postMessage` 原地更新 DOM、保留滚动位置、即时同步浅/深主题，支持桌面/移动（390px）视口切换、手动刷新与新标签页打开真实保存路由。

### 4.2 存储与媒体层（`packages/studio/src/storage`）
- 抽象统一 `StorageAdapter` 与 `MediaAdapter` 接口，隔离底层实现与上层 API：
  - `StorageAdapter`：`listItems`、`getItem`、`createItem`、`updateItem`、`deleteItem`、`resolveMediaContext`
  - `MediaAdapter`：上传前统一由 `sharp` 压缩转码，再由具体适配器落盘（一期 `local`；后续可扩展 S3 / Cloudflare R2 等外部图床）
- **一期实现**：
  - `frontmatter.ts`：与文件系统解耦的纯 YAML/Markdown 解析、校验与序列化层；
  - `local-fs.ts`：直接操作本地文件系统，支持多级嵌套子页面树（单文件新建子页自动升级为 Page Bundle）、原子临时文件写入，以及 `listItems` 单文件损坏 YAML 容错跳过（避免单个损坏文件阻断整个集合列表）；
  - `media.ts`：图片上传/粘贴经项目已安装的 `sharp` 压缩转换后落盘，并配合 `GET /_studio/api/media`（含路径遍历、符号链接 `realpath` 与图片扩展名校验）为 Live Preview 与实时预览安全提供 Page Bundle 图片读取。
- **未来扩展**：如需线上浏览器编辑或切换图床，仅需新增对应适配器（如 `github-api.ts`、`s3-media.ts`），UI 层零改动。

### 4.3 开发态 API 契约（`/_studio/api/*`）

| 端点 | 方法 | 职责 |
| :--- | :--- | :--- |
| `/_studio/api/config` | `GET` | 返回已注册的集合列表、字段定义与预览配置 |
| `/_studio/api/items` | `GET` | 按 `collection` 列出条目摘要（标题、日期、草稿状态、分类/标签、树形 `parentId`，单文件 YAML 异常自动容错） |
| `/_studio/api/item` | `GET` | 按 `collection` + `id` 读取单条 frontmatter、正文源码与关联媒体 |
| `/_studio/api/item` | `POST` | 新建条目或子页面（校验 slug / 路径冲突，必要时自动将单文件父级升级为 Page Bundle，支持复制关联媒体） |
| `/_studio/api/item` | `PUT` | 保存修改并原子写回标准 Markdown / YAML 文件，刷新 Astro 内容层 |
| `/_studio/api/item` | `DELETE` | 删除指定条目（支持 Page Bundle 级联清理及可选清理 `public/media` 目录） |
| `/_studio/api/media` | `GET` | 只读安全返回条目 Page Bundle 或 `public/media` 下的图片（防路径穿越/符号链接越权，供 Live Preview 与实时预览加载相对图片） |
| `/_studio/api/media` | `POST` | 接收图片二进制 → `sharp` 压缩转码 → 落盘并返回可插入的相对路径 |
| `/_studio/api/preview` | `POST` | 接收未保存的 `frontmatter` 与 `body` → 复用 Astro `config.markdown` 内存渲染（重写相对图片路径、零写盘）→ 返回 `{ html, coverUrl, readingTime, renderMs }` |

---

## 5. 实时预览与保存数据流

```mermaid
sequenceDiagram
    participant U as 作者
    participant UI as Studio UI (/_studio)
    participant API as Dev Middleware (/_studio/api)
    participant FS as 本地文件系统 (src/content)
    participant Astro as Astro Dev Server
    participant Frame as 右侧预览 iframe (/_studio/preview/)

    U->>UI: 输入正文或修改属性（未保存）
    UI->>API: POST /_studio/api/preview（防抖 320ms）
    API-->>UI: 200 OK（内存渲染 HTML + coverUrl + readingTime，零写盘）
    UI->>Frame: postMessage 局部更新 DOM（保留滚动位置 & 同步深浅主题）

    U->>UI: 按 Cmd/Ctrl+S 显式保存
    UI->>API: PUT /_studio/api/item
    API->>FS: 原子写入标准 Markdown 文件
    API->>Astro: onContentChange 刷新 Content Layer
    API-->>UI: 200 OK（返回最新元数据，保持编辑器焦点与光标）
    UI->>Frame: 同步更新已保存状态与预览内容
```

---

## 6. 维护与质量原则

1. **内容零锁死**：所有内容均以标准 Markdown（YAML frontmatter）或标准 YAML/JSON 存储，不写入任何编辑器私有标记；移除 `@arkiri/studio` 后博客仍可独立构建与运行。
2. **单一真相源**：集合字段定义集中在 `src/content/schema.ts`，同时驱动 Astro Content Collections 校验与 Studio 属性面板。
3. **依赖极简**：编辑器专属依赖集中在 `packages/studio/package.json`，不引入重型富文本框架，降低升级与维护负担。
4. **自动化验收**：
   - `biome ci` 覆盖根目录 `src/` 与 `packages/studio/src/`；
   - `pnpm check` 与 `pnpm build` 保证类型与生产构建健康；
   - `tests/` 补充基于 `ego-browser` 的端到端回归测试，覆盖 Studio 核心编辑与真实预览闭环。
