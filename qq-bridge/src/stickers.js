/**
 * stickers.js — 用户图片表情库（核星 QQ 桥共用）
 *
 * 用户导入图片并命名；模型只看到名字/标签，回复里写 [sticker:名字]；
 * OneBot 出站时把标记换成 image 段发出去。
 *
 * 安全：只收 png/jpg/gif/webp，单张 ≤2MB；文件名由库生成，不信任用户路径。
 * 注意：图片表情只在 OneBot transport 生效；QQ 官方机器人走另一套媒体接口。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BYTES = 2 * 1024 * 1024;
const EXT_OK = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const MAGIC = {
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpg: [0xff, 0xd8, 0xff],
  gif: [0x47, 0x49, 0x46, 0x38],
  webp: [0x52, 0x49, 0x46, 0x46],
};

// QQ 原生小黄脸：常用的一小撮，够模型选就行。
const FACES = {
  3: '发呆', 4: '得意', 5: '流泪', 6: '害羞', 9: '大哭', 12: '调皮', 13: '呲牙',
  14: '微笑', 15: '难过', 16: '酷', 20: '偷笑', 22: '白眼', 32: '疑问', 34: '晕',
  39: '再见', 40: '擦汗', 41: '抠鼻', 42: '鼓掌', 44: '坏笑', 49: '委屈',
  50: '快哭了', 52: '亲亲', 54: '可怜', 56: '西瓜', 60: '咖啡', 63: '玫瑰',
  66: '爱心', 75: '月亮', 76: '太阳', 77: '礼物', 78: '拥抱', 79: '强',
  82: '胜利', 83: '抱拳', 87: '爱你', 89: 'OK', 91: '飞吻', 99: '挥手',
};

function nowIso() {
  return new Date().toISOString();
}

function atomicJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function emptyLibrary() {
  return { version: 1, updatedAt: nowIso(), items: [] };
}

function loadLibrary(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      version: 1,
      updatedAt: String(j.updatedAt || ''),
      items: Array.isArray(j.items) ? j.items : [],
    };
  } catch (e) {
    return emptyLibrary();
  }
}

function saveLibrary(file, lib) {
  lib.updatedAt = nowIso();
  atomicJson(file, lib);
  return lib;
}

function sniff(buf, ext) {
  const m = MAGIC[ext === 'jpeg' ? 'jpg' : ext];
  if (!m) return false;
  return m.every((b, i) => buf[i] === b);
}

function addSticker(lib, { dir, filename, data, name, tags = [], desc = '' } = {}) {
  const n = String(name || '').trim();
  if (!n) throw new Error('表情缺名字');
  if (n.length > 24) throw new Error('表情名字最多 24 个字');
  if (lib.items.some((x) => x.name === n)) throw new Error('表情名字已存在：' + n);

  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ''), 'base64');
  if (!buf.length) throw new Error('图片为空');
  if (buf.length > MAX_BYTES) throw new Error('图片超过 2MB');

  const ext = String(path.extname(String(filename || '')).slice(1).toLowerCase() || 'png');
  if (!EXT_OK.has(ext)) throw new Error('只收 png/jpg/gif/webp');
  if (!sniff(buf, ext)) throw new Error('文件内容不像 ' + ext + ' 图片');

  fs.mkdirSync(dir, { recursive: true });
  const id = 's-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  const stored = id + '.' + (ext === 'jpeg' ? 'jpg' : ext);
  fs.writeFileSync(path.join(dir, stored), buf);

  const item = {
    id,
    name: n,
    file: stored,
    tags: (Array.isArray(tags) ? tags : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 12),
    desc: String(desc || '').trim().slice(0, 80),
    enabled: true,
    bytes: buf.length,
    addedAt: nowIso(),
  };
  lib.items.push(item);
  return { lib, item };
}

function removeSticker(lib, id, { dir } = {}) {
  const i = lib.items.findIndex((x) => x.id === id);
  if (i < 0) throw new Error('没有这个表情：' + id);
  const [item] = lib.items.splice(i, 1);
  if (dir && item.file) {
    try { fs.unlinkSync(path.join(dir, path.basename(item.file))); } catch (e) { /* 文件不在就算了 */ }
  }
  return { lib, item };
}

function setEnabled(lib, id, enabled) {
  const item = lib.items.find((x) => x.id === id);
  if (!item) throw new Error('没有这个表情：' + id);
  item.enabled = Boolean(enabled);
  return { lib, item };
}

function findSticker(lib, name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  return (lib.items || []).find((x) => x.enabled !== false && (
    String(x.name).toLowerCase() === q ||
    String(x.id).toLowerCase() === q
  )) || null;
}

/** 给模型看的名字/标签清单；太多就截断。 */
function stickerHint(lib, { limit = 30 } = {}) {
  const items = ((lib && lib.items) || []).filter((x) => x.enabled !== false);
  if (!items.length) return '';
  const lines = items.slice(0, limit).map((x) => {
    const extra = [
      x.tags && x.tags.length ? x.tags.join('/') : '',
      x.desc || '',
    ].filter(Boolean).join('；');
    return `[sticker:${x.name}]` + (extra ? '（' + extra + '）' : '');
  });
  const more = items.length > limit
    ? `\n……还有 ${items.length - limit} 个，按名字优先用上面这些。`
    : '';
  return '可用图片表情（回复里写 [sticker:名字] 就会发图）：\n' + lines.join('\n') + more;
}

/** 给模型看的原生小黄脸提示。 */
function faceHint() {
  const common = [14, 20, 12, 13, 6, 9, 42, 52, 66, 63];
  return '可用表情：' + common.map((id) => `[face:${id}]${FACES[id]}`).join(' ');
}

function imageSegment(file) {
  const abs = path.resolve(file).replace(/\\/g, '/');
  return { type: 'image', data: { file: 'file:///' + abs } };
}

/**
 * 把回复文本拆成 OneBot 段：文本 / face / image(sticker)。
 * 未知名字留在原文并给 warning，不猜。
 */
function buildOutgoing(input, { lib, dir } = {}) {
  const src = String(input == null ? '' : input);
  const out = [];
  const warnings = [];
  let text = '';
  let last = 0;
  const re = /\[(face|sticker):([^\]]+)\]/g;
  let m;
  const flush = () => {
    if (text) {
      out.push({ type: 'text', data: { text } });
      text = '';
    }
  };
  while ((m = re.exec(src))) {
    text += src.slice(last, m.index);
    const kind = m[1];
    const raw = String(m[2] || '').trim();
    if (kind === 'face') {
      const id = /^\d+$/.test(raw) ? Number(raw) : Object.keys(FACES).find((k) => FACES[k] === raw);
      if (id !== undefined && FACES[id]) {
        flush();
        out.push({ type: 'face', data: { id: String(id) } });
      } else {
        warnings.push('未知表情：' + raw);
        text += m[0];
      }
    } else {
      const item = findSticker(lib, raw);
      if (item) {
        flush();
        out.push(imageSegment(path.join(dir || '', path.basename(item.file))));
      } else {
        warnings.push('未知图片表情：' + raw);
        text += m[0];
      }
    }
    last = m.index + m[0].length;
  }
  text += src.slice(last);
  flush();
  return { segments: out, warnings };
}

module.exports = {
  MAX_BYTES,
  FACES,
  emptyLibrary,
  loadLibrary,
  saveLibrary,
  addSticker,
  removeSticker,
  setEnabled,
  findSticker,
  stickerHint,
  faceHint,
  buildOutgoing,
};