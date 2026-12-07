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
const MAX_NODE_TEXT_WARN = 2000;
const MAX_DAILY_TEXT_WARN = 300;

const ROOTS = new Set(['身份', '项目', '学习', '关系', '避坑', '存储', '想法', '日常', '约定链']);

/**
 * 体检项 → 修复建议。建议必须能回到维护手册，不在这里发明新修法。
 * requiresConfirm=true 的步骤必须先 dry-run / 征得用户同意。
 */
const REPAIR = {
  self_check_failed: { manual: '维护手册 §一', suggestion: '先修检查器或依赖；检查器自检失败时，不要相信报告里的修复建议。' },
  self_layout_missing: { manual: '维护手册 §一', suggestion: '补齐缺失的维护文件（维护手册 / PRIVACY / 插件入口），再重跑体检。' },
  data_missing: { manual: '维护手册 §三.8', suggestion: '确认数据目录路径是否正确；不要新建空目录覆盖旧库。' },
  data_missing_root: { manual: '维护手册 §三.8', suggestion: '确认 MEMORY_ROOT / 数据目录；不要新建空目录覆盖旧库。' },
  data_not_writable: { manual: '维护手册 §三.8', suggestion: '检查目录权限 / 占用；不要用强改权限来绕过。' },
  raw_invalid_json: { manual: '维护手册 §三.2', suggestion: '先备份 raw；坏行按手册修，不要整份重写。', requiresConfirm: true },
  chain_orphan: { manual: '维护手册 §三.2', suggestion: '先 get 看节点；用 move 把节点移到已有链，再处理孤儿链。不要直接把 parent 改成不存在的链。', requiresConfirm: true },
  chain_duplicate: { manual: '维护手册 §三.2', suggestion: '先 audit；确认后 memory_chain action=repair mode=duplicates confirm=true。', requiresConfirm: true },
  chain_node_oversized: { manual: '维护手册 §三.1 / §三.4', suggestion: '先看节点长度和 mergeCount；优先摘要/拆分/迁移；merge_days 先看 maxTextLen，不要默认截断。', requiresConfirm: true },
  relationship_state: { manual: '维护手册 §三.2 / 关系链规范', suggestion: '关系链只放 event；state 逐条判断：稳定身份/约定 → move 到身份链/约定链；具体经历 → 改为 event 或留在关系链；不要批量 repair。', requiresConfirm: true },
  daily_node_oversized: { manual: '维护手册 §三.4', suggestion: '先读当天节点，生成 ≤300 字摘要，再用 memory_chain action=set_day_summary 写回；不要 merge 原始流水。', requiresConfirm: true },
  chain_empty: { manual: '维护手册 §三.2', suggestion: '只对 0 节点、0 子链的测试/演示链 drop；有内容或子链的不要删。', requiresConfirm: true },
  chain_header_stale: { manual: '维护手册 §三.2', suggestion: 'memory_chain action=get 读到 needHeader/needRefresh 后，再写 ≤200 字 header；不要为了补头单独跑一次 LLM。' },
  headers_pending_refine: { manual: '维护手册 §三.2.5', auto: true, suggestion: '链头整理是提炼 LLM 的任务：等下次提炼自动补/刷新。若 lastLlmAt 超过 24 小时或 lastLlmError 非空，再看 §三.6。' },
  project_chain_same_day: { manual: '维护手册 §三.1', suggestion: '先 memory_chain action=merge_days name=<项目链> 看 dry-run；确认后 dryRun=false + confirm=true。', requiresConfirm: true },
  daily_chain_multi: { manual: '维护手册 §三.4', suggestion: '先 get 读当天节点，生成 ≤300 字摘要，再用 memory_chain action=set_day_summary 写回；不要 merge 原始流水。', requiresConfirm: true },
  learning_chain_fragmented: { manual: '维护手册 §三.1.5', suggestion: '先 memory_chain action=group name=学习链-<项目> parent=学习 dryRun=true 看计划；确认后 dryRun=false + confirm=true。', requiresConfirm: true },
  chain_group_header_missing: { manual: '维护手册 §三.1.5', suggestion: '父链只有子链时，给它写一段项目学习索引 header；不要重复子链正文。' },
  index_missing: { manual: '维护手册 §三.5', suggestion: '等后台重建索引，或重启 DSH 触发；不要删 raw 来“修”索引。' },
  index_lag: { manual: '维护手册 §三.5', suggestion: '等提炼/索引追上；不要手工改 index 文件。' },
  index_invalid: { manual: '维护手册 §三.5', suggestion: '按手册重建派生索引；index 坏了可以删了重建，raw 不能删。' },
  draft_backlog: { manual: '维护手册 §三.6', suggestion: '等后台提炼，或重启 DSH 触发；不要手删 draft/pending.jsonl。' },
  draft_old: { manual: '维护手册 §三.6', suggestion: '检查提炼是否在跑；草稿保留，不要为了“清空”删草稿。' },
  refine_error: { manual: '维护手册 §三.6', suggestion: '看 common/refine-state.json 的 lastError；保留草稿，按手册查失败阶段后再重试。' },
  refine_llm_error: { manual: '维护手册 §三.6', suggestion: '看 lastLlmError / provider 配置；不要因为 LLM 失败就删草稿或改 raw。' },
  refine_dead_letters: { manual: '维护手册 §三.6', suggestion: '先看 deadLetters 内容；修因后再重试，不要直接清空。', requiresConfirm: true },
  refine_pending: { manual: '维护手册 §三.6', suggestion: '等后台补链；不要手工把 llmPending 删掉。' },
  refine_stalled: { manual: '维护手册 §三.6', suggestion: '链头待整理且提炼超过 24 小时没跑：检查 DSH 是否在运行、provider 是否可用、lastLlmError；不要手写 24 条链头。' },
  lock_active: { manual: '维护手册 §三.8', suggestion: '说明当前有写入进程；不要删 .write.lock。' },
  lock_stale: { manual: '维护手册 §三.8', suggestion: '确认没有写入进程后，再按手册清理陈旧锁；有进程时不要删。', requiresConfirm: true },
  rules_missing: { manual: '维护手册 §三.7', suggestion: '恢复 docs/RULES.md；不要用一份新规则覆盖旧规则。' },
  rules_resident_marker: { manual: '维护手册 §三.7', suggestion: '修复 RULES.md 的 RESIDENT:BEGIN/END 标记和顺序。' },
  rules_resident_size: { manual: '维护手册 §三.7', suggestion: '精简常驻块，不要删 RULES 正文；常驻块 ≤1200 字。' },
};

function repairMeta(code, fallback = {}) {
  const r = REPAIR[code] || {};
  return {
    suggestion: fallback.suggestion || r.suggestion || fallback.action || '先读维护手册对应章节；只读检查，不要直接改 raw/links。',
    manual: fallback.manual || r.manual || '维护手册 §三',
    requiresConfirm: fallback.requiresConfirm ?? r.requiresConfirm ?? false,
    auto: fallback.auto ?? r.auto ?? false,
  };
}

const SEVERITY_RANK = { error: 0, warn: 1, info: 2 };

function enrichIssues(list) {
  for (const x of list) {
    const m = repairMeta(x.code, x);
    x.suggestion = m.suggestion;
    x.manual = m.manual;
    x.requiresConfirm = m.requiresConfirm;
    x.auto = m.auto;
  }
  return list;
}

/** 把同类问题合成一条修复步骤，给模型/用户一个可执行顺序。 */
function buildRepairPlan(list) {
  const codes = [...new Set(list.map((x) => x.code))];
  return codes.map((code) => {
    const items = list.filter((x) => x.code === code);
    const severity = items.reduce((m, x) => (
      SEVERITY_RANK[x.severity] < SEVERITY_RANK[m] ? x.severity : m
    ), 'info');
    const meta = repairMeta(code, items[0] || {});
    const count = items.reduce((n, x) => (
      n + (Number(x.count) || Number(x.chains) || Number(x.days) || 1)
    ), 0);
    return {
      code,
      severity,
      count,
      suggestion: meta.suggestion,
      manual: meta.manual,
      requiresConfirm: meta.requiresConfirm,
      auto: meta.auto,
      targets: [...new Set(items.map((x) => x.chain || x.project).filter(Boolean))].slice(0, 20),
      examples: [...new Set(items.flatMap((x) => [
        ...(x.action ? [x.action] : []),
        ...(Array.isArray(x.actions) ? x.actions : []),
      ]))].slice(0, 5),
    };
  }).sort((a, b) => (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    || b.count - a.count
    || String(a.code).localeCompare(String(b.code))
  ));
}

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
  const store = new ChainStore(DATA_ROOT, { readOnly: true });
  const rows = store.list();
  const names = new Set(rows.map((r) => String(r.name)));
  let nodes = 0;
  const sameDay = [];
  const dailyBad = [];
  const headerPending = [];
  const oversized = [];
  const dailyOversized = [];
  const relationshipStates = [];
  for (const row of rows) {
    const chain = store.get(row.name);
    const list = Array.isArray(chain?.nodes) ? chain.nodes : [];
    nodes += list.length;
    const childCount = rows.filter((x) => String(x.parent) === String(row.name)).length;
    if (!list.length && !childCount && !ROOTS.has(row.name) && row.name !== '核星') {
      add('chain_empty', 'info', 'chain', '空链：' + row.name, { chain: row.name });
    }
    if (!list.length && childCount && !row.header && !ROOTS.has(row.name) && row.name !== '核星') {
      add('chain_group_header_missing', 'info', 'chain', '父链只有子链、没有头部：' + row.name, {
        chain: row.name,
        children: childCount,
        action: 'memory_chain action=header name=' + row.name + ' text=<项目学习索引>',
      });
    }
    if (row.needHeader || row.needRefresh) {
      headerPending.push({
        chain: row.name,
        reason: row.needHeader ? 'needHeader' : 'needRefresh',
        nodes: row.nodes || 0,
      });
    }
    const parent = String(row.parent || '');
    if (parent && parent !== '核星' && !ROOTS.has(parent) && !names.has(parent)) {
      add('chain_orphan', 'warn', 'chain', '父链不存在：' + row.name + ' → ' + parent, { chain: row.name, parent });
    }
    const seen = new Set();
    let dup = 0;
    for (const n of list) {
      if (!n || n.superseded) continue;
      const chars = String(n.text || '').length;
      const isDaily = row.name === '日常' || /^日常[-_]/.test(String(row.name));
      const isRelationship = row.name === '关系链' || /^关系链[-_]/.test(String(row.name));
      if (isDaily && chars > MAX_DAILY_TEXT_WARN) {
        dailyOversized.push({ chain: row.name, t: n.t, chars, mergeCount: Number(n.mergeCount) || 1 });
      } else if (chars > MAX_NODE_TEXT_WARN) {
        oversized.push({ chain: row.name, t: n.t, chars, mergeCount: Number(n.mergeCount) || 1 });
      }
      if (isRelationship && n.type === 'state') {
        relationshipStates.push({ chain: row.name, t: n.t, who: n.who || '', chars });
      }
      const key = [n.t, n.text].join('\u0000');
      if (seen.has(key)) dup += 1;
      else seen.add(key);
    }
    if (dup) add('chain_duplicate', 'warn', 'chain', '重复节点：' + row.name, {
      chain: row.name,
      count: dup,
      action: 'memory_chain action=repair mode=duplicates confirm=true',
    });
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
    if (row.name === '日常') {
      const days = new Map();
      for (const n of list) {
        if (!n || n.superseded) continue;
        const day = String(n.t || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        days.set(day, (days.get(day) || 0) + 1);
      }
      const bad = [...days.entries()].filter(([, count]) => count > 1);
      if (bad.length) {
        dailyBad.push({
          days: bad.length,
          nodes: bad.reduce((n, [, count]) => n + count, 0),
          extra: bad.reduce((n, [, count]) => n + count - 1, 0),
          details: bad.slice(0, 20).map(([day, count]) => ({ day, count })),
        });
      }
    }
  }
  if (dailyOversized.length) {
    dailyOversized.sort((a, b) => b.chars - a.chars);
    add('daily_node_oversized', 'warn', 'chain',
      '日常节点过长：' + dailyOversized.length + ' 个 > ' + MAX_DAILY_TEXT_WARN + ' 字，最大 ' + dailyOversized[0].chars + ' 字', {
        count: dailyOversized.length,
        maxChars: dailyOversized[0].chars,
        chains: [...new Set(dailyOversized.map((x) => x.chain))].slice(0, 20),
        details: dailyOversized.slice(0, 10),
        action: '先读维护手册 §三.4；用 memory_chain action=set_day_summary 写 ≤300 字摘要，不要 merge 原始流水',
      });
  }
  if (oversized.length) {
    oversized.sort((a, b) => b.chars - a.chars);
    add('chain_node_oversized', 'warn', 'chain',
      '节点文本过长：' + oversized.length + ' 个 > ' + MAX_NODE_TEXT_WARN + ' 字，最大 ' + oversized[0].chars + ' 字', {
        count: oversized.length,
        maxChars: oversized[0].chars,
        chains: [...new Set(oversized.map((x) => x.chain))].slice(0, 20),
        details: oversized.slice(0, 10),
        action: '先读维护手册 §三.1 / §三.4；优先摘要/拆分/迁移；merge_days 先看 maxTextLen，不要默认截断',
      });
  }
  if (relationshipStates.length) {
    relationshipStates.sort((a, b) => String(a.t).localeCompare(String(b.t)));
    add('relationship_state', 'warn', 'chain',
      '关系链含 state 节点：' + relationshipStates.length + ' 条（关系链应全是 event）', {
        count: relationshipStates.length,
        chains: [...new Set(relationshipStates.map((x) => x.chain))].slice(0, 20),
        dates: [...new Set(relationshipStates.map((x) => String(x.t || '').slice(0, 10)))].filter(Boolean).slice(0, 20),
        details: relationshipStates.slice(0, 30),
        action: 'memory_chain action=get name=关系链；逐条判断后 move/改写，不要批量 repair',
      });
  }
  // 同一项目的学习链不该在「学习」根下平铺成兄弟链；用项目链名做项目识别。
  const projects = rows
    .map((r) => String(r.name || ''))
    .filter((name) => /^项目链[-_]/.test(name))
    .map((name) => name.replace(/^项目链[-_]/, '').trim())
    .filter(Boolean);
  const learningSiblings = rows.filter((r) => (
    String(r.parent) === '学习' && /^学习链-/.test(String(r.name))
  ));
  for (const project of [...new Set(projects)]) {
    const groupName = '学习链-' + project;
    const matches = learningSiblings.filter((r) => (
      String(r.name) !== groupName && String(r.name).startsWith(groupName)
    ));
    if (matches.length < 3) continue;
    add('learning_chain_fragmented', 'warn', 'chain', '学习链按项目分叉：' + project + ' 有 ' + matches.length + ' 条兄弟学习链', {
      project,
      count: matches.length,
      nodes: matches.reduce((n, r) => n + (Number(r.nodes) || 0), 0),
      chains: matches.map((r) => r.name).slice(0, 30),
      action: 'memory_chain action=group name=' + groupName + ' parent=学习 dryRun=true',
    });
  }
  if (sameDay.length) {
    add('project_chain_same_day', 'warn', 'chain', '项目链同一天有多个未作废节点', {
      chains: sameDay.length,
      nodes: sameDay.reduce((n, x) => n + x.nodes, 0),
      days: sameDay.reduce((n, x) => n + x.days, 0),
      details: sameDay.slice(0, 20),
      action: 'memory_chain action=merge_days name=' + (sameDay[0]?.chain || '<项目链>'),
      actions: sameDay.slice(0, 20).map((x) => 'memory_chain action=merge_days name=' + x.chain),
    });
  }
  if (dailyBad.length) {
    add('daily_chain_multi', 'warn', 'chain', '日常链同一天有多个未作废节点', {
      days: dailyBad.reduce((n, x) => n + x.days, 0),
      nodes: dailyBad.reduce((n, x) => n + x.nodes, 0),
      extra: dailyBad.reduce((n, x) => n + x.extra, 0),
      details: dailyBad.flatMap((x) => x.details).slice(0, 30),
      action: 'memory_chain action=get name=日常',
      actions: [
        'memory_chain action=get name=日常',
        'memory_chain action=set_day_summary name=日常 date=<YYYY-MM-DD> text=<≤300 字摘要> confirm=true',
      ],
    });
  }
  if (headerPending.length) {
    add('headers_pending_refine', 'info', 'chain', '链头待提炼整理：' + headerPending.length + ' 条', {
      count: headerPending.length,
      chains: headerPending.slice(0, 30),
      auto: true,
      action: '等下次提炼 LLM 整理；不要逐条手写',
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
  return {
    runs: Number(st.runs) || 0,
    dead,
    llmPending,
    lastRunAt: st.lastRunAt || '',
    lastLlmAt: st.lastLlmAt || '',
    lastLlmError: st.lastLlmError ? String(st.lastLlmError).slice(0, 160) : '',
  };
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
  if (issues.some((x) => x.code === 'headers_pending_refine') && refine.lastLlmAt) {
    const age = Date.now() - Date.parse(refine.lastLlmAt);
    if (Number.isFinite(age) && age > 24 * 60 * 60 * 1000) {
      add('refine_stalled', 'warn', 'refine', '链头待整理，但提炼超过 24 小时没有运行', {
        lastLlmAt: refine.lastLlmAt,
        ageHours: Math.round(age / 3600000),
        action: '检查 DSH / provider；不要手写链头',
      });
    }
  }
  const lock = fs.existsSync(DATA_ROOT) ? checkLock() : { active: false };
  const rules = checkRules();
  const self = checkSelf();

  let code = null;
  try {
    code = require('./dead-path-check').scan();
  } catch (e) {
    add('code_check_failed', 'warn', 'code', '死路扫描失败：' + (e && e.message ? e.message : e));
  }

  const errors = issues.filter((x) => x.severity === 'error').length;
  const warns = issues.filter((x) => x.severity === 'warn').length;
  enrichIssues(issues);
  const repairPlan = buildRepairPlan(issues);
  const report = {
    schema: 1,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    dataRoot: DATA_ROOT,
    self,
    ok: errors === 0,
    summary: {
      errors,
      warnings: warns,
      issues: issues.length,
      repairSteps: repairPlan.length,
      codeIssues: code && code.summary ? code.summary.issues : null,
      codeWarnings: code && code.summary ? code.summary.warnings : null,
    },
    stats: { raw, index, chains: chain, draft, refine, lock, rules },
    repairPlan,
    issues,
    code,
  };

  const out = JSON.stringify(report, null, 2);
  if (WRITE) {
    const common = path.join(DATA_ROOT, 'common');
    try {
      fs.mkdirSync(common, { recursive: true });
      fs.writeFileSync(path.join(common, 'health.json'), out, 'utf8');
      fs.appendFileSync(path.join(common, 'health-log.jsonl'), JSON.stringify({
        checkedAt: report.checkedAt,
        ok: report.ok,
        self: report.self,
        summary: report.summary,
        codes: issues.map((x) => x.code),
        repairCodes: repairPlan.map((x) => x.code),
        code: code && code.summary ? code.summary : null,
      }) + '\n', 'utf8');
      console.log('已写入 ' + path.join(common, 'health.json'));
    } catch (e) {
      const permission = e && (e.code === 'EACCES' || e.code === 'EPERM');
      console.error(JSON.stringify({
        ok: false,
        error: {
          code: permission ? 'data_not_writable' : 'health.write',
          message: permission ? '数据目录不可写，体检报告未保存' : '体检报告写入失败',
          detail: String((e && (e.code || e.message)) || e).slice(0, 200),
        },
      }, null, 2));
      process.exitCode = 2;
      return;
    }
  } else {
    console.log(out);
  }
  if (errors) process.exitCode = 2;
}

main();