/**
 * 向量索引去悬空引用：raw 删了，索引里的条目也要跟着删
 * 跑法：node test/unit-search-prune.js
 *
 * 为什么单测要伪造 embed：真 embed 要连本地 bge 服务（16891），
 * 单测不能依赖外部进程。search.js 在 require 时就解构 embed，
 * 所以必须在 require 之前替换 require.cache。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const embedPath = require.resolve('../src/embed');
require.cache[embedPath] = {
  id: embedPath,
  filename: embedPath,
  loaded: true,
  exports: {
    embed: async () => [1, 0, 0, 0],
    cosine: () => 1,
    health: async () => ({ ok: false }),
  },
};

const { Search } = require('../src/search');

const root = path.join(os.tmpdir(), 'gewu-search-prune-' + Date.now());
let rows = [
  { id: 'a1', t: '2026-01-01 10:00', s: '小明', cid: 'c1', c: '第一句' },
  { id: 'a2', t: '2026-01-01 10:01', s: '小绪', cid: 'c1', c: '第二句' },
];
const store = { readRange: () => rows.slice() };
const search = new Search(root, store);

const meta = () => JSON.parse(fs.readFileSync(path.join(root, 'index', 'vectors.meta.json'), 'utf8'));

let pass = 0;
let fail = 0;
async function ok(label, fn) {
  try { await fn(); pass++; console.log('PASS ' + label); }
  catch (e) { fail++; console.log('FAIL ' + label + ' —— ' + e.message); }
}

(async () => {
  await ok('首次建索引写入两条', async () => {
    const r = await search.buildIndex();
    assert.equal(r.ok, true);
    assert.equal(r.total, 2);
    assert.equal(meta().items.length, 2);
  });

  // raw 里删掉 a1（模拟清理测试数据 / 迁移后重写当天文件）
  rows = rows.filter((r) => r.id !== 'a1');

  await ok('raw 删掉的条目被清出索引', async () => {
    const r = await search.buildIndex();
    assert.equal(r.ok, true);
    assert.equal(r.pruned, 1);
    assert.equal(r.total, 1);
    assert.deepEqual(meta().items.map((x) => x.id), ['a2']);
  });

  await ok('再建一次不重复报 pruned', async () => {
    const r = await search.buildIndex();
    assert.equal(r.pruned, 0);
    assert.equal(r.total, 1);
  });

  fs.rmSync(root, { recursive: true, force: true });
  console.log('\n结果：' + pass + '/' + (pass + fail) + ' 通过');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('FAIL 未预期异常 —— ' + (e && e.message));
  console.log('\n结果：' + pass + '/' + (pass + fail + 1) + ' 通过');
  process.exit(1);
});
