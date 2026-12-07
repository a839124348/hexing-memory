/**
 * unit-health-check.js — 体检项与修复建议回归测试
 *
 * 覆盖：
 * - 同一项目学习链分叉能被识别
 * - repairPlan 带手册定位、示例命令、requiresConfirm
 * - 执行 group 后不再报分叉
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ChainStore } = require('../src/chain');

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-health-'));
let pass = 0;
const fails = [];
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fails.push(name + (detail ? ' | ' + detail : '')); console.log('FAIL ' + name + (detail ? ' | ' + detail : '')); }
};

function runHealth() {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'health-check.js'), '--data', TMP], {
    encoding: 'utf8',
  });
  try { return JSON.parse(r.stdout); } catch (e) {
    return { parseError: e.message, stdout: String(r.stdout || '').slice(0, 500), stderr: String(r.stderr || '').slice(0, 500) };
  }
}

try {
  const cs = new ChainStore(TMP);
  cs.create('项目', '核星', '');
  cs.create('项目链-测试项目', '项目', '');
  cs.create('学习', '核星', '');
  cs.create('日常', '核星', '');
  cs.append('日常', { t: '2026-11-20 08:00', type: 'event', text: '早上一条' });
  cs.append('日常', { t: '2026-11-20 09:00', type: 'event', text: '早上午第二条' });
  cs.create('学习链-待头', '学习', '');
  for (let i = 1; i <= 5; i++) {
    cs.append('学习链-待头', { t: '2026-11-20 1' + i + ':00', type: 'event', text: '待头第 ' + i + ' 条' });
  }
  cs.create('学习链-长节点', '学习', '');
  cs.append('学习链-长节点', { t: '2026-11-20 11:00', type: 'event', text: '长'.repeat(2500) });
  cs.create('日常-长摘要', '核星', '');
  cs.append('日常-长摘要', { t: '2026-11-20 12:00', type: 'event', text: '长'.repeat(350) });
  cs.create('关系', '核星', '');
  cs.create('关系链', '关系', '');
  cs.append('关系链', { t: '2026-11-27 10:00', type: 'state', who: '你', text: '关系状态测试' });
  cs.append('关系链', { t: '2026-11-27 11:00', type: 'event', who: '我们', text: '关系事件测试' });
  for (const topic of ['菜谱', '农场', '钓鱼']) {
    cs.create('学习链-测试项目' + topic, '学习', '');
    cs.append('学习链-测试项目' + topic, {
      t: '2026-11-20 10:00',
      type: 'event',
      text: topic + '结论',
    });
  }

  const before = runHealth();
  const frag = (before.issues || []).find((x) => x.code === 'learning_chain_fragmented');
  check('识别同项目学习链分叉', !!frag && frag.count === 3, JSON.stringify(frag || before).slice(0, 300));
  check('分叉项带项目名和节点数', frag && frag.project === '测试项目' && frag.nodes === 3, JSON.stringify(frag));
  const step = (before.repairPlan || []).find((x) => x.code === 'learning_chain_fragmented');
  check('repairPlan 带维护手册定位', step && step.manual === '维护手册 §三.1.5', JSON.stringify(step));
  check('repairPlan 要求确认', step && step.requiresConfirm === true);
  check('repairPlan 带可执行示例', step && step.examples.some((x) => x.includes('action=group') && x.includes('测试项目')), JSON.stringify(step && step.examples));

  const oversized = (before.issues || []).find((x) => x.code === 'chain_node_oversized');
  check('识别超长链节点', !!oversized && oversized.count >= 1 && oversized.maxChars >= 2500, JSON.stringify(oversized));
  const dailyOversized = (before.issues || []).find((x) => x.code === 'daily_node_oversized');
  check('识别超长日常摘要', !!dailyOversized && dailyOversized.count >= 1 && dailyOversized.maxChars >= 350, JSON.stringify(dailyOversized));
  const relState = (before.issues || []).find((x) => x.code === 'relationship_state');
  check('识别关系链 state 节点', !!relState && relState.count === 1 && relState.dates.includes('2026-11-27'), JSON.stringify(relState));
  const relStep = (before.repairPlan || []).find((x) => x.code === 'relationship_state');
  check('关系链 state 建议要求逐条确认', relStep && relStep.requiresConfirm === true && relStep.manual.includes('§三.2'), JSON.stringify(relStep));
  const dailyOversizeStep = (before.repairPlan || []).find((x) => x.code === 'daily_node_oversized');
  check('日常超长建议指向 set_day_summary', dailyOversizeStep && dailyOversizeStep.manual === '维护手册 §三.4' && dailyOversizeStep.requiresConfirm === true, JSON.stringify(dailyOversizeStep));
  const oversizedStep = (before.repairPlan || []).find((x) => x.code === 'chain_node_oversized');
  check('超长节点建议指向手册', oversizedStep && oversizedStep.manual.includes('三.1') && oversizedStep.manual.includes('三.4'), JSON.stringify(oversizedStep));
  check('超长节点要求确认', oversizedStep && oversizedStep.requiresConfirm === true);

  const daily = (before.issues || []).find((x) => x.code === 'daily_chain_multi');
  check('识别日常链同一天多节点', !!daily && daily.days === 1 && daily.nodes === 2, JSON.stringify(daily));
  const dailyStep = (before.repairPlan || []).find((x) => x.code === 'daily_chain_multi');
  check('日常修复建议指向 set_day_summary', dailyStep && dailyStep.examples.some((x) => x.includes('action=set_day_summary') && x.includes('日常')), JSON.stringify(dailyStep));

  const headers = (before.issues || []).find((x) => x.code === 'headers_pending_refine');
  check('链头待整理聚合为一条', !!headers && headers.count >= 1 && headers.auto === true, JSON.stringify(headers));
  check('链头待整理不再逐条报 stale', !(before.issues || []).some((x) => x.code === 'chain_header_stale'));
  const headerStep = (before.repairPlan || []).find((x) => x.code === 'headers_pending_refine');
  check('链头建议标为自动处理', headerStep && headerStep.auto === true && headerStep.manual === '维护手册 §三.2.5', JSON.stringify(headerStep));

  const grouped = cs.groupChildren('学习链-测试项目', '学习', '学习链-测试项目', { dryRun: false, header: '测试项目学习索引' });
  check('group 执行成功', grouped.ok && grouped.changed === 3, JSON.stringify(grouped));
  const after = runHealth();
  check('收拢后不再报学习链分叉', !(after.issues || []).some((x) => x.code === 'learning_chain_fragmented'));
  check('父链有 header 后不报 group_header_missing', !(after.issues || []).some((x) => x.code === 'chain_group_header_missing'));
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log('');
console.log('结果：' + pass + '/' + (pass + fails.length) + ' 通过');
if (fails.length) {
  console.log('失败：');
  for (const f of fails) console.log('  ' + f);
  process.exit(1);
}