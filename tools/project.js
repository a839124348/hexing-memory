#!/usr/bin/env node
/**
 * project.js — 项目档案功能账本 CLI（任务模式 P0）
 *
 * 用法：
 *   node tools/project.js init --dir <项目目录> --id <项目编号> --title <项目名> --goal <最终目标>
 *   node tools/project.js add --dir <项目目录> --title "功能 A" --done-when "可验收"
 *   node tools/project.js start --dir <项目目录> --id F-001
 *   node tools/project.js decision --dir <项目目录> --id F-001 --d "选了什么" --why "为什么"
 *   node tools/project.js impl --dir <项目目录> --id F-001 --path "src/a.js" --what "做了什么"
 *   node tools/project.js complete --dir <项目目录> --id F-001 --summary "完成了什么" \
 *     --evidence "测试通过" --check "可验收::测试回执"
 *   node tools/project.js reopen --dir <项目目录> --id F-001 --reason "需求变了"
 *   node tools/project.js status --dir <项目目录>
 *
 * 所有写操作只改 <项目目录>/project.md；不碰 raw/links/链网。
 */
const path = require('path');
const project = require('../src/project-ledger');

function arg(name, def = '') {
  const i = process.argv.indexOf(name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : def;
}

function all(name) {
  const out = [];
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] !== name) continue;
    const v = process.argv[i + 1];
    if (v && !v.startsWith('--')) out.push(v);
  }
  return out;
}

function has(name) {
  return process.argv.includes(name);
}

function pair(text, label) {
  const i = String(text || '').indexOf('::');
  if (i < 0) throw new Error(label + ' 需要 "左::右" 格式：' + text);
  return [String(text).slice(0, i), String(text).slice(i + 2)];
}

function requireId() {
  const id = arg('--id');
  if (!id) throw new Error('需要 --id');
  return id;
}

const dir = path.resolve(arg('--dir', process.cwd()));
const cmd = String(process.argv[2] || 'status').toLowerCase();
const json = has('--json');

function print(value, human) {
  if (json) {
    process.stdout.write(JSON.stringify(value, null, 2) + '\n');
    return;
  }
  if (human) process.stdout.write(human.replace(/\s+$/, '') + '\n');
}

function statusHuman(result) {
  const s = result.state;
  const c = result.counts;
  const lines = [];
  lines.push('项目：' + s.title + '（' + s.projectId + '）');
  lines.push('档案：' + result.file);
  lines.push('最终目标：' + s.finalGoal.title + ' [' + project.statusText(s.finalGoal.status) + ']');
  if (s.finalGoal.doneWhen.length) lines.push('完成标准：' + s.finalGoal.doneWhen.join('；'));
  lines.push('功能：' + c.done + '/' + c.total + ' 完成'
    + (c.doing ? '，' + c.doing + ' 进行中' : '')
    + (c.blocked ? '，' + c.blocked + ' 阻塞' : '')
    + (c.abandoned ? '，' + c.abandoned + ' 放弃' : ''));
  for (const f of s.features) {
    lines.push('- [' + project.checkbox(f.status) + '] ' + f.id + ' ' + f.title
      + ' — ' + project.statusText(f.status)
      + (f.status === 'blocked' && f.blockedReason ? '（' + f.blockedReason + '）' : '')
      + (f.summary && f.status === 'done' ? ' · ' + f.summary : ''));
  }
  return lines.join('\n');
}

try {
  let result;
  switch (cmd) {
    case 'init':
      result = project.initLedger(dir, {
        projectId: arg('--id'),
        title: arg('--title'),
        goalTitle: arg('--goal') || arg('--title'),
        doneWhen: all('--done-when'),
      });
      print({ ok: true, file: result.file, state: result.state }, '已建立项目档案：' + result.file);
      break;

    case 'add':
      result = project.addFeature(dir, {
        id: arg('--id'),
        title: arg('--title'),
        doneWhen: all('--done-when'),
        summary: arg('--summary'),
      });
      print(result, '已新增功能：' + arg('--title'));
      break;

    case 'update': {
      const patch = {};
      if (has('--title')) patch.title = arg('--title');
      if (has('--summary')) patch.summary = arg('--summary');
      if (has('--done-when')) patch.doneWhen = all('--done-when');
      result = project.updateFeature(dir, requireId(), patch);
      print(result, '已更新功能：' + requireId());
      break;
    }

    case 'update-final': {
      const patch = {};
      if (has('--title')) patch.title = arg('--title');
      if (has('--summary')) patch.summary = arg('--summary');
      if (has('--done-when')) patch.doneWhen = all('--done-when');
      result = project.updateFinalGoal(dir, patch);
      print(result, '已更新最终目标');
      break;
    }

    case 'start':
      result = project.startFeature(dir, requireId());
      print(result, '已开始功能：' + requireId());
      break;

    case 'block':
      result = project.blockFeature(dir, requireId(), arg('--reason'));
      print(result, '已标记阻塞：' + requireId());
      break;

    case 'unblock':
      result = project.unblockFeature(dir, requireId());
      print(result, '已解除阻塞：' + requireId());
      break;

    case 'decision':
      result = project.addDecision(dir, requireId(), {
        d: arg('--d'),
        why: arg('--why'),
        rejected: all('--rejected'),
      });
      print(result, '已记录决策：' + arg('--d'));
      break;

    case 'impl':
      result = project.addImplementation(dir, requireId(), {
        path: arg('--path'),
        what: arg('--what'),
      });
      print(result, '已记录实现：' + arg('--path'));
      break;

    case 'evidence':
      result = project.addEvidence(dir, requireId(), arg('--text'));
      print(result, '已记录验证：' + arg('--text'));
      break;

    case 'raw-ref':
      result = project.addRawRef(dir, requireId(), arg('--text'));
      print(result, '已记录原文引用：' + arg('--text'));
      break;

    case 'check':
      result = project.addCheck(dir, requireId(), {
        item: arg('--item'),
        evidence: arg('--evidence'),
      });
      print(result, '已记录验收：' + arg('--item'));
      break;

    case 'complete': {
      const checks = all('--check').map((x) => {
        const [item, evidence] = pair(x, '--check');
        return { item, evidence };
      });
      const implementation = all('--impl').map((x) => {
        const [p, what] = pair(x, '--impl');
        return { path: p, what };
      });
      result = project.completeFeature(dir, requireId(), {
        summary: arg('--summary'),
        evidence: all('--evidence'),
        checks,
        implementation,
        rawRefs: all('--raw-ref'),
      });
      print(result, '已完成功能：' + requireId() + '\n' + statusHuman(project.statusLedger(dir)));
      break;
    }

    case 'reopen':
      result = project.reopenFeature(dir, requireId(), arg('--reason'));
      print(result, '已重开功能：' + requireId());
      break;

    case 'abandon':
      result = project.abandonFeature(dir, requireId(), arg('--reason'));
      print(result, '已放弃功能：' + requireId());
      break;

    case 'status': {
      const s = project.statusLedger(dir);
      print({ ok: true, file: s.file, state: s.state, counts: s.counts }, statusHuman(s));
      break;
    }

    case 'help':
    case '--help':
    case '-h':
      print({
        ok: true,
        usage: [
          'init --dir <目录> --id <编号> --title <项目名> [--goal <最终目标>] [--done-when <标准>]...',
          'add --dir <目录> --title <功能名> [--done-when <标准>]...',
          'start --dir <目录> --id <功能ID>',
          'decision --dir <目录> --id <功能ID> --d <选择> --why <原因> [--rejected <否掉>]...',
          'impl --dir <目录> --id <功能ID> --path <路径> [--what <说明>]',
          'evidence --dir <目录> --id <功能ID> --text <证据>',
          'check --dir <目录> --id <功能ID> --item <完成标准> --evidence <证据>',
          'complete --dir <目录> --id <功能ID> --summary <总结> [--evidence <证据>]... [--check <标准::证据>]... [--impl <路径::说明>]...',
          'reopen --dir <目录> --id <功能ID> --reason <原因>',
          'abandon --dir <目录> --id <功能ID> --reason <原因>',
          'block / unblock --dir <目录> --id <功能ID> [--reason <原因>]',
          'status --dir <目录> [--json]',
        ],
      }, [
        '项目档案功能账本（只改 project.md）',
        '',
        '常用：',
        '  node tools/project.js init --dir ./my-project --id P-1 --title "演示" --goal "把功能做完"',
        '  node tools/project.js add --dir ./my-project --title "功能 A" --done-when "可验收"',
        '  node tools/project.js start --dir ./my-project --id F-001',
        '  node tools/project.js complete --dir ./my-project --id F-001 --summary "A 完成" --check "可验收::测试通过"',
        '  node tools/project.js status --dir ./my-project',
      ].join('\n'));
      break;

    default:
      throw new Error('未知命令：' + cmd + '（用 help 查看）');
  }
} catch (e) {
  if (json) {
    process.stdout.write(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }, null, 2) + '\n');
  } else {
    process.stderr.write('失败：' + (e && e.message ? e.message : String(e)) + '\n');
  }
  process.exit(1);
}