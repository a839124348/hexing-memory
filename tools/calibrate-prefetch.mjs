#!/usr/bin/env node
/**
 * calibrate-prefetch.mjs —— 「主动提示记忆入口」校准脚本
 *
 * 目的：用真实历史，判断「提前告诉她哪页有料」这件事到底可行不可行，
 *       如果可行，阈值该定在哪。
 *
 * 做法：对历史里每一轮真人发言，算一次本地检索分数，然后按
 *       「那一轮模型当时有没有调记忆工具」分成两组比分布。
 *       模型当时调了 = 这一轮确实需要记忆（天然正样本）；
 *       没调 = 大概率不需要（天然负样本）。
 *       —— 不需要任何人看对话内容来标注。
 *
 * 隐私：只读、只算、只输出统计量。报告里不含任何一句对话原文。
 *       加 --sample N 才会额外导出「前 15 字 + 分数」的抽样，需显式开启。
 *
 * 用法：
 *   node calibrate-prefetch.mjs
 *   node calibrate-prefetch.mjs --limit 500 --out report.json
 *   node calibrate-prefetch.mjs --sample 30
 *
 * 参数：
 *   --data <dir>      数据目录，默认 %APPDATA%\dsh-memory
 *   --sessions <dir>  会话目录，默认 ~/.dsh/sessions
 *   --embed <url>     向量服务，默认 http://127.0.0.1:16891
 *   --limit <n>       最多分析多少轮，默认 300
 *   --out <file>      报告另存为 JSON
 *   --sample <n>      额外导出 n 条脱敏抽样（CSV），默认 0
 *   --json            只输出 JSON，不打人类可读报告
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';

// ── 参数 ────────────────────────────────────────────────
const argv = process.argv.slice(2);
function arg(name, dflt) {
  const i = argv.indexOf('--' + name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  return dflt;
}
const hasFlag = (name) => argv.includes('--' + name);

const DATA = arg('data', path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'dsh-memory'));
const SESSIONS = arg('sessions', path.join(os.homedir(), '.dsh', 'sessions'));
const EMBED = arg('embed', process.env.EMBED_URL || 'http://127.0.0.1:16891');
const LIMIT = Math.max(10, Number(arg('limit', '300')) || 300);
const OUT = arg('out', '');
const SAMPLE = Math.max(0, Number(arg('sample', '0')) || 0);
const JSON_ONLY = hasFlag('json');

// 注入类消息：不算用户发言
const INJECT = new Set(['memory-common', 'memory-wake', 'memory-prefetch']);
const MEM_TOOL = /memory_(search|recall|chain|common|draft|identity|topic|manual|heart|music)/;

const report = {
  generatedAt: new Date().toISOString(),
  dataDir: '%APPDATA%\\dsh-memory',
  scale: {},
  latency: {},
  raw: {},
  chain: {},
  groups: {},
  margin: {},
  auc: {},
  warnings: [],
};

// ── 工具 ────────────────────────────────────────────────
function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}
function quantiles(arr, qs = [0.1, 0.25, 0.5, 0.75, 0.9]) {
  if (!arr.length) return {};
  const s = [...arr].sort((x, y) => x - y);
  const out = {};
  for (const q of qs) out['p' + Math.round(q * 100)] = Number(s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(3));
  return out;
}
function hist(arr, bins = 20) {
  const h = new Array(bins).fill(0);
  for (const v of arr) {
    const i = Math.max(0, Math.min(bins - 1, Math.floor(v * bins)));
    h[i]++;
  }
  return h;
}
/** AUC：随机取一个 A、一个 B，A 分数更高的概率。0.5=分不开，>0.75=可用 */
function auc(pos, neg) {
  if (!pos.length || !neg.length) return null;
  let wins = 0, total = 0;
  for (const a of pos) for (const b of neg) { total++; if (a > b) wins++; else if (a === b) wins += 0.5; }
  return Number((wins / total).toFixed(3));
}
const cosine = (a, b) => {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { const x = a[i], y = b[i]; dot += x * y; na += x * x; nb += y * y; }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d ? dot / d : 0;
};

// ── 向量服务 ────────────────────────────────────────────
async function embedOnce(text) {
  const resp = await fetch(EMBED + '/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) throw new Error('embed HTTP ' + resp.status);
  const j = await resp.json();
  const v = j.vector || j.embedding;
  if (!Array.isArray(v) || !v.length) throw new Error('embed 返回空向量');
  return v;
}
async function health() {
  try {
    const r = await fetch(EMBED + '/health', { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
    const j = await r.json();
    return { ok: true, model: j.model || 'unknown' };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

// ── XVEC 读取（与 src/xvec.js 同格式）────────────────────
function readXvec(file, dim) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(64);
    fs.readSync(fd, head, 0, 64, 0);
    if (head.subarray(0, 4).toString('ascii') !== 'XVEC') throw new Error('不是 XVEC 文件');
    const version = head.readUInt16LE(4);
    const d = head.readUInt16LE(8);
    const recSize = head.readUInt16LE(12);
    if (dim && d !== dim) throw new Error('维度不符：文件 ' + d + '，期望 ' + dim);
    const total = fs.fstatSync(fd).size;
    const count = Math.floor((total - 64) / recSize);
    const rec = Buffer.alloc(recSize);
    const out = [];
    for (let i = 0; i < count; i++) {
      fs.readSync(fd, rec, 0, recSize, 64 + i * recSize);
      const vec = new Array(d);
      for (let k = 0; k < d; k++) vec[k] = rec.readInt8(k);
      const scale = rec.readFloatLE(d);
      for (let k = 0; k < d; k++) vec[k] *= scale;
      out.push({
        key: rec.readBigUInt64LE(d + 4).toString(16).padStart(16, '0'),
        vec,
      });
    }
    return { version, dim: d, count, items: out };
  } finally {
    fs.closeSync(fd);
  }
}

// ── 会话日志（zstd 多帧）────────────────────────────────
function decodeZstd(file) {
  const buf = fs.readFileSync(file);
  const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
  const offs = [];
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) offs.push(i);
  }
  if (!offs.length) {
    try { return zlib.zstdDecompressSync(buf).toString('utf8').split(/\r?\n/).filter(Boolean) } catch (e) { return []; }
  }
  const chunks = [];
  for (let i = 0; i < offs.length; i++) {
    const end = i + 1 < offs.length ? offs[i + 1] : buf.length;
    try { chunks.push(zlib.zstdDecompressSync(buf.subarray(offs[i], end))) } catch (e) { /* skip */ }
  }
  return Buffer.concat(chunks).toString('utf8').split(/\r?\n/).filter(Boolean);
}

function listSessionFiles(root) {
  const out = [];
  const walk = (d, dep) => {
    if (dep > 4) return;
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }) } catch (e) { return }
    for (const it of items) {
      const fp = path.join(d, it.name);
      if (it.isDirectory()) { walk(fp, dep + 1); continue }
      if (/session.*\.jsonl\.zstd$/.test(it.name)) out.push(fp);
    }
  };
  walk(root, 0);
  return out;
}

/** 每轮：用户文本 + 是否调过记忆工具 */
function loadTurns(file) {
  const lines = decodeZstd(file);
  const turns = new Map();
  let cur = 0;
  for (const l of lines) {
    let o;
    try { o = JSON.parse(l) } catch (e) { continue }
    const d = o.data || {};
    if (o.type === 'turn/start') cur = Number(d.turn) || cur + 1;
    const t = d.turn !== undefined ? Number(d.turn) : cur;

    if (o.type === 'user/message') {
      const kind = (d.source && d.source.kind) || '';
      if (INJECT.has(kind)) continue;
      const m = d.message || d;
      const txt = Array.isArray(m.content)
        ? m.content.filter((b) => b && b.type === 'text').map((b) => b.text).join('')
        : (typeof m.content === 'string' ? m.content : '');
      if (!txt.trim()) continue;
      const rec = turns.get(t) || { text: '', mem: false };
      rec.text += txt;
      turns.set(t, rec);
      continue;
    }
    if (o.type === 'tool/call' || o.type === 'tool/call/request') {
      const s = JSON.stringify(d);
      const nm = (s.match(/"name"\s*:\s*"([a-z_]+)"/) || [])[1] || '';
      const rec = turns.get(t) || { text: '', mem: false };
      if (MEM_TOOL.test(nm)) rec.mem = true;
      turns.set(t, rec);
    }
  }
  return [...turns.values()].filter((x) => x.text.trim().length >= 4);
}

// ── 主流程 ──────────────────────────────────────────────
async function main() {
  // 0) 运行环境
  if (typeof fetch !== 'function') {
    console.error('需要 Node 18+（当前 ' + process.version + '）：脚本用 fetch 调本地向量服务。');
    process.exit(4);
  }
  if (typeof zlib.zstdDecompressSync !== 'function') {
    console.error('需要 Node 22.15+ / 24（当前 ' + process.version + '）：会话日志是 zstd 压缩的，');
    console.error('低版本 Node 解不开，就拿不到「模型当时有没有调工具」这个标注，校准没法做。');
    console.error('升级 Node 后重跑，或者换一台装了新 Node 的机器。');
    process.exit(4);
  }

  // 1) 数据目录
  if (!fs.existsSync(DATA)) {
    console.error('找不到数据目录：' + DATA + '\n用 --data 指定，或先确认核星记忆已装在这台机器上。');
    process.exit(2);
  }

  // 2) 向量服务（不可用直接退出，绝不降级——降级分数不可比）
  const h = await health();
  if (!h.ok) {
    console.error('向量服务不可用（' + EMBED + '）：' + h.error);
    console.error('请先启动 DSH（它通常会拉起 16891 的 bge 服务），再重跑。');
    console.error('脚本不会降级成关键词匹配——那样的分数不能用来定阈值。');
    process.exit(3);
  }
  report.embedModel = h.model;

  // 3) raw 规模
  const rawDir = path.join(DATA, 'raw');
  let rawFiles = [];
  try { rawFiles = fs.readdirSync(rawDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort() } catch (e) { /* none */ }
  let rawAll = 0, rawHuman = 0;
  let firstDay = '', lastDay = '';
  for (const f of rawFiles) {
    const day = f.slice(0, 10);
    if (!firstDay) firstDay = day;
    lastDay = day;
    let lines = [];
    try { lines = fs.readFileSync(path.join(rawDir, f), 'utf8').split(/\r?\n/) } catch (e) { continue }
    for (const l of lines) {
      if (!l.trim()) continue;
      let r;
      try { r = JSON.parse(l) } catch (e) { continue }
      rawAll++;
      if (r.type === 'human' || r.origin === 'human') rawHuman++;
    }
  }

  // 4) 链
  const linkDir = path.join(DATA, 'links');
  let chainFiles = [];
  try { chainFiles = fs.readdirSync(linkDir).filter((f) => f.endsWith('.json')) } catch (e) { /* none */ }
  let chainCount = 0, chainNodes = 0, chainHeaderEmpty = 0;
  const chainNames = [];
  for (const f of chainFiles) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(linkDir, f), 'utf8')) } catch (e) { continue }
    const n = Array.isArray(j.nodes) ? j.nodes.length : 0;
    if (!n) continue;
    chainCount++;
    chainNodes += n;
    if (!String(j.header || '').trim()) chainHeaderEmpty++;
    chainNames.push(j.name || f.replace(/\.json$/, ''));
  }

  // 5) 索引
  let rawIndex = { items: [], count: 0, model: null, dim: 0 };
  const metaFile = path.join(DATA, 'index', 'vectors.meta.json');
  const xvecFile = path.join(DATA, 'index', 'vectors.xvec');
  if (fs.existsSync(metaFile) && fs.existsSync(xvecFile)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const xv = readXvec(xvecFile, Number(meta.dim) || 0);
      const byKey = new Map((meta.items || []).map((m) => [m.key, m]));
      const items = [];
      for (const r of xv.items) {
        const m = byKey.get(r.key);
        if (!m) continue;
        // 只留向量与 cid/c（用于排除自我匹配）；报告不会输出 c
        items.push({ vec: r.vec, cid: m.cid || '', c: m.c || '' });
      }
      rawIndex = { items, count: items.length, model: meta.model || null, dim: Number(meta.dim) || 0 };
    } catch (e) {
      report.warnings.push('raw 向量索引读取失败：' + String(e.message || e).slice(0, 120));
    }
  } else {
    report.warnings.push('没有 raw 向量索引（index/vectors.xvec）——raw 层分数将无法计算');
  }

  let chainIndex = { items: [], count: 0 };
  const cvFile = path.join(DATA, 'index', 'chain_vectors.json');
  if (fs.existsSync(cvFile)) {
    try {
      const j = JSON.parse(fs.readFileSync(cvFile, 'utf8'));
      chainIndex = { items: (j.items || []).filter((x) => Array.isArray(x.vec) && x.vec.length), count: (j.items || []).length };
    } catch (e) {
      report.warnings.push('链节点索引读取失败：' + String(e.message || e).slice(0, 120));
    }
  } else {
    report.warnings.push('没有链节点索引（index/chain_vectors.json）');
  }

  // 6) 会话轮次
  const sessFiles = listSessionFiles(SESSIONS);
  const allTurns = [];
  for (const f of sessFiles) {
    let ts = [];
    try { ts = loadTurns(f) } catch (e) { continue }
    for (const t of ts) allTurns.push(t);
  }
  // 均匀抽样到 LIMIT
  let picked = allTurns;
  if (allTurns.length > LIMIT) {
    const step = allTurns.length / LIMIT;
    picked = [];
    for (let i = 0; i < LIMIT; i++) picked.push(allTurns[Math.floor(i * step)]);
  }

  report.scale = {
    rawDays: rawFiles.length,
    rawRecords: rawAll,
    rawHuman: rawHuman,
    firstDay, lastDay,
    spanDays: firstDay && lastDay ? daysBetween(firstDay, lastDay) : 0,
    chainsWithContent: chainCount,
    chainNodes,
    chainHeaderEmpty,
    rawIndexCount: rawIndex.count,
    chainIndexCount: chainIndex.count,
    sessions: sessFiles.length,
    turnsTotal: allTurns.length,
    turnsAnalyzed: picked.length,
    embedModel: h.model,
  };

  // 7) 逐轮算分
  const scoresRaw = [], scoresChain = [];
  const posRaw = [], negRaw = [], posChain = [], negChain = [];
  const margins = [];
  const lat = [];
  const samples = [];

  // 归一化：去掉所有空白
  const norm = (s) => String(s || '').replace(/\s+/g, '');
  let selfSkipped = 0;
  let dupSkipped = 0;
  const seenTurnHeads = new Set();

  for (const t of picked) {
    const text = t.text.trim().slice(0, 500);
    const nt = norm(text);
    const head = nt.slice(0, 40);

    // 模板重复：同一段提示词只差时间戳/数字的轮次（如游戏回合），向量几乎相同，
    // 会把分布压出一个假峰。把数字统一成 # 再取前 80 字做形状，只留第一次。
    const dupKey = nt.replace(/\d+/g, '#').slice(0, 80);
    if (seenTurnHeads.has(dupKey)) { dupSkipped++; continue; }
    seenTurnHeads.add(dupKey);

    const t0 = Date.now();
    let qv;
    try { qv = await embedOnce(text) } catch (e) {
      report.warnings.push('有轮次 embed 失败，已跳过：' + String(e.message || e).slice(0, 80));
      continue;
    }

    // raw 层：排除「本轮这句话自己」
    //   精确相等不够：raw 里的 c 可能是本轮多段消息之一，或带时间前缀。
    //   归一化后任一方包含对方（且够长）就认为是同一条。
    let best1 = -1, best2 = -1;
    for (const it of rawIndex.items) {
      const nc = norm(it.c);
      const isSelf = nc.length >= 20
        && (nc === nt || nt.startsWith(nc) || nt.includes(nc) || (head && nc.startsWith(head)));
      if (isSelf) { selfSkipped++; continue; }
      const s = cosine(qv, it.vec);
      if (s > best1) { best2 = best1; best1 = s; } else if (s > best2) best2 = s;
    }
    // 链层
    let c1 = -1;
    const chainScores = new Map();
    for (const it of chainIndex.items) {
      const s = cosine(qv, it.vec);
      if (s > c1) c1 = s;
      const cn = String(it.chain || '');
      if (!chainScores.has(cn) || chainScores.get(cn) < s) chainScores.set(cn, s);
    }

    lat.push(Date.now() - t0);
    if (best1 >= 0) {
      scoresRaw.push(best1);
      (t.mem ? posRaw : negRaw).push(best1);
      if (best2 >= 0) margins.push(best1 - best2);
    }
    if (c1 >= 0) {
      scoresChain.push(c1);
      (t.mem ? posChain : negChain).push(c1);
    }

    if (SAMPLE && samples.length < SAMPLE) {
      samples.push({
        head: text.replace(/\s+/g, ' ').slice(0, 15),
        scoreRaw: best1 >= 0 ? Number(best1.toFixed(3)) : null,
        scoreChain: c1 >= 0 ? Number(c1.toFixed(3)) : null,
        memTool: t.mem,
      });
    }
  }

  report.latency = {
    turns: lat.length,
    ...(() => {
      const q = quantiles(lat, [0.5, 0.9]);
      return { p50ms: q.p50, p90ms: q.p90 };
    })(),
  };
  report.selfMatchedSkipped = selfSkipped;

  report.raw = {
    n: scoresRaw.length,
    quantiles: quantiles(scoresRaw),
    hist: hist(scoresRaw),
  };
  report.chain = {
    n: scoresChain.length,
    quantiles: quantiles(scoresChain),
    hist: hist(scoresChain),
  };
  report.groups = {
    withMemTool: {
      n: posRaw.length,
      raw: quantiles(posRaw),
      chain: quantiles(posChain),
    },
    withoutMemTool: {
      n: negRaw.length,
      raw: quantiles(negRaw),
      chain: quantiles(negChain),
    },
    aucRaw: auc(posRaw, negRaw),
    aucChain: auc(posChain, negChain),
  };
  report.margin = { n: margins.length, quantiles: quantiles(margins) };

  // 8) 不做判定：结论由收集方判断，脚本只给数
  report.auc = { raw: report.groups.aucRaw, chain: report.groups.aucChain };

  // 9) 输出
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');

  if (SAMPLE && samples.length) {
    const csv = ['head15,scoreRaw,scoreChain,memTool']
      .concat(samples.map((s) => [JSON.stringify(s.head), s.scoreRaw, s.scoreChain, s.memTool].join(',')))
      .join('\n');
    fs.writeFileSync('prefetch-sample.csv', csv, 'utf8');
  }

  if (JSON_ONLY) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const bar = (h, bins) => {
    const max = Math.max(1, ...h);
    return h.map((c, i) => {
      const lo = (i / bins).toFixed(2);
      const w = Math.round((c / max) * 30);
      return '  ' + lo + ' │' + '█'.repeat(w) + (c ? ' ' + c : '');
    }).join('\n');
  };

  console.log('');
  console.log('════════ 「主动提示记忆入口」校准报告 ════════');
  console.log('生成时间：' + report.generatedAt);
  console.log('');
  console.log('【1】数据规模');
  console.log('  raw：' + report.scale.rawDays + ' 天 / ' + report.scale.rawRecords + ' 条（真人 ' + report.scale.rawHuman + '）');
  console.log('  跨度：' + report.scale.firstDay + ' ~ ' + report.scale.lastDay + '（' + report.scale.spanDays + ' 天）');
  console.log('  链：' + report.scale.chainsWithContent + ' 条有内容 / 节点 ' + report.scale.chainNodes + '（链头空 ' + report.scale.chainHeaderEmpty + '）');
  console.log('  索引：raw ' + report.scale.rawIndexCount + ' 条 / 链节点 ' + report.scale.chainIndexCount + ' 条（' + report.embedModel + '）');
  console.log('  会话：' + report.scale.sessions + ' 个 / 候选轮次 ' + report.scale.turnsTotal + ' / 实分析 ' + report.scale.turnsAnalyzed);
  console.log('');
  console.log('【2】延迟');
  console.log('  单轮检索 p50 ' + (report.latency.p50ms ?? '?') + 'ms / p90 ' + (report.latency.p90ms ?? '?') + 'ms');
  console.log('');
  console.log('【3】分数分布 · raw 层（n=' + report.raw.n + '）');
  console.log('  ' + JSON.stringify(report.raw.quantiles));
  console.log(bar(report.raw.hist, 20));
  console.log('');
  console.log('【4】分数分布 · 链层（n=' + report.chain.n + '）');
  console.log('  ' + JSON.stringify(report.chain.quantiles));
  console.log(bar(report.chain.hist, 20));
  console.log('');
  console.log('【5】分组对比（核心）');
  console.log('  组 A 调过记忆工具  n=' + report.groups.withMemTool.n + '  raw ' + JSON.stringify(report.groups.withMemTool.raw));
  console.log('  组 B 没调          n=' + report.groups.withoutMemTool.n + '  raw ' + JSON.stringify(report.groups.withoutMemTool.raw));
  console.log('  AUC(raw)  = ' + report.groups.aucRaw);
  console.log('  AUC(chain)= ' + report.groups.aucChain);
  console.log('');
  console.log('【6】margin（top1 − top2）');
  console.log('  ' + JSON.stringify(report.margin.quantiles));
  if (report.warnings.length) {
    console.log('');
    console.log('【警告】');
    for (const w of [...new Set(report.warnings)]) console.log('  - ' + w);
  }
  console.log('');
  console.log('（本报告只含统计量，不含任何一句对话原文。判定请交给收集方。）');
  console.log('═══════════════════════════════════════════');
}

main().catch((e) => {
  console.error('脚本异常：' + (e && e.stack || e));
  process.exit(1);
});