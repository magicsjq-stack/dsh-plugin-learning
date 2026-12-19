# 会话邮差

把任务**异步派给「固定工位」**：工位就是你在这个 DSH 里已有的某个会话（例如“数据库开发”工作区里的一个对话）。
主控会话说一声，插件就把任务写进那个会话；你或主控之后再来查结果。

> ⚠️ 派单等于**以你的名义往目标会话发送一条用户消息**。目标会话会像正常对话一样开始干活，
> 它的历史里会多出这条消息，它的 AI 回复也会留在那里。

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
```

- `workstations`：**工位名 → 会话 id**（必填）。
- `replyChars`：返回给主控的回复最多保留多少字（默认 4000）。
- 改完配置后要**重新加载插件**（插件管理里禁用再启用，或重启 DSH）才会生效。
- 不知道会话 id？在对话里让 AI 调用 `session_postman` 的 `action: "scan"`，它会列出最近的非子智能体会话（标题、目录、id、是否运行中）。

## 工具 `session_postman`

| action | 作用 | 关键参数 |
|---|---|---|
| `list` | 列出已配置工位 + 对应会话（标题、目录、是否正在跑任务）+ 未完成的派单 | — |
| `scan` | 列出最近的非子智能体会话，方便挑会话 id | `limit`（1–60，默认 20） |
| `send` | **异步派单**：向目标会话写入一条用户消息，立即返回 `dispatchId` | `workstation`、`task` |
| `check` | 查询派单状态；完成（或出错）时返回目标会话这一轮的最终文本回复 | `dispatch_id`（省略则列最近派单） |

**典型用法**

```
主控：先 session_postman(list) 看有哪些工位
主控：session_postman(send, workstation="数据库开发", task="完整的任务说明……")  → 返回 dispatchId
（主控去干别的，或者等用户问“好了吗”）
主控：session_postman(check, dispatch_id="D-…") → pending / done(带 reply) / error
```

## 它是怎么实现的

- 用 `ctx.sessionController.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: task }] }, signal)`
  把任务写进目标会话。目标会话如果没在运行，`prompt` 会自动恢复（resume）它；
  如果是子智能体拥有的会话，Host 会拒绝。
- 每条派单随机生成一个 `requestId`；Host 会把它记在目标会话 `user/message` 事件的 `source.rpcId` 里。
- `check` 先用 `ctx.sessionQuery.listEvents()`（轻量）看发送之后有没有 `turn/end`；
  有的话再 `readSession()` 读完整事件，按 `rpcId` 找到我们的消息，再找它后面的 `turn/end`，
  最后取这一轮中最后一条含文本的 `assistant/message` 作为回复。

## 限制

- **派单记录只在插件内存里**：插件/DSH 重启后，旧的 `dispatchId` 会失效（消息本身仍留在目标会话里）。
- `send` 只是“写进收件箱/队列”，不代表目标会话已经完成；完成要看 `check`。
- 目标会话正在忙时消息会排队；正在被用户使用时会和用户的输入混在一起——建议只在固定工位上派单，别对正在手动使用的会话派单。
- 任务文本必须自包含：**目标会话看不到主控会话的上下文**。
- 只支持派给配置里的固定工位；不支持任意会话、不支持群发。
- 依赖 Host 服务 `ctx.sessionController` 和 `ctx.sessionQuery`（随 DSH 一起提供，不是公开文档化 API，升级 DSH 后可能需要调整）。
