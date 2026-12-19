/**
 * MBTI 圆桌 —— Client 端（跑在界面里）。
 *
 * 两个界面贡献：
 *   1) 回合尾徽章（conversation.chat.turnTail）：
 *      - 本轮调用过 mbti_roundtable：评分徽章，点开看六维需求 + 16 型条形图 + 按钮；
 *      - 本轮调用过 mbti_roundtable_meeting：圆桌徽章，点开看评议与回应。
 *   2) 右侧栏「MBTI 圆桌」页面（sidebarRightTabs + sidebar.right.pane.tab）：
 *      - 当前会话最近一次评分（需求、16 型排名、细析全文）+ 全部圆桌记录；
 *      - 「开圆桌会议」按钮；从徽章或右侧栏引导页均可打开。
 *
 * 数据全部来自工具结果的 presentationMeta（meta），不额外请求模型。
 */

window.__ModuleLoader__.load({
  id: '@local/mbti-roundtable',

  factory(require) {
    const React = require('react')
    const h = React.createElement
    const TAB_ID = '@local/mbti-roundtable'
    const TAB_KIND = 'mbti'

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

    /* ------------------------------ 数据结构/动作 ------------------------------ */

    /** 本轮里出现的评分 / 圆桌 meta。 */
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

    /** 整个会话里的评分（按时间取最新一次）和所有圆桌记录。 */
    function collectSessionData(snapshot) {
      const ratings = []
      const meetings = []
      const consider = (node) => {
        if (!node || node.kind !== 'tool-call') return
        const root = node.data && node.data.root
        if (!root || root.kind !== 'tool-result') return
        const meta = root.meta
        if (!meta || typeof meta !== 'object') return
        // 用工具结果自己的时间戳判断先后（不依赖节点在列表里的位置）。
        const time = typeof root.time === 'number'
          ? root.time
          : (typeof node.anchorSeq === 'number' ? node.anchorSeq : 0)
        if (meta.kind === 'mbti-rating') ratings.push({ time, meta })
        else if (meta.kind === 'mbti-meeting') meetings.push({ time, meta })
      }

      // `nodes.values()` 包含全部节点（包括隐藏的）；没有就退回 order + get。
      if (snapshot.nodes && typeof snapshot.nodes.values === 'function') {
        for (const node of snapshot.nodes.values()) consider(node)
      } else if (Array.isArray(snapshot.order) && snapshot.nodes && typeof snapshot.nodes.get === 'function') {
        for (const key of snapshot.order) consider(snapshot.nodes.get(key))
      }

      ratings.sort((a, b) => a.time - b.time)
      meetings.sort((a, b) => a.time - b.time)
      const latest = ratings.length ? ratings[ratings.length - 1] : null
      return {
        rating: latest ? latest.meta : null,
        ratingCount: ratings.length,
        updatedAt: latest ? latest.time : 0,
        meetings: meetings.map((item) => item.meta),
      }
    }

    function formatStamp(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
      try {
        return new Date(ms).toLocaleString('zh-CN', {
          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
        })
      } catch {
        return ''
      }
    }

    function buildMeetingPrompt(meta) {
      const ranking = Array.isArray(meta.ranking) ? meta.ranking : []
      const selected = Array.isArray(meta.selected) ? meta.selected : []
      const selectedSet = new Set(selected)
      const ordered = ranking.filter((item) => selectedSet.has(item.type)).map((item) => item.type)
      const list = ordered.length ? ordered : selected
      return '请调用 mbti_roundtable_meeting 工具，围绕下面这个话题开 MBTI 圆桌会议：\n\n'
        + `topic：${meta.topic}\n`
        + `participants：${list.join(', ')}\n\n`
        + '要求：复用最近一次评分里的细析，按工具规则进行圆桌（主讲 + 评议 + 回应），最后用中文写会议总结：共识、分歧、建议。'
    }

    function startMeeting(inputActions, meta) {
      if (!inputActions || typeof inputActions.setDraft !== 'function') return false
      try {
        inputActions.setDraft(buildMeetingPrompt(meta))
        if (typeof inputActions.submit === 'function') inputActions.submit()
        return true
      } catch {
        return false
      }
    }

    /* -------------------------------- 样式 -------------------------------- */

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

    const primaryButton = {
      padding: '4px 12px',
      borderRadius: '6px',
      border: 'none',
      background: COLORS.key,
      color: '#fff',
      fontSize: '12px',
      lineHeight: '18px',
      cursor: 'pointer',
      fontFamily: 'inherit',
    }

    const secondaryButton = {
      padding: '4px 12px',
      borderRadius: '6px',
      border: `0.5px solid ${COLORS.border}`,
      background: 'transparent',
      color: COLORS.secondary,
      fontSize: '12px',
      lineHeight: '18px',
      cursor: 'pointer',
      fontFamily: 'inherit',
    }

    const buttonRow = {
      marginTop: '10px',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      flexWrap: 'wrap',
    }

    /* ------------------------------ 共用展示组件 ------------------------------ */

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

    function DemandBars(props) {
      const demand = Array.isArray(props.demand) ? props.demand : []
      return h(
        'div',
        null,
        ...demand.map((dim) => h(
          'div',
          { key: dim.key, style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '3px' } },
          h('div', { style: { width: '92px', flex: 'none' } }, `${dim.label} ${dim.score}/5`),
          h(Bar, { value: (dim.score / 5) * 100, color: COLORS.demand }),
          dim.reason
            ? h('div', { style: { ...smallNote, flex: 1, minWidth: '80px' } }, dim.reason)
            : h('div', { style: { flex: 1 } }),
        )),
      )
    }

    function RankingBars(props) {
      const ranking = Array.isArray(props.ranking) ? props.ranking : []
      const selectedSet = new Set(Array.isArray(props.selected) ? props.selected : [])
      return h(
        'div',
        null,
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
            item.type === props.guardAdded ? h('span', { style: { ...smallNote, flex: 'none' } }, '保底') : null,
          )
        }),
      )
    }

    function DetailsList(props) {
      const details = Array.isArray(props.details) ? props.details : []
      if (details.length === 0) {
        return h('div', { style: smallNote }, '这次评分的细析全文在对话的工具结果里（旧版本 meta 未保存细析）。')
      }
      return h(
        'div',
        null,
        ...details.map((detail) => h(
          'details',
          { key: detail.type, style: { marginTop: '4px' } },
          h(
            'summary',
            { style: { cursor: 'pointer', color: COLORS.secondary } },
            `${detail.type} ${detail.nickname}${typeof detail.score === 'number' ? ` · ${detail.score} 分` : ''}${detail.guard ? '（保底）' : ''}`,
          ),
          detail.error
            ? h('div', { style: { marginTop: '4px', color: COLORS.error, whiteSpace: 'pre-wrap' } }, `[失败] ${detail.error}`)
            : h('div', { style: { marginTop: '4px', whiteSpace: 'pre-wrap', color: COLORS.text } }, detail.analysis || '（空）'),
        )),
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

    /** 一场圆桌的发言记录（评议 + 回应；非复用时会附初评）。 */
    function MeetingTranscript(props) {
      const meta = props.meta || {}
      const initial = Array.isArray(meta.initial) ? meta.initial : []
      const critiques = Array.isArray(meta.critiques) ? meta.critiques : []
      const responses = Array.isArray(meta.responses) ? meta.responses : []
      const showInitial = props.showInitial !== false && meta.reusedAnalyses !== true && initial.length > 0
      return h(
        'div',
        null,
        showInitial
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
        meta.reusedAnalyses === true
          ? h('div', { style: { ...smallNote, marginTop: '8px' } }, '初评复用了上一次评分里的细析。')
          : null,
      )
    }

    function ParticipantsLine(props) {
      const participants = Array.isArray(props.participants) ? props.participants : []
      return h('div', { style: { ...smallNote, marginTop: '4px' } },
        participants.map((p) => `${p.type} ${p.nickname || ''}（${p.role === 'key' ? '主讲' : '评议'}${typeof p.score === 'number' ? `，${p.score} 分` : ''}）`).join('；'))
    }

    /* -------------------------------- 徽章 -------------------------------- */

    function RatingBadge(props) {
      const { meta, inputActions, openPanel } = props
      const [open, setOpen] = React.useState(false)
      const ranking = Array.isArray(meta.ranking) ? meta.ranking : []
      const selected = Array.isArray(meta.selected) ? meta.selected : []
      const demand = Array.isArray(meta.demand) ? meta.demand : []
      const top3 = ranking.slice(0, 3)

      const onStart = (event) => {
        event.stopPropagation()
        if (startMeeting(inputActions, meta)) setOpen(false)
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
            h(DemandBars, { demand }),
            h('div', { style: sectionTitle }, '16 型匹配分（50≈自身平均水平）'),
            h(RankingBars, { ranking, selected, guardAdded: meta.guardAdded }),
            h(
              'div',
              { style: buttonRow },
              h(
                'button',
                {
                  type: 'button',
                  onClick: onStart,
                  disabled: !inputActions,
                  style: inputActions ? primaryButton : { ...primaryButton, background: 'rgba(127,127,127,0.3)', cursor: 'not-allowed' },
                },
                '开圆桌会议',
              ),
              openPanel
                ? h('button', { type: 'button', onClick: (event) => { event.stopPropagation(); openPanel() }, style: secondaryButton }, '打开 MBTI 面板')
                : null,
              h('span', { style: smallNote }, '主讲 + 评议 + 回应，复用上面的细析'),
            ),
          )
          : null,
      )
    }

    function MeetingBadge(props) {
      const { meta, openPanel } = props
      const [open, setOpen] = React.useState(false)
      const participants = Array.isArray(meta.participants) ? meta.participants : []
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
            h(ParticipantsLine, { participants }),
            h(MeetingTranscript, { meta }),
            openPanel
              ? h(
                'div',
                { style: buttonRow },
                h('button', { type: 'button', onClick: openPanel, style: secondaryButton }, '打开 MBTI 面板'),
              )
              : null,
          )
          : null,
      )
    }

    /** 回合尾部的 MBTI 徽章。useChat、inputActions 是 DSH 标准属性；openPanel 由 inject 注入。 */
    function MbtiTail(props) {
      const { turn, useChat, inputActions, openPanel } = props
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
      if (data.meeting) parts.push(h(MeetingBadge, { key: 'meeting', meta: data.meeting, openPanel }))
      if (data.rating) parts.push(h(RatingBadge, { key: 'rating', meta: data.rating, inputActions, openPanel }))
      if (parts.length === 0) return null
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'stretch', width: '100%' } }, ...parts)
    }

    /** 旧版评分 meta 没带细析时，用最近一场圆桌 meta 里的 initial（复用的细析）兜底。 */
    function detailsFromMeetings(meetings) {
      if (!Array.isArray(meetings)) return []
      for (let index = meetings.length - 1; index >= 0; index -= 1) {
        const initial = meetings[index] && meetings[index].initial
        if (Array.isArray(initial) && initial.length > 0) {
          return initial.map((view) => ({
            type: view.type,
            nickname: view.nickname,
            analysis: view.text || '',
            ...(view.error ? { error: view.error } : {}),
          }))
        }
      }
      return []
    }

    /* ------------------------------ 右侧栏页面 ------------------------------ */

    function MbtiPanel(props) {
      const { useChat, inputActions } = props
      // 取整个 chat 快照（对象身份随新事件变化），再自己按时间挑最新评分。
      const snapshot = useChat((state) => state)
      const data = snapshot
        ? collectSessionData(snapshot)
        : { rating: null, ratingCount: 0, updatedAt: 0, meetings: [] }
      const rating = data.rating
      const meetings = Array.isArray(data.meetings) ? data.meetings : []
      const stamp = formatStamp(data.updatedAt)
      const readNote = data.ratingCount > 0
        ? ` 已读取 ${data.ratingCount} 次评分${stamp ? `，最新一次在 ${stamp}` : ''}。`
        : ''

      return h(
        'div',
        {
          style: {
            boxSizing: 'border-box',
            height: '100%',
            overflowY: 'auto',
            padding: '12px 12px 28px',
            color: COLORS.text,
            fontSize: '12px',
            lineHeight: '18px',
          },
        },
        h('div', { style: { fontSize: '14px', fontWeight: 600 } }, 'MBTI 圆桌面板'),
        h('div', { style: { ...smallNote, marginTop: '2px' } }, `显示本会话里最近的评分与全部圆桌记录；数据来自对话里的工具结果。${readNote}`),
        !rating && meetings.length === 0
          ? h(
            'div',
            { style: cardStyle },
            '还没有评分。先在对话里说：“用 MBTI 圆桌分析一下……”，这里就会出现 16 型评分、细析和圆桌记录。',
          )
          : null,
        rating
          ? h(
            'div',
            { style: { ...cardStyle, marginTop: '10px' } },
            h('div', { style: { fontWeight: 600 } }, '最新评分'),
            h('div', { style: { whiteSpace: 'pre-wrap', marginTop: '4px' } }, `话题：${shortText(rating.topic, 500)}`),
            rating.summary ? h('div', { style: { ...smallNote, marginTop: '4px' } }, rating.summary) : null,
            h('div', { style: sectionTitle }, '工作需求（0–5）'),
            h(DemandBars, { demand: rating.demand }),
            h('div', { style: sectionTitle }, '16 型匹配分（50≈自身平均水平）'),
            h(RankingBars, { ranking: rating.ranking, selected: rating.selected, guardAdded: rating.guardAdded }),
            h('div', { style: sectionTitle }, '细析（点击展开全文）'),
            h(DetailsList, {
              details: Array.isArray(rating.details) && rating.details.length > 0
                ? rating.details
                : detailsFromMeetings(meetings),
            }),
            h(
              'div',
              { style: buttonRow },
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => startMeeting(inputActions, rating),
                  disabled: !inputActions,
                  style: inputActions ? primaryButton : { ...primaryButton, background: 'rgba(127,127,127,0.3)', cursor: 'not-allowed' },
                },
                '开圆桌会议',
              ),
              h('span', { style: smallNote }, '主讲 + 评议 + 回应，复用这次评分的细析'),
            ),
          )
          : null,
        meetings.length > 0
          ? h(
            'div',
            null,
            h('div', { style: sectionTitle }, `圆桌记录（${meetings.length}）`),
            ...meetings.slice().reverse().map((meeting, index) => h(
              'div',
              { key: `m-${index}`, style: cardStyle },
              h('div', { style: { fontWeight: 600 } }, `圆桌 ${meetings.length - index} · ${shortText(meeting.topic, 80)}`),
              h(ParticipantsLine, { participants: meeting.participants }),
              h(MeetingTranscript, { meta: meeting }),
            )),
          )
          : null,
      )
    }

    /* ------------------------------- 注册 -------------------------------- */

    return {
      inject: ['slots', 'sidebarRight', 'sidebarRightTabs'],

      apply(ctx) {
        const openPanel = () => {
          try {
            if (typeof ctx.sidebarRight.isExpanded === 'function' && !ctx.sidebarRight.isExpanded()) {
              ctx.sidebarRight.toggleExpanded()
            }
            ctx.sidebarRight.openTab(TAB_KIND)
          } catch {
            // 右侧栏不可用时什么都不做
          }
        }

        // 右侧栏标签页类型（同时出现在右侧栏的“+”引导页里）
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          title: () => 'MBTI 圆桌',
          guide: [{
            id: 'mbti',
            order: 55,
            title: () => 'MBTI 圆桌',
            description: () => '查看当前会话的 16 型评分、细析与圆桌记录',
          }],
        }), 'mbti-roundtable: tab type')

        // 右侧栏面板主体（key = 上面标签类型的 id）
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, MbtiPanel))

        // 回合尾徽章
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.turnTail',
              id: 'mbti-roundtable',
              order: 55,
              inject: () => ({ openPanel }),
            },
            MbtiTail,
          ))
      },
    }
  },
})
