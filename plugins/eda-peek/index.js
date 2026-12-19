/**
 * 第 2 课：第一个「工具」。
 *
 * 第 1 课的插件只画界面（Client 端）。这一课的插件给 AI 增加一种能力（Host 端）：
 * 注册一个叫 eda_peek 的工具，AI 就能自己去"看一眼"某个文件里装了什么，
 * 不用打开创建它的软件，也不用人工截图告诉它。
 *
 * 工具和界面的区别：
 *   - 界面是给人看的     → client.js
 *   - 工具是给 AI 用的   → 本文件（并且必须有清晰的名字、说明、参数）
 */

import { open, stat } from 'node:fs/promises'
import { resolve, extname } from 'node:path'

export const name = 'eda-peek'

// 超过这个大小就只读开头做判断，避免把内存撑爆
const FULL_READ_LIMIT = 64 * 1024 * 1024

export function apply(ctx) {
  // 工具服务可能比插件晚就绪，所以用 inject 等它，而不是直接写 ctx.tools
  ctx.inject(['tools'], (inner) => {
    // ctx.effect：注册并在卸载时自动注销。插件被禁用，工具就跟着消失。
    ctx.effect(() => inner.tools.register(peekTool), 'eda-peek.tool')
  })
}

const peekTool = {
  name: 'eda_peek',

  // 这段说明是给 AI 看的：什么时候该用它、它能返回什么。
  // 写清楚"什么时候用"比写清楚"怎么实现"重要得多。
  description:
    'Inspect a file on disk without the application that created it. '
    + 'Reports the container kind — zip archive, SQLite database, JSON, plain text or binary — '
    + 'and goes one level deeper: the entry list of a zip, the top-level keys of a JSON document, '
    + 'the first lines of text. Use it to learn what an EDA project file (.epro, .SchDoc, .PcbDoc, '
    + '.kicad_pcb) contains before reading or generating one. It only reads; nothing is written.',

  // 参数规则写在这里，AI 会照着填。required 之外都可省略。
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Absolute path to the file to inspect.',
      },
      max_entries: {
        type: 'integer',
        description: 'For a zip archive, how many entry names to return. Default 80.',
        default: 80,
      },
      preview_lines: {
        type: 'integer',
        description: 'For text or JSON, how many preview lines to return. Default 20.',
        default: 20,
      },
    },
    required: ['path'],
    additionalProperties: false,
  },

  output: {
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        kind: { type: 'string' },
      },
      required: ['path', 'kind'],
      additionalProperties: true,
    },
    render(_args, value) {
      const text = JSON.stringify(value, null, 2)
      return [{ type: 'text', text: text.length > 8000 ? text.slice(0, 8000) + '\n…(truncated)' : text }]
    },
  },

  timeoutMs: 30000,
  isConcurrencySafe: () => true,

  // 真正干活的地方。args 已经按上面的 parameters 校验过类型。
  async execute(args) {
    const raw = String(args?.path ?? '').trim()
    if (!raw) throw new Error('eda_peek: path is required')
    const path = resolve(raw)

    let info
    try {
      info = await stat(path)
    } catch (error) {
      throw new Error(`eda_peek: cannot read ${path}: ${error.message}`)
    }
    if (!info.isFile()) throw new Error(`eda_peek: ${path} is not a file`)

    const size = info.size
    const length = Math.min(size, FULL_READ_LIMIT)
    const buf = Buffer.alloc(length)

    const handle = await open(path, 'r')
    try {
      await handle.read(buf, 0, length, 0)
    } finally {
      await handle.close()
    }

    const maxEntries = clamp(args?.max_entries, 80, 1, 500)
    const previewLines = clamp(args?.preview_lines, 20, 1, 200)

    const kind = detectKind(buf)
    const result = { path, size, kind, truncated: size > length }

    if (kind === 'zip') Object.assign(result, describeZip(buf, maxEntries))
    else if (kind === 'json') Object.assign(result, describeJson(buf, maxEntries, previewLines))
    else if (kind === 'text') Object.assign(result, describeText(buf, previewLines))
    else if (kind === 'sqlite') Object.assign(result, describeSqlite(buf))
    else if (kind === 'binary') result.magic = buf.subarray(0, 16).toString('hex')

    const hint = HINTS[extname(path).toLowerCase()]
    if (hint) result.hint = hint

    return result
  },
}

/* ---------------------------- 下面是工具函数 ---------------------------- */

function clamp(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

/** 判断这是个什么容器：看文件开头的"魔数"，而不是看扩展名（扩展名经常骗人）。 */
function detectKind(buf) {
  if (buf.length === 0) return 'empty'
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return 'zip'
  }
  if (buf.length >= 16 && buf.subarray(0, 16).toString('latin1') === 'SQLite format 3\u0000') {
    return 'sqlite'
  }
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return 'gzip'
  if (buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
    return 'pdf'
  }

  const text = tryDecodeUtf8(buf)
  if (text !== null) {
    const head = text.trimStart()
    if ((head.startsWith('{') || head.startsWith('[')) && parsesAsJson(text)) return 'json'
    return 'text'
  }
  return 'binary'
}

function parsesAsJson(text) {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

function tryDecodeUtf8(buf) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    // 前 4096 个字符里如果有大量控制字符，那就不是"文本"
    let control = 0
    const sample = Math.min(text.length, 4096)
    for (let i = 0; i < sample; i += 1) {
      const code = text.charCodeAt(i)
      if (code < 9 || (code > 13 && code < 32)) control += 1
    }
    return control > sample * 0.05 ? null : text
  } catch {
    return null
  }
}

/**
 * 读 zip 的"目录区"。zip 把文件列表放在文件末尾的 EOCD 记录里，
 * 所以要从后往前找签名 0x06054b50，再顺着目录条目一个个读文件名。
 */
function describeZip(buf, maxEntries) {
  const EOCD = 0x06054b50
  const CENTRAL = 0x02014b50
  let eocd = -1
  const floor = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return { entryCount: null, entries: [], note: 'zip 目录区损坏或使用了 zip64' }

  const entryCount = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)
  const entries = []

  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== CENTRAL) break
    const nameLength = buf.readUInt16LE(offset + 28)
    const extraLength = buf.readUInt16LE(offset + 30)
    const commentLength = buf.readUInt16LE(offset + 32)
    const compressed = buf.readUInt32LE(offset + 20)
    const uncompressed = buf.readUInt32LE(offset + 24)
    const name = buf.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    if (entries.length < maxEntries) entries.push({ name, size: uncompressed, packed: compressed })
    offset += 46 + nameLength + extraLength + commentLength
  }

  return {
    entryCount,
    entries,
    entriesTruncated: entryCount > entries.length,
  }
}

function describeJson(buf, maxEntries, previewLines) {
  let value
  try {
    value = JSON.parse(buf.toString('utf8'))
  } catch (error) {
    return { note: `看起来像 JSON，但解析失败：${error.message}` }
  }

  if (Array.isArray(value)) {
    return {
      rootType: 'array',
      count: value.length,
      sample: value.slice(0, Math.min(3, previewLines)),
    }
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    return {
      rootType: 'object',
      keyCount: keys.length,
      keys: keys.slice(0, maxEntries),
      keysTruncated: keys.length > maxEntries,
    }
  }
  return { rootType: typeof value, value }
}

function describeText(buf, previewLines) {
  const text = buf.toString('utf8')
  const lines = text.split(/\r?\n/)
  return {
    lineCount: lines.length,
    firstLines: lines.slice(0, previewLines),
  }
}

function describeSqlite(buf) {
  // SQLite 的文件头里写着页大小，可以据此估算页数
  const pageSize = buf.length >= 18 ? buf.readUInt16BE(16) || 65536 : null
  return { pageSize, note: 'SQLite 数据库：表结构需要 SQLite 驱动才能列出来' }
}

const HINTS = {
  '.epro': '立创EDA 专业版工程',
  '.esch': '立创EDA 原理图',
  '.epcb': '立创EDA PCB',
  '.elib': '立创EDA 元件库',
  '.schdoc': 'Altium 原理图',
  '.pcbdoc': 'Altium PCB',
  '.kicad_pcb': 'KiCad PCB',
  '.kicad_sch': 'KiCad 原理图',
  '.cir': 'SPICE 网表',
  '.net': 'SPICE 网表',
}
