# 会话邮差

把任务**异步派给「工位」**：工位是你在 DSH 里已有的某个会话（例如“数据库开发”工作区里的一个对话）；
也可以为**新问题新建工作区**：建目录 → 注册成 DSH 工作区 → 在工作区里新建会话 → 派任务。
主控会话说一声，插件就把任务写进那个会话；你或主控之后再来查结果。

> ⚠️ 派单等于**以你的名义往目标会话发送一条用户消息**。目标会话会像正常对话一样开始干活，
> 它的历史里会多出这条消息，它的 AI 回复也会留在那里。
>
> ⚠️ `new_workspace` 会真的在磁盘上建目录并把工作区加进 DSH 侧边栏。
> 规则要求主控**必须先用选择题问过用户**才能调用（见主控 Skill `master-dispatcher`）。

## 配置（profile 的 `cordis.patch.yml`）

给 `session-postman` 条目加 `config`：

```yaml
- id: session-postman
  config:
    workstations:
      - name: 数据库开发
        sessionId: session-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
        description: 负责数据库学习与文档
      - name: 网页开发
        sessionId: session-yyyyyyyy-yyyy-yyyy-yyyy-yyyyyyyyyyyy
    replyChars: 4000
    baseDir: D:\AI_work_space
```

- `workstations`：**工位名 → 会话 id**（必填）。
- `replyChars`：返回给主控的回复最多保留多少字（默认 4000）。
- `baseDir`：`new_workspace` 默认把新工作区建在 `<baseDir>/<名字>`（默认 `D:\AI_work_space`）。
- `pingTimeoutMs`：`new_workspace` 自动做连通性测试时最多等多久，默认 60000 毫秒（5–100 秒）。
- 改完配置后要**重新加载插件**（插件管理里禁用再启用，或重启 DSH）才会生效。
- 不知道会话 id？在对话里让 AI 调用 `session_postman` 的 `action: "scan"`，它会列出最近的非子智能体会话（标题、目录、id、是否运行中）。

## 工具 `session_postman`

| action | 作用 | 关键参数 |
|---|---|---|
| `list` | 列出固定/动态工位 + 对应会话（标题、目录、是否正在跑任务）+ 未完成的派单 | — |
| `scan` | 列出最近的非子智能体会话，方便挑会话 id | `limit`（1–60，默认 20） |
| `ping` | **连通性测试（强制步骤）**：向工位发送固定原文的测试消息，返回 `dispatchId`；`check` 时回复必须包含「会话邮差连通成功」 | `workstation` |
| `send` | **异步派单**：向目标会话写入一条用户消息，立即返回 `dispatchId`（**必须先 ping 通过**） | `workstation`、`task`、**`expectation`（必填）** |
| `check` | 查询派单状态；完成（或出错）时返回目标会话这一轮的最终文本回复 | `dispatch_id`（省略则列最近派单） |
| `new_workspace` | **新建工作区并派单**：建目录 → 注册工作区 → 新建会话 → 自动 ping 通过 → 派任务；新会话记成动态工位 | `name`、`task`、**`expectation`（必填）**、`path`（可选） |

## 连通性测试（必须有的东西）

> 规则是**强制的**：没有通过的连通性测试，`send` 会直接拒绝。

1. 派单前（本插件运行期内首次向某个工位派单）必须先调用：

   ```
   session_postman(action="ping", workstation="数据库开发")
   → dispatchId
   ```

2. 再用 `check` 查结果；目标会话必须只回一句话：

   ```
   会话邮差连通成功
   ```

3. `ping` 通过后，才允许 `send` 到该工位；`check` 的返回里带 `kind: "ping"` 和 `pingPassed: true/false`。
4. `ping` 发的原文是固定常量，插件不会改写（也不套【用户确认的交付要求】模板）：
   `这是一条来自主控会话的连通性测试消息。请只回复一句话：“会话邮差连通成功”。不要读取或修改任何文件，不要调用任何工具，也不要展开其他内容。`
5. `new_workspace` 会在新建会话后**自动**先发这条 ping，等结果通过（最多 `pingTimeoutMs`）才派任务；超时或回复不对会报错，工作区/会话已经建好，可稍后重新 ping。
6. `list` 里会显示每个工位的连通性状态：已通过 / 等待结果 / 未通过 / 未测试。
7. 连通性记录保存在插件内存里：**插件/DSH 重启后需要重新 ping**。

**`expectation`（用户确认的交付要求，必填）**：
主控必须先用 `ask_user_question` 和用户对齐并确认，内容至少包括：
- 交付物形式（文字方案/提纲、文档、代码、图、成品……）；
- 做到什么程度（只出思路 / 方案提纲 / 草稿 / 可直接使用的成品）；
- 不做什么（不写文件、不改代码、不生成图……）；
- 验收标准 / 先做多少（是否先交最小可检查版本）。

缺少 `expectation` 时工具会直接报错，不发送任务。

工具会把 `expectation` 和一段【执行须知】拼在任务正文前面发给目标会话：
- 只做到确认的程度，不要自行升级范围（“出方案”就不要写文件/改代码/生成成品）；
- 需求有歧义或要超范围时，先停下把问题列清楚，不要猜着开工；
- 任务大时先交最小可检查版本，等确认后再继续。

**典型用法**

```
主控：先 session_postman(list) 看有哪些工位
主控：session_postman(send, workstation="数据库开发", task="完整的任务说明……")  → 返回 dispatchId
（主控去干别的，或者等用户问“好了吗”）
主控：session_postman(check, dispatch_id="D-…") → pending / done(带 reply) / error
```

新建工作区（**必须先问用户**）：

```
主控：用 ask_user_question 问：名字？目录（默认 D:\AI_work_space\<名字>）？任务？→ 用户选“确认创建”
主控：先对齐任务卡（交付物/做到什么程度/不做什么/验收）→ 用户选“确认派单”
主控：session_postman(action="new_workspace", name="新课题", task="完整的任务说明……", expectation="用户确认的交付要求")
      → 建目录 → 注册工作区 → 新建会话 → 派单；返回 workspaceId / workspacePath / sessionId / dispatchId
主控：session_postman(check, dispatch_id="D-…") 查结果
```

## 它是怎么实现的

- 用 `ctx.sessionController.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: task }] }, signal)`
  把任务写进目标会话。目标会话如果没在运行，`prompt` 会自动恢复（resume）它；
  如果是子智能体拥有的会话，Host 会拒绝。
- 每条派单随机生成一个 `requestId`；Host 会把它记在目标会话 `user/message` 事件的 `source.rpcId` 里。
- `check` 先用 `ctx.sessionQuery.listEvents()`（轻量）看发送之后有没有 `turn/end`；
  有的话再 `readSession()` 读完整事件，按 `rpcId` 找到我们的消息，再找它后面的 `turn/end`，
  最后取这一轮中最后一条含文本的 `assistant/message` 作为回复。
- `new_workspace` 用到的 Host 服务：
  - `node:fs/promises` 的 `mkdir` 建目录（递归）；
  - `ctx.workspaceRegistry.create(目录, 名字)` 把目录注册成 DSH 工作区（目录必须存在；会出现在左侧栏）；
  - `ctx.sessionController.create({ workspaceId })` 在新工作区里新建会话，返回 `sessionId`；
  - 然后走和 `send` 一样的 `prompt` 派单。
- 新工位是**动态工位**：存在插件内存的 `Map` 里，`list`/`send` 都能用它，但插件重启后消失
  （工作区和会话本身还在，只是插件不再记得这个工位）。

## 限制

- **`expectation` 是硬性必填**：缺了工具就报错，不会发任务；但“用户是否真的确认过”仍靠主控 Skill/工具说明约束，工具无法验证。
- `send` 发给目标会话的用户消息会被拼成：`【用户确认的交付要求】…` + `【任务正文】…` + `【执行须知】…`（会多出约 150 字）。
- **派单记录只在插件内存里**：插件/DSH 重启后，旧的 `dispatchId` 会失效（消息本身仍留在目标会话里）。
- **动态工位也只在插件内存里**：重启后 `list` 里看不到它；要再派单就让用户把会话 id 加进 `config.workstations`，或先用 `scan` 找。
- **`new_workspace` 的“必须先问用户”是规则级约束**：工具说明和主控 Skill 都写了，但工具本身不会验证用户是否真的同意（`confirmed` 参数/前端确认卡片这次没做）。
  工具会拒绝重复的工位名、重复的工作区目录、非法名字、相对路径、缺少任务等输入。
- 新建的工作区会留在 DSH 侧边栏里；删除工作区要在界面里操作（插件没有提供删除动作），目录里的文件也不会被删。
- `send` 只是“写进收件箱/队列”，不代表目标会话已经完成；完成要看 `check`。
- 目标会话正在忙时消息会排队；正在被用户使用时会和用户的输入混在一起——建议只在工位上派单，别对正在手动使用的会话派单。
- 任务文本必须自包含：**目标会话看不到主控会话的上下文**。
- 需要 Host 服务 `ctx.sessionController`、`ctx.sessionQuery`、`ctx.workspaceRegistry`（随 DSH 一起提供，不是公开文档化 API，升级 DSH 后可能需要调整）。
