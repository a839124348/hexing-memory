/**
 * unit-task-core.js — 任务模式核心测试（P1/P2）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../src/task-core');
const ledger = require('../src/project-ledger');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-task-'));
const DIR = path.join(TMP, 'proj');
const DATA = path.join(TMP, 'data');
let pass = 0;
const fails = [];
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fails.push(name + (detail ? ' | ' + detail : '')); console.log('FAIL ' + name + (detail ? ' | ' + detail : '')); }
};

try {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'project.md'), '# 手写档案\n\n已有说明。\n', 'utf8');

  const init = core.initTask(DIR, {
    projectId: 'P-1',
    title: '输入法',
    goal: '做一个可用的输入法',
    doneWhen: ['能安装', '能打字'],
    features: [
      { title: '候选词', doneWhen: ['候选词能显示'] },
      { title: '词库', doneWhen: ['能导入词库'] },
      { title: '设置页' },
    ],
  });
  check('初始化建立功能账本', init.created === true);
  check('初始化保留手写内容', fs.readFileSync(path.join(DIR, 'project.md'), 'utf8').includes('已有说明。'));
  check('初始化后自动开始第一个功能', init.status.current && init.status.current.id === 'F-001');
  check('初始化功能数', init.status.counts.total === 3, JSON.stringify(init.status.counts));
  check('初始化进度为 0/3', init.status.counts.done === 0);

  const checked = core.markCheck(DIR, 'F-001', '候选词能显示', '截图 + 手工验证');
  check('记录验收后 readyToComplete', checked.status.readyToComplete === true);
  check('验收证据保留', checked.status.current.checks.length === 1);

  const done1 = core.completeFeature(DIR, 'F-001', { summary: '候选词完成' });
  check('完成 F-001', done1.status.counts.done === 1);
  check('完成后自动开始下一个', done1.status.current && done1.status.current.id === 'F-002');
  check('完成一个后未全部完成', done1.status.allDone === false);

  const added = core.addFeature(DIR, { title: '皮肤', doneWhen: ['能换肤'] });
  check('执行中可插入新功能', added.status.counts.total === 4);
  check('插入新功能不打断当前功能', added.status.current.id === 'F-002');

  core.markCheck(DIR, 'F-002', '能导入词库', '导入测试');
  core.completeFeature(DIR, 'F-002', { summary: '词库完成' });
  core.completeFeature(DIR, 'F-003', { summary: '设置页完成', evidence: ['页面截图'] });
  core.markCheck(DIR, 'F-004', '能换肤', '换肤截图');
  const allel = core.completeFeature(DIR, 'F-004', { summary: '皮肤完成' });
  check('全部功能完成', allel.status.allDone === true);
  check('最终目标自动完成', allel.status.finalGoal.status === 'done');

  const re = core.reopenFeature(DIR, 'F-001', '候选词要重做');
  check('reopen 后不是全部完成', re.status.allDone === false);
  check('reopen 后自动开始该功能', re.status.current && re.status.current.id === 'F-001');
  check('reopen 后最终目标回到进行中', re.status.finalGoal.status === 'active');

  const plan = core.normalizePlan([
    { title: '拆需求', status: 'done' },
    { title: '写代码', status: 'doing' },
    { title: '测试', status: 'bogus' },
  ]);
  check('计划状态规范化', plan[1].status === 'doing' && plan[2].status === 'todo');
  check('下一步取 doing', core.nextStep(plan).title === '写代码');

  const snap = core.snapshotOf(re.status);
  check('快照有进度', snap.counts.total === 4 && snap.counts.done === 3);
  check('快照功能是数组', Array.isArray(snap.features) && snap.features.length === 4);
  check('快照有当前功能', snap.currentId === 'F-001');
  check('快照不含决策正文', !JSON.stringify(snap).includes('候选词要重做'));

  const pub1 = core.publish(DATA, snap);
  check('发布任务进度', fs.existsSync(pub1.file));
  const idx1 = JSON.parse(fs.readFileSync(pub1.file, 'utf8'));
  check('注册表 active 指向当前项目', idx1.active === DIR);
  check('注册表有项目', idx1.projects.length === 1 && idx1.projects[0].title === '输入法');

  const DIR2 = path.join(TMP, 'proj2');
  const init2 = core.initTask(DIR2, {
    title: '另一个任务',
    goal: '做第二个任务',
    features: [{ title: '功能一' }],
  });
  const pub2 = core.publish(DATA, core.snapshotOf(init2.status));
  const idx2 = JSON.parse(fs.readFileSync(pub2.file, 'utf8'));
  check('第二个项目也进注册表', idx2.projects.length === 2);
  check('注册表只保留最新 20 个', idx2.projects.length <= 20);

  // 已有 project.md 但没有账本：initTask 补账本，不覆盖原文
  const DIR3 = path.join(TMP, 'proj3');
  fs.mkdirSync(DIR3, { recursive: true });
  fs.writeFileSync(path.join(DIR3, 'project.md'), '# 旧档案\n\n旧内容。\n', 'utf8');
  const init3 = core.initTask(DIR3, { title: '补账本', features: [{ title: 'A' }] });
  const md3 = fs.readFileSync(path.join(DIR3, 'project.md'), 'utf8');
  check('无账本的 project.md 可补账本', init3.created === true && md3.includes('旧内容。') && md3.includes(ledger.STATE_BEGIN));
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