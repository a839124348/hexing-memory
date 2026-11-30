/**
 * task-mode.js — DSH 任务模式插件（P1/P2）
 *
 * 任务模式 = 项目档案功能账本 + DSH goal 长任务驱动。
 *
 * 插件只做四件事：
 *   1. 把当前会话绑定到一个 project.md（任务账本）
 *   2. 每轮注入“当前功能 / 完成标准 / 当前计划 / 下一步”
 *   3. 暴露一个 task 工具，操作账本并自动推进下一个功能
 *   4. 每 N 轮提示一次检查点；全部功能完成后自动完成 goal
 *
 * 不碰 raw / links / 链网；账本写在项目目录的 project.md。
 */
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../../src/task-core.js');
const ledger = require('../../src/project-ledger.js');

const TASK_MARK = '<!-- task-mode:header';
const ACTIONS = [
  'init', 'open', 'status',
  'add_feature', 'start_feature', 'complete_feature', 'reopen_feature',
  'abandon_feature', 'block_feature', 'unblock_feature',
  'decision', 'implementation', 'evidence', 'check',
  'plan', 'plan_update', 'checkpoint',
];

function str(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function sidOf(agent) {
  return String(agent?.session?.id || agent?.sessionId || agent?.id || '');
}

function arr(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    }
  }
  return [];
}

function strList(v) {
  return arr(v).map(str).filter(Boolean);
}

function objList(v) {
  return arr(v).filter((x) => x && typeof x === 'object');
}

function hash(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 12);
}

function goalService(ctx) {
  try { return ctx.get('goals') || ctx.goals || null; } catch (e) { return ctx.goals || null; }
}

function workingDirectory(ctx) {
  try { return ctx.get('workingDirectory') || ctx.workingDirectory || null; } catch (e) { return ctx.workingDirectory || null; }
}

function cwdOf(ctx, agent) {
  try {
    const wd = workingDirectory(ctx);
    if (wd && agent?.session) return wd.get(agent.session);
  } catch (e) { /* fall through */ }
  return process.cwd();
}

function resolveDir(ctx, agent, dir) {
  const cwd = cwdOf(ctx, agent);
  return path.resolve(cwd, str(dir) || '.');
}

function goalView(ctx, agent) {
  try {
    const g = goalService(ctx);
    const v = g && agent ? g.get(agent) : null;
    if (!v) return null;
    return {
      id: v.id,
      revision: v.revision,
      phase: v.phase,
      roundsStarted: v.roundsStarted,
      maxGoalRounds: v.maxGoalRounds,
      blockedReason: v.blockedReason || '',
      activation: v.activation || '',
    };
  } catch (e) {
    return null;
  }
}

function ensureGoal(ctx, agent, objective, maxGoalRounds) {
  const g = goalService(ctx);
  if (!g || !agent) return { ok: false, error: 'goal 服务不可用' };
  let cur = null;
  try { cur = g.get(agent); } catch (e) { cur = null; }
  if (cur) {
    if (cur.phase === 'active') return { ok: true, view: goalView(ctx, agent), existing: true };
    if (cur.phase === 'paused' || cur.phase === 'blocked') {
      try {
        g.resume(agent, { id: cur.id, revision: cur.revision });
        return { ok: true, view: goalView(ctx, agent), resumed: true };
      } catch (e) {
        return { ok: false, error: '恢复 goal 失败：' + e.message, view: goalView(ctx, agent) };
      }
    }
    // complete：允许用新目标替换
  }
  try {
    g.create(agent, {
      objective: str(objective) || '完成任务模式项目',
      maxGoalRounds: Math.max(1, Number(maxGoalRounds) || 500),
    });
    return { ok: true, view: goalView(ctx, agent), created: true };
  } catch (e) {
    return { ok: false, error: '创建 goal 失败：' + e.message, view: goalView(ctx, agent) };
  }
}

function completeGoal(ctx, agent) {
  const g = goalService(ctx);
  if (!g || !agent) return { ok: false, error: 'goal 服务不可用' };
  try {
    let cur = g.get(agent);
    if (!cur || cur.phase === 'complete') return { ok: false, skipped: true };
    if (cur.phase === 'paused' || cur.phase === 'blocked') {
      cur = g.resume(agent, { id: cur.id, revision: cur.revision });
    }
    if (!cur || cur.phase !== 'active') return { ok: false, skipped: true };
    g.complete(agent, { id: cur.id, revision: cur.revision });
    return { ok: true, view: goalView(ctx, agent) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function pauseGoal(ctx, agent) {
  const g = goalService(ctx);
  if (!g || !agent) return { ok: false, error: 'goal 服务不可用' };
  try {
    const cur = g.get(agent);
    if (!cur || cur.phase !== 'active') return { ok: false, skipped: true };
    g.pause(agent, { id: cur.id, revision: cur.revision });
    return { ok: true, view: goalView(ctx, agent) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function resumeGoal(ctx, agent) {
  const g = goalService(ctx);
  if (!g || !agent) return { ok: false, error: 'goal 服务不可用' };
  try {
    const cur = g.get(agent);
    if (!cur) return { ok: false, skipped: true };
    if (cur.phase === 'active') return { ok: true, view: goalView(ctx, agent) };
    if (cur.phase === 'paused' || cur.phase === 'blocked') {
      g.resume(agent, { id: cur.id, revision: cur.revision });
      return { ok: true, view: goalView(ctx, agent) };
    }
    return { ok: false, skipped: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function compactStatus(status) {
  const current = status.current;
  return {
    ok: true,
    dir: status.dir,
    projectId: status.projectId,
    title: status.title,
    finalGoal: status.finalGoal,
    counts: status.counts,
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
    plan: status.plan,
    next: status.next,
    readyToComplete: status.readyToComplete,
    allDone: status.allDone,
    goal: status.goal,
  };
}

function formatPlan(plan) {
  const labels = { todo: '待做', doing: '进行中', done: '完成' };
  return plan.map((s, i) => `${i + 1}. [${labels[s.status] || s.status}] ${s.title}`).join('\n');
}

function buildHeader(status, binding, due) {
  const lines = [];
  lines.push('<system-reminder>');
  lines.push('你现在在任务模式。按项目档案推进，不要每一步都问用户是否继续。');
  lines.push('');
  lines.push('项目：' + status.title + '（' + status.projectId + '）');
  lines.push('最终目标：' + status.finalGoal.title + ' [' + status.finalGoal.status + ']');
  lines.push('进度：' + status.counts.done + '/' + status.counts.total + ' 完成'
    + (status.counts.abandoned ? '，' + status.counts.abandoned + ' 放弃' : '')
    + (status.counts.doing ? '，' + status.counts.doing + ' 进行中' : ''));
  if (status.current) {
    lines.push('当前功能：' + status.current.id + ' ' + status.current.title
      + ' [' + status.current.status + ']');
    if (status.current.doneWhen.length) {
      lines.push('完成标准：' + status.current.doneWhen.join('；'));
    }
    if (status.current.summary) lines.push('当前摘要：' + status.current.summary);
    if (status.current.blockedReason) lines.push('阻塞：' + status.current.blockedReason);
    if (status.readyToComplete) {
      lines.push('验收状态：完成标准都已有验收证据，下一步必须 task action=complete_feature。');
    }
  } else {
    lines.push(status.allDone ? '当前功能：全部完成' : '当前功能：没有待办');
  }
  if (status.plan.length) {
    lines.push('当前计划：');
    lines.push(formatPlan(status.plan));
  }
  lines.push('下一步：' + (status.readyToComplete && status.current
    ? '完成 ' + status.current.id + '（验收已齐）'
    : status.next));
  if (due) {
    lines.push('');
    lines.push('【检查点】已经推进了 ' + binding.turns + ' 轮，先判断当前功能：');
    lines.push('- 完成标准已满足：调用 task action=complete_feature，写 summary/evidence/checks，然后继续下一个功能。');
    lines.push('- 还没完成：更新 task action=plan_update 或继续做，不要问用户是否继续。');
    lines.push('- 只有真实阻塞、不可逆操作、重大歧义才允许问用户。');
  }
  lines.push('');
  lines.push('【规则】');
  lines.push('- 完成一个功能后工具会自动开始下一个；不要停下等用户说继续。');
  lines.push('- 用户插入新要求：task action=add_feature，不要重开项目。');
  lines.push('- 功能完成要有 summary + 验收证据；有完成标准时必须逐条 check。');
  lines.push('- A1/A2/A3 只是当前计划，放 task action=plan，不进项目档案。');
  lines.push('- 不要直接编辑 project.md；所有账本变更走 task 工具。');
  const text = lines.join('\n') + '\n</system-reminder>';
  return { text, hash: hash(text) };
}

function historyHasHeader(agent, h) {
  try {
    const s = agent?.session;
    if (!s || !s.surface || !Array.isArray(s.surface.nodes)) return false;
    for (let i = s.surface.nodes.length - 1; i >= 0; i--) {
      const ev = s.eventAt(s.surface.nodes[i]);
      if (!ev || ev.type !== 'user/message') continue;
      const msg = s.surface.deriveEventMessage(ev);
      const c = msg && msg.content;
      const text = typeof c === 'string' ? c : (Array.isArray(c) ? c.map((b) => (b && b.text) || '').join('\n') : '');
      if (text.includes(TASK_MARK) && text.includes(h)) return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}

export function applyTaskMode(ctx, { defineTool, config = {} } = {}) {
  if (typeof defineTool !== 'function') throw new Error('task-mode 需要传入 defineTool');
  const cfg = {
    everyTurns: Number(config.everyTurns) > 0 ? Number(config.everyTurns) : 20,
    maxGoalRounds: Number(config.maxGoalRounds) > 0 ? Number(config.maxGoalRounds) : 500,
    dataRoot: str(config.dataRoot) || '',
  };
  const bindings = new Map();
  let headerErrorLogged = false;

  function isTaskSession(agent) {
    try {
      const ap = ctx.get('agentPresets') || ctx.agentPresets;
      return !!ap && typeof ap.composedPreset === 'function'
        && ap.composedPreset(agent && agent.ctx) === 'task';
    } catch (e) {
      return false;
    }
  }

  function bindingOf(sid) {
    return sid ? bindings.get(sid) || null : null;
  }

  function bind(sid, dir) {
    if (!sid) return null;
    const prev = bindings.get(sid) || {};
    const next = {
      dir: path.resolve(dir),
      plan: Array.isArray(prev.plan) ? prev.plan : [],
      turns: Number(prev.turns) || 0,
      notifiedAt: prev.notifiedAt === undefined ? null : prev.notifiedAt,
      lastGoalError: '',
      updatedAt: Date.now(),
    };
    bindings.set(sid, next);
    return next;
  }

  function autoBind(agent) {
    const sid = sidOf(agent);
    if (!sid) return null;
    const existing = bindingOf(sid);
    if (existing) return existing;
    const cwd = cwdOf(ctx, agent);
    try {
      core.statusOf(cwd, []);
      return bind(sid, cwd);
    } catch (e) {
      return null;
    }
  }

  function statusOf(dir, binding, agent) {
    const goal = goalView(ctx, agent);
    const status = core.statusOf(dir, binding ? binding.plan : [], goal);
    return status;
  }

  function publish(status, binding, agent, extra = {}) {
    try {
      core.publish(cfg.dataRoot || core.defaultDataRoot(), core.snapshotOf(status, {
        sessionId: sidOf(agent),
        plan: binding ? binding.plan : status.plan,
        turnsSinceCheckpoint: binding ? binding.turns : 0,
        checkpointEvery: cfg.everyTurns,
        ...extra,
      }));
    } catch (e) { /* 进度页失败不影响任务 */ }
  }

  function resetCheckpoint(binding) {
    if (!binding) return;
    binding.turns = 0;
    binding.notifiedAt = null;
  }

  ctx.tools.register(defineTool({
    name: 'task',
    description: '任务模式功能账本：最终目标 + 功能 A/B/C。用户确认方案后先用 action=init 建账本；之后用 status/plan/complete_feature 推进。完成一个功能会自动开始下一个。功能内部的 A1/A2/A3 用 action=plan 记录，不进项目档案。不要直接编辑 project.md。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ACTIONS,
        description: 'init=建账本并启动；open=绑定已有账本；status=看进度；add_feature/start_feature/complete_feature/reopen_feature/abandon_feature；block_feature/unblock_feature；decision/implementation/evidence/check；plan/plan_update；checkpoint=清空本轮检查点计数',
      },
      dir: { type: 'string', description: '项目目录；不填=当前会话工作目录' },
      projectId: { type: 'string', description: 'init 的项目编号；不填=目录名' },
      title: { type: 'string', description: 'init 的项目名 / add_feature 的功能名' },
      goal: { type: 'string', description: 'init 的最终目标' },
      doneWhen: { type: 'array', items: { type: 'string' }, description: 'init 的最终目标完成标准' },
      features: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: 'init 的功能清单：[{title, doneWhen:[...], summary?}]',
      },
      featureId: { type: 'string', description: '功能 ID，如 F-001' },
      summary: { type: 'string', description: 'complete_feature 的功能总结' },
      evidence: { type: 'array', items: { type: 'string' }, description: '验证证据/测试回执' },
      checks: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: '完成标准逐条验收：[{item, evidence}]',
      },
      decisions: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: '决策：[{d, why, rejected:[...]}]',
      },
      implementation: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: '实现路径：[{path, what}]',
      },
      rawRefs: { type: 'array', items: { type: 'string' }, description: '原文引用' },
      plan: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
        description: '当前功能的临时计划：[{title, status:todo|doing|done}]',
      },
      step: { type: 'number', description: 'plan_update 的计划步骤下标（0 起）' },
      status: { type: 'string', description: 'plan_update 的新状态：todo/doing/done' },
      reason: { type: 'string', description: 'reopen/abandon/block 的原因' },
      item: { type: 'string', description: 'check：完成标准原文' },
      text: { type: 'string', description: 'check/evidence：证据文本；decision：d；implementation：path' },
      why: { type: 'string', description: 'decision：为什么' },
      rejected: { type: 'array', items: { type: 'string' }, description: 'decision：否掉的方案' },
      path: { type: 'string', description: 'implementation：文件/模块路径' },
      what: { type: 'string', description: 'implementation：做了什么' },
      maxGoalRounds: { type: 'number', description: 'init 的 goal 轮数上限，默认 500' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args = {}, exec) {
      const agent = exec && exec.agent;
      if (!isTaskSession(agent)) return { ok: false, error: '当前会话不是任务模式；请选择「任务」预设' };
      const action = str(args.action);
      const sid = sidOf(agent);
      let binding = bindingOf(sid);

      if (action === 'open') {
        const dir = resolveDir(ctx, agent, args.dir);
        try {
          const status0 = core.statusOf(dir, []);
          binding = bind(sid, dir);
          binding.plan = [];
          const g = status0.allDone
            ? (completeGoal(ctx, agent) || { ok: true, view: goalView(ctx, agent), skipped: true })
            : ensureGoal(ctx, agent, status0.finalGoal.title, cfg.maxGoalRounds);
          const status = statusOf(dir, binding, agent);
          publish(status, binding, agent);
          return { ...compactStatus(status), opened: true, goal: g.view || status.goal, goalError: g.ok ? '' : g.error };
        } catch (e) {
          return { ok: false, error: '打开任务账本失败：' + e.message };
        }
      }

      if (action === 'init') {
        const dir = resolveDir(ctx, agent, args.dir);
        const features = objList(args.features).map((f) => ({
          title: str(f.title),
          doneWhen: strList(f.doneWhen),
          summary: str(f.summary),
        })).filter((f) => f.title);
        if (!features.length) return { ok: false, error: 'init 至少需要一个功能（features）' };
        try {
          const result = core.initTask(dir, {
            projectId: args.projectId,
            title: args.title || path.basename(dir),
            goal: args.goal || args.title || path.basename(dir),
            doneWhen: strList(args.doneWhen),
            features,
          });
          binding = bind(sid, dir);
          binding.plan = [];
          resetCheckpoint(binding);
          const g = ensureGoal(ctx, agent, result.status.finalGoal.title,
            Number(args.maxGoalRounds) || cfg.maxGoalRounds);
          binding.lastGoalError = g.ok ? '' : (g.error || '');
          const status = statusOf(dir, binding, agent);
          publish(status, binding, agent);
          return {
            ...compactStatus(status),
            created: result.created,
            goal: g.view || status.goal,
            goalError: g.ok ? '' : g.error,
          };
        } catch (e) {
          return { ok: false, error: '初始化任务失败：' + e.message };
        }
      }

      if (!binding) binding = autoBind(agent);
      if (!binding) {
        return { ok: false, error: '当前会话还没有绑定任务项目；先 task action=init（新项目）或 action=open（已有 project.md）' };
      }

      const dir = binding.dir;
      try {
        switch (action) {
          case 'status': {
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'add_feature': {
            const title = str(args.title);
            if (!title) return { ok: false, error: 'add_feature 需要 title' };
            const result = core.addFeature(dir, {
              title,
              doneWhen: strList(args.doneWhen),
              summary: args.summary,
            });
            const g = ensureGoal(ctx, agent, result.status.finalGoal.title, cfg.maxGoalRounds);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return { ...compactStatus(status), added: true, goal: g.view || status.goal };
          }

          case 'start_feature': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'start_feature 需要 featureId' };
            ledger.startFeature(dir, id);
            binding.plan = [];
            resumeGoal(ctx, agent);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'complete_feature': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'complete_feature 需要 featureId' };
            const result = core.completeFeature(dir, id, {
              summary: args.summary,
              evidence: strList(args.evidence),
              checks: objList(args.checks),
              decisions: objList(args.decisions),
              implementation: objList(args.implementation),
              rawRefs: strList(args.rawRefs),
            });
            resetCheckpoint(binding);
            binding.plan = [];
            if (result.status.allDone) {
              const done = completeGoal(ctx, agent);
              binding.lastGoalError = done.ok ? '' : (done.error || '');
            } else {
              ensureGoal(ctx, agent, result.status.finalGoal.title, cfg.maxGoalRounds);
            }
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return {
              ...compactStatus(status),
              completedFeatureId: id,
              nextFeature: status.current ? status.current.id : '',
              allDone: status.allDone,
            };
          }

          case 'reopen_feature': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'reopen_feature 需要 featureId' };
            const result = core.reopenFeature(dir, id, args.reason || '重开');
            binding.plan = [];
            const g = ensureGoal(ctx, agent, result.status.finalGoal.title, cfg.maxGoalRounds);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return { ...compactStatus(status), reopened: id, goal: g.view || status.goal };
          }

          case 'abandon_feature': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'abandon_feature 需要 featureId' };
            ledger.abandonFeature(dir, id, args.reason || '不做了');
            const raw = core.statusOf(dir, binding.plan, goalView(ctx, agent));
            if (raw.allDone) completeGoal(ctx, agent);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'block_feature': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'block_feature 需要 featureId' };
            ledger.blockFeature(dir, id, args.reason || '阻塞');
            pauseGoal(ctx, agent);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'unblock_feature': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'unblock_feature 需要 featureId' };
            ledger.unblockFeature(dir, id);
            resumeGoal(ctx, agent);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'decision': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'decision 需要 featureId' };
            ledger.addDecision(dir, id, {
              d: args.text || args.d || '',
              why: args.why || '',
              rejected: strList(args.rejected),
            });
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'implementation': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'implementation 需要 featureId' };
            ledger.addImplementation(dir, id, {
              path: args.path || args.text || '',
              what: args.what || '',
            });
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'evidence': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'evidence 需要 featureId' };
            ledger.addEvidence(dir, id, args.text || '');
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'check': {
            const id = str(args.featureId);
            if (!id) return { ok: false, error: 'check 需要 featureId' };
            if (!str(args.item) || !str(args.text || args.evidence)) {
              return { ok: false, error: 'check 需要 item（完成标准原文）和 text（证据）' };
            }
            core.markCheck(dir, id, str(args.item), str(args.text || args.evidence));
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return { ...compactStatus(status), readyToComplete: status.readyToComplete };
          }

          case 'plan': {
            binding.plan = core.normalizePlan(args.plan);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'plan_update': {
            const i = Number(args.step);
            const nextStatus = str(args.status);
            if (!Number.isInteger(i) || i < 0 || i >= binding.plan.length) {
              return { ok: false, error: 'plan_update 的 step 下标不存在' };
            }
            if (!['todo', 'doing', 'done'].includes(nextStatus)) {
              return { ok: false, error: 'plan_update 的 status 只能是 todo/doing/done' };
            }
            binding.plan[i].status = nextStatus;
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return compactStatus(status);
          }

          case 'checkpoint': {
            resetCheckpoint(binding);
            const status = statusOf(dir, binding, agent);
            publish(status, binding, agent);
            return { ...compactStatus(status), checkpoint: true, turnsSinceCheckpoint: 0 };
          }

          default:
            return { ok: false, error: '未知 task action：' + action };
        }
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      }
    },
  }), { when: ({ agent }) => isTaskSession(agent) });

  // 任务模式硬边界：账本只走 task 工具；功能进行中不反复问用户。
  ctx.on('tools/pre-execute', async (exec, next) => {
    const agent = exec && exec.agent;
    if (!isTaskSession(agent)) return next();
    const binding = bindingOf(sidOf(agent));
    if (!binding) return next();
    const tool = str(exec.name);
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};

    if (/^(write_file|write|edit_file|edit)$/.test(tool)) {
      const p = str(args.path || args.file_path || args.file || args.filename);
      if (p && path.basename(p) === 'project.md') {
        return {
          kind: 'deny',
          reason: '不要直接编辑 project.md；任务账本只能走 task 工具。',
          info: { name: 'task-gate', code: 'TASK_LEDGER_READONLY' },
        };
      }
    }

    if (tool === 'ask_user_question') {
      try {
        const status = core.statusOf(binding.dir, binding.plan, goalView(ctx, agent));
        if (status.current && status.current.status === 'doing' && !status.current.blockedReason) {
          return {
            kind: 'deny',
            reason: '当前功能进行中且未阻塞：继续执行，不要问用户是否继续。只有真实阻塞、不可逆操作或重大歧义才允许提问。',
            info: { name: 'task-gate', code: 'TASK_CONTINUE' },
          };
        }
      } catch (e) { /* 状态读不到就放行，避免卡死 */ }
    }
    return next();
  });

  // 每 N 轮提示一次检查点；只计数正常结束的 turn。
  ctx.on('session/event', (session, event) => {
    if (!event || event.type !== 'turn/end') return;
    const reason = str(event.data && event.data.reason);
    if (['error', 'aborted', 'interrupted'].includes(reason)) return;
    const sid = String(session && session.id || '');
    const b = bindingOf(sid);
    if (!b) return;
    b.turns = (Number(b.turns) || 0) + 1;
    b.updatedAt = Date.now();
  });

  // 每轮注入任务头；同一份 header 只注入一次，状态变化或检查点到期才注入新的。
  ctx.on('agent/pre-step', async ({ agent, signal } = {}, next) => {
    const decision = await next();
    try {
      if (!decision || decision.kind === 'reject' || signal?.aborted) return decision;
      if (!isTaskSession(agent)) return decision;
      const sid = sidOf(agent);
      const binding = bindingOf(sid) || autoBind(agent);
      if (!binding) return decision;
      const status = statusOf(binding.dir, binding, agent);
      const due = cfg.everyTurns > 0 && binding.turns >= cfg.everyTurns
        && (binding.notifiedAt === null || binding.turns - binding.notifiedAt >= cfg.everyTurns);
      const header = buildHeader(status, binding, due);
      if (historyHasHeader(agent, header.hash)) return decision;
      if (due) binding.notifiedAt = binding.turns;
      const msg = {
        role: 'user',
        id: 'task-mode-' + Date.now().toString(36) + '-' + header.hash,
        content: [{ type: 'text', text: header.text }],
        source: { kind: 'task-mode', form: 'notice', summary: '任务模式：当前功能/下一步' },
      };
      const list = Array.isArray(decision.messages) ? decision.messages : [];
      publish(status, binding, agent);
      return { ...decision, messages: [msg, ...list] };
    } catch (e) {
      if (!headerErrorLogged) {
        headerErrorLogged = true;
        console.warn('[task-mode] 任务头注入失败（只提示一次）：' + (e && e.message ? e.message : e));
      }
      // 任务头失败不影响正常对话。
      return decision;
    }
  });
  console.log('[task-mode] 已加载：每 ' + cfg.everyTurns + ' 轮检查点，goal 上限 ' + cfg.maxGoalRounds);
}