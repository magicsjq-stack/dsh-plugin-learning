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
import { mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'

export const name = 'session-postman'

/**
 * 连通性测试（必须有的东西）：
 * 派单前必须先向目标会话发这条测试消息，目标会话必须只回一句话「会话邮差连通成功」。
 * ping 的回复通过后，本插件运行期内才允许对该会话 send。
 */
const PING_MESSAGE = '这是一条来自主控会话的连通性测试消息。请只回复一句话：“会话邮差连通成功”。不要读取或修改任何文件，不要调用任何工具，也不要展开其他内容。'
const PING_EXPECT = '会话邮差连通成功'

export const Config = Schema.object({
  workstations: Schema.array(Schema.object({
    name: Schema.string().required().description('工位名（给主控和你看的名字）'),
    sessionId: Schema.string().required().description('目标会话 ID'),
    description: Schema.string().default('').description('这个工位负责什么'),
  })).default([]).description('固定工位：工作区名 → 已有会话'),
  replyChars: Schema.natural().min(200).max(20000).default(4000).description('返回给主控的回复最多字符数'),
  baseDir: Schema.string().default('D:\\AI_work_space').description('new_workspace 默认把新工作区建在这个目录下（<baseDir>/<名字>）'),
  pingTimeoutMs: Schema.natural().min(5000).max(100000).default(60000).description('new_workspace 自动做连通性测试时最多等多久（毫秒）'),
})

export function apply(ctx, config) {
  ctx.inject(['tools', 'sessionController', 'sessionQuery', 'workspaceRegistry'], (inner) => {
    const dispatches = new Map()
    const dynamicWorkstations = new Map()
    ctx.effect(() => inner.tools.register(makeTool(inner, config, dispatches, dynamicWorkstations)), 'session-postman.tool')
  })
}

/* -------------------------------- 工具定义 -------------------------------- */

function makeTool(inner, config, dispatches, dynamicWorkstations) {
  const workstations = () => {
    const configured = (Array.isArray(config?.workstations) ? config.workstations : [])
      .map((item) => ({
        name: String(item?.name ?? '').trim(),
        sessionId: String(item?.sessionId ?? '').trim(),
        description: String(item?.description ?? '').trim(),
        dynamic: false,
      }))
      .filter((item) => item.name && item.sessionId)
    const created = [...dynamicWorkstations.values()].map((item) => ({ ...item, dynamic: true }))
    return [...configured, ...created]
  }
  const replyChars = clampInt(config?.replyChars, 4000, 200, 20000)
  const pingTimeoutMs = clampInt(config?.pingTimeoutMs, 60000, 5000, 100000)

  return {
    name: 'session_postman',
    description:
      'Delegate work to workstation sessions (existing DSH conversations) and collect their replies asynchronously; optionally create a new workspace for a new problem. '
      + 'Actions: "list" shows configured and dynamically created workstations with their sessions; '
      + '"scan" lists recent user sessions (id, title, cwd, live) so the user can pick session ids for the workstation config; '
      + '"send" enqueues a task into a workstation session and returns immediately with a dispatch id (the target session sees it as a normal user message and runs on its own); '
      + '"check" reports a dispatch’s status and, once finished, the final assistant reply of that turn; '
      + '"new_workspace" creates a new folder, registers it as a DSH workspace, creates a new session in it, dispatches the task, and remembers the session as a dynamic workstation. '
      + 'IMPORTANT: never call "new_workspace" without asking the user first. Confirm the workspace name, the full folder path (default <baseDir>/<name>) and the task with the user (for example with ask_user_question); only call it after the user explicitly agrees. Never create folders or workspaces proactively. '
      + 'IMPORTANT: before any "send" or "new_workspace", agree with the user on the deliverable, how far to go (plan/outline only vs draft vs full deliverable), what NOT to do, and the acceptance criteria; put that confirmed requirement in the `expectation` argument. Never upgrade “just a plan” into a full implementation on your own. '
      + 'MANDATORY CONNECTIVITY TEST: before the first "send" to a workstation in this plugin run, you MUST call action "ping" for that workstation, then action "check" its dispatch id, and the target session must reply with "会话邮差连通成功". "send" refuses to run until the latest ping for that session passed. "new_workspace" automatically pings the new session (waiting up to pingTimeoutMs) and only dispatches the task after the ping passes. The ping message is fixed and must not be rewritten: 这是一条来自主控会话的连通性测试消息。请只回复一句话：“会话邮差连通成功”。不要读取或修改任何文件，不要调用任何工具，也不要展开其他内容。 '
      + 'Dispatches are async: send/new_workspace first, then check later (or when the user asks). The task text must be self-contained — the target session cannot see this conversation. '
      + 'Dynamic workstations live in plugin memory and disappear on plugin/DSH restart.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'scan', 'send', 'check', 'new_workspace', 'ping'],
          description: 'list: show workstations. scan: list recent user sessions. ping: send the mandatory connectivity test to a workstation (required before send). send: dispatch a task. check: read dispatch status/reply. new_workspace: ask the user, then create a workspace + session and dispatch.',
        },
        workstation: {
          type: 'string',
          description: 'For action "send": the workstation name (configured, or created with new_workspace) to dispatch to.',
        },
        expectation: {
          type: 'string',
          description: 'For action "send" or "new_workspace" (required): the requirement you confirmed with the user — deliverable form, how far to go (plan only / outline / draft / full deliverable), what NOT to do, and acceptance criteria. Ask the user first; do not invent it.',
        },
        name: {
          type: 'string',
          description: 'For action "new_workspace": the new workspace name (also the workstation name and default folder name). MUST be confirmed with the user before calling.',
        },
        path: {
          type: 'string',
          description: 'For action "new_workspace": optional absolute folder path; omit to use <baseDir>/<name>. MUST be confirmed with the user before calling.',
        },
        task: {
          type: 'string',
          description: 'For action "send" or "new_workspace": the complete task text for the target session. Include all context it needs and the expected output; it cannot see this conversation.',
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
          lines.push(`【会话邮差】工位：${value.workstations?.length ?? 0} 个`)
          if (!value.workstations?.length) {
            lines.push('（尚未配置工位。请让用户在 profile 的 cordis.patch.yml 的 session-postman 条目里配置 config.workstations，或先用 new_workspace 新建；可先用 action "scan" 查会话 ID。）')
          }
          for (const ws of value.workstations || []) {
            lines.push(`- ${ws.name}${ws.dynamic ? '（动态）' : ''}${ws.description ? `（${ws.description}）` : ''} → ${ws.sessionId}`)
            if (ws.found) lines.push(`    会话：${ws.title || '（无标题）'} | 目录：${ws.cwd || '?'} | ${ws.busy ? '正在跑任务' : ws.live ? '已载入（空闲）' : '未载入（发送时会自动唤醒）'}`)
            else lines.push('    ⚠ 找不到这个会话（会话 id 可能写错或被删除）')
            if (ws.pingStatus === 'passed') lines.push('    连通性测试：已通过')
            else if (ws.pingStatus === 'pending') lines.push('    连通性测试：等待结果（稍后 check）')
            else if (ws.pingStatus === 'failed') lines.push('    连通性测试：未通过')
            else lines.push('    连通性测试：未测试（send 前必须先 ping）')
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
          if (value.expectationPreview) lines.push(`  确认的要求：${value.expectationPreview}`)
          lines.push(`  任务预览：${value.taskPreview || ''}`)
          lines.push('  （异步：稍后用 action "check" + dispatch_id 查询结果）')
        } else if (value.action === 'new_workspace') {
          lines.push('【会话邮差】已新建工作区并派单')
          lines.push(`  工作区：${value.workspaceTitle}（${value.workspacePath}）`)
          lines.push(`  工位：${value.workstation}（动态）→ 新会话 ${value.sessionId}`)
          lines.push(`  派单：${value.dispatchId}`)
          if (value.expectationPreview) lines.push(`  确认的要求：${value.expectationPreview}`)
          lines.push(`  任务预览：${value.taskPreview || ''}`)
          lines.push('  （异步：稍后用 action "check" + dispatch_id 查询结果；新工位在本插件运行期间可用 send 继续派单）')
        } else if (value.action === 'ping') {
          lines.push(`【会话邮差】已发送连通性测试：${value.dispatchId}`)
          lines.push(`  工位：${value.workstation} → 会话 ${value.sessionId}`)
          lines.push(`  测试原文：${PING_MESSAGE}`)
          lines.push('  （异步：稍后用 action "check" + dispatch_id 查询结果；只有回复里出现「会话邮差连通成功」才算通过，通过后才能 send）')
        } else if (value.action === 'check') {
          lines.push(`【会话邮差】派单查询（${value.dispatches?.length ?? 0} 个）`)
          for (const d of value.dispatches || []) {
            lines.push(`- ${d.dispatchId} | ${d.workstation} | ${d.status}${d.kind === 'ping' ? ' | 连通性测试' : ''}`)
            if (d.kind === 'ping') lines.push(`  连通性测试：${d.pingPassed ? '通过' : (d.status === 'pending' ? '等待结果' : '未通过')}`)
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
      if (!['list', 'scan', 'send', 'check', 'new_workspace', 'ping'].includes(action)) {
        throw new Error('session_postman: action must be one of list, scan, send, check, new_workspace, ping')
      }

      if (action === 'list') {
        const items = []
        for (const ws of workstations()) {
          const info = await describeSession(inner, ws.sessionId).catch(() => null)
          const lastPing = latestPing(dispatches, ws.sessionId)
          items.push({
            name: ws.name,
            description: ws.description,
            sessionId: ws.sessionId,
            dynamic: ws.dynamic === true,
            found: info !== null,
            title: info?.title || '',
            cwd: info?.cwd || '',
            live: info?.live === true,
            busy: info?.busy === true,
            pingStatus: !lastPing
              ? 'none'
              : lastPing.pingPassed === true
                ? 'passed'
                : (lastPing.status === 'pending' ? 'pending' : 'failed'),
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

      if (action === 'ping') {
        const name = String(args?.workstation ?? '').trim()
        if (!name) throw new Error('session_postman: action "ping" needs workstation')
        const all = workstations()
        const ws = all.find((item) => item.name === name)
          || all.find((item) => item.name.toLowerCase() === name.toLowerCase())
        if (!ws) {
          throw new Error(`session_postman: 未知工位 "${name}"（未配置或未创建）。现有：${all.map((item) => item.name).join('、') || '（无）'}。`)
        }
        let baselineSeq = 0
        try {
          const records = await inner.sessionQuery.listEvents(ws.sessionId)
          if (records && records.length) baselineSeq = records[records.length - 1].seq
        } catch {
          // 读不到事件就退化为 0
        }
        const record = await pingTo(inner, dispatches, {
          workstationName: ws.name,
          sessionId: ws.sessionId,
          signal: exec?.signal,
          baselineSeq,
        })
        return {
          action: 'ping',
          accepted: true,
          ...publicRecord(record),
          note: '已异步发送连通性测试，稍后用 action "check" + dispatch_id 查询结果；通过后才能 send',
        }
      }

      if (action === 'send') {
        const name = String(args?.workstation ?? '').trim()
        const task = String(args?.task ?? '').trim()
        const expectation = String(args?.expectation ?? '').trim()
        if (!name) throw new Error('session_postman: action "send" needs workstation')
        if (!task) throw new Error('session_postman: action "send" needs task')
        if (!expectation) {
          throw new Error('session_postman: action "send" needs expectation —— 先和用户确认交付物、做到什么程度、不做什么、验收标准（用 ask_user_question 问），再传进来。')
        }
        const all = workstations()
        const ws = all.find((item) => item.name === name)
          || all.find((item) => item.name.toLowerCase() === name.toLowerCase())
        if (!ws) {
          throw new Error(`session_postman: 未知工位 "${name}"（未配置或未创建）。现有：${all.map((item) => item.name).join('、') || '（无）'}。固定工位请在 profile 的 cordis.patch.yml 里配置；也可以用 action "new_workspace" 新建（需先问用户）。`)
        }

        // 强制规则：派单前必须先通过连通性测试
        const lastPing = latestPing(dispatches, ws.sessionId)
        if (!lastPing || lastPing.pingPassed !== true) {
          const detail = !lastPing
            ? '还没有做过连通性测试'
            : lastPing.status === 'pending'
              ? `连通性测试 ${lastPing.dispatchId} 还没有结果`
              : `最近一次连通性测试 ${lastPing.dispatchId} 未通过`
          throw new Error(`session_postman: 派单前必须先通过连通性测试：工位 "${ws.name}" ${detail}。请先 action "ping"（workstation="${ws.name}"），再 action "check" 查结果；目标回复里出现「${PING_EXPECT}」后，才能 send。`)
        }

        // 记下发送前最后的 seq，供 check 判断是否已经跑完
        let baselineSeq = 0
        try {
          const records = await inner.sessionQuery.listEvents(ws.sessionId)
          if (records && records.length) baselineSeq = records[records.length - 1].seq
        } catch {
          // 读不到事件就退化为 0
        }

        const record = await dispatchTo(inner, dispatches, {
          workstationName: ws.name,
          sessionId: ws.sessionId,
          task,
          expectation,
          signal: exec?.signal,
          baselineSeq,
        })
        return {
          action: 'send',
          accepted: true,
          ...publicRecord(record),
          note: '已异步派单，稍后用 action "check" + dispatch_id 查询结果',
        }
      }

      if (action === 'new_workspace') {
        // 规则：只有在用户明确同意后才能调用（工具说明 + 主控 Skill 都写了）
        const name = String(args?.name ?? '').trim()
        const task = String(args?.task ?? '').trim()
        const expectation = String(args?.expectation ?? '').trim()
        if (!name) throw new Error('session_postman: action "new_workspace" needs name')
        if (!task) throw new Error('session_postman: action "new_workspace" needs task')
        if (!expectation) {
          throw new Error('session_postman: action "new_workspace" needs expectation —— 先和用户确认交付物、做到什么程度、不做什么、验收标准（用 ask_user_question 问），再传进来。')
        }
        validateWorkspaceName(name)

        const allBefore = workstations()
        const clash = allBefore.find((item) => item.name.toLowerCase() === name.toLowerCase())
        if (clash) {
          throw new Error(`session_postman: 工位名 "${name}" 已被${clash.dynamic ? '动态' : '固定'}工位使用；请换一个名字，或直接用 action "send" 派给 "${clash.name}"。`)
        }

        const baseDir = String(config?.baseDir ?? '').trim() || 'D:\\AI_work_space'
        const requestedPath = String(args?.path ?? '').trim()
        if (requestedPath && !path.isAbsolute(requestedPath)) {
          throw new Error('session_postman: path 必须是绝对路径（例如 D:\\AI_work_space\\名字）')
        }
        const targetPath = requestedPath || path.resolve(baseDir, name)
        if (/[<>"|?*\u0000-\u001f]/.test(targetPath)) {
          throw new Error('session_postman: path 含有 Windows 不允许的字符')
        }

        const existingBefore = await findExistingWorkspace(inner, targetPath)
        if (existingBefore) {
          throw new Error(`session_postman: 目录 "${existingBefore.path}" 已经是工作区 "${existingBefore.title}"；请改用现有工作区，或换一个目录。`)
        }

        try {
          await mkdir(targetPath, { recursive: true })
        } catch (error) {
          throw new Error(`session_postman: 创建目录失败（${targetPath}）：${error?.message || error}`)
        }
        let canonical
        try {
          canonical = await realpath(targetPath)
        } catch (error) {
          throw new Error(`session_postman: 解析目录失败（${targetPath}）：${error?.message || error}`)
        }

        const existingAfter = (inner.workspaceRegistry.list() || []).find((item) => samePath(item.path, canonical))
        if (existingAfter) {
          throw new Error(`session_postman: 目录 "${canonical}" 已经是工作区 "${existingAfter.title}"；请改用现有工作区，或换一个目录。`)
        }

        let workspace
        try {
          workspace = await inner.workspaceRegistry.create(canonical, name)
        } catch (error) {
          throw new Error(`session_postman: 注册工作区失败：${error?.message || error}`)
        }

        let sessionId
        try {
          const created = await inner.sessionController.create({ workspaceId: workspace.id })
          sessionId = created?.sessionId
        } catch (error) {
          throw new Error(`session_postman: 工作区已创建（${canonical}），但新建会话失败：${error?.message || error}`)
        }
        if (!sessionId) {
          throw new Error(`session_postman: 工作区已创建（${canonical}），但没有拿到新会话 id`)
        }

        dynamicWorkstations.set(name, {
          name,
          sessionId,
          workspaceId: workspace.id,
          workspacePath: canonical,
          description: '',
          createdAt: Date.now(),
        })

        // 新会话先做强制连通性测试，通过后才派单
        let pingRecord
        try {
          pingRecord = await pingTo(inner, dispatches, {
            workstationName: name,
            sessionId,
            signal: exec?.signal,
            baselineSeq: 0,
          })
        } catch (error) {
          throw new Error(`session_postman: 工作区（${canonical}）和新会话（${sessionId}）已创建，但连通性测试发送失败：${error?.message || error}`)
        }
        const pinged = await waitForPing(inner, pingRecord, pingTimeoutMs, replyChars)
        if (pinged.pingPassed !== true) {
          const why = pinged.error || '目标会话没有按要求回复「会话邮差连通成功」'
          throw new Error(`session_postman: 工作区（${canonical}）和新会话（${sessionId}）已创建，但连通性测试未通过：${why}。可用 action "check" + dispatch_id="${pingRecord.dispatchId}" 复查；通过后再用 send 派单。`)
        }

        let record
        try {
          record = await dispatchTo(inner, dispatches, {
            workstationName: name,
            sessionId,
            task,
            expectation,
            signal: exec?.signal,
            baselineSeq: 0,
          })
        } catch (error) {
          throw new Error(`session_postman: 工作区（${canonical}）和新会话（${sessionId}）已创建，但派单失败：${error?.message || error}`)
        }

        return {
          action: 'new_workspace',
          accepted: true,
          workspaceId: workspace.id,
          workspaceTitle: workspace.title || name,
          workspacePath: canonical,
          workstation: name,
          ...publicRecord(record),
          note: '已新建工作区并异步派单；新工位在插件运行期间可用 send 继续派单，稍后用 check 查结果',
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

/** 把任务和用户确认的要求拼成发给目标会话的用户消息。 */
function buildWorkerTask(task, expectation) {
  return `【用户确认的交付要求】
${expectation}

【任务正文】
${task}

【执行须知】
- 严格按上面的交付要求做：只做到确认的程度，不要自行升级范围（例如只要求“出方案/提纲”时，不要写文件、改代码、生成图或成品）。
- 如果要求不清楚或需要超出范围，先停下来把具体问题列清楚，不要猜着开工。
- 如果任务较大，先交最小可检查版本，等用户确认后再继续。`
}

/** 往某个会话写入一条用户消息，并登记一条派单记录。 */
async function dispatchTo(inner, dispatches, { workstationName, sessionId, task, expectation, signal, baselineSeq }) {
  const requestId = randomUUID()
  const requirement = String(expectation ?? '').trim()
  await inner.sessionController.prompt({
    requestId,
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: buildWorkerTask(task, requirement) }],
  }, signal || new AbortController().signal)

  const record = {
    dispatchId: `D-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`,
    workstation: workstationName,
    sessionId,
    requestId,
    taskPreview: task.replace(/\s+/g, ' ').slice(0, 120),
    expectationPreview: requirement.replace(/\s+/g, ' ').slice(0, 160),
    sentAt: Date.now(),
    baselineSeq,
    status: 'pending',
    reply: '',
    error: '',
    finishedAt: 0,
  }
  dispatches.set(record.dispatchId, record)
  return record
}

/** 发送连通性测试消息（原文固定，不做任何改写），并登记一条 kind='ping' 的记录。 */
async function pingTo(inner, dispatches, { workstationName, sessionId, signal, baselineSeq }) {
  const requestId = randomUUID()
  await inner.sessionController.prompt({
    requestId,
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: PING_MESSAGE }],
  }, signal || new AbortController().signal)

  const record = {
    dispatchId: `D-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`,
    kind: 'ping',
    workstation: workstationName,
    sessionId,
    requestId,
    taskPreview: PING_MESSAGE.replace(/\s+/g, ' ').slice(0, 120),
    sentAt: Date.now(),
    baselineSeq,
    status: 'pending',
    reply: '',
    error: '',
    pingPassed: false,
    finishedAt: 0,
  }
  dispatches.set(record.dispatchId, record)
  return record
}

/** 某个会话最近一次 ping 记录（按发送时间）。 */
function latestPing(dispatches, sessionId) {
  let latest = null
  for (const record of dispatches.values()) {
    if (record.kind !== 'ping' || record.sessionId !== sessionId) continue
    if (!latest || record.sentAt >= latest.sentAt) latest = record
  }
  return latest
}

/** 轮询等待 ping 结果，最多 timeoutMs 毫秒。 */
async function waitForPing(inner, record, timeoutMs, replyChars) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await refreshDispatch(inner, record, replyChars)
    if (record.status === 'done' || record.status === 'error' || record.status === 'unknown') return record
    if (record.pingPassed === true) return record
    await new Promise((resolve) => setTimeout(resolve, 800))
  }
  if (!record.error) record.error = `连通性测试等待超时（${Math.round(timeoutMs / 1000)} 秒）`
  return record
}

function samePath(left, right) {
  const norm = (value) => String(value ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  return norm(left) === norm(right)
}

async function findExistingWorkspace(inner, targetPath) {
  const list = inner.workspaceRegistry.list() || []
  let canonical = targetPath
  try {
    canonical = await realpath(targetPath)
  } catch {
    // 目录可能还不存在，直接按原路径比较
  }
  return list.find((item) => samePath(item.path, canonical)) || null
}

function validateWorkspaceName(name) {
  if (name === '.' || name === '..') throw new Error('session_postman: 工作区名不能是 . 或 ..')
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) throw new Error('session_postman: 工作区名不能包含 < > : " / \\ | ? * 或控制字符')
  if (/[. ]$/.test(name)) throw new Error('session_postman: 工作区名不能以点或空格结尾')
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name)) throw new Error('session_postman: 工作区名不能是 Windows 保留名（CON、PRN、AUX、NUL 等）')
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
  if (record.expectationPreview) value.expectationPreview = record.expectationPreview
  if (record.kind) value.kind = record.kind
  if (record.kind === 'ping') value.pingPassed = record.pingPassed === true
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
  if (record.kind === 'ping') record.pingPassed = reply.includes(PING_EXPECT)
  if (kind && kind !== 'completed') {
    record.status = 'error'
    record.error = `目标会话这一轮结束原因：${JSON.stringify(reason).slice(0, 200)}`
  } else if (!reply) {
    record.status = 'done'
    record.reply = '（这一轮没有文本回复）'
  } else {
    record.status = 'done'
  }
  if (record.kind === 'ping' && record.pingPassed !== true) {
    record.status = 'error'
    record.error = record.error || `目标会话没有按要求回复「${PING_EXPECT}」`
  }
  return record
}

function truncate(text, limit) {
  if (!text) return ''
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断，共 ${text.length} 字）` : text
}
