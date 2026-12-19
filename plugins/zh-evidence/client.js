/**
 * 中文证据徽章 —— Client 端（跑在界面里）。
 *
 * 在每条回答的末尾（回合尾部插槽 conversation.chat.turnTail）加一枚小徽章：
 *   客观统计本轮的工具调用次数、成功/失败/进行中；
 *   点击徽章可展开明细：每条调用的类别、状态、说明文字。
 *
 * 它只读会话里的工具调用记录，不联网、不发额外模型请求。
 */

window.__ModuleLoader__.load({
  id: '@local/zh-evidence',

  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'zh-evidence'

    // 界面文案。DSH 要求至少提供 zh 和 en 两套。
    const zh = {
      'badge.none': '本轮无工具调用 · 仅模型推断',
      'badge.total': '本轮工具调用 {n} 次',
      'badge.okCount': '成功 {n}',
      'badge.failCount': '失败 {n}',
      'badge.pendingCount': '进行中 {n}',
      'badge.tip': '根据本轮会话中的工具调用自动统计：只表示有没有借助工具，不代表结论一定正确。点击查看明细。',
      'detail.title': '本轮工具调用明细',
      'detail.purpose': '目的',
      'detail.category.read': '读取',
      'detail.category.run': '命令',
      'detail.category.web': '联网',
      'detail.category.write': '写入',
      'detail.category.sub': '子任务',
      'detail.category.other': '工具',
      'detail.state.ok': '成功',
      'detail.state.failed': '失败',
      'detail.state.pending': '进行中',
      'detail.toggleShow': '展开明细',
      'detail.toggleHide': '收起明细',
      'settings.title': '中文步骤说明与证据徽章',
      'settings.description': '控制界面里的中文步骤说明、回答末尾的证据徽章和「目的」行。改动立即生效。',
      'settings.chineseSteps': '中文步骤说明',
      'settings.chineseStepsHint': '要求工具说明用中文，并写成「为了…：…」',
      'settings.evidenceBadge': '证据徽章',
      'settings.evidenceBadgeHint': '在每条回答末尾显示本轮的调用统计',
      'settings.purposeLine': '明细里的「目的」',
      'settings.purposeLineHint': '没有说明的工具，用同一步的思考摘录说明它为什么做',
      'settings.unavailable': '插件配置尚未就绪，暂时不能修改',
    }

    const en = {
      'badge.none': 'No tool calls this turn · model inference only',
      'badge.total': 'Tool calls this turn: {n}',
      'badge.okCount': '{n} succeeded',
      'badge.failCount': '{n} failed',
      'badge.pendingCount': '{n} running',
      'badge.tip': 'Computed from this turn’s tool calls. It only shows whether tools were used, not whether the answer is correct. Click for details.',
      'detail.title': 'Tool calls this turn',
      'detail.purpose': 'Purpose',
      'detail.category.read': 'read',
      'detail.category.run': 'command',
      'detail.category.web': 'web',
      'detail.category.write': 'write',
      'detail.category.sub': 'subtask',
      'detail.category.other': 'tool',
      'detail.state.ok': 'ok',
      'detail.state.failed': 'failed',
      'detail.state.pending': 'running',
      'detail.toggleShow': 'Show details',
      'detail.toggleHide': 'Hide details',
      'settings.title': 'Chinese step notes and evidence',
      'settings.description': 'Controls the Chinese step notes, the evidence badge at the end of each reply, and the purpose lines. Changes apply immediately.',
      'settings.chineseSteps': 'Chinese step notes',
      'settings.chineseStepsHint': 'Ask for tool notes in Chinese as 「为了…：…」',
      'settings.evidenceBadge': 'Evidence badge',
      'settings.evidenceBadgeHint': 'Show this turn’s tool-call counts at the end of each reply',
      'settings.purposeLine': 'Purpose lines',
      'settings.purposeLineHint': 'For tools without a description, show the same-step reasoning excerpt as why',
      'settings.unavailable': 'Plugin configuration is not ready yet',
    }

    /** 把工具名归到几类。 */
    function classifyTool(name) {
      if (name === 'read' || name === 'read_image' || name === 'grep' || name === 'glob' || name.endsWith('_inspect')) return 'read'
      if (name === 'bash' || name === 'pwsh' || name === 'exec_command' || name === 'write_stdin' || name === 'run_code' || name.startsWith('terminal_')) return 'run'
      if (name === 'web_search' || name === 'web_fetch') return 'web'
      if (name === 'write' || name === 'edit' || name === 'apply_patch') return 'write'
      if (name === 'subagent' || name.startsWith('subagent_')) return 'sub'
      return 'other'
    }

    // 从工具参数里取一句简短说明时，按这个顺序找第一个有内容的字段
    const DETAIL_KEYS = [
      'title', 'description', 'objective', 'task', 'task_name', 'name', 'question', 'questions',
      'prompt', 'message', 'command', 'cmd', 'query', 'queries', 'pattern', 'url', 'uri',
      'file_path', 'path', 'target',
    ]

    function shortText(value, max) {
      if (typeof value !== 'string') return ''
      const text = value.replace(/\s+/g, ' ').trim()
      if (!text) return ''
      return text.length > max ? text.slice(0, max - 1) + '…' : text
    }

    function pickText(value) {
      if (typeof value === 'string') return shortText(value, 120)
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === 'object') {
            const text = pickText(item.question ?? item.title ?? item.name ?? item.text ?? item.description)
            if (text) return text
          } else if (typeof item === 'string') {
            const text = shortText(item, 120)
            if (text) return text
          }
        }
      }
      return ''
    }

    /**
     * 从一条工具调用的参数里取出用于展示的那句话。
     * 返回 { label, fromDescription }：fromDescription 为 true 表示这句话来自 description 参数，
     * 它按提示词约定已经写成了「为了…：…」，不必再补思考摘录。
     */
    function pickLabel(root) {
      // 先单独看 description：提示词要求它写成「为了<目的>：<动作>」
      const raw = (root.call && root.call.argsRaw) || root.argsRaw
      let parsed = null
      if (typeof raw === 'string' && raw.trim()) {
        try {
          const value = JSON.parse(raw)
          if (value && typeof value === 'object') parsed = value
        } catch {
          // 参数还在流式输出、不是完整 JSON，往下走
        }
      }
      if (parsed && typeof parsed.description === 'string' && parsed.description.trim()) {
        return { label: shortText(parsed.description, 120), fromDescription: true }
      }

      if (parsed) {
        for (const key of DETAIL_KEYS) {
          const text = pickText(parsed[key])
          if (text) return { label: text, fromDescription: false }
        }
      }

      // 用参数读取器逐字段看（运行中的调用）
      const args = root.args
      if (args && typeof args.has === 'function') {
        try {
          if (args.has('description')) {
            const text = pickText(args.value('description'))
            if (text) return { label: text, fromDescription: true }
          }
        } catch {
          // 读不了就算了
        }
        for (const key of DETAIL_KEYS) {
          try {
            if (!args.has(key)) continue
            const text = pickText(args.value(key))
            if (text) return { label: text, fromDescription: false }
          } catch {
            // 某个字段读不了就算了
          }
        }
      }
      return { label: '', fromDescription: false }
    }

    /** 从一条助手步骤的思考内容里，取最后一段作为"这一步为什么做"的摘录。 */
    function reasoningExcerpt(node) {
      const blocks = (node.data && node.data.blocks) || []
      for (let index = blocks.length - 1; index >= 0; index -= 1) {
        const block = blocks[index]
        if (!block || block.kind !== 'reasoning' || typeof block.text !== 'string') continue
        const paragraphs = block.text.split(/\r?\n[\t ]*\r?\n/)
        for (let p = paragraphs.length - 1; p >= 0; p -= 1) {
          const line = paragraphs[p].replace(/\*\*/g, ' ').replace(/\s+/g, ' ').trim()
          if (line) return shortText(line, 140)
        }
      }
      return ''
    }

    /** 建立"步骤号 → 思考摘录"的映射，供没有 description 的工具使用。 */
    function purposeByStep(snapshot, turnNumber) {
      const map = new Map()
      const keys = snapshot.locations.getTurn(turnNumber) || []
      for (const key of keys) {
        const node = snapshot.nodes.get(key)
        if (!node || node.kind !== 'assistant-step') continue
        const step = node.data && node.data.step
        if (typeof step !== 'number') continue
        const text = reasoningExcerpt(node)
        if (text) map.set(step, text)
      }
      return map
    }

    /** 工具调用属于第几步：优先看节点的 location，取不到再看 root.step。 */
    function stepOfToolNode(node, root) {
      const location = node.location
      if (location && location.kind === 'step' && location.step && typeof location.step.step === 'number') {
        return location.step.step
      }
      if (root && typeof root.step === 'number') return root.step
      return undefined
    }

    /**
     * 统计某一回合里的工具调用，返回一段 JSON 字符串。
     * 故意返回字符串：useChat 的选择器用值比较，字符串是最稳定的。
     */
    function summarizeTurn(snapshot, turnNumber) {
      const keys = snapshot.locations.getTurn(turnNumber)
      if (!keys || keys.length === 0) return ''

      const items = []
      const purposes = purposeByStep(snapshot, turnNumber)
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
        const category = classifyTool(name)
        counts[category] += 1

        let state = 'pending'
        if (root.kind === 'tool-result') {
          state = root.isError === true ? 'failed' : 'ok'
        }
        if (state === 'ok') ok += 1
        else if (state === 'failed') failed += 1
        else pending += 1

        const error = state === 'failed' && root.error
          ? shortText(String(root.error.reason || root.error.code || root.error.name || ''), 80)
          : ''

        // 有 description 的工具：说明本身就是「为了…：…」；没有的工具：附上同一步的思考摘录
        const picked = pickLabel(root)
        let purpose = ''
        if (!picked.fromDescription) {
          const step = stepOfToolNode(node, root)
          if (step !== undefined) purpose = purposes.get(step) || ''
        }

        items.push({ name: shortText(name, 40), category, state, label: picked.label, purpose, error })
      }

      return JSON.stringify({ ok, failed, pending, counts, items })
    }

    const DOT_COLORS = {
      ok: '#2f9e5f',
      failed: '#d1483f',
      pending: '#c98a12',
      neutral: '#8b8f98',
    }

    function dotStyle(tone) {
      return { width: '6px', height: '6px', borderRadius: '50%', background: DOT_COLORS[tone] || DOT_COLORS.neutral, flex: 'none' }
    }

    /** 回合尾部的徽章组件。useChat、t、useZhConfig 由 DSH 作为标准/注入属性提供。 */
    function EvidenceTail(props) {
      const { turn, useChat, t, useZhConfig } = props
      const [open, setOpen] = React.useState(false)
      const showBadge = useZhConfig((snapshot) => snapshot.value?.evidenceBadge !== false)
      const showPurpose = useZhConfig((snapshot) => snapshot.value?.purposeLine !== false)
      const turnNumber = turn && typeof turn.turn === 'number' ? turn.turn : -1
      const raw = useChat((snapshot) => summarizeTurn(snapshot, turnNumber))
      if (!showBadge || !raw) return null

      let data
      try {
        data = JSON.parse(raw)
      } catch {
        return null
      }

      const total = data.ok + data.failed + data.pending
      const pillBase = {
        display: 'inline-flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '6px',
        alignSelf: 'flex-start',
        padding: '2px 10px',
        borderRadius: '999px',
        border: '0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
        background: 'var(--dsw-alias-card-fill, transparent)',
        color: 'var(--dsw-alias-label-secondary, inherit)',
        fontSize: '12px',
        lineHeight: '18px',
        fontFamily: 'inherit',
      }

      // 没有任何工具调用：只是一句话，不可展开
      if (total === 0) {
        return h(
          'div',
          {
            title: t('badge.tip'),
            'data-zh-evidence': 'neutral',
            style: Object.assign({}, pillBase, { margin: '6px 0 0' }),
          },
          h('span', { 'aria-hidden': true, style: dotStyle('neutral') }),
          h('span', null, t('badge.none')),
        )
      }

      const tone = data.ok > 0 ? 'ok' : data.pending > 0 ? 'pending' : 'failed'
      const parts = [t('badge.total', { n: total })]
      if (data.ok) parts.push(t('badge.okCount', { n: data.ok }))
      if (data.failed) parts.push(t('badge.failCount', { n: data.failed }))
      if (data.pending) parts.push(t('badge.pendingCount', { n: data.pending }))

      const button = h(
        'button',
        {
          type: 'button',
          title: t('badge.tip'),
          'aria-expanded': open,
          'aria-label': open ? t('detail.toggleHide') : t('detail.toggleShow'),
          'data-zh-evidence': tone,
          onClick: () => setOpen((value) => !value),
          style: Object.assign({}, pillBase, { cursor: 'pointer', textAlign: 'left' }),
        },
        h('span', { 'aria-hidden': true, style: dotStyle(tone) }),
        h('span', null, parts.join(' · ')),
        h('span', { 'aria-hidden': true, style: { opacity: 0.6, fontSize: '10px' } }, open ? '▲' : '▼'),
      )

      if (!open) {
        return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', margin: '6px 0 0' } }, button)
      }

      const list = h(
        'ul',
        { style: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' } },
        data.items.map((item, index) => h(
          'li',
          {
            key: index,
            style: { display: 'flex', flexDirection: 'column', gap: '2px' },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'flex-start', flexWrap: 'wrap', gap: '6px' } },
            h('span', { 'aria-hidden': true, style: Object.assign({ marginTop: '6px' }, dotStyle(item.state)) }),
            h('span', { style: { opacity: 0.8, flex: 'none' } }, t('detail.category.' + item.category)),
            h('span', { style: { flex: 'none' } }, t('detail.state.' + item.state)),
            h('span', { style: { wordBreak: 'break-word' } }, item.label || item.name),
            item.error ? h('span', { style: { opacity: 0.7 } }, '（' + item.error + '）') : null,
          ),
          item.purpose && showPurpose
            ? h(
              'div',
              { style: { paddingLeft: '12px', opacity: 0.7, lineHeight: '17px' } },
              t('detail.purpose') + '：' + item.purpose,
            )
            : null,
        )),
      )

      const panel = h(
        'div',
        {
          role: 'region',
          'aria-label': t('detail.title'),
          style: {
            marginTop: '4px',
            padding: '6px 10px',
            borderRadius: '8px',
            border: '0.5px solid var(--dsw-alias-border-l1, rgba(127,127,127,0.25))',
            background: 'var(--dsw-alias-card-fill, transparent)',
            color: 'var(--dsw-alias-label-secondary, inherit)',
            fontSize: '12px',
            lineHeight: '18px',
          },
        },
        h('div', { style: { opacity: 0.7, marginBottom: '4px' } }, t('detail.title')),
        list,
      )

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', margin: '6px 0 0' } },
        button,
        panel,
      )
    }

    /* ------------------------- 设置页里的开关界面 ------------------------- */

    const SETTING_TOGGLES = [
      { key: 'chineseSteps', label: 'settings.chineseSteps', hint: 'settings.chineseStepsHint' },
      { key: 'evidenceBadge', label: 'settings.evidenceBadge', hint: 'settings.evidenceBadgeHint' },
      { key: 'purposeLine', label: 'settings.purposeLine', hint: 'settings.purposeLineHint' },
    ]

    function Switch({ checked, disabled, label, onChange }) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          disabled,
          onClick: onChange,
          style: {
            position: 'relative',
            width: '36px',
            height: '20px',
            flex: 'none',
            padding: '2px',
            borderRadius: '10px',
            border: 'none',
            cursor: disabled ? 'default' : 'pointer',
            background: checked
              ? 'var(--dsw-alias-state-business-primary, #3b82f6)'
              : 'var(--dsw-alias-border-l3, #8b8f98)',
            opacity: disabled ? 0.45 : 1,
            transition: 'background-color 120ms ease',
          },
        },
        h('span', {
          'aria-hidden': true,
          style: {
            display: 'block',
            width: '16px',
            height: '16px',
            borderRadius: '50%',
            background: '#ffffff',
            transform: checked ? 'translateX(16px)' : 'translateX(0)',
            transition: 'transform 120ms ease',
          },
        }),
      )
    }

    /** 设置 → 通用 里的一行：三个开关。 */
    function SettingsRow(props) {
      const { t, useZhConfig, setZhFlag } = props
      const value = useZhConfig((snapshot) => snapshot.value)
      const writable = useZhConfig((snapshot) => snapshot.writable)
      const ready = useZhConfig((snapshot) => snapshot.status === 'ready')
      const disabled = !writable || !ready
      const current = value || {}

      return h(
        'div',
        { style: { padding: '16px 0', borderBottom: '0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.25))' } },
        h('div', { style: { fontSize: '14px', lineHeight: '22px', color: 'var(--dsw-alias-label-primary, inherit)' } }, t('settings.title')),
        h(
          'div',
          { style: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary, inherit)', margin: '4px 0 8px' } },
          t('settings.description'),
        ),
        SETTING_TOGGLES.map(({ key, label, hint }) => {
          const on = current[key] !== false
          return h(
            'div',
            { key, style: { display: 'flex', alignItems: 'center', gap: '12px', padding: '6px 0' } },
            h(
              'div',
              { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-primary, inherit)' } }, t(label)),
              h('div', { style: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary, inherit)' } }, t(hint)),
            ),
            h(Switch, { checked: on, disabled, label: t(label), onChange: () => setZhFlag(key, !on) }),
          )
        }),
        !ready || !writable
          ? h(
            'div',
            { style: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary, inherit)', marginTop: '4px' } },
            t('settings.unavailable'),
          )
          : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'configForms'],

      apply(ctx) {
        // 同一个 ConfigForm 既是徽章的唯一数据源，也是设置页开关的数据源
        const config = ctx.configForms.get('zh-evidence')

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'zh-evidence: dictionaries')

        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.turnTail',
              id: 'zh-evidence',
              locale: NS,
              inject: () => ({ hooks: { zhConfig: config } }),
            },
            EvidenceTail,
          ),
        )

        ctx.slots.inject('settings.general.item', () =>
          ctx.slots.register(
            {
              name: 'settings.general.item',
              id: 'zh-evidence',
              order: 60,
              locale: NS,
              inject: () => ({
                hooks: { zhConfig: config },
                setZhFlag: (key, value) => { void config.set(key, value) },
              }),
            },
            SettingsRow,
          ),
        )
      },
    }
  },
})
