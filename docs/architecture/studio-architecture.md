# Arkiri Studio 架构设计文档

本文档记录 Arkiri 博客编辑侧（`@arkiri/studio`）的已锁定架构决策、分包边界、数据流与维护原则。具体字段、图片参数与一期交互细节将在后续规格文档中定义。

---

## 1. 背景与核心决策

Arkiri 是一个基于 Astro 5 + Svelte 5 的静态博客站点，阅读端采用定制的 `endfield-ui` 设计规范与完整的 Markdown 渲染管线（GFM、Expressive Code、KaTeX、自定义提示块等）。

编辑侧采用 **自研轻量本地工作台（`@arkiri/studio`）** 方案，已锁定以下核心架构约束：

1. **起步即分包**：使用 `pnpm workspace`，将编辑器作为独立包维护，与博客前台解耦。
2. **开发态内嵌运行**：作为 Astro Integration 仅在 `pnpm dev` 中挂载 `/_studio` 与 `/_studio/api/*`，无额外端口与启动命令。
3. **保存即真实预览**：不做草稿级内存实时预览，也不维护第二套 Markdown 渲染器；保存写盘后直接复用 Astro 原生渲染与右侧真实页面 `<iframe>`。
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
│           ├── integration.ts     # Astro Integration（仅 dev 模式生效）
│           ├── types.ts           # Collection 配置 & StorageAdapter 接口
│           ├── storage/
│           │   └── local-fs.ts    # 本地文件系统读写 + sharp 图片处理
│           ├── server/
│           │   └── api.ts         # /_studio/api/* 开发态中间件
│           └── ui/                # 独立 Svelte 5 + CodeMirror 6 界面（Notion 极简工具风）
│               ├── styles/        # 独立工具风 CSS（不依赖 endfield.css）
│               └── components/    # 侧栏、属性面板、编辑器、媒体管理、预览容器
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
- `integration.ts` 通过 Astro 的 `astro:config:setup`（仅在 `command === "dev"` 时通过 `injectRoute` 注入 `/_studio` 页面）与 `astro:server:setup`（挂载 `/_studio/api/*` Connect/Vite 中间件）完成接入。
- 当执行 `pnpm build` 或 `pnpm preview` 时，Integration 直接空返回，确保生产构建产物零侵入。

---

## 4. 核心子系统边界

### 4.1 编辑界面（`packages/studio/src/ui`）
- **技术选型**：Svelte 5 + CodeMirror 6（Markdown 源码编辑、快捷键、扩展语法快捷插入、粘贴/拖拽图片拦截）。
- **视觉规范**：独立 Notion 风格工具界面（支持浅/深主题），与博客前台 `endfield.css` 彻底隔离。
- **实时预览容器**：右侧以 `<iframe>` 加载博客真实路由（如 `/posts/<slug>/`），支持切换预览视口宽度（桌面/移动）与显式刷新。

### 4.2 存储与媒体层（`packages/studio/src/storage`）
- 抽象统一 `StorageAdapter` 与 `MediaAdapter` 接口，隔离底层实现与上层 API：
  - `StorageAdapter`：`listItems`、`getItem`、`createItem`、`updateItem`、`deleteItem`
  - `MediaAdapter`：上传前统一由 `sharp` 压缩转码，再由具体适配器落盘（一期 `local`；后续可扩展 S3 / Cloudflare R2 等外部图床）
- **一期实现**：`local-fs.ts`，直接操作本地文件系统，图片上传/粘贴经项目已安装的 `sharp` 压缩转换后落盘。
- **未来扩展**：如需线上浏览器编辑或切换图床，仅需新增对应适配器（如 `github-api.ts`、`s3-media.ts`），UI 层零改动。

### 4.3 开发态 API 契约（`/_studio/api/*`）

| 端点 | 方法 | 职责 |
| :--- | :--- | :--- |
| `/_studio/api/config` | `GET` | 返回已注册的集合列表、字段定义与预览配置 |
| `/_studio/api/items` | `GET` | 按 `collection` 列出条目摘要（标题、日期、草稿状态、分类/标签） |
| `/_studio/api/item` | `GET` | 按 `collection` + `id` 读取单条 frontmatter、正文源码与关联媒体 |
| `/_studio/api/item` | `POST` | 新建条目（校验 slug / 路径冲突，生成目录或文件） |
| `/_studio/api/item` | `PUT` | 保存修改并写回标准 Markdown / YAML / JSON 文件 |
| `/_studio/api/item` | `DELETE` | 删除指定条目（及可选关联目录） |
| `/_studio/api/media` | `POST` | 接收图片二进制 → `sharp` 压缩转码 → 落盘并返回可插入的相对路径 |

---

## 5. 保存与预览数据流

```mermaid
sequenceDiagram
    participant U as 作者
    participant UI as Studio UI (/_studio)
    participant API as Dev Middleware (/_studio/api)
    participant FS as 本地文件系统 (src/content)
    participant Astro as Astro Dev Server
    participant Frame as 右侧预览 iframe

    U->>UI: 编辑正文 / 属性，按 Cmd+S
    UI->>API: PUT /_studio/api/item
    API->>FS: 写入标准 Markdown / 数据文件
    API-->>UI: 200 OK（返回最新元数据与预览 URL）
    FS-->>Astro: 文件变更触发监听 / 重新渲染
    UI->>Frame: 刷新或同步目标路由（如 /posts/<slug>/）
    Frame-->>U: 展示 100% 真实的 Endfield 前台渲染效果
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
