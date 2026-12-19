/**
 * 会话邮差 —— Host 端（跑在 Node.js 里）。
 *
 * 让主控会话把任务异步派给“固定工位”（配置里写死的 工作区名 → 会话 id），并查询结果。
 *
 *   action = list   ：列出已配置的工位和它们对应的会话
 *   action = scan   ：列出最近的非子智能体会话（id、标题、目录），方便你配置工位
 *   action = send   ：异步派单——向目标会话写入一条用户消息，立即返回 dispatchId
 *   action = check  ：查询派单状态；完成后返回目标会话这一轮的最终回复
 *
 * 发送用的是 DSH Host 的 ctx.sessionController.prompt()：它会自动恢复冷会话，
 * 并像正常用户发言一样把消息写入目标会话。
 *
 * 注意：派单记录只保存在插件内存里；插件/DSH 重启后旧 dispatchId 会失效
 * （消息本身仍在目标会话里，不影响对方继续干活）。
 */

import Schema from '@deepseek-ai/schemastery'
import { randomUUID } from 'node:crypto'

export const name = 'session-postman'

export const Config = Schema.object({
  workstations: Schema.array(Schema.object({
    name: Schema.string().required().description('工位名（给主控和你看的名字）'),
    sessionId: Schema.string().required().description('目标会话 ID'),
    description: Schema.string().default('').description('这个工位负责什么'),
  })).default([]).description('固定工位：工作区名 → 已有会话'),
  replyChars: Schema.natural().min(200).max(20000).default(4000).description('返回给主控的回复最多字符数'),
})

export function apply(ctx, config) {
  ctx.inject(['tools', 'sessionController', 'sessionQuery'], (inner) => {
    const dispatches = new Map()
    ctx.effect(() => inner.tools.register(makeTool(inner, config, dispatches)), 'session-postman.tool')
  })
}

/* -------------------------------- 工具定义 -------------------------------- */

function makeTool(inner, config, dispatches) {
  const workstations = () => (Array.isArray(config?.workstations) ? config.workstations : [])
    .map((item) => ({
      name: String(item?.name ?? '').trim(),
      sessionId: String(item?.sessionId ?? '').trim(),
      description: String(item?.description ?? '').trim(),
    }))
    .filter((item) => item.name && item.sessionId)
  const replyChars = clampInt(config?.replyChars, 4000, 200, 20000)

  return {
    name: 'session_postman',
    description:
      'Delegate work to fixed "workstation" sessions — existing DSH conversations in other workspaces — and collect their replies asynchronously. '
      + 'Actions: "list" shows the configured workstations and whether their sessions exist; '
      + '"scan" lists recent user sessions (id, title, cwd, live) so the user can pick session ids for the workstation config; '
      + '"send" enqueues a task into a configured workstation session and returns immediately with a dispatch id (the target session sees it as a normal user message and runs on its own); '
      + '"check" reports a dispatch’s status and, once finished, the final assistant reply of that turn. '
      + 'Each dispatch is async: send first, then check later (or when the user asks). The task text must be self-contained — the target session cannot see this conversation.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'scan', 'send', 'check'],
          description: 'list: show configured workstations. scan: list recent user sessions. send: dispatch a task. check: read dispatch status/reply.',
        },
        workstation: {
          type: 'string',
          description: 'For action "send": the configured workstation name to dispatch to.',
        },
        task: {
          type: 'string',
          description: 'For action "send": the complete task text for the target session. Include all context it needs and the expected output; it cannot see this conversation.',
        },
        dispatch_id: {
          type: 'string',
          description: 'For action "check": the dispatch id returned by send. Omit to list recent tracked dispatches.',
        },
        limit: {
          type: 'integer',
          description: 'For action "scan": how many recent sessions to return (1–60, default 20).',
          minimum: 1,
          maximum: 60,
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { action: { type: 'string' } },
        required: ['action'],
        additionalProperties: true,
      },
      render(_args, value) {
        const lines = []
        if (value.action === 'list') {
          lines.push(`【会话邮差】固定工位：${value.workstations?.length ?? 0} 个`)
          if (!value.workstations?.length) {
            lines.push('（尚未配置工位。请让用户在 profile 的 cordis.patch.yml 的 session-postman 条目里配置 config.workstations；可先用 action "scan" 查会话 ID。）')
          }
          for (const ws of value.workstations || []) {
            lines.push(`- ${ws.name}${ws.description ? `（${ws.description}）` : ''} → ${ws.sessionId}`)
            if (ws.found) lines.push(`    会话：${ws.title || '（无标题）'} | 目录：${ws.cwd || '?'} | ${ws.busy ? '正在跑任务' : ws.live ? '已载入（空闲）' : '未载入（发送时会自动唤醒）'}`)
            else lines.push('    ⚠ 找不到这个会话（会话 id 可能写错或被删除）')
          }
          const pending = value.pendingDispatches || []
          lines.push('')
          lines.push(`未完成的派单：${pending.length} 个`)
          for (const d of pending) lines.push(`  - ${d.dispatchId} → ${d.workstation}（${d.status}）`)
        } else if (value.action === 'scan') {
          lines.push(`【会话邮差】最近的用户会话（${value.sessions?.length ?? 0} 个）`)
          for (const s of value.sessions || []) {
            lines.push(`- ${s.title || '（无标题）'} | ${s.cwd || '?'} | ${s.sessionId} | ${s.live ? '已载入' : '未载入'}`)
          }
        } else if (value.action === 'send') {
          lines.push(`【会话邮差】已派单：${value.dispatchId}`)
          lines.push(`  工位：${value.workstation} → 会话 ${value.sessionId}`)
          lines.push(`  任务预览：${value.taskPreview || ''}`)
          lines.push('  （异步：稍后用 action "check" + dispatch_id 查询结果）')
        } else if (value.action === 'check') {
          lines.push(`【会话邮差】派单查询（${value.dispatches?.length ?? 0} 个）`)
          for (const d of value.dispatches || []) {
            lines.push(`- ${d.dispatchId} | ${d.workstation} | ${d.status}`)
            if (d.reply) lines.push('  --- 目标会话的回复 ---', d.reply)
            if (d.error) lines.push(`  错误：${d.error}`)
            if (d.status === 'pending') lines.push('  仍在进行中；稍后再查。')
          }
        } else {
          lines.push(JSON.stringify(value, null, 2).slice(0, 4000))
        }
        const text = lines.join('\n')
        return [{ type: 'text', text: text.length > 12000 ? text.slice(0, 12000) + '\n…(truncated)' : text }]
      },
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => true,

    async execute(args, exec) {
      const action = String(args?.action ?? '')
      if (!['list', 'scan', 'send', 'check'].includes(action)) {
        throw new Error('session_postman: action must be one of list, scan, send, check')
      }

      if (action === 'list') {
        const items = []
        for (const ws of workstations()) {
          const info = await describeSession(inner, ws.sessionId).catch(() => null)
          items.push({
            name: ws.name,
            description: ws.description,
            sessionId: ws.sessionId,
            found: info !== null,
            title: info?.title || '',
            cwd: info?.cwd || '',
            live: info?.live === true,
            busy: info?.busy === true,
          })
        }
        return {
          action: 'list',
          workstations: items,
          pendingDispatches: [...dispatches.values()]
            .filter((record) => record.status !== 'done' && record.status !== 'error')
            .map(publicRecord),
        }
      }

      if (action === 'scan') {
        const limit = clampInt(args?.limit, 20, 1, 60)
        const all = await inner.sessionQuery.listSessions()
        const mains = (all || [])
          .filter((record) => record?.header && record.header.origin !== 'subagent')
          .slice(0, limit)
        const ids = mains.map((record) => record.header.id)
        let titleMap = new Map()
        try {
          const observations = await inner.sessionQuery.readTitleSnapshots(ids)
          for (const item of observations || []) {
            if (item && item.status === 'fulfilled' && item.sessionId) {
              titleMap.set(item.sessionId, titleOf(item.value))
            }
          }
        } catch {
          // 标题读不到就留空
        }
        return {
          action: 'scan',
          sessions: mains.map((record) => ({
            sessionId: record.header.id,
            title: titleMap.get(record.header.id) || '',
            cwd: record.header.cwd || '',
            live: record.live === true,
            createdAt: record.header.createdAt || 0,
          })),
        }
      }

      if (action === 'send') {
        const name = String(args?.workstation ?? '').trim()
        const task = String(args?.task ?? '').trim()
        if (!name) throw new Error('session_postman: action "send" needs workstation')
        if (!task) throw new Error('session_postman: action "send" needs task')
        const all = workstations()
        const ws = all.find((item) => item.name === name)
          || all.find((item) => item.name.toLowerCase() === name.toLowerCase())
        if (!ws) {
          throw new Error(`session_postman: 未配置的工位 "${name}"。已配置：${all.map((item) => item.name).join('、') || '（无）'}。请在 profile 的 cordis.patch.yml 的 session-postman 条目 config.workstations 里添加。`)
        }

        // 记下发送前最后的 seq，供 check 判断是否已经跑完
        let baselineSeq = 0
        try {
          const records = await inner.sessionQuery.listEvents(ws.sessionId)
          if (records && records.length) baselineSeq = records[records.length - 1].seq
        } catch {
          // 读不到事件就退化为 0
        }

        const requestId = randomUUID()
        await inner.sessionController.prompt({
          requestId,
          sessionId: ws.sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: task }],
        }, exec?.signal || new AbortController().signal)

        const record = {
          dispatchId: `D-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`,
          workstation: ws.name,
          sessionId: ws.sessionId,
          requestId,
          taskPreview: task.replace(/\s+/g, ' ').slice(0, 120),
          sentAt: Date.now(),
          baselineSeq,
          status: 'pending',
          reply: '',
          error: '',
          finishedAt: 0,
        }
        dispatches.set(record.dispatchId, record)
        return {
          action: 'send',
          accepted: true,
          ...publicRecord(record),
          note: '已异步派单，稍后用 action "check" + dispatch_id 查询结果',
        }
      }

      // action === 'check'
      const wanted = String(args?.dispatch_id ?? '').trim()
      let targets
      if (wanted) {
        const record = dispatches.get(wanted)
        if (!record) throw new Error(`session_postman: 未知的 dispatch_id "${wanted}"（插件重启后旧派单记录会失效）`)
        targets = [record]
      } else {
        targets = [...dispatches.values()].slice(-20)
      }
      const results = []
      for (const record of targets) {
        await refreshDispatch(inner, record, replyChars)
        results.push(publicRecord(record))
      }
      return { action: 'check', dispatches: results }
    },
  }
}

/* ---------------------------------- 逻辑 ---------------------------------- */

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function titleOf(observation) {
  const title = observation?.title
  if (!title) return ''
  if (typeof title === 'string') return title
  return typeof title.title === 'string' ? title.title : ''
}

async function describeSession(inner, sessionId) {
  const all = await inner.sessionQuery.listSessions()
  const record = (all || []).find((item) => item?.header && item.header.id === sessionId)
  if (!record) return null
  let title = ''
  try {
    const observations = await inner.sessionQuery.readTitleSnapshots([sessionId])
    const first = (observations || []).find((item) => item && item.sessionId === sessionId) || observations?.[0]
    if (first && first.status === 'fulfilled') title = titleOf(first.value)
  } catch {
    // 标题读不到就算了
  }
  let busy = false
  try {
    const events = await inner.sessionQuery.listEvents(sessionId)
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const type = events[index]?.type
      if (type === 'turn/start') { busy = true; break }
      if (type === 'turn/end') { busy = false; break }
    }
  } catch {
    // 事件读不到就不标忙
  }
  return {
    title,
    cwd: record.header.cwd || '',
    live: record.live === true,
    busy,
    createdAt: record.header.createdAt || 0,
  }
}

function publicRecord(record) {
  const value = {
    dispatchId: record.dispatchId,
    workstation: record.workstation,
    sessionId: record.sessionId,
    status: record.status,
    sentAt: record.sentAt,
    taskPreview: record.taskPreview,
  }
  if (record.finishedAt) value.finishedAt = record.finishedAt
  if (record.reply) value.reply = record.reply
  if (record.error) value.error = record.error
  return value
}

function assistantText(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/**
 * 检查一条派单是否完成：
 * 1) 先用轻量事件列表看发送之后有没有 turn/end；
 * 2) 有的话再读完整事件，用 requestId（user/message.source.rpcId）定位我们的消息，找它后面的 turn/end；
 * 3) 取这轮最后一条有文本的 assistant/message 作为回复。
 */
async function refreshDispatch(inner, record, replyChars) {
  if (record.status === 'done' || record.status === 'error') return record

  let records
  try {
    records = await inner.sessionQuery.listEvents(record.sessionId)
  } catch (error) {
    record.status = 'unknown'
    record.error = `读取目标会话事件失败：${error?.message || error}`
    return record
  }

  const turnEndsAfter = (records || []).filter((item) => item && item.seq > record.baselineSeq && item.type === 'turn/end')
  if (turnEndsAfter.length === 0) return record // 还没跑完

  let log
  try {
    log = await inner.sessionQuery.readSession(record.sessionId)
  } catch (error) {
    record.status = 'unknown'
    record.error = `读取目标会话日志失败：${error?.message || error}`
    return record
  }
  const events = Array.isArray(log?.events) ? log.events : []

  const userEvent = events.find((event) =>
    event && event.type === 'user/message'
    && event.data && event.data.source && event.data.source.rpcId === record.requestId)
  if (!userEvent) return record // 还没有被目标会话认领（可能排在前一个回合后面）

  const endEvent = events.find((event) => event && event.seq > userEvent.seq && event.type === 'turn/end')
  if (!endEvent) return record // 已开始但还没结束

  const assistantEvents = events.filter((event) =>
    event && event.seq > userEvent.seq && event.seq < endEvent.seq && event.type === 'assistant/message')
  let reply = ''
  for (let index = assistantEvents.length - 1; index >= 0; index -= 1) {
    const text = assistantText(assistantEvents[index])
    if (text) {
      reply = text
      break
    }
  }

  const reason = endEvent.data && endEvent.data.reason
  const kind = reason && typeof reason === 'object' ? reason.kind : undefined
  record.finishedAt = endEvent.time || Date.now()
  record.reply = truncate(reply, replyChars)
  if (kind && kind !== 'completed') {
    record.status = 'error'
    record.error = `目标会话这一轮结束原因：${JSON.stringify(reason).slice(0, 200)}`
  } else if (!reply) {
    record.status = 'done'
    record.reply = '（这一轮没有文本回复）'
  } else {
    record.status = 'done'
  }
  return record
}

function truncate(text, limit) {
  if (!text) return ''
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断，共 ${text.length} 字）` : text
}
