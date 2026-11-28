/**
 * wake_tools.js — 唤醒轮的工具策略
 *
 * 目标：她想看一眼可以，但不能在刚醒来的一次里造成不可逆影响。
 * - 读：允许（文件、grep、联网、查记忆、读链网）
 * - 写记忆：拒绝（草稿、链节点、话题）
 * - 执行/改动：拒绝（bash / write / edit / 任务 / 定时 / 回填 / 子 agent）
 *
 * 为什么连"追加"也关掉（2026-11-19 改）：
 *   原来允许 memory_write / chain append / topic add。但唤醒是她自己的时刻，
 *   往里写会触发提炼、产出大量"我今天醒来想到…"的低价值节点，还会把 AI 的自言自语
 *   混进记忆结构。她说的话本来就会以 origin=wake 进 raw，想看自己说过什么用
 *   memory_recall 就够，不需要再主动记账。
 *
 * 纯函数，单测覆盖；插件在 tools/pre-execute 里调用。
 */

const READ_ONLY = new Set([
  'read', 'glob', 'grep', 'web_search', 'web_fetch', 'ask_user_question', 'skill',
  'memory_search', 'memory_recall', 'memory_common', 'memory_draft', 'memory_support',
]);

const READ_ACTIONS = {
  'memory_chain': new Set(['list', 'tree', 'get', 'status', 'spec']),
  'memory_topic': new Set(['list', 'get', 'status']),
  'memory_manual': new Set(['toc', 'read', 'status']),
  'memory_identity': new Set(['get', 'status', 'read']),
  'memory_onboarding': new Set(['status', 'check', 'voice_get']),
};

function decideWakeTool(name, args) {
  const tool = String(name || '').trim();
  if (!tool) return { allow: false, reason: '唤醒轮没有工具名' };

  if (READ_ONLY.has(tool)) return { allow: true, reason: 'read-only' };

  const action = String((args && args.action) || '').trim().toLowerCase();
  if (READ_ACTIONS[tool]) {
    if (READ_ACTIONS[tool].has(action)) return { allow: true, reason: 'read-only' };
    return {
      allow: false,
      reason: `唤醒轮只允许读 ${tool}；${action || '这个 action'} 会改记忆，先回到正常对话再做。`,
    };
  }

  return {
    allow: false,
    reason: '唤醒轮只允许读取和查记忆；写记忆、执行任务都先回到正常对话再做。',
  };
}

module.exports = {
  READ_ONLY,
  READ_ACTIONS,
  decideWakeTool,
};