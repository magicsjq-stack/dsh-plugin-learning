# EDA 命令行

把嘉立创EDA 专业版的官方命令行客户端接到 DSH 上。

## 它做什么

注册一个 `eda_cli` 工具，用 Node 的 `spawn` 启动 `lceda-pro.exe`，把参数传进去，读回输出并解析成 JSON。

| action | 实际执行的命令 | 用途 |
|---|---|---|
| `doctor` | `lceda-pro doctor` | 检查装没装、连不连得上 |
| `help` | `lceda-pro --help` | 命令全表（第一行就是版本号） |
| `sessions` | `lceda-pro session list` | 列出打开的编辑器窗口和 session id |
| `invoke` | `lceda-pro invoke --session … --code-file …` | 在活着的编辑器里执行 JS |
| `run` | 你给的 `args_raw` 原样传入 | `open` / `mode` / `doc` / `format` 等 |

> 注意：这个 CLI **没有 `--version` 参数**，查版本要用 `help`（`--help` 输出的第一行是 `JLCEDA Pro <版本号>`）。

`invoke` 的代码会先写进一个临时文件，再用 `--code-file` 传过去——因为命令行长度上限约 32 KB，长脚本直接传参会被系统拒绝。

## 为什么用 Node 的 spawn，而不是 PowerShell

官方文档明确说：在 PowerShell 里直接 `& lceda-pro --help` **抓不到输出**（这是该程序的一个已知行为）。Node 的 `spawn` 走管道读 stdout，没有这个问题。

所以这个工具用 `spawn(exe, argv)`，并设置 `windowsHide: true`，不弹黑框。

## 怎么用

装好插件、开个新对话，然后：

> 用 eda_cli doctor 看看专业版连得上吗。

或者驱动它开工程：

> 用 eda_cli 执行 `open --path D:/proj/Board.eprj --headless true`。

## 可执行文件怎么找

按这个顺序：

1. 环境变量 `LCEDA_PRO_EXE` 指定的路径（测试或非标准安装位置）
2. 常见安装位置（`D:\Program Files\EDA\lceda-pro\`、`C:\Program Files\lceda-pro\` 等）
3. `PATH` 里的 `lceda-pro.exe` / `easyeda-pro.exe`

都找不到时，报错会直接告诉你"请先安装/修复嘉立创EDA 专业版"。

## 限制

- 只会启动嘉立创EDA 专业版本身，不会执行任意程序。
- 默认 60 秒超时，`open` / `invoke` 这类命令建议显式传 `timeout`。
- 输出超过 8000 字符会截断，并标注总长度。
- 不解析业务字段：`result` 里是原样返回的 JSON 信封，具体字段由 CLI 决定。
