/**
 * 语音表演预设单测
 * 跑法：node test/unit-voice-presets.js
 */
const assert = require('assert')
const { PRESETS, find, numbers } = require('../src/voice-presets.js')

let pass = 0
let fail = 0
function ok(label, fn) {
  try { fn(); pass++; console.log('PASS ' + label) }
  catch (e) { fail++; console.log('FAIL ' + label + ' —— ' + e.message) }
}

ok('十六个预设，编号 1–16 且不重复', () => {
  assert.equal(PRESETS.length, 16)
  const ids = PRESETS.map((p) => p.id).sort((a, b) => a - b)
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
})

ok('每个预设都有名字、指令和强度', () => {
  for (const p of PRESETS) {
    assert.ok(p.name && p.name.length > 0, 'id ' + p.id + ' 缺名字')
    assert.ok(p.instruction.startsWith('请以'), 'id ' + p.id + ' 指令没按句式开头')
    assert.ok(p.instruction.includes('演绎提供的文本'), 'id ' + p.id + ' 缺“演绎提供的文本”')
    assert.ok(Number.isFinite(p.guidance) && p.guidance >= 1 && p.guidance <= 10, 'id ' + p.id + ' 强度不合法')
  }
})

ok('日常两档不写呼吸，避免读得过火', () => {
  assert.ok(!find(1).instruction.includes('呼吸'), find(1).instruction)
  assert.ok(!find(2).instruction.includes('呼吸'), find(2).instruction)
})

ok('情绪场景强度高于日常', () => {
  assert.equal(find(1).guidance, 2)
  assert.ok(find(6).guidance > find(1).guidance)
  assert.ok(find(7).guidance >= find(6).guidance)
})

ok('编号查得到，字符串数字也认', () => {
  assert.equal(find(3).name, '撒娇黏软')
  assert.equal(find('3').name, '撒娇黏软')
})

ok('没有的编号返回 null，不抛错', () => {
  assert.equal(find(99), null)
  assert.equal(find('abc'), null)
  assert.equal(find(undefined), null)
})

ok('编号表能拼成一句给人看的话', () => {
  const s = numbers()
  assert.ok(s.includes('1 日常平稳'))
  assert.ok(s.includes('10 压着生气'))
  assert.ok(s.includes('16 慌'))
})

console.log('\n结果：' + pass + '/' + (pass + fail) + ' 通过')
process.exit(fail ? 1 : 0)