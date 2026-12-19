/**
 * 中文证据徽章 —— Client 端（跑在界面里）。
 *
 * 在每条回答的末尾（回合尾部插槽 conversation.chat.turnTail）加一枚小徽章，
 * 告诉用户这一轮回答有没有工具调用作为依据：
 *
 *   有工具依据   ：本轮至少有一次工具调用成功返回
 *   仅模型推断   ：本轮没有调用任何工具
 *   工具调用均失败 / 工具调用未完成：调用了但没有可用结果
 *
 * 它只读会话里的工具调用记录，不联网、不发额外模型请求。
 */

window.__ModuleLoader__.load({
  id: '@local/zh-evidence',

  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'zh-evidence'

    // 本插件用到的界面文案。DSH 要求至少提供 zh 和 en 两套。
    const zh = {
      'badge.ok': '有工具依据',
      'badge.none': '无工具调用 · 仅模型推断',
      'badge.failed': '工具调用均失败 · 未经核实',
      'badge.pending': '工具尚未返回 · 暂无依据',
      'count.read': '读取 {n}',
      'count.run': '命令 {n}',
      'count.web': '联网 {n}',
      'count.write': '写入 {n}',
      'count.sub': '子任务 {n}',
      'count.other': '工具 {n}',
      'count.failed': '失败 {n}',
      'badge.tip': '根据本轮会话中的工具调用自动统计：只表示有没有借助工具，不代表结论一定正确。',
    }

    const en = {
      'badge.ok': 'Tool-backed',
      'badge.none': 'No tool calls · model inference only',
      'badge.failed': 'All tool calls failed · unverified',
      'badge.pending': 'Tool result pending · no evidence yet',
      'count.read': 'read {n}',
      'count.run': 'command {n}',
      'count.web': 'web {n}',
      'count.write': 'write {n}',
      'count.sub': 'subtask {n}',
      'count.other': 'tool {n}',
      'count.failed': 'failed {n}',
      'badge.tip': 'Computed from this turn’s tool calls. It only shows whether tools were used, not whether the answer is correct.',
    }

    /** 把工具名归到几类，方便在徽章上显示。 */
    function classifyTool(name) {
      if (name === 'read' || name === 'read_image' || name === 'grep' || name === 'glob' || name.endsWith('_inspect')) return 'read'
      if (name === 'bash' || name === 'pwsh' || name === 'exec_command' || name === 'write_stdin' || name === 'run_code' || name.startsWith('terminal_')) return 'run'
      if (name === 'web_search' || name === 'web_fetch') return 'web'
      if (name === 'write' || name === 'edit' || name === 'apply_patch') return 'write'
      if (name === 'subagent' || name.startsWith('subagent_')) return 'sub'
      return 'other'
    }

    /**
     * 统计某一回合里的工具调用。
     * 返回一个以逗号分隔的字符串（原始值，便于 useChat 比较）：
     *   ok, failed, pending, read, run, web, write, sub, other
     */
    function summarizeTurn(snapshot, turnNumber) {
      const keys = snapshot.locations.getTurn(turnNumber)
      if (!keys || keys.length === 0) return ''
      const counts = { read: 0, run: 0, web: 0, write: 0, sub: 0, other: 0 }
      let ok = 0
      let failed = 0
      let pending = 0

      for (const key of keys) {
        const node = snapshot.nodes.get(key)
        if (!node || node.kind !== 'tool-call') continue
        const root = node.data && node.data.root
        if (!root) continue

        const name = String(root.name || (root.call && root.call.name) || '')
        counts[classifyTool(name)] += 1

        if (root.kind === 'tool-result') {
          if (root.isError === true) failed += 1
          else ok += 1
        } else {
          pending += 1
        }
      }

      return [ok, failed, pending, counts.read, counts.run, counts.web, counts.write, counts.sub, counts.other].join(',')
    }

    /** 回合尾部的徽章组件。useChat 和 t 由 DSH 作为标准属性注入。 */
    function EvidenceTail(props) {
      const { turn, useChat, t } = props
      const turnNumber = turn && typeof turn.turn === 'number' ? turn.turn : -1
      const summary = useChat((snapshot) => summarizeTurn(snapshot, turnNumber))
      if (!summary) return null

      const values = summary.split(',').map(Number)
      const ok = values[0]
      const failed = values[1]
      const pending = values[2]
      const read = values[3]
      const run = values[4]
      const web = values[5]
      const write = values[6]
      const sub = values[7]
      const other = values[8]
      const total = ok + failed + pending

      let label
      let tone
      if (total === 0) {
        label = t('badge.none')
        tone = 'neutral'
      } else if (ok > 0) {
        label = t('badge.ok')
        tone = 'ok'
      } else if (pending > 0) {
        label = t('badge.pending')
        tone = 'warn'
      } else {
        label = t('badge.failed')
        tone = 'bad'
      }

      const parts = []
      if (read) parts.push(t('count.read', { n: read }))
      if (run) parts.push(t('count.run', { n: run }))
      if (web) parts.push(t('count.web', { n: web }))
      if (write) parts.push(t('count.write', { n: write }))
      if (sub) parts.push(t('count.sub', { n: sub }))
      if (other) parts.push(t('count.other', { n: other }))
      if (failed) parts.push(t('count.failed', { n: failed }))
      const counts = parts.join(' · ')

      const dot = tone === 'ok' ? '#2f9e5f' : tone === 'warn' ? '#c98a12' : tone === 'bad' ? '#d1483f' : '#8b8f98'

      return h(
        'div',
        {
          title: t('badge.tip'),
          'data-zh-evidence': tone,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '6px',
            alignSelf: 'flex-start',
            margin: '6px 0 0',
            padding: '2px 10px',
            borderRadius: '999px',
            border: '0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
            background: 'var(--dsw-alias-card-fill, transparent)',
            color: 'var(--dsw-alias-label-secondary, inherit)',
            fontSize: '12px',
            lineHeight: '18px',
          },
        },
        h('span', {
          'aria-hidden': true,
          style: { width: '6px', height: '6px', borderRadius: '50%', background: dot, flex: 'none' },
        }),
        h('span', null, label),
        counts ? h('span', { style: { opacity: 0.75 } }, ' · ' + counts) : null,
      )
    }

    return {
      inject: ['slots', 'locale'],

      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'zh-evidence: dictionaries')
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.turnTail',
              id: 'zh-evidence',
              locale: NS,
            },
            EvidenceTail,
          ),
        )
      },
    }
  },
})
