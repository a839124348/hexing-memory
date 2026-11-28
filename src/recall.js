/**
 * recall.js — 按位置取一段连续的对话（给 memory_recall 工具用）
 *
 * 和 memory_search 的分工：
 *   search  找"有没有提过"（按相关性，散点）
 *   recall  找"当时怎么回事"（按顺序，连续片段）
 *
 * 设计约束：
 *   1. 只读，不写 raw；返回值由调用方作为 tool/result 交给模型（不进 raw，防回流）
 *   2. 每条带 [raw:<id>]，便于追溯与去重归属（id 就是 raw 里的 id）
 *   3. 按消息边界切，不硬截字符
 *   4. 三种模式：around（默认）/tail（续接）/after（分页）
 *   5. before 少、after 多：往前只要够看懂指代，往后要看完整件事
 */
const DAY_RE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

/** 本地时间字符串比较（YYYY-MM-DD HH:MM 可字典序比较） */
function cmpT(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  return x < y ? -1 : x > y ? 1 : 0;
}

function dayOf(t) {
  return String(t || '').slice(0, 10);
}

/**
 * @param {object} store   Store 实例（需要 listDays / readDay）
 * @param {object} opt
 *   session  会话 cid（必填；空则报错）
 *   around   记录 id 或时间点（around 模式）
 *   after    游标（after 模式），上一次返回的 nextAfter
 *   mode     'around' | 'tail' | 'after'（默认 around）
 *   before   around 模式往前几条（默认 4）
 *   afterN   around 模式往后几条（默认 12）
 *   limit    总字符预算（默认 2000，最大 20000）
 *   dateFrom / dateTo  日期范围（可选）
 */
function recall(store, opt = {}) {
  const session = String(opt.session || '').trim();
  if (!session) return { ok: false, error: '需要 session（会话 cid）' };

  const budget = Math.min(20000, Math.max(200, Number(opt.limit) || 2000));
  const mode = String(opt.mode || 'around');
  const beforeN = Math.max(0, Number(opt.before) || 4);
  const afterN = Math.max(0, Number(opt.afterN) || 12);

  // 读该会话的全部记录，按时间排序（同时间保持原顺序）
  const rows = [];
  for (const day of store.listDays()) {
    if (opt.dateFrom && day < opt.dateFrom) continue;
    if (opt.dateTo && day > opt.dateTo) continue;
    for (const r of store.readDay(day)) {
      if (String(r.cid || '') !== session) continue;
      rows.push(r);
    }
  }
  rows.sort((a, b) => cmpT(a.t, b.t));

  if (!rows.length) {
    return { ok: true, mode, session, count: 0, total: 0, text: '', note: '这个会话没有存档记录' };
  }

  // 定位锚点
  let anchor = -1;
  if (mode === 'around') {
    const key = String(opt.around || '').trim();
    if (!key) return { ok: false, error: 'around 模式需要 around（记录 id 或时间点）' };
    anchor = rows.findIndex((r) => r.id === key);
    if (anchor < 0) {
      // 退一步：按时间点找最接近的一条（同分钟取第一条）
      anchor = rows.findIndex((r) => cmpT(r.t, key) >= 0);
    }
    if (anchor < 0) return { ok: false, error: '找不到这条记录：' + key };
  } else if (mode === 'after') {
    const cur = String(opt.after || '').trim();
    if (cur) {
      let idx = rows.findIndex((r) => r.id === cur);
      if (idx < 0) idx = rows.findIndex((r) => cmpT(r.t, cur) > 0);
      anchor = idx < 0 ? rows.length : idx + 1;
    } else {
      anchor = 0;
    }
  } else { // tail
    anchor = rows.length;
  }

  // 按预算收集（按消息边界，不截断单条）
  // 单条成本 = 正文 + 前缀「[raw:<id>] 说话人：」，不要用固定 24：id 长短不一
  const costOf = (r) => String(r.c || '').length + String(r.id || '').length + 20;
  const picked = [];
  let used = 0;
  const take = (idx) => {
    const r = rows[idx];
    if (!r) return false;
    const cost = costOf(r);
    if (used + cost > budget && picked.length) return false;
    used += cost;
    picked.push(idx);
    return true;
  };

  let start;
  let end;
  let attempted = 0;
  if (mode === 'around') {
    start = Math.max(0, anchor - beforeN);
    end = Math.min(rows.length, anchor + afterN + 1);
    attempted = end - start;
    for (let i = start; i < end; i++) if (!take(i)) break;
  } else if (mode === 'tail') {
    // 从尾部往前收集到预算用完。必须倒着收——正着收会把"最近一段"变成"最早一段"。
    // unshift 保持时间顺序；条数被预算限死，不做大数组优化。
    for (let i = rows.length - 1; i >= 0; i--) {
      const cost = costOf(rows[i]);
      if (picked.length && used + cost > budget) break;
      used += cost;
      picked.unshift(i);
    }
    start = picked.length ? picked[0] : rows.length;
    end = rows.length;
  } else {
    start = anchor;
    end = rows.length;
    attempted = end - start;
    for (let i = start; i < end; i++) if (!take(i)) break;
  }

  // tail 的"截断"= 前面还有更早的没取；around/after 的截断 = 窗口比预算大
  const truncated = mode === 'tail' ? start > 0 : picked.length < attempted;

  const pickedRows = picked.map((i) => rows[i]);
  const text = pickedRows.map((r) => '[raw:' + r.id + '] ' + (r.s || '?') + '：' + String(r.c || '')).join('\n');
  const last = pickedRows[pickedRows.length - 1];

  return {
    ok: true,
    mode,
    session,
    count: pickedRows.length,
    total: rows.length,
    range: pickedRows.length
      ? { from: pickedRows[0].t, to: last.t, fromId: pickedRows[0].id, toId: last.id }
      : null,
    nextAfter: last ? last.id : null,
    truncated,
    text,
    hint: pickedRows.length
      ? (mode === 'tail' && truncated
        // 往前翻没有 after 游标可用：以本段第一条为锚点，用 before 往前接
        ? '只给了最近一段。要更早的：around=' + pickedRows[0].id + '，before 调大、afterN=0。'
        : '这是按顺序的连续片段，不是检索结果。往后接着看用 nextAfter，往前用 around 加 before。')
      : '预算不足，一条都放不下；提高 limit。',
  };
}

/**
 * 适配层（给 memory_recall 工具用）：把工具入参翻成一次真正的 recall。
 *
 * 为什么不直接调 recall：
 *   raw 里的 cid 带平台前缀（llm/stream 写的是 dsh:xxx），工具拿到的
 *   session.id 不一定带。不补齐前缀会"一条都查不到"，模型会以为没记忆。
 *
 * @param {object} store
 * @param {object} args       工具入参（around/mode/after/session/before/afterN/limit/from/to）
 * @param {string} rawSessionId 当前会话 id（不带前缀也行）
 */
function recallForTool(store, args = {}, rawSessionId = '') {
  const explicit = String(args.session || '').trim();
  if (!explicit && !rawSessionId) {
    return { ok: false, error: '拿不到当前会话 id；请显式传 session（这条记录所在会话的 cid）' };
  }
  const base = explicit || String(rawSessionId);
  const withPrefix = base.startsWith('dsh:') ? base : 'dsh:' + base;
  const optOf = (session) => ({
    session,
    mode: args.mode,
    around: args.around,
    after: args.after,
    before: args.before,
    afterN: args.afterN,
    limit: args.limit,
    dateFrom: args.from || '',
    dateTo: args.to || '',
  });

  const res = recall(store, optOf(withPrefix));
  // 只在"自动推断 + 一条都没查到"时试另一种形态（老数据/外部导入可能没前缀）；
  // 显式传了 session 就尊重调用方，不替它猜。
  if (res && res.ok && !res.count && !explicit) {
    const alt = withPrefix.startsWith('dsh:') ? withPrefix.slice(4) : withPrefix;
    if (alt && alt !== withPrefix) {
      const altRes = recall(store, optOf(alt));
      if (altRes && altRes.ok && altRes.count) return { ...altRes, resolvedSession: alt };
    }
  }
  return res;
}

module.exports = { recall, recallForTool };
