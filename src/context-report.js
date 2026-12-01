/**
 * context-report.js — 只读分析当前 DSH 会话的上下文构成与缓存命中线索。
 *
 * 不修改任何消息、工具结果或缓存；只读 token meter、session projections、
 * request header 和最近的 session events。
 */
const crypto = require('node:crypto')

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key])
    return out
  }
  return value
}

function hash(value) {
  try {
    return crypto.createHash('sha1').update(JSON.stringify(stable(value))).digest('hex').slice(0, 12)
  } catch {
    return ''
  }
}

function messageText(msg) {
  if (!msg) return ''
  if (typeof msg.content === 'string') return msg.content
  if (!Array.isArray(msg.content)) return ''
  let out = ''
  for (const block of msg.content) {
    if (block && block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

function tokenOf(meter, msg) {
  try {
    if (meter && typeof meter.estimateMessage === 'function') {
      const n = meter.estimateMessage(msg)
      if (typeof n === 'number' && Number.isFinite(n)) return Math.max(0, Math.round(n))
    }
  } catch { /* fall through */ }
  return Math.ceil(messageText(msg).length / 4)
}

function usageBuckets(usage) {
  const b = usage && usage.last && usage.last.buckets
  if (!b) return null
  return {
    uncachedInputTokens: Number(b.uncachedInputTokens) || 0,
    cacheReadTokens: Number(b.cacheReadTokens) || 0,
    cacheWriteTokens: Number(b.cacheWriteTokens) || 0,
    outputTokens: Number(b.outputTokens) || 0,
  }
}

function cacheVerdict(buckets) {
  if (!buckets) {
    return { status: 'unknown', hitRatio: null, reason: '没有 provider usage 样本' }
  }
  const prompt = buckets.uncachedInputTokens + buckets.cacheReadTokens + buckets.cacheWriteTokens
  if (prompt <= 0) {
    return { status: 'unknown', hitRatio: null, reason: 'prompt token 为 0' }
  }
  const cacheReported = buckets.cacheReadTokens + buckets.cacheWriteTokens > 0
  const hitRatio = buckets.cacheReadTokens / prompt
  if (!cacheReported) {
    return { status: 'unknown', hitRatio, reason: 'provider 没有返回 cache 字段，无法判断' }
  }
  if (hitRatio >= 0.8) return { status: 'hit', hitRatio, reason: 'cacheRead 占 prompt 的 80% 以上' }
  if (hitRatio >= 0.3) return { status: 'partial', hitRatio, reason: '部分前缀命中，可能有历史改写或新增内容' }
  return { status: 'miss', hitRatio, reason: 'cacheRead 占比低，前缀可能被打断' }
}

function summarizeMessages(messages, meter, top, previewChars) {
  const roles = new Map()
  const items = []
  let toolCount = 0
  let toolChars = 0
  let spilled = 0
  let trimmed = 0

  messages.forEach((msg, index) => {
    const role = msg && msg.role ? String(msg.role) : 'unknown'
    const text = messageText(msg)
    const tokens = tokenOf(meter, msg)
    const chars = text.length
    const entry = { index, role, tokens, chars }
    if (previewChars > 0 && text) entry.preview = text.slice(0, previewChars)
    items.push(entry)

    const r = roles.get(role) || { role, count: 0, tokens: 0, chars: 0 }
    r.count += 1
    r.tokens += tokens
    r.chars += chars
    roles.set(role, r)

    if (role === 'tool') {
      toolCount += 1
      toolChars += chars
      if (/Omitted \d+ bytes\. Full formatted result stored at:|output truncated; full output:/i.test(text)) spilled += 1
      if (/tool result trimmed|tool result middle pruned/i.test(text)) trimmed += 1
    }
  })

  const totalTokens = items.reduce((n, x) => n + x.tokens, 0)
  const roleList = [...roles.values()]
    .map((r) => ({ ...r, share: totalTokens > 0 ? r.tokens / totalTokens : 0 }))
    .sort((a, b) => b.tokens - a.tokens)

  return {
    count: messages.length,
    totalTokens,
    roles: roleList,
    toolResults: { count: toolCount, chars: toolChars, spilled, trimmed },
    largest: items
      .slice()
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, Math.max(1, top)),
  }
}

function summarizeHeader(header) {
  if (!header) return { present: false }
  const config = header.config || {}
  const tools = Array.isArray(header.tools) ? header.tools : []
  const names = tools.map((t) => (t && (t.name || t.function?.name)) || '').filter(Boolean)
  return {
    present: true,
    provider: config.provider || null,
    model: config.model || null,
    tools: names.length,
    toolsHash: hash(names),
    hash: hash(header),
  }
}

function summarizeEvents(events) {
  const headers = []
  const counts = {
    requestHeaders: 0,
    compactions: 0,
    developerMessages: 0,
    imageOffloads: 0,
  }
  for (const event of events || []) {
    if (!event) continue
    if (event.type === 'request/header') {
      counts.requestHeaders += 1
      if (event.data && event.data.header) headers.push(event.data.header)
    } else if (event.type === 'compaction/prune') {
      counts.compactions += 1
    } else if (event.type === 'developer/message') {
      counts.developerMessages += 1
    } else if (event.type === 'image/offload') {
      counts.imageOffloads += 1
    }
  }
  const hashes = headers.map(hash)
  const lastToolsHashes = headers.map((h) => hash((h && h.tools ? h.tools : []).map((t) => (t && t.name) || '')))
  return {
    counts,
    headerChanged: hashes.length >= 2 && hashes[hashes.length - 1] !== hashes[hashes.length - 2],
    toolsChanged: lastToolsHashes.length >= 2 && lastToolsHashes[lastToolsHashes.length - 1] !== lastToolsHashes[lastToolsHashes.length - 2],
    lastHeaderHash: hashes.length ? hashes[hashes.length - 1] : null,
  }
}

function buildContextReport(input = {}) {
  const messages = Array.isArray(input.messages) ? input.messages : []
  const meter = input.meter
  const top = Math.min(30, Math.max(1, Number(input.top) || 8))
  const previewChars = Math.min(200, Math.max(0, Number(input.previewChars) || 0))
  const stats = summarizeMessages(messages, meter, top, previewChars)
  const buckets = usageBuckets(input.usage)
  const cache = cacheVerdict(buckets)
  const header = summarizeHeader(input.header)
  const recent = summarizeEvents(input.events)

  const pressure = input.pressure || {}
  const measurement = input.measurement || {}
  const contextWindow = Number(pressure.contextWindow) || null
  const pressureTokens = Number(pressure.pressureTokens) || null
  const projectedTokens = Number(pressure.projectedTokens) || null
  const surfaceTokens = Number(pressure.surfaceTokens) || Number(measurement.surfaceTokens) || null
  const measuredTotalTokens = Number(measurement.totalTokens) || null
  const occupancy = contextWindow && projectedTokens ? projectedTokens / contextWindow : null

  const candidates = []
  if (cache.status === 'miss' || cache.status === 'partial') {
    if (recent.headerChanged) candidates.push('request header 与上一次不同：模型/参数/tool schema 变了')
    if (recent.toolsChanged) candidates.push('tool 列表变了：工具目录变更会重开缓存系列')
    if (recent.counts.compactions > 0) candidates.push('最近有 compaction/prune：历史被替换')
    if (recent.counts.developerMessages > 0) candidates.push('最近有 developer/message：工具增删记录')
    if (recent.counts.imageOffloads > 0) candidates.push('最近有 image/offload：图片投影变了')
    if (!candidates.length) candidates.push('没有明显的历史改写事件；可能是缓存 TTL、provider 侧或新增内容过多')
  }

  const warnings = []
  if (cache.status === 'unknown') warnings.push(cache.reason)
  if (stats.toolResults.spilled > 0) warnings.push(`检测到 ${stats.toolResults.spilled} 条 spill 预览；完整内容不在主上下文`)
  if (stats.toolResults.trimmed > 0) warnings.push(`检测到 ${stats.toolResults.trimmed} 条视图裁剪标记`)
  if (occupancy !== null && occupancy >= 0.8) warnings.push('上下文占用已超过 80%，可能接近 compaction 阈值')
  if (contextWindow && measuredTotalTokens && measuredTotalTokens > contextWindow) warnings.push('测量值超过 contextWindow，检查模型窗口配置')

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    context: {
      contextWindow,
      pressureTokens,
      projectedTokens,
      surfaceTokens,
      measuredTotalTokens,
      occupancy,
      remaining: contextWindow && projectedTokens ? Math.max(0, contextWindow - projectedTokens) : null,
    },
    cache: {
      status: cache.status,
      hitRatio: cache.hitRatio,
      reason: cache.reason,
      lastUsage: buckets,
      totals: input.usage && input.usage.totals ? input.usage.totals : null,
      candidates,
    },
    messages: stats,
    recent,
    header,
    warnings,
  }
}

module.exports = { buildContextReport, cacheVerdict, summarizeMessages, summarizeEvents, summarizeHeader, hash }