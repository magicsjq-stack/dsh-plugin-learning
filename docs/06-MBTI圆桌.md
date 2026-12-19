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
② 公式：score = Σ(亲和度 × 需求) ÷ (5 × Σ需求) × 100，16 型排名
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
