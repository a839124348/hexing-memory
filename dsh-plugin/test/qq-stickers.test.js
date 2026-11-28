import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const stickers = require('../../qq-bridge/src/stickers.js');
const { OneBotTransport } = require('../../qq-bridge/src/onebot-transport.js');
const { QQSessionMap } = await import('../src/qq/session-map.js');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=',
  'base64',
);

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hexing-stickers-'));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

test('表情库：导入、落盘、停用、名字提示', () => {
  const dir = tmp();
  try {
    let lib = stickers.emptyLibrary();
    const r = stickers.addSticker(lib, {
      dir,
      filename: 'cat.png',
      data: PNG,
      name: '猫猫大笑',
      tags: ['猫', '开心'],
      desc: '被夸时用',
    });
    lib = r.lib;
    stickers.saveLibrary(path.join(dir, 'stickers.json'), lib);

    const loaded = stickers.loadLibrary(path.join(dir, 'stickers.json'));
    assert.equal(loaded.items.length, 1);
    assert.equal(loaded.items[0].name, '猫猫大笑');
    assert.ok(fs.existsSync(path.join(dir, loaded.items[0].file)));

    const hint = stickers.stickerHint(loaded);
    assert.match(hint, /\[sticker:猫猫大笑\]/);
    assert.match(hint, /猫\/开心/);

    stickers.setEnabled(loaded, loaded.items[0].id, false);
    assert.equal(stickers.stickerHint(loaded), '');
  } finally {
    cleanup(dir);
  }
});

test('表情库：重名/非图片/超大拒绝', () => {
  const dir = tmp();
  try {
    let lib = stickers.emptyLibrary();
    lib = stickers.addSticker(lib, { dir, filename: 'a.png', data: PNG, name: '同一个' }).lib;

    assert.throws(() => {
      stickers.addSticker(lib, { dir, filename: 'b.png', data: PNG, name: '同一个' });
    }, /已存在/);

    assert.throws(() => {
      stickers.addSticker(lib, { dir, filename: 'fake.png', data: Buffer.from('not a png'), name: '假图' });
    }, /不像/);

    assert.throws(() => {
      stickers.addSticker(lib, {
        dir,
        filename: 'big.png',
        data: Buffer.alloc(stickers.MAX_BYTES + 1),
        name: '太大',
      });
    }, /2MB/);
  } finally {
    cleanup(dir);
  }
});

test('出站：face 与 sticker 转段，未知名字留在原文', () => {
  const dir = tmp();
  try {
    let lib = stickers.emptyLibrary();
    const r = stickers.addSticker(lib, { dir, filename: 'cat.png', data: PNG, name: '猫猫大笑' });
    lib = r.lib;

    const built = stickers.buildOutgoing('好[face:14]呀[sticker:猫猫大笑][sticker:没有]', { lib, dir });
    assert.equal(built.segments[0].type, 'text');
    assert.equal(built.segments[1].type, 'face');
    assert.equal(built.segments[1].data.id, '14');
    assert.ok(built.segments.some((s) => s.type === 'image' && s.data.file.startsWith('file:///')));
    const text = built.segments.filter((s) => s.type === 'text').map((s) => s.data.text).join('');
    assert.match(text, /\[sticker:没有\]/);
    assert.ok(built.warnings.some((w) => w.includes('没有')));
  } finally {
    cleanup(dir);
  }
});

test('OneBot 出站：私聊发 image 段，群聊先 at 再发图', async () => {
  const dir = tmp();
  try {
    let lib = stickers.emptyLibrary();
    lib = stickers.addSticker(lib, { dir, filename: 'cat.png', data: PNG, name: '猫猫大笑' }).lib;
    stickers.saveLibrary(path.join(dir, 'stickers.json'), lib);

    const sent = [];
    const t = new OneBotTransport({
      stickerFile: path.join(dir, 'stickers.json'),
      stickerDir: dir,
      logger: { warn() {} },
    });
    t.client = {
      sendPrivate(userId, message) { sent.push(['private', userId, message]); },
      sendGroup(groupId, message) { sent.push(['group', groupId, message]); },
    };

    await t.reply({ kind: 'private', userId: 123 }, '[sticker:猫猫大笑]');
    await t.reply({ kind: 'group', groupId: 777, userId: 123 }, '好[sticker:猫猫大笑]', { mentionSender: true });

    assert.equal(sent[0][0], 'private');
    assert.ok(sent[0][2].some((s) => s.type === 'image'));

    assert.equal(sent[1][0], 'group');
    assert.equal(sent[1][2][0].type, 'at');
    assert.equal(sent[1][2][0].data.qq, '123');
    assert.ok(sent[1][2].some((s) => s.type === 'image'));
  } finally {
    cleanup(dir);
  }
});

test('私聊首次投递带表情提示，之后不重复刷', async () => {
  const dir = tmp();
  try {
    const followed = [];
    const ctx = {
      agents: {
        async resume() { throw new Error('no session'); },
        async create(opts) {
          return {
            agent: {
              session: { id: opts.sessionId },
              followup(msg) { followed.push(msg); },
            },
          };
        },
      },
      agentPresets: { async mount() {} },
      workspaceRegistry: { async create() {} },
    };
    const map = new QQSessionMap({
      ctx,
      config: { cwd: dir, agentPreset: 'standard', groupPreset: 'minimal' },
      logger: { info() {}, warn() {}, error() {} },
      makeSessionId: (id) => id,
      makeUserMessage: (x) => x,
    });

    await map.deliver({
      chatKey: 'qq:owner',
      chat: { kind: 'private', userId: '123' },
      text: '你好',
      title: '大号私聊会话',
      hint: '可用图片表情：[sticker:猫猫大笑]',
    });
    await map.deliver({
      chatKey: 'qq:owner',
      chat: { kind: 'private', userId: '123' },
      text: '第二句',
      title: '大号私聊会话',
      hint: '可用图片表情：[sticker:猫猫大笑]',
    });

    assert.match(followed[0].content[0].text, /可用图片表情/);
    assert.equal(followed[1].content[0].text, '第二句');
  } finally {
    cleanup(dir);
  }
});