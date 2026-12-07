/**
 * unit-chain.js — 链网存储层测试
 *
 * 覆盖：核星根节点、父子结构、头部、节点追加、状态节点 superseded、健康检查
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ChainStore } = require('../src/chain');

const TMP = path.join(os.tmpdir(), 'chain-test-' + Date.now());
fs.mkdirSync(TMP, { recursive: true });

let pass = 0;
const fails = [];
const check = (n, c, d) => {
  if (c) { pass++; console.log('PASS ' + n); }
  else { fails.push(n + (d ? ' | ' + d : '')); console.log('FAIL ' + n + (d ? ' | ' + d : '')); }
};

const cs = new ChainStore(TMP);

// 0. 只读 ChainStore：能读、不建锁、不写
{
  const ro = new ChainStore(TMP, { readOnly: true });
  check('readOnly 可读链列表', ro.list().length > 0);
  check('readOnly 不创建写锁', !fs.existsSync(path.join(TMP, '.write.lock')));
  let roErr = null;
  try { ro.create('只读测试', '核星', ''); } catch (e) { roErr = e; }
  check('readOnly 拒绝写链', !!roErr && roErr.code === 'CHAIN_READ_ONLY', String(roErr && roErr.code));
}

// 1. 核星自动创建
{
  const root = cs.get('核星');
  check('核星自动创建', !!root && root.parent === null);
  check('核星有头部说明', !!root && root.header.length > 0);
}

// 2. 建父节点 + 子链
{
  const r1 = cs.create('身份', '核星', '关于人的一切');
  check('建父节点「身份」', r1.ok && r1.chain.parent === '核星');

  const r2 = cs.create('身份链', '身份', '用户：喜欢西瓜；做三进制。时助手：本名时助手。');
  check('建子链「身份链」', r2.ok && r2.chain.parent === '身份');
  check('身份链头部写入', r2.chain.header.includes('西瓜'));
}

// 3. 建项目父节点和项目链
{
  cs.create('项目', '核星', '所有项目');
  cs.create('项目链-开源记忆系统', '项目', '做一套能跨平台用的记忆系统');
  const list = cs.list('项目');
  check('项目下有一条子链', list.length === 1 && list[0].name === '项目链-开源记忆系统');
}

// 4. 追加节点
{
  const r = cs.append('身份链', { t: '2026-11-07 02:54', who: '我们', type: 'event', text: '给助手起了本名时助手，平时叫助手' });
  check('追加节点成功', r.ok && r.added === 1 && r.total === 1);
  check('节点带 who 字段', cs.get('身份链').nodes[0].who === '我们');
}

// 5. 批量追加（数组）
{
  const r = cs.append('身份链', [
    { t: '2026-11-07 03:00', who: '你', type: 'state', text: '喜欢吃西瓜' },
    { t: '2026-11-07 03:01', who: '我', type: 'event', text: '说会记住他爱吃西瓜' },
  ]);
  check('批量追加 2 个', r.ok && r.added === 2 && r.total === 3);
}

// 6. 状态节点被推翻
{
  cs.append('身份链', { t: '2026-11-08 10:00', who: '你', type: 'state', text: '不喜欢西瓜了，喜欢桃子', supersedes: '西瓜' });
  const nodes = cs.get('身份链').nodes;
  const old = nodes.find((n) => n.text.includes('喜欢吃西瓜'));
  const cur = nodes.find((n) => n.text.includes('喜欢桃子'));
  check('旧状态被标 superseded', old.superseded === true);
  check('新状态未被标', cur.superseded === false);
  check('旧状态仍保留（不删除）', !!old);
}

// 7. 节点 ≥5 时提示建头部
{
  const r = cs.create('测试链', '身份', '');
  for (let i = 0; i < 5; i++) cs.append('测试链', { t: '2026-11-07 0' + i + ':00', type: 'event', text: '第 ' + i + ' 条' });
  const after = cs.append('测试链', { t: '2026-11-07 09:00', type: 'event', text: '第六条' });
  check('节点 ≥5 提示 needHeader', after.needHeader === true);
}

// 7b. 纠正错节点：move 到目标链（副本 + 备份，不丢原文）
{
  cs.create('学习链-纠错测试', '学习');
  cs.create('日常纠错目标', '核星');
  cs.append('学习链-纠错测试', [
    { t: '2026-11-16 10:00', type: 'event', text: '结论一' },
    { t: '2026-11-16 10:01', type: 'event', text: '卡在哪' },
    { t: '2026-11-16 10:02', type: 'event', text: '结论三' },
  ]);
  const r = cs.move('学习链-纠错测试', [1], '日常纠错目标', { reason: '教学过程，不是学习结论' });
  check('move 成功', r.ok === true && r.moved === 1, JSON.stringify(r));
  check('move 源链减少', cs.get('学习链-纠错测试').nodes.length === 2);
  check('move 剩余顺序正确', cs.get('学习链-纠错测试').nodes.map((n) => n.text).join('|') === '结论一|结论三');
  const moved = cs.get('日常纠错目标').nodes[0];
  check('move 目标有副本', !!moved && moved.text === '卡在哪');
  check('move 副本带来源', moved && moved.movedFrom === '学习链-纠错测试' && moved.movedReason.includes('教学过程'));
  check('move 有备份', !!r.backupFrom && fs.existsSync(r.backupFrom));
  check('move 备份在 _backup', String(r.backupFrom).includes('_backup') && String(r.backupFrom).includes('links'));
  check('move 同链被拒绝', cs.move('学习链-纠错测试', [0], '学习链-纠错测试').ok === false);
  check('move 空下标被拒绝', cs.move('学习链-纠错测试', [], '日常纠错目标').ok === false);
}

// 7c. 去重：完全相同的节点只留一条，改前备份
{
  cs.create('去重测试', '核星');
  cs.append('去重测试', [
    { t: '2026-11-16 11:00', type: 'event', text: '重复节点' },
    { t: '2026-11-16 11:00', type: 'event', text: '重复节点' },
    { t: '2026-11-16 11:01', type: 'event', text: '另一个节点' },
  ]);
  const r = cs.dedupe('去重测试');
  check('dedupe 去掉 1 条', r.ok === true && r.removed === 1, JSON.stringify(r));
  check('dedupe 保留唯一节点', cs.get('去重测试').nodes.length === 2);
  check('dedupe 有备份', r.detail[0] && fs.existsSync(path.join(TMP, '_backup', 'links')));
  check('dedupe 不存在的链报错', cs.dedupe('不存在的链').ok === false);
}

// 7d. drop：只删空的叶子非根链，删前备份
{
  cs.create('空测试链', '核星');
  const r = cs.drop('空测试链');
  check('drop 空叶子链成功', r.ok === true && !fs.existsSync(path.join(TMP, 'links', '空测试链.json')), JSON.stringify(r));
  check('drop 有备份', !!r.backup && fs.existsSync(r.backup));
  check('drop 默认根拒绝', cs.drop('学习').ok === false);
  cs.create('有节点链', '核星');
  cs.append('有节点链', { t: '2026-11-16 12:00', type: 'event', text: 'x' });
  check('drop 有节点拒绝', cs.drop('有节点链').ok === false);
  cs.create('父测试链', '核星');
  cs.create('子测试链', '父测试链');
  check('drop 有子链拒绝', cs.drop('父测试链').ok === false);
}

// 8. 树结构
{
  const t = cs.tree();
  check('树根是核星', t.根 && t.根.name === '核星');
  const names = t.树.map((x) => x.name);
  check('一级有身份和项目', names.includes('身份') && names.includes('项目'));
  const identity = t.树.find((x) => x.name === '身份');
  check('身份下有子链', identity && identity.children.some((c) => c.name === '身份链'));
}

// 9. 父节点不存在时自动创建（而不是产生孤儿链）
{
  cs.create('子链', '自动建的父');
  check('父节点自动创建', fs.existsSync(path.join(TMP, 'links', '自动建的父.json')));
  const a = cs.audit();
  check('没有孤儿链', a.孤儿链.length === 0, JSON.stringify(a.孤儿链));
  check('链总数正确', a.总数 >= 6, String(a.总数));
}

// 9b. 真孤儿（手写一个父不存在的文件）能被检出
{
  const bad = path.join(TMP, 'links', '真孤儿.json');
  fs.writeFileSync(bad, JSON.stringify({ name: '真孤儿', parent: '这个父不存在', header: '', nodes: [] }), 'utf8');
  const a = cs.audit();
  check('检出真孤儿', a.孤儿链.includes('真孤儿'), JSON.stringify(a.孤儿链));
  fs.unlinkSync(bad);
}

// 10. 不存在的链追加
{
  const r = cs.append('不存在', { text: 'x' });
  check('不存在的链拒绝追加', r.ok === false && /不存在/.test(r.error));
}

// 11. 路径穿越防护
{
  const r = cs.create('../../evil');
  const file = path.join(TMP, 'links', '..json');
  check('链名做了安全处理', !fs.existsSync(path.join(TMP, '..', 'evil.json')));
}

// 12. 空文本节点被忽略
{
  const r = cs.append('身份链', { t: '2026-11-07 10:00', text: '   ' });
  check('空文本不写入', r.added === 0);
}

// 13. 父链校验（工具 append 的护栏）
{
  check('父链=核星 → 第 1 层', cs.checkParent('核星').ok && cs.checkParent('核星').depth === 1);
  check('父链=已有根 → 第 2 层', cs.checkParent('身份').ok && cs.checkParent('身份').depth === 2);
  check('父链=已有子链 → 第 3 层', cs.checkParent('身份链').ok && cs.checkParent('身份链').depth === 3);
  const bad = cs.checkParent('不存在的父链');
  check('不存在的父链被拒绝', bad.ok === false && /父链不存在/.test(bad.error), JSON.stringify(bad));

  cs.create('层级A', '核星', '');
  cs.create('层级B', '层级A', '');
  cs.create('层级C', '层级B', '');
  cs.create('层级D', '层级C', '');
  check('第 4 层还能挂', cs.checkParent('层级C').ok && cs.checkParent('层级C').depth === 4);
  const deep = cs.checkParent('层级D');
  check('超过 4 层被拒绝', deep.ok === false && /超过/.test(deep.error), JSON.stringify(deep));
}

// 14. append 保留 refs（原文来源）
{
  cs.create('来源测试', '核星');
  const r = cs.append('来源测试', { t: '2026-11-25 09:00', type: 'event', text: '带来源的节点', refs: ['raw-1', 'raw-2', 'raw-1'] });
  const n = cs.get('来源测试').nodes[0];
  check('append 保留 refs', r.ok && JSON.stringify(n.refs) === JSON.stringify(['raw-1', 'raw-2']), JSON.stringify(n.refs));
  const r2 = cs.append('来源测试', { t: '2026-11-25 09:01', type: 'event', text: 'rawIds 也认', rawIds: ['raw-3'], projectDir: 'D:/项目/示例' });
  check('append 兼容 rawIds', JSON.stringify(cs.get('来源测试').nodes[1].refs) === JSON.stringify(['raw-3']));
  check('append 保留 projectDir', cs.get('来源测试').nodes[1].projectDir === 'D:/项目/示例');
  check('空 refs 不写字段', cs.append('来源测试', { text: '无来源' }).ok && !('refs' in cs.get('来源测试').nodes[2]));

  // 一次段压缩可能带 100+ 条原始 turn；上限要够，超限要留总数。
  const many = Array.from({ length: 104 }, (_, i) => 't-' + i);
  cs.append('来源测试', { t: '2026-11-25 09:02', type: 'event', text: '段压缩原文链接', refs: many });
  const n104 = cs.get('来源测试').nodes[3];
  check('104 条 refs 不截断', n104.refs.length === 104 && !n104.refsTruncated, String(n104.refs.length));

  const huge = Array.from({ length: 250 }, (_, i) => 'h-' + i);
  cs.append('来源测试', { t: '2026-11-25 09:03', type: 'event', text: '超长原文链接', refs: huge });
  const n250 = cs.get('来源测试').nodes[4];
  check('超限 refs 截到 200 并记总数', n250.refs.length === 200 && n250.refsTotal === 250 && n250.refsTruncated === true, JSON.stringify({ refs: n250.refs.length, total: n250.refsTotal }));
}

// 15. upsertDay：日常/项目链同一天只留一条，合并文本和来源
{
  cs.create('日常', '核星');
  const r1 = cs.upsertDay('日常', { t: '2026-11-25 09:00', type: 'event', text: '上午写代码', refs: ['raw-a'] });
  check('upsertDay 首条新增', r1.ok && r1.merged === false && cs.get('日常').nodes.length === 1, JSON.stringify(r1));

  const r2 = cs.upsertDay('日常', { t: '2026-11-25 15:00', type: 'event', text: '下午调索引', refs: ['raw-b'] });
  const dayNodes = cs.get('日常').nodes;
  check('upsertDay 同日合并不新增', r2.ok && r2.merged === true && dayNodes.length === 1, JSON.stringify(r2));
  check('合并文本含两条', dayNodes[0].text.includes('上午写代码') && dayNodes[0].text.includes('下午调索引'));
  check('合并保留两边来源', JSON.stringify(dayNodes[0].refs) === JSON.stringify(['raw-a', 'raw-b']), JSON.stringify(dayNodes[0].refs));
  check('mergeCount 递增', dayNodes[0].mergeCount === 2, String(dayNodes[0].mergeCount));
  check('合并前有备份', !!r2.backup && fs.existsSync(r2.backup));

  const r3 = cs.upsertDay('日常', { t: '2026-11-25 16:00', type: 'event', text: '下午调索引', refs: ['raw-c'] });
  const after3 = cs.get('日常').nodes[0];
  check('重复要点不加文本', r3.ok && r3.skipped === true && after3.text.split('下午调索引').length === 2, JSON.stringify(r3));
  check('重复要点仍补来源', after3.refs.includes('raw-c'));

  const r4 = cs.upsertDay('日常', { t: '2026-11-26 09:00', type: 'event', text: '第二天' });
  check('不同天各一条', r4.ok && r4.merged === false && cs.get('日常').nodes.length === 2);
  check('不存在的链拒绝 upsertDay', cs.upsertDay('不存在的链', { text: 'x' }).ok === false);
  check('空文本拒绝 upsertDay', cs.upsertDay('日常', { text: '  ' }).ok === false);
}

// 15b. 项目链单日文本上限：默认拒绝，显式 allowOversize 才放行
{
  cs.create('项目链-单日上限测试', '项目');
  const first = cs.upsertDay('项目链-单日上限测试', {
    t: '2026-12-01 09:00', type: 'event', text: '甲'.repeat(3900),
  });
  check('超长首条可写入', first.ok && first.oversize === false, JSON.stringify(first));

  const second = cs.upsertDay('项目链-单日上限测试', {
    t: '2026-12-01 10:00', type: 'event', text: '乙'.repeat(300),
  });
  check('超过单日上限拒绝拼接', second.ok === false && second.code === 'day_text_overflow' && second.projectedChars > 4000, JSON.stringify(second));
  check('拒绝后节点文本不变', cs.get('项目链-单日上限测试').nodes.length === 1 && cs.get('项目链-单日上限测试').nodes[0].text.length === 3900);

  const forced = cs.upsertDay('项目链-单日上限测试', {
    t: '2026-12-01 11:00', type: 'event', text: '丙'.repeat(300),
  }, { allowOversize: true });
  const longNode = cs.get('项目链-单日上限测试').nodes[0];
  check('显式放行后合并并标 oversize', forced.ok && longNode.oversize === true && longNode.oversizeChars === longNode.text.length, JSON.stringify(forced));
}

// 15c. 日常摘要硬上限 300 字：超限拒绝；setDaySummary 可替换正文
{
  cs.create('日常-摘要测试', '核星');
  const first = cs.upsertDay('日常-摘要测试', {
    t: '2026-12-02 09:00', type: 'event', text: '甲'.repeat(250),
  });
  check('日常 250 字可写入', first.ok && first.maxDayText === 300, JSON.stringify(first));

  const second = cs.upsertDay('日常-摘要测试', {
    t: '2026-12-02 10:00', type: 'event', text: '乙'.repeat(100),
  });
  check('日常超过 300 字拒绝拼接', second.ok === false && second.code === 'day_text_overflow' && second.maxDayText === 300, JSON.stringify(second));
  cs.append('日常-摘要测试', { t: '2026-12-02 10:00', type: 'event', text: '乙'.repeat(100) });

  const summary = '摘要'.repeat(60);
  const replaced = cs.setDaySummary('日常-摘要测试', '2026-12-02', summary);
  const all = cs.get('日常-摘要测试').nodes;
  const active = all.filter((n) => !n.superseded);
  const node = active[0];
  check('setDaySummary 替换为摘要', replaced.ok && replaced.changed === true && node.text === summary && node.summary === true, JSON.stringify(replaced));
  check('setDaySummary 多条时只留一条 active', active.length === 1 && all.length === 2 && replaced.superseded === 1, JSON.stringify(replaced));

  const tooLong = cs.setDaySummary('日常-摘要测试', '2026-12-02', '长'.repeat(301));
  check('摘要超过 300 字拒绝', tooLong.ok === false && tooLong.code === 'day_text_overflow', JSON.stringify(tooLong));
}

// 15d. setNodeType：只改 state/event，不改正文/时间
{
  cs.create('关系', '核星', '');
  cs.create('关系链-类型测试', '关系', '');
  cs.append('关系链-类型测试', { t: '2026-12-01 09:00', who: '你', type: 'state', text: '关系状态原文', refs: ['raw-a'] });
  cs.append('关系链-类型测试', { t: '2026-12-01 10:00', who: '我们', type: 'event', text: '关系事件原文' });
  cs.setHeader('关系链-类型测试', '关系链类型测试头部', { by: 'llm' });
  const before = cs.get('关系链-类型测试').nodes[0];
  const changed = cs.setNodeType('关系链-类型测试', [0], 'event');
  const after = cs.get('关系链-类型测试').nodes[0];
  check('setNodeType 改 state → event', changed.ok && changed.changed === 1 && after.type === 'event', JSON.stringify(changed));
  check('setNodeType 不改正文/时间/who/refs', after.text === before.text && after.t === before.t && after.who === before.who && JSON.stringify(after.refs) === JSON.stringify(before.refs), JSON.stringify(after));
  check('setNodeType 写前备份', !!changed.backup && fs.existsSync(changed.backup));
  check('setNodeType 标链头待刷新', changed.headerDirty === true || changed.needRefresh === true, JSON.stringify(changed));
  const badType = cs.setNodeType('关系链-类型测试', [1], 'unknown');
  check('setNodeType 拒绝非法类型', badType.ok === false, JSON.stringify(badType));
}

// 16. mergeDays：修复已经写碎的项目链，同一天只留一条
{
  cs.create('项目链-合并测试', '项目');
  cs.append('项目链-合并测试', { t: '2026-11-25 09:00', type: 'event', text: '目标一', refs: ['raw-a'], projectDir: 'D:/项目/示例' });
  cs.append('项目链-合并测试', { t: '2026-11-25 11:00', type: 'event', text: '目标二', refs: ['raw-b'] });
  cs.append('项目链-合并测试', { t: '2026-11-26 09:00', type: 'event', text: '第二天目标' });

  const before = cs.get('项目链-合并测试').nodes.length;
  const dry = cs.mergeDays('项目链-合并测试');
  check('mergeDays 默认 dryRun 不改链', dry.ok && dry.dryRun === true && dry.changed === false && cs.get('项目链-合并测试').nodes.length === before, JSON.stringify(dry));
  check('mergeDays 计划按天合并', dry.before === 3 && dry.after === 2 && dry.days === 1, JSON.stringify({ before: dry.before, after: dry.after }));

  const r = cs.mergeDays('项目链-合并测试', { dryRun: false });
  const nodes = cs.get('项目链-合并测试').nodes;
  check('mergeDays 执行后节点减为 2', r.ok && r.changed === true && nodes.length === 2, JSON.stringify(r));
  check('mergeDays 有备份', !!r.backup && fs.existsSync(r.backup));
  check('同一天文本合并', nodes[0].text.includes('目标一') && nodes[0].text.includes('目标二') && !nodes[0].text.includes('第二天目标'));
  check('跨天保留', nodes[1].text.includes('第二天目标'));
  check('refs 并集', JSON.stringify(nodes[0].refs) === JSON.stringify(['raw-a', 'raw-b']), JSON.stringify(nodes[0].refs));
  check('projectDir 保留', nodes[0].projectDir === 'D:/项目/示例', String(nodes[0].projectDir));
  check('mergeCount 记录合并数量', nodes[0].mergeCount === 2, String(nodes[0].mergeCount));
  check('mergeDays 不存在链拒绝', cs.mergeDays('不存在的项目链').ok === false);
}

// 16b. mergeDays 单日文本上限：dry-run 报 maxTextLen，执行默认拒绝
{
  cs.create('项目链-长度测试', '项目');
  cs.append('项目链-长度测试', { t: '2026-12-01 09:00', type: 'event', text: '甲'.repeat(2500) });
  cs.append('项目链-长度测试', { t: '2026-12-01 10:00', type: 'event', text: '乙'.repeat(2500) });

  const dry = cs.mergeDays('项目链-长度测试', { maxDayText: 4000 });
  check('merge dry-run 报 maxTextLen', dry.ok && dry.dryRun === true && dry.maxTextLen > 4000, JSON.stringify(dry));
  check('merge dry-run 报 overLimitDays', dry.overLimitDays === 1, JSON.stringify(dry));

  const rejected = cs.mergeDays('项目链-长度测试', { dryRun: false, maxDayText: 4000 });
  check('merge 执行超限拒绝', rejected.ok === false && rejected.code === 'day_text_overflow', JSON.stringify(rejected));
  check('拒绝后不合并', cs.get('项目链-长度测试').nodes.length === 2);

  const forced = cs.mergeDays('项目链-长度测试', { dryRun: false, maxDayText: 4000, allowOversize: true });
  const node = cs.get('项目链-长度测试').nodes[0];
  check('显式放行后合并并标 oversize', forced.ok && forced.changed === true && node.oversize === true && node.oversizeChars === node.text.length, JSON.stringify(forced));
}

// 17. groupChildren：同项目学习链收进一个父链（只改 parent，节点不动）
{
  cs.create('学习', '核星', '学过的东西');
  cs.create('学习链-GRP-菜谱', '学习', '菜谱');
  cs.create('学习链-GRP-农场', '学习', '农场');
  cs.append('学习链-GRP-菜谱', { t: '2026-11-20 10:00', type: 'event', text: '菜谱结论' });
  cs.append('学习链-GRP-农场', { t: '2026-11-20 11:00', type: 'event', text: '农场结论' });
  const dry = cs.groupChildren('学习链-GRP', '学习', '学习链-GRP', { dryRun: true });
  check('group 默认 dry-run 不出链', dry.ok && dry.dryRun === true && dry.count === 2 && !cs.get('学习链-GRP'), JSON.stringify(dry));
  check('group 计划统计节点', dry.nodes === 2, String(dry.nodes));
  const r = cs.groupChildren('学习链-GRP', '学习', '学习链-GRP', { dryRun: false, header: 'GRP 学习索引' });
  check('group 执行成功', r.ok && r.changed === 2, JSON.stringify(r));
  check('父链已建且带头', cs.get('学习链-GRP')?.header === 'GRP 学习索引');
  check('子链 parent 改为父链', cs.get('学习链-GRP-菜谱')?.parent === '学习链-GRP' && cs.get('学习链-GRP-农场')?.parent === '学习链-GRP');
  check('子链节点没丢', cs.get('学习链-GRP-菜谱')?.nodes.length === 1 && cs.get('学习链-GRP-农场')?.nodes.length === 1);
  check('group 有备份', r.backups.length === 2 && r.backups.every((f) => fs.existsSync(f)), JSON.stringify(r.backups));
  check('group 不重复执行', cs.groupChildren('学习链-GRP', '学习', '学习链-GRP', { dryRun: true }).count === 0);
  const tree = cs.tree();
  const learn = (tree.树 || []).find((x) => x.name === '学习');
  const grp = (learn?.children || []).find((x) => x.name === '学习链-GRP');
  check('tree 父链 totalNodes 聚合子链', grp?.totalNodes === 2, JSON.stringify({ group: grp?.totalNodes, learn: learn?.totalNodes }));
}

console.log('');
console.log('结果：' + pass + '/' + (pass + fails.length) + ' 通过');
fs.rmSync(TMP, { recursive: true, force: true });
if (fails.length) { console.log('失败：'); fails.forEach((f) => console.log('  ' + f)); process.exit(1); }
