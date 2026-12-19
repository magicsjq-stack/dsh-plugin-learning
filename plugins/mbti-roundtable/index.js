/**
 * MBTI 圆桌 —— Host 端（跑在 Node.js 里）。
 *
 * 两个工具：
 *   mbti_roundtable          评分 + 细析（粗筛 → 公式排名 → 并行细析）
 *   mbti_roundtable_meeting  圆桌会议（复用上次细析：前 N 名主讲，其余评议，主讲回应）
 *
 * 圆桌规则（默认）：
 *   - 参会：上次评分的入选者（前 topN + 保底 INFP，默认 5 人）
 *   - 主讲：按得分排序的前 keySpeakers 名（默认 2）
 *   - 评议员：其余参会者，写一段短评（补充 / 风险 / 反对）
 *   - 初评：复用上次评分里的细析（找不到时只为主讲现场生成初评）
 *   - 每个阶段内部并行调用；评议和回应分两波
 *
 * 注意：这是视角模拟，不是心理测评。
 */

import Schema from '@deepseek-ai/schemastery'
import { DIMENSIONS, PERSONAS } from './personas.js'
import {
  SCREENING_SYSTEM,
  buildScreeningUser,
  buildDetailSystem,
  buildDetailUser,
  formatViews,
  buildCritiqueSystem,
  buildCritiqueUser,
  buildResponseSystem,
  buildResponseUser,
} from './prompts.js'

export const name = 'mbti-roundtable'

export const Config = Schema.object({
  guardType: Schema.string()
    .default('INFP')
    .description('排名不在前 topN 时也默认加入细析的人格类型；留空则关闭'),
  topN: Schema.natural().min(1).max(16).default(4).description('默认细析人数'),
  detailChars: Schema.natural().min(80).max(2000).default(400).description('每份细析的篇幅上限（字）'),
  keySpeakers: Schema.natural().min(1).max(8).default(2).description('圆桌会议主讲人数（按得分取前几名）'),
  criticChars: Schema.natural().min(30).max(500).default(80).description('评议员短评的字数上限'),
  speakerChars: Schema.natural().min(50).max(1000).default(200).description('主讲人回应的字数上限'),
})

export function apply(ctx, config) {
  ctx.inject(['tools', 'llm'], (inner) => {
    const ratings = new Map()
    ctx.effect(() => inner.tools.register(makeTool(inner.llm, config, ratings)), 'mbti-roundtable.tool')
    ctx.effect(() => inner.tools.register(makeMeetingTool(inner.llm, config, ratings)), 'mbti-roundtable.meeting')
  })
}

/* -------------------------------- 评分工具 -------------------------------- */

function makeTool(llm, config, ratings) {
  return {
    name: 'mbti_roundtable',
    description:
      'Simulate an MBTI round table on one topic (a job, project, decision or situation). '
      + 'Step 1: one short model call rates the topic’s demand on six work dimensions (structure, detail, people, creative, logic, action). '
      + 'Step 2: for each type, its six affinity values are z-scored against that type’s own average and standard deviation, then weighted by the demand and mapped to a 0–100 relative-fit score (50 ≈ the type’s own average; above 50 = the task’s demand hits that type’s relative strengths). '
      + 'Step 3: the top N types (default 4; plus the guard type, INFP by default, when it did not make the top N) each write an independent analysis in parallel. '
      + 'Returns the work profile, the full 16-type ranking with scores, and the detailed analyses; synthesize consensus, differences and any fit gap in your reply. '
      + 'The result also attaches structured presentation data used by the chat badge (ranking, selected types, topic). '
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
          topic: { type: 'string' },
          model: { type: 'string' },
          workProfile: { type: 'object' },
          ranking: { type: 'array', items: { type: 'object' } },
          selected: { type: 'array', items: { type: 'string' } },
          guardAdded: { type: 'string' },
          details: { type: 'array', items: { type: 'object' } },
        },
        required: ['topic', 'model', 'workProfile', 'ranking', 'selected', 'guardAdded', 'details'],
        additionalProperties: false,
      },
      render(_args, value) {
        const lines = []
        lines.push(`【MBTI 圆桌】模型：${value.model}`)
        lines.push(`话题：${shorten(value.topic, 300)}`)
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
      presentationMeta(_args, value) {
        return {
          kind: 'mbti-rating',
          topic: value.topic,
          model: value.model,
          summary: value.workProfile?.summary || '',
          demand: value.workProfile?.demand || [],
          ranking: value.ranking || [],
          selected: value.selected || [],
          guardAdded: value.guardAdded || '',
          details: (value.details || []).map((detail) => {
            const row = {
              type: detail.type,
              nickname: detail.nickname,
              score: detail.score,
              guard: detail.guard === true,
            }
            if (typeof detail.analysis === 'string' && detail.analysis) row.analysis = detail.analysis
            if (typeof detail.error === 'string' && detail.error) row.error = detail.error
            return row
          }),
        }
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

      const ranking = ranked.map(({ type, nickname, score, drivers }) => ({ type, nickname, score, drivers }))

      // 记住本次评分，供同一会话里的圆桌会议复用细析
      rememberRating(ratings, exec, {
        topic,
        summary: profile.summary,
        ranking,
        selected: selected.map((item) => item.type),
        details,
      })

      return {
        topic,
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
        ranking,
        selected: selected.map((item) => item.type),
        guardAdded: guardAdded || '',
        details,
      }
    },
  }
}

/* -------------------------------- 圆桌工具 -------------------------------- */

function makeMeetingTool(llm, config, ratings) {
  return {
    name: 'mbti_roundtable_meeting',
    description:
      'Hold a short MBTI round-table meeting on a topic that was already scored by mbti_roundtable, reusing the detailed analyses from that rating as the opening views. '
      + 'The top key_speakers types act as main speakers; the rest are critics. '
      + 'Critics write short critiques (a missed point, a risk, or a disagreement) in parallel; main speakers then respond to the critiques in parallel. '
      + 'Returns the transcript (participants, initial views when generated now, critiques, responses); write the final meeting summary (consensus, disagreements, advice). '
      + 'If the last rating is unavailable (e.g. the plugin restarted), it falls back to generating opening views for the main speakers first. '
      + 'This is perspective simulation, not psychological assessment.',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'The meeting topic. Use the same topic text passed to mbti_roundtable so the cached rating and analyses can be reused.',
        },
        participants: {
          type: 'array',
          items: { type: 'string' },
          description:
            'MBTI type codes for the meeting, ordered from highest to lowest fit (e.g. ["ENTJ","INTJ","ESTJ","ENFJ","INFP"]). '
            + 'Omit to use the selected types from the last mbti_roundtable call in this session.',
        },
      },
      required: ['topic'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          model: { type: 'string' },
          reusedAnalyses: { type: 'boolean' },
          participants: { type: 'array', items: { type: 'object' } },
          initial: { type: 'array', items: { type: 'object' } },
          critiques: { type: 'array', items: { type: 'object' } },
          responses: { type: 'array', items: { type: 'object' } },
        },
        required: ['topic', 'model', 'reusedAnalyses', 'participants', 'initial', 'critiques', 'responses'],
        additionalProperties: false,
      },
      render(_args, value) {
        const roleOf = new Map((value.participants || []).map((p) => [p.type, p.role]))
        const lines = []
        lines.push(`【MBTI 圆桌会议】模型：${value.model}`)
        lines.push(`话题：${shorten(value.topic, 300)}`)
        lines.push('参会者：' + (value.participants || []).map((p) =>
          `${p.type} ${p.nickname}（${p.role === 'key' ? '主讲' : '评议'}${typeof p.score === 'number' ? `，${p.score} 分` : ''}）`).join('；'))
        if (value.reusedAnalyses) {
          lines.push('初评：复用上一次评分里的细析（内容见上一步 mbti_roundtable 结果，这里不重复）。')
        } else if (value.initial && value.initial.length) {
          lines.push('')
          lines.push('【初评】（主讲）')
          for (const view of value.initial) {
            lines.push(`=== ${view.type} ${view.nickname} ===`)
            if (view.error) lines.push(`[失败] ${view.error}`)
            else lines.push(view.text || '（空）')
          }
        }
        if (value.critiques && value.critiques.length) {
          lines.push('')
          lines.push('【评议】（评议员）')
          for (const view of value.critiques) {
            lines.push(`=== ${view.type} ${view.nickname} · ${roleOf.get(view.type) === 'critic' ? '评议' : '发言'} ===`)
            if (view.error) lines.push(`[失败] ${view.error}`)
            else lines.push(view.text || '（空）')
          }
        }
        if (value.responses && value.responses.length) {
          lines.push('')
          lines.push('【回应】（主讲）')
          for (const view of value.responses) {
            lines.push(`=== ${view.type} ${view.nickname} · 回应 ===`)
            if (view.error) lines.push(`[失败] ${view.error}`)
            else lines.push(view.text || '（空）')
          }
        }
        lines.push('')
        lines.push('请根据以上发言写会议总结：共识、分歧、对用户的建议（中文、简洁）。')
        return [{ type: 'text', text: lines.join('\n') }]
      },
      presentationMeta(_args, value) {
        return {
          kind: 'mbti-meeting',
          topic: value.topic,
          model: value.model,
          reusedAnalyses: value.reusedAnalyses,
          participants: value.participants,
          initial: value.initial,
          critiques: value.critiques,
          responses: value.responses,
        }
      },
    },
    timeoutMs: 480000,
    isConcurrencySafe: () => true,

    async execute(args, exec) {
      const topic = String(args?.topic ?? '').trim()
      if (!topic) throw new Error('mbti_roundtable_meeting: topic is required')
      if (topic.length > 12000) throw new Error('mbti_roundtable_meeting: topic is too long (max 12000 characters)')

      const route = resolveRoute(exec)
      if (!route) throw new Error('mbti_roundtable_meeting: could not determine the model route (provider/model) for this session')

      const settings = config || {}
      const keySpeakerLimit = clampInt(settings.keySpeakers, 2, 1, 8)
      const criticChars = clampInt(settings.criticChars, 80, 30, 500)
      const speakerChars = clampInt(settings.speakerChars, 200, 50, 1000)
      const detailChars = clampInt(settings.detailChars, 400, 80, 2000)

      const cache = sessionRating(ratings, exec)

      // 参会人（类型代码）
      const rawParticipants = Array.isArray(args?.participants) && args.participants.length
        ? args.participants
        : (cache ? cache.selected : [])
      const participants = []
      const seen = new Set()
      for (const raw of rawParticipants) {
        const type = String(raw ?? '').trim().toUpperCase()
        if (!PERSONAS[type] || seen.has(type)) continue
        seen.add(type)
        participants.push(type)
      }
      if (participants.length === 0) {
        throw new Error('mbti_roundtable_meeting: no participants（先在会话里调用 mbti_roundtable 评分，或在 participants 里传 MBTI 类型列表）')
      }

      // 按上次排名的分数从高到低排（决定谁是主讲）
      const scoreByType = new Map()
      if (cache?.ranking) for (const item of cache.ranking) scoreByType.set(item.type, item.score)
      if (scoreByType.size > 0) {
        participants.sort((a, b) => (scoreByType.get(b) ?? -1) - (scoreByType.get(a) ?? -1))
      }
      const keyCount = participants.length > 1 ? Math.min(keySpeakerLimit, participants.length - 1) : 1
      const keySpeakers = participants.slice(0, keyCount)
      const critics = participants.slice(keyCount)

      // 能否复用上次评分的细析？
      const cachedDetails = new Map()
      if (cache?.details) {
        for (const detail of cache.details) {
          if (detail && detail.type && typeof detail.analysis === 'string' && detail.analysis.trim()) {
            cachedDetails.set(detail.type, detail)
          }
        }
      }
      const canReuse = !!cache
        && normalizeTopic(cache.topic) === normalizeTopic(topic)
        && participants.every((type) => cachedDetails.has(type))

      // 初评：复用，或只为「主讲」现场生成
      let initial = []
      if (canReuse) {
        initial = participants.map((type) => makeView(type, cachedDetails.get(type).analysis, keySpeakers.includes(type) ? '主讲' : '参会'))
      } else {
        initial = await Promise.all(keySpeakers.map(async (type) => {
          const persona = PERSONAS[type]
          try {
            const text = await callModel(llm, route, {
              system: buildDetailSystem(type, persona, detailChars),
              user: buildDetailUser(topic, cache?.summary || ''),
              maxTokens: Math.min(6000, Math.max(1500, detailChars * 4)),
              signal: exec?.signal,
              timeoutMs: 180000,
            })
            return makeView(type, text, '主讲')
          } catch (error) {
            return { type, nickname: persona.nickname, roleLabel: '主讲', error: error?.message || String(error) }
          }
        }))
      }

      const initialForPrompt = initial.filter((view) => typeof view.text === 'string' && view.text.trim())
      const initialText = formatViews(initialForPrompt.map((view) => ({
        type: view.type,
        nickname: view.nickname,
        roleLabel: view.roleLabel || '参会',
        text: view.text,
      })))

      // 评议：非主讲人写短评（并行）
      const critiques = []
      if (critics.length > 0 && initialText) {
        const results = await Promise.all(critics.map(async (type) => {
          const persona = PERSONAS[type]
          try {
            const text = await callModel(llm, route, {
              system: buildCritiqueSystem(type, persona, criticChars),
              user: buildCritiqueUser(topic, initialText),
              maxTokens: Math.min(1200, Math.max(400, criticChars * 4)),
              signal: exec?.signal,
              timeoutMs: 120000,
            })
            return makeView(type, text, '评议')
          } catch (error) {
            return { type, nickname: persona.nickname, roleLabel: '评议', error: error?.message || String(error) }
          }
        }))
        critiques.push(...results)
      }

      const critiqueTexts = critiques.filter((view) => typeof view.text === 'string' && view.text.trim())
      const critiquesForPrompt = formatViews(critiqueTexts.map((view) => ({
        type: view.type,
        nickname: view.nickname,
        roleLabel: '评议',
        text: view.text,
      })))

      // 回应：主讲人回应评议（并行）
      const responses = []
      if (critiqueTexts.length > 0) {
        const results = await Promise.all(keySpeakers.map(async (type) => {
          const persona = PERSONAS[type]
          try {
            const text = await callModel(llm, route, {
              system: buildResponseSystem(type, persona, speakerChars, critiqueTexts.length),
              user: buildResponseUser(topic, initialText, critiquesForPrompt),
              maxTokens: Math.min(2000, Math.max(500, speakerChars * 4)),
              signal: exec?.signal,
              timeoutMs: 180000,
            })
            return makeView(type, text, '回应')
          } catch (error) {
            return { type, nickname: persona.nickname, roleLabel: '回应', error: error?.message || String(error) }
          }
        }))
        responses.push(...results)
      }

      return {
        topic,
        model: route.model,
        reusedAnalyses: canReuse,
        participants: participants.map((type) => {
          const row = {
            type,
            nickname: PERSONAS[type].nickname,
            role: keySpeakers.includes(type) ? 'key' : 'critic',
          }
          if (scoreByType.has(type)) row.score = scoreByType.get(type)
          return row
        }),
        initial: cleanViews(initial),
        critiques: cleanViews(critiques),
        responses: cleanViews(responses),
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

function shorten(text, limit) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

function normalizeTopic(topic) {
  return String(topic ?? '').replace(/\s+/g, ' ').trim()
}

function makeView(type, text, roleLabel) {
  const persona = PERSONAS[type]
  const view = { type, nickname: persona.nickname }
  if (roleLabel) view.roleLabel = roleLabel
  if (typeof text === 'string' && text) view.text = text
  return view
}

/** 去掉 undefined，保证返回的是 lossless JSON。 */
function cleanViews(views) {
  return views.map((view) => {
    const row = { type: view.type, nickname: view.nickname }
    if (typeof view.text === 'string' && view.text) row.text = view.text
    if (typeof view.error === 'string' && view.error) row.error = view.error
    return row
  })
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

/* ------------------------------- 会话级评分缓存 ------------------------------ */

function sessionIdOf(exec) {
  try {
    const id = exec?.agent?.session?.id
    return typeof id === 'string' && id ? id : null
  } catch {
    return null
  }
}

function rememberRating(ratings, exec, value) {
  const id = sessionIdOf(exec)
  if (!id) return
  if (ratings.has(id)) ratings.delete(id)
  ratings.set(id, { ...value, savedAt: Date.now() })
  while (ratings.size > 40) ratings.delete(ratings.keys().next().value)
}

function sessionRating(ratings, exec) {
  const id = sessionIdOf(exec)
  return id ? ratings.get(id) || null : null
}

/* --------------------------------- 模型调用 -------------------------------- */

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

/* --------------------------------- 评分逻辑 -------------------------------- */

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
  // 先把该类型自己的 6 个亲和度做 z 分数（减自身均值、除以自身标准差），
  // 这样分数衡量的是“任务需求命中这个类型相对强项的程度”，
  // 而不是“这个类型整体能力有多高”（否则 ENTJ 这种六边形类型永远第一）。
  const affinity = persona.affinity
  const mean = affinity.reduce((sum, value) => sum + value, 0) / affinity.length
  const variance = affinity.reduce((sum, value) => sum + (value - mean) ** 2, 0) / affinity.length
  const sd = Math.sqrt(variance) || 1

  let demandTotal = 0
  let weighted = 0
  const drivers = []
  for (let i = 0; i < DIMENSIONS.length; i += 1) {
    const dim = DIMENSIONS[i]
    const need = demand[dim.key] || 0
    const z = (affinity[i] - mean) / sd
    demandTotal += need
    weighted += z * need
    if (need > 0 && z > 0) drivers.push({ label: dim.label, contribution: z * need })
  }
  // 50 = 与这个类型自身平均水平相当；>50 强项命中需求；<50 弱项命中需求。
  const raw = demandTotal === 0 ? 50 : 50 + (weighted / demandTotal) * 20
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
    .sort((a, b) => b.score - a.score || a.type.localeCompare(b.type))
}
