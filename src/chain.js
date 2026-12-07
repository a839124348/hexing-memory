/**
 * chain.js — 链网存储层
 *
 * 结构（按用户 2026-11-07 定）：
 *
 *   核星（中心 = AI 的自我）
 *   ├─ 项目（父节点）
 *   │   └─ 项目链-xxx
 *   └─ 身份（父节点）
 *       └─ 身份链（用户链 + 助手链 + 关系链 的合并版）
 *           ├─ 头部：双方详细档案（爱好、性格、经历概览）
 *           └─ 节点：具体故事（时间序，带 who 区分你我他）
 *
 * 落盘：一条链一个 JSON 文件，文件名就是链名。
 *   data/links/核星.json
 *   data/links/身份.json
 *   data/links/身份链.json
 *
 * 为什么一条一个文件：可 diff、可单独备份、改一条不影响其他。
 */
const fs = require('fs');
const path = require('path');
const { withWriteLock } = require('./lock');
const { localMinute, localDay } = require('./time');

const MAX_HEADER = 500;          // 头部硬上限（建议 ≤200；常识层索引只取头部）
const MAX_NODES_PER_APPEND = 50; // 单次追加上限，防一次灌爆
const MAX_REFS = 200;            // 单节点来源引用上限；104 条一轮段压缩要能完整放下
const MAX_DAY_TEXT = 4000;       // 项目链单日节点硬上限；超过默认拒绝合并，需显式 allowOversize
const MAX_DAILY_TEXT = 300;      // 日常链单日摘要硬上限；日常只放摘要，不拼流水

function isDailyChain(name) {
  const n = String(name || '');
  return n === '日常' || n.startsWith('日常-');
}

function dayTextLimit(name, opt = {}) {
  const n = Number(opt && opt.maxDayText);
  if (Number.isFinite(n) && n >= 50) return Math.min(Math.floor(n), 20000);
  return isDailyChain(name) ? MAX_DAILY_TEXT : MAX_DAY_TEXT;
}

/** 同一天节点合并后的文本：按首行去重，保留原文，用「；」连接。 */
function mergedTextOf(nodes = []) {
  const parts = [];
  const seen = new Set();
  for (const n of nodes) {
    const text = String((n && n.text) || '').trim();
    if (!text) continue;
    const head = text.split('\n')[0];
    if (seen.has(head)) continue;
    seen.add(head);
    parts.push(text);
  }
  return parts.join('；');
}

// 顶层根固定九条；工具/LLM 只能挂到这些根或已有链，不能自己造新根。
const DEFAULT_ROOTS = new Set(['身份', '项目', '学习', '关系', '避坑', '存储', '想法', '日常', '约定链']);

function nodeRefsInfo(n) {
  const src = Array.isArray(n && n.refs) ? n.refs : (Array.isArray(n && n.rawIds) ? n.rawIds : []);
  const all = [...new Set(src.map((x) => String(x || '').trim()).filter(Boolean))];
  return { refs: all.slice(0, MAX_REFS), total: all.length };
}

function nodeRefs(n) {
  return nodeRefsInfo(n).refs;
}

function makeNode(n) {
  const text = String((n && n.text) || '').trim();
  if (!text) return null;
  const explicitT = String((n && n.t) || '').trim();
  const info = nodeRefsInfo(n);
  const refs = info.refs;
  return {
    t: explicitT || localMinute(),
    // 修复旧数据时靠它区分：local=本机生成，explicit/llm/raw=调用方给的时间。
    tSource: explicitT ? String(n.tSource || 'explicit') : 'local',
    who: ['我', '你', '我们'].includes(n && n.who) ? n.who : '',
    type: n && n.type === 'state' ? 'state' : 'event',
    text,
    source: String((n && n.source) || '').slice(0, 120),
    ...(n && n.projectDir ? { projectDir: String(n.projectDir).slice(0, 500) } : {}),
    ...(refs.length ? { refs } : {}),
    ...(info.total > refs.length ? { refsTotal: info.total, refsTruncated: true } : {}),
    superseded: false,
  };
}

function headerFlags(c) {
  const nodeCount = (c.nodes || []).length;
  return {
    total: nodeCount,
    needHeader: nodeCount >= 5 && !c.header,
    needRefresh: !!c.header && c.headerBy !== 'manual'
      && ((nodeCount - Number(c.headerNodeCount || 0)) >= 5 || c.headerDirty === true),
    headerNodeCount: Number(c.headerNodeCount || 0),
    headerBy: c.headerBy || '',
  };
}

class ChainStore {
  constructor(dataDir, opt = {}) {
    this.root = dataDir || path.join(__dirname, '..', 'data');
    this.dir = path.join(this.root, 'links');
    this.readOnly = opt.readOnly === true;
    if (this.readOnly) {
      if (!fs.existsSync(this.dir)) {
        throw Object.assign(new Error('链目录不存在：' + this.dir), { code: 'CHAIN_DIR_MISSING' });
      }
      return;
    }
    fs.mkdirSync(this.dir, { recursive: true });
    withWriteLock(this.root, () => this._ensureRoot());
  }

  _file(name) {
    // 链名直接当文件名，但要挡住路径穿越
    const safe = String(name).replace(/[\\/:*?"<>|]/g, '_').replace(/\.\./g, '_');
    return path.join(this.dir, safe + '.json');
  }

  _read(name) {
    const f = this._file(name);
    if (!fs.existsSync(f)) return null;
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) {
      return null;  // 坏文件当不存在（不崩）
    }
  }

  _write(obj) {
    if (this.readOnly) throw Object.assign(new Error('只读 ChainStore 不允许写链'), { code: 'CHAIN_READ_ONLY' });
    const f = this._file(obj.name);
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), 'utf8');
    try {
      fs.renameSync(tmp, f);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
      throw e;
    }
  }

  /** 改链前先备份到 data/_backup/links/；返回备份路径，失败抛错（不写链） */
  _backup(name) {
    const src = this._file(name);
    if (!fs.existsSync(src)) return '';
    const dir = path.join(this.root, '_backup', 'links');
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(name).replace(/[\\/:*?"<>|]/g, '_').replace(/\.\./g, '_');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dst = path.join(dir, safe + '-' + stamp + '.json');
    fs.copyFileSync(src, dst);
    return dst;
  }

  /** 核星：链网的根，代表 AI 的自我。不存在就建一个空的 */
  _ensureRoot() {
    if (this._read('核星')) return;
    this._write({
      name: '核星',
      parent: null,
      header: '链网的中心，代表我的自我。所有链都从这里展开。',
      nodes: [],
      createdAt: new Date().toISOString(),
    });
  }

  /** 建链（父节点不存在时先建父节点） */
  create(name, parent = null, header = '') {
    if (!name) throw new Error('链名不能为空');
    return withWriteLock(this.root, () => {
      const exist = this._read(name);
      if (exist) return { ok: true, existed: true, chain: exist };

      if (parent && !this._read(parent)) {
        this._write({
          name: parent, parent: '核星', header: '', nodes: [],
          headerNodeCount: 0, headerAt: '', headerBy: '',
          createdAt: new Date().toISOString(),
        });
      }

      const now = new Date().toISOString();
      const chain = {
        name,
        parent: parent || '核星',
        header: String(header || '').slice(0, MAX_HEADER),
        // header 基于多少节点；lazy/manual/source/system
        headerNodeCount: 0,
        headerAt: header ? now : '',
        headerBy: header ? 'system' : '',
        nodes: [],
        createdAt: now,
        updatedAt: now,
      };
      this._write(chain);
      return { ok: true, existed: false, chain };
    });
  }

  /** 读一条链（含头部和节点） */
  get(name) {
    return this._read(name);
  }

  /**
   * 校验“把新链挂到 parent 下”是否合法。
   * 只允许核星或已有链；深度按 核星=0、默认根=1 计算，新链最多第 4 层。
   * @returns {{ok:boolean, parent?:string, depth?:number, error?:string, hint?:string}}
   */
  checkParent(parent = '核星', maxDepth = 4) {
    const p = String(parent || '核星').trim() || '核星';
    if (p === '核星') return { ok: true, parent: p, depth: 1 };
    let cur = this._read(p);
    if (!cur) {
      return {
        ok: false,
        parent: p,
        error: '父链不存在：' + p,
        hint: '只能挂到「核星」、九个默认根或已有链；不要新建顶层根。',
      };
    }
    let d = 0;
    let guard = 0;
    while (cur && guard++ < 10) {
      d++;
      if (!cur.parent || cur.parent === '核星') break;
      cur = this._read(cur.parent);
    }
    const depth = d + 1;
    if (depth > maxDepth) {
      return {
        ok: false,
        parent: p,
        depth,
        error: '链层级超过 ' + maxDepth + ' 层',
        hint: '把新内容并入已有子链，不要再往下挂。',
      };
    }
    return { ok: true, parent: p, depth };
  }

  /** 列出某个父节点下的子链；不传 parent 就列全部 */
  list(parent = null) {
    const out = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const c = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        if (parent === null || c.parent === parent) {
          const nodeCount = (c.nodes || []).length;
          const headerNodeCount = Number(c.headerNodeCount || 0);
          out.push({
            name: c.name,
            parent: c.parent,
            header: c.header,
            nodes: nodeCount,
            headerNodeCount,
            headerAt: c.headerAt || '',
            headerBy: c.headerBy || '',
            needHeader: nodeCount >= 5 && !c.header,
            needRefresh: !!c.header && c.headerBy !== 'manual' && ((nodeCount - headerNodeCount) >= 5 || c.headerDirty === true),
            updatedAt: c.updatedAt,
          });
        }
      } catch (e) { /* 跳过坏文件 */ }
    }
    out.sort((a, b) => (a.name < b.name ? -1 : 1));
    return out;
  }

  /** 设置/重算头部（派生视图，可覆盖；记录基于多少节点、谁写的） */
  setHeader(name, text, meta = {}) {
    return withWriteLock(this.root, () => {
      const c = this._read(name);
      if (!c) return { ok: false, error: '链不存在：' + name };
      c.header = String(text || '').slice(0, MAX_HEADER);
      c.headerNodeCount = Number.isFinite(meta.nodeCount) ? Number(meta.nodeCount) : (c.nodes || []).length;
      c.headerAt = new Date().toISOString();
      c.headerBy = c.header ? (meta.by || 'manual') : '';
      c.headerDirty = false;
      c.headerDirtyAt = '';
      c.updatedAt = c.headerAt;
      this._write(c);
      return {
        ok: true, name, header: c.header,
        headerNodeCount: c.headerNodeCount, headerAt: c.headerAt, headerBy: c.headerBy,
      };
    });
  }

  /**
   * 追加节点（只追加，不覆盖历史）
   * @param {string} name 链名
   * @param {object} node { t, who, type, text, source, refs }
   */
  append(name, node) {
    return withWriteLock(this.root, () => {
      const c = this._read(name);
      if (!c) return { ok: false, error: '链不存在：' + name + '（先用 create 建链）' };

      const list = Array.isArray(node) ? node : [node];
      if (list.length > MAX_NODES_PER_APPEND) {
        return { ok: false, error: '一次最多追加 ' + MAX_NODES_PER_APPEND + ' 个节点' };
      }

      const added = [];
      for (const n of list) {
        const item = makeNode(n);
        if (!item) continue;
        // 状态节点：同一条链里，之前同主题的旧状态标 superseded
        // （只做最简单的判定：who 相同 + type=state，不猜语义——
        //   真正的"是否同一主题"应该由调用方用 supersedes 字段显式指出）
        if (item.type === 'state' && n.supersedes) {
          for (const old of c.nodes) {
            if (old.type === 'state' && !old.superseded && String(old.text).includes(String(n.supersedes))) {
              old.superseded = true;
            }
          }
        }
        c.nodes.push(item);
        added.push(item);
      }

      c.updatedAt = new Date().toISOString();
      this._write(c);
      // 节点 ≥5 且还没头部 → 提示该建头部了（不自动生成，需要 LLM 或人写）
      return { ok: true, name, added: added.length, ...headerFlags(c) };
    });
  }

  /**
   * 按天写节点：同一天只保留一条，新要点并进当天最后一条。
   * 用于「日常」和「项目链-*」这类按天归档的链，防止一天刷出一堆碎节点。
   *
   * - 只合并同一天、未 superseded 的节点；不同天仍各一条；
   * - 合并前先备份，备份失败不改链；
   * - 文本首行已存在时视为重复，只补 refs，不重复拼文本；
   * - refs 取 node.refs 或 node.rawIds，合并时取并集，保留原文来源。
   * @param {string} name 链名
   * @param {object} node { t, who, type, text, source, refs, rawIds }
   * @param {{day?:string, maxDayText?:number, allowOversize?:boolean}} opt
   *   day 可显式指定 YYYY-MM-DD；默认取 node.t 的日期或今天。
   *   单日默认 4000 字硬上限；超限返回 day_text_overflow，allowOversize=true 才放行并标 oversize。
   */
  upsertDay(name, node, opt = {}) {
    return withWriteLock(this.root, () => {
      const c = this._read(name);
      if (!c) return { ok: false, error: '链不存在：' + name + '（先用 create 建链）' };

      const item = makeNode(node);
      if (!item) return { ok: false, error: '节点 text 不能为空' };

      const explicitT = String((node && node.t) || '').trim();
      const day = String(opt.day || (explicitT ? explicitT.slice(0, 10) : localDay())).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        return { ok: false, error: 'day 必须是 YYYY-MM-DD：' + day };
      }

      const limit = dayTextLimit(name, opt);
      const nodes = Array.isArray(c.nodes) ? c.nodes : (c.nodes = []);
      const index = (() => {
        for (let i = nodes.length - 1; i >= 0; i--) {
          const n = nodes[i];
          if (!n.superseded && String(n.t || '').slice(0, 10) === day) return i;
        }
        return -1;
      })();

      if (index < 0) {
        if (item.text.length > limit && opt.allowOversize !== true) {
          return {
            ok: false, code: 'day_text_overflow', name, day,
            currentChars: 0, incomingChars: item.text.length, projectedChars: item.text.length,
            maxDayText: limit,
            hint: '单节点已超过上限；先摘要/拆分，或确认保留全文后传 allowOversize=true',
          };
        }
        if (item.text.length > limit) {
          item.oversize = true;
          item.oversizeChars = item.text.length;
        }
        nodes.push(item);
        c.updatedAt = new Date().toISOString();
        this._write(c);
        return { ok: true, name, merged: false, added: 1, oversize: !!item.oversize, maxDayText: limit, ...headerFlags(c) };
      }

      const target = nodes[index];
      const refsInfo = nodeRefsInfo(node);
      const beforeRefs = Array.isArray(target.refs) ? target.refs.length : 0;
      const beforeTotal = Number(target.refsTotal) || beforeRefs;
      const union = [...new Set([...(Array.isArray(target.refs) ? target.refs : []), ...refsInfo.refs])];
      const total = Math.max(beforeTotal, union.length);
      const nextRefs = union.slice(0, MAX_REFS);
      const first = item.text.split('\n')[0];
      const duplicate = String(target.text || '').includes(first);
      const refsChanged = nextRefs.length !== beforeRefs || total !== beforeTotal;

      if (duplicate && !refsChanged) {
        return {
          ok: true, name, merged: true, skipped: true, added: 0, refsChanged: false,
          nodeIndex: index, mergeCount: Number(target.mergeCount) || 1,
          oversize: !!target.oversize, maxDayText: limit,
          ...headerFlags(c),
        };
      }

      const nextText = duplicate ? String(target.text || '') : String(target.text || '').trim() + '；' + item.text;
      if (!duplicate && nextText.length > limit && opt.allowOversize !== true) {
        return {
          ok: false, code: 'day_text_overflow', name, day,
          currentChars: String(target.text || '').length,
          incomingChars: item.text.length,
          projectedChars: nextText.length,
          maxDayText: limit,
          hint: '当天节点会超过上限；先摘要/拆分，或确认保留全文后传 allowOversize=true',
        };
      }

      const backup = this._backup(name);
      if (!duplicate) {
        target.text = nextText;
        target.mergeCount = (Number(target.mergeCount) || 1) + 1;
        target.mergedAt = new Date().toISOString();
        if (nextText.length > limit) {
          target.oversize = true;
          target.oversizeChars = nextText.length;
        } else {
          delete target.oversize;
          delete target.oversizeChars;
        }
      }
      if (nextRefs.length) target.refs = nextRefs;
      if (item.projectDir && !target.projectDir) target.projectDir = item.projectDir;
      if (total > nextRefs.length) {
        target.refsTotal = total;
        target.refsTruncated = true;
      } else {
        delete target.refsTotal;
        delete target.refsTruncated;
      }
      c.updatedAt = new Date().toISOString();
      this._write(c);
      return {
        ok: true, name, merged: true, skipped: duplicate, added: 0, refsChanged,
        nodeIndex: index, mergeCount: Number(target.mergeCount) || 1,
        oversize: !!target.oversize, maxDayText: limit,
        backup, ...headerFlags(c),
      };
    });
  }

  /**
   * 把某一天的节点替换成一段人工/LLM 摘要。
   * 用于日常流水压缩：只改节点正文，保留时间/refs/projectDir/mergeCount；写前备份。
   * 日常链默认 300 字硬上限；项目链默认 4000 字。
   * 当天多条时，保留最后一条写摘要，其余标 superseded（不删除），refs 取并集。
   * 如果当天没有节点，会新建一条 00:00 的摘要节点。
   * @param {string} name 链名
   * @param {string} day YYYY-MM-DD
   * @param {string} text 摘要正文
   * @param {{who?:string,type?:string,source?:string,refs?:string[],maxDayText?:number,allowOversize?:boolean}} opt
   */
  setDaySummary(name, day, text, opt = {}) {
    return withWriteLock(this.root, () => {
      const chainName = String(name || '').trim();
      if (!chainName) return { ok: false, error: 'setDaySummary 需要链名' };
      const c = this._read(chainName);
      if (!c) return { ok: false, error: '链不存在：' + chainName };
      const date = String(day || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'day 必须是 YYYY-MM-DD：' + date };
      const body = String(text || '').trim();
      if (!body) return { ok: false, error: '摘要 text 不能为空' };
      const limit = dayTextLimit(chainName, opt);
      if (body.length > limit && opt.allowOversize !== true) {
        return {
          ok: false, code: 'day_text_overflow', name: chainName, day: date,
          afterChars: body.length, maxDayText: limit,
          hint: '摘要超过上限；先压缩，或确认保留全文后传 allowOversize=true',
        };
      }

      const nodes = Array.isArray(c.nodes) ? c.nodes : (c.nodes = []);
      const indices = [];
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (!n || n.superseded) continue;
        if (String(n.t || '').slice(0, 10) === date) indices.push(i);
      }

      const beforeChars = indices.reduce((n, i) => n + String(nodes[i].text || '').length, 0);
      if (indices.length === 1 && String(nodes[indices[0]].text || '') === body) {
        return { ok: true, name: chainName, day: date, changed: false, beforeChars, afterChars: body.length, maxDayText: limit, ...headerFlags(c) };
      }

      const backup = this._backup(chainName);
      if (!backup) return { ok: false, error: '备份失败，未改链' };

      // 摘要会覆盖当天所有未作废节点；refs 取并集，其它节点标记 superseded，不删除。
      const refs = [];
      const seenRefs = new Set();
      for (const i of indices) {
        const list = Array.isArray(nodes[i].refs) ? nodes[i].refs : (Array.isArray(nodes[i].rawIds) ? nodes[i].rawIds : []);
        for (const r of list) {
          const key = String(r || '').trim();
          if (!key || seenRefs.has(key)) continue;
          seenRefs.add(key);
          refs.push(key);
        }
      }

      let target;
      const superseded = [];
      if (indices.length) {
        const keepIndex = indices[indices.length - 1];
        target = nodes[keepIndex];
        for (const i of indices) {
          if (i === keepIndex) continue;
          nodes[i].superseded = true;
          nodes[i].supersededAt = new Date().toISOString();
          nodes[i].supersededBy = 'summary';
          superseded.push(i);
        }
      } else {
        target = makeNode({
          t: date + ' 00:00',
          who: opt.who || '',
          type: opt.type || 'event',
          text: body,
          source: opt.source || 'summary',
          refs: opt.refs || refs,
        });
        if (!target) return { ok: false, error: '摘要节点无效' };
        nodes.push(target);
      }

      if (refs.length) {
        target.refs = refs.slice(0, MAX_REFS);
        if (refs.length > MAX_REFS) {
          target.refsTotal = refs.length;
          target.refsTruncated = true;
        } else {
          delete target.refsTotal;
          delete target.refsTruncated;
        }
      }

      target.text = body;
      target.summary = true;
      target.summarizedAt = new Date().toISOString();
      if (body.length > limit) {
        target.oversize = true;
        target.oversizeChars = body.length;
      } else {
        delete target.oversize;
        delete target.oversizeChars;
      }
      c.updatedAt = new Date().toISOString();
      this._write(c);
      return {
        ok: true, name: chainName, day: date, changed: true,
        beforeChars, afterChars: body.length, maxDayText: limit, backup,
        superseded: superseded.length,
        ...headerFlags(c),
      };
    });
  }

  /**
   * 只改节点类型（state/event），不改正文、时间、who、refs。
   * 用于修复关系链混入 state 之类的 schema 问题；写前备份，必须由调用方确认。
   * @param {string} name 链名
   * @param {number[]|number} indices 节点下标
   * @param {'state'|'event'} type 目标类型
   */
  setNodeType(name, indices, type) {
    return withWriteLock(this.root, () => {
      const chainName = String(name || '').trim();
      if (!chainName) return { ok: false, error: 'setNodeType 需要链名' };
      const nextType = String(type || '').trim();
      if (nextType !== 'state' && nextType !== 'event') {
        return { ok: false, error: 'type 只能是 state / event' };
      }
      const c = this._read(chainName);
      if (!c) return { ok: false, error: '链不存在：' + chainName };
      const nodes = Array.isArray(c.nodes) ? c.nodes : [];
      const raw = Array.isArray(indices) ? indices : [indices];
      const picked = [...new Set(raw.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < nodes.length))];
      if (!picked.length) return { ok: false, error: 'indices 没有有效节点下标' };
      if (picked.length > 50) return { ok: false, error: '一次最多改 50 个节点类型' };

      const skipped = [];
      const changed = [];
      for (const i of picked) {
        const n = nodes[i];
        if (!n || n.superseded) { skipped.push(i); continue; }
        if (n.type === nextType) continue;
        changed.push(i);
      }
      if (!changed.length) {
        return { ok: true, name: chainName, type: nextType, changed: 0, skipped, ...headerFlags(c) };
      }

      const backup = this._backup(chainName);
      if (!backup) return { ok: false, error: '备份失败，未改链' };
      for (const i of changed) nodes[i].type = nextType;
      c.headerDirty = true;
      c.headerDirtyAt = c.headerDirtyAt || new Date().toISOString();
      c.updatedAt = new Date().toISOString();
      this._write(c);
      return {
        ok: true, name: chainName, type: nextType, changed: changed.length,
        indices: changed, skipped, backup, ...headerFlags(c),
      };
    });
  }

  /**
   * 把一条链里同一日期的多个未作废节点合并成一条。
   * 用于修复已经被提炼 LLM 写碎的「项目链-*」；同一天只留一条，跨天保留。
   *
   * - 默认 dryRun=true，只返回计划，不改文件；
   * - dryRun=false 时先备份整条链，再合并文本/refs/projectDir/mergeCount；
   * - 只合并未 superseded 节点，已作废历史原样保留；
   * - dry-run 返回 maxTextLen / overLimitDays；单日超过 4000 字默认拒绝，allowOversize=true 才放行。
   * @param {string} name 链名
   * @param {{dryRun?:boolean, maxDayText?:number, allowOversize?:boolean}} opt
   */
  mergeDays(name, opt = {}) {
    return withWriteLock(this.root, () => {
      const chainName = String(name || '').trim();
      if (!chainName) return { ok: false, error: 'mergeDays 需要链名' };
      const c = this._read(chainName);
      if (!c) return { ok: false, error: '链不存在：' + chainName };
      const nodes = Array.isArray(c.nodes) ? c.nodes : [];
      const limit = dayTextLimit(chainName, opt);

      const groups = new Map();
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (!n || n.superseded) continue;
        const day = String(n.t || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        if (!groups.has(day)) groups.set(day, []);
        groups.get(day).push(i);
      }

      const plans = [];
      for (const [day, indices] of groups) {
        if (indices.length > 1) {
          const chars = mergedTextOf(indices.map((i) => nodes[i])).length;
          plans.push({ day, before: indices.length, indices, chars });
        }
      }
      const before = nodes.length;
      const after = before - plans.reduce((n, p) => n + (p.before - 1), 0);
      const maxTextLen = plans.reduce((n, p) => Math.max(n, p.chars), 0);
      const overLimitDays = plans.filter((p) => p.chars > limit).length;
      const summary = plans.map((p) => ({ day: p.day, before: p.before, after: 1, chars: p.chars }));
      if (!plans.length) {
        return { ok: true, name: chainName, changed: false, before, after, days: 0, plans: [], maxTextLen: 0, overLimitDays: 0, maxDayText: limit };
      }
      if (opt.dryRun !== false) {
        return {
          ok: true, name: chainName, changed: false, dryRun: true, before, after, days: plans.length,
          plans: summary, maxTextLen, overLimitDays, maxDayText: limit,
        };
      }
      if (maxTextLen > limit && opt.allowOversize !== true) {
        return {
          ok: false, code: 'day_text_overflow', name: chainName,
          maxTextLen, overLimitDays, plans: summary, maxDayText: limit,
          hint: '合并后超过单日上限；先摘要/拆分，或确认保留全文后传 allowOversize=true',
        };
      }

      const backup = this._backup(chainName);
      if (!backup) return { ok: false, error: '备份失败，未改链' };

      const replaceAt = new Map();
      const skip = new Set();
      for (const p of plans) {
        const group = p.indices.map((i) => nodes[i]);
        const refs = [];
        const seenRefs = new Set();
        let refsTotal = 0;
        let projectDir = '';
        for (const n of group) {
          const list = Array.isArray(n.refs) ? n.refs : (Array.isArray(n.rawIds) ? n.rawIds : []);
          refsTotal = Math.max(refsTotal, Number(n.refsTotal) || list.length);
          for (const r of list) {
            const key = String(r || '').trim();
            if (!key || seenRefs.has(key)) continue;
            seenRefs.add(key);
            refs.push(key);
          }
          if (!projectDir && n.projectDir) projectDir = String(n.projectDir);
        }
        const text = mergedTextOf(group);
        const base = {
          ...nodes[p.indices[0]],
          type: group.every((n) => n.type === 'state') ? 'state' : 'event',
          text,
          mergeCount: group.reduce((n, x) => n + (Number(x.mergeCount) || 1), 0),
          mergedAt: new Date().toISOString(),
        };
        if (text.length > limit) {
          base.oversize = true;
          base.oversizeChars = text.length;
        } else {
          delete base.oversize;
          delete base.oversizeChars;
        }
        if (refs.length) base.refs = refs.slice(0, MAX_REFS);
        else delete base.refs;
        if (refsTotal > Math.min(refs.length, MAX_REFS)) {
          base.refsTotal = refsTotal;
          base.refsTruncated = true;
        } else {
          delete base.refsTotal;
          delete base.refsTruncated;
        }
        if (projectDir) base.projectDir = projectDir;
        replaceAt.set(p.indices[0], base);
        for (const i of p.indices.slice(1)) skip.add(i);
      }

      const next = [];
      for (let i = 0; i < nodes.length; i++) {
        if (skip.has(i)) continue;
        next.push(replaceAt.has(i) ? replaceAt.get(i) : nodes[i]);
      }
      c.nodes = next;
      c.updatedAt = new Date().toISOString();
      this._write(c);
      return {
        ok: true, name: chainName, changed: true, before, after: next.length,
        days: plans.length, backup, plans: summary,
        maxTextLen, overLimitDays, maxDayText: limit,
        ...headerFlags(c),
      };
    });
  }

  /**
   * 纠正错节点：把 from 链里的指定节点移到 to 链（默认日常）。
   * - 不是删除：目标链保留一份副本，带 movedFrom/movedAt/movedReason；
   * - 源链移除该节点，避免它继续出现在原来的链里；
   * - 两边的链文件都先备份到 data/_backup/links/，失败不写；
   * - 这是人工纠错，不是自动提炼的常规路径。
   * @param {string} from 源链
   * @param {number[]} indices 源链 nodes 下标（memory_chain get 返回的 indices）
   * @param {string} to 目标链（默认日常）
   * @param {{reason?:string, by?:string}} meta
   */
  move(from, indices, to = '日常', meta = {}) {
    return withWriteLock(this.root, () => {
      const srcName = String(from || '').trim();
      const dstName = String(to || '日常').trim() || '日常';
      if (!srcName) return { ok: false, error: 'move 需要 from（源链）' };
      if (srcName === dstName) return { ok: false, error: '源链和目标链不能相同' };

      const src = this._read(srcName);
      if (!src) return { ok: false, error: '源链不存在：' + srcName };
      src.nodes = Array.isArray(src.nodes) ? src.nodes : [];
      let dst = this._read(dstName);
      if (!dst) {
        if (!DEFAULT_ROOTS.has(dstName)) {
          return { ok: false, error: '目标链不存在：' + dstName, hint: '目标只能是已有链或九个默认根' };
        }
        dst = {
          name: dstName,
          parent: '核星',
          header: '',
          headerNodeCount: 0,
          headerAt: '',
          headerBy: '',
          nodes: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      }
      dst.nodes = Array.isArray(dst.nodes) ? dst.nodes : [];

      const list = (Array.isArray(indices) ? indices : [indices])
        .map((i) => Number(i))
        .filter((i) => Number.isInteger(i) && i >= 0 && i < (src.nodes || []).length);
      const picked = [...new Set(list)].sort((a, b) => a - b).slice(0, 50);
      if (!picked.length) return { ok: false, error: '没有有效的节点下标（先用 memory_chain get 拿 indices）' };

      const backupFrom = this._backup(srcName);
      const backupTo = this._backup(dstName);

      const pickedSet = new Set(picked);
      const now = new Date().toISOString();
      const reason = String(meta.reason || '').slice(0, 200);
      const existing = new Set((dst.nodes || []).map((n) => [n.t, n.type, n.text].join('\u0000')));
      let moved = 0;
      let skipped = 0;
      for (const i of picked) {
        const n = src.nodes[i];
        if (!n) continue;
        const key = [n.t, n.type, n.text].join('\u0000');
        if (existing.has(key)) {
          skipped++;
        } else {
          dst.nodes.push({
            ...n,
            movedFrom: srcName,
            movedAt: now,
            movedReason: reason,
            movedBy: String(meta.by || 'model'),
          });
          existing.add(key);
          moved++;
        }
      }
      src.nodes = src.nodes.filter((_, i) => !pickedSet.has(i));
      src.updatedAt = now;
      dst.updatedAt = now;

      // 先写目标、再写源：即使第二步失败，也是目标多一份副本，不会丢节点。
      this._write(dst);
      this._write(src);
      return {
        ok: true,
        from: srcName,
        to: dstName,
        moved,
        skipped,
        fromLeft: src.nodes.length,
        toTotal: dst.nodes.length,
        backupFrom,
        backupTo,
      };
    });
  }

  /**
   * 去重：同一链里 (t,type,text) 完全相同的节点只留第一条。
   * 只处理完全重复，不做语义合并；改前备份，原文不动。
   */
  dedupe(name = null) {
    return withWriteLock(this.root, () => {
      const names = name ? [String(name).trim()] : this.list().map((r) => r.name);
      if (name && !this._read(name)) return { ok: false, error: '链不存在：' + name };
      const detail = [];
      for (const n of names) {
        const c = this._read(n);
        if (!c || !Array.isArray(c.nodes)) continue;
        const seen = new Set();
        const kept = [];
        let removed = 0;
        for (const node of c.nodes) {
          const key = [node.t, node.type, node.text].join('\u0000');
          if (seen.has(key)) { removed++; continue; }
          seen.add(key);
          kept.push(node);
        }
        if (!removed) continue;
        this._backup(n);
        c.nodes = kept;
        c.updatedAt = new Date().toISOString();
        this._write(c);
        detail.push({ name: n, removed, left: kept.length });
      }
      return {
        ok: true,
        chains: detail.length,
        removed: detail.reduce((sum, x) => sum + x.removed, 0),
        detail,
      };
    });
  }

  /**
   * 删除一条已经空掉的非根链（测试/演示/已清空的错链）。
   * 只允许叶子链、0 节点、非默认根；删前备份到 data/_backup/links/。
   * 有节点的链先 move/repair 清空，不在这里硬删。
   */
  drop(name) {
    return withWriteLock(this.root, () => {
      const n = String(name || '').trim();
      if (!n) return { ok: false, error: 'drop 需要 name' };
      if (n === '核星' || DEFAULT_ROOTS.has(n)) {
        return { ok: false, error: '默认根和核星不能删除：' + n };
      }
      const c = this._read(n);
      if (!c) return { ok: false, error: '链不存在：' + n };
      if (Array.isArray(c.nodes) && c.nodes.length) {
        return { ok: false, error: '链里还有 ' + c.nodes.length + ' 个节点，先 move/repair 清空再 drop' };
      }
      const kids = this.list(n);
      if (kids.length) {
        return { ok: false, error: '还有 ' + kids.length + ' 条子链，先处理子链再 drop' };
      }
      const backup = this._backup(n);
      fs.unlinkSync(this._file(n));
      return { ok: true, name: n, backup };
    });
  }

  /** 整棵树（从核星往下） */
  tree() {
    const all = this.list();
    const byParent = new Map();
    for (const c of all) {
      if (!byParent.has(c.parent)) byParent.set(c.parent, []);
      byParent.get(c.parent).push(c);
    }
    const walk = (parent, depth) => {
      if (depth > 5) return [];
      const kids = byParent.get(parent) || [];
      return kids.map((k) => {
        const children = walk(k.name, depth + 1);
        const childNodes = children.reduce((n, c) => n + (Number(c.totalNodes) || 0), 0);
        return {
          ...k,
          children,
          totalNodes: (Number(k.nodes) || 0) + childNodes,
        };
      });
    };
    const root = this._read('核星');
    return {
      根: root ? { name: root.name, header: root.header } : null,
      树: walk('核星', 0),
    };
  }

  /** 健康检查：孤儿链（父节点不存在）、空链、超长头部 */
  audit() {
    const all = this.list();
    const names = new Set(all.map((c) => c.name));
    // 核星自己 parent=null，不能算孤儿
    const orphans = all.filter((c) => c.parent !== null && c.parent !== '核星' && !names.has(c.parent));
    const empty = all.filter((c) => c.nodes === 0);
    const longHeader = [];
    for (const c of all) {
      const full = this._read(c.name);
      if (full && String(full.header || '').length > MAX_HEADER) longHeader.push(c.name);
    }
    return { 总数: all.length, 孤儿链: orphans.map((c) => c.name), 空链: empty.map((c) => c.name), 头部超长: longHeader };
  }

  /**
   * 把同一前缀下的兄弟链收进一个父链，节点内容不动。
   * 例：学习链-鲸蓝星做饭配方、学习链-鲸蓝星农场… → 学习链-鲸蓝星
   * 默认 dryRun=true，只返回计划；执行时先备份父链和每条子链。
   */
  groupChildren(parentName, rootParent = '学习', prefix = parentName, { dryRun = true, header = '' } = {}) {
    return withWriteLock(this.root, () => {
      const pn = String(parentName || '').trim();
      const rp = String(rootParent || '').trim() || '学习';
      const px = String(prefix || pn).trim();
      if (!pn || !px) return { ok: false, error: 'parentName / prefix 不能为空' };
      if (!this._read(rp)) return { ok: false, error: '父链不存在：' + rp };

      const existing = this._read(pn);
      if (existing && existing.parent && existing.parent !== rp) {
        return { ok: false, error: '目标父链已存在，但挂在 ' + existing.parent + ' 下，不是 ' + rp };
      }
      const all = this.list();
      const children = all.filter((r) => (
        r.name !== pn
        && String(r.name).startsWith(px)
        && r.parent === rp
      ));
      const withKids = children.filter((r) => all.some((x) => x.parent === r.name));
      if (withKids.length) {
        return {
          ok: false,
          error: '这些链还有子链，先处理子链再分组：' + withKids.map((r) => r.name).join('、'),
        };
      }
      const depth = this.checkParent(rp, 4);
      if (!depth.ok) return { ok: false, error: depth.error || '父链层级不合法' };
      if (depth.depth + 1 > 4) {
        return { ok: false, error: '分组后子链会超过 4 层；请把子链并入更近的父链' };
      }

      const plan = {
        ok: true,
        dryRun: !!dryRun,
        parent: pn,
        rootParent: rp,
        prefix: px,
        count: children.length,
        nodes: children.reduce((n, r) => n + (Number(r.nodes) || 0), 0),
        children: children.map((r) => ({ name: r.name, nodes: Number(r.nodes) || 0 })),
        backups: [],
      };
      if (!children.length) return plan;
      if (dryRun) return plan;

      const parentBefore = existing ? JSON.parse(JSON.stringify(existing)) : null;
      const before = new Map();
      for (const r of children) {
        const c = this._read(r.name);
        if (c) before.set(r.name, JSON.parse(JSON.stringify(c)));
      }
      const now = new Date().toISOString();
      try {
        if (existing) plan.backups.push(this._backup(pn));
        const parentChain = existing
          ? {
            ...existing,
            parent: rp,
            updatedAt: now,
            ...(header
              ? { header: String(header).slice(0, MAX_HEADER), headerNodeCount: 0, headerAt: now, headerBy: 'manual' }
              : {}),
          }
          : {
            name: pn,
            parent: rp,
            header: String(header || '').slice(0, MAX_HEADER),
            headerNodeCount: 0,
            headerAt: header ? now : '',
            headerBy: header ? 'manual' : '',
            nodes: [],
            createdAt: now,
            updatedAt: now,
          };
        this._write(parentChain);
        for (const r of children) {
          const c = this._read(r.name);
          if (!c) continue;
          plan.backups.push(this._backup(r.name));
          c.parent = pn;
          c.updatedAt = now;
          this._write(c);
        }
      } catch (e) {
        // 中途失败：把已改的链恢复原样，备份仍保留。
        try { if (parentBefore) this._write(parentBefore); } catch { /* ignore */ }
        for (const [name, c] of before) {
          try { this._write(c); } catch { /* ignore */ }
        }
        throw e;
      }
      return { ...plan, dryRun: false, changed: children.length };
    });
  }
}

module.exports = { ChainStore, MAX_HEADER, DEFAULT_ROOTS };
