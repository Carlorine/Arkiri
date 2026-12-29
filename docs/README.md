# Arkiri 文档

本页汇总仓库内的维护文档、Studio 设计材料和面向使用者的指南。界面与内容字段以源码为准；文档与实现冲突时，先改文档或先改实现，再让两者对齐。

[中文 README](../README.md) · [English README](../README.en.md)

## 阅读与写作

| 文档 | 内容 |
| :--- | :--- |
| [README.md](../README.md) | 项目定位、功能、环境要求、开发命令与静态部署 |
| [README.en.md](../README.en.md) | 上述 README 的英文对照 |
| [Arkiri 使用与写作指南](../src/content/posts/guide/index.md) | 安装、配置、四集合 frontmatter、`@arkiri/studio` 与 `pnpm new-post`、发布前检查 |
| [内容与格式全览](../src/content/posts/content-format-guide/index.md) | Markdown、代码块、公式、媒体、提示块与当前不支持的写法 |
| [TODO.md](../TODO.md) | 已完成的 Markdown 兼容性与教程翻新记录 |

补充样例：[基础排版](../src/content/posts/markdown-basics.md)、[扩展组件](../src/content/posts/markdown-extended.md)、[代码功能](../src/content/posts/expressive-code.md)。

## 界面与 Studio

| 文档 | 内容 |
| :--- | :--- |
| [UI.md](UI.md) | 色彩 token、排版布局、组件状态、动效主题、样式归属与字体授权 |
| [architecture/studio-architecture.md](architecture/studio-architecture.md) | `@arkiri/studio` 的分包边界、dev-only 挂载、存储与预览数据流 |
| [specs/studio-spec.md](specs/studio-spec.md) | Studio 一期内容模型、Markdown 边界、媒体管道与工作台交互规格 |

集合字段的单一真相源是 [`src/content/schema.ts`](../src/content/schema.ts)。规格文档若仍写着笔记只有列表页，以 schema 与当前路由 `/notes/<slug>/` 为准。

## 仓库协作

| 文档 | 内容 |
| :--- | :--- |
| [CHANGELOG.md](../CHANGELOG.md) | 按 Keep a Changelog 记录的能力与变更 |
| [SECURITY.md](../SECURITY.md) | 漏洞报告方式与支持范围 |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | 贡献前沟通、提交粒度与检查命令 |
| [LICENSE](../LICENSE) | 代码的 MIT 许可，保留原作者 `saicaca` 版权声明 |

示例与站点文章内容的许可见 `src/config.ts` 的 `licenseConfig`，默认 CC BY-NC-SA 4.0，与代码许可以分开理解。
