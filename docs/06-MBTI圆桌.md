# 第 6 课：MBTI 圆桌（两段式 + 可解释打分）

> 需求：你是 INFP，但研究生阶段的工作更适合别的人格。所以要做的是
> **先给 16 型粗筛打分 → 取排名靠前的人格独立细析**，而不是让 16 个全聊一遍。
> 代码在 `plugins/mbti-roundtable/`。

---

## 一、流程

```
你：用 MBTI 分析一下我的研究生工作
        ↓
主 AI 调用工具 mbti_roundtable(topic, top_n?, include_guard?)
        ↓
① 粗筛：1 次模型调用 → 只给「事情」的 6 个维度需求打分（0–5）
② 公式（v0.3 起）：z_i = (亲和度_i − 该类型均值) ÷ 该类型标准差；score = 50 + 20 × Σ(z_i × 需求_i) ÷ Σ需求_i，16 型排名
③ 选人：前 top_n（默认 4）+ 保底 INFP（默认开，可关）
④ 细析：每个入选人格独立并行调用 1 次模型，互不可见
⑤ 返回：工作画像、16 型排名、5 份细析 → 主 AI 写最终汇总
```

## 二、为什么用「维度公式」而不是让模型直接打分

- **可解释**：每个类型的分数能拆成“哪个维度贡献大”，排名表直接附上主要得分来源；
- **可复现**：工作需求分不变，公式的分数完全一样；
- **可调**：改 6 个维度、改权重、改 16 型的亲和度表，都能自己校准。

6 个维度：结构规划 / 细节执行 / 人际沟通 / 创意探索 / 逻辑分析 / 行动推进；
16 型亲和度表写在 [personas.js](plugins/mbti-roundtable/personas.js)。

## 三、模型调用细节

- 工具在 Host 端运行，`execute(args, exec)` 能拿到当前会话的 agent，从中读 `provider/model`，
  保证子调用和对话用同一个模型；
- 用 `ctx.llm.stream({ provider, model, system, messages, maxTokens, signal })`；
- 流式块里取 `text-delta`（`block-end` 兜底），最后取 `finish.reason` 判断成败；
- 单个人格失败只在自己的结果里标 `error`，不影响其他人格；
- 每个子调用有超时（粗筛 120 秒，细析 180 秒），并跟随工具取消信号。

## 四、实机结果（deepseek-flash，研究生工作示例）

| 排名 | 类型 | 分数 |
|---|---|---|
| 1 | ENTJ 指挥官 | 78.3 |
| 2 | INTJ 建筑师 | 77.4 |
| 3 | ESTJ 总经理 | 71.3 |
| 4 | ENFJ 主人公 | 69.6 |
| 5 | ISTJ 物流师 | 69.6 |
| … | … | … |
| 15 | INFP 调停者 | 56.5 |

细析：前 4 名 + 保底 INFP（共 5 份）。工作画像的六维需求分为：结构 4、细节 5、人际 2、创意 4、逻辑 5、行动 3。

## 五、踩过的坑（重要）

**`tools.register` 必须带 `output: { schema, render }`**，否则会抛
`TypeError: tool "xxx" must declare output { schema, render, presentationMeta? }`，
注册失败且插件条目仍显示 active。之前写的 `eda_peek`、`eda_cli` 也因此一直没真正出现在工具列表里——这次一起补上了。

- `schema` 是返回值的 JSON Schema；
- `render(args, value)` 返回 `[{ type: 'text', text: '…' }]`，是给模型看的文本；
- 排查这类问题的办法：**看会话日志里的 `request/header` 的 `tools` 列表**，
  比插件面板的 active 状态更可信。

## 六、限制

- 分数是“刻板映射 + 一套自定公式”，不是心理测评；
- 每次调用约 1 + 细析人数 次额外模型请求（默认 5 次左右），成本约普通回答的 5~6 倍；
- 并列同分按类型字母顺序排列；
- 细析请求不带工具、不写会话日志；子智能体等工具本次未加入。

## 七、v0.2：圆桌会议 + 聊天徽章

### 讨论后确定的规则

- 评分完再开圆桌：**前 2 名主讲**，其余 3 人（含保底 INFP）只当**评议员**（≤80 字短评）；
- **复用上次评分里的细析当“初评”**（不重新调用），然后评议员短评（3 次并行）→ 主讲回应（2 次并行）；
- 圆桌新增 **5 次**调用；如果插件缓存丢了（重启过），回退为：只为主讲现场生成初评（2 次）+ 评议 3 + 回应 2 = 7 次；
- 最后主 AI 写总结（共识、分歧、建议）。

### 实现要点

- 工具输出用 `presentationMeta(args, value)` 把结构化数据写进工具结果的 `meta`；
  实测会话日志里：评分 meta 约 2145 字节、圆桌 meta 约 3967 字节；
  客户端聊天快照里 `tool-call` 节点的 `data.root`（`kind: 'tool-result'`）能直接读到 `meta`。
- Host 端按 `exec.agent.session.id` 在插件内存里缓存上次评分（含细析），供圆桌工具复用。
- 客户端在 `conversation.chat.turnTail` 注册徽章（id `mbti-roundtable`，order 55，与 zh-evidence 并存）：
  - 读本轮出现的 `mbti-rating` / `mbti-meeting` meta；
  - 展开卡片显示六维需求条、16 型排名条、评议与回应；
  - “开圆桌会议”按钮用会话标准属性 `inputActions.setDraft(text)` + `inputActions.submit()` 把请求发进当前会话。
- 工具返回值（含 `presentationMeta`）都必须是 **lossless JSON**，不能有 `undefined` 字段（又踩了一次）。
- 新装/更新客户端插件后要 **Ctrl+R 刷新界面** 才会加载徽章。

### 实测

- 冒烟：评分 6 次调用 + meta 完整；圆桌复用 5 次 / 无缓存回退 7 次；单人失败隔离；假 React 渲染徽章 + 按钮写入输入框通过。
- 真机（研究生工作）：评分 6 次 → 圆桌复用细析 5 次（ENTJ、INTJ 主讲；ENTP、ENFJ、INFP 评议），全部有内容。
- 用户侧验证：刷新页面后徽章显示、展开、点击“开圆桌会议”。

## 八、v0.2.1：右侧栏 MBTI 页面

- 右侧栏标签页类型：`ctx.sidebarRightTabs.register({ id, kind: 'mbti', title, guide })`；
  页面主体用 `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: <id> })`（key 必须是标签类型的 id）；
  打开：`ctx.sidebarRight.openTab('mbti')`（未展开时先 `toggleExpanded()`）。
- 引导页入口：`guide: [{ id, order, title, description }]`，右侧栏「+」里会出现条目。
- 面板读取整段会话的 meta（`useChat` 里遍历 `snapshot.nodes`），显示：
  最近一次评分（需求、16 型排名、**细析全文**，点 `<details>` 展开）+ 全部圆桌记录 + 开圆桌按钮。
- 为让面板能显示细析，给 `presentationMeta` 增加了 `details`（5 段细析文本）。
- 徽章上新增“打开 MBTI 面板”按钮（注册 `inject` 返回 `openPanel`，闭包调右侧栏服务）。
- 注意：客户端包在 package.json 的 `dsh.client.inject` 里加了
  `@deepseek-ai/dsh-client-ui-sidebar-right`，模块 `inject` 列表加了 `sidebarRight`、`sidebarRightTabs`。
- 同样需要 Ctrl+R 刷新页面加载新客户端代码。

### 踩坑：`snapshot.nodes` 不是 Map

`useChat` 快照里的 `nodes` 是 `ChatNodeStore`（有 `get(key)`、`values()`，**没有 `forEach`**）；
面板一开始对它调用 `forEach`，加载时就抛错，表现为“点右侧 MBTI 什么也看不到”。
正确做法：按 `snapshot.order`（节点 key 的顺序列表）遍历，再用 `snapshot.nodes.get(key)` 取节点。
徽章那边本来就是 `get()`，所以没受影响。

## 九、v0.3.0：去掉“整体水平高”的偏差（Z 分公式）

- 现象：每次评分高的总是那几个人格。查表发现原公式用了亲和度的**绝对水平**，
  而各类型六维平均差很多（ENTJ 4.00 最高、INFP/ISFP 2.83 最低），
  于是 ENTJ 在模拟的 8 个话题里全部第一。
- 新公式：每个类型先把 6 个亲和度对自己做 z 分数（减自身均值、除自身标准差），再按需求加权：
  `score = 50 + 20 × Σ(z_i × 需求_i) ÷ Σ需求_i`
  - 50 ≈ 与该类型自身平均水平相当；>50 需求命中它的相对强项；<50 命中弱项；
  - 排序按四舍五入到 1 位小数后的分数，再按类型字母序（避免浮点误差导致并列乱序）。
- 试算（假服务固定需求分）：学术研究 INTP 53.9/ISTP 53.7/INTJ 53.4/INFP 51.3；
  软件开发 INTJ 54.4/INTP 53.6/ISTP 52.4/ISTJ 51.0；销售 ESFP 55.5/ENFJ 55.1/ESFJ 54.7/ESTP 54.5；
  艺术设计 ISFP 56.5/ENFP 55.2/INFP 55.2/ENTP 54.0；数据校对 ISTJ 58.9/ISTP 56.0/ISFJ 55.9/ESTJ 54.9。
- 注意：分数区间变窄（约 45–60），含义从“绝对匹配度”变成“相对自身强项的匹配度”；
  6 个需求分完全相同的话所有类型都是 50 分。
- 旧评分结果（对话历史里的旧徽章/旧 meta）保持不变；只影响新评分。

## 十、v0.3.1：右侧面板按时间取最新评分

- 现象：右侧面板只显示最早那次评分，后续新评分不更新。
- 查日志确认 meta 都在（共 5 条，最新是 Z 分公式那次），说明是面板读取/排序问题。
- 修复（client.js）：
  - 不再依赖 `snapshot.order` 的位置，改为遍历 `snapshot.nodes.values()`（包含全部节点），
    并用工具结果自带的 `root.time`（缺省退回 `anchorSeq`）排序；
  - 取时间最新的 `mbti-rating` 作为“最新评分”，圆桌按时间升序后倒序显示；
  - 面板直接 `useChat((state) => state)` 取整个快照，自己计算；
  - 面板顶部显示“已读取 N 次评分，最新一次在 月/日 时间”，方便确认是否更新。
- 冒烟测试：乱序/只含 values() 的快照能选到最新评分；模拟追加新快照后能切换到新评分。
- 仍需 Ctrl+R 刷新页面加载新的客户端代码。
