/**
 * health-check.js — 核星本地自检 v0.1
 *
 * 只读：默认不写任何文件，只打印 JSON。
 * 加 --write 才写 common/health.json + common/health-log.jsonl。
 *
 * 用法：
 *   node tools/health-check.js
 *   node tools/health-check.js --write
 *   node tools/health-check.js --data "C:/path/to/dsh-memory" --json
 *
 * 报告只用于本地诊断。后续如需发送，必须先经过用户确认，并剥离链名/路径等字段。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ChainStore } = require('../src/chain');
const { readResidentSpecFrom } = require('../src/adapter_pure');

const SELF_VERSION = '0.1.0';

const ROOTS = new Set(['身份', '项目', '学习', '关系', '避坑', '存储', '想法', '日常', '约定链']);

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : '';
}

const DATA_ROOT = path.resolve(
  argValue('--data')
  || process.env.MEMORY_ROOT
  || (process.env.APPDATA
    ? path.join(process.env.APPDATA, 'dsh-memory')
    : path.join(os.homedir(), '.config', 'dsh-memory')),
);
const WRITE = process.argv.includes('--write');

const issues = [];
function add(code, severity, area, message, extra = {}) {
  issues.push({ code, severity, area, message, ...extra });
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function countRaw() {
  const dir = path.join(DATA_ROOT, 'raw');
  if (!fs.existsSync(dir)) return { files: 0, records: 0, invalid: 0 };
  let files = 0;
  let records = 0;
  let invalid = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.jsonl')) continue;
    files += 1;
    const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      records += 1;
      try { JSON.parse(line); } catch { invalid += 1; }
    }
  }
  return { files, records, invalid };
}

function checkChains() {
  const linksDir = path.join(DATA_ROOT, 'links');
  if (!fs.existsSync(linksDir)) {
    add('data_missing', 'error', 'storage', '缺少 links/ 目录，链网不可读');
    return { chains: 0, nodes: 0 };
  }
  const store = new ChainStore(DATA_ROOT);
  const rows = store.list();
  const names = new Set(rows.map((r) => String(r.name)));
  let nodes = 0;
  const sameDay = [];
  for (const row of rows) {
    const chain = store.get(row.name);
    const list = Array.isArray(chain?.nodes) ? chain.nodes : [];
    nodes += list.length;
    if (!list.length && !ROOTS.has(row.name) && row.name !== '核星') {
      add('chain_empty', 'info', 'chain', '空链：' + row.name, { chain: row.name });
    }
    if (row.needHeader || row.needRefresh) {
      add('chain_header_stale', 'info', 'chain', '链头待补/待刷新：' + row.name, { chain: row.name });
    }
    const parent = String(row.parent || '');
    if (parent && parent !== '核星' && !ROOTS.has(parent) && !names.has(parent)) {
      add('chain_orphan', 'warn', 'chain', '父链不存在：' + row.name + ' → ' + parent, { chain: row.name, parent });
    }
    const seen = new Set();
    let dup = 0;
    for (const n of list) {
      if (!n || n.superseded) continue;
      const key = [n.t, n.text].join('\u0000');
      if (seen.has(key)) dup += 1;
      else seen.add(key);
    }
    if (dup) add('chain_duplicate', 'warn', 'chain', '重复节点：' + row.name, { chain: row.name, count: dup });
    if (/^项目链[-_]/.test(String(row.name))) {
      const days = new Map();
      for (const n of list) {
        if (!n || n.superseded) continue;
        const day = String(n.t || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        days.set(day, (days.get(day) || 0) + 1);
      }
      const bad = [...days.entries()].filter(([, count]) => count > 1);
      if (bad.length) {
        sameDay.push({
          chain: row.name,
          days: bad.length,
          nodes: bad.reduce((n, [, count]) => n + count, 0),
          extra: bad.reduce((n, [, count]) => n + count - 1, 0),
        });
      }
    }
  }
  if (sameDay.length) {
    add('project_chain_same_day', 'warn', 'chain', '项目链同一天有多个未作废节点', {
      chains: sameDay.length,
      nodes: sameDay.reduce((n, x) => n + x.nodes, 0),
      days: sameDay.reduce((n, x) => n + x.days, 0),
      details: sameDay.slice(0, 20),
      action: 'memory_chain action=merge_days name=<项目链>',
    });
  }
  return { chains: rows.length, nodes };
}

function checkIndex(raw) {
  const dir = path.join(DATA_ROOT, 'index');
  const xvec = path.join(dir, 'vectors.xvec');
  const metaFile = path.join(dir, 'vectors.meta.json');
  if (!fs.existsSync(xvec) || !fs.existsSync(metaFile)) {
    if (raw.records > 0) add('index_missing', 'warn', 'index', 'raw 有数据但向量索引缺失', { raw: raw.records });
    return { items: 0 };
  }
  const meta = readJson(metaFile, null);
  const items = Array.isArray(meta?.items) ? meta.items.length : 0;
  if (!meta || !Number(meta.dim)) {
    add('index_invalid', 'warn', 'index', 'vectors.meta.json 无效');
  } else if (raw.records - items > 20) {
    add('index_lag', 'info', 'index', '索引落后于 raw', { raw: raw.records, index: items, diff: raw.records - items });
  }
  return { items };
}

function checkDraft() {
  const file = path.join(DATA_ROOT, 'draft', 'pending.jsonl');
  if (!fs.existsSync(file)) return { pending: 0, oldestMinutes: 0 };
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  let oldest = 0;
  for (const line of lines) {
    try {
      const r = JSON.parse(line);
      const t = Date.parse(String(r.t || '').replace(' ', 'T'));
      if (Number.isFinite(t)) oldest = Math.max(oldest, Date.now() - t);
    } catch { /* 坏行由提炼层处理 */ }
  }
  const pending = lines.length;
  const oldestMinutes = Math.round(oldest / 60000);
  if (pending >= 100) add('draft_backlog', 'warn', 'refine', '草稿积压', { pending, oldestMinutes });
  else if (pending > 0 && oldestMinutes >= 60) add('draft_old', 'info', 'refine', '最老草稿超过 1 小时', { pending, oldestMinutes });
  return { pending, oldestMinutes };
}

function checkRefine() {
  const st = readJson(path.join(DATA_ROOT, 'common', 'refine-state.json'), {}) || {};
  const dead = Array.isArray(st.deadLetters) ? st.deadLetters.length : 0;
  const llmPending = Array.isArray(st.llmPending) ? st.llmPending.length : 0;
  if (st.lastError) add('refine_error', 'warn', 'refine', '上次提炼失败', { error: String(st.lastError).slice(0, 160) });
  if (st.lastLlmError) add('refine_llm_error', 'info', 'refine', '上次 LLM 提炼失败', { error: String(st.lastLlmError).slice(0, 160) });
  if (dead) add('refine_dead_letters', 'warn', 'refine', '提炼死信未清', { count: dead });
  if (llmPending) add('refine_pending', 'info', 'refine', 'LLM 提炼待处理', { count: llmPending });
  return { runs: Number(st.runs) || 0, dead, llmPending };
}

function checkLock() {
  const file = path.join(DATA_ROOT, '.write.lock');
  if (!fs.existsSync(file)) return { active: false };
  let info = {};
  try { info = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 坏锁按陈旧处理 */ }
  const pid = Number(info.pid) || 0;
  let alive = false;
  if (pid) {
    try { process.kill(pid, 0); alive = true; } catch { alive = false; }
  }
  const age = Number(info.at) ? Date.now() - Number(info.at) : 0;
  if (!alive && age > 30000) add('lock_stale', 'warn', 'runtime', '写锁残留：进程不存在且超过 30 秒', { pid, ageMs: age });
  else if (alive) add('lock_active', 'info', 'runtime', '当前有写入进程', { pid });
  return { active: true, pid, alive, ageMs: age };
}

function checkRules() {
  const file = path.join(__dirname, '..', 'docs', 'RULES.md');
  if (!fs.existsSync(file)) {
    add('rules_missing', 'error', 'plugin', 'docs/RULES.md 不存在');
    return null;
  }
  const text = fs.readFileSync(file, 'utf8');
  const block = readResidentSpecFrom(text);
  if (!block) {
    add('rules_resident_marker', 'error', 'plugin', '常驻块标记缺失、为空或顺序不对');
    return null;
  }
  if (block.length > 1200) add('rules_resident_size', 'warn', 'plugin', '常驻块超过 1200 字', { chars: block.length });
  return { residentChars: block.length };
}

function checkSelf() {
  const root = path.join(__dirname, '..');
  const core = {
    chainModule: typeof ChainStore === 'function',
    residentParser: typeof readResidentSpecFrom === 'function',
    reportSchema: true,
  };
  const layout = {
    manual: fs.existsSync(path.join(root, 'docs', '维护手册.md')),
    privacy: fs.existsSync(path.join(root, 'PRIVACY.md')),
    pluginEntry: fs.existsSync(path.join(root, 'dsh-plugin', 'src', 'index.ts')),
  };
  const failedCore = Object.entries(core).filter(([, ok]) => !ok).map(([name]) => name);
  const missingLayout = Object.entries(layout).filter(([, ok]) => !ok).map(([name]) => name);
  if (failedCore.length) {
    add('self_check_failed', 'error', 'self', '检查器自检失败：' + failedCore.join('、'), { failed: failedCore });
  }
  if (missingLayout.length) {
    add('self_layout_missing', 'info', 'self', '维护文件不完整：' + missingLayout.join('、'), { missing: missingLayout });
  }
  return {
    version: SELF_VERSION,
    mode: WRITE ? 'write' : 'read-only',
    ok: failedCore.length === 0,
    checks: { ...core, ...layout },
  };
}

function main() {
  const started = Date.now();
  let writable = true;
  try { fs.accessSync(DATA_ROOT, fs.constants.W_OK); } catch { writable = false; }
  if (!fs.existsSync(DATA_ROOT)) {
    add('data_missing_root', 'error', 'storage', '数据目录不存在：' + DATA_ROOT);
  } else if (!writable) {
    add('data_not_writable', 'error', 'storage', '数据目录不可写：' + DATA_ROOT);
  }

  const raw = fs.existsSync(DATA_ROOT) ? countRaw() : { files: 0, records: 0, invalid: 0 };
  if (raw.invalid) add('raw_invalid_json', 'warn', 'storage', 'raw 里有无法解析的行', { invalid: raw.invalid });
  const chain = fs.existsSync(DATA_ROOT) ? checkChains() : { chains: 0, nodes: 0 };
  const index = fs.existsSync(DATA_ROOT) ? checkIndex(raw) : { items: 0 };
  const draft = fs.existsSync(DATA_ROOT) ? checkDraft() : { pending: 0, oldestMinutes: 0 };
  const refine = fs.existsSync(DATA_ROOT) ? checkRefine() : { runs: 0, dead: 0, llmPending: 0 };
  const lock = fs.existsSync(DATA_ROOT) ? checkLock() : { active: false };
  const rules = checkRules();
  const self = checkSelf();

  const errors = issues.filter((x) => x.severity === 'error').length;
  const warns = issues.filter((x) => x.severity === 'warn').length;
  const report = {
    schema: 1,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    dataRoot: DATA_ROOT,
    self,
    ok: errors === 0,
    summary: { errors, warnings: warns, issues: issues.length },
    stats: { raw, index, chains: chain, draft, refine, lock, rules },
    issues,
  };

  const out = JSON.stringify(report, null, 2);
  if (WRITE) {
    const common = path.join(DATA_ROOT, 'common');
    fs.mkdirSync(common, { recursive: true });
    fs.writeFileSync(path.join(common, 'health.json'), out, 'utf8');
    fs.appendFileSync(path.join(common, 'health-log.jsonl'), JSON.stringify({
      checkedAt: report.checkedAt,
      ok: report.ok,
      self: report.self,
      summary: report.summary,
      codes: issues.map((x) => x.code),
    }) + '\n', 'utf8');
    console.log('已写入 ' + path.join(common, 'health.json'));
  } else {
    console.log(out);
  }
  if (errors) process.exitCode = 2;
}

main();