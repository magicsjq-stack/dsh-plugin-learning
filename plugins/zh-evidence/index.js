/**
 * 中文证据徽章 —— Host 端（跑在 Node.js 里）。
 *
 * 这一半只做一件事：往系统提示里加一段要求，让模型把「给界面看的简短步骤说明」
 * 写成简体中文。界面上那行 `运行命令 · List docs ...` 的后半截，就来自工具参数里的
 * description / title 这类字段。
 *
 * 注意：这段要求明确写了「不改变思考过程和最终回答的语言」——只改展示字段。
 */

export const name = 'zh-evidence'

export function apply(ctx) {
  // 系统提示服务可能比插件晚就绪，所以等它
  ctx.inject(['systemPrompt'], (inner) => {
    const order = inner.systemPrompt.getSectionOrder?.('MCP_SERVERS') ?? 100
    ctx.effect(
      () => inner.systemPrompt.section({
        name: 'zh-evidence',
        order,
        interpolate: false,
        text: () => SYSTEM_PROMPT,
      }),
      'zh-evidence.prompt',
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
