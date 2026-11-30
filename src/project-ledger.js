/**
 * project-ledger.js — 项目档案功能账本（任务模式 P0）
 *
 * 只做两层：
 *   项目最终目标
 *   └─ 功能 A / B / C（功能卡）
 *
 * 功能内部的 A1/A2/A3 是临时计划，不进项目档案；完成功能时提炼成功能卡。
 * 账本写在项目目录的 project.md 里：
 *   - 人看 VIEW 块（功能清单、功能卡、最近变更）
 *   - 工具读写 STATE 块（JSON，唯一真源）
 *
 * 不写 raw / links / 链网；P0 只碰 project.md。
 */
const fs = require('fs');
const path = require('path');
const { withWriteLock } = require('./lock');

const SCHEMA = 1;
const PROJECT_FILE = 'project.md';
const LOCK_NAME = '.project.lock';

const VIEW_BEGIN = '<!-- LEDGER:VIEW:BEGIN -->';
const VIEW_END = '<!-- LEDGER:VIEW:END -->';
const STATE_BEGIN = '<!-- LEDGER:STATE:BEGIN -->';
const STATE_END = '<!-- LEDGER:STATE:END -->';

const FEATURE_STATUSES = ['todo', 'doing', 'blocked', 'done', 'abandoned'];
const FINAL_STATUSES = ['active', 'done', 'abandoned'];

function nowIso() {
  return new Date().toISOString();
}

function str(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function list(v) {
  if (Array.isArray(v)) return v.map(str).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return [];
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function ledgerFile(dir) {
  return path.join(dir, PROJECT_FILE);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now().toString(36);
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    throw e;
  }
}

function extractBlock(text, begin, end) {
  const start = String(text || '').indexOf(begin);
  if (start < 0) return null;
  const bodyStart = start + begin.length;
  const finish = String(text || '').indexOf(end, bodyStart);
  if (finish < 0) return null;
  return { start, end: finish + end.length, body: text.slice(bodyStart, finish) };
}

function replaceBlock(text, begin, end, body) {
  const block = extractBlock(text, begin, end);
  const rendered = begin + '\n' + String(body).replace(/\s+$/, '') + '\n' + end;
  if (!block) {
    const base = String(text || '').replace(/\s+$/, '');
    return base + (base ? '\n\n' : '') + rendered + '\n';
  }
  return text.slice(0, block.start) + rendered + text.slice(block.end);
}

function parseState(text) {
  const block = extractBlock(text, STATE_BEGIN, STATE_END);
  if (!block) return null;
  try {
    return JSON.parse(block.body.trim());
  } catch (e) {
    throw new Error('项目档案 STATE 块 JSON 解析失败：' + e.message);
  }
}

function normalizeDecision(d) {
  if (!d || typeof d !== 'object') throw new Error('决策不是对象');
  const out = { d: str(d.d), why: str(d.why), rejected: list(d.rejected) };
  if (!out.d) throw new Error('决策缺 d');
  if (!out.why) throw new Error('决策缺 why');
  return out;
}

function normalizeImplementation(im) {
  if (!im || typeof im !== 'object') throw new Error('实现路径不是对象');
  const out = { path: str(im.path), what: str(im.what) };
  if (!out.path) throw new Error('实现路径缺 path');
  return out;
}

function normalizeCheck(c) {
  if (!c || typeof c !== 'object') throw new Error('验收证据不是对象');
  const out = { item: str(c.item), evidence: str(c.evidence) };
  if (!out.item) throw new Error('验收证据缺 item（完成标准原文）');
  if (!out.evidence) throw new Error('验收证据缺 evidence');
  return out;
}

function validateFeature(f, at, errors) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) {
    errors.push(at + ' 不是对象');
    return;
  }
  if (!str(f.id)) errors.push(at + ' 缺 id');
  if (!str(f.title)) errors.push(at + ' 缺 title');
  if (!FEATURE_STATUSES.includes(f.status)) errors.push(at + ' status 不合法：' + f.status);
  if (typeof f.summary !== 'string') errors.push(at + ' summary 不是字符串');
  if (!Array.isArray(f.doneWhen)) errors.push(at + ' doneWhen 不是数组');
  if (!Array.isArray(f.decisions)) errors.push(at + ' decisions 不是数组');
  if (!Array.isArray(f.implementation)) errors.push(at + ' implementation 不是数组');
  if (!Array.isArray(f.evidence)) errors.push(at + ' evidence 不是数组');
  if (!Array.isArray(f.rawRefs)) errors.push(at + ' rawRefs 不是数组');
  if (!Array.isArray(f.checks)) errors.push(at + ' checks 不是数组');
  if (typeof f.version !== 'number') errors.push(at + ' version 不是数字');
  for (const d of Array.isArray(f.decisions) ? f.decisions : []) {
    if (!d || typeof d !== 'object') errors.push(at + ' 有决策不是对象');
    else {
      if (!str(d.d)) errors.push(at + ' 有决策缺 d');
      if (!str(d.why)) errors.push(at + ' 有决策缺 why');
      if (!Array.isArray(d.rejected)) errors.push(at + ' 有决策缺 rejected 数组');
    }
  }
  for (const im of Array.isArray(f.implementation) ? f.implementation : []) {
    if (!im || typeof im !== 'object' || !str(im.path)) errors.push(at + ' 有实现路径缺 path');
  }
  for (const c of Array.isArray(f.checks) ? f.checks : []) {
    if (!c || typeof c !== 'object' || !str(c.item) || !str(c.evidence)) {
      errors.push(at + ' 有验收证据缺 item/evidence');
    }
  }
  if (f.status === 'done') {
    if (!str(f.summary)) errors.push(at + ' 已完成功能缺 summary');
    if (!(Array.isArray(f.evidence) && f.evidence.length)
      && !(Array.isArray(f.checks) && f.checks.length)) {
      errors.push(at + ' 已完成功能缺 evidence/check');
    }
    if (Array.isArray(f.doneWhen)) {
      const missing = f.doneWhen.filter((item) => !(Array.isArray(f.checks)
        && f.checks.some((c) => c && c.item === item)));
      if (missing.length) errors.push(at + ' 已完成功能完成标准缺验收：' + missing.join('、'));
    }
  }
}

function validateState(state) {
  const errors = [];
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('项目档案不是对象');
  }
  if (state.schema !== SCHEMA) errors.push('schema 必须是 ' + SCHEMA);
  if (!str(state.projectId)) errors.push('缺 projectId');
  if (!str(state.title)) errors.push('缺 title');
  const g = state.finalGoal;
  if (!g || typeof g !== 'object' || Array.isArray(g)) {
    errors.push('缺 finalGoal');
  } else {
    if (!str(g.id)) errors.push('finalGoal 缺 id');
    if (!str(g.title)) errors.push('finalGoal 缺 title');
    if (!FINAL_STATUSES.includes(g.status)) errors.push('finalGoal.status 不合法：' + g.status);
    if (!Array.isArray(g.doneWhen)) errors.push('finalGoal.doneWhen 不是数组');
    if (typeof g.summary !== 'string') errors.push('finalGoal.summary 不是字符串');
    if (typeof g.version !== 'number') errors.push('finalGoal.version 不是数字');
  }
  if (!Array.isArray(state.features)) {
    errors.push('features 不是数组');
  } else {
    const ids = new Set();
    for (let i = 0; i < state.features.length; i++) {
      const f = state.features[i];
      validateFeature(f, 'features[' + i + ']', errors);
      if (f && f.id) {
        if (ids.has(f.id)) errors.push('功能 id 重复：' + f.id);
        ids.add(f.id);
      }
    }
    const doing = state.features.filter((f) => f && f.status === 'doing');
    if (doing.length > 1) errors.push('同时有多个进行中功能：' + doing.map((f) => f.id).join('、'));
  }
  if (!Array.isArray(state.history)) errors.push('history 不是数组');
  if (errors.length) throw new Error('项目档案不合法：' + errors.join('；'));
  return state;
}

function pushHistory(state, event, featureId, detail) {
  state.history.push({
    at: nowIso(),
    event: str(event),
    featureId: str(featureId),
    detail: str(detail),
  });
}

function nextFeatureId(features) {
  let max = 0;
  for (const f of features || []) {
    const m = /^F-(\d+)$/.exec(str(f.id));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return 'F-' + String(max + 1).padStart(3, '0');
}

function makeFeature(input, features) {
  const id = str(input.id) || nextFeatureId(features);
  const status = str(input.status) || 'todo';
  if (!FEATURE_STATUSES.includes(status)) throw new Error('功能 status 不合法：' + status);
  const title = str(input.title);
  if (!title) throw new Error('功能缺 title');
  if ((features || []).some((f) => f.id === id)) throw new Error('功能 id 已存在：' + id);
  return {
    id,
    title,
    status,
    doneWhen: list(input.doneWhen),
    summary: str(input.summary),
    decisions: Array.isArray(input.decisions) ? input.decisions.map(normalizeDecision) : [],
    implementation: Array.isArray(input.implementation) ? input.implementation.map(normalizeImplementation) : [],
    evidence: list(input.evidence),
    rawRefs: list(input.rawRefs),
    checks: Array.isArray(input.checks) ? input.checks.map(normalizeCheck) : [],
    blockedReason: '',
    reopenReason: '',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    completedAt: '',
    reopenedAt: '',
    version: 1,
  };
}

function refreshFinal(state) {
  const total = state.features.length;
  const allResolved = total > 0 && state.features.every((f) => f.status === 'done' || f.status === 'abandoned');
  let next = 'active';
  if (allResolved) {
    next = state.features.some((f) => f.status === 'done') ? 'done' : 'abandoned';
  }
  if (state.finalGoal.status !== next) {
    state.finalGoal.status = next;
    state.finalGoal.completedAt = next === 'active' ? '' : (state.finalGoal.completedAt || nowIso());
    state.finalGoal.updatedAt = nowIso();
  }
}

function featureOf(state, id) {
  const f = state.features.find((x) => x.id === str(id));
  if (!f) throw new Error('没有这个功能：' + str(id));
  return f;
}

function appendUnique(arr, value, key) {
  const k = key(value);
  if (!arr.some((x) => key(x) === k)) arr.push(value);
}

function addDecisionTo(f, input) {
  const d = normalizeDecision(input);
  appendUnique(f.decisions, d, (x) => x.d + '\u0000' + x.why);
  return d;
}

function addImplementationTo(f, input) {
  const im = normalizeImplementation(input);
  appendUnique(f.implementation, im, (x) => x.path + '\u0000' + x.what);
  return im;
}

function addCheckTo(f, input) {
  const c = normalizeCheck(input);
  const existing = f.checks.find((x) => x.item === c.item);
  if (existing) existing.evidence = c.evidence;
  else f.checks.push(c);
  return c;
}

function getFeature(dir, id) {
  const { state } = loadLedger(dir);
  return featureOf(state, id);
}

function statusText(status) {
  return {
    todo: '待开始',
    doing: '进行中',
    blocked: '阻塞',
    done: '已完成',
    abandoned: '已放弃',
    active: '进行中',
  }[status] || status;
}

function checkbox(status) {
  if (status === 'done') return 'x';
  if (status === 'abandoned') return '-';
  return ' ';
}

function historyText(h) {
  const labels = {
    project_created: '建立项目档案',
    feature_added: '新增功能',
    feature_started: '开始功能',
    feature_updated: '更新功能',
    feature_completed: '完成功能',
    feature_reopened: '重开功能',
    feature_abandoned: '放弃功能',
    feature_blocked: '功能阻塞',
    feature_unblocked: '解除阻塞',
    final_updated: '更新最终目标',
    decision_added: '记录决策',
    implementation_added: '记录实现',
    evidence_added: '记录验证',
    check_added: '记录验收',
    raw_ref_added: '记录原文引用',
  };
  return (labels[h.event] || h.event || '变更') + (h.detail ? '：' + h.detail : '');
}

function renderView(state) {
  const lines = [];
  lines.push('## 最终目标');
  lines.push('- 目标：' + state.finalGoal.title);
  lines.push('- 状态：' + statusText(state.finalGoal.status));
  if (state.finalGoal.doneWhen.length) {
    lines.push('- 完成标准：' + state.finalGoal.doneWhen.join('；'));
  }
  if (state.finalGoal.summary) lines.push('- 摘要：' + state.finalGoal.summary);
  const done = state.features.filter((f) => f.status === 'done').length;
  const abandoned = state.features.filter((f) => f.status === 'abandoned').length;
  if (state.features.length) {
    lines.push('- 进度：' + done + '/' + state.features.length + ' 完成'
      + (abandoned ? '，' + abandoned + ' 放弃' : ''));
  }

  lines.push('');
  lines.push('## 功能清单');
  if (!state.features.length) lines.push('（还没有功能）');
  for (const f of state.features) {
    lines.push('');
    lines.push('- [' + checkbox(f.status) + '] **' + f.id + ' ' + f.title + '** — ' + statusText(f.status));
    if (f.summary) lines.push('  - 摘要：' + f.summary);
    if (f.status !== 'done' && f.doneWhen.length) {
      lines.push('  - 完成标准：' + f.doneWhen.join('；'));
    }
    if (f.status === 'blocked' && f.blockedReason) lines.push('  - 阻塞：' + f.blockedReason);
    for (const d of f.decisions) {
      lines.push('  - 决策：' + d.d + '（原因：' + d.why
        + (d.rejected.length ? '；否掉：' + d.rejected.join('、') : '') + '）');
    }
    for (const im of f.implementation) {
      lines.push('  - 实现：`' + im.path + '`' + (im.what ? ' — ' + im.what : ''));
    }
    for (const ev of f.evidence) lines.push('  - 验证：' + ev);
    for (const c of f.checks) lines.push('  - 验收：' + c.item + ' → ' + c.evidence);
  }

  const recent = state.history.slice(-6).reverse();
  if (recent.length) {
    lines.push('');
    lines.push('## 最近变更');
    for (const h of recent) {
      lines.push('- ' + h.at + (h.featureId ? ' · ' + h.featureId : '') + ' · ' + historyText(h));
    }
  }
  return lines.join('\n');
}

function writeLedger(dir, state) {
  validateState(state);
  ensureDir(dir);
  const file = ledgerFile(dir);
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!text.trim()) text = '# 项目档案 · ' + state.title + '\n';
  text = replaceBlock(text, VIEW_BEGIN, VIEW_END, renderView(state));
  text = replaceBlock(text, STATE_BEGIN, STATE_END, JSON.stringify(state, null, 2));
  atomicWrite(file, text);
  return { file, state };
}

function loadLedger(dir) {
  const file = ledgerFile(dir);
  if (!fs.existsSync(file)) {
    throw new Error('项目档案不存在：' + file + '（先运行 init）');
  }
  const text = fs.readFileSync(file, 'utf8');
  const state = parseState(text);
  if (!state) throw new Error('项目档案缺少 LEDGER:STATE 受控块：' + file);
  validateState(state);
  return { file, dir, state, text };
}

function mutate(dir, fn) {
  return withWriteLock(dir, () => {
    const { state } = loadLedger(dir);
    const next = clone(state);
    const result = fn(next);
    validateState(next);
    writeLedger(dir, next);
    return result === undefined ? next : result;
  }, { name: LOCK_NAME });
}

function initLedger(dir, opts = {}) {
  if (!str(dir)) throw new Error('init 需要项目目录');
  ensureDir(dir);
  return withWriteLock(dir, () => {
    const file = ledgerFile(dir);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (existing && parseState(existing)) {
      throw new Error('项目档案已经有功能账本：' + file);
    }
    const projectId = str(opts.projectId) || path.basename(path.resolve(dir));
    const title = str(opts.title) || projectId;
    const goalTitle = str(opts.goalTitle) || title;
    const state = {
      schema: SCHEMA,
      projectId,
      title,
      finalGoal: {
        id: 'G-0',
        title: goalTitle,
        status: 'active',
        doneWhen: list(opts.doneWhen),
        summary: str(opts.goalSummary),
        createdAt: nowIso(),
        updatedAt: nowIso(),
        completedAt: '',
        version: 1,
      },
      features: [],
      history: [],
    };
    for (const input of Array.isArray(opts.features) ? opts.features : []) {
      state.features.push(makeFeature(input, state.features));
    }
    pushHistory(state, 'project_created', '', goalTitle);
    refreshFinal(state);
    validateState(state);
    writeLedger(dir, state);
    return { file, state };
  }, { name: LOCK_NAME });
}

function addFeature(dir, input = {}) {
  return mutate(dir, (state) => {
    const f = makeFeature(input, state.features);
    state.features.push(f);
    pushHistory(state, 'feature_added', f.id, f.title);
    refreshFinal(state);
    return state;
  });
}

function updateFeature(dir, id, patch = {}) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    let changed = false;
    let reopened = false;
    if (patch.title !== undefined) {
      const title = str(patch.title);
      if (!title) throw new Error('功能 title 不能为空');
      f.title = title;
      changed = true;
    }
    if (patch.summary !== undefined) {
      f.summary = str(patch.summary);
      changed = true;
    }
    if (patch.doneWhen !== undefined) {
      const next = list(patch.doneWhen);
      if (JSON.stringify(next) !== JSON.stringify(f.doneWhen)) {
        f.doneWhen = next;
        f.checks = [];
        changed = true;
        if (f.status === 'done') {
          f.status = 'todo';
          f.completedAt = '';
          f.reopenedAt = nowIso();
          f.reopenReason = '完成标准修改，自动重开';
          reopened = true;
        }
      }
    }
    if (!changed) throw new Error('没有可更新的字段');
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, reopened ? 'feature_reopened' : 'feature_updated', f.id,
      reopened ? f.reopenReason : '字段更新');
    refreshFinal(state);
    return state;
  });
}

function updateFinalGoal(dir, patch = {}) {
  return mutate(dir, (state) => {
    const g = state.finalGoal;
    let changed = false;
    if (patch.title !== undefined) {
      const title = str(patch.title);
      if (!title) throw new Error('最终目标 title 不能为空');
      g.title = title;
      changed = true;
    }
    if (patch.summary !== undefined) {
      g.summary = str(patch.summary);
      changed = true;
    }
    if (patch.doneWhen !== undefined) {
      g.doneWhen = list(patch.doneWhen);
      changed = true;
    }
    if (!changed) throw new Error('没有可更新的字段');
    g.version = Number(g.version || 1) + 1;
    g.updatedAt = nowIso();
    pushHistory(state, 'final_updated', '', g.title);
    return state;
  });
}

function startFeature(dir, id) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status === 'done' || f.status === 'abandoned') {
      throw new Error('已完成/已放弃的功能不能直接开始，先 reopen：' + f.id);
    }
    if (f.status === 'doing') return state;
    const doing = state.features.find((x) => x.status === 'doing' && x.id !== f.id);
    if (doing) throw new Error('功能 ' + doing.id + ' 正在进行，先完成或阻塞');
    f.status = 'doing';
    f.blockedReason = '';
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'feature_started', f.id, f.title);
    return state;
  });
}

function blockFeature(dir, id, reason) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status === 'done' || f.status === 'abandoned') {
      throw new Error('已完成/已放弃的功能不能阻塞：' + f.id);
    }
    const why = str(reason);
    if (!why) throw new Error('阻塞需要 reason');
    if (f.status === 'blocked') {
      f.blockedReason = why;
    } else {
      f.status = 'blocked';
      f.blockedReason = why;
    }
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'feature_blocked', f.id, why);
    return state;
  });
}

function unblockFeature(dir, id) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status !== 'blocked') throw new Error('功能不是阻塞状态：' + f.id);
    f.status = 'todo';
    f.blockedReason = '';
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'feature_unblocked', f.id, f.title);
    return state;
  });
}

function addDecision(dir, id, input) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status === 'abandoned') throw new Error('已放弃的功能不能记决策：' + f.id);
    const d = addDecisionTo(f, input);
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'decision_added', f.id, d.d);
    return state;
  });
}

function addImplementation(dir, id, input) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status === 'abandoned') throw new Error('已放弃的功能不能记实现：' + f.id);
    const im = addImplementationTo(f, input);
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'implementation_added', f.id, im.path);
    return state;
  });
}

function addEvidence(dir, id, evidence) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status === 'abandoned') throw new Error('已放弃的功能不能记验证：' + f.id);
    const text = str(evidence);
    if (!text) throw new Error('evidence 不能为空');
    appendUnique(f.evidence, text, (x) => x);
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'evidence_added', f.id, text);
    return state;
  });
}

function addRawRef(dir, id, ref) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    const text = str(ref);
    if (!text) throw new Error('rawRef 不能为空');
    appendUnique(f.rawRefs, text, (x) => x);
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'raw_ref_added', f.id, text);
    return state;
  });
}

function addCheck(dir, id, input) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status === 'abandoned') throw new Error('已放弃的功能不能记验收：' + f.id);
    const c = addCheckTo(f, input);
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'check_added', f.id, c.item);
    return state;
  });
}

function completeFeature(dir, id, input = {}) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status !== 'doing') throw new Error('功能不是进行中，先 start：' + f.id);
    if (input.summary !== undefined) f.summary = str(input.summary);
    if (!f.summary) throw new Error('完成功能需要 summary');
    if (Array.isArray(input.decisions)) {
      for (const d of input.decisions) addDecisionTo(f, d);
    }
    if (Array.isArray(input.implementation)) {
      for (const im of input.implementation) addImplementationTo(f, im);
    }
    for (const ev of list(input.evidence)) {
      appendUnique(f.evidence, ev, (x) => x);
    }
    for (const ref of list(input.rawRefs)) {
      appendUnique(f.rawRefs, ref, (x) => x);
    }
    if (Array.isArray(input.checks)) {
      for (const c of input.checks) addCheckTo(f, c);
    }
    if (!f.evidence.length && !f.checks.length) {
      throw new Error('完成功能需要至少一条 evidence 或 check');
    }
    if (f.doneWhen.length) {
      const missing = f.doneWhen.filter((item) => !f.checks.some((c) => c.item === item));
      if (missing.length) {
        throw new Error('完成标准缺少验收证据：' + missing.join('；'));
      }
    }
    f.status = 'done';
    f.completedAt = nowIso();
    f.updatedAt = nowIso();
    f.version = Number(f.version || 1) + 1;
    pushHistory(state, 'feature_completed', f.id, f.summary);
    refreshFinal(state);
    return state;
  });
}

function reopenFeature(dir, id, reason) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status !== 'done' && f.status !== 'abandoned') {
      throw new Error('只有已完成/已放弃的功能可以 reopen：' + f.id);
    }
    const why = str(reason);
    if (!why) throw new Error('reopen 需要 reason');
    f.status = 'todo';
    f.completedAt = '';
    f.checks = [];
    f.reopenedAt = nowIso();
    f.reopenReason = why;
    f.version = Number(f.version || 1) + 1;
    f.updatedAt = nowIso();
    pushHistory(state, 'feature_reopened', f.id, why);
    refreshFinal(state);
    return state;
  });
}

function abandonFeature(dir, id, reason) {
  return mutate(dir, (state) => {
    const f = featureOf(state, id);
    if (f.status === 'done') throw new Error('已完成功能不能放弃；先 reopen 再放弃：' + f.id);
    if (f.status === 'abandoned') return state;
    const why = str(reason);
    if (!why) throw new Error('放弃功能需要 reason');
    f.status = 'abandoned';
    f.completedAt = nowIso();
    f.updatedAt = nowIso();
    f.version = Number(f.version || 1) + 1;
    pushHistory(state, 'feature_abandoned', f.id, why);
    refreshFinal(state);
    return state;
  });
}

function statusLedger(dir) {
  const { file, state } = loadLedger(dir);
  const counts = { total: state.features.length, todo: 0, doing: 0, blocked: 0, done: 0, abandoned: 0 };
  for (const f of state.features) counts[f.status] = (counts[f.status] || 0) + 1;
  return { file, state, counts };
}

module.exports = {
  SCHEMA,
  PROJECT_FILE,
  LOCK_NAME,
  STATE_BEGIN,
  STATE_END,
  VIEW_BEGIN,
  VIEW_END,
  initLedger,
  loadLedger,
  writeLedger,
  addFeature,
  updateFeature,
  updateFinalGoal,
  startFeature,
  blockFeature,
  unblockFeature,
  addDecision,
  addImplementation,
  addEvidence,
  addRawRef,
  addCheck,
  completeFeature,
  reopenFeature,
  abandonFeature,
  getFeature,
  statusLedger,
  renderView,
  statusText,
  checkbox,
};