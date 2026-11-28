/**
 * text_index.js — raw 的旁路文本索引（照 v4 的 ECHO 索引思路）
 *
 * v4 的做法：每个会话一份 index.jsonl，只放 {seq,type,t,text}；
 * 另外用 _index.fp（size:mtime）判断哪些文件变了，变了才重建。
 * 读的时候只读索引，不碰 frames.jsonl。
 *
 * 这里把它落到核星：
 *   data/raw/YYYY-MM-DD.jsonl       原文（不动）
 *   data/index/text/YYYY-MM-DD.jsonl 每行 {id,t,s,cid,c}
 *   data/index/text.fp.json          每个 raw 文件已索引到第几行
 *
 * 增量规则：
 *   - raw 行数 < 已索引行数 → 文件被截断/回滚 → 整天重建
 *   - raw 行数 > 已索引行数 → 只追加尾部新增的完整行
 *   - 最后一行没有换行 → 视为半行，留到下次
 *
 * 只读 raw，不改 raw；索引可随时删掉重建。
 */
const fs = require('fs');
const path = require('path');

const DAY_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

function atomicWrite(file, content) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, '.' + path.basename(file) + '.' + process.pid + '.tmp');
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, content, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

class TextIndex {
  constructor(root) {
    this.root = root;
    this.rawDir = path.join(root, 'raw');
    this.dir = path.join(root, 'index', 'text');
    this.fpFile = path.join(root, 'index', 'text.fp.json');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _days() {
    let files = [];
    try { files = fs.readdirSync(this.rawDir); } catch { return []; }
    return files.filter((f) => DAY_RE.test(f)).sort();
  }

  _readFp() {
    try {
      const o = JSON.parse(fs.readFileSync(this.fpFile, 'utf8'));
      if (o && o.files && typeof o.files === 'object') return o;
    } catch { /* 没有就新建 */ }
    return { version: 1, files: {} };
  }

  _writeFp(fp) {
    atomicWrite(this.fpFile, JSON.stringify(fp, null, 0));
  }

  _indexPath(day) {
    return path.join(this.dir, day + '.jsonl');
  }

  /** raw 的完整行（最后一行没有换行时丢弃） */
  _completeLines(day) {
    const file = path.join(this.rawDir, day + '.jsonl');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    const cut = text.lastIndexOf('\n');
    if (cut < 0) return [];
    return text.slice(0, cut).split('\n').filter(Boolean);
  }

  _project(line) {
    let r;
    try { r = JSON.parse(line); } catch { return null; }
    if (!r || !r.id || !r.t || typeof r.c !== 'string') return null;
    return JSON.stringify({ id: r.id, t: r.t, s: r.s || '', cid: r.cid || '', c: r.c });
  }

  _rebuild(day) {
    const lines = this._completeLines(day);
    const out = [];
    for (const l of lines) {
      const p = this._project(l);
      if (p) out.push(p);
    }
    atomicWrite(this._indexPath(day), out.length ? out.join('\n') + '\n' : '');
    return lines.length;
  }

  _appendFrom(day, startLine) {
    const lines = this._completeLines(day);
    if (lines.length <= startLine) return startLine;
    const out = [];
    for (const l of lines.slice(startLine)) {
      const p = this._project(l);
      if (p) out.push(p);
    }
    if (out.length) fs.appendFileSync(this._indexPath(day), out.join('\n') + '\n');
    return lines.length;
  }

  /** 增量同步：只处理变了的 raw 文件 */
  ensure() {
    const fp = this._readFp();
    let changed = 0;
    for (const f of this._days()) {
      const day = DAY_RE.exec(f)[1];
      const raw = path.join(this.rawDir, f);
      let st;
      try { st = fs.statSync(raw); } catch { continue; }
      const rec = fp.files[day];
      const idx = this._indexPath(day);

      if (!rec || !fs.existsSync(idx)) {
        fp.files[day] = { lines: this._rebuild(day), size: st.size, mtime: st.mtimeMs };
        changed++;
        continue;
      }

      const lines = this._completeLines(day).length;
      if (lines < rec.lines) {
        fp.files[day] = { lines: this._rebuild(day), size: st.size, mtime: st.mtimeMs };
        changed++;
      } else if (lines > rec.lines) {
        const n = this._appendFrom(day, rec.lines);
        fp.files[day] = { lines: n, size: st.size, mtime: st.mtimeMs };
        changed++;
      } else if (st.size !== rec.size) {
        fp.files[day] = { ...rec, size: st.size, mtime: st.mtimeMs };
      }
    }
    if (changed || Object.keys(fp.files).length !== this._days().length) this._writeFp(fp);
    return { changed, files: this._days().length };
  }

  /** 关键词检索（子串匹配，和现有 keyword 兜底同口径） */
  search(q, opt = {}) {
    const limit = opt.limit || 20;
    this.ensure();
    const ql = String(q || '').toLowerCase();
    const tokens = String(q || '').split(/[\s,，。、；;：:]+/).filter(Boolean);
    const from = opt.dateFrom || '';
    const to = opt.dateTo || '9999-12-31';
    const out = [];

    for (const f of this._days()) {
      const day = DAY_RE.exec(f)[1];
      if (from && day < from) continue;
      if (to && day > to) continue;
      let text;
      try { text = fs.readFileSync(this._indexPath(day), 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line) continue;
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        const c = String(r.c).toLowerCase();
        let hits = 0;
        for (const tk of tokens) if (c.includes(tk.toLowerCase())) hits++;
        if (!hits && !c.includes(ql)) continue;
        out.push({ r, score: hits || 1 });
      }
    }
    out.sort((a, b) => (b.score - a.score) || (a.r.t < b.r.t ? 1 : -1));
    return out.slice(0, limit).map(({ r, score }) => ({ ...r, score }));
  }

  stats() {
    let lines = 0;
    let bytes = 0;
    for (const f of this._days()) {
      const day = DAY_RE.exec(f)[1];
      try {
        const st = fs.statSync(this._indexPath(day));
        bytes += st.size;
        const text = fs.readFileSync(this._indexPath(day), 'utf8');
        lines += text.split('\n').filter(Boolean).length;
      } catch { /* 未建 */ }
    }
    return { days: this._days().length, lines, bytes };
  }
}

module.exports = { TextIndex };
