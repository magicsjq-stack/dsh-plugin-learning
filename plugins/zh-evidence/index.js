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

const SYSTEM_PROMPT = `# 界面步骤说明使用简体中文

调用任何工具时，凡是用于界面展示的简短说明字段（例如 description、title、objective、task、question 等），一律用简体中文填写，不要用英文；保持简短（通常不超过 20 个汉字）。

这条要求只约束这些展示字段，不改变你思考过程（reasoning）和最终回答使用的语言。`
