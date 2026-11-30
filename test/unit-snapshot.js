/**
 * unit-snapshot.js — 结构快照与 before/after 对比测试
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ChainStore } = require('../src/chain');
const {
  buildSnapshot, saveSnapshot, loadSnapshot, latestSnapshot, compareSnapshots,
} = require('../tools/snapshot-lib');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-snapshot-'));
let pass = 0;
const fails = [];
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fails.push(name + (detail ? ' | ' + detail : '')); console.log('FAIL ' + name + (detail ? ' | ' + detail : '')); }
};

function writeRaw(day, rows) {
  const dir = path.join(TMP, 'raw');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, day + '.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

try {
  writeRaw('2026-11-20', [
    { id: 'r1', t: '2026-11-20 10:00', s: '用户', c: '第一条', cid: 'c1', v: 1 },
    { id: 'r2', t: '2026-11-20 11:00', s: '用户', c: '第二条', cid: 'c1', v: 1 },
  ]);
  const cs = new ChainStore(TMP);
  cs.create('项目', '核星', '');
  cs.create('项目链-快照', '项目', '');
  cs.append('项目链-快照', { t: '2026-11-20 10:00', type: 'event', text: '目标一', refs: ['r1'] });
  cs.append('项目链-快照', { t: '2026-11-20 11:00', type: 'event', text: '目标二', refs: ['r2'] });
  fs.mkdirSync(path.join(TMP, 'common'), { recursive: true });
  fs.writeFileSync(path.join(TMP, 'common', 'topics.json'), JSON.stringify({
    version: 1,
    topics: [{
      id: 'tp1', type: '想法', title: '创意池-2026-11', status: 'open',
      items: [
        { t: '2026-11-20 10:00', text: '想法一' },
        { t: '2026-11-20 10:00', text: '想法一' },
      ],
    }],
  }), 'utf8');

  const before = buildSnapshot({ dataRoot: TMP, kind: 'before' });
  check('快照统计 raw', before.raw.records === 2 && before.raw.days === 1, JSON.stringify(before.raw));
  check('快照统计同日最大', before.totals.sameDayMax === 2, String(before.totals.sameDayMax));
  check('快照统计话题重复', before.topics.duplicates === 1, JSON.stringify(before.topics));
  check('快照不存节点正文', !JSON.stringify(before).includes('目标一') && !JSON.stringify(before).includes('第一条'));

  const dry = cs.mergeDays('项目链-快照');
  check('mergeDays dry-run 不改链', dry.ok && dry.dryRun === true && cs.get('项目链-快照').nodes.length === 2);
  cs.mergeDays('项目链-快照', { dryRun: false });
  const after = buildSnapshot({ dataRoot: TMP, kind: 'after' });
  const diff = compareSnapshots(before, after);
  check('合并后 sameDayMax 下降', diff.deltas.sameDayMax === -1 && diff.deltas.activeNodes === -1, JSON.stringify(diff.deltas));
  check('合并被识别为预期变化', diff.expected.some((x) => x.includes('同一天最大节点数下降')), JSON.stringify(diff.expected));
  check('合并没有非预期变化', diff.ok === true && diff.unexpected.length === 0, JSON.stringify(diff.unexpected));

  const saved = saveSnapshot(TMP, before);
  check('保存快照', saved.ok && fs.existsSync(saved.file), saved.file);
  const loaded = loadSnapshot(TMP, saved.file);
  check('读回快照', !!loaded && loaded.globalHash === before.globalHash);
  const latest = latestSnapshot(TMP, 'before');
  check('按 kind 取最新快照', !!latest && latest.globalHash === before.globalHash, JSON.stringify(latest && latest.id));

  // raw 减少必须报 unexpected
  fs.writeFileSync(path.join(TMP, 'raw', '2026-11-20.jsonl'), JSON.stringify({
    id: 'r1', t: '2026-11-20 10:00', s: '用户', c: '只剩一条', cid: 'c1', v: 1,
  }) + '\n', 'utf8');
  const broken = buildSnapshot({ dataRoot: TMP, kind: 'broken' });
  const brokenDiff = compareSnapshots(after, broken);
  check('raw 减少报 unexpected', brokenDiff.ok === false && brokenDiff.unexpected.some((x) => x.includes('raw 记录减少')), JSON.stringify(brokenDiff.unexpected));

  // 悬空 ref 必须被快照记录，并在增加时报 unexpected
  cs.append('项目链-快照', { t: '2026-11-21 10:00', type: 'event', text: '坏引用', refs: ['r-missing'] });
  const dead = buildSnapshot({ dataRoot: TMP, kind: 'dead' });
  check('快照统计悬空 ref', dead.deadRefs.raw >= 1, JSON.stringify(dead.deadRefs));
  const deadDiff = compareSnapshots(broken, dead);
  check('悬空 ref 增加报 unexpected', deadDiff.unexpected.some((x) => x.includes('悬空 raw 引用增加')), JSON.stringify(deadDiff.unexpected));

  // 新增空链/测试链必须报 unexpected
  cs.create('测试-空链', '项目', '');
  const garbage = buildSnapshot({ dataRoot: TMP, kind: 'garbage' });
  const gDiff = compareSnapshots(dead, garbage);
  check('新增空链/测试链报 unexpected', gDiff.unexpected.some((x) => x.includes('空链增加') || x.includes('测试/演示链增加')), JSON.stringify(gDiff.unexpected));
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log('');
console.log('结果：' + pass + '/' + (pass + fails.length) + ' 通过');
if (fails.length) {
  console.log('失败：');
  for (const f of fails) console.log('  ' + f);
  process.exit(1);
}