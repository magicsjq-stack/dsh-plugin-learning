/**
 * 中文证据徽章 —— Host 端（跑在 Node.js 里）。
 *
 * 这一半做两件事：
 *   1. 往系统提示里加一段要求，让模型把「给界面看的简短步骤说明」
 *      写成简体中文、并带上「为了<目的>：<动作>」格式；
 *   2. 声明三个开关（默认全开），用户可以在 设置 → 通用 里切换。
 *
 * 注意：开着时也只改展示字段，不改变模型的思考语言和回答语言。
 */

import Schema from '@deepseek-ai/schemastery'

export const name = 'zh-evidence'

export const Config = Schema.object({
  chineseSteps: Schema.boolean()
    .default(true)
    .volatile()
    .description('在系统提示里要求工具步骤说明使用简体中文并写明目的'),
  evidenceBadge: Schema.boolean()
    .default(true)
    .volatile()
    .description('在每条回答末尾显示本轮工具证据徽章'),
  purposeLine: Schema.boolean()
    .default(true)
    .volatile()
    .description('在证据明细里显示同一步思考摘录作为「目的」'),
})

export function apply(ctx, config) {
  ctx.inject(['systemPrompt'], (inner) => {
    const order = inner.systemPrompt.getSectionOrder?.('MCP_SERVERS') ?? 100
    ctx.effect(
      () => inner.systemPrompt.section({
        name: 'zh-evidence',
        order,
        interpolate: false,
        // 开关关闭时返回空字符串：系统提示里这一节就等于不存在
        text: () => (config.chineseSteps.get() ? SYSTEM_PROMPT : ''),
      }),
      'zh-evidence.prompt',
    )
  })

  // 本插件在「设置 → 通用」里自带开关界面，不需要设置服务再自动生成表单
  ctx.inject(['settings'], (child) => {
    child.effect(
      () => child.settings.configure({ auto: false }, ctx.fiber),
      'zh-evidence.settings-auto',
    )
  })
}

const SYSTEM_PROMPT = `# 工具步骤说明（界面展示）

调用工具时，凡是仅用于界面展示的简短说明字段：

- 如果该工具的参数里有 \`description\`（例如 pwsh / bash / 终端工具），必须用简体中文写成「为了<目的>：<动作>」的格式：目的在前，说明这一步想弄清什么或推进什么；动作在后，写具体做了什么。例如：「为了确认日志存储格式：检查 zstd 解压支持」。整句不超过约 30 个汉字，不要写英文。
- 其他仅用于展示的字段（如 \`title\`、\`question\`）用简体中文即可。
- 不要把「为了…：」前缀硬加进有实际语义的参数（例如子代理的任务描述 objective / task、提问内容），让它们保持自然的写法。

这条要求只约束上述展示字段，不限制你思考过程（reasoning）和最终回答使用的语言。

This is a strict requirement for the \`description\` field of every tool call: write it in Simplified Chinese as 「为了<目的>：<动作>」.`
