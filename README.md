# DSH 插件开发 · 学习仓库

从零开始学做 DeepSeek Harness（DSH）插件。主线是 **让 DSH 自动操作其他软件**，终点是 **让 AI 按需求帮你画 PCB**。

> 📍 仓库地址：<https://github.com/magicsjq-stack/dsh-plugin-learning>

## 一句话路线

> 读得懂 → 改得动 → 生成得出 → 画得出来

| 阶段 | 能力 | 课程 |
|---|---|---|
| 1. 读得懂 | 看穿文件结构，解析 EDA 工程 | 第 2 课 ✅ |
| 2. 驱动得了 | 启动软件、调用它自己的接口 | 第 3 – 4 课 |
| 3. 生成得出 | 按规则生成原理图 / 封装 / 报表 | 第 5 课 |
| 4. 画得出来 | 按需求自动出图（长期目标） | 之后 |

> ⚠️ 说实话：第 4 阶段没有"一键完成"。专业 EDA 的自动画图，本质是第 1–3 阶段能力都齐了之后的组合应用。先把前三个阶段走通，比直接冲终点靠谱得多。

## 进度表

| # | 课程 | 学到什么 | 代码 | 状态 |
|---|---|---|---|---|
| 1 | [第一个插件：Hello DSH 徽章](docs/01-第一个插件.md) | 插件包结构、Host/Client 两端、插槽 | `plugins/hello-dsh` | ✅ 完成 |
| 2 | [让插件会干活：写一个工具](docs/02-第一个工具.md) | 注册工具、参数校验、返回结构、错误处理 | `plugins/eda-peek` | ✅ 完成 |
| 3 | [让 DSH 调用外部程序](docs/03-调用命令行.md) | `spawn`、JSON 信封、超时与失败、安全边界 | `plugins/eda-cli` | ✅ 代码完成，待真机验证 |
| 4 | [建工程、放器件](docs/04-建工程放器件.md) | `openProject`、`createSchematic`、器件放置与读回验证 | 脚本运行 | 🚧 画布视觉待确认 |
| 5 | 连线与网表 | `WIRE`、`SCH_Netlist`、连通性验证 | — | ⬜ 待开始 |
| 6 | 实战 + 发布 | 端到端流程、打包上架 | — | ⬜ 待开始 |
| 实战 | [中文步骤说明 + 证据徽章](docs/05-中文步骤与证据徽章.md) | 系统提示段、列表插槽、`useChat` 标准属性、locale 服务 | `plugins/zh-evidence` | ✅ 已安装 |
| 实战 | [MBTI 圆桌：两段式 + 可解释打分](docs/06-MBTI圆桌.md) | `ctx.llm.stream` 并行调用、维度公式打分、工具 `output` 契约、圆桌会议、聊天徽章、右侧栏页面 | `plugins/mbti-roundtable` | ✅ 0.2.1 已安装（徽章/面板待页面刷新） |
| 实战 | [会话邮差：异步派单到已有会话](docs/07-会话邮差.md) | `sessionController.prompt`、`sessionQuery` 事件查询、新建工作区、派单前需求对齐（expectation） | `plugins/session-postman` | ✅ v0.2.1 冒烟通过 |

> 状态：✅ 已完成　🚧 进行中　⬜ 待开始。每完成一课提交一次 commit。

## 目录说明

```
插件开发/
├─ README.md                ← 你正在看的这一页
├─ docs/                    ← 每课一份讲义
│  ├─ 01-第一个插件.md
│  ├─ 02-第一个工具.md
│  ├─ 03-调用命令行.md
│  ├─ 04-建工程放器件.md
│  ├─ 05-中文步骤与证据徽章.md
│  ├─ 06-MBTI圆桌.md
│  └─ 07-会话邮差.md
├─ hardware/                ← 硬件连接记录模板
└─ plugins/                 ← 每个插件都是一个独立的 npm 包
   ├─ hello-dsh/            ← 第 1 课：界面徽章
   ├─ eda-peek/             ← 第 2 课：文件探针（看懂文件结构）
   ├─ eda-cli/              ← 第 3 课：调用嘉立创EDA 专业版命令行
   ├─ zh-evidence/          ← 实战：中文步骤说明 + 证据徽章
   ├─ mbti-roundtable/      ← 实战：MBTI 圆桌（16 型粗筛 + 性格细析）
   └─ session-postman/      ← 实战：会话邮差（异步派单到其他会话）
```

## 怎么安装自己的插件

**方式一**：DSH 的 **插件** 面板 → **添加插件** → 选中某个插件**文件夹**（例如 `plugins/eda-peek`）。

**方式二**：让我用插件管理工具帮你装（整个 DSH 生效，可随时卸载）。

> 装完新插件后，**要开一个新对话**，新工具才会出现在 AI 的工具列表里。

## 日常操作

每课结束，三条命令记进度：

```powershell
git add .
git commit -m "第 N 课：..."
git push
```

| 想干什么 | 命令 |
|---|---|
| 看我一步步怎么改的 | `git log --oneline`、`git show` |
| 代码改坏了，退回上次提交 | `git checkout .`（放弃**未提交**的改动） |
| 看当前改了什么 | `git status`、`git diff` |
| 忘了推没推 | `git status`（出现 `ahead` 就是没推） |
