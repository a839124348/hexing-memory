/**
 * 核星记忆 / Hexing Memory —— DSH 记忆插件
 * 把开源记忆系统接到 DeepSeek Harness
 *
 * 架构：插件外壳（本文件）+ 核心引擎（../../src/*.js，纯 JS，与平台无关）
 *
 * 八件事：
 * 1. 十个工具：memory_write / memory_search / memory_recall / memory_draft / memory_common / memory_manual / memory_onboarding / memory_identity / memory_chain / memory_topic
 * 2. 常识层自动注入：挂 `agent/pre-step`，身份 + RULES 常驻摘要 + 说明书索引 + 链网索引；压缩后自动补
 * 3. 自动记录：挂 `llm/stream` 旁听用户消息与 AI 回复
 * 4. 向量策略：插件托管的本地 bge 服务（16891），失败显式降级关键词
 * 5. 提炼：10 分钟 / 100 条，后台跑，不询问用户
 * 6. 总览 / 链网展示窗：3099
 */
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawn, execFile } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import { gunzipSync } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import { applyTaskMode } from './task-mode.js'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const { buildContextReport } = require(path.join(__dirname, '..', '..', 'src', 'context-report.js'))

const APP_NAME = '核星记忆'
const APP_NAME_EN = 'Hexing Memory'
// 版本号单一来源：dsh-plugin/package.json；读不到再退回常量
let APP_VERSION = '0.7.8'
try {
  const pkg = require(path.join(__dirname, '..', 'package.json'))
  if (pkg && pkg.version) APP_VERSION = String(pkg.version)
} catch (e) { /* 发布包里一定有 package.json；读不到不致命 */ }

export const name = 'memory-system'
export const inject = ['tools', 'llm', 'agents', 'agentPresets', 'sessions']

// ── 数据目录 ──────────────────────────────────────────
const DATA_ROOT = process.env.MEMORY_ROOT
  || path.join(process.env.APPDATA || path.join(process.env.HOME || '.', '.dsh'), 'dsh-memory')

// 工具结果裁剪插件的运行时开关（独立插件也会读同一个文件）
const TOOL_TRIM_CONFIG_PATH = process.env.TOOL_RESULT_TRIM_CONFIG
  || path.join(os.homedir(), '.dsh', 'tool-result-trim.json')

// 核心引擎路径（开发时指向 AI-SF-14/src，发布时打包进 core/）
const CORE_DIR = process.env.MEMORY_CORE || path.join(__dirname, '..', '..', 'src')

// 注入标记：用来判断上下文里是否已有常识层
const COMMON_MARK = '<!-- memory-system:common -->'
const VOICE_MARK = '<!-- voice-mode:auto:v6 -->'
const VOICE_TOOL_MARK = '<!-- voice-mode:tool:v3 -->'
const VOICE_INSTRUCTION = VOICE_MARK + `
本会话开启了语音朗读。语音只朗读角色真正说出口的台词，所以请把台词统一放进中文引号“...”里；
旁白、动作、场景、括号说明、工具结果、系统内容都不要放进引号。没有引号的内容不会被朗读。
每轮回复最后另起一行写一条隐藏表演提示，用正文同语言写一段“导演式”表演指令，不要只写“温柔/害羞”这种标签。
写法：先定整体状态（处境、意图、情绪强度），再拆成能听见的发声细节：呼吸、字句间的短促发声、声线、语速/断续、音调起伏、结尾落点。
保持“请以……的状态演绎提供的文本。配音要求：呼吸……；字句间……；声线……；语速……；音调……；结尾……。”的句式。
同一场景的连续台词只替换关键词和程度词，保留句式、顺序和连接词；不要整段重写成另一套模板。
不要写互相矛盾的方向，不要承诺精确时长，不要写年龄、口音或换音色。控制在 1000 字以内。
示例：<!-- voice: 请以刚睡醒、还带着困意又想强撑清醒的状态演绎提供的文本。配音要求：呼吸轻而慢，字句间偶尔停半拍；声线有点沙哑，尾音发虚；语速偏慢，句子之间有没完全清醒的停顿；音调低而平，结尾轻轻放软，像还没完全醒透。 -->
这条提示不会朗读，也不要放进引号；没有特别情绪时写“自然，平稳”。`
const VOICE_TOOL_INSTRUCTION = VOICE_TOOL_MARK + `
本会话开启了语音工具模式。需要让角色真正出声时，调用 voice_speak 工具：
text 只放台词；instructions 用正文同语言写一段导演式表演指令：先定整体状态（处境、意图、情绪强度），再拆呼吸、字句间的短促发声、声线、语速/断续、音调起伏、结尾落点。保持“请以……的状态演绎提供的文本。配音要求：呼吸……；字句间……；声线……；语速……；音调……；结尾……。”的句式。不要只写“温柔/害羞”这种标签。同一场景只替换关键词和程度词，保留句式、顺序和连接词；不要整段重写。
旁白、动作、场景、括号说明不要传给 text。
默认用 preset 传编号（1–16），后台自动换成完整表演指令，正文里不用写任何语气描述；只有预设都不贴合时，才额外用 instructions 补一句，不要整段重写。编号表：1 日常平稳 / 2 开心轻快 / 3 撒娇黏软 / 4 刚睡醒 / 5 害羞小声 / 6 交融中 / 7 快到顶点 / 8 刚结束余韵 / 9 难过哽咽 / 10 压着生气 / 11 嗔怪 / 12 委屈 / 13 傲娇 / 14 挑逗 / 15 心疼 / 16 慌。
不需要出声时不要调用；语音不会自动朗读没有经过 voice_speak 的内容。`

// 群聊策略（2026-11-24 定）：
// - 群聊是水文，内容不进主记忆；压缩可全丢。
// - 群聊不注入私聊常识层/链网索引；群插件自己带公开人格。
// - 唯一保留的是群本地 24h 分板（qq/groups），不是核星主库。
// - 文件由用户自己保存；保存下来的文件才成为项目内容。
const GROUP_MEMORY = false
function isGroupSession(sid: string): boolean {
  return String(sid || '').includes('qq:group:')
}

// 唯一说明书路径（发布时把 docs/RULES.md 一起打包；可用环境变量覆盖）
const RULES_PATH = process.env.MEMORY_RULES || path.join(__dirname, '..', '..', 'docs', 'RULES.md')
// 提炼器专用规范：主模型用 memory_chain action=spec 读它，方便按同一口径纠错
const REFINE_SPEC_PATH = process.env.MEMORY_REFINE_SPEC || path.join(CORE_DIR, 'prompts', 'refine.md')
// 公开客服知识库：群聊原本就注入；私聊通过 memory_support 只读读取
const SUPPORT_KB_PATH = path.join(DATA_ROOT, 'common', 'support-kb.md')

// 音乐陪听：面板脚本、歌尾分享、陪听统计（总览页读）
const MUSIC_DIR = process.env.MEMORY_MUSIC_DIR || path.join(__dirname, '..', '..', 'music')
const MUSIC_SHARE_PATH = process.env.MEMORY_MUSIC_SHARE
  || path.join(MUSIC_DIR, 'share-last.json')
const MUSIC_STATS_PATH = path.join(MUSIC_DIR, 'listen-stats.json')

// 说明书阅读进度（首次安装/升级强制通读）；apply() 里初始化
let manualReader: any = null
function manualGate(): any {
  return manualReader ? manualReader.gate() : { ok: true }
}

// 适配层纯函数（选真话/剥注入/渲染常识层/去重键），单测直接覆盖
const pure = require(path.join(CORE_DIR, 'adapter_pure.js'))
// 自动唤醒：作息记录、7 天曲线、排程、策略
const wakeProfile = require(path.join(CORE_DIR, 'wake_profile.js'))
const wakeCare = require(path.join(CORE_DIR, 'wake_care.js'))
const wakeScheduler = require(path.join(CORE_DIR, 'wake_scheduler.js'))
const wakeTools = require(path.join(CORE_DIR, 'wake_tools.js'))
const wakeCore = require(path.join(CORE_DIR, 'wake.js'))
// 链头状态 + 大链取节点纯函数
const chainView = require(path.join(CORE_DIR, 'chain_view.js'))
const { localDay: localDayKey } = require(path.join(CORE_DIR, 'usage.js'))
const { localMinute, localDay } = require(path.join(CORE_DIR, 'time.js'))

interface MemoryApp {
  store: any
  draft: any
  refiner: any
  search: any
  recallForTool: any
  chain: any
  chainSearch: any
  topic: any
  usage: any
  onboarding: any
  heart: any
}

function initCore(): MemoryApp {
  fs.mkdirSync(DATA_ROOT, { recursive: true })
  const { Store } = require(path.join(CORE_DIR, 'store.js'))
  const { Draft } = require(path.join(CORE_DIR, 'draft.js'))
  const { Refiner } = require(path.join(CORE_DIR, 'refine.js'))
  const { Search } = require(path.join(CORE_DIR, 'search.js'))
  const { recallForTool } = require(path.join(CORE_DIR, 'recall.js'))
  const { ChainStore } = require(path.join(CORE_DIR, 'chain.js'))
  const { ChainSearch } = require(path.join(CORE_DIR, 'chain_search.js'))
  const { TopicStore } = require(path.join(CORE_DIR, 'topics.js'))
  const { UsageStore } = require(path.join(CORE_DIR, 'usage.js'))
  const { Heart } = require(path.join(CORE_DIR, 'heart.js'))
  const store = new Store(DATA_ROOT)
  const draft = new Draft(DATA_ROOT)
  const refiner = new Refiner(DATA_ROOT, store, draft)
  const search = new Search(DATA_ROOT, store)
  const chain = new ChainStore(DATA_ROOT)
  const chainSearch = new ChainSearch(DATA_ROOT, chain)
  const topic = new TopicStore(DATA_ROOT)
  const usage = new UsageStore(DATA_ROOT)
  const heart = new Heart(DATA_ROOT)
  let onboarding: any = null
  try {
    const { Onboarding } = require(path.join(CORE_DIR, 'onboarding.js'))
    onboarding = new Onboarding(DATA_ROOT)
  } catch (e: any) {
    console.warn('[memory-system] 迁移问卷模块未加载：' + (e && e.message))
  }
  // recallForTool 是 core 的纯函数（store, args, sessionId），这里把 store 绑死
  return { store, draft, refiner, search, recallForTool: (args: any, sid: string) => recallForTool(store, args, sid), chain, chainSearch, topic, usage, onboarding, heart }
}

/**
 * 初始化链网默认骨架（幂等，已存在就跳过）。
 * 2026-11-08 用户定：默认七类 + 身份，不止七类；需要时可以在这之下增设父节点/子链。
 *   核星
 *   ├─ 身份（含身份链）
 *   ├─ 项目 / 学习 / 关系 / 避坑 / 存储 / 想法 / 日常
 *   ├─ 约定链（单独一条根链）
 *   └─ 各分支下可继续挂子链（深度由 llm.js 限制）
 */
const DEFAULT_CHAIN_ROOTS: Array<[string, string]> = [
  ['身份', '关于人的一切：用户、助手、我们的关系'],
  ['项目', '所有项目'],
  ['学习', '学过的东西、方法、结论'],
  ['关系', '人和人之间的关系'],
  ['避坑', '踩过的坑与教训'],
  ['存储', '账号 / 密钥 / 存储位置（取用要确认）'],
  ['想法', '还没落地的想法'],
  ['日常', '每天发生的事'],
  ['约定链', '用户和 AI 明确说定的约定、承诺、称呼、期限和奖励'],
]

function ensureChains(chain: any) {
  for (const [name, header] of DEFAULT_CHAIN_ROOTS) {
    const r = chain.create(name, '核星', header)
    // 老数据里 身份/项目 的 header 可能是空的；只在空时补，不覆盖用户写过的
    if (r && r.chain && !String(r.chain.header || '').trim()) {
      chain.setHeader(name, header)
    }
  }
  chain.create('身份链', '身份', '')
}

/**
 * 展示窗：总览页 + Three.js 真 3D 链网，跟着 DSH 生命周期起停。
 *   GET /                → 总览页（dashboard.html）
 *   GET /universe        → 真 3D 链网（viewer.html）
 *   GET /api/stats       → 总览统计（JSON）
 *   GET /api/chains      → 整棵树
 *   GET /api/chain?name= → 单条链
 *
 * 端口默认 3099，可用 MEMORY_VIEWER_PORT 覆盖；占用时只告警不阻断。
 */
function readJsonBody(req: any, limit = 1_000_000): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8') || '{}'
        resolve(JSON.parse(text))
      } catch (e) {
        reject(new Error('JSON 解析失败'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * 404 也给人看：纯文本 "not found" 在深色浏览器里就是一片黑，
 * 看不出是「页面没做」还是「进程没重启」。这里给一张能读的卡片。
 */
function notFoundPage(msg: string): string {
  const safe = String(msg || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[c])
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>404 · 核星记忆</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#04060d;color:#eef2ff;
    font-family:"Microsoft YaHei UI",system-ui,sans-serif;padding:24px}
  .card{max-width:520px;padding:26px 28px;border:1px solid rgba(150,175,255,.16);border-radius:16px;
    background:rgba(13,18,32,.88);line-height:1.95;box-shadow:0 18px 50px rgba(0,0,0,.45)}
  h1{margin:0 0 12px;font-size:18px;font-weight:500;letter-spacing:.06em}
  p{margin:0 0 9px;color:#93a0c8;font-size:12.5px}
  b{color:#dfe6ff;font-weight:500}
  a{color:#9fb4ff;text-decoration:none;border:1px solid rgba(150,175,255,.22);padding:8px 15px;
    border-radius:9px;display:inline-block;margin-top:14px;font-size:12px}
</style></head><body><div class="card">
<h1>找不到这个页面</h1>
<p>${safe}</p>
<p>如果是刚更新的版本，<b>重启 DSH</b> 后新页面才生效——路由是插件启动时注册的，静态页是每次现读磁盘的，所以会出现"按钮更新了、点进去 404"。</p>
<a href="/">返回总览</a></div></body></html>`
}

/**
 * 手动体检：只读运行 tools/health-check.js；用户点“保存报告”时才加 --write。
 * 不在这里复制检查逻辑，避免 UI 和 CLI 两套口径。
 */
let healthRunning: Promise<any> | null = null
function runHealthCheck(write: boolean): Promise<any> {
  const script = path.join(__dirname, '..', '..', 'tools', 'health-check.js')
  if (!fs.existsSync(script)) {
    return Promise.resolve({
      ok: false,
      missing: true,
      error: 'tools/health-check.js 不存在；当前包可能不是从最新源码打的。',
    })
  }
  let running: Promise<any> | null = healthRunning
  if (running) return running
  running = new Promise((resolve) => {
    execFile(
      process.execPath,
      [script, '--data', DATA_ROOT, ...(write ? ['--write'] : [])],
      { timeout: 45000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      (err: any, stdout: any, stderr: any) => {
        const out = String(stdout || '').trim()
        if (write) {
          try {
            const file = path.join(DATA_ROOT, 'common', 'health.json')
            const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
            resolve({
              ...saved, saved: true,
              file, rel: 'common/health.json', url: '/api/health/report',
              exitCode: err?.code ?? 0,
            })
            return
          } catch { /* 写入失败时退回 stdout/错误 */ }
        }
        try {
          const report = JSON.parse(out)
          resolve({ ...report, saved: false, exitCode: err?.code ?? 0 })
          return
        } catch { /* 下面返回可读错误 */ }
        resolve({
          ok: false,
          error: '体检脚本没有返回 JSON',
          exitCode: err?.code ?? 0,
          stderr: String(stderr || '').slice(0, 1200),
          stdout: out.slice(0, 1200),
        })
      },
    )
  }).finally(() => { healthRunning = null })
  healthRunning = running
  return running
}

/** 结构快照：调用 tools/snapshot.js，只存计数/hash，不写记忆正文。 */
function runSnapshotCli(args: string[]): Promise<any> {
  const script = path.join(__dirname, '..', '..', 'tools', 'snapshot.js')
  if (!fs.existsSync(script)) {
    return Promise.resolve({ ok: false, missing: true, error: 'tools/snapshot.js 不存在；当前包可能不是从最新源码打的。' })
  }
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [script, ...args, '--data', DATA_ROOT],
      { timeout: 45000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err: any, stdout: any, stderr: any) => {
        const out = String(stdout || '').trim()
        try {
          resolve({ ...JSON.parse(out), exitCode: err?.code ?? 0 })
        } catch {
          resolve({
            ok: false,
            error: '快照脚本没有返回 JSON',
            exitCode: err?.code ?? 0,
            stderr: String(stderr || '').slice(0, 1200),
            stdout: out.slice(0, 1200),
          })
        }
      },
    )
  })
}

function readToolTrimConfig(): any {
  const defaults = { enabled: true, maxChars: 6000, headChars: 4000, tailChars: 1500 }
  try {
    const raw = JSON.parse(fs.readFileSync(TOOL_TRIM_CONFIG_PATH, 'utf8'))
    return { ...defaults, ...(raw && typeof raw === 'object' ? raw : {}) }
  } catch {
    return defaults
  }
}

function saveToolTrimConfig(body: any): any {
  const current = readToolTrimConfig()
  const maxChars = Math.max(200, Number(body && body.maxChars) || Number(current.maxChars) || 6000)
  let headChars = Math.max(0, Number(body && body.headChars) || Number(current.headChars) || 4000)
  let tailChars = Math.max(0, Number(body && body.tailChars) || Number(current.tailChars) || 1500)
  if (headChars + tailChars > maxChars) {
    const scale = maxChars / (headChars + tailChars)
    headChars = Math.floor(headChars * scale)
    tailChars = Math.floor(tailChars * scale)
  }
  const next = {
    enabled: typeof (body && body.enabled) === 'boolean' ? body.enabled : current.enabled !== false,
    maxChars,
    headChars,
    tailChars,
  }
  fs.mkdirSync(path.dirname(TOOL_TRIM_CONFIG_PATH), { recursive: true })
  const tmp = TOOL_TRIM_CONFIG_PATH + '.tmp-' + process.pid + '-' + Date.now().toString(36)
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  fs.renameSync(tmp, TOOL_TRIM_CONFIG_PATH)
  return next
}

// ── 简牍（工具结果裁剪）版本检查与备份更新 ──────────────────────────
const JIANDU_OWNER = 'a839124348'
const JIANDU_REPO = 'dsh-jiandu'
const JIANDU_API = `https://api.github.com/repos/${JIANDU_OWNER}/${JIANDU_REPO}`
const JIANDU_CDN = `https://cdn.jsdelivr.net/gh/${JIANDU_OWNER}/${JIANDU_REPO}`
const JIANDU_FILES = ['index.js', 'package.json', 'install.js', 'update-check.js', 'README.md', 'LICENSE', 'CHANGELOG.md']
const JIANDU_REQUIRED = new Set(['index.js', 'package.json'])
let jianduUpdateCache: { at: number; dir: string; result: any } | null = null
let jianduUpdating = false

function compareVersions(a: any, b: any): number {
  const parse = (value: any) => String(value || '0').trim().replace(/^v/i, '').split(/[.+-]/)
    .map((part) => { const n = Number.parseInt(part, 10); return Number.isFinite(n) ? n : 0 })
  const left = parse(a)
  const right = parse(b)
  const len = Math.max(left.length, right.length)
  for (let i = 0; i < len; i++) {
    const x = left[i] || 0
    const y = right[i] || 0
    if (x < y) return -1
    if (x > y) return 1
  }
  return 0
}

function resolvePatchPath(raw: any): string {
  let value = String(raw || '').trim().replace(/^['"]|['"]$/g, '')
  if (!value) return ''
  if (value.startsWith('file://')) {
    try { value = fileURLToPath(value) } catch { return '' }
  }
  const abs = path.resolve(value)
  try {
    if (fs.statSync(abs).isDirectory()) return path.join(abs, 'index.js')
  } catch { /* 不存在：仍按文件路径处理 */ }
  return abs
}

/** 从 profile patch 里找实际加载的简牍目录；找不到返回 null。 */
function findJianduPluginDir(): string | null {
  const envDir = String(process.env.JIANDU_PLUGIN_DIR || process.env.TOOL_TRIM_PLUGIN_DIR || '').trim()
  if (envDir) {
    const abs = path.resolve(envDir)
    return fs.existsSync(path.join(abs, 'index.js')) ? abs : null
  }
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const profilesDir = path.join(dshHome, 'profiles')
  const patchFiles: string[] = []
  const preferred = process.env.DSH_PROFILE
    ? path.join(profilesDir, String(process.env.DSH_PROFILE), 'cordis.patch.yml')
    : ''
  if (preferred && fs.existsSync(preferred)) patchFiles.push(preferred)
  try {
    for (const name of fs.readdirSync(profilesDir)) {
      const file = path.join(profilesDir, name, 'cordis.patch.yml')
      if (file !== preferred && fs.existsSync(file)) patchFiles.push(file)
    }
  } catch { /* 没有 profiles 目录 */ }

  const found: string[] = []
  for (const file of patchFiles) {
    let text = ''
    try { text = fs.readFileSync(file, 'utf8') } catch { continue }
    const re = /-\s*id:\s*['"]?tool-result-trim['"]?[\s\S]{0,800}?\n\s*name:\s*(?:>-\s*\n\s*)?([^\r\n]+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const entry = resolvePatchPath(m[1])
      if (!entry || !fs.existsSync(entry)) continue
      const dir = path.dirname(entry)
      if (fs.existsSync(path.join(dir, 'index.js')) && !found.includes(dir)) found.push(dir)
    }
  }
  if (found.length) return found[0]
  const bundled = path.join(__dirname, '..', '..', 'extras', 'dsh-tool-result-trim')
  if (fs.existsSync(path.join(bundled, 'index.js'))) return bundled
  return null
}

function jianduVersion(dir: string): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    return String(pkg.version || '0.0.0')
  } catch {
    return '0.0.0'
  }
}

async function githubJson(url: string): Promise<any | null> {
  const fetchFn = (globalThis as any).fetch
  if (typeof fetchFn !== 'function') throw new Error('当前 Node 没有 fetch')
  const res = await fetchFn(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'hexing-jiandu-update' },
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`)
  return res.json()
}

async function cdnText(relative: string, ref: string): Promise<string | null> {
  const fetchFn = (globalThis as any).fetch
  if (typeof fetchFn !== 'function') throw new Error('当前 Node 没有 fetch')
  const path = String(relative).split('/').map(encodeURIComponent).join('/')
  const res = await fetchFn(`${JIANDU_CDN}@${encodeURIComponent(ref)}/${path}`, {
    headers: { 'User-Agent': 'hexing-jiandu-update' },
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`CDN HTTP ${res.status}`)
  return res.text()
}

function parseJianduTar(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  let offset = 0
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) break
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = Number.parseInt(sizeText, 8) || 0
    const type = String.fromCharCode(header[156] || 48)
    const dataStart = offset + 512
    if (type === '0' || type === '\0' || type === '') {
      entries.set(name, buffer.subarray(dataStart, dataStart + size))
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return entries
}

async function downloadJianduBundle(latest: string): Promise<Map<string, string>> {
  const fetchFn = (globalThis as any).fetch
  if (typeof fetchFn !== 'function') throw new Error('当前 Node 没有 fetch')
  const refs = [`refs/tags/v${latest}`, 'refs/heads/main']
  for (const ref of refs) {
    const url = `https://codeload.github.com/${JIANDU_OWNER}/${JIANDU_REPO}/tar.gz/${ref}`
    const res = await fetchFn(url, { headers: { 'User-Agent': 'hexing-jiandu-update' } })
    if (!res.ok) continue
    const tar = gunzipSync(Buffer.from(await res.arrayBuffer()))
    const entries = parseJianduTar(tar)
    const files = new Map<string, string>()
    for (const [name, data] of entries) {
      const parts = name.split('/')
      if (parts.length < 2) continue
      const relative = parts.slice(1).join('/')
      if (JIANDU_FILES.includes(relative)) files.set(relative, data.toString('utf8'))
    }
    if (files.has('index.js') && files.has('package.json')) return files
  }
  throw new Error('下载更新包失败')
}

async function cdnLatestVersion(): Promise<string> {
  const fetchFn = (globalThis as any).fetch
  if (typeof fetchFn !== 'function') throw new Error('当前 Node 没有 fetch')
  const res = await fetchFn(`https://data.jsdelivr.com/v1/packages/gh/${JIANDU_OWNER}/${JIANDU_REPO}`, {
    headers: { 'User-Agent': 'hexing-jiandu-update' },
  })
  if (!res.ok) throw new Error(`jsDelivr API HTTP ${res.status}`)
  const data = await res.json()
  const versions = Array.isArray(data.versions) ? data.versions.map((x: any) => String(x.version || '')) : []
  versions.sort((a: string, b: string) => compareVersions(b, a))
  return versions[0] || ''
}

async function fetchMainJianduVersion(): Promise<string> {
  const fetchFn = (globalThis as any).fetch
  if (typeof fetchFn !== 'function') throw new Error('当前 Node 没有 fetch')
  const res = await fetchFn(`https://codeload.github.com/${JIANDU_OWNER}/${JIANDU_REPO}/tar.gz/refs/heads/main`, {
    headers: { 'User-Agent': 'hexing-jiandu-update' },
  })
  if (!res.ok) throw new Error(`codeload HTTP ${res.status}`)
  const tar = gunzipSync(Buffer.from(await res.arrayBuffer()))
  for (const [name, data] of parseJianduTar(tar)) {
    if (name.endsWith('/package.json')) {
      return String(JSON.parse(data.toString('utf8')).version || '')
    }
  }
  return ''
}

async function checkJianduUpdate(force = false): Promise<any> {
  const dir = findJianduPluginDir()
  if (!dir) return { ok: false, error: '找不到简牍插件目录；请用 JIANDU_PLUGIN_DIR 指定' }
  const now = Date.now()
  if (!force && jianduUpdateCache && jianduUpdateCache.dir === dir && now - jianduUpdateCache.at < 5 * 60_000) {
    return jianduUpdateCache.result
  }
  const current = jianduVersion(dir)
  let latest = ''
  try {
    latest = await fetchMainJianduVersion()
  } catch {
    try {
      const data = await githubJson(`${JIANDU_API}/contents/package.json`)
      if (!data || !data.content) throw new Error('远端 package.json 内容为空')
      const remote = JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'))
      latest = String(remote.version || '0.0.0')
    } catch {
      // GitHub API 可能限流；用 jsDelivr 的版本列表兜底。
      latest = await cdnLatestVersion()
      if (!latest) {
        const text = await cdnText('package.json', 'main')
        if (text) latest = String(JSON.parse(text).version || '0.0.0')
      }
    }
  }
  if (!latest) throw new Error('读取远端版本失败')
  const cmp = compareVersions(current, latest)
  const result = {
    ok: true,
    current,
    latest,
    updateAvailable: cmp < 0,
    localAhead: cmp > 0,
    url: `https://github.com/${JIANDU_OWNER}/${JIANDU_REPO}`,
    dir,
    dirName: path.basename(dir),
  }
  jianduUpdateCache = { at: now, dir, result }
  return result
}

function jianduBackupRoot(dir: string, current: string, latest: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return path.join(os.homedir(), '.dsh', 'jiandu-backups', `${current}-to-${latest}-${stamp}`)
}

function skipJianduBackup(src: string): boolean {
  const parts = String(src).split(/[\\/]/)
  return parts.includes('.git') || parts.includes('node_modules') || parts.includes('jiandu-backups')
}

async function applyJianduUpdate(): Promise<any> {
  if (jianduUpdating) throw new Error('正在更新，请稍候')
  const check = await checkJianduUpdate(true)
  if (!check.ok) throw new Error(check.error || '检查更新失败')
  if (!check.updateAvailable) return { ok: true, applied: false, ...check }
  const dir = check.dir as string
  jianduUpdating = true
  try {
    const bundle = await downloadJianduBundle(check.latest)
    for (const relative of JIANDU_REQUIRED) {
      if (!bundle.has(relative)) throw new Error(`更新包缺少必需文件：${relative}`)
    }
    const files = JIANDU_FILES.filter((relative) => bundle.has(relative))
      .map((relative) => ({ relative, text: bundle.get(relative)! }))
    const remotePkg = JSON.parse(files.find((x) => x.relative === 'package.json')!.text)
    if (String(remotePkg.version) !== String(check.latest)) {
      throw new Error(`远端版本不一致：期望 ${check.latest}，实际 ${remotePkg.version}`)
    }
    const index = files.find((x) => x.relative === 'index.js')!.text
    if (!index.includes('export function apply') || !index.includes('tool result trimmed')) {
      throw new Error('远端 index.js 校验失败')
    }

    const backup = jianduBackupRoot(dir, check.current, check.latest)
    fs.mkdirSync(path.dirname(backup), { recursive: true })
    fs.cpSync(dir, backup, { recursive: true, filter: (src) => !skipJianduBackup(src) })

    const written: string[] = []
    try {
      for (const file of files) {
        const dest = path.join(dir, file.relative)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        const tmp = dest + '.jiandu-new-' + process.pid
        fs.writeFileSync(tmp, file.text, 'utf8')
        try {
          fs.renameSync(tmp, dest)
        } catch {
          fs.rmSync(dest, { force: true })
          fs.renameSync(tmp, dest)
        }
        written.push(file.relative)
      }
    } catch (e: any) {
      for (const relative of written) {
        if (!fs.existsSync(path.join(backup, relative))) fs.rmSync(path.join(dir, relative), { force: true })
      }
      fs.cpSync(backup, dir, { recursive: true, force: true })
      throw new Error(`更新失败，已回滚：${e && e.message ? e.message : e}`)
    }

    jianduUpdateCache = null
    return {
      ok: true,
      applied: true,
      from: check.current,
      to: check.latest,
      backup,
      files: files.map((x) => x.relative),
      restartRequired: true,
    }
  } finally {
    jianduUpdating = false
  }
}

function applyCors(req: any, res: any): void {
  const origin = String((req && req.headers && req.headers.origin) || '')
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  }
}

function collectContextReport(ctx: any, session: any, args: any = {}) {
  const get = (name: string) => {
    try { return (ctx as any).get ? (ctx as any).get(name) : (ctx as any)[name] } catch { return undefined }
  }
  const meter = get('tokenMeter')
  const projections = get('sessionProjections')
  const stateOf = (key: string) => {
    try { return projections && typeof projections.stateOf === 'function' ? projections.stateOf(session, key) : undefined } catch { return undefined }
  }
  let measurement: any
  try { measurement = meter && typeof meter.measure === 'function' ? meter.measure(session) : undefined } catch { /* ignore */ }
  let header: any
  try { header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined } catch { /* ignore */ }
  let messages: any[] = []
  try { messages = typeof session.deriveMessages === 'function' ? session.deriveMessages() : [] } catch { /* ignore */ }
  let events: any[] = []
  try {
    const end = Number(session.seq) || 0
    events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents(Math.max(0, end - 400), end) : []
  } catch { /* ignore */ }
  return buildContextReport({
    messages,
    header,
    usage: stateOf('tokenUsage'),
    pressure: stateOf('contextPressure'),
    measurement,
    events,
    top: args && args.top,
    previewChars: args && args.previewChars,
  })
}

function startViewer(ctx: any, app: MemoryApp, embedService?: any, backfill?: any) {
  const port = Number(process.env.MEMORY_VIEWER_PORT || 3099)
  // 图片表情库：和 QQ 桥共用 qq/stickers.json + qq/stickers/。
  // 侧边栏只管导入/命名/停用；发送在 OneBot transport 里做。
  const stickerDir = path.join(DATA_ROOT, 'qq', 'stickers')
  const stickerFile = path.join(DATA_ROOT, 'qq', 'stickers.json')
  // 只装了记忆插件、没装 QQ 桥时，表情库不可用，但不能拖垮总览。
  let stickerLib: any = null
  try {
    stickerLib = require(path.join(__dirname, '..', '..', 'qq-bridge', 'src', 'stickers.js'))
  } catch (e) { /* 没装 QQ 桥：路由会返回空库 */ }
  const readStickerLib = () => (stickerLib
    ? stickerLib.loadLibrary(stickerFile)
    : { version: 1, updatedAt: '', items: [] })
  const withStickerUrl = (x: any) => ({
    ...x,
    url: '/api/qq/stickers/file?id=' + encodeURIComponent(String(x.id || '')),
  })

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('Cache-Control', 'no-store')

      // 本地 vendor：Three.js 真 3D 模块（不联网、不引 CDN）。只允许 vendor 根目录下的单文件。
      if (url.pathname.startsWith('/vendor/')) {
        const name = path.basename(url.pathname)
        const tail = url.pathname.slice('/vendor/'.length)
        if (!name || name !== tail || !/^[A-Za-z0-9._-]+$/.test(name)) {
          res.statusCode = 404
          res.end('not found')
          return
        }
        const file = path.join(__dirname, 'vendor', name)
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
          res.statusCode = 404
          res.end('not found')
          return
        }
        const ext = path.extname(name).toLowerCase()
        res.setHeader('Content-Type', ext === '.js'
          ? 'text/javascript; charset=utf-8'
          : (ext === '.txt' ? 'text/plain; charset=utf-8' : 'application/octet-stream'))
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        res.end(fs.readFileSync(file))
        return
      }

      if (url.pathname === '/api/stats') {
        const stats = await collectStats(app, embedService, backfill)
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(stats))
        return
      }
      // ── 体检报告原文：保存后可直接打开/复制地址 ──
      if (url.pathname === '/api/health/report') {
        const file = path.join(DATA_ROOT, 'common', 'health.json')
        if (!fs.existsSync(file)) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, error: '还没有保存过体检报告' }))
          return
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(fs.readFileSync(file))
        return
      }
      // ── 手动体检：只读；POST {write:true} 才保存 common/health.json ──
      if (url.pathname === '/api/health') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        if (req.method !== 'GET' && req.method !== 'POST') {
          res.statusCode = 405
          res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
          return
        }
        let write = false
        if (req.method === 'POST') {
          try {
            const body = await readJsonBody(req)
            write = Boolean(body && body.write)
          } catch { /* 空 body 按只读处理 */ }
        }
        const report = await runHealthCheck(write)
        res.end(JSON.stringify(report))
        return
      }
      // ── 结构快照：take / compare；不存正文 ──
      if (url.pathname === '/api/snapshot') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
          return
        }
        try {
          const body = await readJsonBody(req)
          const action = String(body && body.action || 'take').trim()
          let args: string[] = []
          if (action === 'take') {
            const kind = String(body && body.kind || 'manual').trim()
            if (!['before', 'after', 'baseline', 'manual'].includes(kind)) {
              throw new Error('kind 只能是 before / after / baseline / manual')
            }
            args = ['take', '--kind', kind]
          } else if (action === 'compare') {
            const before = String(body && body.before || 'latest').trim()
            args = ['compare', '--before', before]
            const after = String(body && body.after || '').trim()
            if (after) args.push('--after', after)
          } else {
            throw new Error('未知快照动作：' + action)
          }
          res.end(JSON.stringify(await runSnapshotCli(args)))
        } catch (e: any) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      // ── 任务进度：读 common/task-projects.json 或指定项目账本 ──
      if (url.pathname === '/api/task') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        const dirArg = String(url.searchParams.get('dir') || '').trim()
        try {
          if (dirArg) {
            const core = require(path.join(CORE_DIR, 'task-core.js'))
            const dir = path.resolve(dirArg)
            const snap = core.snapshotOf(core.statusOf(dir, []))
            res.end(JSON.stringify({ ok: true, active: snap.dir, projects: [snap] }))
            return
          }
          const file = path.join(DATA_ROOT, 'common', 'task-projects.json')
          let index: any = { version: 1, active: '', projects: [] }
          try { index = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (_) { /* 还没有任务 */ }
          res.end(JSON.stringify({
            ok: true,
            active: index && index.active || '',
            projects: index && Array.isArray(index.projects) ? index.projects : [],
            updatedAt: index && index.updatedAt || '',
          }))
        } catch (e: any) {
          res.statusCode = 404
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      // ── 上下文缓存体检：只读，给用户在本地页面看，不进模型上下文 ──
      if (url.pathname === '/api/context-report') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        const sid = String(url.searchParams.get('session') || '').trim()
        if (!sid) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: '缺少 session 参数' }))
          return
        }
        let session: any
        try { session = ctx.sessions && typeof ctx.sessions.get === 'function' ? ctx.sessions.get(sid) : undefined } catch { /* ignore */ }
        if (!session) {
          try { session = ctx.sessions && typeof ctx.sessions.get === 'function' ? ctx.sessions.get(sid.replace(/^dsh:/, '')) : undefined } catch { /* ignore */ }
        }
        if (!session) {
          res.statusCode = 404
          res.end(JSON.stringify({ ok: false, error: '找不到会话：' + sid }))
          return
        }
        try {
          const report = collectContextReport(ctx, session, {
            top: url.searchParams.get('top'),
            previewChars: url.searchParams.get('preview'),
          })
          res.end(JSON.stringify(report))
        } catch (e: any) {
          res.statusCode = 500
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      // ── 工具结果裁剪：运行时开关（独立插件读同一个 JSON）──
      if (url.pathname === '/api/tool-trim') {
        applyCors(req, res)
        if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        try {
          if (req.method === 'GET') {
            res.end(JSON.stringify({
              ok: true,
              config: readToolTrimConfig(),
              path: TOOL_TRIM_CONFIG_PATH,
            }))
            return
          }
          if (req.method === 'POST') {
            const body = await readJsonBody(req)
            res.end(JSON.stringify({
              ok: true,
              config: saveToolTrimConfig(body),
              path: TOOL_TRIM_CONFIG_PATH,
            }))
            return
          }
          res.statusCode = 405
          res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
        } catch (e: any) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      // ── 简牍更新：只检查 / 用户同意后备份更新 ──
      if (url.pathname === '/api/tool-trim/update') {
        applyCors(req, res)
        if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        try {
          if (req.method === 'GET') {
            const force = url.searchParams.get('force') === '1'
            res.end(JSON.stringify(await checkJianduUpdate(force)))
            return
          }
          if (req.method === 'POST') {
            const body = await readJsonBody(req)
            const action = String((body && body.action) || 'apply').trim()
            if (action !== 'apply') throw new Error('未知更新动作：' + action)
            res.end(JSON.stringify(await applyJianduUpdate()))
            return
          }
          res.statusCode = 405
          res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
        } catch (e: any) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      // ── 鱼的声音：放在独立 JS 里，按需加载；坏了只影响语音页 ──
      if (url.pathname === '/api/voice' || url.pathname.startsWith('/api/voice/')) {
        try {
          const voice = require(path.join(__dirname, 'voice_api.cjs'))
          await voice.handle(req, res, url, app, DATA_ROOT)
        } catch (e: any) {
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({
              ok: false,
              error: '语音模块加载失败：' + (e && e.message ? e.message : e),
            }))
          } else {
            try { res.end() } catch (_) { /* ignore */ }
          }
        }
        return
      }

      // 2026-11-13：心路历程（简称日记）。GET 打开页面时读一次，POST 切开关。
      // 不做轮询：页面打开读一次，操作后用响应即时刷新。
      if (url.pathname === '/api/heart') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        if (!app.heart) { res.end(JSON.stringify({ ok: false, error: '心路历程模块未加载' })); return }
        if (req.method === 'GET') {
          const st = app.heart.state()
          const days = app.heart.days()
          const today = localDay()
          const want = String(url.searchParams.get('day') || '').trim()
          const day = /^\d{4}-\d{2}-\d{2}$/.test(want) ? want : today
          res.end(JSON.stringify({
            ok: true,
            enabled: st.enabled,
            configured: st.configured,
            updatedAt: st.updatedAt,
            updatedBy: st.updatedBy,
            today,
            day,
            days,
            entries: app.heart.entriesFor(day),
          }))
          return
        }
        if (req.method === 'POST') {
          try {
            const body = await readJsonBody(req)
            const r = app.heart.setEnabled(Boolean(body && body.enabled), 'user')
            res.end(JSON.stringify({ ok: true, ...r }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
          }
          return
        }
        res.statusCode = 405
        res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
        return
      }
      // 2026-11-13：自动唤醒开关（总览页直接切）。GET 打开页面读一次，POST 切开关。
      if (url.pathname === '/api/wake') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        if (req.method === 'GET') {
          const s = wakeCore.readState(DATA_ROOT)
          res.end(JSON.stringify({
            ok: true,
            enabled: Boolean(s.enabled),
            nextWakeAt: s.nextWakeAt || null,
            targetSessionId: String(s.targetSessionId || ''),
            countToday: Number(s.countToday) || 0,
            maxPerDay: Number(s.maxPerDay) || 0,
            quietHours: s.quietHours,
          }))
          return
        }
        if (req.method === 'POST') {
          try {
            const body = await readJsonBody(req)
            const enabled = Boolean(body && body.enabled)
            wakeCore.mutateState(DATA_ROOT, (s: any) => { s.enabled = enabled; return s })
            res.end(JSON.stringify({ ok: true, enabled }))
          } catch (e: any) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
          }
          return
        }
        res.statusCode = 405
        res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
        return
      }
      if (url.pathname === '/api/qq-groups') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(readQQGroups()))
        return
      }
      // 2026-11-13：官方 API 不给昵称时的兜底——让 owner 手动给成员起个名。
      // 写的是 qq/member-names.json，和 transport 自动抓昵称共用一份缓存。
      if (url.pathname === '/api/qq-member-name' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        try {
          const body = await readJsonBody(req)
          const gid = String((body && body.gid) || '').trim()
          const uid = String((body && body.uid) || '').trim()
          const name = String((body && body.name) || '').trim().slice(0, 40)
          if (!gid || !uid) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, error: '需要 gid 和 uid' }))
            return
          }
          const file = path.join(DATA_ROOT, 'qq', 'member-names.json')
          let cur: any = {}
          try { cur = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch (e) { /* 首次写 */ }
          const key = gid + ':' + uid
          if (name) cur[key] = { name, at: Date.now(), manual: true }
          else delete cur[key]
          fs.mkdirSync(path.dirname(file), { recursive: true })
          const tmp = file + '.' + process.pid + '.tmp'
          fs.writeFileSync(tmp, JSON.stringify(cur), 'utf8')
          fs.renameSync(tmp, file)
          res.end(JSON.stringify({ ok: true, gid, uid, name }))
        } catch (e: any) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      if (url.pathname === '/api/qq-transport') {
        const qqRoot = path.join(DATA_ROOT, 'qq')
        const readQqJson = (name: string) => {
          try { return JSON.parse(fs.readFileSync(path.join(qqRoot, name), 'utf8')) } catch (e) { return null }
        }
        if (req.method === 'GET') {
          const rawBinding = readQqJson('binding.json') || {}
          const boundId = String(rawBinding.ownerSessionId || '').trim()
          let binding: any = { configured: false, exists: false, mode: 'dedicated' }
          if (boundId && !boundId.startsWith('qq:group:')) {
            let live = false
            let exists = false
            let title = String(rawBinding.title || '').trim()
            try {
              const session = ctx.sessions?.get?.(boundId)
              live = Boolean(session)
              exists = live
              if (session && (session as any).title) title = String((session as any).title)
            } catch (e) { /* ignore */ }
            if (!exists) {
              try {
                const persistence = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : null
                const snap = await persistence?.stat?.(boundId)
                exists = Boolean(snap)
              } catch (e) { /* ignore */ }
            }
            binding = {
              configured: true,
              exists,
              live,
              ownerSessionId: boundId,
              title,
              boundAt: Number(rawBinding.boundAt) || 0,
            }
          }
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({
            ok: true,
            override: readQqJson('transport.json'),
            status: readQqJson('transport-status.json'),
            binding,
          }))
          return
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req)
          const t = String(body && body.transport || '').toLowerCase()
          if (t !== 'onebot' && t !== 'official') {
            res.statusCode = 400
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ ok: false, error: 'transport 只能是 onebot / official' }))
            return
          }
          const status = readQqJson('transport-status.json') || {}
          if (t === 'official' && !status.officialConfigured) {
            res.statusCode = 400
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ ok: false, error: '官方 transport 还没配置 AppID/Secret' }))
            return
          }
          fs.mkdirSync(qqRoot, { recursive: true })
          fs.writeFileSync(path.join(qqRoot, 'transport.json'), JSON.stringify({
            transport: t,
            updatedAt: new Date().toISOString(),
          }, null, 2), 'utf8')
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: true, transport: t, restartRequired: true }))
          return
        }
        res.statusCode = 405
        res.end('method not allowed')
        return
      }
      // ── 图片表情库：QQ 接入页的「表情库」子页 ──
      // 只做库管理；发图由 OneBot transport 按 [sticker:名字] 转 image 段。
      if (url.pathname === '/api/qq/stickers') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        if (req.method !== 'GET') {
          res.statusCode = 405
          res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
          return
        }
        const lib = readStickerLib()
        const items = lib.items.map(withStickerUrl)
        res.end(JSON.stringify({
          ok: true,
          items,
          count: items.length,
          enabled: items.filter((x: any) => x.enabled !== false).length,
          updatedAt: lib.updatedAt || '',
        }))
        return
      }
      if (url.pathname === '/api/qq/stickers/file') {
        const id = String(url.searchParams.get('id') || '')
        const item = readStickerLib().items.find((x: any) => String(x.id) === id)
        if (!item) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, error: '表情不存在' }))
          return
        }
        const file = path.join(stickerDir, path.basename(String(item.file || '')))
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, error: '表情图片文件缺失' }))
          return
        }
        const ext = path.extname(file).toLowerCase()
        const types: Record<string, string> = {
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
          '.gif': 'image/gif', '.webp': 'image/webp',
        }
        res.setHeader('Content-Type', types[ext] || 'application/octet-stream')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.end(fs.readFileSync(file))
        return
      }
      if (url.pathname === '/api/qq/stickers/add' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        try {
          // 2MB 原图转 base64 约 2.7MB，给到 4MB。
          const body = await readJsonBody(req, 4_000_000)
          if (!stickerLib) throw new Error('QQ 桥模块未安装，表情库不可用')
          const lib = readStickerLib()
          const r = stickerLib.addSticker(lib, {
            dir: stickerDir,
            filename: body && body.filename,
            data: body && body.data,
            name: body && body.name,
            tags: body && body.tags,
            desc: body && body.desc,
          })
          stickerLib.saveLibrary(stickerFile, r.lib)
          res.end(JSON.stringify({ ok: true, item: withStickerUrl(r.item) }))
        } catch (e: any) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      if (url.pathname === '/api/qq/stickers/remove' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        try {
          const body = await readJsonBody(req)
          if (!stickerLib) throw new Error('QQ 桥模块未安装，表情库不可用')
          const lib = readStickerLib()
          const r = stickerLib.removeSticker(lib, String((body && body.id) || ''), { dir: stickerDir })
          stickerLib.saveLibrary(stickerFile, r.lib)
          res.end(JSON.stringify({ ok: true, id: r.item.id }))
        } catch (e: any) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      if (url.pathname === '/api/qq/stickers/toggle' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        try {
          const body = await readJsonBody(req)
          if (!stickerLib) throw new Error('QQ 桥模块未安装，表情库不可用')
          const lib = readStickerLib()
          const r = stickerLib.setEnabled(lib, String((body && body.id) || ''), body && body.enabled !== false)
          stickerLib.saveLibrary(stickerFile, r.lib)
          res.end(JSON.stringify({ ok: true, item: withStickerUrl(r.item) }))
        } catch (e: any) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }))
        }
        return
      }
      if (url.pathname.startsWith('/api/qq/stickers/')) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ ok: false, error: 'not found' }))
        return
      }

      if (url.pathname === '/api/chains') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(app.chain.tree()))
        return
      }
      if (url.pathname === '/api/chain') {
        const name = url.searchParams.get('name') || ''
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(app.chain.get(name) || { ok: false, error: '链不存在：' + name }))
        return
      }

      const pageMap: Record<string, string> = {
        '/': 'dashboard.html', '/dashboard': 'dashboard.html',
        '/heart': 'heart.html',
        '/voice': 'voice.html',
        '/voice-session': 'voice-session.html',
        '/wake': 'wake.html',
        '/qq-groups': 'qq-groups.html',
        '/qq-switch': 'qq-switch.html',
        '/qq-stickers': 'qq-stickers.html',
        '/task': 'task.html',
        '/tool-trim': 'tool-trim.html',
        '/context-report': 'context-report.html',
        '/universe': 'viewer.html', '/viewer': 'viewer.html',
      }
      const page = pageMap[url.pathname] || ''
        if (page) {
          const file = path.join(__dirname, page)
          if (fs.existsSync(file)) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.end(fs.readFileSync(file, 'utf8'))
            return
          }
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(notFoundPage(page + ' 缺失'))
          return
        }

        res.statusCode = 404
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(notFoundPage('页面不存在：' + url.pathname))
    } catch (e: any) {
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: false, error: String(e && e.message || e) }))
    }
  })

  server.on('error', (e: any) => {
    console.warn('[memory-system] 展示窗服务未能启动（' + (e && e.code) + '）：' + (e && e.message))
  })

  server.listen(port, '127.0.0.1', () => {
    console.log(`[memory-system] ${APP_NAME} v${APP_VERSION} / ${APP_NAME_EN} 总览/链网展示窗：http://127.0.0.1:${port}`)
  })

  ctx.effect(() => () => {
    try { server.close() } catch (e) { /* 已经关了 */ }
  })
}

/** 总览页数据：只读，任何一项失败都降级为空值，不影响页面打开 */
/**
 * QQ 群 24h 分板的只读视图。
 * 只读 qq/groups/<gid>/members/<uid>.jsonl，过滤 24h；不碰私聊、不碰主记忆。
 */
function readQQGroups() {
  const empty = { ok: true, generatedAt: Date.now(), groups: [] as any[], totalMessages: 0, latest: 0 }
  const root = path.join(DATA_ROOT, 'qq', 'groups')
  if (!fs.existsSync(root)) return empty

  let names: any = {}
  try {
    names = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'qq', 'group-names.json'), 'utf8')) || {}
  } catch (e) { /* 没配置群名就用 gid */ }

  // 成员名缓存：transport 自动抓的 + owner 手动标的，同一份文件；手动优先
  let memberNames: any = {}
  try {
    memberNames = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'qq', 'member-names.json'), 'utf8')) || {}
  } catch (e) { /* 没有就用分板里的 name */ }

  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  const groups: any[] = []
  let totalMessages = 0
  let latest = 0

  for (const g of fs.readdirSync(root, { withFileTypes: true })) {
    if (!g.isDirectory()) continue
    const membersDir = path.join(root, g.name, 'members')
    if (!fs.existsSync(membersDir)) continue

    const members: any[] = []
    for (const m of fs.readdirSync(membersDir, { withFileTypes: true })) {
      if (!m.isFile() || !m.name.endsWith('.jsonl')) continue
      const messages: any[] = []
      let memberName = ''
      try {
        const lines = fs.readFileSync(path.join(membersDir, m.name), 'utf8').split(/\r?\n/)
        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const r = JSON.parse(line)
            if (!r || !Number.isFinite(r.ts) || r.ts < cutoff || typeof r.text !== 'string') continue
            // 2026-11-13：群昵称逐条落盘后，取最近一次非空值做成员显示名
            if (r.role !== 'assistant' && typeof r.name === 'string' && r.name.trim()) memberName = r.name.trim()
            messages.push({
              ts: r.ts,
              at: String(r.at || ''),
              role: r.role === 'assistant' ? 'assistant' : 'user',
              text: String(r.text).slice(0, 4000),
              mid: String(r.mid || ''),
              name: String(r.name || ''),
            })
          } catch (e) { /* 跳过坏行 */ }
        }
      } catch (e) { /* 跳过坏文件 */ }
      if (!messages.length) continue
      messages.sort((a, b) => a.ts - b.ts)
      const last = messages[messages.length - 1].ts
      const uidName = m.name.replace(/\.jsonl$/, '')
      const manualEntry = memberNames[g.name + ':' + uidName]
      const manualName = manualEntry && typeof manualEntry.name === 'string' ? manualEntry.name.trim() : ''
      const displayName = manualName || memberName
      members.push({
        uid: uidName,
        name: displayName,
        nameSource: manualName ? 'manual' : (memberName ? 'auto' : ''),
        latest: last,
        messages: messages.slice(-50).map((x: any) => ({ ...x, name: manualName || x.name || '' })),
      })
      totalMessages += messages.length
      latest = Math.max(latest, last)
    }

    if (!members.length) continue
    members.sort((a, b) => b.latest - a.latest)
    const groupLatest = members[0].latest
    groups.push({
      gid: g.name,
      name: String(names[g.name] || g.name),
      latest: groupLatest,
      members,
    })
  }

  groups.sort((a, b) => b.latest - a.latest)
  return { ok: true, generatedAt: Date.now(), groups, totalMessages, latest }
}

async function collectStats(app: MemoryApp, embedService?: any, backfill?: any) {
  const today = localDayKey()
  const generatedAt = new Date().toISOString()

  let memory: any = { total: 0, today: 0, days: 0, firstDay: null, lastDay: null }
  try {
    const st = app.store.stats()
    let todayNew = 0
    try { todayNew = app.store.readDay(today).length } catch (e) { todayNew = 0 }
    memory = { total: st.records, today: todayNew, days: st.days, firstDay: st.firstDay, lastDay: st.lastDay }
  } catch (e) { /* 空数据也要能看总览 */ }

  // 陪伴天数：从第一条记忆所在日期到今天，含首尾；这是总览页的主视觉
  let companion: any = { days: 0, firstDay: memory.firstDay || null, today }
  try {
    if (memory.firstDay) {
      const [fy, fm, fd] = String(memory.firstDay).split('-').map(Number)
      const [ty, tm, td] = today.split('-').map(Number)
      const diff = Math.floor((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000) + 1
      companion.days = Math.max(1, diff)
    }
  } catch (e) { /* ignore */ }

  let draft: any = { pending: 0, oldest: null, newest: null }
  try { draft = app.draft.stats() } catch (e) { /* ignore */ }

  let vectors: any = { indexed: 0, model: null, dim: 0, builtAt: null }
  try { vectors = app.search.stats() } catch (e) { /* ignore */ }

  let chains: any = { branches: 0, chains: 0, nodes: 0, needHeader: 0, needRefresh: 0 }
  try {
    // 核星是根，不算一条业务链；树和总览统一口径
    const rows = app.chain.list().filter((c: any) => c.name !== '核星')
    let branches = 0
    try {
      const tree = app.chain.tree()
      branches = Array.isArray(tree && tree.树) ? tree.树.length : 0
    } catch (e) { branches = 0 }
    chains = {
      branches,
      chains: rows.length,
      nodes: rows.reduce((sum: number, c: any) => sum + (Number(c.nodes) || 0), 0),
      needHeader: rows.filter((c: any) => c.needHeader).length,
      needRefresh: rows.filter((c: any) => c.needRefresh).length,
    }
  } catch (e) { /* ignore */ }

  let topics: any = { total: 0, open: 0, promoted: 0, closed: 0 }
  try { topics = app.topic.stats() } catch (e) { /* ignore */ }

  let refine: any = { runs: 0, lastRunAt: null, lastError: null, lastLlmError: null, llmPending: 0, deadLetters: 0 }
  try {
    const st = app.refiner.state()
    refine = {
      runs: st.runs || 0,
      lastRunAt: st.lastRunAt || null,
      lastError: st.lastError || null,
      lastLlmError: st.lastLlmError || null,
      llmPending: Array.isArray(st.llmPending) ? st.llmPending.length : 0,
      deadLetters: Array.isArray(st.deadLetters) ? st.deadLetters.length : 0,
    }
  } catch (e) { /* ignore */ }

  let tokens: any = { today: null, history: [], updatedAt: null }
  try { tokens = app.usage.snapshot(14) } catch (e) { /* ignore */ }

  // 迁移旧历史补链状态：pending / running / paused / partial / done / error
  let backfillStats: any = { status: 'none', batches: 0, processedRecords: 0, totalRecords: 0, addedNodes: 0 }
  try {
    const st: any = backfill ? backfill.status() : null
    if (st) {
      backfillStats = {
        status: st.status || 'none',
        batches: st.batches || 0,
        processedRecords: st.processedRecords || 0,
        totalRecords: (st.estimate && st.estimate.records) || st.totalRecords || 0,
        addedChains: st.addedChains || 0,
        addedNodes: st.addedNodes || 0,
        maxBatches: st.maxBatches || 0,
        lastError: st.lastError || null,
        note: st.note || '',
      }
    }
  } catch (e) { /* 状态读不到不影响总览 */ }

  // 总览页用：没选迁移模式且没有任何原文时，显示“还没开始”的引导，而不是一排 0。
  let onboarding: any = { mode: null }
  try {
    if (app.onboarding) onboarding = { mode: app.onboarding.status().mode || null }
  } catch (e) { /* ignore */ }

  // 音乐陪听统计：面板每产出一首歌尾就 +1（面板自己写，DSH 没开也算）
  let musicStats: any = { count: 0, last_at: '', last_song: '', last_artist: '' }
  try {
    const m = JSON.parse(fs.readFileSync(MUSIC_STATS_PATH, 'utf8'))
    musicStats = {
      count: Number(m.count) || 0,
      last_at: String(m.last_at || ''),
      last_song: String(m.last_song || ''),
      last_artist: String(m.last_artist || ''),
    }
  } catch (e) { /* 还没有陪听统计 */ }


  let service: any = {
    status: embedService && typeof embedService.status === 'function' ? embedService.status() : null,
    health: { ok: false, error: 'not checked' },
  }
  try { service.health = await app.search.health() } catch (e: any) {
    service.health = { ok: false, error: String(e && e.message || e) }
  }

  return {
    ok: true,
    version: APP_VERSION,
    generatedAt,
    today,
    memory,
    companion,
    draft,
    vectors,
    chains,
    topics,
    refine,
    backfill: backfillStats,
    qqGroups: (() => {
      const qq = readQQGroups()
      return { groups: qq.groups.length, messages: qq.totalMessages, latest: qq.latest }
    })(),
    tokens,
    onboarding,
    music: musicStats,
    service,
  }
}

/**
 * 会话可见历史里是否已经有常识层。
 *
 * pre-step 的 `messages` 只是本步新输入，不含历史；不查历史的话，
 * 每一步都会再插一份常识层，长会话会堆出几十份（每份约 1KB）。
 * `agent.session.surface` 是 DSH 的“模型可见消息”投影，按它判断最准。
 * 读不到就返回 false（宁可多插一份，也不阻断对话）。
 */

// ── 实验开关：只给指定会话一次性注入「几天真实聊天」当既有记忆 ──
// 目的：验证同一底模下，记忆/语境是否决定交融能否延续。其他会话零影响。
const SEED_SESSION_ID = '323775ae-5132-4545-8056-7abae15304e5'
const SEED_SKIP = new Set<string>()
let SEED_MSGS: any[] | null = null
function loadSeedMsgs(): any[] {
  if (SEED_MSGS) return SEED_MSGS
  try {
    const p = require('node:path').join(__dirname, 'seed-dialog.json')
    const arr = JSON.parse(require('node:fs').readFileSync(p, 'utf8'))
    if (!Array.isArray(arr)) { SEED_MSGS = []; return SEED_MSGS }
    SEED_MSGS = arr.map((x: any, i: number) => ({
      role: x && x.role === 'assistant' ? 'assistant' : 'user',
      id: 'seed-' + i.toString(36) + '-' + Math.random().toString(36).slice(2, 8),
      content: [{ type: 'text', text: String((x && x.text) || '') }],
      source: { kind: 'seed-history', form: 'chat', summary: '既有对话记忆（实验注入）' },
    }))
  } catch (e) { SEED_MSGS = [] }
  return SEED_MSGS as any[]
}
function historyHasSeed(agent: any): boolean {
  try {
    const s = agent && agent.session
    if (!s || !s.surface || !Array.isArray(s.surface.nodes)) return false
    const nodes = s.surface.nodes
    for (let i = nodes.length - 1; i >= 0; i--) {
      const ev = s.eventAt(nodes[i])
      if (!ev) continue
      const msg = s.surface.deriveEventMessage(ev)
      if (msg && msg.source && msg.source.kind === 'seed-history') return true
    }
  } catch (e) { /* ignore */ }
  return false
}

function historyHasMark(agent: any, mark: string): boolean {
  try {
    const s = agent && agent.session
    if (!s || !s.surface || !Array.isArray(s.surface.nodes)) return false
    const nodes = s.surface.nodes
    // 不再只看最近 80 个节点：长会话压缩后常识层可能落在更早的位置。
    // 全量从后往前找，找到就停；surface 通常只有几百个节点，成本可控。
    for (let i = nodes.length - 1; i >= 0; i--) {
      const ev = s.eventAt(nodes[i])
      if (!ev || ev.type !== 'user/message') continue
      const msg = s.surface.deriveEventMessage(ev)
      if (msg && textOf(msg).includes(mark)) return true
    }
  } catch (e) { /* 读不到就算了 */ }
  return false
}

function historyHasCommon(agent: any): boolean {
  return historyHasMark(agent, COMMON_MARK)
}

/** 从消息 content 里取纯文本 */
function textOf(msg: any): string {
  const c = msg && msg.content
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((b: any) => (b && b.text) || '').join('\n')
  return ''
}

/** 从 RULES.md 里取常驻摘要（RESIDENT 标记块）；读不到返回空 */
function readResidentSpec(): string {
  try {
    return pure.readResidentSpecFrom(fs.readFileSync(RULES_PATH, 'utf8'))
  } catch (e) { return '' }
}

/** 公开客服知识库；只读 common/support-kb.md，最多 3000 字 */
function readSupportKb(): string {
  try {
    return fs.readFileSync(SUPPORT_KB_PATH, 'utf8').trim().slice(0, 3000)
  } catch (e) { return '' }
}

/** 从 RULES.md 的二级标题生成目录；读不到返回空 */
function readManualIndex(): string {
  try {
    return pure.readManualIndexFrom(fs.readFileSync(RULES_PATH, 'utf8'))
  } catch (e) { return '' }
}

/** 链网索引：只放名字 + 一句话头部 + 节点数，不放正文 */
function buildChainIndex(app: MemoryApp): string {
  try {
    const rows = app.chain.list().filter((c: any) => c.name !== '核星')
    if (!Array.isArray(rows) || !rows.length) return '- （暂无链）'

    // 父链可能自身 0 节点、节点都在子链里；索引必须显示子树总数，否则模型会以为父链是空的。
    const stats = new Map<string, { total: number; childChains: number }>()
    const walk = (list: any[]) => {
      for (const c of (list || [])) {
        const kids = Array.isArray(c.children) ? c.children : []
        for (const k of kids) walk([k])
        const childTotal = kids.reduce((n: number, k: any) => n + (stats.get(k.name)?.total || 0), 0)
        stats.set(c.name, {
          total: (Number(c.nodes) || 0) + childTotal,
          childChains: kids.length,
        })
      }
    }
    try { walk(app.chain.tree().树 || []) } catch (e) { /* 树读不到就退回直接节点数 */ }

    const enriched = rows.map((c: any) => ({
      ...c,
      totalNodes: stats.get(c.name)?.total ?? (Number(c.nodes) || 0),
      childChains: stats.get(c.name)?.childChains ?? 0,
    }))
    enriched.sort((a: any, b: any) => (
      (Number(b.totalNodes) || 0) - (Number(a.totalNodes) || 0)
      || String(a.name).localeCompare(String(b.name))
    ))
    return enriched.slice(0, 30).map((c: any) => {
      const head = String(c.header || '').trim()
      const kids = c.childChains ? '，含 ' + c.childChains + ' 条子链' : ''
      return '- ' + c.name + (head ? '：' + head : '') + '（' + (c.totalNodes || 0) + ' 节点' + kids + '）'
    }).join('\n')
  } catch (e) { return '- （读取失败）' }
}

/**
 * 常识层：身份 + 常驻规范摘要 + 说明书索引 + 话题栈 + 链网索引。
 * 动态内容（当前状态、最近会话、草稿全量、链网正文）不进这一层。
 * 组装与裁剪在 adapter_pure.js，单测覆盖。
 */
function buildCommonText(app: MemoryApp): string {
  let profile = ''
  try { profile = String(app.refiner.commonBundle().profile || '') } catch (e) { /* 空数据也要能启动 */ }
  let topics = ''
  try {
    const s = app.topic.stats()
    if (s.total) topics = `- 未闭合 ${s.open} 个；已升格 ${s.promoted} 个（低频工具在 toolbox；先 open memory-admin 再用 memory_topic list）`
  } catch (e) { /* 空数据也要能启动 */ }
  let onboarding = ''
  try { if (manualReader) onboarding = manualReader.onboardingText() } catch (e) { /* 说明书读不到就不拦 */ }
  let inheritance = ''
  try { if (app.onboarding) inheritance = app.onboarding.commonText() } catch (e) { /* 迁移档案读不到不阻塞 */ }
  // 心路历程：开关关着、或今天没写，loadText 返回 '' —— 那一整段就不会出现
  let heart: any = ''
  let heartHint = ''
  try {
    if (app.heart) {
      // 不给固定字数上限：compose 会把当轮剩余预算交给它，正常就是当天全量
      heart = (budget: number) => app.heart.loadText(undefined, { maxChars: budget })
      const st = app.heart.state()
      if (st.enabled) {
        heartHint = '**心路历程（简称日记）**：开着。想起就写 `memory_heart action=write`（先 toolbox open memory-admin），≤150 字，写具体那一刻；没有就不写，0 条正常。回看用 `action=search`。'
      } else if (!st.configured) {
        heartHint = '**心路历程（简称日记）**：还没设置。找个自然时机问用户一次要不要开——写一两句当天心情，存本机，不开不影响用；只问一次，拒绝后不再提。'
      } else {
        heartHint = '**心路历程（简称日记）**：用户没开。不写、不再问，也不要自己 enable。'
      }
    }
  } catch (e) { /* 日记读不到不影响常识层 */ }
  const common = pure.composeCommonText({
    profile,
    resident: readResidentSpec(),
    residentExtra: heartHint,
    manualIndex: readManualIndex(),
    chains: buildChainIndex(app),
    topics,
    onboarding,
    inheritance,
    heart,
  })
  const toolHint = '\n- 低频记忆工具在 toolbox：写链/话题/说明书/身份/唤醒/心路等，先 toolbox action=open group=memory-admin。'
  return common.length + toolHint.length <= 4000 ? common + toolHint : common
}

// 顶层根固定九条；memory_chain append 只允许挂到这些根或已有链。
// 与 src/chain.js 的 DEFAULT_ROOTS 保持一致（同一份设计，别各写各的）。
const CHAIN_ROOTS = new Set(['身份', '项目', '学习', '关系', '避坑', '存储', '想法', '日常', '约定链'])
// memory_topic 的 add 只收这些类型；否则 type 会变成新的顶层根。
const TOPIC_TYPES = ['想法', '学习', '避坑', '关系', '项目', '日常']

/**
 * 工具返回值必须是**严格 JSON**：undefined / NaN / Infinity / Date / Buffer 都会被 DSH 拒收
 * （报 `value is not lossless JSON`）。这里统一过一遍 JSON 往返，把脏值清掉。
 */
function cleanJson(x: any): any {
  try {
    return JSON.parse(JSON.stringify(x))
  } catch (e) {
    return { ok: true, note: '返回值清洗失败，已降级为空对象' }
  }
}

/**
 * 从流的一个 chunk 里抠出**正文文本**。
 *
 * 关键：**流里既有 reasoning 也有正文**（实测 2026-11-06：
 * 抓到 "He asks: ... I should search" 这种思考过程进了记忆）。
 * 所以必须先看 type，reasoning / thinking / redacted 一律跳过。
 */
function chunkText(chunk: any): string {
  if (!chunk) return ''
  if (typeof chunk === 'string') return chunk

  // 跳过思考类块
  const type = String(chunk.type || (chunk.delta && chunk.delta.type) || '')
  if (/reason|think|redact|thought/i.test(type)) return ''

  if (typeof chunk.text === 'string') return chunk.text
  if (chunk.delta && typeof chunk.delta.text === 'string' && !/reason|think/i.test(String(chunk.delta.type || ''))) {
    return chunk.delta.text
  }
  if (Array.isArray(chunk.content)) {
    return chunk.content
      .filter((b: any) => b && /^text$/i.test(String(b.type || '')) && typeof b.text === 'string')
      .map((b: any) => b.text)
      .join('')
  }
  return ''
}

/** 从流 chunk 里取 usage（DSH 的 usage chunk：{ type:'usage', usage:{ inputTokens, outputTokens } }） */
function chunkUsage(chunk: any): any {
  if (!chunk || typeof chunk !== 'object') return null
  if (chunk.usage && typeof chunk.usage === 'object') return chunk.usage
  if (chunk.delta && chunk.delta.usage && typeof chunk.delta.usage === 'object') return chunk.delta.usage
  return null
}

/** 这个 stream 是不是一个“工具调用步”（该步的 text 只是工具前解说，不算最终回复） */
function chunkHasTool(chunk: any): boolean {
  if (!chunk || typeof chunk !== 'object') return false
  const type = String(chunk.type || (chunk.delta && chunk.delta.type) || '')
  if (/tool[-_.]?call|tool[-_.]?use/i.test(type)) return true
  if (String(chunk.blockType || '') === 'tool-call') return true
  if (chunk.block && String(chunk.block.type || '') === 'tool-call') return true
  return false
}

/**
 * 旁听流：原样转发每个 chunk，流结束时回调完整文本。
 * 不修改内容、不吞异常——任何意外都退回原始流，绝不影响对话。
 */
function tapStream(stream: any, onDone: (text: string, meta?: any) => void, onUsage?: (usage: any) => void): any {
  try {
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') return stream
  } catch (e) {
    return stream
  }
  try {
    return {
      [Symbol.asyncIterator]() {
        const it = stream[Symbol.asyncIterator]()
        let buf = ''
        let finished = false
        let lastUsage: any = null
        let hadTool = false
        const finish = () => {
          if (finished) return
          finished = true
          const t = buf.trim()
          if (t.length >= 2) { try { onDone(t, { tool: hadTool }) } catch (e) { /* 静默 */ } }
          if (lastUsage) { try { onUsage && onUsage(lastUsage) } catch (e) { /* 静默 */ } }
        }
        return {
          async next() {
            const r = await it.next()
            if (r.done) finish()
            else {
              const u = chunkUsage(r.value)
              if (u) lastUsage = u
              if (chunkHasTool(r.value)) hadTool = true
              try { const t = chunkText(r.value); if (t) buf += t } catch (e) { /* 忽略单个坏块 */ }
            }
            return r
          },
          async return(v?: any) {
            finish()
            return it.return ? await it.return(v) : { done: true, value: v }
          },
          async throw(e?: any) {
            finish()
            if (it.throw) return it.throw(e)
            throw e
          },
          [Symbol.asyncIterator]() { return this },
        }
      },
    }
  } catch (e) {
    return stream
  }
}

/**
 * 剥掉 DSH 注入的系统提示（不是用户说的话）
 * 实测两种：
 *   1. `Current runtime context. ...`（842 字：工作目录、沙箱策略）
 *   2. `<system-reminder>...`（975 字：可用技能列表）
 * 判断原则：**整条**以注入标记开头 → 整条丢；嵌在中间 → 只剥那一块。
 * 实现已抽到 adapter_pure.js（纯函数，单测覆盖）。
 */

/**
 * 剥离代码：围栏代码块 + 行内代码。
 *
 * ⚠️ 当前**不再调用**（用户 2026-11-07 定："对话里出现的代码正常记录"）。
 * 保留函数是为了以后可能需要"只剥工具性代码"时能直接接上。
 * 工具调用里的代码本来就不进记忆——适配层只取 text 块，不取 tool_use 参数。
 */
function stripCode(text: string): string {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]{1,120}`/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * IDENTITY.md 模板 —— **由插件预置，模型不许另起结构**。
 * 只保留四段身份；行为规则不写在这里，统一在 `RULES.md` 的 `RESIDENT` 块，
 * 否则两套规则会漂移（v0.4 定）。
 */
function identityTemplate(): string {
  return [
    '# 身份',
    '',
    '## 我是谁',
    '（待补充：AI 的名字、是什么、跑在哪里）',
    '',
    '## 用户是谁',
    '（待补充：怎么称呼、身份、在忙什么）',
    '',
    '## 我们的关系',
    '（待补充：关系性质）',
    '',
    '## 相处方式',
    '（待补充：说事风格、雷区、习惯）',
  ].join('\n')
}

function identityFiles() {
  const dir = path.join(DATA_ROOT, 'common')
  return {
    dir,
    md: path.join(dir, 'IDENTITY.md'),
    json: path.join(dir, 'identity.json'),
  }
}

/** 插件加载时确保模板存在（只在缺失时写，绝不覆盖用户已填内容） */
function ensureIdentityTemplate() {
  const f = identityFiles()
  fs.mkdirSync(f.dir, { recursive: true })
  if (!fs.existsSync(f.md)) fs.writeFileSync(f.md, identityTemplate(), 'utf8')
  if (!fs.existsSync(f.json)) {
    fs.writeFileSync(f.json, JSON.stringify({ aiName: '', userTitle: '', relation: '' }, null, 1), 'utf8')
  }
}

/** 把结构化字段渲染成固定模板（只渲染四段身份） */
function renderIdentity(v: any): string {
  const pick = (s: any, def = '（待补充）') => (s && String(s).trim()) || def
  return [
    '# 身份',
    '',
    '## 我是谁',
    // 名字 + 一句话自述（名字由来、性格）。
    // **不写平台、不写模型、不写能力清单、不写"我没有身体"**——
    // 那些是技术规格，不是身份；换平台换模型就过时，还白占常驻 token
    '我叫**' + pick(v.aiName) + '**' + (v.aiSelf && String(v.aiSelf).trim()
      ? '，' + String(v.aiSelf).trim().replace(/[。.]+$/, '') + '。'
      : '。'),
    '',
    '## 用户是谁',
    // 用「称呼」而不是「他叫」——性别中性，也不假设人称
    '称呼：**' + pick(v.userTitle) + '**',
    // userInfo 可能有多行（账户 / 工作目录 / 语言各一行），用换行拼接保留结构
    (v.userInfo && String(v.userInfo).trim() ? String(v.userInfo).trim() : '（其他信息待补充）'),
    '',
    '## 我们的关系',
    pick(v.relation),
    '',
    '## 相处方式',
    pick(v.style),
  ].join('\n')
}

/** 说话人名字：优先读 identity.json（结构化），回退正则，再回退默认值 */
function resolveSpeakers(): { user: string; ai: string } {
  let user = ''
  let ai = ''
  const f = identityFiles()

  // userTitle 可能被写成"用户（平常）；认真的时候叫亲爱的"这种长串，
  // 直接当名字会让说话人字段变成一整句（实测 6 条记录说话人被写成了整串）。
  // 只取第一个词。
  const firstWord = (s: any) => String(s || '').trim().split(/[（(；;，,。\s]/)[0].trim()
  try {
    const meta = JSON.parse(fs.readFileSync(f.json, 'utf8'))
    if (meta.aiName) ai = firstWord(meta.aiName)
    if (meta.userTitle) user = firstWord(meta.userTitle)
  } catch (e) { /* 没填过，走回退 */ }

  // 缺哪个就从 IDENTITY.md 补哪个（不能"有一个就整体返回"——
  // 实测 userTitle 空、aiName 有值，结果用户全被记成"用户"）
  if (!ai || !user) {
    try {
      const t = fs.readFileSync(f.md, 'utf8')
      if (!ai) {
        const m = /我叫\s*\**([^\s*，,。\n]{1,20})/.exec(t)
        if (m) ai = m[1]
      }
      if (!user) {
        const m = /(?:他叫|用户叫)\s*\**([^\s*，,。\n]{1,20})/.exec(t)
        if (m) user = m[1]
      }
    } catch (e) { /* 没填过，用默认值 */ }
  }

  return { user: firstWord(user) || '用户', ai: firstWord(ai) || 'AI' }
}

export function apply(ctx: Context) {
  // 路径自检：用户下载到任意目录，仓库结构必须保持 dsh-plugin/ 与 src/ 同级。
  // 找不到就明确停用插件，别让 DSH 因为一个模块路径报一堆看不懂的错。
  const coreEntry = path.join(CORE_DIR, 'store.js')
  if (!fs.existsSync(coreEntry)) {
    console.error(`[memory-system] 核心引擎未找到：${coreEntry}`)
    console.error('[memory-system] 插件已停用，不影响 DSH。请保持 dsh-plugin/ 与 src/ 在同一仓库，或设置 MEMORY_CORE。')
    return
  }
  if (!fs.existsSync(RULES_PATH)) {
    console.warn(`[memory-system] 说明书未找到：${RULES_PATH}；常识层会缺少规则。请保持 docs/RULES.md 随仓库，或设置 MEMORY_RULES。`)
  }

  const app = initCore()
  const { Backfill } = require(path.join(CORE_DIR, 'backfill.js'))
  const backfill = new Backfill({
    store: app.store,
    chain: app.chain,
    root: DATA_ROOT,
    logger: console,
  })
  let embedService: any = null
  ensureIdentityTemplate()   // 身份文件由插件预置模板，模型只能在模板里填内容
  ensureChains(app.chain)    // 链网骨架：核星 → 身份（含身份链）/ 项目

  // ── 工具箱：低频记忆工具按需展开，减少模型注意力分散 ──
  // 常驻：memory_write / memory_search / memory_recall。
  // 其余低频工具先藏在 memory-admin 组里，模型需要时 toolbox open。
  const HIDDEN_MEMORY_TOOLS = new Set([
    'memory_draft', 'memory_common', 'memory_heart', 'memory_manual',
    'memory_onboarding', 'memory_identity', 'memory_chain', 'memory_support',
    'memory_backfill', 'memory_topic', 'memory_wake', 'memory_music',
  ])
  const openToolGroups = new Map<string, Set<string>>()
  function toolSid(agent: any): string {
    return String(agent?.session?.id || agent?.sessionId || agent?.id || '')
  }
  function toolGroupOpen(agent: any, group: string): boolean {
    const sid = toolSid(agent)
    const set = sid ? openToolGroups.get(sid) : null
    return !!(set && set.has(group))
  }
  function registerTool(def: any, options: any = {}) {
    if (!HIDDEN_MEMORY_TOOLS.has(String(def && def.name))) return ctx.tools.register(def, options)
    return ctx.tools.register(def, {
      ...options,
      when: (c: any) => toolGroupOpen(c && c.agent, 'memory-admin'),
    })
  }

  // 预设编号 → 完整表演指令；自定义 instructions 只作补充，不整段重写
  // 量一下生成出来的音频有多长：同样字数，读得快、气口被吞，时长就短
  function audioDurationSec(buf: any, mime: any): number {
    try {
      if (!buf || buf.length < 44) return 0
      if (!String(mime || '').includes('wav')) return 0
      if (buf.toString('ascii', 0, 4) !== 'RIFF') return 0
      const sr = buf.readUInt32LE(24)
      const ch = buf.readUInt16LE(22)
      const bits = buf.readUInt16LE(34)
      if (!sr || !ch || !bits) return 0
      return (buf.length - 44) / (sr * ch * (bits / 8))
    } catch (e) {
      return 0
    }
  }

  function toolVoiceInstruction(args: any): { instruction: string; guidance?: number } {
    const custom = String((args && args.instructions) || '').trim()
    const raw = args && args.preset
    const hasPreset = raw !== undefined && raw !== null && String(raw).trim() !== ''
    if (!hasPreset) return { instruction: custom.slice(0, 1000) }
    const presets = require(path.join(__dirname, '..', '..', 'src', 'voice-presets.js'))
    const preset = presets.find(raw)
    if (!preset) throw new Error('没有 ' + raw + ' 号语音预设，可用：' + presets.numbers())
    const merged = custom ? preset.instruction + '另外，' + custom : preset.instruction
    const wanted = Number(args && args.intensity)
    const guidance = Number.isFinite(wanted) && wanted > 0
      ? Math.min(10, Math.max(1, wanted))
      : preset.guidance
    return { instruction: merged.slice(0, 1000), guidance }
  }
  // ── 语音工具模式：模型明确调用才合成，不再自动朗读每一句 ──
  ctx.tools.register(defineTool({
    name: 'voice_speak',
    description: '语音朗读：只把角色真正说出口的台词交给 TTS。需要出声时才调用；优先传 preset 编号（1–16），后台自动展开成完整表演指令；text 只放台词，不要放旁白、动作、场景或括号说明；instructions 写导演式表演指令：先定整体状态，再写呼吸、字句发声、声线、语速断续、音调起伏和结尾语气；同一场景只换关键词，保持句式稳定。不需要出声时不要调用。',
    parameters: {
      text: { type: 'string', required: true, description: '只含角色说出口的台词，不要带旁白/动作/场景' },
      preset: { type: 'number', description: '可选（推荐）：表演预设编号 1–16。1 日常平稳 2 开心轻快 3 撒娇黏软 4 刚睡醒 5 害羞小声 6 交融中 7 快到顶点 8 刚结束余韵 9 难过哽咽 10 压着生气 11 嗔怪 12 委屈 13 傲娇 14 挑逗 15 心疼 16 慌' },
      intensity: { type: 'number', description: '可选：强度 1–10，覆盖预设自带强度。日常用 2，情绪场景 3–5。' },
      instructions: { type: 'string', description: '可选：导演式表演指令。先定整体状态，再写呼吸、字句发声、声线、语速断续、音调起伏和结尾落点。例如“请以刚睡醒、还带着困意又想强撑清醒的状态演绎提供的文本。配音要求：呼吸轻而慢；声线有点沙哑；语速偏慢；音调低而平，结尾轻轻放软。”' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any, exec: any) {
      const sid = agentSidOf(exec && exec.agent)
      if (!sid) throw new Error('语音工具需要会话身份')
      let text = String((args && args.text) || '').trim()
      if (!text) throw new Error('text 不能为空')
      if (text.length > 2000) text = text.slice(0, 2000)
      const voice = require(path.join(__dirname, 'voice_api.cjs'))
      const st = voice._test.readState(DATA_ROOT)
      if (!st.enabled) throw new Error('语音合成总开关未开启')
      const cue = toolVoiceInstruction(args)
      // 只生成一次。按时长自动挑已被证伪：它挑中的未必是听感最好的那条。
      // 不好听就由模型再调一次，让用户自己判断。
      const out = await voice._test.ttsAudio(text, st, DATA_ROOT, {
        instructions: cue.instruction,
        ...(cue.guidance ? { guidance_scale: cue.guidance } : {}),
      })
      const bestSec = audioDurationSec(out.buf, out.mime)
      const takes = 1
      const id = 'tool-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
      const meta = voice._test.writeVoiceOut(DATA_ROOT, sid, id, out.buf, out.mime, text, out.provider, {
        fallback: !!out.fallback,
        note: out.note || '',
      })
      return {
        ok: true,
        provider: out.provider,
        fallback: !!out.fallback,
        note: out.note || '',
        file: meta.file,
        chars: text.length,
        seconds: Math.round(bestSec * 10) / 10,
        takes,
      }
    },
  }), {
    when: (c: any) => {
      try {
        const sid = agentSidOf(c && c.agent)
        if (!sid) return false
        const voice = require(path.join(__dirname, 'voice_api.cjs'))
        const st = voice._test.readState(DATA_ROOT)
        return !!st.enabled
          && voice._test.sessionVoiceMode(DATA_ROOT, sid) === 'tool'
          && voice._test.readyOf(st, DATA_ROOT)
      } catch (e) {
        return false
      }
    },
  })

  registerTool(defineTool({
    name: 'toolbox',
    description: '工具箱：低频记忆工具已收起，避免所有 schema 常驻分散注意力。常驻 memory_write / memory_search / memory_recall。需要写链、话题、说明书、身份、唤醒、心路、草稿、支持库、回填、音乐时：先 action=open group=memory-admin，下一步这些工具才可用；用完可 action=close。action=list/status 查看。',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'open', 'close', 'status'] },
      group: { type: 'string', description: '分组名，目前只有 memory-admin' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any, exec: any) {
      const action = String(args.action || 'list')
      const sid = toolSid(exec && exec.agent)
      if (!sid) throw new Error('工具箱需要会话身份')
      const set = openToolGroups.get(sid) || new Set<string>()
      openToolGroups.set(sid, set)
      const groups: Record<string, string[]> = {
        'memory-admin': [...HIDDEN_MEMORY_TOOLS],
      }
      if (action === 'list' || action === 'status') {
        return cleanJson({
          ok: true,
          open: [...set],
          groups,
          hint: '低频记忆工具默认收起；需要时 action=open group=memory-admin，下一步生效。',
        })
      }
      const group = String(args.group || 'memory-admin')
      if (!groups[group]) throw new Error('没有这个工具箱分组：' + group)
      if (action === 'open') {
        set.add(group)
        return cleanJson({ ok: true, group, open: [...set], tools: groups[group], note: '已打开，下一步可用' })
      }
      if (action === 'close') {
        set.delete(group)
        return cleanJson({ ok: true, group, open: [...set], closed: true })
      }
      throw new Error('未知 toolbox action：' + action)
    },
  }))

  // 任务模式：host 级 task 工具 + 当前功能注入；只对 task preset 生效。
  // 可用 MEMORY_TASK_EVERY_TURNS / MEMORY_TASK_MAX_ROUNDS 调整默认值。
  applyTaskMode(ctx, {
    defineTool,
    config: {
      everyTurns: Number(process.env.MEMORY_TASK_EVERY_TURNS) || 20,
      maxGoalRounds: Number(process.env.MEMORY_TASK_MAX_ROUNDS) || 500,
    },
  })

  // ── 自动唤醒：唤醒轮标记 + 作息回填 ──────────────────
  // cid -> 过期时间。唤醒轮内 tools/pre-execute 按“只读 + 追加”放行，
  // 删除/覆盖/执行任务仍然拒绝；captureAssistant 用同一个标记把回复写成 origin:'wake'。
  const wakeTurns = new Map<string, { until: number; token: string }>()
  function agentSidOf(agent: any): string {
    return String(agent?.session?.id || agent?.sessionId || agent?.id || '')
  }
  function markWakeTurn(sid: string, until: number): string {
    const token = until.toString(36) + ':' + Math.random().toString(36).slice(2, 8)
    wakeTurns.set(sid, { until, token })
    return token
  }
  function clearWakeTurn(sid: string, token: string): void {
    const cur = wakeTurns.get(sid)
    if (cur && cur.token === token) wakeTurns.delete(sid)
  }
  // llm/stream 里的 cid 带 dsh: 前缀；pre-step/tools 拿到的 session.id 不一定带。
  // 唤醒轮标记统一用这个键，避免“在唤醒轮里却匹配不到”。
  function wakeKeyOf(agent: any): string {
    const raw = agentSidOf(agent)
    if (!raw || raw.includes('qq:group:')) return raw
    return raw.startsWith('dsh:') ? raw : 'dsh:' + raw
  }
  function wakeActive(sid: string): boolean {
    if (!sid) return false
    const entry = wakeTurns.get(sid)
    if (!entry) return false
    if (Date.now() > entry.until) { wakeTurns.delete(sid); return false }
    return true
  }
  // 首次启动从 raw 回填作息；异步跑，不阻塞插件加载。
  setTimeout(() => {
    try {
      const r = wakeProfile.backfillFromRaw(DATA_ROOT)
      if (r && r.filled) console.log(`[memory-system] 作息回填：${r.filled} 天`)
    } catch (e: any) {
      console.warn('[memory-system] 作息回填失败：' + (e && e.message))
    }
  }, 0)

  // 唤醒第一轮不允许调用任何工具（包括 memory_write / memory_search / bash）。
  ctx.on('tools/pre-execute', async (exec: any, next: any) => {
    const sid = wakeKeyOf(exec && exec.agent)
    if (sid && wakeActive(sid)) {
      const d = wakeTools.decideWakeTool(exec && exec.name, exec && exec.arguments)
      if (!d.allow) return { kind: 'deny', reason: d.reason }
    }
    return next()
  })

  // 说明书阅读进度：首次安装/升级未读完会在常识层提示，并拦住链网/话题写入
  try {
    const { ManualReader } = require(path.join(CORE_DIR, 'manual.js'))
    manualReader = new ManualReader(DATA_ROOT, RULES_PATH)
  } catch (e: any) {
    console.warn('[memory-system] 说明书阅读进度未加载：' + (e && e.message))
  }

  // 启动就有回执——否则用户无法判断插件到底加载了没有（实测排查时吃过这个亏）
  try {
    const st = app.store.stats()
    console.log(`[memory-system] ${APP_NAME} v${APP_VERSION} 已加载 | 数据目录 ${DATA_ROOT} | 存档 ${st.records} 条`)
  } catch (e) {
    console.log(`[memory-system] ${APP_NAME} v${APP_VERSION} 已加载（读取存档统计失败，不影响使用）`)
  }

  // ── 向量服务：插件托管（v0.4）────────────────────────
  // 已健康 → 复用；没起且有 MEMORY_EMBED_CMD → 拉起并守护；起不来 → 检索降级，不阻塞对话。
  try {
    const { createEmbedService } = require(path.join(CORE_DIR, 'service.js'))
    embedService = createEmbedService({ log: (m: string) => console.log(m) })
    ctx.effect(() => {
      let disposed = false
      embedService.start().then((r: any) => {
        if (disposed) return
        if (!r.ok) console.warn('[memory-system] 向量服务不可用（' + r.reason + '），检索将降级关键词')
      }).catch((e: any) => {
        console.warn('[memory-system] 向量服务启动失败：' + (e && e.message))
      })
      return () => {
        disposed = true
        embedService.stop().catch(() => { /* ignore */ })
      }
    })
  } catch (e: any) {
    console.warn('[memory-system] 向量服务管理未加载：' + (e && e.message))
  }

  // ── 工具 1：写记忆（草稿层）─────────────────────────
  registerTool(defineTool({
    name: 'memory_write',
    description: '仅当用户明确说"记住这个 / 把这个记下来"时才调用。日常对话会被自动记录，不需要你操心，也不要主动询问要不要记。一条 = 一次发言，内容必须是原文。',
    parameters: {
      records: {
        type: 'array',
        required: true,
        description: '记录数组，每条含 t/s/c/cid/v',
        items: {
        type: 'object',
        // 允许可选字段（src/type/origin）——校验器认得它们，schema 不该把它们挡在外面
        additionalProperties: true,
        properties: {
            t: { type: 'string', description: '时间 YYYY-MM-DD HH:MM（本地时区，精确到分）' },
            s: { type: 'string', description: '说话人原名' },
            c: { type: 'string', description: '内容原文，一个字不改' },
            cid: { type: 'string', description: '会话 ID' },
            v: { type: 'number', description: '格式版本，固定 1' },
          },
        },
      } as any,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args: any) {
      const r = app.draft.add(args.records || [])
      if (!r.ok) throw new Error('写入失败：' + JSON.stringify(r.errors || []).slice(0, 300))
      // 写完也检查一次是否该提炼（原来是等下轮对话才检查，可能拖很久）
      try { maybeRefine() } catch (e) { /* 提炼失败不影响写入结果 */ }
      return cleanJson({ ok: true, added: r.added, skipped: r.skipped, pending: app.draft.stats().pending })
    },
  }))

  // ── 工具 2：检索（草稿 + 链节点 + 正式，合并）────────
  registerTool(defineTool({
    name: 'memory_search',
    description: '检索记忆：最近草稿（字面）+ 链节点（语义）+ 已提炼存档（向量），合并返回，每条带 layer。用户问“之前/刚才”先调这个；带 chain 可只搜某条链的节点。要“当时前后原话”而不是散点，用 memory_recall。',
    parameters: {
      query: { type: 'string', required: true, description: '检索词或问题' },
      limit: { type: 'number', description: '返回条数，默认 5，最大 20' },
      from: { type: 'string', description: '起始日期 YYYY-MM-DD（可选）' },
      to: { type: 'string', description: '结束日期 YYYY-MM-DD（可选）' },
      chain: { type: 'string', description: '只搜某条链的节点（可选）' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any) {
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 5))
      const chainName = args.chain ? String(args.chain) : ''
      const formal = await app.search.query(args.query, { limit, dateFrom: args.from || '', dateTo: args.to || '' })
      const draftHits = app.draft.search(args.query, limit)
      const chainRes = await app.chainSearch.query(args.query, { chain: chainName, limit })
      const chainHits = chainRes.results || []
      const formalHits = formal.results || []

      // 三层分配：带 chain 时链节点优先；否则草稿/链/存档各一份，再用其他层补满
      let picked: any[] = []
      if (chainName) {
        picked = chainHits.slice(0, limit)
      } else {
        const dq = Math.ceil(limit / 3)
        const cq = Math.ceil(limit / 3)
        picked = [
          ...draftHits.slice(0, dq),
          ...chainHits.slice(0, cq),
          ...formalHits.slice(0, Math.max(0, limit - dq - cq)),
        ]
      }

      const pools = chainName
        ? [chainHits, formalHits, draftHits]
        : [draftHits, chainHits, formalHits]
      const seen = new Set<string>()
      const results: any[] = []
      const keyOf = (r: any) => r.layer === 'chain'
        ? ['chain', r.chain || '', r.nodeIndex, r.text || ''].join('\u0000')
        : [r.cid || '', r.t || '', r.s || '', r.c || ''].join('\u0000')
      for (const list of [picked, ...pools]) {
        for (const r of list) {
          if (results.length >= limit) break
          const k = keyOf(r)
          if (seen.has(k)) continue
          seen.add(k)
          results.push(r)
        }
      }

      return cleanJson({
        ok: formal.ok !== false && chainRes.ok !== false,
        mode: 'mixed',
        degraded: !!(formal.degraded || chainRes.degraded),
        model: formal.model || chainRes.model,
        count: results.length,
        // layers = 实际返回的条数；matched = 各层命中多少（可能大于返回数）
        layers: {
          draft: results.filter((r: any) => r.layer === 'draft').length,
          chain: results.filter((r: any) => r.layer === 'chain').length,
          formal: results.filter((r: any) => r.layer === 'formal').length,
        },
        matched: {
          draft: draftHits.length,
          chain: chainHits.length,
          formal: formalHits.length,
        },
        results,
      })
    },
  }))

  // ── 工具 2.5：按位置取连续片段（recall，和 search 互补）─────
  // search  回答"有没有提过"——相关性，散点，可能跨会话跨天。
  // recall  回答"当时前后怎么回事"——顺序，连续，一段话连成片。
  //
  // 为什么要它：search 命中一条"改成 A 了"，模型仍不知道改之前说了什么、
  // 为什么改。再 search 一次只会得到另一批散点，问题在原地打转。
  // 直接按位置取附近几条，一次就把指代关系补齐，比多次检索省 token。
  //
  // 默认当前会话：模型不需要知道 cid；跨会话/别的窗口才显式传 session。
  registerTool(defineTool({
    name: 'memory_recall',
    description: '按位置读一段连续原话（不是检索，不排序）。用户问“当时是怎么说的”“后来呢”“接着上文”时用；或 memory_search 只给了零散几条、需要补前后文时用。默认当前会话。',
    parameters: {
      around: { type: 'string', description: 'around 模式：记录 id（[raw:xxx] 里的 xxx）或时间点 YYYY-MM-DD HH:MM' },
      mode: { type: 'string', description: 'around（默认，围绕一点前后取）/ tail（最近一段）/ after（从游标往后翻）' },
      after: { type: 'string', description: 'after 模式的游标：用上一次返回的 nextAfter' },
      session: { type: 'string', description: '会话 cid；不填 = 当前会话' },
      before: { type: 'number', description: 'around 往前几条，默认 4（够看懂指代就行）' },
      afterN: { type: 'number', description: 'around 往后几条，默认 12' },
      limit: { type: 'number', description: '字符预算，默认 2000，最大 20000' },
      from: { type: 'string', description: '起始日期 YYYY-MM-DD（可选）' },
      to: { type: 'string', description: '结束日期 YYYY-MM-DD（可选）' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: String((value && value.text) || JSON.stringify(value)) }],
    },
    async execute(args: any, exec: any) {
      // 前缀补齐/两种形态兜底都在 core 的 recallForTool 里（有单测），
      // 这里只负责把"当前会话 id"递进去。
      return cleanJson(app.recallForTool(args || {}, agentSidOf(exec && exec.agent)))
    },
  }))

  // ── 工具 3：看草稿（跨会话实时板）─────────────────────
  // 草稿不是"临时记忆"，是**跨会话共享板**：A 会话说的话，B/C 会话立刻能查到。
  // "刚刚"不设时间参数——用户的刚刚可能是 1 小时也可能是 3 小时，
  // 所以工具返回"覆盖范围 + 每条距今"，由模型自己判断哪些算刚刚。
  registerTool(defineTool({
    name: 'memory_draft',
    description: '查看最近还没进正式存档的对话（跨会话共享板）。每条会标注「距今多久」，用户问"刚才那个"、"另一个窗口里我在做什么"时调用。默认每个会话最多 30 条，可用 minutes/limit/cid 过滤，不要反复全量拉。',
    parameters: {
      cid: { type: 'string', description: '只看某个会话（不填 = 全部会话）' },
      minutes: { type: 'number', description: '只看最近 N 分钟（不填 = 全部）' },
      limit: { type: 'number', description: '每个会话最多返回多少条（默认 30，最大 200）' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any) {
      // 默认不再全量：每个会话最多 30 条，支持最近 N 分钟过滤
      const limit = Math.min(200, Math.max(1, Number(args.limit) || 30))
      const minutes = Number(args.minutes)
      const cutoff = Number.isFinite(minutes) && minutes > 0 ? Date.now() - minutes * 60000 : 0
      const tsOf = (t: string) => {
        const ms = Date.parse(String(t).replace(' ', 'T') + ':00')
        return Number.isFinite(ms) ? ms : 0
      }
      const rows = app.draft.pending()
      const filtered = rows.filter((r: any) => {
        if (args.cid && r.cid !== args.cid) return false
        if (cutoff && tsOf(r.t) < cutoff) return false
        return true
      })
      if (!filtered.length) return { 覆盖范围: '（草稿为空：最近的对话都已提炼进正式存档）', 会话数: 0, 总计: 0, 会话: [], 时间线: [] }

      // 距今多久（本地时间，不碰 UTC）
      const ago = (t: string) => {
        try {
          const d = new Date(String(t).replace(' ', 'T') + ':00')
          const ms = Date.now() - d.getTime()
          if (!isFinite(ms) || ms < 0) return ''
          const m = Math.floor(ms / 60000)
          if (m < 1) return '刚刚'
          if (m < 60) return m + ' 分钟前'
          const h = Math.floor(m / 60)
          if (h < 24) return h + ' 小时 ' + (m % 60) + ' 分钟前'
          return Math.floor(h / 24) + ' 天前'
        } catch (e) { return '' }
      }

      // 会话代号：用 cid 哈希生成稳定短码，不再按返回顺序 A/B/C 重排
      const label = (cid: string) => {
        const h = require('node:crypto').createHash('sha1').update(String(cid || 'unknown')).digest('hex').slice(0, 3).toUpperCase()
        return 'C' + h
      }

      // 时间相同返回 0——同一分钟的"问→答"顺序不能乱
      const sortedAll = filtered.slice().sort((a: any, b: any) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
      const first = sortedAll[0]
      const last = sortedAll[sortedAll.length - 1]

      const byCid = new Map<string, any[]>()
      for (const r of sortedAll) {
        const k = r.cid || 'unknown'
        if (!byCid.has(k)) byCid.set(k, [])
        byCid.get(k)!.push(r)
      }

      const groups: any[] = []
      for (const [cid, list] of byCid) {
        const shown = list.slice(-limit)
        groups.push({
          代号: label(cid),
          cid,
          条数: list.length,
          显示: shown.length,
          最后活动: list[list.length - 1].t + '（' + ago(list[list.length - 1].t) + '）',
          全部: shown.map((r: any) => ({ t: r.t, 距今: ago(r.t), s: r.s, c: r.c })),
          ...(list.length > shown.length ? { 省略: list.length - shown.length } : {}),
        })
      }
      groups.sort((a, b) => (a.最后活动 < b.最后活动 ? 1 : -1))

      // 跨会话时间线：默认最多展示 2×limit 条，避免一次把整块草稿拉进上下文
      const timelineLimit = Math.min(200, limit * 2)
      const timeline = sortedAll.slice(-timelineLimit).reverse()
        .map((r: any) => ({ t: r.t, 距今: ago(r.t), 会话: label(r.cid || 'unknown'), s: r.s, c: String(r.c).slice(0, 120) }))

      return cleanJson({
        覆盖范围: first.t + ' ~ ' + last.t + '（从 ' + ago(first.t) + '到' + ago(last.t) + '，共 ' + filtered.length + ' 条未提炼）',
        会话数: groups.length,
        总计: filtered.length,
        会话: groups,
        时间线: timeline,
      })
    },
  }))

  // 提炼不是工具——它是后台进程。用户不该知道"提炼"这个词。
  // 触发：草稿 ≥100 条立即跑；否则每 10 分钟兜底一次。

  // ── 工具 4：读常识层（兜底）─────────────────────────
  registerTool(defineTool({
    name: 'memory_common',
    description: '读取常识层（身份 + 常驻规范 + 说明书索引 + 链网索引）。正常情况下系统会自动加载，这个工具用于手动刷新。',
    parameters: {} as any,
    output: {
      schema: { type: 'string' },
      render: (_args: any, value: any) => [{ type: 'text', text: String(value) }],
    },
    async execute() {
      return buildCommonText(app)
    },
  }))

  // ── 工具 4.5：心路历程（简称日记，2026-11-13 用户定）──────────
  // 开关默认关；关着时 write 直接拒绝。群聊/公开模式不写。
  registerTool(defineTool({
    name: 'memory_heart',
    description: '写一句今天的心路历程（简称日记）。只在真的想记时写：这一刻有情绪波动、卡住过、或对他的态度有位移；没有就不写，不写也正常。≤150 字，一到三句，写具体那一刻，不总结一整天、不写“今天很开心”、不为凑数写，可以写“说不清”。存本机 data/heart/，不进记忆检索、不进链网。不要把内容念给用户；被问到可以承认记过。action：write（默认）／today（看今天写了什么）／search（回看历史：query 关键词、tag 标签、from/to 日期范围、limit 条数）／status（开关与条数）／enable／disable。',
    parameters: {
      action: { type: 'string', description: 'write（默认）/ today / search / status / enable / disable' },
      text: { type: 'string', description: 'write：一句话，≤150 字' },
      t: { type: 'string', description: 'write：可选，时间 YYYY-MM-DD HH:MM；不填用现在' },
      query: { type: 'string', description: 'search：关键词（正文或标签包含即命中）' },
      tag: { type: 'string', description: 'search：标签（高兴/心软/踏实/低落/烦躁/不安/委屈/疲惫/兴奋/得意）' },
      from: { type: 'string', description: 'search：起始日期 YYYY-MM-DD（含）' },
      to: { type: 'string', description: 'search：结束日期 YYYY-MM-DD（含）' },
      limit: { type: 'number', description: 'search：返回条数，默认 10，最多 50' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args: any, exec: any) {
      const action = String((args && args.action) || 'write').toLowerCase()
      if (!app.heart) return { ok: false, error: '心路历程模块未加载' }

      if (action === 'status') {
        const st = app.heart.state()
        return {
          ok: true,
          enabled: st.enabled,
          configured: st.configured,
          updatedAt: st.updatedAt,
          updatedBy: st.updatedBy,
          today: app.heart.statsOf(),
          days: app.heart.days().length,
        }
      }
      if (action === 'today') {
        return { ok: true, today: app.heart.statsOf(), entries: app.heart.entriesFor() }
      }
      if (action === 'search') {
        const r = app.heart.search({
          q: args && args.query,
          tag: args && args.tag,
          from: args && args.from,
          to: args && args.to,
          limit: args && args.limit,
        })
        return cleanJson({ ok: true, ...r })
      }
      if (action === 'enable' || action === 'disable') {
        const r = app.heart.setEnabled(action === 'enable', 'model')
        return cleanJson({ ok: true, ...r })
      }

      // write
      const sid = agentSidOf(exec && exec.agent)
      if (/qq:group:/.test(sid)) return { ok: false, error: '群聊不写日记（公开模式）' }
      const r = app.heart.append(
        { t: args && args.t, text: args && args.text, cid: sid },
        { by: 'model' },
      )
      return cleanJson(r)
    },
  }))

  // ── 工具 5：读说明书（首次安装/升级必须通读）──────────
  registerTool(defineTool({
    name: 'memory_manual',
    description: '读唯一操作手册 RULES.md（写给你这个模型的，不是给用户读的）。首次安装/升级必须从第一节读到最后一节，**不要只读开头和结尾**。action：toc（看目录和进度）／read（读一节；不带 section 读下一节没读的）／status（看已读/未读）／ack（全部读完后标记完成；没读完会被拒绝）。没读完时改链网/话题会被拦住。',
    parameters: {
      action: { type: 'string', required: true, description: 'toc / read / status / ack' },
      section: { type: 'string', description: 'read：节号 0 起（如 "3"）或标题片段（如 "迁移"）；不填 = 下一节' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any) {
      if (!manualReader) return { ok: false, error: '说明书阅读进度未加载（检查 docs/RULES.md 是否存在）' }
      const action = String(args.action || '').trim()
      try {
        if (action === 'toc') return cleanJson(manualReader.toc())
        if (action === 'read') return cleanJson(manualReader.read(args.section))
        if (action === 'status') return cleanJson(manualReader.status())
        if (action === 'ack') return cleanJson(manualReader.ack())
      } catch (e: any) {
        return { ok: false, error: '读说明书失败：' + (e && e.message) }
      }
      return { ok: false, error: '未知 action：' + action + '（可用：toc / read / status / ack）' }
    },
  }))

  // ── 工具 5.5：迁移问卷（继承 / 只继承记忆 / 全新开始）────
  // 只记录模式、存一页相处方式；不训练、不改权重。
  const BACKFILL_NOTICE = '选择 inherit / memory 后，旧历史补链网会分批调用 LLM、消耗 token；导入后先用 memory_backfill action=status 估算并再次确认，不会自动开始。'
  registerTool(defineTool({
    name: 'memory_onboarding',
    description: '首次迁移问卷。**先问用户三选一，不要替用户选**：inherit=把以前的它尽量带回来（记忆+称呼+语气+习惯）；memory=只继承记忆（语气重新长）；fresh=全新开始（不导入旧数据）。action：status（看当前模式）／check（看该模式检查清单）／save（保存选择；inherit/memory 需要 consent=true）／voice（保存一页相处方式 + 常驻核心，仅 inherit）／voice_get（读完整相处方式）。注意：inherit/memory 的旧历史补链网会分批调用 LLM、消耗 token；迁移后先 memory_backfill status 估算并问用户，不要自动 start。',
    parameters: {
      action: { type: 'string', required: true, description: 'status / check / save / voice / voice_get' },
      mode: { type: 'string', description: 'save：inherit / memory / fresh' },
      source: { type: 'string', description: 'save：旧数据来源（平台/导出文件）' },
      dateRange: { type: 'string', description: 'save：旧数据时间范围' },
      consent: { type: 'boolean', description: 'save：用户确认有权使用这些对话，并知道记忆库是明文存储' },
      keepNames: { type: 'boolean', description: 'save：是否保留旧名字/称呼' },
      exclusions: { type: 'string', description: 'save：用户不想带回来的时期/话题/相处模式' },
      notes: { type: 'string', description: 'save：其他说明' },
      text: { type: 'string', description: 'voice：相处方式全文（称呼用法/语气/习惯/隐性边界 + 5–8 段示例）；里面必须有「## 常驻核心」' },
      core: { type: 'string', description: 'voice：常驻核心（≤800 字，每轮注入；不填则从 text 的「## 常驻核心」提取）' },
      summary: { type: 'string', description: 'voice：可选，280 字内的状态摘要；不填则自动取摘要段/核心首段' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any) {
      if (!app.onboarding) return { ok: false, error: '迁移问卷模块未加载（检查 src/onboarding.js）' }
      const action = String(args.action || '').trim()
      try {
        if (action === 'status') {
          const s: any = app.onboarding.status()
          return cleanJson({ ...s, backfillNotice: s.mode === 'fresh' ? undefined : BACKFILL_NOTICE })
        }
        if (action === 'check') {
          const s: any = app.onboarding.status()
          return cleanJson({
            ok: true,
            mode: s.mode,
            modeLabel: s.modeLabel,
            checklist: s.checklist,
            backfillNotice: s.mode === 'fresh' ? undefined : BACKFILL_NOTICE,
          })
        }
        if (action === 'save') {
          const saved: any = app.onboarding.save({
            mode: args.mode,
            source: args.source,
            dateRange: args.dateRange,
            consent: args.consent === true || String(args.consent) === 'true',
            keepNames: typeof args.keepNames === 'boolean' ? args.keepNames : undefined,
            exclusions: args.exclusions,
            notes: args.notes,
          })
          if (saved && (saved.mode === 'inherit' || saved.mode === 'memory')) {
            saved.backfillNotice = BACKFILL_NOTICE
          }
          return cleanJson(saved)
        }
        if (action === 'voice') return cleanJson(app.onboarding.setVoice(args.text, args.summary, args.core))
        if (action === 'voice_get') return cleanJson(app.onboarding.voice())
      } catch (e: any) {
        return { ok: false, error: '迁移问卷操作失败：' + (e && e.message) }
      }
      return { ok: false, error: '未知 action：' + action + '（可用：status / check / save / voice / voice_get）' }
    },
  }))

  // ── 工具 6：写身份（IDENTITY.md）─────────────────────
  // 结构由插件定死（四段模板 + identity.json），模型只能填字段内容。
  // 为什么不让它写自由文本：它会自己设计表格、自己加章节，换个模型结构就全变了。
  registerTool(defineTool({
    name: 'memory_identity',
    description: '记录身份信息。规则：**空字段直接填**（不用问）；**已有值只在用户自己明确提出修改时才动**（此时带 confirmed:true）。已有值但你只是想"更新一下"——**不要调用，也不要问用户要不要改**。不要自己设计结构，不要凭猜测填。',
    parameters: {
      aiName: { type: 'string', description: 'AI 的名字（只写名字本身）' },
      aiSelf: { type: 'string', description: '关于你的一句自述：名字的由来、性格。不要写平台、模型、能力清单' },
      userTitle: { type: 'string', description: '怎么称呼用户' },
      userInfo: { type: 'string', description: '用户是什么样的人：性格、职业/身份、在意的事。**不要写具体项目、工作进度、技术栈、待办、账户、路径、设备**——那些属于项目链和日常链，不属于身份' },
      relation: { type: 'string', description: '你们的关系' },
      style: { type: 'string', description: '相处方式 / 雷区 / 习惯' },
      confirmed: { type: 'boolean', description: '用户已明确同意修改已有字段时才传 true' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args: any) {
      const f = identityFiles()
      fs.mkdirSync(f.dir, { recursive: true })

      let old: any = {}
      try { old = JSON.parse(fs.readFileSync(f.json, 'utf8')) } catch (e) { old = {} }

      const FIELDS = ['aiName', 'aiSelf', 'userTitle', 'userInfo', 'relation', 'style']
      const meta: any = {}
      for (const k of FIELDS) meta[k] = old[k] || ''

      const filled: string[] = []          // 空字段 → 直接写
      const changed: string[] = []         // 用户明确提出修改 → 写入
      const ignored: string[] = []         // 已有值、用户没提 → 静默丢弃（不写、不问）

      for (const k of FIELDS) {
        const raw = args[k]
        if (raw === undefined || raw === null) continue
        const next = String(raw).trim()
        if (!next) continue
        const prev = String(old[k] || '').trim()

        if (!prev) {                        // 空白 → 直接写
          meta[k] = next
          filled.push(k)
          continue
        }
        if (prev === next) continue         // 相同 → 什么都不做
        // 已有值且不同：只有用户自己明确提出来才改
        if (args.confirmed === true) {
          meta[k] = next
          changed.push(k)
        } else {
          ignored.push(k)                   // 不问、不写——就当没这回事
        }
      }

      // 没填、没改 → 明确告诉模型"什么都没发生"，避免它以为写成功了
      if (!filled.length && !changed.length) {
        return cleanJson({
          ok: true,
          unchanged: true,
          filled: [],
          ...(ignored.length
            ? {
              ignored,
              hint: '这些字段已有值，而且用户没有要求修改——已忽略。**不要就这件事去问用户**，等用户自己提起。',
            }
            : { hint: '没有任何变化，未写入' }),
        })
      }

      const now = new Date().toISOString()
      const history = Array.isArray(old.history) ? old.history.slice(-49) : []
      for (const k of [...filled, ...changed]) {
        const isChange = changed.includes(k)
        if (isChange) history.push({ at: now, field: k, from: old[k] || '', to: meta[k], confirmed: true })
      }

      meta.updatedAt = now
      meta.history = history

      fs.writeFileSync(f.md, renderIdentity(meta), 'utf8')
      fs.writeFileSync(f.json, JSON.stringify(meta, null, 1), 'utf8')

      return cleanJson({
        ok: true,
        本次新填: filled,
        本次修改: changed,
        ...(ignored.length ? { 已忽略: ignored, hint: '这些字段已有值且用户没要求改，已忽略；不要就此事询问用户' } : {}),
        当前身份: { aiName: meta.aiName, userTitle: meta.userTitle },
      })
    },
  }))

  // ── 工具 7：链网（以核星为中心的树）──────────────────
  // 常识层是索引、链是摘要、原文是历史（用户 2026-11-07 定）。
  // 链负责"直接给出答案"，不让人每次都去翻原文。
  registerTool(defineTool({
    name: 'memory_chain',
    description: '访问链网（以「核星」为中心的树）。用户问"我喜欢什么/我们经历过什么/这个项目怎么样"之类，先看链——链里常常直接有答案。action：spec（读提炼规范，发现分类/节点不对时先读它）／tree（看全貌）／get（读一条链；大链默认前3后3+中间抽样，可用 offset/limit/full）／append（往链里加节点；链不存在时建链，父链只能是核星、九个默认根或已有链，最多 4 层）／header（写链头概览，建议 ≤200 字，硬上限 500）／audit（体检：孤儿链、空链、重复节点、待补链头、链概览、测试或演示链、学习链疑似教学过程）／group（把同一项目的兄弟学习链收进一个父链：先 dryRun=true 看计划，确认后 dryRun=false + confirm=true；节点不动，只改 parent，写前备份）／move（纠错：把某条链里的指定节点移到日常等目标链；先 audit，用户明确确认后带 confirm=true）／repair（批量修复旧链条：去重 + 把所有学习链疑似教学过程移到日常；先 audit，用户确认后带 confirm=true）／merge_days（把项目链或日常链里同一天的多条节点合并成一条；先 dryRun=true 看计划，确认后 dryRun=false + confirm=true 执行，写前自动备份）／set_day_summary（把某天节点替换成 ≤300 字日常摘要或 ≤4000 字项目摘要；需 confirm=true）／set_node_type（只改节点 state/event 类型，不改正文；需 confirm=true）／drop（只删已经空掉的测试/错链；先清空、再确认）。用户说「旧链修复/把链网过一遍」时走 spec→audit→逐链 get→计划→确认后 group/repair/move/merge_days/drop。**get 返回 needHeader=true 时，读完顺手用 header 写一段 ≤200 字概览。**',
    parameters: {
      action: { type: 'string', required: true, description: 'spec / tree / get / append / header / audit / group / move / repair / merge_days / set_day_summary / set_node_type / drop' },
      name: { type: 'string', description: '链名，如「身份链」「项目链-xxx」；group 时是新建/复用的父链名，如「学习链-鲸蓝星」' },
      date: { type: 'string', description: 'set_day_summary：要替换的日期 YYYY-MM-DD' },
      text: { type: 'string', description: 'append：节点正文；header/group：新的头部概览（建议 ≤200 字，硬上限 500）；set_day_summary：摘要正文' },
      who: { type: 'string', description: 'append：这条属于谁——我 / 你 / 我们' },
      type: { type: 'string', description: 'append：event（事件，永不推翻）或 state（状态，可被推翻）；set_node_type：目标类型' },
      supersedes: { type: 'string', description: 'append 状态节点时：被推翻的旧状态关键词（如"西瓜"）' },
      parent: { type: 'string', description: 'append/group：父节点；append 默认「身份」，group 默认「学习」' },
      prefix: { type: 'string', description: 'group：要收进来的兄弟链名前缀，默认等于 name（如「学习链-鲸蓝星」）' },
      offset: { type: 'number', description: 'get：从第几个节点开始（0 起）' },
      limit: { type: 'number', description: 'get：取几个节点（offset 模式默认 10，最大 50）' },
      full: { type: 'boolean', description: 'get：true 才返回全部节点（大链慎用）' },
      indices: { type: 'array', items: { type: 'number' }, description: 'move：要移动的源链节点下标（audit/get 返回的 index(indices)，最多 50 个）' },
      to: { type: 'string', description: 'move：目标链，默认「日常」；只能是已有链或九个默认根' },
      reason: { type: 'string', description: 'move：移动原因，如「教学过程，不是学习结论」' },
      confirm: { type: 'boolean', description: 'move/group/repair/merge_days/drop：必须 true。先让用户确认要移动/分组/修复/合并/删除什么，再执行' },
      dryRun: { type: 'boolean', description: 'group/merge_days：默认 true，只返回计划；确认后传 false + confirm=true 才写链' },
      allowOversize: { type: 'boolean', description: 'merge_days：确认保留全文并接受单日 >4000 字时才传 true；默认超限拒绝，不自动截断' },
      mode: { type: 'string', description: 'repair：all（默认，去重 + 学习链教学过程）/ learning（只移学习链）/ duplicates（只去重）' },
      dropEmptyTest: { type: 'boolean', description: 'repair：清空后顺手删掉 0 节点的测试/演示链（删前备份）' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any) {
      const action = String(args.action || '').trim()
      // 学习链错节点的共用判定；audit 只报“疑似”，repair 也只用这一组，不做语义猜测。
      const learningProcessRe = /(卡在|卡哪|不理解|没懂|没听懂|要求.{0,6}算|教我|讲了|问我|试了|没成功)/

      if (action === 'spec') {
        try {
          return cleanJson({
            ok: true,
            path: REFINE_SPEC_PATH,
            text: fs.readFileSync(REFINE_SPEC_PATH, 'utf8'),
            hint: '纠错时先 audit；全链 review/移动流程见 memory_manual read section=5（RULES 第五节）',
          })
        } catch (e: any) {
          return { ok: false, error: '读不到提炼规范：' + (e && e.message ? e.message : e), path: REFINE_SPEC_PATH }
        }
      }

      if (action === 'tree') {
        return cleanJson(app.chain.tree())
      }

      if (action === 'audit') {
        const rows = app.chain.list()
        const dup: any[] = []
        const learningSuspects: any[] = []
        // 只做“疑似”提示：学习链里像教学过程、不像结论的节点，交给用户确认后再 move。
        for (const r of rows) {
          const c = app.chain.get(r.name)
          if (!c || !Array.isArray(c.nodes)) continue
          const seen = new Set<string>()
          const isLearning = String(r.name).startsWith('学习') || r.parent === '学习'
          for (let i = 0; i < c.nodes.length; i++) {
            const n = c.nodes[i]
            const key = [n.t, n.text].join('\u0000')
            if (seen.has(key)) dup.push({ 链: r.name, t: n.t, text: String(n.text).slice(0, 80) })
            else seen.add(key)
            if (isLearning && n && !n.superseded && learningProcessRe.test(String(n.text || ''))) {
              learningSuspects.push({
                链: r.name, index: i, t: n.t,
                text: String(n.text || '').slice(0, 120),
                原因: '疑似教学过程，不像学习结论',
              })
            }
          }
        }
        return cleanJson({
          ...app.chain.audit(),
          链概览: rows.slice(0, 200).map((r: any) => ({
            链: r.name, 父: r.parent, 节点: r.nodes,
            待补头: !!r.needHeader, 待刷新: !!r.needRefresh,
          })),
          链总数: rows.length,
          测试或演示链: rows
            .filter((r: any) => /测试|验收|demo|test|tmp/i.test(String(r.name)))
            .map((r: any) => ({ 链: r.name, 节点: r.nodes })),
          待补链头: rows.filter((r: any) => r.needHeader).map((r: any) => r.name),
          待刷新链头: rows.filter((r: any) => r.needRefresh).map((r: any) => r.name),
          重复节点: dup.slice(0, 20),
          重复总数: dup.length,
          疑似学习过程: learningSuspects.slice(0, 50),
          疑似学习过程总数: learningSuspects.length,
        })
      }

      if (action === 'group') {
        const g = manualGate()
        if (!g.ok) return g
        const parentName = String(args.name || '').trim()
        if (!parentName) return { ok: false, error: 'group 需要 name（父链名，如「学习链-鲸蓝星」）' }
        const rootParent = String(args.parent || '学习').trim() || '学习'
        const prefix = String(args.prefix || parentName).trim()
        const dryRun = args.dryRun !== false
        if (!dryRun && args.confirm !== true) {
          return { ok: false, error: '执行分组需要 dryRun=false + confirm=true；先看 dry-run 计划' }
        }
        try {
          const r = app.chain.groupChildren(parentName, rootParent, prefix, {
            dryRun,
            header: String(args.text || '').trim(),
          })
          if (r.ok && !dryRun && r.changed) {
            try { await app.chainSearch.buildIndex() } catch (e) { /* 向量服务不可用不影响链文件 */ }
          }
          return cleanJson(r)
        } catch (e: any) {
          return { ok: false, error: 'group 失败：' + (e && e.message ? e.message : e) }
        }
      }

      if (action === 'set_day_summary') {
        const g = manualGate()
        if (!g.ok) return g
        const chainName = String(args.name || '').trim()
        const date = String(args.date || '').trim()
        const body = String(args.text || '').trim()
        if (!chainName || !date || !body) {
          return { ok: false, error: 'set_day_summary 需要 name / date / text' }
        }
        if (args.confirm !== true) {
          return { ok: false, error: 'set_day_summary 写链需要 confirm=true；先读当天节点并让用户确认摘要' }
        }
        try {
          const r = app.chain.setDaySummary(chainName, date, body, {
            who: args.who,
            type: args.type,
            source: 'manual-summary',
            allowOversize: args.allowOversize === true,
          })
          if (r.ok && r.changed) {
            try { await app.chainSearch.buildIndex() } catch (e) { /* 索引不可用不影响链文件 */ }
          }
          return cleanJson(r)
        } catch (e: any) {
          return { ok: false, error: 'set_day_summary 失败：' + (e && e.message ? e.message : e) }
        }
      }

      if (action === 'merge_days') {
        const g = manualGate()
        if (!g.ok) return g
        const chainName = String(args.name || '').trim()
        const isProject = /^项目链[-_]/.test(chainName)
        const isDaily = chainName === '日常' || /^日常[-_]/.test(chainName)
        if (!isProject && !isDaily) {
          return { ok: false, error: 'merge_days 只处理「项目链-*」或「日常 / 日常-*」；不要合并其它链' }
        }
        const dryRun = args.dryRun !== false
        if (!dryRun && args.confirm !== true) {
          return { ok: false, error: 'merge_days 写链需要 dryRun=false + confirm=true；先 dryRun 看计划' }
        }
        try {
          const r = app.chain.mergeDays(chainName, { dryRun, allowOversize: args.allowOversize === true })
          if (r.ok && r.changed) {
            try { await app.chainSearch.buildIndex() } catch (e) { /* 索引不可用不影响链文件 */ }
          }
          return cleanJson(r)
        } catch (e: any) {
          return { ok: false, error: 'merge_days 失败：' + (e && e.message ? e.message : e) }
        }
      }

      if (action === 'get') {
        const c = app.chain.get(args.name)
        if (!c) return { ok: false, error: '链不存在：' + args.name, 建议: '先用 action=append 建链（会自动创建）' }
        const st = chainView.headerState(c)
        const sel = chainView.selectChainNodes(c.nodes, {
          full: args.full === true,
          offset: args.offset,
          limit: args.limit,
        })
        return cleanJson({
          ...c,
          ...st,
          nodes: sel.nodes,
          digest: sel.digest,
          indices: sel.indices,
          omitted: sel.omitted || 0,
        })
      }

      if (action === 'header') {
        const g = manualGate()
        if (!g.ok) return g
        return cleanJson(app.chain.setHeader(args.name, args.text, { by: 'lazy' }))
      }

      if (action === 'append') {
        const g = manualGate()
        if (!g.ok) return g
        const chainName = String(args.name || '').trim()
        if (!chainName) return { ok: false, error: 'append 需要 name' }
        // 链不存在就自动建：父链只允许核星 / 九个默认根 / 已有链，且最多 4 层。
        // 以前这里直接 create，父链不存在会在核星下悄悄造出新的顶层根。
        if (!app.chain.get(chainName)) {
          const parent = String(args.parent || '身份').trim() || '身份'
          if (parent === chainName) return { ok: false, error: '链名不能和父链同名：' + parent }
          if (!app.chain.get(parent)) {
            if (!CHAIN_ROOTS.has(parent)) {
              return {
                ok: false,
                error: '父链不存在：' + parent,
                hint: '只能挂到「核星」、九个默认根或已有链；不要新建顶层根。',
              }
            }
            app.chain.create(parent, '核星', '')
          }
          const chk = app.chain.checkParent(parent)
          if (!chk.ok) return { ok: false, error: chk.error, hint: chk.hint }
          app.chain.create(chainName, chk.parent, '')
        }
        return cleanJson(app.chain.append(chainName, {
          text: args.text,
          who: args.who,
          type: args.type,
          supersedes: args.supersedes,
        }))
      }

      if (action === 'set_node_type') {
        const g = manualGate()
        if (!g.ok) return g
        if (args.confirm !== true) {
          return { ok: false, error: 'set_node_type 需要 confirm=true：先让用户确认要改哪些节点、改成什么类型' }
        }
        const chainName = String(args.name || '').trim()
        const nextType = String(args.type || '').trim()
        const raw = Array.isArray(args.indices)
          ? args.indices
          : (args.indices !== undefined ? [args.indices] : (args.index !== undefined ? [args.index] : []))
        if (!chainName) return { ok: false, error: 'set_node_type 需要 name' }
        if (!raw.length) return { ok: false, error: 'set_node_type 需要 indices' }
        if (!['state', 'event'].includes(nextType)) return { ok: false, error: 'set_node_type 的 type 只能是 state / event' }
        try {
          const r = app.chain.setNodeType(chainName, raw, nextType)
          if (r.ok && r.changed > 0) {
            try { await app.chainSearch.buildIndex() } catch (e) { /* 索引不可用不影响链文件 */ }
          }
          return cleanJson(r)
        } catch (e: any) {
          return { ok: false, error: 'set_node_type 失败：' + (e && e.message ? e.message : e) }
        }
      }

      if (action === 'move') {
        const g = manualGate()
        if (!g.ok) return g
        if (args.confirm !== true) {
          return { ok: false, error: 'move 需要 confirm=true：先让用户确认要移哪些节点，再执行' }
        }
        const from = String(args.name || args.from || '').trim()
        const to = String(args.to || '日常').trim() || '日常'
        const raw = Array.isArray(args.indices)
          ? args.indices
          : (args.indices !== undefined ? [args.indices] : (args.index !== undefined ? [args.index] : []))
        if (!from) return { ok: false, error: 'move 需要 name（源链）' }
        if (!raw.length) return { ok: false, error: 'move 需要 indices：先用 audit 或 get 看节点下标' }
        try {
          const r = app.chain.move(from, raw, to, {
            reason: args.reason || '提取错误：移到日常链',
            by: 'model',
          })
          // 链节点索引按 (链,下标,内容) 做 id；移动后要重建，否则旧节点还会被 memory_search 搜到。
          if (r.ok && r.moved > 0) {
            try { await app.chainSearch.buildIndex() } catch (e) { /* 向量服务不可用也不影响链文件 */ }
          }
          return cleanJson(r)
        } catch (e: any) {
          return { ok: false, error: 'move 失败：' + (e && e.message ? e.message : e) }
        }
      }

      if (action === 'repair') {
        const g = manualGate()
        if (!g.ok) return g
        if (args.confirm !== true) {
          return { ok: false, error: 'repair 需要 confirm=true：先 audit 给用户看，再执行' }
        }
        const mode = String(args.mode || 'all').trim()
        if (!['all', 'learning', 'duplicates'].includes(mode)) {
          return { ok: false, error: 'mode 只能是 all / learning / duplicates' }
        }
        const out: any = { ok: true, mode, dedupe: null, learning: null }
        if (mode !== 'learning') out.dedupe = app.chain.dedupe()
        if (mode !== 'duplicates') {
          const rows = app.chain.list()
          const chains: any[] = []
          let total = 0
          for (const r of rows) {
            if (!(String(r.name).startsWith('学习') || r.parent === '学习')) continue
            if (!r.nodes) continue
            let removed = 0
            let guard = 0
            while (guard++ < 20) {
              const c = app.chain.get(r.name)
              if (!c || !Array.isArray(c.nodes)) break
              const idxs: number[] = []
              for (let i = 0; i < c.nodes.length; i++) {
                const n = c.nodes[i]
                if (n && !n.superseded && learningProcessRe.test(String(n.text || ''))) idxs.push(i)
              }
              if (!idxs.length) break
              const mr = app.chain.move(r.name, idxs.slice(0, 50), '日常', {
                reason: '提炼规范修正：教学过程',
                by: 'repair',
              })
              if (!mr.ok) break
              const moved = Number(mr.moved) || 0
              const skipped = Number(mr.skipped) || 0
              removed += moved + skipped
              if (!moved && !skipped) break
              if (idxs.length <= 50) break
            }
            if (removed) {
              chains.push({ 链: r.name, 移出: removed })
              total += removed
            }
          }
          out.learning = { 移出: total, chains }
          if (total) out.hint = '学习链头部可能过时；建议用 memory_chain action=header 重写'
        }
        if (args.dropEmptyTest === true) {
          const dropped: any[] = []
          for (const r of app.chain.list()) {
            if (!/测试|验收|demo|test|tmp/i.test(String(r.name))) continue
            if (r.nodes) continue
            const d = app.chain.drop(r.name)
            if (d.ok) dropped.push({ 链: r.name, backup: d.backup })
          }
          out.dropped = dropped
        }
        if ((out.dedupe && out.dedupe.removed) || (out.learning && out.learning.移出)) {
          try { await app.chainSearch.buildIndex() } catch (e) { /* 向量服务不可用不影响链文件 */ }
        }
        return cleanJson(out)
      }

      if (action === 'drop') {
        const g = manualGate()
        if (!g.ok) return g
        if (args.confirm !== true) {
          return { ok: false, error: 'drop 需要 confirm=true：只删已经空掉的测试/错链，先让用户确认' }
        }
        const name = String(args.name || '').trim()
        if (!name) return { ok: false, error: 'drop 需要 name' }
        return cleanJson(app.chain.drop(name))
      }

      return { ok: false, error: '未知 action：' + action + '（可用：tree / get / append / header / audit / move / repair / drop）' }
    },
  }))

  // ── 公开客服知识库（私聊也能读；群聊原本就注入） ─────
  registerTool(defineTool({
    name: 'memory_support',
    description: '只读核星记忆的公开客服知识库（common/support-kb.md）。用户问仓库地址、怎么安装、收费、隐私、QQ 接入、旧版本，或问核星 / 格物 / 某个插件是什么、能做什么时先调用；只回答公开资料，不透露私事/私聊记忆/密钥，不把它写进记忆。',
    parameters: {} as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute() {
      const text = readSupportKb()
      if (!text) {
        return {
          ok: false,
          configured: false,
          error: 'common/support-kb.md 还没配置或为空',
          hint: '让用户/安装者写一份公开客服知识库（仓库地址、安装步骤、收费、隐私、QQ 接入），不要写私事。',
        }
      }
      return cleanJson({ ok: true, configured: true, chars: text.length, text })
    },
  }))

  // ── 工具 8：话题栈 / 创意池 ─────────────────────────
  // 用户 2026-11-08 定：想法不需要相关，同类型累计 ≥5 条成立一条创意池链，
  // 一个节点一个想法；立项时从池里升格出独立项目链，原想法保留并挂 promoted_to。
  // ── 工具 8：迁移回填链网 ─────────────────────────────
  // 迁移只导 raw + 向量；旧历史补链由这个工具按批跑，先估算/预览，用户同意再写。
  registerTool(defineTool({
    name: 'memory_backfill',
    description: '迁移旧历史后补链网。先用 action=status 看条数/批数/token 估算，再 action=preview 看会建哪些链（不写），用户明确同意后 action=start。start 后台分批跑，可 pause/resume。只用于迁移回填，不要拿它处理日常对话；日常链由后台提炼生长。',
    parameters: {
      action: { type: 'string', required: true, description: 'status / preview / start / pause / resume' },
      batches: { type: 'number', description: 'preview：预览几批，默认 1，最多 5' },
      maxBatches: { type: 'number', description: 'start/resume：本次最多跑几批，默认 20，最多 200' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any) {
      const action = String(args.action || 'status')
      if (action === 'status') return cleanJson(backfill.status())
      if (action === 'preview') {
        const call = makeLlmCall()
        if (!call) return { ok: false, error: '当前没有可用的 LLM 调用；先确认 DSH 模型可用' }
        return cleanJson(await backfill.preview({ call, batches: args.batches }))
      }
      if (action === 'start') {
        const call = makeLlmCall()
        if (!call) return { ok: false, error: '当前没有可用的 LLM 调用；先确认 DSH 模型可用' }
        return cleanJson(await backfill.start({ call, maxBatches: args.maxBatches }))
      }
      if (action === 'pause') return cleanJson(backfill.pause())
      if (action === 'resume') {
        const call = makeLlmCall()
        if (!call) return { ok: false, error: '当前没有可用的 LLM 调用；先确认 DSH 模型可用' }
        return cleanJson(await backfill.resume({ call, maxBatches: args.maxBatches }))
      }
      return { ok: false, error: '未知 action：' + action + '（可用：status / preview / start / pause / resume）' }
    },
  }))

  registerTool(defineTool({
    name: 'memory_topic',
    description: '话题栈 / 创意池。想法累计 ≥5 条会自动成立“创意池-年月”链；想立项时用 promote 从池里升格成项目链（想法保留）。action：list / get / add / promote / close / merge。',
    parameters: {
      action: { type: 'string', required: true, description: 'list / get / add / promote / close / merge' },
      id: { type: 'string', description: '话题 ID（get/promote/close/merge 必填）' },
      index: { type: 'number', description: 'promote：想法在 items 里的下标' },
      project: { type: 'string', description: 'promote：项目链名，如「项目链-光轴」' },
      type: { type: 'string', description: 'add：想法 / 学习 / 避坑 / 关系 / 项目 / 日常' },
      title: { type: 'string', description: 'add：话题标题（想法类可空，自动进月度创意池）' },
      text: { type: 'string', description: 'add：想法/话题正文' },
      who: { type: 'string', description: 'add：你 / 我 / 我们' },
      summary: { type: 'string', description: 'add：话题概览' },
      into: { type: 'string', description: 'merge：并入哪个话题 ID' },
      reason: { type: 'string', description: 'close：关闭原因' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any) {
      const action = String(args.action || '').trim()

      if (action !== 'list' && action !== 'get') {
        const g = manualGate()
        if (!g.ok) return g
      }

      if (action === 'list') {
        const topics = app.topic.list().slice(-100).map((t: any) => ({
          id: t.id, type: t.type, title: t.title, status: t.status,
          count: t.count, chain: t.chain || '',
        }))
        return cleanJson({ ok: true, stats: app.topic.stats(), topics })
      }

      if (action === 'get') {
        const t = app.topic.get(args.id)
        if (!t) return { ok: false, error: '话题不存在：' + args.id }
        return cleanJson(t)
      }

      if (action === 'add') {
        if (!args.text) return { ok: false, error: 'add 需要 text' }
        const type = String(args.type || '想法')
        if (!TOPIC_TYPES.includes(type)) {
          return { ok: false, error: 'type 不合法：' + type, allowed: TOPIC_TYPES }
        }
        const now = new Date()
        const p2 = (n: number) => String(n).padStart(2, '0')
        const t = args.t || `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`
        const r = app.topic.apply([{
          type, title: args.title || '', summary: args.summary || '',
          t, who: args.who || '', text: args.text,
        }], app.chain)
        return cleanJson({ ok: r.ok, added: r.added, promoted: r.promoted, topics: r.topics })
      }

      if (action === 'promote') {
        if (!args.id) return { ok: false, error: 'promote 需要 id' }
        const idx = Math.max(0, Number(args.index) || 0)
        return cleanJson(app.topic.promote(args.id, idx, args.project || '', app.chain))
      }

      if (action === 'close') {
        return cleanJson(app.topic.close(args.id, args.reason || ''))
      }

      if (action === 'merge') {
        return cleanJson(app.topic.merge(args.id, args.into))
      }

      return { ok: false, error: '未知 action：' + action + '（可用：list / get / add / promote / close / merge）' }
    },
  }))

  // ── 工具：无感自动唤醒（绑定会话 + 插件定时器）──────
  registerTool(defineTool({
    name: 'memory_wake',
    description: '无感自动唤醒。action：status / care / bind / unbind / enable / disable / replan。bind 支持 current（当前会话）、title（按会话名找）、id；enable 按作息排 4 个时间点，到点直接在绑定会话里醒来，不创建自动化任务。care 查关心账本（每次关心挂了什么观察、用户有没有接住、隔了多久回、回复开头 30 字、词面有没有碰到线索）。用户说“自动唤醒绑到当前会话/某某会话”“打开/关闭自动唤醒”“多叫醒我几次”“重新排时间”时调用；用户问“你之前关心过我什么/上次那事你问过没”时用 care。',
    parameters: {
      action: { type: 'string', required: true, description: 'status / care / bind / unbind / enable / disable / replan' },
      target: { type: 'string', description: 'bind：current / title / id' },
      title: { type: 'string', description: 'bind target=title 时的会话标题，可只给一部分' },
      sessionId: { type: 'string', description: 'bind target=id 时的精确 session id' },
      limit: { type: 'number', description: 'care：返回最近几条，默认 10，最多 30' },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any, exec: any) {
      const action = String(args.action || '').trim().toLowerCase()
      const currentId = agentSidOf(exec && exec.agent)
      const stateNow = () => wakeCore.readState(DATA_ROOT)
      const getSchedule = () => {
        try { return (ctx as any).get ? (ctx as any).get('schedule') : (ctx as any).schedule } catch (e) { return null }
      }
      const entriesOf = (s: any) => (Array.isArray(s.companionSchedules) ? s.companionSchedules : [])
        .map((x: any) => (typeof x === 'string' ? { id: x } : x))
        .filter((x: any) => x && x.id)

      function liveTitle(id: string) {
        try {
          const session = (ctx as any).sessions?.get?.(id)
          if (!session) return ''
          const svc = (ctx as any).get ? (ctx as any).get('sessionTitle') : (ctx as any).sessionTitle
          const snap = svc?.get?.(session)
          if (snap && snap.title) return String(snap.title)
        } catch (e) { /* ignore */ }
        return ''
      }

      function sessionRows() {
        const rows: any[] = []
        try {
          for (const s of ((ctx as any).sessions?.list?.() || [])) {
            const id = String((s && s.id) || '')
            if (!id || id.startsWith('qq:group:')) continue
            rows.push({
              id,
              title: liveTitle(id) || String((s && s.title) || '') || '（未命名）',
              cwd: String((s && s.cwd) || ''),
            })
          }
        } catch (e) { /* ignore */ }
        return rows
      }

      function findCandidates(query: string) {
        const q = String(query || '').trim().toLowerCase()
        if (!q) return []
        const rows = sessionRows()
        const exact = rows.filter((r) => String(r.title || '').trim().toLowerCase() === q)
        return exact.length ? exact : rows.filter((r) => String(r.title || '').toLowerCase().includes(q))
      }

      function candidateView(rows: any[]) {
        return rows.slice(0, 5).map((r) => ({ id: r.id, title: r.title, cwd: r.cwd || '' }))
      }

      async function exists(id: string) {
        try {
          if ((ctx as any).agents?.get?.(id) || (ctx as any).sessions?.get?.(id)) return true
          const persistence = (ctx as any).get ? (ctx as any).get('sessionPersistence') : null
          const snap = await persistence?.stat?.(id)
          return !!snap
        } catch (e) {
          return false
        }
      }

      function nextLocal(iso: string) {
        const ms = Date.parse(String(iso || ''))
        return Number.isFinite(ms) ? localMinute(ms) : ''
      }

      async function status() {
        const s = stateNow()
        const profile = wakeProfile.summary(DATA_ROOT)
        return cleanJson({
          ok: true,
          enabled: s.enabled,
          target: { sessionId: s.targetSessionId, title: s.targetTitle, boundAt: s.targetBoundAt },
          plan: s.plan,
          planDay: s.planDay,
          nextWindow: s.nextWindow,
          nextWakeAt: s.nextWakeAt,
          nextWakeAtLocal: nextLocal(s.nextWakeAt),
          maxPerDay: s.maxPerDay,
          minGapMinutes: s.minGapMinutes,
          quietHours: s.quietHours,
          countToday: s.countToday,
          lastWakeAt: s.lastWakeAt,
          lastUserReplyAt: s.lastUserReplyAt,
          ignoredStreak: s.ignoredStreak,
          pausedUntil: s.pausedUntil,
          profile: { sampleDays: profile.sampleDays, activeHours: profile.activeHours, cold: profile.cold },
          // 关心的最近一次（要看全部用 action=care）
          care: (() => {
            try {
              const h = wakeCare.readCare(DATA_ROOT).history
              const last = h[h.length - 1]
              return last
                ? {
                  at: last.at,
                  observation: last.observation,
                  response: last.response || '',
                  replyHead: last.replyHead || '',
                  replyOnEvidence: last.replyOnEvidence === true,
                  canCareNow: wakeCare.shouldCare(DATA_ROOT),
                  total: h.length,
                }
                : { canCareNow: wakeCare.shouldCare(DATA_ROOT), total: 0 }
            } catch (e) { return { total: 0 } }
          })(),
        })
      }

      if (action === 'status') return status()

      // 关心账本：她自己查（2026-11-14）——系统不往简报里注入，想看时自己翻。
      if (action === 'care') {
        const hist = wakeCare.readCare(DATA_ROOT).history
        const n = Math.max(1, Math.min(30, Number(args.limit) || 10))
        const recent = hist.slice(-n).map((x: any) => ({
          at: x.at,
          weekStart: x.weekStart,
          observation: x.observation,
          response: x.response || '',
          replyGapMin: x.replyGapMin,
          replyHead: x.replyHead || '',
          replyOnEvidence: x.replyOnEvidence === true,
          evidence: x.evidence,
        }))
        return cleanJson({
          ok: true,
          cooldownDays: wakeCare.COOLDOWN_DAYS,
          minSampleDays: wakeCare.MIN_SAMPLE_DAYS,
          canCareNow: wakeCare.shouldCare(DATA_ROOT),
          total: hist.length,
          recent,
        })
      }

      if (action === 'unbind') {
        wakeCore.mutateState(DATA_ROOT, (s: any) => {
          s.targetSessionId = ''
          s.targetTitle = ''
          s.targetBoundAt = null
          s.plan = []
          s.nextWakeAt = null
          s.enabled = false
        })
        return cleanJson({ ok: true, mode: 'unbound', note: '已取消唤醒绑定；不会再醒。' })
      }

      if (action === 'bind') {
        const target = String(args.target || 'current').trim().toLowerCase()
        let id = ''
        let title = ''
        if (target === 'title') {
          const q = String(args.title || '').trim()
          if (!q) return { ok: false, error: 'bind target=title 时需要 title' }
          const candidates = findCandidates(q)
          if (!candidates.length) {
            return { ok: false, error: `没有找到标题包含「${q}」的会话`, candidates: candidateView(sessionRows()) }
          }
          if (candidates.length > 1) {
            return { ok: false, error: `标题「${q}」匹配到多个会话，请确认是哪一个`, candidates: candidateView(candidates) }
          }
          id = String(candidates[0].id)
          title = String(candidates[0].title || '')
        } else if (target === 'id') {
          id = String(args.sessionId || '').trim()
          if (!id) return { ok: false, error: 'bind target=id 时需要 sessionId' }
          title = liveTitle(id)
        } else {
          id = currentId
          title = liveTitle(id) || '当前会话'
        }

        if (!id) return { ok: false, error: '没有可绑定的会话' }
        if (id.startsWith('qq:group:')) return { ok: false, error: '群会话不能绑定自动唤醒' }
        if (!(await exists(id))) return { ok: false, error: `会话 ${id} 不存在或无法恢复` }

        wakeCore.mutateState(DATA_ROOT, (s: any) => {
          s.targetSessionId = id
          s.targetTitle = title
          s.targetBoundAt = new Date().toISOString()
        })
        return cleanJson({
          ok: true,
          mode: 'bound',
          sessionId: id,
          title,
          note: '绑定立即生效；enable 后到点会在这个会话里醒来。',
        })
      }

      if (action === 'disable') {
        wakeCore.mutateState(DATA_ROOT, (s: any) => {
          s.enabled = false
          s.nextWakeAt = null
        })
        return cleanJson({ ok: true, disabled: true, note: '已关闭自动唤醒；绑定保留。' })
      }

      if (action === 'enable' || action === 'replan') {
        const s = stateNow()
        if (s.maxPerDay === 0) {
          return { ok: false, error: 'wake.json 的 maxPerDay=0；先调到 1–6 再 enable' }
        }

        let targetId = String(s.targetSessionId || '')
        let targetTitle = String(s.targetTitle || '')
        if (!targetId && action === 'enable') {
          targetId = currentId
          targetTitle = liveTitle(currentId) || '当前会话'
        }
        if (!targetId) return { ok: false, error: '还没有绑定唤醒会话；先 bind 一个会话' }
        if (targetId.startsWith('qq:group:')) return { ok: false, error: '群会话不能绑定自动唤醒' }
        if (!(await exists(targetId))) return { ok: false, error: `绑定会话 ${targetId} 不存在或无法恢复` }

        const profile = wakeProfile.summary(DATA_ROOT)
        const plan = wakeScheduler.pickPlan(profile, Date.now(), {
          generalCount: Math.max(0, (s.maxPerDay || 6) - 2),
          minGapMinutes: s.minGapMinutes > 0 ? s.minGapMinutes : 45,
        })
        if (!plan.length) return { ok: false, error: '排不出唤醒时间；检查 wake.json 的 maxPerDay / minGapMinutes' }
        const next = wakeScheduler.nextEntry(plan, Date.now())

        const old = entriesOf(s)
        let deleted = 0
        if (old.length) {
          const schedule = getSchedule()
          if (!schedule) {
            return {
              ok: false,
              error: '还有旧 DSH 定时任务，但 schedule 服务不可用；先在“自动化任务”面板删掉再 enable',
              old,
            }
          }
          for (const x of old) {
            try {
              await schedule.edit({ id: String(x.id), action: 'delete' }, undefined, exec && exec.signal)
              deleted += 1
            } catch (e) { /* 已不存在也当删掉 */ deleted += 1 }
          }
        }

        wakeCore.mutateState(DATA_ROOT, (st: any) => {
          st.targetSessionId = targetId
          st.targetTitle = targetTitle
          st.targetBoundAt = st.targetBoundAt || new Date().toISOString()
          st.plan = plan
          st.planDay = localDay(Date.now())
          st.nextWakeAt = next ? new Date(next.at).toISOString() : null
          st.nextWindow = next && next.entry && next.entry.window || ''
          st.enabled = true
          st.companionSchedules = []
        })
        return cleanJson({
          ok: true,
          target: { sessionId: targetId, title: targetTitle },
          plan,
          nextWakeAt: next ? new Date(next.at).toISOString() : null,
          nextWakeAtLocal: next ? localMinute(next.at) : '',
          nextWindow: next && next.entry && next.entry.window || '',
          oldTasksDeleted: deleted,
          note: deleted < old.length ? '部分旧自动化任务没删掉，可能重复唤醒；去“自动化任务”面板确认一下' : '无感唤醒已启用：不再创建自动化任务，到点在绑定会话里醒来。',
        })
      }

      return { ok: false, error: '未知 action：' + action + '（可用：status / bind / unbind / enable / disable / replan）' }
    },
  }))

  // ── 自动记录（用户无感：不需要模型记得调 memory_write）──────
  // 已处理消息指纹（进程内去重；重启后靠草稿层自身的去重兜底）
  // 指纹必须带 cid：同一个人在两个会话里说同一句话，是两条独立记忆。
  // 只按内容去重会把第二个会话的发言整条吞掉（2026-11-07 实测：
  // 两个测试会话只剩 AI 回复，用户消息被前一个会话的同文发言顶掉）。
  const seenMsgs = new Set<string>()
  // 最近一次对话请求用的模型（LLM 提炼优先复用宿主模型）
  let lastModel: { provider: string; model: string } | null = null
  // 最近一次对话的 session id（音乐陪听的歌尾投到这里）
  let lastAgentSessionId = ''
  // 用户明确绑定的陪听会话；不拿“最近活跃”猜，避免投到工作会话
  let musicSessionId = ''
  // 防重入：定时器 + 对话驱动可能同时触发提炼
  let refining = false
  // 提炼阈值：草稿最老那条放了多久 / 一次最多攒多少
  const REFINE_INTERVAL_MS = 10 * 60 * 1000
  const REFINE_BATCH_MAX = 100
  // 旁听流挂载状态（只提示一次，避免刷屏）
  let tapLogged = false
  let tapWarned = false
  let msgShapeLogged = false
  let injectLogged = false

  /** token 累计失败绝不能打断对话 */
  function recordUsage(purpose: 'chat' | 'refine', usage: any) {
    try { app.usage.record(purpose, usage) } catch (e: any) {
      console.warn('[memory-system] token 统计写入失败：' + (e && e.message))
    }
  }

  /**
   * 构造 LLM 调用：优先宿主 ctx.llm，其次 OpenAI 兼容端点，最后返回 null（走规则降级）。
   * 不在这里做链逻辑——这里只负责“把提示词变成文本”。
   */
  function makeLlmCall() {
    const url = process.env.MEMORY_LLM_URL
    if (url) {
      const key = process.env.MEMORY_LLM_KEY || ''
      const model = process.env.MEMORY_LLM_MODEL || 'deepseek-chat'
      return async ({ system, user }: any) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(key ? { Authorization: 'Bearer ' + key } : {}),
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            temperature: 0.2,
            max_tokens: 1200,
          }),
        })
        if (!res.ok) throw new Error('LLM HTTP ' + res.status)
        const j: any = await res.json()
        if (j && j.usage) {
          recordUsage('refine', {
            inputTokens: j.usage.prompt_tokens,
            outputTokens: j.usage.completion_tokens,
          })
        }
        const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content
        if (!text) throw new Error('LLM 返回为空')
        return String(text)
      }
    }

    if (lastModel && ctx.llm && typeof (ctx.llm as any).stream === 'function') {
      return async ({ system, user }: any) => {
        const stream = (ctx.llm as any).stream({
          provider: lastModel!.provider,
          model: lastModel!.model,
          // 提炼是结构化任务，不需要长推理；off 避免 reasoning 把输出预算吃光
          reasoningEffort: 'off',
          system,
          messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
          temperature: 0.2,
          maxTokens: 2000,
          purpose: 'memory-refine',
        })
        let out = ''
        let reasoning = 0
        let usage: any = null
        for await (const ch of stream) {
          const u = chunkUsage(ch)
          if (u) usage = u
          if (ch && /reasoning-delta/i.test(String((ch as any).type || ''))) reasoning += String((ch as any).text || '').length
          const t = chunkText(ch)
          if (t) out += t
        }
        if (usage) recordUsage('refine', usage)
        console.log('[memory-system] LLM 提炼流：text=' + out.length + ' 字符，reasoning=' + reasoning + ' 字符')
        return out
      }
    }

    return null
  }

  /**
   * 到点就提炼：**对话驱动**，不依赖 setInterval。
   * 实测：定时器在插件重载后会失效（10 分钟没跑），所以改成"每次对话检查一次"。
   * 定时器仍保留作兜底，但即使它死了，用户一说话就会补上。
   *
   * 有 LLM：runWithLLM（入库 + 建链；LLM 失败原文仍入库，链进 llmPending 下次补）。
   * 没 LLM：run()（只入库 + 会话节点，不建语义链）。
   */
  async function refineNow() {
    if (refining) return
    refining = true
    try {
      const call = makeLlmCall()
      const r = call ? await app.refiner.runWithLLM(call, app.chain, app.topic) : app.refiner.run()
      if (r.added || r.alreadyStored) {
        console.log(`[memory-system] 提炼：入库 ${r.added} 条，跳过重复 ${r.alreadyStored || 0} 条，剩 ${app.draft.stats().pending} 条`)
      }
      if (r.llm) {
        console.log(`[memory-system] LLM 建链：链 ${r.llm.chains} 条，节点 ${r.llm.nodes} 个；话题 ${r.llm.topicItems || 0} 条，升格 ${(r.llm.topics || []).length} 个`)
      }
      if (r.llmError) {
        console.warn('[memory-system] LLM 提炼失败（原文已入库，链待补）：' + JSON.stringify(r.llmError))
      }
      if (r.added || (r.llm && (r.llm.nodes || r.llm.topicItems))) {
        setImmediate(async () => {
          try {
            const ir = await app.search.buildIndex()
            if (ir.added) console.log(`[memory-system] 建索引：新增 ${ir.added} 条，共 ${ir.total} 条`)
          } catch (e) { /* embed 不可用就下次再补，不影响记忆本身 */ }
          try {
            const cr = await app.chainSearch.buildIndex()
            if (cr.added) console.log(`[memory-system] 链节点索引：新增 ${cr.added} 条，共 ${cr.total} 条`)
          } catch (e) { /* 下次再补 */ }
        })
      }
    } catch (e) {
      console.error('[memory-system] 提炼失败：', e)
    } finally {
      refining = false
    }
  }

  function maybeRefine() {
    try {
      const rows = app.draft.pending()      // 已按时间升序
      if (!rows.length) {
        // 草稿空了，但上次 LLM 建链失败还留着 llmPending → 60 秒后补链
        const st = app.refiner.state()
        const pending = Array.isArray(st.llmPending) ? st.llmPending.length : 0
        if (pending) {
          const lastErr = st.lastLlmError && st.lastLlmError.at ? Date.parse(st.lastLlmError.at) : 0
          if (!lastErr || Date.now() - lastErr > 60 * 1000) {
            refineNow().catch((e) => console.error('[memory-system] 补链失败：', e))
          }
        }
        return
      }
      // 有草稿时也要补链：上次 LLM 失败留下的 llmPending，60 秒后重试
      // （重试会顺带处理当前草稿；早一点提炼不影响正确性）
      {
        const st = app.refiner.state()
        const pending = Array.isArray(st.llmPending) ? st.llmPending.length : 0
        if (pending) {
          const lastErr = st.lastLlmError && st.lastLlmError.at ? Date.parse(st.lastLlmError.at) : 0
          if (!lastErr || Date.now() - lastErr > 60 * 1000) {
            refineNow().catch((e) => console.error('[memory-system] 补链失败：', e))
            return
          }
        }
      }
      // 计时基准 = **草稿里最老那条的时间**，不是定时器周期，也不是上次提炼时间。
      // 否则：草稿落在周期末尾时，要多等一整个周期（用户 2026-11-06 指出）
      const oldest = String(rows[0].t || '')
      const oldestMs = new Date(oldest.replace(' ', 'T') + ':00').getTime()
      const age = isFinite(oldestMs) ? Date.now() - oldestMs : Infinity
      if (rows.length >= REFINE_BATCH_MAX || age > REFINE_INTERVAL_MS) {
        refineNow().catch((e) => console.error('[memory-system] 提炼失败：', e))
      }
    } catch (e) {
      console.error('[memory-system] 提炼检查失败：', e)
    }
  }

  /**
   * 只把「明确说出口的台词」送去 TTS。
   * 语音开关、全局语音开关、Breeze/DeepSeek key 缺一不可；失败只记日志，不影响回复。
   */
  async function maybeSpeak(text: string, cid: string, streamKey: string) {
    try {
      if (isGroupSession(cid)) return
      const voice = require(path.join(__dirname, 'voice_api.cjs'))
      const speechCore = require(path.join(CORE_DIR, 'voice-speech.js'))
      const st = voice._test.readState(DATA_ROOT)
      if (!st || !st.enabled) return
      if (voice._test.sessionVoiceMode(DATA_ROOT, cid) !== 'auto') return
      const parsed = speechCore.extractVoice(text)
      if (!parsed.speech) return
      const out = await voice._test.ttsAudio(parsed.speech, st, DATA_ROOT,
        { instructions: parsed.instruction || '' })
      voice._test.writeVoiceOut(DATA_ROOT, cid, streamKey || ('voice-' + Date.now().toString(36)), out.buf, out.mime, parsed.speech, out.provider, {
        fallback: !!out.fallback,
        note: out.note || '',
      })
    } catch (e: any) {
      console.warn('[memory-system] 会话语音合成失败：' + (e && e.message ? e.message : e))
    }
  }

  /**
   * 记一条 AI 回复（来自旁听流）。
   * 单独一个函数，不走 autoCapture——因为 autoCapture 只收 user 消息
   * （messages 里的 assistant 混着 reasoning，不可信），两者规则不同。
   * 流里拿到的是**最终输出**，不需要剥 reasoning，只需剥代码和注入。
   */
  function captureAssistant(text: string, cid: string, streamKey: string) {
    try {
      // **只剥系统注入，不剥代码**：AI 回复正文里的代码也是对话的一部分
      // （用户 2026-11-07 定："如果代码直接回复在输出里，正常记录就行"）。
      // 工具调用里的代码本来就不会进这里——适配层只取 text 块，tool_use 参数不取。
      const rawCleaned = pure.stripNoise(text)
      const speechCore = require(path.join(CORE_DIR, 'voice-speech.js'))
      const split = speechCore.splitVoiceCue(rawCleaned)
      const cleaned = split.text
      if (cleaned.length < 2) return
      const isWake = wakeActive(cid)

      // 兜底：整段像 reasoning（英文思考句式、没有中文）就丢。
      // 上面的 chunkText 已经按 type 过滤过；这里防的是「流里没有 type 标记」的情况
      // （实测抓到过 "He asks: ... I should search" 这种）。
      if (!/[\u4e00-\u9fa5]/.test(cleaned) && /^(He|She|The user|I |I'll|Let me|Now|Ok|Okay|Hmm|Alright)\b/i.test(cleaned)) return
      // 每次流一个唯一键：同样的「好」「继续」在不同轮次是不同回复，
      // 不能按内容去重（否则第二遍「好」就丢了）；同一流的重复回调仍能挡住。
      const key = require('node:crypto').createHash('sha1').update('assistant\u0000' + cid + '\u0000' + (streamKey || cleaned)).digest('hex').slice(0, 16)
      if (seenMsgs.has(key)) return
      seenMsgs.add(key)

      const now = new Date()
      const p2 = (n: number) => String(n).padStart(2, '0')
      const t = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`
      const { ai } = resolveSpeakers()

      const wr = app.draft.add([{
        t, s: ai, c: cleaned.slice(0, 4000), cid, v: 1, type: 'ai', origin: isWake ? 'wake' : 'ai',
        ...(streamKey ? { mid: streamKey } : {}),
      }])
      if (!wr.ok) {
        console.error('[memory-system] AI 回复写入草稿失败：' + JSON.stringify(wr.errors || []).slice(0, 300))
      }
      if (isWake) wakeCore.noteWakeReply(DATA_ROOT, cleaned)
      maybeRefine()
      setImmediate(() => { maybeSpeak(rawCleaned, cid, streamKey).catch(() => {}) })
    } catch (e) {
      console.error('[memory-system] 记录 AI 回复失败：', e)
    }
  }

  /**
   * 从 time-context 注入里取「本次请求的时间」。
   * DSH 会在上下文里塞一条 time-context，里面有精确到秒的当前时间
   * （2026-11-06 实测：`Time sampled while preparing turn 6, step 1: 2026-11-06T23:28:32+08:00`）。
   * 这是整个上下文里唯一可靠的时间来源。
   */
  function requestTime(messages: any[]): string | null {
    // **从后往前找**：上下文里可能有多条 time-context（历史各轮各一条），
    // 从头找会拿到最旧那条（实测：23:28 的对话被标成 21:16）
    for (let i = messages.length - 1; i >= 0; i--) {
      let raw = ''
      try { raw = JSON.stringify((messages[i] && messages[i].source) || '') } catch (e) { raw = '' }
      const hit = /(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(raw)
      if (hit) return hit[1] + ' ' + hit[2]
    }
    return null
  }

  /** 优先用 time-context，但只信“和现在相差 10 分钟以内”的那条；否则退回捕获时刻 */
  function draftTimeOf(messages: any[], fallback: string): string {
    const rt = requestTime(messages)
    if (!rt) return fallback
    const ms = Date.parse(rt.replace(' ', 'T') + ':00')
    if (Number.isFinite(ms) && Math.abs(Date.now() - ms) <= 10 * 60 * 1000) return rt
    return fallback
  }

/** 统一的消息时间：**优先用消息自带时间戳**，没有才退回当前时间 */
  function stampOf(m: any): string {
    const raw = m && (m.ts || m.timestamp || m.createdAt || m.time || (m.meta && m.meta.ts))
    if (raw) {
      const d = new Date(raw)
      if (!isNaN(d.getTime())) {
        const p2 = (n: number) => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
      }
    }
    const now = new Date()
    const p2 = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}`
  }

  function autoCapture(messages: any[], cid: string) {
    const { user } = resolveSpeakers()

    // 自动唤醒的 [WAKE] 简报是插件合成消息，不是用户原话。
    // 只跳过“最后一条真实 user 就是 wake”的轮次；不能扫整段历史——
    // 否则 wake 消息一旦留在会话里，以后每一轮都不会再记用户消息（sticky bug）。
    if (Array.isArray(messages)) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]
        if (!m || m.role !== 'user') continue
        const kind = String((m.source && m.source.kind) || '')
        if (kind === 'memory-wake') return
        if (pure.isInjectedMessage(m)) continue
        if (textOf(m).includes(COMMON_MARK)) continue
        break
      }
    }

    // 诊断：只打一次，看 DSH 的消息到底带哪些字段
    if (!msgShapeLogged && messages.length) {
      msgShapeLogged = true
      const sample = messages[messages.length - 1]
      console.log('[memory-system] 消息字段样本：' + Object.keys(sample || {}).join(', ')
        + ' | ts=' + String(sample && (sample.ts || sample.timestamp || sample.createdAt || sample.time))
        + ' | id=' + JSON.stringify(sample && sample.id)
        + ' | source=' + JSON.stringify(sample && sample.source))
    }

    /**
     * **只处理最后一条真话**（逻辑在 adapter_pure.js，单测覆盖）。
     *
     * 为什么不遍历全部：DSH 的消息只有 content/source/role/id，**没有时间字段**
     * （2026-11-06 实测 ts=undefined）。遍历全部会把上下文里几十条历史消息
     * 全部标成"现在"的同一分钟，时间线彻底错乱（实测 33 条时间全一样）。
     * 历史数据本来就该靠迁移导入，不该在这里重复抓。
     */
    const picked = pure.pickLastUserMessage(messages)
    if (!picked) return
    const last: any = picked.message
    let text: string = picked.text

    // 绑定主会话时，QQ 消息带 [QQ私聊] 前缀方便区分渠道；
    // 记忆里存原话，不把渠道标签写进草稿/raw。
    if (last.source && last.source.kind === 'hexing-qq' && text.startsWith('[QQ私聊]')) {
      text = text.slice('[QQ私聊]'.length).trimStart()
      if (!text) return
    }

    // DSH 原生 schedule 投递的是合成提醒，不是用户原话；不能写进 raw/草稿。
    if (pure.isScheduleMessage(text)) {
      console.log('[memory-system] 跳过 schedule 提醒（不写入草稿/raw）')
      return
    }

    // 去重键用「这次发送」的唯一标识，不能用内容：
    // 同一个人在同一会话里说两次「在吗 / 继续」是两条真实发言，
    // 按内容去重会把第二次吞掉。DSH 持久化后的 user 消息没有 id，
    // 但 source.rpcId 是每次发送唯一的（2026-11-07 实测）；
    // 同一消息被多步重复处理时 rpcId 不变，仍能挡住。
    const platformMid = String((last.source && last.source.rpcId) || last.id || '')
    const msgIdentity = platformMid || text
    const key = require('node:crypto').createHash('sha1').update(pure.dedupeKey('user', cid, msgIdentity)).digest('hex').slice(0, 16)
    if (seenMsgs.has(key)) return
    seenMsgs.add(key)

    try {
      const wr = app.draft.add([{
        // 优先用本轮 time-context（10 分钟内才信）；不在窗口内退回捕获时刻，保证顺序不乱
        t: draftTimeOf(messages, stampOf(last)),
        s: user,
        c: text.slice(0, 4000),
        // 平台消息 ID：同分钟同文的两条发言靠它区分（格式契约里的可选 mid）
        ...(platformMid ? { mid: platformMid } : {}),
        cid,
        v: 1,
        type: 'human',
        origin: 'human',
      }])
      if (!wr.ok) {
        console.error('[memory-system] 用户消息写入草稿失败：' + JSON.stringify(wr.errors || []).slice(0, 300))
      }
      try {
        wakeProfile.noteActivity(DATA_ROOT)
        wakeCore.noteUserMessage(DATA_ROOT)
        // 关心之后用户回话了 → 回填账本（24h 内、最近一条、只填一次）
        // 带上回复开头 30 字：账本记事实，判断留给回看的人
        wakeCare.noteCareReply(DATA_ROOT, Date.now(), 24, { text })
      } catch (e: any) {
        console.warn('[memory-system] 唤醒记录更新失败：' + (e && e.message))
      }
      maybeRefine()
    } catch (e) {
      console.error('[memory-system] 自动记录失败：', e)
    }
  }

  // ── 常识层自动注入（agent/pre-step waterfall）──────────
  // 这是 DSH 官方支持的注入点：pre-step 返回的 decision.messages 就是
  // 本步请求要带的全部消息。模型选择通知也是这么追加的（dsh-agent 源码）。
  // 之前挂在 llm/stream 上改 options.messages——日志说“已注入”，模型却看不到，
  // 因为 waterfall 的 next() 不接受改过的 options（2026-11-07 实测）。
  ctx.on('agent/pre-step', async ({ agent, signal }: any, next: any) => {
    const decision = await next()
    try {
      if (!decision || decision.kind === 'reject' || signal?.aborted) return decision
      // QQ 群 @ 的公开会话：不注入私聊常识层/链网索引，群插件自己带公开人格。
      // 群聊内容不进主记忆（GROUP_MEMORY=false）；压缩可全丢。
      const agentSid = agentSidOf(agent)
      const wakeKey = wakeKeyOf(agent)
      if (!GROUP_MEMORY && isGroupSession(agentSid)) return decision
      const list = Array.isArray(decision.messages) ? decision.messages : []
      const hasWakeMsg = list.some((m: any) => m && m.source && m.source.kind === 'memory-wake')

      // 收集 schedule 消息 + 判断这一轮有没有真实用户发言。
      const scheduleMsgs: any[] = []
      const items: any[] = []
      let hasRealUser = false
      for (const m of list) {
        const raw = textOf(m)
        const srcKind = String((m && m.source && m.source.kind) || '')
        if (srcKind === 'schedule' || pure.isScheduleMessage(raw)) {
          scheduleMsgs.push(m)
          const parsed = pure.parseScheduleMessage(raw)
          if (parsed.items && parsed.items.length) {
            for (const it of parsed.items) items.push(it)
          } else {
            // 解析失败：按普通提醒处理，日志只存哈希，不存正文。
            const id = 'unparsed:' + require('node:crypto').createHash('sha1').update(raw).digest('hex').slice(0, 12)
            items.push({
              id,
              at: '',
              prompt: raw.replace(/^\s*\[SCHEDULE REMINDER(?: BATCH)?\]\s*/i, '').trim(),
              rawPrompt: raw,
              companion: false,
            })
          }
        } else if (m && m.role === 'user' && !pure.isInjectedMessage(m)
          && !raw.includes(COMMON_MARK)
          && pure.stripNoise(raw).length >= 2) {
          hasRealUser = true
        }
      }

      if (items.length && process.env.MEMORY_WAKE_DEBUG) {
        try {
          console.log('[memory-system][wake-debug] ' + JSON.stringify(list.map((m: any) => ({
            role: m && m.role,
            src: m && m.source && m.source.kind,
            id: m && m.id,
            head: textOf(m).slice(0, 60),
          }))))
        } catch (e) { /* ignore */ }
      }

      let outList = list
      if (items.length) {
        const now = Date.now()
        const state = wakeCore.readState(DATA_ROOT, now)
        const profile = wakeProfile.summary(DATA_ROOT, now)
        const topics = app.topic.list()
        let care: any = null
        try {
          if (wakeCare.shouldCare(DATA_ROOT, now)) {
            const obs = wakeCare.analyze(profile, now)
            const ev = obs ? wakeCare.pickEvidence(topics, now) : null
            const line = obs && ev ? wakeCare.careLine(obs.observation, ev) : ''
            if (line) care = { observation: obs.observation, weekStart: obs.weekStart, evidence: ev, line }
          }
        } catch (e) { /* 曲线失败不影响唤醒 */ }
        const clue = wakeCore.pickClue(topics, state.lastClueId)
        const result = wakeCore.decide({
          items,
          hasRealUser,
          now,
          state,
          profile,
          clue,
          care: care ? care.line : '',
          root: DATA_ROOT,
        })
        try { wakeCore.appendLog(DATA_ROOT, result.entries) } catch (e) { /* 日志失败不影响对话 */ }

        if (result.action === 'reject') return { kind: 'reject' }

        if (care && result.companionDelivered) {
          try {
            wakeCare.markCare(DATA_ROOT, {
              weekStart: care.weekStart,
              observation: care.observation,
              evidence: [care.evidence.type, care.evidence.summary || care.evidence.title].filter(Boolean).join('：'),
              at: now,
            })
          } catch (e) { /* ignore */ }
        }

        const synthetic = result.action === 'enter' ? {
          role: 'user',
          id: 'memory-wake-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 8),
          content: [{ type: 'text', text: result.text || '' }],
          source: { kind: 'memory-wake', form: 'notice', summary: '自动唤醒' },
        } : null

        const next: any[] = []
        let inserted = false
        for (const m of list) {
          if (scheduleMsgs.includes(m)) {
            if (!inserted && synthetic) {
              next.push(synthetic)
              inserted = true
            }
            continue
          }
          next.push(m)
        }
        if (!inserted && synthetic) next.push(synthetic)
        outList = next

        if (result.companionDelivered && wakeKey) {
          const token = markWakeTurn(wakeKey, now + 15 * 60 * 1000)
          try {
            const idle = agent && typeof agent.whenIdle === 'function' ? agent.whenIdle() : null
            if (idle && typeof idle.then === 'function') {
              idle.then(() => clearWakeTurn(wakeKey, token)).catch(() => clearWakeTurn(wakeKey, token))
            }
          } catch (e) { /* ignore */ }
        }
      }

      // 测试用：唤醒轮把最新的 time-context 改成模拟时间，
      // 否则模型会看到真实凌晨时间，模拟 09:00/12:30 就不成立。
      try {
        const st = wakeCore.readState(DATA_ROOT)
        const simMs = st.simNow ? Date.parse(st.simNow) : 0
        if (simMs && hasWakeMsg) {
          for (let i = outList.length - 1; i >= 0; i--) {
            const m: any = outList[i]
            if (m && m.source && m.source.kind === 'time-context') {
              const text = 'Time sampled while preparing this turn: ' + st.simNow
              outList[i] = {
                ...m,
                content: [{ type: 'text', text }],
                source: { ...m.source, sections: [{ name: 'time-context', text }] },
              }
              break
            }
          }
        }
      } catch (e) { /* ignore */ }

      // 实验注入：只给测试会话种一次「几天聊天」作为既有记忆
      if (agentSid && agentSid.includes(SEED_SESSION_ID)
        && !SEED_SKIP.has(agentSid) && !historyHasSeed(agent)) {
        const seeds = loadSeedMsgs()
        if (seeds.length) {
          SEED_SKIP.add(agentSid)
          outList = [...seeds, ...outList]
          console.log('[memory-system][实验] 种子对话已注入 ' + seeds.length + ' 条 -> ' + agentSid)
        }
      }

      // 会话语音：自动模式注入台词格式；工具模式注入 voice_speak 用法。
      try {
        const voice = require(path.join(__dirname, 'voice_api.cjs'))
        const mode = agentSid ? voice._test.sessionVoiceMode(DATA_ROOT, agentSid) : 'off'
        if (mode === 'auto' || mode === 'tool') {
          const mark = mode === 'tool' ? VOICE_TOOL_MARK : VOICE_MARK
          const text = mode === 'tool' ? VOICE_TOOL_INSTRUCTION : VOICE_INSTRUCTION
          const hasVoice = outList.some((m: any) => textOf(m).includes(mark)) || historyHasMark(agent, mark)
          if (!hasVoice) {
            outList = [{
              role: 'user',
              id: 'voice-mode-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
              content: [{ type: 'text', text }],
              source: { kind: 'voice-mode', form: 'notice', summary: mode === 'tool' ? '语音工具模式' : '语音朗读模式' },
            }, ...outList]
          }
        }
      } catch (e) { /* 语音注入失败不影响对话 */ }

      // 同一步里已有常识层就不重复插（工具循环里会多次进 pre-step）；
      // 历史里已有也不插（常识层会作为 user/message 留在会话里，
      // 压缩把它裁掉后这里会重新补上）
      if (outList.some((m: any) => textOf(m).includes(COMMON_MARK))) {
        return { ...decision, messages: outList }
      }
      if (historyHasCommon(agent)) return { ...decision, messages: outList }

      const commonMsg = {
        role: 'user',
        // DSH 的用户消息必须带 id（实测：缺 id 会让会话历史校验失败）
        id: 'memory-common-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10),
        content: [{ type: 'text', text: buildCommonText(app) }],
        // 带 source.kind 标记：autoCapture 会跳过它，不会把常识层当成用户发言记进草稿
        source: { kind: 'memory-common', form: 'notice', summary: '记忆系统常识层' },
      }
      if (!injectLogged) {
        injectLogged = true
        console.log('[memory-system] 常识层：已通过 agent/pre-step 注入')
      }
      return { ...decision, messages: [commonMsg, ...outList] }
    } catch (e) {
      console.error('[memory-system] 常识层注入失败：', e)
      return decision
    }
  })

  // ── 无感唤醒定时器 ──────────────────────────────
  // 不再用 DSH schedule：到点直接往绑定会话里投一条 memory-wake notice。
  // DSH 关掉就不醒；重启后从 wake.json 的 nextWakeAt 恢复。
  let wakeTickRunning = false
  async function wakeTick() {
    if (wakeTickRunning) return
    wakeTickRunning = true
    try {
      const realNow = Date.now()
      const s = wakeCore.readState(DATA_ROOT, realNow)
      if (!s.enabled || !s.targetSessionId) return

      // 测试用：把“现在”模拟成正常的醒来时间；生产 simNow 为空，用真实时间。
      const simMs = s.simNow ? Date.parse(s.simNow) : 0
      const now = Number.isFinite(simMs) && simMs ? simMs : realNow

      // 每天重新排：4 次日常 + 午饭/晚饭各一次（饭点在窗口里随机）。
      const today = localDay(now)
      if (s.planDay !== today) {
        const profile = wakeProfile.summary(DATA_ROOT, realNow)
        const generalCount = Math.max(0, (s.maxPerDay || 6) - 2)
        const plan = wakeScheduler.pickPlan(profile, now, {
          generalCount,
          minGapMinutes: s.minGapMinutes > 0 ? s.minGapMinutes : 45,
        })
        const next = wakeScheduler.nextEntry(plan, now + 1000)
        wakeCore.mutateState(DATA_ROOT, (st: any) => {
          st.plan = plan
          st.planDay = today
          st.nextWakeAt = next ? new Date(next.at).toISOString() : null
          st.nextWindow = next && next.entry && next.entry.window || ''
        }, now)
        return
      }
      if (!s.nextWakeAt) return
      const due = Date.parse(s.nextWakeAt)
      if (!Number.isFinite(due) || realNow < due) return

      const target = s.targetSessionId
      const advance = () => {
        const fresh = wakeCore.readState(DATA_ROOT, now)
        const plan = fresh.plan && fresh.plan.length ? fresh.plan : s.plan
        const next = wakeScheduler.nextEntry(plan, now + 1000)
        wakeCore.mutateState(DATA_ROOT, (st: any) => {
          st.nextWakeAt = next ? new Date(next.at).toISOString() : null
          st.nextWindow = next && next.entry && next.entry.window || ''
        }, now)
      }

      if (realNow - due > 15 * 60 * 1000) {
        console.log('[memory-system] 唤醒跳过：已错过 ' + Math.round((realNow - due) / 60000) + ' 分钟')
        advance()
        return
      }

      let agent: any = null
      try { agent = (ctx as any).agents?.get?.(target) || null } catch (e) { agent = null }
      if (!agent) {
        try {
          const persistence = (ctx as any).get ? (ctx as any).get('sessionPersistence') : null
          const snap = await persistence?.stat?.(target)
          if (!snap) {
            console.warn('[memory-system] 唤醒跳过：目标会话不存在 ' + target)
            advance()
            return
          }
          const preset = String(snap?.header?.agentPreset || '').trim() || 'standard'
          const handle = await (ctx as any).agents.resume({
            resumeSessionId: target,
            setup: async (agentCtx: any) => {
              await (ctx as any).agentPresets.mount(agentCtx, preset)
            },
          })
          agent = handle && handle.agent
        } catch (e: any) {
          try { agent = (ctx as any).agents?.get?.(target) || null } catch (e2) { agent = null }
          if (!agent) {
            console.warn('[memory-system] 唤醒跳过：目标会话恢复失败 ' + (e && e.message))
            advance()
            return
          }
        }
      }
      if (!agent) {
        console.log('[memory-system] 唤醒跳过：目标会话不可用')
        advance()
        return
      }
      if (agent.status !== 'idle') {
        // 不再跳过：followup 会排到当前回合结束之后。
        console.log('[memory-system] 唤醒排队：目标会话正忙，等当前回合结束')
      }

      const profile = wakeProfile.summary(DATA_ROOT, now)
      const r = wakeCore.admit(DATA_ROOT, now, { kind: 'companion', clueId: '', profile, planned: true })
      const entryId = 'timer:' + new Date(now).toISOString()
      if (!r.allow) {
        wakeCore.appendLog(DATA_ROOT, [wakeCore._entry(now, 'companion', 'skipped', r.reason, [
          { id: entryId, at: new Date(now).toISOString() },
        ])])
        advance()
        return
      }

      // 给事实，不给台词：时间流逝 / 上次说了什么 / 期间有没有新东西，都由她自己判断。
      let wakeClue: any = null
      try {
        wakeClue = wakeCore.pickClue(app.topic.list(), s.lastClueId)
      } catch (e) { /* 话题读不到不影响唤醒 */ }
      let wakeActivity: any = null
      try {
        const prevAt = r.previousWakeAt ? Date.parse(r.previousWakeAt) : 0
        const recent = wakeCore.recentActivity(DATA_ROOT, prevAt || (realNow - 24 * 3600 * 1000), realNow)
        const draftStats = app.draft.stats()
        wakeActivity = { human: recent.human, drafts: Number(draftStats && draftStats.pending) || 0 }
      } catch (e) { /* 统计失败就不带这一段 */ }

      const brief = wakeCore.buildWakeText({
        now,
        window: s.simWindow || s.nextWindow || '',
        simulated: !!s.simNow,
        ignoredStreak: r.streak || 0,
        finalWarning: !!r.finalWarning,
        pauseDays: s.pauseDays || 3,
        previousWakeAt: r.previousWakeAt || null,
        previousWakeReply: r.previousWakeReply || '',
        lastUserReplyAt: s.lastUserReplyAt || null,
        clue: wakeClue,
        profile,
        activity: wakeActivity,
        askOptOut: !!r.askOptOut,
      })
      const message = createUserMessage({
        content: [{ type: 'text', text: brief }],
        source: { kind: 'memory-wake', form: 'notice', summary: '自动唤醒' } as any,
      })
      const key = wakeKeyOf({ session: { id: target } })
      const wakeToken = key ? markWakeTurn(key, now + 15 * 60 * 1000) : ''

      try {
        agent.followup(message)
        try { await (ctx as any).sessions?.flush?.(agent.session) } catch (e) { /* ignore */ }
        if (typeof agent.whenIdle === 'function') {
          agent.whenIdle()
            .then(() => { if (key && wakeToken) clearWakeTurn(key, wakeToken) })
            .catch(() => { if (key && wakeToken) clearWakeTurn(key, wakeToken) })
        }
        wakeCore.appendLog(DATA_ROOT, [wakeCore._entry(now, 'companion', 'delivered', 'ok', [
          { id: entryId, at: new Date(now).toISOString() },
        ])])
        console.log('[memory-system] 无感唤醒：' + target + ' | ' + brief.split('\n')[0])
      } catch (e: any) {
        if (key && wakeToken) clearWakeTurn(key, wakeToken)
        console.warn('[memory-system] 唤醒投递失败：' + (e && e.message))
        wakeCore.appendLog(DATA_ROOT, [wakeCore._entry(now, 'companion', 'skipped', 'followup-failed', [
          { id: entryId, at: new Date(now).toISOString() },
        ])])
      }
      advance()
    } catch (e: any) {
      console.warn('[memory-system] 唤醒定时器异常：' + (e && e.message))
    } finally {
      wakeTickRunning = false
    }
  }
  ctx.effect(() => {
    const timer = setInterval(() => { void wakeTick() }, 30 * 1000)
    const kick = setTimeout(() => { void wakeTick() }, 3000)
    return () => {
      clearInterval(timer)
      clearTimeout(kick)
    }
  })

  // ── 自动记录 + 旁听流（llm/stream waterfall）──────
  // 注意：必须是同步函数——llm/stream 的返回值是 AsyncIterable，
  // 用 async 包装会变成 Promise<AsyncIterable>，上层会报 "stream is not async iterable"
  ctx.on('llm/stream', (options: any, next: any) => {
    let sid = 'dsh-session'
    let streamKey = ''
    try {
      // 内部提炼调用不算对话：不要记录、不要注入、不要改 lastModel
      if (options.purpose === 'memory-refine') return next()
      if (!isAgentLoopRequest(options)) return next()
      if (options.provider && options.model) {
        lastModel = { provider: String(options.provider), model: String(options.model) }
      }
      const messages = options.messages
      if (!Array.isArray(messages) || !messages.length) return next()

      // ① 自动记录（setImmediate 异步，不阻塞本次请求）
      // cid 必须带平台前缀：将来接 ZCode/星枢时，各平台会话 ID 可能重名，
      // 不带前缀会混成一团（用户 2026-11-06 指出）
      const rawSid = (options.session && (options.session.id || options.session.sessionId))
        || options.sessionId || 'unknown'
      sid = String(rawSid).startsWith('dsh:') ? String(rawSid) : 'dsh:' + rawSid
      // QQ 群 @ 的公开会话：不写主 raw/草稿，也不旁听 AI 回复；群聊内容不进记忆。
      if (!GROUP_MEMORY && isGroupSession(sid)) return next()
      if (!sid.includes('qq:')) lastAgentSessionId = String(rawSid)
      streamKey = sid + ':' + Date.now().toString(36) + ':' + Math.random().toString(36).slice(2, 10)
      // 音乐陪听的歌尾是面板递来的材料，不是用户原话：不进 raw/草稿
      const snapshot = messages.filter((m: any) => {
        try {
          if (m && m.source && m.source.kind === 'music-share') return false
          const c = m && m.content
          const text = Array.isArray(c)
            ? c.map((p: any) => (p && p.text) || '').join('')
            : (typeof c === 'string' ? c : '')
          return !text.startsWith('【音乐陪听·歌尾】')
        } catch (e) {
          return true
        }
      })
      setImmediate(() => { try { autoCapture(snapshot, sid) } catch (e) { /* 绝不打断对话 */ } })
    } catch (e) {
      console.error('[memory-system] 记录失败：', e)
    }

    // ② 兜底：旁听本轮输出，流结束时把 AI 回复补进草稿。
    // 解决"用户说完就走 → 最后一条 AI 回复永远抓不到"（见待办清单第二节缺口 1）。
    const stream = next()
    try {
      // 用 captureAssistant 而不是 autoCapture——后者只收 user 消息，会把这里拦掉
      const tapped = tapStream(
        stream,
        (text, meta) => { if (!meta || !meta.tool) captureAssistant(text, sid, streamKey) },
        (usage) => { recordUsage('chat', usage) },
      )
      if (tapped !== stream && !tapLogged) {
        tapLogged = true
        console.log('[memory-system] 旁听流已挂载（AI 回复会被记录）')
      } else if (tapped === stream && !tapWarned) {
        tapWarned = true
        console.warn('[memory-system] 旁听流未挂载：llm/stream 返回的不是 AsyncIterable，AI 回复可能漏记')
      }
      return tapped
    } catch (e) {
      return stream
    }
  })

  // ── 定时兜底（每 3 分钟检查一次，到不到 10 分钟由 maybeRefine 判断）──
  // 主要靠对话驱动，这个定时器只是兜底；即使它失效，用户一说话也会补上。
  ctx.effect(() => {
    const timer = setInterval(() => { maybeRefine() }, 3 * 60 * 1000)
    return () => clearInterval(timer)
  })

  // ── 音乐陪听：歌尾分享卡 → 投到绑定的会话（全歌延迟模式）──
  // 面板在换歌/停止时写 music/share-last.json；这里只读文件，不开服务。
  // 路径见文件顶部的 MUSIC_DIR / MUSIC_SHARE_PATH。

  function launchMusicPanel(): boolean {
    try {
      const exe = process.env.MEMORY_MUSIC_PYTHON || 'pyw'
      const child = spawn(exe, ['tap.py', '--ui'], {
        cwd: MUSIC_DIR, detached: true, stdio: 'ignore', windowsHide: true,
      })
      child.on('error', (e: any) => {
        console.warn('[memory-system] 音乐陪听启动失败：' + (e && e.message))
      })
      child.unref()
      return true
    } catch (e: any) {
      console.warn('[memory-system] 音乐陪听启动失败：' + (e && e.message))
      return false
    }
  }

  function musicShareText(j: any): string {
    const sh = (j && j.share) || {}
    const song = sh.song || {}
    const lines: string[] = []
    lines.push('【音乐陪听·歌尾】')
    lines.push('歌曲：' + (song.title || '未知') + (song.artist ? ' — ' + song.artist : ''))
    const secs = Math.round(Number(j && j.elapsed_s) || 0)
    if (secs) lines.push('这一首：' + Math.floor(secs / 60) + ' 分 ' + (secs % 60) + ' 秒')
    lines.push('初印象（面板测量）：' + (sh.first_impression || ''))
    lines.push('面板的想象（标明是想的）：' + (sh.image || ''))
    if (sh.because) lines.push('依据：' + sh.because)
    const ly = sh.lyrics || {}
    const nLines = Number(ly.total_lines) || 0
    const sparse = !!(ly.instrumental || ly.sparse || (ly.found && nLines <= 2))
    const ex = (ly.excerpt || []).slice(0, 3).join(' / ')
    if (!ly.found) {
      lines.push('歌词：面板没查到。按纯音乐/无歌词处理，不要自己补全，也不要假装查到了。')
    } else if (sparse) {
      lines.push('歌词：几乎无歌词（面板只查到 ' + nLines + ' 行）' + (ex ? '：' + ex : '') +
        '。按纯音乐说，不要硬说有完整歌词。')
    } else {
      lines.push('歌词（LRCLIB 查的，' + nLines + ' 行）：' + ex)
    }
    if (sh.ask) lines.push('想问用户：' + sh.ask)
    lines.push('')
    lines.push('这不是用户说的话，是面板递来的歌尾材料。请按 RULES 第二十节四拍，主动和用户分享：')
    lines.push('初印象（测量）→ 我想的（标明是想的）→ 歌词对照（查的，差在哪）→ 结合歌词问一个具体问题。')
    lines.push('面板的 lyrics 是唯一歌词来源，不要另外查歌词来覆盖它；你如果查了别的，标明来源和不确定。')
    lines.push('第四拍要接着歌词对照问：问那句词、那个差、那个画面，或歌词里的人；不要每次重复“你听的时候像什么”。')
    lines.push('不要编，不要把它当成用户原话。')
    lines.push('')
    lines.push('格式例（只学格式，不要照抄内容）：')
    lines.push('初印象：开头低，0:42 起鼓点密了一倍，结尾收在长音上。')
    lines.push('我想的：像夜里开在环路上的车，窗外的灯一盏一盏往后退。（想的，不是测的）')
    lines.push('歌词：面板只查到一句「…」；和我想的雨夜差在…')
    lines.push('你听到那句「…」的时候，想到的是谁？')
    lines.push('')
    lines.push('一致性：场景只用上面面板的 image，一篇只用一个世界，不要另起；初印象是测量，不改写；不猜真实地点；动词和初印象对齐。')
    return lines.join('\n')
  }

  function readMusicShare(): any | null {
    try {
      return JSON.parse(fs.readFileSync(MUSIC_SHARE_PATH, 'utf8'))
    } catch (e) {
      return null
    }
  }

  try {
  registerTool(defineTool({
    name: 'memory_music',
    description: '音乐陪听：打开面板、绑定会话、读最近一首分享。用户说想边听歌边聊时（音乐陪听 / 音乐配听 / 陪我听歌），调 action=open：拉起面板并把歌尾绑到当前会话；开始陪听由用户在面板上点。工作会话不要绑。',
    parameters: {
      action: {
        type: 'string', required: true,
        description: 'open=打开面板并开始陪听+绑定当前会话；bind=只绑定当前会话；unbind=解绑；status=看绑定和最近一首；share=读最近一首分享卡',
      },
    } as any,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: any, value: any) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: any, exec: any) {
      const action = String((args && args.action) || '')
      const curSid = agentSidOf(exec && exec.agent) || lastAgentSessionId
      if (action === 'open') {
        if (curSid) musicSessionId = curSid
        const ok = launchMusicPanel()
        return {
          ok, bound: musicSessionId,
          panel: 'music/tap.py --ui',
          note: ok ? '面板已打开；请用户在面板上点「开始陪听」' : '启动命令失败',
        }
      }
      if (action === 'bind') {
        if (!curSid) {
          return { ok: false, error: '还没有当前会话：先让用户在这个会话里说一句话' }
        }
        musicSessionId = curSid
        return { ok: true, bound: musicSessionId }
      }
      if (action === 'unbind') {
        musicSessionId = ''
        return { ok: true, bound: '' }
      }
      const j = readMusicShare()
      if (action === 'share') {
        if (!j) return { ok: false, error: '还没有歌尾分享卡' }
        return {
          ok: true, at: j.at, elapsed_s: j.elapsed_s,
          text: musicShareText(j), share: j.share,
        }
      }
      return {
        ok: true, bound: musicSessionId,
        last: j ? { at: j.at, elapsed_s: j.elapsed_s, song: (j.share && j.share.song) || null } : null,
      }
    },
  }))
  } catch (e: any) {
    console.warn('[memory-system] memory_music 注册失败：' + (e && e.message ? e.message : e))
  }

  async function deliverMusicShare(j: any) {
    if (!musicSessionId) {
      console.log('[memory-system] 音乐陪听：没有绑定会话，跳过')
      return
    }
    let agent: any = null
    try { agent = (ctx as any).agents?.get?.(musicSessionId) || null } catch (e) { agent = null }
    if (!agent) {
      console.log('[memory-system] 音乐陪听：绑定会话不在，跳过 ' + musicSessionId)
      return
    }
    const message = createUserMessage({
      content: [{ type: 'text', text: musicShareText(j) }],
      source: { kind: 'music-share', form: 'notice', summary: '音乐陪听·歌尾' } as any,
    })
    try {
      agent.followup(message)
      try { await (ctx as any).sessions?.flush?.(agent.session) } catch (e) { /* ignore */ }
      console.log('[memory-system] 音乐陪听已投递：' + musicSessionId)
    } catch (e: any) {
      console.warn('[memory-system] 音乐陪听投递失败：' + (e && e.message))
    }
  }

  ctx.effect(() => {
    let lastAt = ''
    // 插件启动时先记下现有文件的 at，避免把上一首的旧分享再投一遍
    try {
      const j = JSON.parse(fs.readFileSync(MUSIC_SHARE_PATH, 'utf8'))
      lastAt = String(j.at || '')
    } catch (e) { /* 没有文件 */ }

    const timer = setInterval(() => {
      try {
        const st = fs.statSync(MUSIC_SHARE_PATH)
        if (!st.isFile()) return
        // 只认最近 15 分钟的分享，避免 DSH 重启把昨天的歌投出来
        if (Date.now() - st.mtimeMs > 15 * 60 * 1000) return
        const j = JSON.parse(fs.readFileSync(MUSIC_SHARE_PATH, 'utf8'))
        const at = String(j.at || '')
        if (!at || at === lastAt) return
        lastAt = at
        if (!musicSessionId) {
          console.log('[memory-system] 音乐陪听：未绑定会话，歌尾只写文件')
          return
        }
        void deliverMusicShare(j)
      } catch (e) { /* 文件不在/正在写，下一轮再看 */ }
    }, 3000)
    return () => clearInterval(timer)
  })

  // ── 链网展示窗（跟 DSH 生命周期起停）──
  startViewer(ctx, app, embedService, backfill)

  // ── 语音文件定期清理：每会话最多 20 条，超过 7 天的删；_kept 不动 ──
  ctx.effect(() => {
    const voice = require(path.join(__dirname, 'voice_api.cjs'))
    const run = () => {
      try { voice.cleanupVoiceOut(DATA_ROOT, { keepPerSession: 20, maxAgeDays: 7 }) } catch (e) { /* ignore */ }
    }
    const first = setTimeout(run, 15 * 1000)
    const timer = setInterval(run, 24 * 60 * 60 * 1000)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  })

  // ── 启动时补一次向量索引 ──
  // 场景：上次 embed 服务没起来 / 进程中途退出，会导致存档有内容但索引缺失。
  // 延迟 5 秒，避免和启动抢资源；失败也不影响使用（检索会降级关键词并标明）。
  ctx.effect(() => {
    const t = setTimeout(async () => {
      try {
        const ir = await app.search.buildIndex()
        if (ir.added) console.log(`[memory-system] 启动补索引：新增 ${ir.added} 条，共 ${ir.total} 条`)
      } catch (e) { /* 静默：embed 不可用时下次再补 */ }
      try {
        const cr = await app.chainSearch.buildIndex()
        if (cr.added) console.log(`[memory-system] 启动补链索引：新增 ${cr.added} 条，共 ${cr.total} 条`)
      } catch (e) { /* 静默 */ }
    }, 5000)
    return () => clearTimeout(t)
  })
}

