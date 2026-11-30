/**
 * task-core.js — 任务模式 P1/P2 的确定性核心
 *
 * 把“功能账本”包成任务执行器：
 *   - 初始化项目 + 功能清单
 *   - 同一时间只推进一个功能
 *   - 完成一个功能后自动开始下一个
 *   - 全部完成/放弃后返回 allDone
 *   - 生成给 DSH / 进度页看的轻量快照
 *
 * 不依赖 DSH；插件只负责绑定会话、注入 header、创建 goal。
 */
const fs = require('fs');
const path = require('path');
const ledger = require('./project-ledger');

const PLAN_STATUSES = ['todo', 'doing', 'done'];

function nowIso() {
  return new Date().toISOString();
}

function str(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function normalizePlan(plan) {
  if (!Array.isArray(plan)) return [];
  return plan.slice(0, 50).map((step, i) => ({
    title: str(step && step.title) || ('步骤 ' + (i + 1)),
    status: PLAN_STATUSES.includes(str(step && step.status)) ? str(step.status) : 'todo',
  }));
}

function nextStep(plan) {
  const list = normalizePlan(plan);
  return list.find((s) => s.status === 'doing') || list.find((s) => s.status === 'todo') || null;
}

function countsOf(state) {
  const counts = { total: 0, todo: 0, doing: 0, blocked: 0, done: 0, abandoned: 0 };
  for (const f of state.features) {
    counts.total++;
    counts[f.status] = (counts[f.status] || 0) + 1;
  }
  return counts;
}

function currentFeature(state) {
  return state.features.find((f) => f.status === 'doing')
    || state.features.find((f) => f.status === 'todo')
    || null;
}

function featureById(state, id) {
  return state.features.find((f) => f.id === str(id)) || null;
}

function readyToComplete(feature) {
  if (!feature || feature.status !== 'doing' || !feature.doneWhen.length) return false;
  return feature.doneWhen.every((item) => feature.checks.some((c) => c.item === item));
}

function statusOf(dir, plan = [], goal = null) {
  const { file, state } = ledger.loadLedger(dir);
  const counts = countsOf(state);
  const current = currentFeature(state);
  const step = nextStep(plan);
  return {
    ok: true,
    file,
    dir,
    projectId: state.projectId,
    title: state.title,
    finalGoal: {
      id: state.finalGoal.id,
      title: state.finalGoal.title,
      status: state.finalGoal.status,
      doneWhen: state.finalGoal.doneWhen,
      summary: state.finalGoal.summary,
      completedAt: state.finalGoal.completedAt,
    },
    counts,
    features: state.features.map((f) => ({
      id: f.id,
      title: f.title,
      status: f.status,
      doneWhen: f.doneWhen,
      summary: f.summary,
      blockedReason: f.blockedReason,
      version: f.version,
      decisions: f.decisions.length,
      implementation: f.implementation.length,
      evidence: f.evidence.length,
      checks: f.checks.length,
    })),
    current: current ? {
      id: current.id,
      title: current.title,
      status: current.status,
      doneWhen: current.doneWhen,
      summary: current.summary,
      blockedReason: current.blockedReason,
      checks: current.checks,
      decisions: current.decisions,
      implementation: current.implementation,
      evidence: current.evidence,
    } : null,
    plan: normalizePlan(plan),
    next: step ? step.title : (current ? '推进：' + current.title : '没有待办功能'),
    readyToComplete: readyToComplete(current),
    allDone: counts.total > 0 && (counts.done + counts.abandoned) === counts.total,
    goal: goal || null,
    updatedAt: nowIso(),
  };
}

function startFirstTodo(dir) {
  let current = ledger.loadLedger(dir).state;
  if (current.features.some((f) => f.status === 'doing')) return current;
  const next = current.features.find((f) => f.status === 'todo');
  if (!next) return current;
  try {
    ledger.startFeature(dir, next.id);
  } catch (e) {
    // 并发或状态冲突：返回最新状态，不把任务打断
  }
  return ledger.loadLedger(dir).state;
}

function initTask(dir, input = {}) {
  const projectDir = path.resolve(str(dir));
  let created = false;
  let state;
  if (fs.existsSync(path.join(projectDir, 'project.md'))) {
    try {
      state = ledger.loadLedger(projectDir).state;
    } catch (e) {
      // 有 project.md 但没有账本块：补进去；账本块损坏则由 initLedger 报错。
      state = undefined;
    }
  }
  if (!state) {
    state = ledger.initLedger(projectDir, {
      projectId: input.projectId,
      title: input.title,
      goalTitle: input.goal || input.title,
      doneWhen: input.doneWhen,
      summary: input.goalSummary,
    }).state;
    created = true;
  }

  const features = Array.isArray(input.features) ? input.features : [];
  for (const f of features) {
    const title = str(f && f.title);
    if (!title) continue;
    if (state.features.some((x) => x.title === title)) continue;
    ledger.addFeature(projectDir, {
      title,
      doneWhen: f.doneWhen,
      summary: f.summary,
    });
    state = ledger.loadLedger(projectDir).state;
  }

  state = startFirstTodo(projectDir);
  return { created, state, status: statusOf(projectDir) };
}

function addFeature(dir, input = {}) {
  const projectDir = path.resolve(str(dir));
  ledger.addFeature(projectDir, input);
  const state = startFirstTodo(projectDir);
  return { state, status: statusOf(projectDir) };
}

function completeFeature(dir, id, input = {}) {
  const projectDir = path.resolve(str(dir));
  ledger.completeFeature(projectDir, id, input);
  const state = startFirstTodo(projectDir);
  return { state, status: statusOf(projectDir) };
}

function reopenFeature(dir, id, reason) {
  const projectDir = path.resolve(str(dir));
  ledger.reopenFeature(projectDir, id, reason);
  const state = startFirstTodo(projectDir);
  return { state, status: statusOf(projectDir) };
}

function markCheck(dir, id, item, evidence) {
  const projectDir = path.resolve(str(dir));
  ledger.addCheck(projectDir, id, { item, evidence });
  return { status: statusOf(projectDir) };
}

function snapshotOf(status, extra = {}) {
  return {
    version: 1,
    dir: status.dir,
    projectId: status.projectId,
    title: status.title,
    finalGoal: status.finalGoal,
    counts: status.counts,
    currentId: status.current ? status.current.id : '',
    current: status.current ? {
      id: status.current.id,
      title: status.current.title,
      status: status.current.status,
      doneWhen: status.current.doneWhen,
      summary: status.current.summary,
      blockedReason: status.current.blockedReason,
    } : null,
    features: (status.features || []).map((f) => ({
      id: f.id,
      title: f.title,
      status: f.status,
      doneWhen: f.doneWhen,
      summary: f.summary,
      blockedReason: f.blockedReason,
      decisions: f.decisions,
      implementation: f.implementation,
      evidence: f.evidence,
      checks: f.checks,
    })),
    plan: status.plan,
    next: status.next,
    readyToComplete: status.readyToComplete,
    allDone: status.allDone,
    goal: status.goal || null,
    updatedAt: nowIso(),
    ...extra,
  };
}

function defaultDataRoot() {
  return process.env.MEMORY_ROOT
    || path.join(process.env.APPDATA || path.join(process.env.HOME || '.', '.dsh'), 'dsh-memory');
}

function publish(dataRoot, snapshot) {
  const root = path.resolve(dataRoot || defaultDataRoot());
  const dir = path.join(root, 'common');
  const file = path.join(dir, 'task-projects.json');
  fs.mkdirSync(dir, { recursive: true });
  let index = { version: 1, active: '', projects: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && Array.isArray(parsed.projects)) index = parsed;
  } catch (e) { /* 首次创建 */ }
  const list = index.projects.filter((p) => p && p.dir !== snapshot.dir);
  list.unshift(snapshot);
  const next = {
    version: 1,
    active: snapshot.dir,
    projects: list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 20),
    updatedAt: nowIso(),
  };
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now().toString(36);
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return { file, index: next };
}

module.exports = {
  normalizePlan,
  nextStep,
  countsOf,
  currentFeature,
  featureById,
  readyToComplete,
  statusOf,
  initTask,
  startFirstTodo,
  addFeature,
  completeFeature,
  reopenFeature,
  markCheck,
  snapshotOf,
  publish,
  defaultDataRoot,
};