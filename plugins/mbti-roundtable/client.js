/**
 * MBTI 圆桌 —— Client 端（跑在界面里）。
 *
 * 在每条回答的末尾（conversation.chat.turnTail）加徽章：
 *   - 本轮调用过 mbti_roundtable：显示评分徽章（前 3 名），点开看六维需求 + 16 型条形图 + “开圆桌会议”按钮；
 *   - 本轮调用过 mbti_roundtable_meeting：显示圆桌徽章，点开看评议与回应。
 *
 * 数据来自工具结果的 presentationMeta（结构化数据），不额外请求模型。
 */

window.__ModuleLoader__.load({
  id: '@local/mbti-roundtable',

  factory(require) {
    const React = require('react')
    const h = React.createElement

    const COLORS = {
      key: '#4c8bf5',
      critic: '#9aa4b2',
      demand: '#5a9e6f',
      error: '#d1483f',
      card: 'var(--dsw-alias-card-fill, rgba(127,127,127,0.08))',
      border: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.25))',
      text: 'var(--dsw-alias-label-primary, inherit)',
      secondary: 'var(--dsw-alias-label-secondary, inherit)',
      tertiary: 'var(--dsw-alias-label-tertiary, inherit)',
    }

    function shortText(value, limit) {
      const text = String(value ?? '').replace(/\s+/g, ' ').trim()
      return text.length > limit ? `${text.slice(0, limit)}…` : text
    }

    /** 从本轮聊天快照里读出 MBTI 工具结果的 meta（结构化数据）。 */
    function extractTurnData(snapshot, turnNumber) {
      const keys = snapshot.locations.getTurn(turnNumber)
      if (!keys || keys.length === 0) return ''
      let rating = null
      let meeting = null
      for (const key of keys) {
        const node = snapshot.nodes.get(key)
        if (!node || node.kind !== 'tool-call') continue
        const root = node.data && node.data.root
        if (!root || root.kind !== 'tool-result') continue
        const meta = root.meta
        if (!meta || typeof meta !== 'object') continue
        if (meta.kind === 'mbti-rating') rating = meta
        else if (meta.kind === 'mbti-meeting') meeting = meta
      }
      if (!rating && !meeting) return ''
      return JSON.stringify({ rating, meeting })
    }

    const pillBase = {
      display: 'inline-flex',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: '6px',
      alignSelf: 'flex-start',
      padding: '2px 10px',
      borderRadius: '999px',
      border: `0.5px solid ${COLORS.border}`,
      background: COLORS.card,
      color: COLORS.secondary,
      fontSize: '12px',
      lineHeight: '18px',
      cursor: 'pointer',
      userSelect: 'none',
    }

    const cardStyle = {
      marginTop: '6px',
      padding: '10px 12px',
      borderRadius: '10px',
      border: `0.5px solid ${COLORS.border}`,
      background: COLORS.card,
      color: COLORS.text,
      fontSize: '12px',
      lineHeight: '18px',
      maxWidth: '760px',
      width: '100%',
      boxSizing: 'border-box',
    }

    const sectionTitle = {
      margin: '10px 0 4px',
      fontSize: '12px',
      fontWeight: 600,
      color: COLORS.secondary,
    }

    const smallNote = {
      fontSize: '11px',
      lineHeight: '16px',
      color: COLORS.tertiary,
    }

    function Bar(props) {
      const pct = Math.max(0, Math.min(100, Number(props.value) || 0))
      return h(
        'div',
        {
          style: {
            flex: 1,
            minWidth: '40px',
            height: '6px',
            borderRadius: '3px',
            background: 'rgba(127,127,127,0.18)',
            overflow: 'hidden',
          },
        },
        h('div', {
          style: {
            width: `${pct}%`,
            height: '100%',
            borderRadius: '3px',
            background: props.color || COLORS.key,
          },
        }),
      )
    }

    function ViewBlock(props) {
      const { view, label, color } = props
      return h(
        'div',
        { style: { marginTop: '6px' } },
        h(
          'div',
          { style: { fontWeight: 600, color: color || COLORS.secondary, marginBottom: '2px' } },
          `${view.type} ${view.nickname || ''}${label ? ` · ${label}` : ''}`,
        ),
        view.error
          ? h('div', { style: { color: COLORS.error, whiteSpace: 'pre-wrap' } }, `[失败] ${view.error}`)
          : h('div', { style: { whiteSpace: 'pre-wrap', color: COLORS.text } }, view.text || '（空）'),
      )
    }

    /** 评分徽章。 */
    function RatingBadge(props) {
      const { meta, inputActions } = props
      const [open, setOpen] = React.useState(false)
      const ranking = Array.isArray(meta.ranking) ? meta.ranking : []
      const selected = Array.isArray(meta.selected) ? meta.selected : []
      const demand = Array.isArray(meta.demand) ? meta.demand : []
      const selectedSet = new Set(selected)
      const top3 = ranking.slice(0, 3)

      const startMeeting = (event) => {
        event.stopPropagation()
        if (!inputActions || typeof inputActions.setDraft !== 'function') return
        const ordered = ranking.filter((item) => selectedSet.has(item.type)).map((item) => item.type)
        const list = ordered.length ? ordered : selected
        const text = '请调用 mbti_roundtable_meeting 工具，围绕下面这个话题开 MBTI 圆桌会议：\n\n'
          + `topic：${meta.topic}\n`
          + `participants：${list.join(', ')}\n\n`
          + '要求：复用最近一次评分里的细析，按工具规则进行圆桌（主讲 + 评议 + 回应），最后用中文写会议总结：共识、分歧、建议。'
        try {
          inputActions.setDraft(text)
          if (typeof inputActions.submit === 'function') inputActions.submit()
        } catch {
          // 发送失败时文字会留在输入框里，用户可以自己按回车
        }
        setOpen(false)
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', width: '100%' } },
        h(
          'div',
          {
            style: pillBase,
            role: 'button',
            tabIndex: 0,
            title: '点击展开评分详情',
            onClick: () => setOpen(!open),
          },
          h('span', null, 'MBTI 评分'),
          ...top3.map((item) => h('span', {
            key: item.type,
            style: { fontWeight: 600, color: COLORS.text },
          }, `${item.type} ${item.score}`)),
          h('span', { style: { marginLeft: '2px' } }, open ? '收起' : '展开'),
        ),
        open
          ? h(
            'div',
            { style: cardStyle },
            h('div', { style: { whiteSpace: 'pre-wrap' } }, `话题：${shortText(meta.topic, 260)}`),
            meta.guardAdded
              ? h('div', { style: { ...smallNote, marginTop: '2px' } }, `保底加入：${meta.guardAdded}`)
              : null,
            h('div', { style: sectionTitle }, '工作需求（0–5）'),
            ...demand.map((dim) => h(
              'div',
              { key: dim.key, style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '3px' } },
              h('div', { style: { width: '92px', flex: 'none' } }, `${dim.label} ${dim.score}/5`),
              h(Bar, { value: (dim.score / 5) * 100, color: COLORS.demand }),
              dim.reason
                ? h('div', { style: { ...smallNote, flex: 1, minWidth: '80px' } }, dim.reason)
                : h('div', { style: { flex: 1 } }),
            )),
            h('div', { style: sectionTitle }, '16 型匹配分（公式计算）'),
            ...ranking.map((item, index) => {
              const picked = selectedSet.has(item.type)
              return h(
                'div',
                {
                  key: item.type,
                  title: (item.drivers && item.drivers.length) ? `主要来源：${item.drivers.join('、')}` : undefined,
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '1px 4px',
                    borderRadius: '4px',
                    background: picked ? 'rgba(76,139,245,0.09)' : 'transparent',
                  },
                },
                h('div', { style: { width: '20px', flex: 'none', color: COLORS.tertiary } }, `${index + 1}.`),
                h('div', { style: { width: '96px', flex: 'none' } }, `${item.type} ${item.nickname}`),
                h('div', { style: { width: '38px', flex: 'none', textAlign: 'right', fontWeight: picked ? 600 : 400 } }, String(item.score)),
                h(Bar, { value: item.score, color: picked ? COLORS.key : COLORS.critic }),
                item.type === meta.guardAdded
                  ? h('span', { style: { ...smallNote, flex: 'none' } }, '保底')
                  : null,
              )
            }),
            h(
              'div',
              { style: { marginTop: '10px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              h(
                'button',
                {
                  type: 'button',
                  onClick: startMeeting,
                  disabled: !inputActions,
                  style: {
                    padding: '4px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    background: inputActions ? COLORS.key : 'rgba(127,127,127,0.3)',
                    color: '#fff',
                    fontSize: '12px',
                    lineHeight: '18px',
                    cursor: inputActions ? 'pointer' : 'not-allowed',
                    fontFamily: 'inherit',
                  },
                },
                '开圆桌会议',
              ),
              h('span', { style: smallNote }, '主讲 + 评议 + 回应，复用上面的细析'),
            ),
          )
          : null,
      )
    }

    /** 圆桌会议徽章。 */
    function MeetingBadge(props) {
      const { meta } = props
      const [open, setOpen] = React.useState(false)
      const participants = Array.isArray(meta.participants) ? meta.participants : []
      const initial = Array.isArray(meta.initial) ? meta.initial : []
      const critiques = Array.isArray(meta.critiques) ? meta.critiques : []
      const responses = Array.isArray(meta.responses) ? meta.responses : []

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', width: '100%' } },
        h(
          'div',
          {
            style: pillBase,
            role: 'button',
            tabIndex: 0,
            title: '点击展开会议记录',
            onClick: () => setOpen(!open),
          },
          h('span', null, 'MBTI 圆桌会'),
          h('span', { style: { fontWeight: 600, color: COLORS.text } }, `${participants.length} 人`),
          h('span', null, `评议 ${critiques.length} · 回应 ${responses.length}`),
          h('span', { style: { marginLeft: '2px' } }, open ? '收起' : '展开'),
        ),
        open
          ? h(
            'div',
            { style: cardStyle },
            h('div', { style: { whiteSpace: 'pre-wrap' } }, `话题：${shortText(meta.topic, 260)}`),
            h('div', { style: { ...smallNote, marginTop: '4px' } },
              participants.map((p) => `${p.type} ${p.nickname || ''}（${p.role === 'key' ? '主讲' : '评议'}${typeof p.score === 'number' ? `，${p.score} 分` : ''}）`).join('；')),
            !meta.reusedAnalyses && initial.length > 0
              ? h(
                'div',
                null,
                h('div', { style: sectionTitle }, '初评（主讲，现场生成）'),
                ...initial.map((view) => h(ViewBlock, { key: `i-${view.type}`, view })),
              )
              : null,
            critiques.length > 0
              ? h(
                'div',
                null,
                h('div', { style: sectionTitle }, '评议'),
                ...critiques.map((view) => h(ViewBlock, { key: `c-${view.type}`, view, label: '评议', color: COLORS.critic })),
              )
              : null,
            responses.length > 0
              ? h(
                'div',
                null,
                h('div', { style: sectionTitle }, '回应（主讲）'),
                ...responses.map((view) => h(ViewBlock, { key: `r-${view.type}`, view, label: '回应', color: COLORS.key })),
              )
              : null,
            meta.reusedAnalyses
              ? h('div', { style: { ...smallNote, marginTop: '8px' } }, '初评复用了上一次评分里的细析。')
              : null,
          )
          : null,
      )
    }

    /** 回合尾部的 MBTI 徽章。useChat、inputActions 由 DSH 作为标准属性提供。 */
    function MbtiTail(props) {
      const { turn, useChat, inputActions } = props
      const turnNumber = turn && typeof turn.turn === 'number' ? turn.turn : -1
      const raw = useChat((snapshot) => extractTurnData(snapshot, turnNumber))
      if (!raw) return null

      let data
      try {
        data = JSON.parse(raw)
      } catch {
        return null
      }
      const parts = []
      if (data.meeting) parts.push(h(MeetingBadge, { key: 'meeting', meta: data.meeting }))
      if (data.rating) parts.push(h(RatingBadge, { key: 'rating', meta: data.rating, inputActions }))
      if (parts.length === 0) return null
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'stretch', width: '100%' } }, ...parts)
    }

    return {
      inject: ['slots'],

      apply(ctx) {
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.turnTail',
              id: 'mbti-roundtable',
              order: 55,
            },
            MbtiTail,
          ),
        )
      },
    }
  },
})
