/**
 * 鱼的声音 · 台词提取单测
 * 跑法：node test/unit-voice-speech.js
 */
const assert = require('assert');
const { extractSpeech, extractVoice } = require('../src/voice-speech.js');

let pass = 0;
let fail = 0;
function ok(label, fn) {
  try { fn(); pass++; console.log('PASS ' + label); }
  catch (e) { fail++; console.log('FAIL ' + label + ' —— ' + e.message); }
}

ok('只读中文引号里的台词，场景不读', () => {
  const text = '（她靠在窗边，雨声很轻）\n“你回来了。”\n（她转过身）\n“饭在锅里。”';
  assert.equal(extractSpeech(text), '你回来了。\n饭在锅里。');
});

ok('中文直角引号和书名引号', () => {
  assert.equal(extractSpeech('「别走。」\n『我在。』'), '别走。\n我在。');
});

ok('引号里的括号动作也剥掉', () => {
  assert.equal(extractSpeech('“（笑）好啊。”'), '好啊。');
});

ok('没有引号时退到“说：”后面的句子', () => {
  assert.equal(extractSpeech('她轻声说：我在。\n窗外下雨。'), '我在。');
});

ok('没有台词返回空字符串', () => {
  assert.equal(extractSpeech('（她看着窗外，没有说话）'), '');
});

ok('代码块不读', () => {
  assert.equal(extractSpeech('```js\nconsole.log("x")\n```\n“好。”'), '好。');
});

ok('英文引号台词', () => {
  assert.equal(extractSpeech('She smiles. "I missed you."'), 'I missed you.');
});

ok('隐藏语气提示：提取为 instructions，且不进台词', () => {
  const text = '（她刚睡醒，声音有点哑）\n“在呢……这么早？”\n<!-- voice: 刚睡醒，声音沙哑，语速慢，带困意 -->';
  const out = extractVoice(text);
  assert.equal(out.speech, '在呢……这么早？');
  assert.equal(out.instruction, '刚睡醒，声音沙哑，语速慢，带困意');
});

ok('导演式长指令完整保留，不混进台词', () => {
  const text = '“别走……”\n<!-- voice: 请以极度动情、快要哭出来又急切想挽留的状态演绎提供的文本。配音要求：呼吸急促凌乱，字句间交织着短促的发声，声线明显颤抖；语速偏快且断续；音调起伏剧烈；结尾用急切、略带埋怨的口吻催促。 -->';
  const out = extractVoice(text);
  assert.equal(out.speech, '别走……');
  assert.ok(out.instruction.startsWith('请以极度动情'), out.instruction);
  assert.ok(out.instruction.includes('呼吸急促凌乱'), out.instruction);
  assert.ok(out.instruction.includes('结尾用急切'), out.instruction);
});

ok('没有语气提示时 instruction 为空', () => {
  const out = extractVoice('“好。”');
  assert.equal(out.speech, '好。');
  assert.equal(out.instruction, '');
});

ok('模型没写提示时，从“刚睡醒”场景兜底', () => {
  const text = '我迷迷糊糊应了一声，眼睛还没完全睁开。\n“在呢……这么早？”';
  const out = extractVoice(text);
  assert.equal(out.speech, '在呢……这么早？');
  assert.ok(out.instruction.includes('刚睡醒'), out.instruction);
});

ok('模型写了提示时优先用提示', () => {
  const text = '（她刚睡醒）\n“早。”\n<!-- voice: 压抑着怒气，语气冷 -->';
  const out = extractVoice(text);
  assert.equal(out.instruction, '压抑着怒气，语气冷');
});

ok('害羞场景优先娇羞，不按开朗笑处理', () => {
  const text = '她脸红了，低下头，抿着嘴笑了一下。\n“别说了。”';
  const out = extractVoice(text);
  assert.ok(out.instruction.includes('害羞'), out.instruction);
  assert.ok(!out.instruction.includes('带笑意'), out.instruction);
});

ok('最多 2000 字', () => {
  const text = '“' + '啊'.repeat(3000) + '”';
  assert.equal(extractSpeech(text).length, 2000);
});

console.log('\n结果：' + pass + '/' + (pass + fail) + ' 通过');
process.exit(fail ? 1 : 0);