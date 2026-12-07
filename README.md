# DSH 插件开发 · 学习仓库

从零开始学做 DeepSeek Harness（DSH）插件。每一课都有**能跑起来的代码**，不是光看理论。

## 进度表

| # | 课程 | 学到什么 | 状态 |
|---|---|---|---|
| 1 | [第一个插件：Hello DSH 徽章](docs/01-第一个插件.md) | 插件包的 6 个文件、Host/Client 两端、插槽 | ✅ 已完成 |
| 2 | 让徽章会变：文字、颜色、时间 | Locale、React 组件的状态 | ⬜ 待开始 |
| 3 | 让插件"会干活"：注册一个工具 | Agent 工具、`inject`、参数校验 | ⬜ 待开始 |
| 4 | 给插件加设置项 | `Config` schema、读配置 | ⬜ 待开始 |
| 5 | 拆解你自己的 `multisim-toolkit` | 读懂 6 万字符大插件的结构 | ⬜ 待开始 |
| 6 | 分享与发布 | 图标、详情页、打包、GitHub Release | ⬜ 待开始 |

> 状态：✅ 已完成　🚧 进行中　⬜ 待开始
> 每完成一课就提交一次 commit，进度和代码演进都能在 GitHub 上看到。

## 现在的成果

`plugins/hello-dsh/` 是一个真实可安装的 DSH 插件，装上后会在消息输入框下方显示一枚徽章。

## 目录说明

```
插件开发/
├─ README.md              ← 你正在看的这一页（进度总览）
├─ docs/                  ← 每课一份讲义
│  └─ 01-第一个插件.md
└─ plugins/
   └─ hello-dsh/          ← 第一课的插件源码（就是一个 npm 包）
      ├─ package.json     ← 身份卡：叫什么、入口在哪
      ├─ cordis.patch.yml ← 安装说明：告诉 DSH 加载谁
      ├─ index.js         ← Host 端（服务端）入口
      ├─ client.js        ← Client 端（界面）代码
      ├─ locale/          ← 中英文标题和描述
      ├─ docs/DETAIL.md   ← 插件详情页
      └─ icon.svg         ← 插件图标
```

## 怎么安装自己的插件

**方式一（推荐，也是本次用的）**：在 DSH 里打开 **插件 / Plugins** 面板 → **添加插件** → 选择
`plugins/hello-dsh` 这个**文件夹**。

**方式二**：让我用插件管理工具帮你装（装完整个 DSH 都会生效，可随时卸载）。

装完效果：打开一个新对话，输入框下方出现 `● 插件开发 · Day 1`。

## 这个仓库怎么用

1. 每课结束提交一次：`git add . && git commit -m "第 N 课：..."`。
2. 想看自己怎么一步步改出来的：`git log --oneline`、`git show`。
3. 代码改坏了想回到上一课：`git checkout .`（放弃未提交的改动）。
