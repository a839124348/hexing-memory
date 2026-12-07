/**
 * snapshot-lib.js — 核星结构快照
 *
 * 只存结构指标和 hash，不存 raw 正文、不存链节点正文。
 * 用途：修复前 before、修复后 after、验收后 baseline；比较结构变化。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA = 1;
const EXT_REF_RE = /^(work:|main::)/;

function hash(text, len = 16) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, len);
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function readRaw(root) {
  const dir = path.join(root, 'raw');
  const ids = new Set();
  let days = 0;
  let records = 0;
  let invalid = 0;
  let firstDay = '';
  let lastDay = '';
  if (!fs.existsSync(dir)) return { days, records, invalid, firstDay, lastDay, ids };
  for (const name of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) {
    days += 1;
    let lines = [];
    try { lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/); } catch { invalid += 1; continue; }
    for (const line of lines) {
      if (!line.trim()) continue;
      records += 1;
      try {
        const r = JSON.parse(line);
        if (r && r.id) ids.add(String(r.id));
        const t = String(r && r.t || '');
        if (/^\d{4}-\d{2}-\d{2}/.test(t)) {
          const d = t.slice(0, 10);
          if (!firstDay || d < firstDay) firstDay = d;
          if (!lastDay || d > lastDay) lastDay = d;
        }
      } catch { invalid += 1; }
    }
  }
  return { days, records, invalid, firstDay, lastDay, ids };
}

function chainDepths(rows) {
  const byName = new Map(rows.map((r) => [r.name, r]));
  const cache = new Map();
  function depth(name, seen = new Set()) {
    if (cache.has(name)) return cache.get(name);
    if (!byName.has(name) || seen.has(name)) return 1;
    seen.add(name);
    const c = byName.get(name);
    const d = (!c.parent || c.parent === '核星') ? 1 : 1 + depth(c.parent, seen);
    cache.set(name, d);
    return d;
  }
  const out = new Map();
  for (const r of rows) out.set(r.name, depth(r.name));
  return out;
}

function nodeRefs(n) {
  const list = Array.isArray(n && n.refs) ? n.refs : (Array.isArray(n && n.rawIds) ? n.rawIds : []);
  return [...new Set(list.map((x) => String(x || '').trim()).filter(Boolean))];
}

function stripRawPrefix(ref) {
  return String(ref || '').replace(/^raw:/, '').trim();
}

function chainMetrics(chain, row, rawIds, depth, names) {
  const nodes = Array.isArray(chain && chain.nodes) ? chain.nodes : [];
  const active = nodes.filter((n) => n && !n.superseded);
  const dayCount = new Map();
  const seen = new Set();
  let duplicateNodes = 0;
  let textChars = 0;
  let maxTextChars = 0;
  let refs = 0;
  let missingRefs = 0;
  let externalRefs = 0;
  let missingProjectDir = 0;

  for (const n of active) {
    const text = String(n.text || '');
    textChars += text.length;
    if (text.length > maxTextChars) maxTextChars = text.length;
    const day = String(n.t || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) dayCount.set(day, (dayCount.get(day) || 0) + 1);
    const key = [n.t, n.type, text].join('\u0000');
    if (seen.has(key)) duplicateNodes += 1;
    else seen.add(key);
    for (const ref of nodeRefs(n)) {
      refs += 1;
      if (EXT_REF_RE.test(ref)) { externalRefs += 1; continue; }
      if (!rawIds.has(stripRawPrefix(ref))) missingRefs += 1;
    }
    if (n.projectDir && !fs.existsSync(path.resolve(String(n.projectDir)))) missingProjectDir += 1;
  }

  const sameDayMax = dayCount.size ? Math.max(...dayCount.values()) : 0;
  const parent = String(row.parent || '');
  const orphan = !!(parent && parent !== '核星' && !names.has(parent));
  const header = String(chain && chain.header || '').trim();
  const headerAt = String(chain && chain.headerAt || '');
  const headerAgeDays = headerAt && Number.isFinite(Date.parse(headerAt))
    ? Math.max(0, Math.floor((Date.now() - Date.parse(headerAt)) / 86400000))
    : null;

  return {
    name: String(row.name || ''),
    nameHash: hash(row.name),
    parent,
    depth,
    activeNodes: active.length,
    supersededNodes: nodes.length - active.length,
    sameDayMax,
    duplicateNodes,
    textChars,
    maxTextChars,
    refs,
    externalRefs,
    missingRefs,
    missingProjectDir,
    header: !!header,
    headerAgeDays,
    headerPending: !!row.needHeader || !!row.needRefresh,
    empty: nodes.length === 0,
    testLike: /(?:^|[-_])(test|demo|tmp|验收|测试)(?:$|[-_])/i.test(String(row.name || '')),
    orphan,
    contentHash: hash(JSON.stringify({ parent: chain && chain.parent, header, nodes })),
  };
}

function buildSnapshot({ dataRoot, kind = 'manual', version = '' } = {}) {
  const root = path.resolve(String(dataRoot || process.env.MEMORY_ROOT || path.join(process.env.APPDATA || '', 'dsh-memory')));
  const { ChainStore } = require('../src/chain');
  const store = new ChainStore(root, { readOnly: true });
  const raw = readRaw(root);
  const rows = store.list();
  const names = new Set(rows.map((r) => r.name));
  const depths = chainDepths(rows);
  const chains = rows.map((row) => chainMetrics(store.get(row.name), row, raw.ids, depths.get(row.name) || 1, names))
    .sort((a, b) => a.name.localeCompare(b.name));

  const totals = {
    chains: chains.length,
    activeNodes: chains.reduce((n, c) => n + c.activeNodes, 0),
    supersededNodes: chains.reduce((n, c) => n + c.supersededNodes, 0),
    sameDayMax: chains.reduce((n, c) => Math.max(n, c.sameDayMax), 0),
    duplicateNodes: chains.reduce((n, c) => n + c.duplicateNodes, 0),
    textChars: chains.reduce((n, c) => n + c.textChars, 0),
    maxTextChars: chains.reduce((n, c) => Math.max(n, c.maxTextChars), 0),
    headerPending: chains.filter((c) => c.headerPending).length,
    empty: chains.filter((c) => c.empty).length,
    testLike: chains.filter((c) => c.testLike).length,
    orphan: chains.filter((c) => c.orphan).length,
  };

  const indexDir = path.join(root, 'index');
  const meta = readJson(path.join(indexDir, 'vectors.meta.json'), null);
  const indexItems = Array.isArray(meta && meta.items) ? meta.items : [];
  const indexIds = new Set(indexItems.map((x) => String(x && x.id || '')).filter(Boolean));
  let indexOrphan = 0;
  for (const id of indexIds) if (!raw.ids.has(id)) indexOrphan += 1;

  const topicData = readJson(path.join(root, 'common', 'topics.json'), { topics: [] });
  const topics = Array.isArray(topicData) ? topicData : (Array.isArray(topicData.topics) ? topicData.topics : []);
  let topicItems = 0;
  let topicDuplicates = 0;
  let topicOpen = 0;
  let topicPromoted = 0;
  let topicOrphanChain = 0;
  for (const t of topics) {
    const items = Array.isArray(t && t.items) ? t.items : [];
    topicItems += items.length;
    if (t.status === 'open') topicOpen += 1;
    if (t.status === 'promoted') topicPromoted += 1;
    if (t.chain && !names.has(String(t.chain))) topicOrphanChain += 1;
    const seen = new Set();
    for (const it of items) {
      const key = [it.t, it.text].join('\u0000');
      if (seen.has(key)) topicDuplicates += 1;
      else seen.add(key);
    }
  }

  const refineState = readJson(path.join(root, 'common', 'refine-state.json'), {}) || {};
  const refine = {
    runs: Number(refineState.runs) || 0,
    lastRunAt: refineState.lastRunAt || '',
    lastLlmAt: refineState.lastLlmAt || '',
    lastError: refineState.lastError ? String(refineState.lastError).slice(0, 160) : '',
    lastLlmError: refineState.lastLlmError ? String(refineState.lastLlmError).slice(0, 160) : '',
    dead: Array.isArray(refineState.deadLetters) ? refineState.deadLetters.length : 0,
    pending: Array.isArray(refineState.llmPending) ? refineState.llmPending.length : 0,
  };

  const deadRefs = {
    raw: chains.reduce((n, c) => n + c.missingRefs, 0),
    projectDir: chains.reduce((n, c) => n + c.missingProjectDir, 0),
    parent: totals.orphan,
    topicChain: topicOrphanChain,
    indexOrphan,
  };

  const core = {
    raw: { days: raw.days, records: raw.records, invalid: raw.invalid, firstDay: raw.firstDay, lastDay: raw.lastDay },
    index: { items: indexItems.length, model: String(meta && meta.model || ''), orphan: indexOrphan },
    chains,
    totals,
    topics: { total: topics.length, items: topicItems, duplicates: topicDuplicates, open: topicOpen, promoted: topicPromoted, orphanChain: topicOrphanChain },
    refine,
    deadRefs,
  };

  const snapshot = {
    schema: SCHEMA,
    id: '',
    kind,
    createdAt: new Date().toISOString(),
    dataRootHash: hash(root),
    version: String(version || ''),
    ...core,
    globalHash: hash(JSON.stringify(core)),
  };
  return snapshot;
}

function snapshotDir(dataRoot) {
  return path.join(path.resolve(dataRoot), 'common', 'snapshots');
}

function saveSnapshot(dataRoot, snapshot) {
  const dir = snapshotDir(dataRoot);
  const iso = String(snapshot.createdAt || new Date().toISOString()).replace(/[:.]/g, '-');
  const id = iso + '-' + String(snapshot.kind || 'manual');
  const file = path.join(dir, id + '.json');
  const out = { ...snapshot, id, file };
  writeAtomic(file, JSON.stringify(out, null, 2) + '\n');

  const indexFile = path.join(dir, 'index.json');
  const index = readJson(indexFile, { version: 1, snapshots: [] }) || { version: 1, snapshots: [] };
  index.version = 1;
  index.snapshots = Array.isArray(index.snapshots) ? index.snapshots : [];
  index.snapshots.push({
    id,
    file,
    kind: out.kind,
    createdAt: out.createdAt,
    globalHash: out.globalHash,
    summary: {
      rawRecords: out.raw && out.raw.records,
      indexItems: out.index && out.index.items,
      chains: out.totals && out.totals.chains,
      activeNodes: out.totals && out.totals.activeNodes,
      sameDayMax: out.totals && out.totals.sameDayMax,
      deadRefs: out.deadRefs,
    },
  });
  index.snapshots = index.snapshots.slice(-100);
  writeAtomic(indexFile, JSON.stringify(index, null, 2) + '\n');
  return { ok: true, file, snapshot: out };
}

function resolveSnapshotFile(dataRoot, file) {
  if (!file) return '';
  if (path.isAbsolute(file)) return file;
  const inSnapshots = path.join(snapshotDir(dataRoot), file);
  if (fs.existsSync(inSnapshots)) return inSnapshots;
  const inCommon = path.join(path.resolve(dataRoot), 'common', file);
  if (fs.existsSync(inCommon)) return inCommon;
  return path.resolve(file);
}

function loadSnapshot(dataRoot, file) {
  const p = resolveSnapshotFile(dataRoot, file);
  if (!p || !fs.existsSync(p)) return null;
  return readJson(p, null);
}

function latestSnapshot(dataRoot, kind = '') {
  const dir = snapshotDir(dataRoot);
  const index = readJson(path.join(dir, 'index.json'), { snapshots: [] }) || { snapshots: [] };
  const list = (index.snapshots || []).filter((x) => !kind || x.kind === kind);
  const last = list[list.length - 1];
  if (!last) return null;
  return loadSnapshot(dataRoot, last.file || last.id + '.json');
}

function numDelta(a, b) {
  return (Number(b) || 0) - (Number(a) || 0);
}

function compareSnapshots(before, after) {
  if (!before || !after) return { ok: false, error: '缺少 before/after 快照' };
  if (before.schema !== after.schema) return { ok: false, error: '快照 schema 不一致' };

  const beforeMap = new Map((before.chains || []).map((c) => [c.name, c]));
  const afterMap = new Map((after.chains || []).map((c) => [c.name, c]));
  const addedChains = [...afterMap.keys()].filter((n) => !beforeMap.has(n));
  const removedChains = [...beforeMap.keys()].filter((n) => !afterMap.has(n));
  const chainChanges = [];
  for (const name of [...new Set([...beforeMap.keys(), ...afterMap.keys()])]) {
    const a = beforeMap.get(name);
    const b = afterMap.get(name);
    if (!a || !b) continue;
    const changes = {};
    for (const key of ['activeNodes', 'supersededNodes', 'sameDayMax', 'duplicateNodes', 'textChars', 'maxTextChars', 'refs', 'missingRefs', 'headerPending']) {
      const d = numDelta(a[key], b[key]);
      if (d !== 0) changes[key] = d;
    }
    if (a.header !== b.header) changes.header = { before: a.header, after: b.header };
    if (a.empty !== b.empty) changes.empty = { before: a.empty, after: b.empty };
    if (a.testLike !== b.testLike) changes.testLike = { before: a.testLike, after: b.testLike };
    if (a.orphan !== b.orphan) changes.orphan = { before: a.orphan, after: b.orphan };
    if (Object.keys(changes).length) chainChanges.push({ name, changes });
  }

  const deltas = {
    rawRecords: numDelta(before.raw && before.raw.records, after.raw && after.raw.records),
    rawDays: numDelta(before.raw && before.raw.days, after.raw && after.raw.days),
    indexItems: numDelta(before.index && before.index.items, after.index && after.index.items),
    chains: numDelta(before.totals && before.totals.chains, after.totals && after.totals.chains),
    activeNodes: numDelta(before.totals && before.totals.activeNodes, after.totals && after.totals.activeNodes),
    sameDayMax: numDelta(before.totals && before.totals.sameDayMax, after.totals && after.totals.sameDayMax),
    duplicateNodes: numDelta(before.totals && before.totals.duplicateNodes, after.totals && after.totals.duplicateNodes),
    textChars: numDelta(before.totals && before.totals.textChars, after.totals && after.totals.textChars),
    maxTextChars: numDelta(before.totals && before.totals.maxTextChars, after.totals && after.totals.maxTextChars),
    headerPending: numDelta(before.totals && before.totals.headerPending, after.totals && after.totals.headerPending),
    emptyChains: numDelta(before.totals && before.totals.empty, after.totals && after.totals.empty),
    testLikeChains: numDelta(before.totals && before.totals.testLike, after.totals && after.totals.testLike),
    orphanChains: numDelta(before.totals && before.totals.orphan, after.totals && after.totals.orphan),
    topicDuplicates: numDelta(before.topics && before.topics.duplicates, after.topics && after.topics.duplicates),
    deadRawRefs: numDelta(before.deadRefs && before.deadRefs.raw, after.deadRefs && after.deadRefs.raw),
    deadProjectDirs: numDelta(before.deadRefs && before.deadRefs.projectDir, after.deadRefs && after.deadRefs.projectDir),
    deadTopicChains: numDelta(before.deadRefs && before.deadRefs.topicChain, after.deadRefs && after.deadRefs.topicChain),
    indexOrphan: numDelta(before.deadRefs && before.deadRefs.indexOrphan, after.deadRefs && after.deadRefs.indexOrphan),
  };

  const expected = [];
  const unexpected = [];
  const suspicious = [];

  if (deltas.chains < 0) expected.push('链数量减少（合并/归档）');
  if (deltas.sameDayMax < 0) expected.push('同一天最大节点数下降');
  if (deltas.duplicateNodes < 0) expected.push('重复节点减少');
  if (deltas.textChars < 0) expected.push('节点文本总量下降');
  if (deltas.topicDuplicates < 0) expected.push('话题重复减少');
  if (deltas.headerPending < 0) expected.push('链头待整理减少');

  if (deltas.rawRecords < 0) unexpected.push('raw 记录减少：' + deltas.rawRecords);
  if (deltas.rawDays < 0) unexpected.push('raw 天数减少：' + deltas.rawDays);
  if (deltas.deadRawRefs > 0) unexpected.push('悬空 raw 引用增加：+' + deltas.deadRawRefs);
  if (deltas.deadProjectDirs > 0) unexpected.push('失效 projectDir 增加：+' + deltas.deadProjectDirs);
  if (deltas.deadTopicChains > 0) unexpected.push('失效 topics.chain 增加：+' + deltas.deadTopicChains);
  if (deltas.indexOrphan > 0) unexpected.push('索引孤儿增加：+' + deltas.indexOrphan);
  if (deltas.emptyChains > 0) unexpected.push('空链增加：+' + deltas.emptyChains);
  if (deltas.testLikeChains > 0) unexpected.push('测试/演示链增加：+' + deltas.testLikeChains);
  if (deltas.orphanChains > 0) unexpected.push('孤儿链增加：+' + deltas.orphanChains);
  if (deltas.indexItems < 0 && deltas.indexOrphan >= 0) unexpected.push('索引条目减少：' + deltas.indexItems);
  if (deltas.headerPending > 0) suspicious.push('链头待整理增加：+' + deltas.headerPending);

  for (const ch of chainChanges) {
    const c = ch.changes;
    if (c.header && c.header.before === true && c.header.after === false) suspicious.push(ch.name + '：链头丢失');
    if (c.activeNodes && c.activeNodes < 0 && Math.abs(c.activeNodes) >= (beforeMap.get(ch.name)?.activeNodes || 0) * 0.8) {
      suspicious.push(ch.name + '：节点数下降超过 80%');
    }
    if (c.refs && c.refs < 0 && Math.abs(c.refs) > (beforeMap.get(ch.name)?.refs || 0) * 0.5 && (!c.activeNodes || c.activeNodes > -1)) {
      suspicious.push(ch.name + '：refs 下降超过 50%');
    }
    if (c.textChars && c.textChars < 0 && Math.abs(c.textChars) > (beforeMap.get(ch.name)?.textChars || 0) * 0.8 && (!c.activeNodes || c.activeNodes > -1)) {
      suspicious.push(ch.name + '：文本量下降超过 80%');
    }
  }

  return {
    ok: unexpected.length === 0,
    before: { id: before.id, kind: before.kind, createdAt: before.createdAt, globalHash: before.globalHash },
    after: { id: after.id, kind: after.kind, createdAt: after.createdAt, globalHash: after.globalHash },
    deltas,
    addedChains,
    removedChains,
    chainChanges,
    expected,
    unexpected,
    suspicious,
  };
}

module.exports = {
  SCHEMA,
  buildSnapshot,
  saveSnapshot,
  loadSnapshot,
  latestSnapshot,
  compareSnapshots,
  snapshotDir,
  hash,
};