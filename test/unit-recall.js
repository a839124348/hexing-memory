/**
 * recall 单测：三模式、边界、预算、不写 raw
 * 跑法：node test/unit-recall.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { recall, recallForTool } = require('../src/recall');
const { Store } = require('../src/store');

const root = path.join(os.tmpdir(), 'gewu-recall-' + Date.now());
const store = new Store(root);

function make(id, t, s, c, cid = 's1') {
  return { id, t, s, cid, c, v: 1 };
}

// 三天：s1 有 10 条，s2 有 2 条
store.append([
  make('r01', '2026-01-01 10:00', '小明', '我们决定改方案'),
  make('r02', '2026-01-01 10:01', '小绪', '好，那就改成 A'),
  make('r03', '2026-01-01 10:02', '小明', '那个文件也一起改'),
  make('r04', '2026-01-01 10:03', '小绪', '改完了'),
  make('r05', '2026-01-02 09:00', '小明', '早'),
  make('r06', '2026-01-02 09:01', '小绪', '早呀'),
  make('r07', '2026-01-02 09:02', '小明', '继续昨天的活'),
  make('r08', '2026-01-02 09:03', '小绪', '好'),
  make('r09', '2026-01-03 20:00', '小明', '今天累了'),
  make('r10', '2026-01-03 20:01', '小绪', '那就早点休息'),
  make('x01', '2026-01-03 20:02', '小明', '别的会话的话', 's2'),
  make('x02', '2026-01-03 20:03', '小绪', '嗯', 's2'),
]);

let pass = 0;
let fail = 0;
function ok(label, fn) {
  try { fn(); pass++; console.log('PASS ' + label); }
  catch (e) { fail++; console.log('FAIL ' + label + ' —— ' + e.message); }
}

const rawBefore = store.listDays().map((d) => fs.readFileSync(path.join(root, 'raw', d + '.jsonl'), 'utf8')).join('');

ok('around 默认前后都取', () => {
  const r = recall(store, { session: 's1', around: 'r06' });
  assert.equal(r.ok, true);
  assert.ok(r.text.includes('r05') || r.text.includes('早'));
  assert.ok(r.text.includes('r07') || r.text.includes('继续昨天'));
  assert.equal(r.mode, 'around');
});

ok('around 不串会话', () => {
  const r = recall(store, { session: 's1', around: 'r09' });
  assert.ok(!r.text.includes('别的会话的话'));
});

ok('每条带 [raw:id]', () => {
  const r = recall(store, { session: 's1', around: 'r01' });
  assert.ok(/\[raw:r01\]/.test(r.text));
});

ok('tail 取尾部', () => {
  const r = recall(store, { session: 's1', mode: 'tail', limit: 2000 });
  assert.equal(r.mode, 'tail');
  assert.ok(r.text.includes('今天累了'));
  assert.equal(r.nextAfter, 'r10');
  assert.equal(r.truncated, false);
});

ok('tail 预算小也取最近的，不是最早的', () => {
  const r = recall(store, { session: 's1', mode: 'tail', limit: 260 });
  assert.ok(r.count >= 1 && r.count < 10, 'count=' + r.count);
  assert.ok(/\[raw:r10\]/.test(r.text), r.text.slice(0, 80));
  assert.ok(!/\[raw:r01\]/.test(r.text), '取到了最早的一条：' + r.text.slice(0, 80));
  assert.equal(r.truncated, true);
  assert.ok(r.hint.includes('around=' + r.range.fromId), r.hint);
});

ok('around 超预算时标 truncated', () => {
  const r = recall(store, { session: 's1', around: 'r05', before: 4, afterN: 12, limit: 260 });
  assert.equal(r.truncated, true);
  assert.ok(r.nextAfter);
});

ok('after 分页：从游标往后取', () => {
  const r1 = recall(store, { session: 's1', mode: 'after', after: 'r02', limit: 2000 });
  assert.equal(r1.mode, 'after');
  assert.equal(r1.count, 8); // r03..r10
  assert.equal(r1.nextAfter, 'r10');
});

ok('after 空游标从头开始', () => {
  const r = recall(store, { session: 's1', mode: 'after', after: '', limit: 300 });
  assert.ok(r.count >= 1);
  assert.ok(/\[raw:r01\]/.test(r.text));
});

ok('预算生效，不硬截单条', () => {
  const r = recall(store, { session: 's1', mode: 'tail', limit: 200 });
  assert.ok(r.count >= 1);
  // 每条都是完整一句，不会出现半句话
  for (const line of r.text.split('\n')) assert.ok(line.length > 4);
});

ok('session 必填', () => {
  const r = recall(store, {});
  assert.equal(r.ok, false);
});

ok('around 找不到锚点报错', () => {
  const r = recall(store, { session: 's1', around: 'nope' });
  assert.equal(r.ok, false);
});

ok('空会话不报错', () => {
  const r = recall(store, { session: 'nobody', around: 'r01' });
  assert.equal(r.ok, true);
  assert.equal(r.count, 0);
});

ok('日期范围过滤', () => {
  const r = recall(store, { session: 's1', mode: 'tail', dateFrom: '2026-01-02', limit: 2000 });
  assert.ok(!r.text.includes('我们决定改方案'));
});

ok('不写 raw（内容前后一致）', () => {
  const rawAfter = store.listDays().map((d) => fs.readFileSync(path.join(root, 'raw', d + '.jsonl'), 'utf8')).join('');
  assert.equal(rawAfter, rawBefore);
});

ok('nextAfter 可续翻', () => {
  const a = recall(store, { session: 's1', around: 'r01', afterN: 2, before: 0, limit: 300 });
  const b = recall(store, { session: 's1', mode: 'after', after: a.nextAfter, limit: 300 });
  assert.equal(b.ok, true);
  assert.ok(b.count >= 1);
});

// ── 工具适配层：会话前缀 ──────────────────────────────
// raw 里的 cid 一般带 dsh: 前缀；工具拿到的 session.id 不一定带。
store.append([
  { id: 'p01', t: '2026-01-04 08:00', s: '小明', cid: 'dsh:s3', c: '带前缀的会话', v: 1 },
]);

ok('recallForTool 自动补 dsh: 前缀', () => {
  const r = recallForTool(store, { mode: 'tail' }, 's3');
  assert.equal(r.ok, true);
  assert.equal(r.count, 1);
  assert.ok(r.text.includes('带前缀的会话'));
});

ok('recallForTool 无前缀数据也能兜底到', () => {
  const r = recallForTool(store, { mode: 'tail' }, 's1'); // 夹具里 s1 没前缀
  assert.equal(r.ok, true);
  assert.ok(r.count >= 1, '兜底失败');
  assert.equal(r.resolvedSession, 's1');
  assert.ok(r.text.includes('今天累了'));
});

ok('recallForTool 显式 session 不猜', () => {
  const r = recallForTool(store, { session: 'nobody', mode: 'tail' }, 's3');
  assert.equal(r.ok, true);
  assert.equal(r.count, 0);
  assert.equal(r.session, 'dsh:nobody');
});

ok('recallForTool 拿不到会话时报错', () => {
  const r = recallForTool(store, { mode: 'tail' }, '');
  assert.equal(r.ok, false);
});

console.log('\n结果：' + pass + '/' + (pass + fail) + ' 通过');
try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* 临时目录清不掉不影响结论 */ }
if (fail) { console.log('失败：'); process.exit(1); }
