// 临时冒烟测试：会话邮差 ping 连通性测试
import { pathToFileURL } from 'node:url'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const target = 'D:/AI_work_space/插件开发/plugins/session-postman/index.js'
const mod = await import(pathToFileURL(target).href)

const PING = '这是一条来自主控会话的连通性测试消息。请只回复一句话：“会话邮差连通成功”。不要读取或修改任何文件，不要调用任何工具，也不要展开其他内容。'

const store = new Map()
const prompts = []
const sessions = [
  { header: { id: 'sess-A', cwd: 'D:/x', createdAt: 1 }, live: true },
  { header: { id: 'sess-B', cwd: 'D:/y', createdAt: 2 }, live: true },
]
for (const s of sessions) store.set(s.header.id, { seq: 1, events: [{ seq: 1, type: 'turn/end', data: { reason: { kind: 'completed' } } }] })

let autoReply = null
function push(sessionId, text, rpcId) {
  const st = store.get(sessionId)
  if (!st) return
  st.seq += 1
  st.events.push({ seq: st.seq, type: 'user/message', data: { source: { rpcId } } })
  st.seq += 1
  st.events.push({ seq: st.seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  st.seq += 1
  st.events.push({ seq: st.seq, type: 'turn/end', data: { reason: { kind: 'completed' } } })
}

const inner = {
  tools: { register(t) { globalThis.__tool = t; return () => {} } },
  sessionController: {
    async prompt(args, signal) {
      prompts.push(args)
      if (autoReply && autoReply.match(args)) {
        setTimeout(() => push(args.sessionId, autoReply.text, args.requestId), 20)
      }
      return { accepted: true }
    },
    async create() {
      if (!store.has('new-sess')) store.set('new-sess', { seq: 0, events: [] })
      return { sessionId: 'new-sess' }
    },
  },
  sessionQuery: {
    async listEvents(id) { return (store.get(id) || { events: [] }).events },
    async readSession(id) { return { events: (store.get(id) || { events: [] }).events } },
    async listSessions() { return sessions },
    async readTitleSnapshots(ids) { return ids.map((sessionId) => ({ status: 'fulfilled', sessionId, value: { title: 't-' + sessionId } })) },
  },
  workspaceRegistry: {
    list() { return [] },
    async create(p, name) { return { id: 'ws-1', title: name, path: p } },
  },
}

const ctx = {
  inject(names, cb) { cb(inner) },
  effect(fn) { fn() },
}
const config = {
  workstations: [
    { name: '甲', sessionId: 'sess-A' },
    { name: '乙', sessionId: 'sess-B' },
  ],
  pingTimeoutMs: 5000,
}
mod.apply(ctx, config)
const tool = globalThis.__tool
const results = []
function ok(name, cond) { results.push([name, cond]); console.log((cond ? 'PASS ' : 'FAIL ') + name) }

let threw = ''
try { await tool.execute({ action: 'send', workstation: '甲', task: 'x', expectation: 'y' }, {}) } catch (e) { threw = String(e.message || e) }
ok('未ping时 send 被拒绝', threw.includes('连通性测试'))
ok('拒绝信息指向 ping', threw.includes('action "ping"'))

const ping = await tool.execute({ action: 'ping', workstation: '甲' }, {})
ok('ping 返回 dispatchId', typeof ping.dispatchId === 'string' && ping.dispatchId.length > 0)
ok('ping 发送原文完全一致', prompts[0].content[0].text === PING)

const before = await tool.execute({ action: 'check', dispatch_id: ping.dispatchId }, {})
ok('未回复时 check 为 pending', before.dispatches[0].status === 'pending')

push('sess-A', PING, prompts[0].requestId)
const passed = await tool.execute({ action: 'check', dispatch_id: ping.dispatchId }, {})
ok('正确回复后 pingPassed=true', passed.dispatches[0].pingPassed === true && passed.dispatches[0].status === 'done')

const send = await tool.execute({ action: 'send', workstation: '甲', task: '任务', expectation: '要 A' }, {})
ok('通过后 send 成功', send.action === 'send' && send.accepted === true)

const ping2 = await tool.execute({ action: 'ping', workstation: '甲' }, {})
push('sess-A', '随便说点什么', prompts[prompts.length - 1].requestId)
const failed = await tool.execute({ action: 'check', dispatch_id: ping2.dispatchId }, {})
ok('错误回复判定为未通过', failed.dispatches[0].pingPassed === false)
threw = ''
try { await tool.execute({ action: 'send', workstation: '甲', task: 'x', expectation: 'y' }, {}) } catch (e) { threw = String(e.message || e) }
ok('最近一次测试失败后 send 被拦', threw.includes('连通性测试'))

const list = await tool.execute({ action: 'list' }, {})
const a = list.workstations.find((w) => w.name === '甲')
const b = list.workstations.find((w) => w.name === '乙')
ok('list 显示甲未通过、乙未测试', a.pingStatus === 'failed' && b.pingStatus === 'none')

// new_workspace：自动 ping，通过后才派单
autoReply = { text: PING, match: (args) => args.sessionId === 'new-sess' && args.content[0].text === PING }
const tmp = await mkdtemp(path.join(os.tmpdir(), 'postman-'))
const nw = await tool.execute({ action: 'new_workspace', name: '新工位', task: '干活', expectation: '要 B', path: tmp }, {})
ok('new_workspace 自动 ping 后成功派单', nw.action === 'new_workspace' && nw.accepted === true)
ok('new_workspace 发了 2 条消息（ping + 任务）', prompts.filter((p) => p.sessionId === 'new-sess').length === 2)
autoReply = null
await rm(tmp, { recursive: true, force: true })

const failedCount = results.filter(([, v]) => !v).length
console.log(`\n${results.length - failedCount}/${results.length} 通过`)
process.exit(failedCount ? 1 : 0)
