/**
 * 鱼的声音 · 后端切换单测
 * 跑法：node test/unit-voice-api.js
 *
 * 不打真网络：替换 global.fetch，按 URL 分辨是 DeepSeek 还是 Breeze。
 * 重点验四件事：
 *   1. 老状态（只有 enabled/voice_id）默认走 DeepSeek，不被升级静默换后端
 *   2. Breeze 按句切块，每块 ≤ 上限，拼回去内容不丢
 *   3. Breeze 失败（429/401）且有 DeepSeek key 时自动回落，并带回原因
 *   4. 没有 DeepSeek key 时不假装成功——直接报错
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(os.tmpdir(), 'gewu-voice-' + Date.now());
fs.mkdirSync(root, { recursive: true });

// deepseekKey() 会去读 ~/.dsh/.credentials.yaml —— 单测必须把 home 指到空目录，
// 否则会读到这台机器上真实的 key，"无 key 时报错"那条就永远测不出来。
const fakeHome = path.join(os.tmpdir(), 'gewu-voice-home-' + Date.now());
fs.mkdirSync(fakeHome, { recursive: true });
process.env.USERPROFILE = fakeHome;
process.env.HOME = fakeHome;

const { _test } = require('../dsh-plugin/src/voice_api.cjs');
const { readState, writeState, ttsAudio, chunkText, statePath, readyOf, sessionVoiceMode, sessionVoiceEnabled, setSessionVoice, setSessionVoiceMode, writeVoiceOut, lastOut, keepVoiceOut, cleanupVoiceOut } = _test;

let pass = 0;
let fail = 0;
async function ok(label, fn) {
  try { await fn(); pass++; console.log('PASS ' + label); }
  catch (e) { fail++; console.log('FAIL ' + label + ' —— ' + e.message); }
}

// —— 网络桩 ——
const calls = [];
let breezeStatus = 200;
function makeWav(text) {
  const sampleRate = 24000;
  const channels = 1;
  const bits = 16;
  const seconds = Math.max(0.05, String(text || '').length * 0.05);
  const pcm = Buffer.alloc(Math.round(sampleRate * channels * (bits / 8) * seconds));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * (bits / 8), 28);
  header.writeUInt16LE(channels * (bits / 8), 32);
  header.writeUInt16LE(bits, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
function stubFetch() {
  global.fetch = async (url, opt) => {
    calls.push({ url: String(url), opt });
    if (String(url).includes('breeze.blue') || String(url).includes('proxy.example')) {
      if (breezeStatus !== 200) {
        return { ok: false, status: breezeStatus, text: async () => 'stub-error' };
      }
      const body = JSON.parse(opt.body);
      return { ok: true, status: 200, arrayBuffer: async () => makeWav(body.text) };
    }
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('WAV:stub') };
  };
}
function clearEnv() {
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_KEY;
  delete process.env.BREEZE_API_KEY;
  delete process.env.BREEZE_KEY;
}
function writeKeys({ deepseek, breeze }) {
  try { fs.unlinkSync(path.join(root, 'voice-key.txt')); } catch (e) { /* none */ }
  try { fs.unlinkSync(path.join(root, 'breeze-key.txt')); } catch (e) { /* none */ }
  if (deepseek) fs.writeFileSync(path.join(root, 'voice-key.txt'), deepseek);
  if (breeze) fs.writeFileSync(path.join(root, 'breeze-key.txt'), breeze);
}

(async () => {
  clearEnv();
  stubFetch();

  await ok('老状态默认 DeepSeek（不因升级换后端）', async () => {
    fs.writeFileSync(statePath(root), JSON.stringify({ enabled: true, voice_id: 'tide' }));
    const st = readState(root);
    assert.equal(st.provider, 'deepseek');
    assert.equal(st.voice_id, 'tide');
    assert.equal(st.breeze_model, 'breeze-tts-2');
  });

  await ok('chunkText 按句切且不超上限', async () => {
    const text = '第一句。第二句！第三句？' + '很长的一句话'.repeat(40) + '。收尾。';
    const chunks = chunkText(text, 90);
    assert.ok(chunks.length > 1);
    for (const c of chunks) assert.ok(c.length <= 90, '块超限：' + c.length);
    assert.equal(chunks.join(''), text.replace(/^\s+/, ''));
  });

  await ok('Breeze：按块调用，参数与头正确', async () => {
    writeKeys({ breeze: 'brz_test' });
    calls.length = 0;
    const st = writeState(root, {
      enabled: true, provider: 'breeze',
      breeze_voice_id: 'voc_abc123', breeze_model: 'breeze-tts-2',
    });
    assert.equal(st.provider, 'breeze');
    const long = '这是一句话。'.repeat(200); // 1200 字，超过 900
    const out = await ttsAudio(long, st, root);
    assert.equal(out.provider, 'breeze');
    assert.equal(out.fallback, false);
    assert.equal(out.mime, 'audio/wav');
    assert.ok(calls.length >= 2, '应该切成多块，实际 ' + calls.length);
    for (const c of calls) {
      assert.ok(c.url.startsWith('https://api.breeze.blue/v1/text-to-speech/voc_abc123'), c.url);
      assert.equal(c.opt.headers['xi-api-key'], 'brz_test');
      const b = JSON.parse(c.opt.body);
      assert.ok(b.text.length <= 900);
      assert.equal(b.model_id, 'breeze-tts-2');
    }
    assert.ok(out.buf.length > 0);
  });

  await ok('Breeze 模型/API 地址纠错：URL 不会被当成模型', async () => {
    writeState(root, {
      breeze_model: 'https://api.breeze.blue/v1',
      breeze_base: 'https://api.breeze.blue/v1/',
    });
    const st = readState(root);
    assert.equal(st.breeze_model, 'breeze-tts-2');
    assert.equal(st.breeze_base, 'https://api.breeze.blue/v1');
  });

  await ok('Breeze 自定义 API 地址与多语言模型', async () => {
    writeKeys({ breeze: 'brz_test' });
    calls.length = 0;
    const st = writeState(root, {
      enabled: true, provider: 'breeze',
      breeze_voice_id: 'brz_x', breeze_model: 'breeze-tts-2-multilingual',
      breeze_base: 'https://proxy.example/v1/',
    });
    const out = await ttsAudio('你好。', st, root);
    assert.equal(out.provider, 'breeze');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.startsWith('https://proxy.example/v1/text-to-speech/brz_x'), calls[0].url);
    assert.equal(JSON.parse(calls[0].opt.body).model_id, 'breeze-tts-2-multilingual');
  });

  await ok('Breeze 429 且无 DeepSeek key → 直接报错，不假装成功', async () => {
    writeKeys({ breeze: 'brz_test' });
    breezeStatus = 429;
    const st = readState(root);
    await assert.rejects(() => ttsAudio('你好。', st, root), /429|积分/);
    breezeStatus = 200;
  });

  await ok('Breeze 429 有 DeepSeek key → 回落并带回原因', async () => {
    writeKeys({ breeze: 'brz_test', deepseek: 'sk_test' });
    breezeStatus = 429;
    const st = readState(root);
    const out = await ttsAudio('你好呀。', st, root);
    assert.equal(out.provider, 'deepseek');
    assert.equal(out.fallback, true);
    assert.ok(/Breeze/.test(out.note), out.note);
    assert.equal(out.mime, 'audio/wav');
    breezeStatus = 200;
  });

  await ok('Breeze 台词语气覆盖全局 instructions', async () => {
    writeKeys({ breeze: 'brz_test' });
    calls.length = 0;
    const st = writeState(root, {
      enabled: true, provider: 'breeze',
      breeze_voice_id: 'voc_x', breeze_model: 'breeze-tts-2',
      breeze_instructions: '温柔',
    });
    const out = await ttsAudio('你好。', st, root, { instructions: '刚睡醒，声音沙哑，语速慢' });
    assert.equal(out.provider, 'breeze');
    const b = JSON.parse(calls[0].opt.body);
    assert.equal(b.instructions, '刚睡醒，声音沙哑，语速慢');
    assert.equal(b.voice_settings.guidance_scale, 2);
  });

  await ok('会话语音空 instructions 不回落全局', async () => {
    writeKeys({ breeze: 'brz_test' });
    calls.length = 0;
    const st = writeState(root, {
      enabled: true, provider: 'breeze',
      breeze_voice_id: 'voc_x', breeze_model: 'breeze-tts-2',
      breeze_instructions: '温柔，活泼',
    });
    const out = await ttsAudio('你好。', st, root, { instructions: '' });
    assert.equal(out.provider, 'breeze');
    const b = JSON.parse(calls[0].opt.body);
    assert.equal(b.instructions, undefined);
    assert.equal(b.voice_settings, undefined);
  });

  await ok('Breeze 没填 voice_id → 回落', async () => {
    writeKeys({ breeze: 'brz_test', deepseek: 'sk_test' });
    writeState(root, { provider: 'breeze', breeze_voice_id: '' });
    const st = readState(root);
    assert.equal(readyOf(st, root), false);
    const out = await ttsAudio('喂。', st, root);
    assert.equal(out.provider, 'deepseek');
    assert.equal(out.fallback, true);
  });

  await ok('DeepSeek 走原路径（Bearer + wav）', async () => {
    writeKeys({ deepseek: 'sk_test' });
    writeState(root, { provider: 'deepseek', voice_id: 'stella' });
    calls.length = 0;
    const st = readState(root);
    const out = await ttsAudio('测试。', st, root);
    assert.equal(out.provider, 'deepseek');
    assert.equal(out.fallback, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.deepseek.com/v1/tools/tts');
    assert.equal(calls[0].opt.headers.Authorization, 'Bearer sk_test');
    assert.equal(JSON.parse(calls[0].opt.body).format, 'wav');
  });

  await ok('语音开关默认关', async () => {
    fs.writeFileSync(statePath(root), JSON.stringify({}));
    assert.equal(readState(root).enabled, false);
  });

  await ok('会话语音开关按 session 保存，dsh: 前缀归一', async () => {
    assert.equal(sessionVoiceEnabled(root, 'session-x'), false);
    setSessionVoice(root, 'dsh:session-x', true);
    assert.equal(sessionVoiceEnabled(root, 'session-x'), true);
    assert.equal(sessionVoiceMode(root, 'session-x'), 'auto');
    setSessionVoice(root, 'session-x', false);
    assert.equal(sessionVoiceEnabled(root, 'dsh:session-x'), false);
  });

  await ok('会话语音三档：off / auto / tool', async () => {
    setSessionVoiceMode(root, 'session-mode', 'tool');
    assert.equal(sessionVoiceMode(root, 'session-mode'), 'tool');
    assert.equal(sessionVoiceEnabled(root, 'session-mode'), true);
    setSessionVoiceMode(root, 'session-mode', 'auto');
    assert.equal(sessionVoiceMode(root, 'session-mode'), 'auto');
    setSessionVoiceMode(root, 'session-mode', 'off');
    assert.equal(sessionVoiceMode(root, 'session-mode'), 'off');
  });

  // —— 路由层：页面依赖的字段和回落头必须真的出去 ——
  function fakeRes() {
    const headers = {};
    return {
      statusCode: 0, headersSent: false, body: null, headers,
      setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
      end(b) { this.headersSent = true; this.body = b; },
    };
  }
  function fakeReq(bodyObj) {
    const { Readable } = require('stream');
    const r = Readable.from([Buffer.from(JSON.stringify(bodyObj || {}))]);
    r.method = 'POST';
    return r;
  }
  const { handle } = require('../dsh-plugin/src/voice_api.cjs');
  const fakeUrl = (p) => new URL('http://127.0.0.1:3099' + p);

  await ok('会话语音 out/audio 路由', async () => {
    const buf = Buffer.from('MP3-DATA');
    writeVoiceOut(root, 'session-say', 'id-1', buf, 'audio/mpeg', '“你好。”', 'deepseek', { fallback: true, note: 'Breeze 失败' });
    const last = lastOut(root, 'session-say');
    assert.equal(last.id, 'id-1');
    assert.equal(last.fallback, true);
    const res = fakeRes();
    await handle({ method: 'GET', on() {} }, res, fakeUrl('/api/voice/session/out?session=session-say&after='), null, root);
    const j = JSON.parse(res.body.toString('utf8'));
    assert.equal(j.ok, true);
    assert.equal(j.item.id, 'id-1');
    assert.equal(j.item.provider, 'deepseek');
    assert.equal(j.item.fallback, true);
    assert.ok(j.item.url.includes('/api/voice/session/audio'));
    const audioRes = fakeRes();
    await handle({ method: 'GET', on() {} }, audioRes, fakeUrl('/api/voice/session/audio?session=session-say&id=id-1'), null, root);
    assert.equal(audioRes.statusCode, 0);
    assert.equal(audioRes.headers['content-type'], 'audio/mpeg');
    assert.equal(audioRes.body.toString('utf8'), 'MP3-DATA');
  });

  await ok('GET /api/voice 带出 provider/配置状态', async () => {
    writeKeys({ deepseek: 'sk_test', breeze: 'brz_test' });
    writeState(root, { enabled: true, provider: 'breeze', breeze_voice_id: 'voc_x' });
    const res = fakeRes();
    const req = { method: 'GET', on() {} };
    await handle(req, res, fakeUrl('/api/voice'), null, root);
    const j = JSON.parse(res.body.toString('utf8'));
    assert.equal(j.ok, true);
    assert.equal(j.provider, 'breeze');
    assert.equal(j.breeze_voice_id, 'voc_x');
    assert.equal(j.deepseek_configured, true);
    assert.equal(j.breeze_configured, true);
    assert.equal(j.configured, true);
    assert.equal(j.breeze_base, 'https://api.breeze.blue/v1');
    assert.equal(j.breeze_key_source, 'file');
    assert.ok(j.breeze_key_file.endsWith('breeze-key.txt'), j.breeze_key_file);
  });

  await ok('POST /api/voice 保存 Breeze Key，不回显', async () => {
    writeKeys({});
    const res = fakeRes();
    await handle(fakeReq({ breeze_key: 'brz_new_key' }), res, fakeUrl('/api/voice'), null, root);
    const j = JSON.parse(res.body.toString('utf8'));
    assert.equal(j.ok, true);
    assert.equal(j.breeze_configured, true);
    assert.equal(j.key_action, 'saved');
    assert.ok(!JSON.stringify(j).includes('brz_new_key'), '响应不能带回 key');
    assert.equal(fs.readFileSync(path.join(root, 'breeze-key.txt'), 'utf8').trim(), 'brz_new_key');
  });

  await ok('POST /api/voice 清除 Breeze Key', async () => {
    const res = fakeRes();
    await handle(fakeReq({ breeze_key_clear: true }), res, fakeUrl('/api/voice'), null, root);
    const j = JSON.parse(res.body.toString('utf8'));
    assert.equal(j.ok, true);
    assert.equal(j.key_action, 'cleared');
    assert.equal(fs.existsSync(path.join(root, 'breeze-key.txt')), false);
  });

  await ok('语音清理保留 _kept，不删手动保留', async () => {
    writeVoiceOut(root, 'session-clean', 'id-1', Buffer.from('A'), 'audio/wav', '“一”', 'breeze');
    const kept = keepVoiceOut(root, 'session-clean', 'id-1');
    assert.equal(fs.existsSync(kept.path), true);
    writeVoiceOut(root, 'session-clean', 'id-2', Buffer.from('B'), 'audio/wav', '“二”', 'breeze');
    cleanupVoiceOut(root, { keepPerSession: 1, maxAgeDays: 0 });
    assert.equal(fs.existsSync(kept.path), true);
    const dir = path.join(root, 'voice-out', '_kept');
    assert.ok(fs.readdirSync(dir).some((x) => x.endsWith('.json')), '保留元数据应在');
  });

  await ok('preview 回落时响应头带 X-Voice-Fallback=1', async () => {
    writeKeys({ deepseek: 'sk_test', breeze: 'brz_test' });
    writeState(root, { enabled: true, provider: 'breeze', breeze_voice_id: 'voc_x' });
    breezeStatus = 429;
    const res = fakeRes();
    await handle(fakeReq({ text: '试一下。' }), res, fakeUrl('/api/voice/preview'), null, root);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'audio/wav');
    assert.equal(res.headers['x-voice-provider'], 'deepseek');
    assert.equal(res.headers['x-voice-fallback'], '1');
    const note = Buffer.from(res.headers['x-voice-note-b64'], 'base64').toString('utf8');
    assert.ok(/Breeze/.test(note), note);
    breezeStatus = 200;
  });

  await ok('preview 未开启语音时拒绝', async () => {
    writeState(root, { enabled: false });
    const res = fakeRes();
    await handle(fakeReq({ text: '喂' }), res, fakeUrl('/api/voice/preview'), null, root);
    assert.equal(res.statusCode, 403);
  });

  try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  console.log('\n结果：' + pass + '/' + (pass + fail) + ' 通过');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.log('FAIL 未预期异常 —— ' + (e && e.stack ? e.stack.split('\n')[0] : e));
  console.log('\n结果：' + pass + '/' + (pass + fail + 1) + ' 通过');
  process.exit(1);
});
