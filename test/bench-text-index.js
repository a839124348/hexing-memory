/**
 * text_index 基准：真实数据副本上，对比「扫 raw」和「扫索引」
 * 跑法：node test/bench-text-index.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TextIndex } = require('../src/text_index');

const src = process.env.APPDATA ? path.join(process.env.APPDATA, 'dsh-memory', 'raw') : '';
const root = path.join(os.tmpdir(), 'gewu-bench-' + Date.now());
const raw = path.join(root, 'raw');
fs.mkdirSync(raw, { recursive: true });

let rawBytes = 0;
let files = 0;
for (const f of fs.readdirSync(src)) {
  if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) continue;
  const buf = fs.readFileSync(path.join(src, f));
  fs.writeFileSync(path.join(raw, f), buf);
  rawBytes += buf.length;
  files++;
}

const idx = new TextIndex(root);
const t0 = Date.now();
idx.ensure();
const buildMs = Date.now() - t0;
const st = idx.stats();

function rawSearch(q, limit = 20) {
  const tokens = q.split(/[\s,，。、；;：:]+/).filter(Boolean);
  const out = [];
  for (const f of fs.readdirSync(raw)) {
    if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) continue;
    const text = fs.readFileSync(path.join(raw, f), 'utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      const c = String(r.c || '').toLowerCase();
      let hits = 0;
      for (const tk of tokens) if (c.includes(tk.toLowerCase())) hits++;
      if (!hits && !c.includes(q.toLowerCase())) continue;
      out.push({ r, score: hits || 1 });
    }
  }
  out.sort((a, b) => (b.score - a.score) || (a.r.t < b.r.t ? 1 : -1));
  return out.slice(0, limit);
}

const queries = ['格物', '记忆', '今天', '为什么', '音乐', '微信', '模型', '测试', '明天', '我们'];
let rawMs = 0;
let idxMs = 0;
let same = 0;
for (const q of queries) {
  const a = process.hrtime.bigint();
  const r1 = rawSearch(q);
  const b = process.hrtime.bigint();
  const r2 = idx.search(q);
  const c = process.hrtime.bigint();
  rawMs += Number(b - a) / 1e6;
  idxMs += Number(c - b) / 1e6;
  if (r1.length === r2.length && r1.every((x, i) => x.r.id === r2[i].id)) same++;
}

console.log(JSON.stringify({
  files,
  rawBytes,
  indexBytes: st.bytes,
  indexLines: st.lines,
  buildMs,
  queries: queries.length,
  rawPerQueryMs: +(rawMs / queries.length).toFixed(1),
  idxPerQueryMs: +(idxMs / queries.length).toFixed(1),
  sameResults: same + '/' + queries.length,
}, null, 2));
