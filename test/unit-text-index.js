/**
 * text_index 单测：建索引、增量、截断重建、半行、检索
 * 跑法：node test/unit-text-index.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TextIndex } = require('../src/text_index');

const root = path.join(os.tmpdir(), 'gewu-text-index-' + Date.now());
const raw = path.join(root, 'raw');
fs.mkdirSync(raw, { recursive: true });

function rec(id, t, c, extra = {}) {
  return JSON.stringify({ id, t, s: 'user', cid: 'c1', c, ...extra });
}

function writeDay(day, lines) {
  fs.writeFileSync(path.join(raw, day + '.jsonl'), lines.join('\n') + (lines.length ? '\n' : ''));
}

let pass = 0;
let fail = 0;
function ok(label, fn) {
  try { fn(); pass++; console.log('PASS ' + label); }
  catch (e) { fail++; console.log('FAIL ' + label + ' —— ' + e.message); }
}

writeDay('2026-01-01', [rec('a1', '2026-01-01 10:00', '今天去看了海'), rec('a2', '2026-01-01 10:01', '海风很大')]);
writeDay('2026-01-02', [rec('b1', '2026-01-02 09:00', '明天要早起')]);

const idx = new TextIndex(root);

ok('ensure 首次建索引', () => {
  const r = idx.ensure();
  assert.equal(r.files, 2);
  const lines = fs.readFileSync(path.join(root, 'index', 'text', '2026-01-01.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
});

ok('search 命中', () => {
  const hits = idx.search('海');
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((h) => h.id).sort(), ['a1', 'a2']);
});

ok('search 按日期过滤', () => {
  const hits = idx.search('早起', { dateFrom: '2026-01-02' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'b1');
});

ok('增量追加', () => {
  fs.appendFileSync(path.join(raw, '2026-01-01.jsonl'), rec('a3', '2026-01-01 11:00', '后来下雨了') + '\n');
  idx.ensure();
  const hits = idx.search('下雨');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'a3');
});

ok('半行不入索引', () => {
  fs.appendFileSync(path.join(raw, '2026-01-01.jsonl'), '{"id":"half","t":"2026-01-01 12:00"');
  idx.ensure();
  const hits = idx.search('half');
  assert.equal(hits.length, 0);
});

ok('补全半行后再入索引', () => {
  fs.appendFileSync(path.join(raw, '2026-01-01.jsonl'), ',"s":"user","cid":"c1","c":"半行补全"}\n');
  idx.ensure();
  const hits = idx.search('半行补全');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'half');
});

ok('截断后整天重建', () => {
  writeDay('2026-01-01', [rec('a1', '2026-01-01 10:00', '只剩这一条')]);
  idx.ensure();
  const hits = idx.search('海风');
  assert.equal(hits.length, 0);
  const hits2 = idx.search('只剩');
  assert.equal(hits2.length, 1);
});

ok('stats 计数', () => {
  const s = idx.stats();
  assert.equal(s.days, 2);
  assert.ok(s.lines >= 2);
});

ok('索引可删掉重建', () => {
  fs.rmSync(path.join(root, 'index'), { recursive: true, force: true });
  const idx2 = new TextIndex(root);
  idx2.ensure();
  assert.equal(idx2.search('早起').length, 1);
});

console.log('\n' + pass + '/' + (pass + fail) + ' PASS' + (fail ? '，' + fail + ' FAIL' : ''));
process.exit(fail ? 1 : 0);
