# Arkiri

一个用 Astro 构建的个人博客框架。

界面风格、字体、布局和样式维护约定见 [UI 文档](docs/UI.md)。

## 功能

- 阅读布局：顶部导航，宽屏主栏与右侧目录/小组件，窄屏单栏。
- 主题两态：默认浅色，单按钮切换，无「跟随系统」，刷新保持。
- 中英切换：界面文案在构建时双语渲染，切换只改 `<html data-ui-lang>`，不重新加载、不复制路由；文章正文不翻译。
- 目录吸顶：文章页右栏只保留目录，随滚动停留；首页/归档/关于保留侧栏小组件。
- 换页动效：单页跳转只播一次快门动画（出站阶段无动画）。
- 搜索：Pagefind 全文检索；RSS 与 sitemap 由 Astro 生成。

## 开发

```bash
pnpm install
pnpm dev       # 本地开发
pnpm build     # 构建到 dist/（含 Pagefind 索引）
pnpm preview   # 预览构建产物
```

部署域名在 `astro.config.mjs` 的 `site` 里改。

## 项目结构

```
docs/
  UI.md              UI 风格、字体与样式维护约定
src/
  components/        界面组件（ef/ 为首页展示组件，widget/ 为侧栏与设置组件）
  content/           文章、关于页等 Markdown 内容（保留中文写作与格式指南）
  layouts/           Layout.astro（全局外壳）与 MainGridLayout.astro（主栏与页边栅格）
  pages/             路由：首页分页、文章、归档、关于、RSS、sitemap
  styles/            endfield.css（本地基础样式）、endfield-project.css（项目覆盖）、
                     fonts-harmonyos.css、markdown 与过渡样式
public/
  fonts/             HarmonyOS Sans 分片字体及历史 Saira 资源（不再加载）
  contours/          背景等高线 SVG
```

## 致谢与许可

- 本项目基于 [Fuwari](https://github.com/saicaca/fuwari)（MIT）开发，沿用其博客基础能力，并重做了界面与交互。原作者版权与许可声明保留在仓库的 `LICENSE` 中。
- 早期界面设计与基础样式参考 [endfield-ui skill](https://github.com/hhikr/endfield-ui-skill)，后续按本项目的 [UI 约定](docs/UI.md)独立维护。
- 字体：Outfit（OFL，许可证随 Fontsource 包提供）、HarmonyOS Sans（Huawei Device Co., Ltd.，见 `public/fonts/harmonyos-sc/LICENSE.txt`）。
- 本站内容与代码：见仓库 `LICENSE`。
