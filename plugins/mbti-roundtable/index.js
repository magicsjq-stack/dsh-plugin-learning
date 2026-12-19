/**
 * MBTI 圆桌 —— Host 端（跑在 Node.js 里）。
 *
 * 一个两段式的工具：
 *   1) 粗筛：调一次模型，把「事情/工作」翻译成 6 个维度的需求分（0–5）；
 *   2) 打分：用内置的「16 型 × 6 维」表做公式计算并排名；
 *   3) 细析：取前 top_n 名（+ 可关闭的保底 INFP），对每个人格并行各调一次模型，
 *      每人格看不到其他人格的回答；
 *   4) 返回排名 + 细析，交给主 AI 做最终汇总。
 *
 * 注意：这是视角模拟，不是心理测评。
 */

import Schema from '@deepseek-ai/schemastery'
import { DIMENSIONS, PERSONAS } from './personas.js'
import { SCREENING_SYSTEM, buildScreeningUser, buildDetailSystem, buildDetailUser } from './prompts.js'

export const name = 'mbti-roundtable'

export const Config = Schema.object({
  guardType: Schema.string()
    .default('INFP')
    .description('排名不在前 topN 时也默认加入细析的人格类型；留空则关闭'),
  topN: Schema.natural().min(1).max(16).default(4).description('默认细析人数'),
  detailChars: Schema.natural().min(80).max(2000).default(400).description('每份细析的篇幅上限（字）'),
})

export function apply(ctx, config) {
  ctx.inject(['tools', 'llm'], (inner) => {
    ctx.effect(() => inner.tools.register(makeTool(inner.llm, config)), 'mbti-roundtable.tool')
  })
}

/* -------------------------------- 工具定义 -------------------------------- */

function makeTool(llm, config) {
  return {
    name: 'mbti_roundtable',
    description:
      'Simulate an MBTI round table on one topic (a job, project, decision or situation). '
      + 'Step 1: one short model call rates the topic’s demand on six work dimensions (structure, detail, people, creative, logic, action). '
      + 'Step 2: a fixed 16-type × 6-dimension affinity table turns the demand into a 0–100 fit score for all 16 types, deterministically. '
      + 'Step 3: the top N types (default 4; plus the guard type, INFP by default, when it did not make the top N) each write an independent analysis in parallel. '
      + 'Returns the work profile, the full 16-type ranking with scores, and the detailed analyses; synthesize consensus, differences and any fit gap in your reply. '
      + 'Use it when the user asks which MBTI types suit a job/situation or wants MBTI perspectives on one thing. '
      + 'This is perspective simulation, not psychological assessment.',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description:
            'The thing to analyze, in clear detail: the job/project/decision, its tasks, environment and constraints. '
            + 'When the user talks about their own work, summarize what they actually do into a self-contained description.',
        },
        top_n: {
          type: 'integer',
          description: 'How many top-ranked types get a detailed analysis (1–16). Omit to use the plugin setting (default 4).',
          minimum: 1,
          maximum: 16,
        },
        include_guard: {
          type: 'boolean',
          description: 'Whether to include the guard type (INFP by default) in the detailed analyses even if it is not in the top N. Default true.',
          default: true,
        },
      },
      required: ['topic'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          model: { type: 'string' },
          workProfile: { type: 'object' },
          ranking: { type: 'array', items: { type: 'object' } },
          selected: { type: 'array', items: { type: 'string' } },
          guardAdded: { type: 'string' },
          details: { type: 'array', items: { type: 'object' } },
        },
        required: ['model', 'workProfile', 'ranking', 'selected', 'guardAdded', 'details'],
        additionalProperties: false,
      },
      render(_args, value) {
        const lines = []
        lines.push(`【MBTI 圆桌】模型：${value.model}`)
        lines.push('')
        lines.push('工作画像（六维需求分 0–5）：')
        if (value.workProfile?.summary) lines.push(`  概括：${value.workProfile.summary}`)
        for (const dim of value.workProfile?.demand || []) {
          lines.push(`  - ${dim.label}：${dim.score}/5${dim.reason ? `（${dim.reason}）` : ''}`)
        }
        lines.push('')
        lines.push('16 型匹配排名（公式计算）：')
        value.ranking.forEach((item, index) => {
          lines.push(`  ${index + 1}. ${item.type} ${item.nickname} — ${item.score} 分（主要来源：${(item.drivers || []).join('、')}）`)
        })
        lines.push('')
        lines.push(`进入细析：${value.selected.join('、')}${value.guardAdded ? `（${value.guardAdded} 为保底加入）` : ''}`)
        for (const detail of value.details || []) {
          lines.push('')
          lines.push(`=== ${detail.type} ${detail.nickname}（${detail.score} 分${detail.guard ? '，保底' : ''}）===`)
          if (detail.error) lines.push(`[细析失败] ${detail.error}`)
          else lines.push(detail.analysis || '（空）')
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    timeoutMs: 480000,
    isConcurrencySafe: () => true,

    async execute(args, exec) {
      const topic = String(args?.topic ?? '').trim()
      if (!topic) throw new Error('mbti_roundtable: topic is required')
      if (topic.length > 12000) throw new Error('mbti_roundtable: topic is too long (max 12000 characters)')

      const route = resolveRoute(exec)
      if (!route) throw new Error('mbti_roundtable: could not determine the model route (provider/model) for this session')

      const settings = config || {}
      const topN = clampInt(args?.top_n, clampInt(settings.topN, 4, 1, 16), 1, 16)
      const includeGuard = args?.include_guard !== false
      const detailChars = clampInt(settings.detailChars, 400, 80, 2000)
      const guardType = typeof settings.guardType === 'string' ? settings.guardType.trim().toUpperCase() : 'INFP'

      // ① 粗筛：只评「事情」，不评人格
      const screeningText = await callModel(llm, route, {
        system: SCREENING_SYSTEM,
        user: buildScreeningUser(topic),
        maxTokens: 2000,
        signal: exec?.signal,
        timeoutMs: 120000,
      })
      const profile = parseScreening(screeningText)

      // ② 公式打分 + 排名
      const ranked = rankAll(profile.demand)

      // ③ 选人：前 topN 名 + 保底类型
      const selected = ranked.slice(0, topN).map((item) => ({ ...item, guard: false }))
      let guardAdded = null
      if (includeGuard && guardType && PERSONAS[guardType]) {
        if (!selected.some((item) => item.type === guardType)) {
          const fallback = ranked.find((item) => item.type === guardType)
          if (fallback) {
            selected.push({ ...fallback, guard: true })
            guardAdded = guardType
          }
        }
      }

      // ④ 细析：每个人格独立并行调用
      const details = await Promise.all(selected.map(async (item) => {
        const persona = PERSONAS[item.type]
        try {
          const analysis = await callModel(llm, route, {
            system: buildDetailSystem(item.type, persona, detailChars),
            user: buildDetailUser(topic, profile.summary),
            maxTokens: Math.min(6000, Math.max(1500, detailChars * 4)),
            signal: exec?.signal,
            timeoutMs: 180000,
          })
          return {
            type: item.type,
            nickname: item.nickname,
            score: item.score,
            guard: item.guard,
            analysis,
          }
        } catch (error) {
          return {
            type: item.type,
            nickname: item.nickname,
            score: item.score,
            guard: item.guard,
            error: error?.message || String(error),
          }
        }
      }))

      return {
        model: route.model,
        workProfile: {
          summary: profile.summary,
          demand: DIMENSIONS.map((dim) => ({
            key: dim.key,
            label: dim.label,
            score: profile.demand[dim.key],
            reason: profile.reasons[dim.key] || '',
          })),
        },
        ranking: ranked.map(({ type, nickname, score, drivers }) => ({ type, nickname, score, drivers })),
        selected: selected.map((item) => item.type),
        guardAdded: guardAdded || '',
        details,
      }
    },
  }
}

/* -------------------------------- 小工具/逻辑 ------------------------------- */

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** 从工具执行上下文里取当前会话的模型路由。 */
function resolveRoute(exec) {
  try {
    const config = exec?.agent?.session?.requestHeader?.()?.config
    if (config && typeof config.provider === 'string' && typeof config.model === 'string') {
      return { provider: config.provider, model: config.model }
    }
  } catch {
    // 读不到就试下面的后备
  }
  const options = exec?.agent?.options
  if (options && typeof options.provider === 'string' && typeof options.model === 'string') {
    return { provider: options.provider, model: options.model }
  }
  return null
}

/** 调用一次模型，返回纯文本。 */
async function callModel(llm, route, { system, user, maxTokens, signal, timeoutMs }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('调用超时')), timeoutMs)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal

  const parts = new Map()
  let finish
  try {
    const stream = llm.stream({
      provider: route.provider,
      model: route.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      maxTokens,
      signal: combined,
    })
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta') {
        parts.set(chunk.index, (parts.get(chunk.index) || '') + chunk.text)
      } else if (chunk.type === 'block-end' && chunk.block && chunk.block.type === 'text') {
        parts.set(chunk.index, chunk.block.text)
      } else if (chunk.type === 'finish') {
        finish = chunk.reason
      }
    }
  } finally {
    clearTimeout(timer)
  }

  if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
    const failure = finish.failure || {}
    const code = failure.code ? ` [${failure.code}]` : ''
    throw new Error(`模型调用${finish.kind === 'aborted' ? '被中断' : '失败'}${code}：${failure.message || '无详情'}`)
  }
  if (finish && finish.kind === 'tool-calls') {
    throw new Error('模型错误地发起了工具调用')
  }

  const text = [...parts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value)
    .join('')
    .trim()
  if (!text) throw new Error('模型没有返回文本')
  return text
}

function extractJson(text) {
  const trimmed = String(text).trim()
  const stripped = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try {
    return JSON.parse(stripped)
  } catch {
    // 继续尝试截取第一个 { 到最后一个 }
  }
  const start = stripped.indexOf('{')
  const end = stripped.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(stripped.slice(start, end + 1))
    } catch {
      // 落到下面抛错
    }
  }
  throw new Error(`粗筛结果不是有效 JSON：${stripped.slice(0, 160)}`)
}

function parseScreening(text) {
  const json = extractJson(text)
  const demand = {}
  let total = 0
  for (const dim of DIMENSIONS) {
    const value = Number(json?.demand?.[dim.key])
    const score = Number.isFinite(value) ? Math.max(0, Math.min(5, Math.round(value))) : 0
    demand[dim.key] = score
    total += score
  }
  if (total === 0) throw new Error('粗筛没有给出有效的工作需求分（全为 0）')

  const reasons = {}
  for (const dim of DIMENSIONS) {
    const reason = json?.reasons?.[dim.key]
    reasons[dim.key] = typeof reason === 'string' ? reason.trim().slice(0, 200) : ''
  }
  const summary = typeof json?.summary === 'string' ? json.summary.trim().slice(0, 500) : ''
  return { summary, demand, reasons }
}

function scorePersona(persona, demand) {
  let demandTotal = 0
  let weighted = 0
  const drivers = []
  for (let i = 0; i < DIMENSIONS.length; i += 1) {
    const dim = DIMENSIONS[i]
    const need = demand[dim.key] || 0
    const affinity = persona.affinity[i] || 0
    demandTotal += need
    weighted += affinity * need
    if (need > 0 && affinity > 0) drivers.push({ label: dim.label, contribution: affinity * need })
  }
  const raw = demandTotal === 0 ? 0 : (weighted / (5 * demandTotal)) * 100
  drivers.sort((a, b) => b.contribution - a.contribution)
  return {
    raw,
    score: Math.round(raw * 10) / 10,
    drivers: drivers.slice(0, 2).map((item) => item.label),
  }
}

function rankAll(demand) {
  return Object.entries(PERSONAS)
    .map(([type, persona]) => {
      const scored = scorePersona(persona, demand)
      return { type, nickname: persona.nickname, score: scored.score, raw: scored.raw, drivers: scored.drivers }
    })
    .sort((a, b) => b.raw - a.raw || a.type.localeCompare(b.type))
}
