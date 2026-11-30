/**
 * voice_api.cjs — 鱼的声音的 API（CommonJS）。
 *
 * 关键：主插件只在 /api/voice 请求到来时才 require 这个文件。
 * 这里就算写坏了/依赖挂了，也只影响语音页，主插件和记忆总览/QQ 不会挂。
 *
 * 两家后端：
 *   deepseek（默认）  https://api.deepseek.com/v1/tools/tts         Bearer
 *   breeze            https://api.breeze.blue/v1/text-to-speech     xi-api-key
 *
 * 为什么默认还是 DeepSeek：换后端不该是升级的副作用。要用 Breeze 得自己选，
 * 且 Breeze 的 voice_id 得用户自己去工作台挑一个填进来（没有内置音色表）。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')

const DEEPSEEK_VOICES = ['stella', 'tide']
const DEEPSEEK_TTS = 'https://api.deepseek.com/v1/tools/tts'

const BREEZE_API = 'https://api.breeze.blue/v1'
// 官方单次上限 1000 字符（申请过的账号 2000）。取 900 留余量，超了按句子切
const BREEZE_CHUNK = 900
const BREEZE_DEFAULT_MODEL = 'breeze-tts-2'

function dataRoot(passed) {
  return passed || process.env.MEMORY_ROOT
    || path.join(process.env.APPDATA || process.env.HOME || os.homedir(), 'dsh-memory')
}

function statePath(root) {
  return path.join(root, 'voice.json')
}

function readKeyFile(root, name) {
  try { return fs.readFileSync(path.join(root, name), 'utf8').trim() } catch (e) { return '' }
}

function deepseekKey(root) {
  let key = String(process.env.DEEPSEEK_API_KEY || process.env.DEEPSEEK_KEY || '').trim()
  if (key) return key
  try {
    const cred = path.join(os.homedir(), '.dsh', '.credentials.yaml')
    const txt = fs.readFileSync(cred, 'utf8')
    const m = txt.match(/^\s*DEEPSEEK_API_KEY:\s*(\S+)\s*$/m)
    if (m) key = m[1].replace(/^["']|["']$/g, '').trim()
  } catch (e) { /* no credentials */ }
  if (key) return key
  return readKeyFile(root, 'voice-key.txt')
}

function breezeKey(root) {
  let key = String(process.env.BREEZE_API_KEY || process.env.BREEZE_KEY || '').trim()
  if (key) return key
  return readKeyFile(root, 'breeze-key.txt')
}

function breezeKeyInfo(root) {
  if (String(process.env.BREEZE_API_KEY || process.env.BREEZE_KEY || '').trim()) {
    return { source: 'env', file: '' }
  }
  const file = path.join(root, 'breeze-key.txt')
  return { source: breezeKey(root) ? 'file' : '', file }
}

/** 把页面填的 key 写到数据目录；只写本机，不回传页面。 */
function saveKeyFile(root, name, value) {
  const key = String(value || '').trim()
  if (!key) throw new Error('Key 为空')
  if (key.length > 4096) throw new Error('Key 太长')
  fs.mkdirSync(root, { recursive: true })
  const file = path.join(root, name)
  fs.writeFileSync(file, key + '\n', { encoding: 'utf8', mode: 0o600 })
  try { fs.chmodSync(file, 0o600) } catch (e) { /* Windows 可能不支持 */ }
  return file
}

function clearKeyFile(root, name) {
  try { fs.rmSync(path.join(root, name), { force: true }) } catch (e) { /* ignore */ }
}

function sessionKey(sid) {
  return String(sid || '').trim().replace(/^dsh:/, '')
}

function sessionsPath(root) {
  return path.join(root, 'voice-sessions.json')
}

function readSessions(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(sessionsPath(root), 'utf8'))
    return raw && raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {}
  } catch (e) {
    return {}
  }
}

function writeSessions(root, sessions) {
  fs.mkdirSync(root, { recursive: true })
  const file = sessionsPath(root)
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now().toString(36)
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions }, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

/** 这个会话是否开启语音朗读。 */
function sessionVoiceMode(root, sid) {
  const key = sessionKey(sid)
  if (!key) return 'off'
  const row = readSessions(root)[key]
  if (!row) return 'off'
  if (row.mode === 'auto' || row.mode === 'tool' || row.mode === 'off') return row.mode
  return row.enabled ? 'auto' : 'off'
}

function sessionVoiceEnabled(root, sid) {
  return sessionVoiceMode(root, sid) !== 'off'
}

function setSessionVoiceMode(root, sid, mode) {
  const key = sessionKey(sid)
  if (!key) throw new Error('缺少 session')
  const next = mode === 'tool' ? 'tool' : (mode === 'auto' ? 'auto' : 'off')
  const sessions = readSessions(root)
  sessions[key] = { mode: next, enabled: next !== 'off', updatedAt: new Date().toISOString() }
  writeSessions(root, sessions)
  return sessions[key]
}

function setSessionVoice(root, sid, enabled) {
  return setSessionVoiceMode(root, sid, enabled ? 'auto' : 'off')
}

function outDir(root, sid) {
  const key = sessionKey(sid) || 'unknown'
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16)
  return path.join(root, 'voice-out', hash)
}

function lastOut(root, sid) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(outDir(root, sid), 'last.json'), 'utf8'))
    if (!meta || !meta.id || !meta.file) return null
    const file = path.join(outDir(root, sid), path.basename(meta.file))
    if (!fs.existsSync(file)) return null
    return { ...meta, file }
  } catch (e) {
    return null
  }
}

function sessionVoiceState(root, sid) {
  const last = lastOut(root, sid)
  const mode = sessionVoiceMode(root, sid)
  return {
    mode,
    enabled: mode !== 'off',
    lastId: last ? String(last.id) : '',
    provider: last ? String(last.provider || '') : '',
    fallback: !!(last && last.fallback),
  }
}

/** 合成完一条台词后落盘；界面通过 /api/voice/session/out 取。 */
function writeVoiceOut(root, sid, streamId, buf, mime, text, provider, extra = {}) {
  if (!buf || !buf.length) throw new Error('空音频')
  const dir = outDir(root, sid)
  fs.mkdirSync(dir, { recursive: true })
  const id = String(streamId || Date.now().toString(36))
  const ext = /wav/i.test(String(mime || '')) ? 'wav' : 'mp3'
  const file = crypto.createHash('sha1').update(id).digest('hex').slice(0, 16) + '.' + ext
  fs.writeFileSync(path.join(dir, file), buf)
  const meta = {
    id,
    file,
    mime: mime || (ext === 'wav' ? 'audio/wav' : 'audio/mpeg'),
    text: String(text || '').slice(0, 2000),
    provider: String(provider || ''),
    fallback: !!extra.fallback,
    note: String(extra.note || '').slice(0, 300),
    at: new Date().toISOString(),
  }
  const tmp = path.join(dir, 'last.json.tmp-' + process.pid)
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8')
  fs.renameSync(tmp, path.join(dir, 'last.json'))
  try {
    const files = fs.readdirSync(dir)
      .filter((x) => /\.(mp3|wav)$/i.test(x))
      .map((x) => ({ x, t: fs.statSync(path.join(dir, x)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const old of files.slice(20)) fs.rmSync(path.join(dir, old.x), { force: true })
  } catch (e) { /* 清理失败不影响播放 */ }
  return meta
}

function audioFile(root, sid, id) {
  const last = lastOut(root, sid)
  if (!last || String(last.id) !== String(id)) return null
  return last
}

/** 保留一条音频：复制到 voice-out/_kept/，定期清理不会碰它。 */
function keepVoiceOut(root, sid, id) {
  const audio = audioFile(root, sid, id)
  if (!audio) throw new Error('找不到这条语音，可能已经被清理')
  const dir = path.join(root, 'voice-out', '_kept')
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const base = path.basename(audio.file)
  const dest = path.join(dir, stamp + '-' + base)
  fs.copyFileSync(audio.file, dest)
  const meta = path.join(dir, stamp + '-' + base + '.json')
  fs.writeFileSync(meta, JSON.stringify({ ...audio, keptAt: new Date().toISOString(), path: dest }, null, 2), 'utf8')
  return { path: dest, meta, file: base }
}

/** 定期清理：每个会话保留最近 keepPerSession 个，超过 maxAgeDays 天的也删；_kept 不碰。 */
function cleanupVoiceOut(root, options = {}) {
  const keepPerSession = Math.max(1, Number(options.keepPerSession) || 20)
  const maxAgeDays = Math.max(0, Number(options.maxAgeDays ?? 7))
  const base = path.join(root, 'voice-out')
  const result = { removed: 0, sessions: 0 }
  if (!fs.existsSync(base)) return result
  const cutoff = maxAgeDays > 0 ? Date.now() - maxAgeDays * 24 * 60 * 60 * 1000 : 0
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('_')) continue // _kept
    const dir = path.join(base, entry.name)
    let files = []
    try {
      files = fs.readdirSync(dir)
        .filter((x) => /\.(mp3|wav)$/i.test(x))
        .map((x) => {
          const full = path.join(dir, x)
          return { x, full, t: fs.statSync(full).mtimeMs }
        })
        .sort((a, b) => b.t - a.t)
    } catch (e) { continue }
    result.sessions++
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      if (i >= keepPerSession || (cutoff > 0 && file.t < cutoff)) {
        try { fs.rmSync(file.full, { force: true }); result.removed++ } catch (e) { /* ignore */ }
      }
    }
    try {
      const last = lastOut(root, entry.name)
      if (last && !fs.existsSync(last.file)) fs.rmSync(path.join(dir, 'last.json'), { force: true })
    } catch (e) { /* ignore */ }
  }
  return result
}

/** 只接受 http(s) 地址；空/写错时回到官方地址，避免把网页地址塞进模型字段。 */
function normalizeBreezeBase(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '')
  if (!raw) return BREEZE_API
  try {
    const u = new URL(raw)
    if (u.protocol === 'http:' || u.protocol === 'https:') return raw
  } catch (e) { /* ignore */ }
  return BREEZE_API
}

/** Breeze 目前只有两个 TTS 2 模型；模型字段不接收 URL。 */
function normalizeBreezeModel(value) {
  const model = String(value || '').trim()
  if (!model) return BREEZE_DEFAULT_MODEL
  return /^breeze-tts-2(-multilingual)?$/.test(model) ? model : BREEZE_DEFAULT_MODEL
}

function normalizeProvider(p) {
  return p === 'breeze' ? 'breeze' : 'deepseek'
}

function readState(root) {
  let v = {}
  try { v = JSON.parse(fs.readFileSync(statePath(root), 'utf8')) || {} } catch (e) { /* 没配过 */ }
  return {
    enabled: !!v.enabled,
    // 老状态只有 enabled/voice_id，没有 provider —— 默认继续用 DeepSeek
    provider: normalizeProvider(v.provider),
    voice_id: DEEPSEEK_VOICES.includes(v.voice_id) ? v.voice_id : 'stella',
    breeze_voice_id: typeof v.breeze_voice_id === 'string' ? v.breeze_voice_id.trim().slice(0, 80) : '',
    breeze_model: normalizeBreezeModel(v.breeze_model),
    breeze_base: normalizeBreezeBase(v.breeze_base),
    breeze_guidance: Math.min(10, Math.max(1, Number(v.breeze_guidance) || 2)),
    breeze_instructions: typeof v.breeze_instructions === 'string' ? v.breeze_instructions.trim().slice(0, 300) : '',
  }
}

function writeState(root, patch) {
  const cur = readState(root)
  if (patch && typeof patch.enabled === 'boolean') cur.enabled = patch.enabled
  if (patch && (patch.provider === 'breeze' || patch.provider === 'deepseek')) cur.provider = patch.provider
  if (patch && DEEPSEEK_VOICES.includes(patch.voice_id)) cur.voice_id = patch.voice_id
  if (patch && typeof patch.breeze_voice_id === 'string') cur.breeze_voice_id = patch.breeze_voice_id.trim().slice(0, 80)
  if (patch && typeof patch.breeze_model === 'string') {
    cur.breeze_model = normalizeBreezeModel(patch.breeze_model)
  }
  if (patch && typeof patch.breeze_base === 'string') {
    cur.breeze_base = normalizeBreezeBase(patch.breeze_base)
  }
  if (patch && patch.breeze_guidance !== undefined) {
    const n = Number(patch.breeze_guidance)
    cur.breeze_guidance = Number.isFinite(n) ? Math.min(10, Math.max(1, n)) : 2
  }
  if (patch && typeof patch.breeze_instructions === 'string') {
    cur.breeze_instructions = patch.breeze_instructions.trim().slice(0, 300)
  }
  cur.updatedAt = new Date().toISOString()
  try {
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(statePath(root), JSON.stringify(cur, null, 2))
  } catch (e) { /* ignore */ }
  return cur
}

function localDay() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

function heartEntries(app, day) {
  try {
    if (!app || !app.heart || typeof app.heart.entriesFor !== 'function') return []
    const rows = app.heart.entriesFor(day || localDay()) || []
    return rows.map((r) => String((r && r.text) || '').trim()).filter(Boolean)
  } catch (e) {
    return []
  }
}

/**
 * 按句末标点切成 ≤max 的块。
 * Breeze 单次上限 1000 字符，硬截会把一句话劈成两半，所以优先在标点处断。
 */
function chunkText(text, max) {
  const s = String(text || '').replace(/^\s+/, '')
  if (!s.trim()) return []
  const parts = s.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [s]
  const out = []
  let buf = ''
  for (const raw of parts) {
    const p = raw.replace(/^\s+/, '')
    if (!p.trim()) continue
    if (p.length > max) {
      // 单句就超上限（没标点的长段落）：只能硬切
      if (buf) { out.push(buf); buf = '' }
      for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max))
      continue
    }
    if ((buf + p).length > max) {
      if (buf) out.push(buf)
      buf = p
    } else {
      buf += p
    }
  }
  if (buf) out.push(buf)
  return out.filter((x) => x.trim())
}

/** 读 16-bit PCM WAV；Breeze/DeepSeek 都返回 RIFF WAVE。 */
function parseWav(buf) {
  if (!buf || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF'
    || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是有效的 WAV')
  }
  let offset = 12
  let fmt = null
  let pcm = null
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (body + size > buf.length) break
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      pcm = buf.subarray(body, body + size)
    }
    offset = body + size + (size % 2)
  }
  if (!fmt || !pcm) throw new Error('WAV 缺少 fmt/data')
  return { fmt, pcm }
}

function wavSilence(fmt, seconds) {
  const bytes = Math.max(0, Math.round(fmt.sampleRate * fmt.channels * (fmt.bits / 8) * seconds))
  return Buffer.alloc(bytes)
}

function buildWav(pcm, fmt) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(fmt.audioFormat || 1, 20)
  header.writeUInt16LE(fmt.channels, 22)
  header.writeUInt32LE(fmt.sampleRate, 24)
  header.writeUInt32LE(fmt.sampleRate * fmt.channels * (fmt.bits / 8), 28)
  header.writeUInt16LE(fmt.channels * (fmt.bits / 8), 32)
  header.writeUInt16LE(fmt.bits, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

/** 末尾补 0.4 秒静音，避免播放器在最后一个字上提前结束。 */
function padWavTail(buf, seconds = 0.4) {
  const wav = parseWav(buf)
  return buildWav(Buffer.concat([wav.pcm, wavSilence(wav.fmt, seconds)]), wav.fmt)
}

async function ttsDeepseek(text, voice, root) {
  const key = deepseekKey(root)
  if (!key) throw new Error('没读到 DEEPSEEK_API_KEY')
  const voiceId = DEEPSEEK_VOICES.includes(voice) ? voice : 'stella'
  const r = await fetch(DEEPSEEK_TTS, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: String(text || '').slice(0, 8000),
      voice_id: voiceId,
      format: 'wav',
      filter_markdown: true,
    }),
  })
  if (!r.ok) {
    let msg = ''
    try { msg = (await r.text()).slice(0, 300) } catch (e) { /* ignore */ }
    throw new Error('TTS HTTP ' + r.status + ': ' + msg)
  }
  const buf = Buffer.from(await r.arrayBuffer())
  if (!buf.length) throw new Error('TTS 返回空音频')
  let padded = buf
  try { padded = padWavTail(buf, 0.4) } catch (e) { /* 非标准 WAV 就不补 */ }
  return { buf: padded, mime: 'audio/wav' }
}

function breezeError(status, body) {
  const tail = body ? '：' + String(body).slice(0, 200) : ''
  if (status === 401 || status === 403) return new Error('Breeze key 无效或没权限（' + status + '）' + tail)
  if (status === 429) return new Error('Breeze 返回 429：免费积分用完了或并发超限——积分要每天在网页手动领' + tail)
  if (status === 422) {
    return new Error('Breeze 拒绝了这次请求（422）：检查 voice_id 是否复制完整、模型是否 breeze-tts-2 / breeze-tts-2-multilingual；模型字段不是 API 地址' + tail)
  }
  return new Error('Breeze HTTP ' + status + tail)
}

async function ttsBreeze(text, st, root, override = {}) {
  const key = breezeKey(root)
  if (!key) throw new Error('没读到 BREEZE_API_KEY')
  const voiceId = String(st.breeze_voice_id || '').trim()
  if (!voiceId) throw new Error('还没填 Breeze 的 voice_id（去 Breeze 工作台选一个音色，复制 voc_ 或 brz_ 开头的 id）')
  const model = normalizeBreezeModel(st.breeze_model)
  const base = normalizeBreezeBase(st.breeze_base)
  const hasOverride = !!(override && Object.prototype.hasOwnProperty.call(override, 'instructions'))
  const instructions = String(hasOverride ? (override.instructions || '') : (st.breeze_instructions || '')).trim().slice(0, 1000)
  const guidance = Math.min(10, Math.max(1, Number(override && override.guidance_scale) || Number(st.breeze_guidance) || 2))

  const chunks = chunkText(String(text || ''), BREEZE_CHUNK)
  if (!chunks.length) throw new Error('要念的文本为空')

  const parts = []
  let fmt = null
  for (const chunk of chunks) {
    const url = base + '/text-to-speech/' + encodeURIComponent(voiceId)
      + '?output_format=wav_24000'
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: chunk,
        ...(model ? { model_id: model } : {}),
        ...(instructions ? {
          instructions,
          voice_settings: { guidance_scale: guidance },
        } : {}),
      }),
    })
    if (!r.ok) {
      let msg = ''
      try { msg = await r.text() } catch (e) { /* ignore */ }
      throw breezeError(r.status, msg)
    }
    const buf = Buffer.from(await r.arrayBuffer())
    if (!buf.length) throw new Error('Breeze 返回空音频')
    const wav = parseWav(buf)
    if (!fmt) fmt = wav.fmt
    if (parts.length) parts.push(wavSilence(fmt, 0.25))
    parts.push(wav.pcm)
  }
  parts.push(wavSilence(fmt, 0.4))
  return { buf: buildWav(Buffer.concat(parts), fmt), mime: 'audio/wav' }
}

/**
 * 统一入口：按当前 provider 合成。
 * Breeze 失败且本机有 DeepSeek key 时自动回落，并把原因带回去（UI 会提示，不静默）。
 */
async function ttsAudio(text, st, root, override = {}) {
  const provider = normalizeProvider(st && st.provider)
  if (provider === 'breeze') {
    try {
      const r = await ttsBreeze(text, st, root, override)
      return { ...r, provider: 'breeze', fallback: false, note: '' }
    } catch (e) {
      const reason = (e && e.message) ? e.message : String(e)
      if (!deepseekKey(root)) throw e
      const r = await ttsDeepseek(text, st && st.voice_id, root)
      return { ...r, provider: 'deepseek', fallback: true, note: 'Breeze 失败，已回落 DeepSeek：' + reason }
    }
  }
  const r = await ttsDeepseek(text, st && st.voice_id, root)
  return { ...r, provider: 'deepseek', fallback: false, note: '' }
}

/** 当前 provider 是否具备"能出声"的条件 */
function readyOf(st, root) {
  if (normalizeProvider(st.provider) === 'breeze') {
    return !!(breezeKey(root) && String(st.breeze_voice_id || '').trim())
  }
  return !!deepseekKey(root)
}

function readBody(req, limit) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > (limit || 200000)) {
        req.destroy()
        resolve({})
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch (e) { resolve({}) }
    })
    req.on('error', () => resolve({}))
  })
}

function sendJson(res, code, obj) {
  if (res.headersSent) { try { res.end() } catch (e) {} return }
  const b = Buffer.from(JSON.stringify(obj), 'utf8')
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(b.length))
  res.setHeader('Cache-Control', 'no-store')
  res.end(b)
}

function sendAudio(res, out) {
  if (res.headersSent) { try { res.end() } catch (e) {} return }
  res.statusCode = 200
  res.setHeader('Content-Type', (out && out.mime) || 'audio/wav')
  res.setHeader('Content-Length', String(out.buf.length))
  res.setHeader('Cache-Control', 'no-store')
  // 让页面知道这声音是谁出的、有没有回落；note 里可能有中文，走 base64 避免头编码问题
  res.setHeader('X-Voice-Provider', String((out && out.provider) || 'unknown'))
  res.setHeader('X-Voice-Fallback', out && out.fallback ? '1' : '0')
  if (out && out.note) {
    res.setHeader('X-Voice-Note-B64', Buffer.from(String(out.note), 'utf8').toString('base64'))
  }
  res.end(out.buf)
}

async function handle(req, res, url, app, rootArg) {
  const root = dataRoot(rootArg)

  // ── 会话语音开关 / 朗读结果 ──────────────────────────
  if (url.pathname === '/api/voice/session') {
    const sid = String(url.searchParams.get('session') || '').trim()
    if (req.method === 'GET') {
      if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
      sendJson(res, 200, { ok: true, ...sessionVoiceState(root, sid) })
      return
    }
    if (req.method === 'POST') {
      try {
        const body = await readBody(req)
        const bodySid = String((body && body.session) || sid || '').trim()
        if (!bodySid) throw new Error('缺少 session')
        const mode = (body && body.mode) || ((body && body.enabled) ? 'auto' : 'off')
        setSessionVoiceMode(root, bodySid, mode)
        sendJson(res, 200, { ok: true, ...sessionVoiceState(root, bodySid) })
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e && e.message ? e.message : String(e) })
      }
      return
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return
  }

  if (url.pathname === '/api/voice/session/out') {
    const sid = String(url.searchParams.get('session') || '').trim()
    if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
    const after = String(url.searchParams.get('after') || '')
    const last = lastOut(root, sid)
    if (!last || String(last.id) === after) {
      sendJson(res, 200, { ok: true, item: null, lastId: last ? String(last.id) : '' })
      return
    }
    sendJson(res, 200, {
      ok: true,
      item: {
        id: String(last.id),
        text: String(last.text || ''),
        provider: String(last.provider || ''),
        fallback: !!last.fallback,
        note: String(last.note || ''),
        at: String(last.at || ''),
        url: '/api/voice/session/audio?session=' + encodeURIComponent(sid)
          + '&id=' + encodeURIComponent(String(last.id)),
        mime: String(last.mime || 'audio/mpeg'),
      },
      lastId: String(last.id),
    })
    return
  }

  if (url.pathname === '/api/voice/session/audio') {
    const sid = String(url.searchParams.get('session') || '').trim()
    const id = String(url.searchParams.get('id') || '').trim()
    const audio = sid && id ? audioFile(root, sid, id) : null
    if (!audio) { res.statusCode = 404; res.end('not found'); return }
    try {
      const buf = fs.readFileSync(audio.file)
      res.setHeader('Content-Type', audio.mime || 'audio/mpeg')
      res.setHeader('Content-Length', String(buf.length))
      res.setHeader('Cache-Control', 'no-store')
      res.end(buf)
    } catch (e) {
      res.statusCode = 500
      res.end('audio read failed')
    }
    return
  }

  if (url.pathname === '/api/voice/session/keep' && req.method === 'POST') {
    try {
      const body = await readBody(req)
      const sid = String((body && body.session) || '').trim()
      const id = String((body && body.id) || '').trim()
      if (!sid || !id) throw new Error('缺少 session/id')
      sendJson(res, 200, { ok: true, ...keepVoiceOut(root, sid, id) })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e && e.message ? e.message : String(e) })
    }
    return
  }

  if (url.pathname === '/api/voice') {
    const st = readState(root)
    if (req.method === 'GET') {
      const keyInfo = breezeKeyInfo(root)
      sendJson(res, 200, {
        ok: true,
        ...st,
        configured: readyOf(st, root),
        deepseek_configured: !!deepseekKey(root),
        breeze_configured: !!breezeKey(root),
        breeze_key_source: keyInfo.source,
        breeze_key_file: keyInfo.file || path.join(root, 'breeze-key.txt'),
        breeze_base_default: BREEZE_API,
        breeze_chunk: BREEZE_CHUNK,
        voice_out_dir: path.join(root, 'voice-out'),
        voice_keep_dir: path.join(root, 'voice-out', '_kept'),
        diaryToday: heartEntries(app).length,
      })
      return
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      let keyAction = ''
      try {
        if (body && typeof body.breeze_key === 'string' && body.breeze_key.trim()) {
          saveKeyFile(root, 'breeze-key.txt', body.breeze_key)
          keyAction = 'saved'
        } else if (body && body.breeze_key_clear === true) {
          clearKeyFile(root, 'breeze-key.txt')
          keyAction = 'cleared'
        }
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e && e.message ? e.message : String(e) })
        return
      }
      const st2 = writeState(root, body)
      const keyInfo = breezeKeyInfo(root)
      sendJson(res, 200, {
        ok: true,
        ...st2,
        configured: readyOf(st2, root),
        deepseek_configured: !!deepseekKey(root),
        breeze_configured: !!breezeKey(root),
        breeze_key_source: keyInfo.source,
        breeze_key_file: keyInfo.file || path.join(root, 'breeze-key.txt'),
        breeze_base_default: BREEZE_API,
        key_action: keyAction,
      })
      return
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
    return
  }

  if (url.pathname === '/api/voice/preview' && req.method === 'POST') {
    const st = readState(root)
    if (!st.enabled) { sendJson(res, 403, { ok: false, error: '先开启语音合成' }); return }
    if (!readyOf(st, root)) {
      sendJson(res, 503, {
        ok: false,
        error: st.provider === 'breeze'
          ? 'Breeze 还没配好：需要 key（breeze-key.txt）和 voice_id'
          : '没读到 DEEPSEEK_API_KEY',
      })
      return
    }
    const body = await readBody(req)
    const text = String((body && body.text) || '').trim()
    if (!text) { sendJson(res, 400, { ok: false, error: '试听文本为空' }); return }
    // 试听允许临时选 DeepSeek 音色；换了音色不写回状态
    const stNow = DEEPSEEK_VOICES.includes(body && body.voice_id)
      ? { ...st, voice_id: body.voice_id }
      : st
    try {
      sendAudio(res, await ttsAudio(text, stNow, root))
    } catch (e) {
      sendJson(res, 502, { ok: false, error: e && e.message ? e.message : String(e) })
    }
    return
  }

  if (url.pathname === '/api/voice/diary' && req.method === 'POST') {
    const st = readState(root)
    if (!st.enabled) { sendJson(res, 403, { ok: false, error: '先开启语音合成' }); return }
    if (!readyOf(st, root)) {
      sendJson(res, 503, {
        ok: false,
        error: st.provider === 'breeze'
          ? 'Breeze 还没配好：需要 key（breeze-key.txt）和 voice_id'
          : '没读到 DEEPSEEK_API_KEY',
      })
      return
    }
    const entries = heartEntries(app)
    if (!entries.length) { sendJson(res, 404, { ok: false, error: '今天还没有写心路历程' }); return }
    try {
      const text = '今天的心路历程。\n' + entries.join('\n')
      let instruction = ''
      try {
        const speechCore = require(path.join(__dirname, '..', '..', 'src', 'voice-speech.js'))
        instruction = speechCore.inferInstruction(text)
      } catch (e) { /* 情绪推断失败就中性读 */ }
      sendAudio(res, await ttsAudio(text, st, root, { instructions: instruction || '自然，平稳' }))
    } catch (e) {
      sendJson(res, 502, { ok: false, error: e && e.message ? e.message : String(e) })
    }
    return
  }

  sendJson(res, 404, { ok: false, error: 'not found' })
}

module.exports = {
  handle,
  cleanupVoiceOut,
  keepVoiceOut,
  // 单测用；生产路径只走 handle
  _test: { readState, writeState, ttsAudio, chunkText, statePath, readyOf, deepseekKey, breezeKey, normalizeBreezeBase, normalizeBreezeModel, saveKeyFile, clearKeyFile, sessionKey, sessionVoiceMode, sessionVoiceEnabled, setSessionVoice, setSessionVoiceMode, sessionVoiceState, writeVoiceOut, lastOut, audioFile, cleanupVoiceOut, keepVoiceOut },
}
