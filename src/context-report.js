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

function cacheHealth(samples) {
  const list = Array.isArray(samples) ? samples : []
  const valid = list.filter((s) => s && s.cacheReported)
  if (!valid.length) {
    return { status: 'unknown', label: '未知', hitRatio: null, cliffCount: 0, cliffs: [], reason: '没有 provider cache 字段' }
  }
  const cliffs = []
  for (let i = 1; i < list.length; i += 1) {
    const prev = list[i - 1]
    const curr = list[i]
    if (!prev || !curr || !prev.cacheReported || !curr.cacheReported) continue
    const drop = prev.hitRatio - curr.hitRatio
    if (drop >= 0.5) {
      cliffs.push({
        turn: curr.turn,
        step: curr.step,
        from: prev.hitRatio,
        to: curr.hitRatio,
        drop,
      })
    }
  }
  const last = valid[valid.length - 1]
  const lastKey = String(last.turn) + ':' + String(last.step)
  const lastCliff = cliffs.length ? cliffs[cliffs.length - 1] : null
  const lastIsCliff = lastCliff && String(lastCliff.turn) + ':' + String(lastCliff.step) === lastKey
  let status = 'miss'
  if (list.length < 5) status = 'warm'
  else if (lastIsCliff) status = 'cliff'
  else if (last.hitRatio >= 0.95) status = 'ok'
  else if (last.hitRatio >= 0.6) status = 'drift'
  const labels = { ok: '正常', warm: '预热', drift: '漂移', miss: '未命中', cliff: '断崖', unknown: '未知' }
  const reasons = {
    ok: 'cacheRead 占 prompt 的 95% 以上',
    warm: '会话样本不足 5 次，缓存还在建立',
    drift: '命中率 60%–95%，前缀可能被部分改写',
    miss: '命中率低于 60%，缓存基本断了',
    cliff: '最近一次命中率单步下跌超过 50 个点',
    unknown: '没有 provider cache 字段',
  }
  return {
    status,
    label: labels[status],
    hitRatio: last.hitRatio,
    cliffCount: cliffs.length,
    cliffs: cliffs.slice(-8),
    reason: reasons[status],
  }
}

function summarizeEvents(events) {
  const headers = []
  const samples = new Map()
  const toolAdds = new Set()
  const toolRemoves = new Set()
  const systemUpdates = []
  const counts = {
    requestHeaders: 0,
    compactions: 0,
    developerMessages: 0,
    imageOffloads: 0,
    requestContexts: 0,
  }
  for (const event of events || []) {
    if (!event) continue
    if (event.type === 'request/header') {
      counts.requestHeaders += 1
      if (event.data && event.data.header) {
        headers.push({ header: event.data.header, reason: event.data.reason || '', time: Number(event.time) || 0 })
      }
    } else if (event.type === 'compaction/prune') {
      counts.compactions += 1
    } else if (event.type === 'developer/message') {
      counts.developerMessages += 1
      const blocks = event.data && event.data.message && Array.isArray(event.data.message.content)
        ? event.data.message.content
        : []
      for (const block of blocks) {
        if (block && block.type === 'tool-addition' && block.toolName) toolAdds.add(String(block.toolName))
        if (block && block.type === 'tool-removal' && block.toolName) toolRemoves.add(String(block.toolName))
      }
    } else if (event.type === 'request/context') {
      counts.requestContexts += 1
      if (event.data && event.data.systemPromptUpdate !== undefined) {
        systemUpdates.push({
          time: Number(event.time) || 0,
          hash: hash(event.data.systemPromptUpdate),
        })
      }
    } else if (event.type === 'image/offload') {
      counts.imageOffloads += 1
    }
    if ((event.type === 'assistant/message' || event.type === 'assistant/attempt') && event.data && event.data.usage) {
      const u = event.data.usage
      if (Number.isFinite(Number(u.inputTokens))) {
        const buckets = {
          uncachedInputTokens: Number(u.inputTokens) || 0,
          cacheReadTokens: Number(u.cacheReadTokens) || 0,
          cacheWriteTokens: Number(u.cacheWriteTokens) || 0,
          outputTokens: Number(u.outputTokens) || 0,
        }
        const prompt = buckets.uncachedInputTokens + buckets.cacheReadTokens + buckets.cacheWriteTokens
        const cacheReported = buckets.cacheReadTokens + buckets.cacheWriteTokens > 0
        const hitRatio = prompt > 0 ? buckets.cacheReadTokens / prompt : 0
        const key = String(event.data.turn) + ':' + String(event.data.step)
        samples.set(key, {
          turn: event.data.turn,
          step: event.data.step,
          time: Number(event.time) || 0,
          buckets,
          cacheReported,
          hitRatio,
        })
      }
    }
  }
  const headerHashes = headers.map((x) => hash(x.header))
  const toolNameLists = headers.map((x) => (x.header && Array.isArray(x.header.tools) ? x.header.tools : []).map((t) => (t && t.name) || ''))
  const toolHashes = toolNameLists.map(hash)
  const lastHeaders = headers.slice(-2)
  const idleMs = lastHeaders.length >= 2 && lastHeaders[1].time && lastHeaders[0].time
    ? Math.max(0, lastHeaders[1].time - lastHeaders[0].time)
    : null
  const lastSystem = systemUpdates.length ? systemUpdates[systemUpdates.length - 1] : null
  const prevSystem = systemUpdates.length >= 2 ? systemUpdates[systemUpdates.length - 2] : null
  const sampleList = [...samples.values()]
    .sort((a, b) => (a.time - b.time) || (Number(a.turn) - Number(b.turn)) || (Number(a.step) - Number(b.step)))
    .slice(-20)
  return {
    counts,
    headerChanged: headerHashes.length >= 2 && headerHashes[headerHashes.length - 1] !== headerHashes[headerHashes.length - 2],
    toolsChanged: toolHashes.length >= 2 && toolHashes[toolHashes.length - 1] !== toolHashes[toolHashes.length - 2],
    systemPromptChanged: !!(lastSystem && (!prevSystem || lastSystem.hash !== prevSystem.hash)),
    headerReason: headers.length ? headers[headers.length - 1].reason : '',
    idleMs,
    lastHeaderHash: headerHashes.length ? headerHashes[headerHashes.length - 1] : null,
    toolAdds: [...toolAdds],
    toolRemoves: [...toolRemoves],
    systemPromptUpdateHash: lastSystem ? lastSystem.hash : null,
    samples: sampleList,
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
  const health = cacheHealth(recent.samples)

  const pressure = input.pressure || {}
  const measurement = input.measurement || {}
  const contextWindow = Number(pressure.contextWindow) || null
  const pressureTokens = Number(pressure.pressureTokens) || null
  const projectedTokens = Number(pressure.projectedTokens) || null
  const surfaceTokens = Number(pressure.surfaceTokens) || Number(measurement.surfaceTokens) || null
  const measuredTotalTokens = Number(measurement.totalTokens) || null
  const occupancy = contextWindow && projectedTokens ? projectedTokens / contextWindow : null
  const idleMinutes = recent.idleMs === null ? null : Math.round(recent.idleMs / 60000)

  const candidates = []
  if (health.cliffCount > 0) candidates.push(`检测到 ${health.cliffCount} 次 cache hit 断崖（单步下跌 ≥ 50 个点）`)
  if (recent.headerReason === 'change') candidates.push('request/header reason=change：模型、工具或请求参数变了')
  if (recent.headerReason === 'series') candidates.push('request/header reason=series：surface generation 变了（压缩/投影/插件改写历史）')
  if (recent.toolsChanged) candidates.push('tool 列表变了：工具目录变更会重开缓存系列')
  if (recent.toolAdds.length) candidates.push('工具加入：' + recent.toolAdds.join(', '))
  if (recent.toolRemoves.length) candidates.push('工具移除：' + recent.toolRemoves.join(', '))
  if (recent.systemPromptChanged) candidates.push('system prompt 最近有更新')
  if (recent.counts.compactions > 0) candidates.push('最近有 compaction/prune：历史被替换')
  if (recent.counts.imageOffloads > 0) candidates.push('最近有 image/offload：图片投影变了')
  if (idleMinutes !== null && idleMinutes >= 5) candidates.push(`距上次请求约 ${idleMinutes} 分钟；可能超过 provider 缓存 TTL`)
  if ((cache.status === 'miss' || cache.status === 'partial' || health.status === 'cliff') && !candidates.length) {
    candidates.push('本地没有发现明显的前缀变化；可能是 provider 侧未命中、TTL 或缓存不可用')
  }

  const warnings = []
  if (health.status === 'unknown') warnings.push(health.reason)
  if (health.cliffCount > 0) warnings.push(`本会话已记录 ${health.cliffCount} 次缓存断崖`)
  if (idleMinutes !== null && idleMinutes >= 60) warnings.push(`距上次请求约 ${idleMinutes} 分钟，缓存可能已过期`)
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
      idleMinutes,
    },
    cache: {
      status: cache.status,
      health,
      hitRatio: cache.hitRatio,
      reason: cache.reason,
      lastUsage: buckets,
      totals: input.usage && input.usage.totals ? input.usage.totals : null,
      samples: recent.samples,
      cliffCount: health.cliffCount,
      candidates,
    },
    messages: stats,
    recent,
    header,
    warnings,
  }
}

module.exports = { buildContextReport, cacheVerdict, cacheHealth, summarizeMessages, summarizeEvents, summarizeHeader, hash }