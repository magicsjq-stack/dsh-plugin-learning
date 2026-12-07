/**
 * 第 3 课：让插件调用外部程序的命令行。
 *
 * 这是"让 DSH 操作其他软件"最关键的一环：
 *   DSH 插件  --spawn-->  lceda-pro.exe  --CLI-->  你的工程
 *
 * 好消息是嘉立创EDA 专业版自带命令行客户端（≥ 4.1.60），
 * 而且所有命令都返回同一个 JSON 信封：{ ok, value, logs, durationMs }
 * 所以我们只要把参数传进去、把 stdout 读回来、解析 JSON 就完事。
 *
 * 一个容易踩的坑：这个程序在 PowerShell 里直接用 `& exe --help` 抓不到输出。
 * 但 Node 的 spawn 走管道，没有这个问题——这也是我们为什么不走 PowerShell。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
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
    'Run the 嘉立创EDA (EasyEDA) Pro command-line client installed on this computer and return its result. '
    + 'Every command answers with the same JSON envelope { ok, value, logs, durationMs }. '
    + 'Start with action "doctor" to check that the client is installed and reachable, or "version" to read '
    + 'its version. Use action "run" with raw CLI arguments to drive the editor: open a project headlessly, '
    + 'list sessions, invoke a JavaScript snippet against a live session, query the document API, or validate '
    + 'a generated project file. The tool only ever launches the EasyEDA Pro executable, never an arbitrary program.',

  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['doctor', 'version', 'run'],
        description:
          'doctor: check installation and connectivity. version: print the client version. '
          + 'run: pass `args` straight to the CLI.',
        default: 'doctor',
      },
      args: {
        type: 'array',
        items: { type: 'string' },
        description:
          'For action "run": the CLI arguments, one array element each. '
          + 'Example: ["session","list"] or ["open","--path","D:/proj/Board.eprj","--headless","true"].',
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

  timeoutMs: 180000,
  isConcurrencySafe: () => false,

  async execute(args) {
    const action = String(args?.action ?? 'doctor')

    let argv
    if (action === 'doctor') argv = ['doctor']
    else if (action === 'version') argv = ['--version']
    else if (action === 'run') {
      argv = Array.isArray(args?.args) ? args.args.map((item) => String(item)) : []
      if (argv.length === 0) throw new Error('eda_cli: action "run" needs a non-empty args array')
    } else throw new Error(`eda_cli: unknown action ${JSON.stringify(action)}`)

    const resolved = resolveExe()
    if (!resolved) {
      throw new Error(
        'eda_cli: 没找到 lceda-pro.exe。请先安装/修复「嘉立创EDA 专业版」（需要 4.1.60 或更新），'
        + '或设置环境变量 LCEDA_PRO_EXE 指向它。',
      )
    }

    const seconds = Number(args?.timeout)
    const timeoutMs = (Number.isFinite(seconds) ? Math.min(600, Math.max(5, seconds)) : DEFAULT_TIMEOUT_S) * 1000

    const result = await runProcess(resolved.path, argv, timeoutMs)

    if (result.spawnError) {
      throw new Error(`eda_cli: 启动失败 ${resolved.path}: ${result.spawnError.message}`)
    }

    const stdout = trim(result.stdout)
    let parsed
    let parseError
    if (stdout.trim()) {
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

    if (result.timedOut) {
      summary.note = `命令超过 ${timeoutMs / 1000} 秒未结束，已被终止。open / invoke 这类命令可以调大 timeout。`
    }

    return summary
  },
}
