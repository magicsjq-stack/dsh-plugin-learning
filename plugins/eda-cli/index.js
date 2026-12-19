/**
 * 第 3 课：让插件调用外部程序的命令行。
 *
 * 这是"让 DSH 操作其他软件"最关键的一环：
 *   DSH 插件  --spawn-->  lceda-pro.exe  --CLI-->  你的工程
 *
 * 嘉立创EDA 专业版（≥ 4.1.60）自带命令行客户端，所有命令都返回同一个 JSON 信封：
 *   { ok, value, logs, durationMs }
 * 所以我们只要把参数传进去、把 stdout 读回来、解析 JSON 就完事。
 *
 * 两个已经踩过的坑：
 *   1. 这个程序在 PowerShell 里 `& exe --help` 抓不到输出（官方文档专门警告过）。
 *      Node 的 spawn 走管道没有这个问题——这就是我们不用 PowerShell 的原因。
 *   2. 没有 `--version` 参数。查版本用 `--help`，第一行就是版本号。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

export const name = 'eda-cli'

const DEFAULT_TIMEOUT_S = 60
const MAX_OUTPUT = 8000

export function apply(ctx) {
  ctx.inject(['tools'], (inner) => {
    ctx.effect(() => inner.tools.register(cliTool), 'eda-cli.tool')
  })
}

/* ------------------------------ 找可执行文件 ------------------------------ */

// 按常见安装位置依次找。换电脑、换安装盘也能命中。
const KNOWN_PATHS = [
  'D:\\Program Files\\EDA\\lceda-pro\\lceda-pro.exe',
  'D:\\Program Files\\lceda-pro\\lceda-pro.exe',
  'C:\\Program Files\\lceda-pro\\lceda-pro.exe',
  'C:\\Program Files (x86)\\lceda-pro\\lceda-pro.exe',
  'C:\\Program Files\\easyeda-pro\\easyeda-pro.exe',
]

const EXE_NAMES = ['lceda-pro.exe', 'easyeda-pro.exe']

/**
 * 返回 { path, source } 或 null。
 * 允许用环境变量 LCEDA_PRO_EXE 指定（测试和特殊安装位置用）。
 */
function resolveExe() {
  const override = process.env.LCEDA_PRO_EXE
  if (override && existsSync(override)) return { path: override, source: 'env:LCEDA_PRO_EXE' }

  for (const candidate of KNOWN_PATHS) {
    if (existsSync(candidate)) return { path: candidate, source: 'known-path' }
  }

  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const name of EXE_NAMES) {
      const full = join(dir, name)
      if (existsSync(full)) return { path: full, source: 'PATH' }
    }
  }
  return null
}

/* --------------------------------- 跑命令 --------------------------------- */

function runProcess(exe, argv, timeoutMs) {
  return new Promise((resolvePromise) => {
    const startedAt = Date.now()
    const outChunks = []
    const errChunks = []
    let settled = false
    let timedOut = false

    const finish = (payload) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ ...payload, durationMs: Date.now() - startedAt })
    }

    let child
    try {
      child = spawn(exe, argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolvePromise({ spawnError: error, durationMs: Date.now() - startedAt })
      return
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        // 进程可能已经自己退出了
      }
    }, timeoutMs)

    child.stdout.on('data', (chunk) => outChunks.push(chunk))
    child.stderr.on('data', (chunk) => errChunks.push(chunk))

    child.on('error', (error) => finish({ spawnError: error }))

    child.on('close', (code, signal) =>
      finish({
        exitCode: code,
        signal,
        timedOut,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      }),
    )
  })
}

function trim(text, limit = MAX_OUTPUT) {
  if (!text) return ''
  return text.length > limit ? `${text.slice(0, limit)}\n…(已截断，共 ${text.length} 字符)` : text
}

/* --------------------------------- 工具定义 -------------------------------- */

const cliTool = {
  name: 'eda_cli',

  description:
    'Drive the 嘉立创EDA (EasyEDA) Pro editor installed on this computer through its command-line client. '
    + 'Every command answers with the same JSON envelope { ok, value, logs, durationMs }. '
    + 'Actions: "doctor" checks the editor is installed and reachable; "help" prints the full command list; '
    + '"sessions" lists open editor windows with their session ids; "invoke" runs a JavaScript snippet inside '
    + 'a live editor session (the snippet is an async function body, reads arguments from __CLI__.args, and '
    + 'its return value comes back in value) — this is how you read or draw inside the editor; '
    + '"run" passes raw CLI arguments through for anything else (open, mode, doc, format). '
    + 'If doctor reports connected false, run action "run" with args ["activate"] to start the editor first. '
    + 'The tool only ever launches the EasyEDA Pro executable, never an arbitrary program.',

  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['doctor', 'help', 'sessions', 'invoke', 'run'],
        description:
          'doctor: probe installation and connectivity. help: command list and version. '
          + 'sessions: list open editor sessions. invoke: run JavaScript in a session. run: raw CLI arguments.',
        default: 'doctor',
      },
      session: {
        type: 'string',
        description: 'For action "invoke": the session id from action "sessions".',
      },
      code: {
        type: 'string',
        description:
          'For action "invoke": JavaScript source, treated as an async function body. Read arguments from __CLI__.args '
          + 'and return a JSON-serialisable value. Prefer `args` over string-building. Large sources are fine here — '
          + 'the tool writes them to a temporary file instead of the command line.',
      },
      code_file: {
        type: 'string',
        description: 'For action "invoke": absolute path to a JavaScript file to run instead of `code`.',
      },
      args: {
        type: 'object',
        description: 'For action "invoke": a JSON object exposed to the snippet as __CLI__.args.',
      },
      fn: {
        type: 'string',
        description: 'For action "invoke": registered function name. Default "run"; leave it alone unless you know the target.',
      },
      args_raw: {
        type: 'array',
        items: { type: 'string' },
        description:
          'For action "run": the CLI arguments, one array element each. '
          + 'Example: ["open","--path","D:/proj/Board.eprj3","--headless","true"].',
      },
      timeout: {
        type: 'integer',
        description: 'Seconds before the child process is killed. Default 60; allow more for open and invoke.',
        default: DEFAULT_TIMEOUT_S,
      },
    },
    required: ['action'],
    additionalProperties: false,
  },

  output: {
    schema: {
      type: 'object',
      properties: {
        exe: { type: 'string' },
        stdout: { type: 'string' },
        stderr: { type: 'string' },
      },
      required: ['exe'],
      additionalProperties: true,
    },
    render(_args, value) {
      const lines = []
      lines.push(`exe: ${value.exe}`)
      if (Array.isArray(value.argv)) lines.push(`argv: ${value.argv.join(' ')}`)
      if (value.exitCode !== undefined) lines.push(`exitCode: ${value.exitCode}`)
      if (value.timedOut) lines.push('timedOut: true')
      if (value.hint) lines.push(`hint: ${value.hint}`)
      if (value.stdout) lines.push('--- stdout ---', String(value.stdout))
      if (value.stderr) lines.push('--- stderr ---', String(value.stderr))
      if (value.stdout === '' || value.stdout === undefined) {
        if (value.result !== undefined) lines.push('--- result ---', JSON.stringify(value.result, null, 2))
        else if (value.parseError) lines.push(`parseError: ${value.parseError}`)
      }
      const text = lines.join('\n')
      return [{ type: 'text', text: text.length > 8000 ? text.slice(0, 8000) + '\n…(truncated)' : text }]
    },
  },

  timeoutMs: 900000,
  isConcurrencySafe: () => false,

  async execute(args) {
    const action = String(args?.action ?? 'doctor')

    const seconds = Number(args?.timeout)
    const totalSeconds = Number.isFinite(seconds) ? Math.min(900, Math.max(5, seconds)) : DEFAULT_TIMEOUT_S

    let argv
    let tempFile

    if (action === 'doctor') {
      argv = ['doctor']
    } else if (action === 'help') {
      argv = ['--help']
    } else if (action === 'sessions') {
      argv = ['session', 'list']
    } else if (action === 'run') {
      argv = Array.isArray(args?.args_raw) ? args.args_raw.map((item) => String(item)) : []
      if (argv.length === 0) throw new Error('eda_cli: action "run" needs a non-empty args_raw array')
    } else if (action === 'invoke') {
      const session = String(args?.session ?? '').trim()
      if (!session) throw new Error('eda_cli: action "invoke" needs a session id (use action "sessions" to list them)')

      const code = typeof args?.code === 'string' ? args.code : ''
      const codeFile = typeof args?.code_file === 'string' ? args.code_file : ''
      if (!code && !codeFile) throw new Error('eda_cli: action "invoke" needs code or code_file')

      let sourcePath = codeFile
      if (!codeFile) {
        // 写临时文件，避免命令行长度上限（约 32 KB）
        tempFile = join(tmpdir(), `eda-cli-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.js`)
        await writeFile(tempFile, code, 'utf8')
        sourcePath = tempFile
      }

      argv = ['invoke', '--session', session, '--code-file', sourcePath, '--timeout', String(totalSeconds * 1000)]
      if (args?.fn !== undefined) argv.push('--fn', String(args.fn))
      if (args?.args !== undefined) argv.push('--args', JSON.stringify(args.args))
    } else {
      throw new Error(`eda_cli: unknown action ${JSON.stringify(action)}`)
    }

    try {
      const resolved = resolveExe()
      if (!resolved) {
        throw new Error(
          'eda_cli: 没找到 lceda-pro.exe。请先安装/修复「嘉立创EDA 专业版」（需要 4.1.60 或更新），'
          + '或设置环境变量 LCEDA_PRO_EXE 指向它。',
        )
      }

      const result = await runProcess(resolved.path, argv, totalSeconds * 1000)

      if (result.spawnError) {
        throw new Error(`eda_cli: 启动失败 ${resolved.path}: ${result.spawnError.message}`)
      }

      const stdout = trim(result.stdout)
      let parsed
      let parseError
      const head = stdout.trimStart()
      if (head.startsWith('{') || head.startsWith('[')) {
        try {
          parsed = JSON.parse(stdout)
        } catch (error) {
          parseError = error.message
        }
      }

      const summary = {
        exe: resolved.path,
        exeSource: resolved.source,
        argv,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        durationMs: result.durationMs,
        stdout,
        stderr: trim(result.stderr),
      }
      if (parsed !== undefined) summary.result = parsed
      else if (parseError) summary.parseError = parseError

      if (parsed?.ok === false) {
        summary.hint = `CLI 返回失败：${parsed?.error?.code ?? '未知'} — ${parsed?.error?.message ?? '无详情'}`
      }
      if (parsed?.ok === true && parsed?.value?.connected === false) {
        summary.hint = '编辑器还没运行。用 action "run"、args_raw ["activate"] 启动它，再重试。'
      }
      if (result.timedOut) {
        summary.note = `命令超过 ${totalSeconds} 秒未结束，已被终止。open / invoke 这类命令可以调大 timeout。`
      }

      return summary
    } finally {
      if (tempFile) await rm(tempFile, { force: true })
    }
  },
}
