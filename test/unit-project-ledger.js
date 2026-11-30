/**
 * unit-project-ledger.js — 项目档案功能账本测试（任务模式 P0）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const p = require('../src/project-ledger');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-ledger-'));
const DIR = path.join(TMP, 'proj');
const FILE = path.join(DIR, 'project.md');
let pass = 0;
const fails = [];
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fails.push(name + (detail ? ' | ' + detail : '')); console.log('FAIL ' + name + (detail ? ' | ' + detail : '')); }
};
function read() { return fs.readFileSync(FILE, 'utf8'); }
function throws(name, fn, part) {
  try { fn(); check(name, false, '没有抛错'); }
  catch (e) {
    const ok = !part || String(e.message).includes(part);
    check(name, ok, String(e.message));
  }
}

try {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, '# 手写档案\n\n已有说明。\n', 'utf8');

  const init = p.initLedger(DIR, {
    projectId: 'P-1',
    title: '演示项目',
    goalTitle: '完成任务模式',
    doneWhen: ['最终可验收'],
  });
  check('init 写入最终目标', init.state.finalGoal.title === '完成任务模式');
  check('init 保留手写内容', read().includes('已有说明。'));
  check('init 写入受控块', read().includes(p.VIEW_BEGIN) && read().includes(p.STATE_BEGIN));
  check('init 没有功能', init.state.features.length === 0);
  throws('重复 init 报错', () => p.initLedger(DIR, { title: '再来一次' }), '已经有功能账本');

  const addedA = p.addFeature(DIR, { id: 'A', title: '功能 A', doneWhen: ['A 可验收'] });
  const a = addedA.features.find((f) => f.id === 'A');
  check('新增功能 A', a && a.status === 'todo');
  const addedB = p.addFeature(DIR, { title: '功能 B' });
  const b = addedB.features.find((f) => f.id === 'F-001');
  check('自动功能 id', !!b && b.title === '功能 B');
  throws('功能 id 重复报错', () => p.addFeature(DIR, { id: 'A', title: '重复' }), '已存在');
  throws('同时两个进行中报错', () => { p.startFeature(DIR, 'A'); p.startFeature(DIR, 'F-001'); }, '正在进行');

  const started = p.startFeature(DIR, 'A');
  check('开始功能 A', started.features.find((f) => f.id === 'A').status === 'doing');
  throws('未开始不能完成 B', () => p.completeFeature(DIR, 'F-001', { summary: 'B 完成', evidence: ['B 验证'] }), '先 start');
  throws('完成缺 summary 报错', () => p.completeFeature(DIR, 'A', { evidence: ['x'] }), '需要 summary');
  throws('完成缺证据报错', () => p.completeFeature(DIR, 'A', { summary: 'A 完成' }), '至少一条');
  throws('完成标准缺验收报错', () => p.completeFeature(DIR, 'A', {
    summary: 'A 完成', evidence: ['x'], checks: [],
  }), '缺少验收证据');

  p.addDecision(DIR, 'A', { d: '用项目档案做账本', why: '避免双源', rejected: ['单独任务库'] });
  p.addImplementation(DIR, 'A', { path: 'src/project-ledger.js', what: '功能账本' });
  p.addEvidence(DIR, 'A', '单元测试通过');
  p.addRawRef(DIR, 'A', 'work:P-1:turn-1');
  const doneA = p.completeFeature(DIR, 'A', {
    summary: 'A 完成',
    checks: [{ item: 'A 可验收', evidence: '测试回执 12/12' }],
  });
  const fa = doneA.features.find((f) => f.id === 'A');
  check('功能 A 完成', fa.status === 'done' && fa.summary === 'A 完成');
  check('功能卡保留决策', fa.decisions.length === 1 && fa.decisions[0].rejected[0] === '单独任务库');
  check('功能卡保留实现', fa.implementation.length === 1 && fa.implementation[0].path === 'src/project-ledger.js');
  check('功能卡保留验证', fa.evidence.length === 1 && fa.checks.length === 1);
  check('功能卡保留原文引用', fa.rawRefs.length === 1 && fa.rawRefs[0] === 'work:P-1:turn-1');
  check('A 完成但项目未完成', doneA.finalGoal.status === 'active');

  p.startFeature(DIR, 'F-001');
  const doneB = p.completeFeature(DIR, 'F-001', {
    summary: 'B 完成',
    evidence: ['B 手工验证'],
  });
  check('全部功能完成 -> 最终完成', doneB.finalGoal.status === 'done');
  const view1 = read();
  check('视图有 A 完成', view1.includes('- [x] **A 功能 A**'));
  check('视图有 B 完成', view1.includes('- [x] **F-001 功能 B**'));
  check('视图有决策', view1.includes('决策：用项目档案做账本'));
  check('视图有实现', view1.includes('实现：`src/project-ledger.js`'));
  check('视图有验收', view1.includes('验收：A 可验收 → 测试回执 12/12'));

  const reopened = p.reopenFeature(DIR, 'A', '需求返工');
  const ra = reopened.features.find((f) => f.id === 'A');
  check('reopen 后 A 待开始', ra.status === 'todo');
  check('reopen 清空验收证据', ra.checks.length === 0);
  check('reopen 后项目回到进行中', reopened.finalGoal.status === 'active');
  check('reopen 原因入历史', read().includes('重开功能：需求返工'));

  p.startFeature(DIR, 'A');
  throws('reopen 后旧验收不能复用', () => p.completeFeature(DIR, 'A', { summary: 'A v2' }), '缺少验收证据');
  const doneA2 = p.completeFeature(DIR, 'A', {
    summary: 'A v2 完成',
    checks: [{ item: 'A 可验收', evidence: '回归通过' }],
  });
  check('重开后重新完成', doneA2.features.find((f) => f.id === 'A').status === 'done');
  check('重新完成 -> 项目完成', doneA2.finalGoal.status === 'done');

  const changed = p.updateFeature(DIR, 'A', { doneWhen: ['A 新标准'] });
  const ca = changed.features.find((f) => f.id === 'A');
  check('改完成标准自动重开', ca.status === 'todo' && ca.doneWhen[0] === 'A 新标准');
  check('改完成标准清空旧验收', ca.checks.length === 0);
  check('改完成标准后项目重开', changed.finalGoal.status === 'active');
  p.startFeature(DIR, 'A');
  throws('新标准缺验收报错', () => p.completeFeature(DIR, 'A', { summary: 'A v3' }), '缺少验收证据');
  const doneA3 = p.completeFeature(DIR, 'A', {
    summary: 'A v3 完成',
    checks: [{ item: 'A 新标准', evidence: '新测试通过' }],
  });
  check('新标准验收后完成', doneA3.finalGoal.status === 'done');

  const finalUpdated = p.updateFinalGoal(DIR, { title: '新最终目标', summary: '目标描述更新' });
  check('最终目标可修改', finalUpdated.finalGoal.title === '新最终目标');
  check('最终目标版本递增', finalUpdated.finalGoal.version >= 2);

  const addedC = p.addFeature(DIR, { title: '功能 C' });
  check('新增功能让项目回到进行中', addedC.finalGoal.status === 'active');
  const abandoned = p.abandonFeature(DIR, 'F-002', '不做了');
  check('放弃功能', abandoned.features.find((f) => f.id === 'F-002').status === 'abandoned');
  check('放弃后项目完成', abandoned.finalGoal.status === 'done');
  throws('已完成功能不能放弃', () => p.abandonFeature(DIR, 'A', '反悔'), '先 reopen');

  const status = p.statusLedger(DIR);
  check('统计完成数', status.counts.done === 2 && status.counts.abandoned === 1 && status.counts.total === 3);
  check('状态可从磁盘读回', p.loadLedger(DIR).state.projectId === 'P-1');
  check('手写内容仍然保留', read().includes('已有说明。'));
  check('不创建 raw/links', !fs.existsSync(path.join(DIR, 'raw')) && !fs.existsSync(path.join(DIR, 'links')));
  check('锁文件已释放', !fs.existsSync(path.join(DIR, p.LOCK_NAME)));

  const cli = JSON.parse(execFileSync(process.execPath, [
    path.join(__dirname, '..', 'tools', 'project.js'),
    'status', '--dir', DIR, '--json',
  ], { encoding: 'utf8' }));
  check('CLI status 可用', cli.ok === true && cli.state.projectId === 'P-1');
  check('CLI 能看到功能', cli.state.features.length === 3);
} catch (e) {
  fails.push('顶层异常：' + (e && e.stack ? e.stack : e));
  console.log('FAIL 顶层异常：' + (e && e.message ? e.message : e));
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