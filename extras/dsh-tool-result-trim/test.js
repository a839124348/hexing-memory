import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { apply, patchSession, trimMessage, resolveConfig, TRIM_MARK } from './index.js';
import { compareVersions } from './update-check.js';

let pass = 0;
const fail = [];
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail.push(name + ' | ' + (e && e.message)); console.log('FAIL ' + name + ' | ' + (e && e.message)); }
}

function toolMsg(text, extra = []) {
  return {
    role: 'tool',
    toolCallId: 'call-1',
    content: [{ type: 'text', text }, ...extra],
  };
}

function makeSession(messages) {
  return {
    deriveMessages() { return messages; },
    deriveEventMessage(event) { return event.msg; },
  };
}

const cfg = { maxChars: 200, headChars: 100, tailChars: 50 };

ok('短结果原样返回', () => {
  const m = toolMsg('short');
  assert.strictEqual(trimMessage(m, resolveConfig(cfg)), m);
});

ok('长结果裁成头尾 + 标记', () => {
  const m = toolMsg('A'.repeat(500));
  const out = trimMessage(m, resolveConfig(cfg));
  assert.notStrictEqual(out, m);
  assert.ok(out.content[0].text.startsWith('A'.repeat(100)));
  assert.ok(out.content[0].text.endsWith('A'.repeat(50)));
  assert.ok(out.content[0].text.includes(TRIM_MARK));
});

ok('不动原消息', () => {
  const text = 'A'.repeat(500);
  const m = toolMsg(text);
  trimMessage(m, resolveConfig(cfg));
  assert.equal(m.content[0].text, text);
});

ok('图片块保留', () => {
  const image = { type: 'image', source: { kind: 'test' } };
  const m = toolMsg('A'.repeat(500), [image]);
  const out = trimMessage(m, resolveConfig(cfg));
  assert.equal(out.content.length, 2);
  assert.strictEqual(out.content[1], image);
});

ok('多个文本块只保留一段裁剪文本', () => {
  const m = { role: 'tool', content: [{ type: 'text', text: 'A'.repeat(300) }, { type: 'text', text: 'B'.repeat(300) }] };
  const out = trimMessage(m, resolveConfig(cfg));
  assert.equal(out.content.filter((b) => b.type === 'text').length, 1);
  assert.ok(out.content[0].text.includes(TRIM_MARK));
});

ok('重复裁剪返回同一个副本', () => {
  const m = toolMsg('A'.repeat(500));
  const c = resolveConfig(cfg);
  assert.strictEqual(trimMessage(m, c), trimMessage(m, c));
});

ok('已带标记的消息不二次裁剪', () => {
  const m = toolMsg('head' + TRIM_MARK + 'tail');
  assert.strictEqual(trimMessage(m, resolveConfig(cfg)), m);
});

ok('head/tail 超预算时按比例缩小', () => {
  const c = resolveConfig({ maxChars: 200, headChars: 200, tailChars: 200 });
  assert.ok(c.headChars + c.tailChars <= 200);
});

ok('默认预算与 skipTools', () => {
  const c = resolveConfig({});
  assert.equal(c.maxChars, 20000);
  assert.equal(c.headChars, 12000);
  assert.equal(c.tailChars, 6000);
  assert.ok(c.skipTools.includes('read'));
});

ok('读文件工具默认不裁', () => {
  const assistant = { role: 'assistant', content: [{ type: 'tool-call', id: 'call-read', name: 'read' }] };
  const tool = { role: 'tool', toolCallId: 'call-read', content: [{ type: 'text', text: 'A'.repeat(500) }] };
  const s = makeSession([assistant, tool]);
  assert.equal(patchSession(s, cfg), true);
  const out = s.deriveMessages();
  assert.equal(out[1].content[0].text, 'A'.repeat(500));
});

ok('非跳过工具仍然裁', () => {
  const assistant = { role: 'assistant', content: [{ type: 'tool-call', id: 'call-bash', name: 'bash' }] };
  const tool = { role: 'tool', toolCallId: 'call-bash', content: [{ type: 'text', text: 'A'.repeat(500) }] };
  const s = makeSession([assistant, tool]);
  assert.equal(patchSession(s, cfg), true);
  const out = s.deriveMessages();
  assert.ok(out[1].content[0].text.includes(TRIM_MARK));
});

ok('deriveEventMessage 复用工具名映射', () => {
  const assistant = { role: 'assistant', content: [{ type: 'tool-call', id: 'call-read', name: 'read' }] };
  const tool = { role: 'tool', toolCallId: 'call-read', content: [{ type: 'text', text: 'A'.repeat(500) }] };
  const s = makeSession([assistant, tool]);
  assert.equal(patchSession(s, cfg), true);
  s.deriveMessages();
  const out = s.deriveEventMessage({ type: 'tool/result', msg: tool });
  assert.equal(out.content[0].text, 'A'.repeat(500));
});

ok('skipTools 支持自定义列表', () => {
  const c = resolveConfig({ ...cfg, skipTools: ['read', 'search_web'] });
  assert.deepEqual(c.skipTools, ['read', 'search_web']);
});

ok('配置路径遵循 DSH_HOME', () => {
  const home = path.join(os.tmpdir(), 'jiandu-dsh-home-test');
  const env = { ...process.env, DSH_HOME: home };
  delete env.TOOL_RESULT_TRIM_CONFIG;
  const url = new URL('./index.js', import.meta.url).href;
  const code = `const m = await import(${JSON.stringify(url)}); console.log(m.CONFIG_PATH);`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    env,
  }).trim();
  assert.equal(out, path.join(home, 'tool-result-trim.json'));
});

ok('enabled=false 挂载但返回原文', () => {
  const s = makeSession([toolMsg('A'.repeat(500))]);
  assert.equal(patchSession(s, { ...cfg, enabled: false }), true);
  const out = s.deriveMessages();
  assert.strictEqual(out[0], s.deriveMessages()[0]);
  assert.ok(!out[0].content[0].text.includes(TRIM_MARK));
});

ok('运行时开关：开 → 关 → 开', () => {
  let live = resolveConfig(cfg);
  const s = makeSession([toolMsg('A'.repeat(500))]);
  assert.equal(patchSession(s, () => live), true);
  assert.ok(s.deriveMessages()[0].content[0].text.includes(TRIM_MARK));
  live = { ...live, enabled: false };
  assert.ok(!s.deriveMessages()[0].content[0].text.includes(TRIM_MARK));
  live = { ...live, enabled: true };
  assert.ok(s.deriveMessages()[0].content[0].text.includes(TRIM_MARK));
});

ok('deriveMessages 路径裁剪', () => {
  const s = makeSession([toolMsg('A'.repeat(500))]);
  assert.equal(patchSession(s, cfg), true);
  const out = s.deriveMessages();
  assert.ok(out[0].content[0].text.includes(TRIM_MARK));
});

ok('deriveEventMessage 路径裁剪', () => {
  const m = toolMsg('A'.repeat(500));
  const s = makeSession([]);
  assert.equal(patchSession(s, cfg), true);
  const out = s.deriveEventMessage({ type: 'tool/result', msg: m });
  assert.ok(out.content[0].text.includes(TRIM_MARK));
});

ok('非 tool 消息不动', () => {
  const m = { role: 'assistant', content: [{ type: 'text', text: 'A'.repeat(500) }] };
  assert.strictEqual(trimMessage(m, resolveConfig(cfg)), m);
});

ok('apply 注册 pre-step', () => {
  let listener = null;
  const ctx = { on(name, fn) { if (name === 'agent/pre-step') listener = fn; } };
  apply(ctx, cfg);
  assert.equal(typeof listener, 'function');
});

ok('版本比较：相同 / 落后 / 领先', () => {
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('v0.2.0', '0.1.9'), 1);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
});

console.log('\n' + pass + '/' + (pass + fail.length) + ' PASS');
if (fail.length) {
  console.log('失败：');
  for (const f of fail) console.log('  ' + f);
  process.exit(1);
}