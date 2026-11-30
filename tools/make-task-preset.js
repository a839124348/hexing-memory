#!/usr/bin/env node
/**
 * make-task-preset.js — 从当前 DSH standard preset 生成 task preset
 *
 * 用法：
 *   node tools/make-task-preset.js                 # 只生成 dsh-plugin/task-preset.yml
 *   node tools/make-task-preset.js --print         # 打到 stdout
 *   node tools/make-task-preset.js --apply         # 备份后写入 web profile 的 cordis.patch.yml
 *   node tools/make-task-preset.js --apply --profile web
 *
 * 为什么复制 standard：DSH 的 agent preset 是显式插件列表，没有继承。
 * DSH 升级后重跑一次即可同步工具列表。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dsh-plugin', 'task-preset.yml');

function arg(name, def = '') {
  const i = process.argv.indexOf(name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : def;
}

function has(name) {
  return process.argv.includes(name);
}

const profile = arg('--profile', 'web');

function dumpConfig() {
  return execSync('dsh --profile ' + profile + ' --dump-config', {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function extractStandard(text) {
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('- id: preset-standard'));
  if (start < 0) throw new Error('找不到 preset-standard');
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^- id: /.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}

function taskPersona() {
  return [
    '你是任务模式助手。用户给你一句话目标时，先做多角度分析，给出可行性最高的方案；',
    '方案里列出功能 A/B/C 和每个功能的完成标准。用户确认一次后，调用 task action=init 建立功能账本，',
    '然后连续推进，不要每做一步就问用户是否继续。',
    '',
    '工作方式：',
    '1. 当前功能内部怎么拆（A1/A2/A3）用 task action=plan 记录，它只是临时计划，不进项目档案。',
    '2. 每完成一个功能，调用 task action=complete_feature，写 summary、evidence、checks；工具会自动开始下一个功能。',
    '3. 用户中途插入新要求，调用 task action=add_feature，不要重开项目。',
    '4. 只有真实阻塞、不可逆操作或重大歧义才允许问用户；不要用“下一步…”代替现在执行。',
    '5. 不要直接编辑 project.md；所有账本变更走 task 工具。',
    '6. 方案确认前不要建账本；确认后不要再反复确认。',
  ].join('\n');
}

function transform(block) {
  let out = block
    .replace('- id: preset-standard', '- id: preset-task')
    .replace('    id: standard\n', '    id: task\n')
    .replace('    order: 1\n', '    name: 任务\n    description: 功能账本 + 长任务推进；先方案，确认后连续执行。\n    order: 0\n');

  // persona 换成任务模式
  out = out.replace(
    /      - id: persona\n        name: '@deepseek-ai\/dsh-persona'\n        config:\n          prefix: .*\n/,
    '      - id: persona\n        name: \'@deepseek-ai/dsh-persona\'\n        config:\n          prefix: |\n'
      + taskPersona().split('\n').map((l) => '            ' + l).join('\n') + '\n',
  );

  // 任务模式由 task 插件自己创建/完成 goal，去掉模型侧 goal 工具，避免两套入口
  out = out.replace(/\n      - id: command-goal\n        name: '@deepseek-ai\/dsh-command-goal'\n/g, '\n');
  out = out.replace(/\n      - id: tool-goal\n        name: '@deepseek-ai\/dsh-tool-goal'\n/g, '\n');

  // 任务模式用 task action=plan 记临时计划；去掉 todo 工具，避免两套计划。
  out = out.replace(/\n      - id: tool-todo\n        name: '@deepseek-ai\/dsh-tool-todo'\n        config:\n          allowParallelInProgress: true\n/g, '\n');

  // 任务插件由核星 host 插件提供（task-mode.js），通过 preset id 判断是否生效；
// 这里不需要把 task-mode 再挂进 preset，避免 preset 子插件解析不到 DSH 包。
return out;
}

function render() {
  const config = dumpConfig();
  const block = transform(extractStandard(config));
  return [
    '# 任务模式 preset（由 tools/make-task-preset.js 生成）',
    '# 来源：当前 dsh --profile ' + profile + ' 的 preset-standard；DSH 升级后重跑生成。',
    '# 安装：node tools/make-task-preset.js --apply，然后重启 DSH。',
    '',
    block,
    '',
  ].join('\n');
}

function patchFile() {
  return path.join(os.homedir(), '.dsh', 'profiles', profile, 'cordis.patch.yml');
}

function apply(text) {
  const file = patchFile();
  if (!fs.existsSync(file)) throw new Error('找不到 profile patch：' + file);
  let current = fs.readFileSync(file, 'utf8');
  const start = current.indexOf('- id: preset-task');
  if (start >= 0) {
    const lineStart = current.lastIndexOf('\n', start) + 1;
    const insertStart = current.lastIndexOf('\n- insert:', lineStart);
    let removeStart = lineStart;
    if (insertStart >= 0) {
      const between = current.slice(insertStart, lineStart);
      const meaningful = between.split(/\r?\n/).filter((l) => l.trim());
      // 只有 “- insert:” 这一行时，才认为这是包着 preset-task 的外层；
      // 否则可能误删别的 insert 组。
      if (meaningful.length === 1 && meaningful[0].trim() === '- insert:') {
        removeStart = insertStart + 1;
      }
    }
    const rest = current.slice(removeStart);
    const next = rest.slice(1).search(/\n- /);
    const end = next >= 0 ? removeStart + 1 + next : current.length;
    current = current.slice(0, removeStart) + current.slice(end);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.writeFileSync(file + '.bak-task-' + stamp, fs.readFileSync(file));
  const block = text.replace(/^#.*$/gm, '').trim();
  const indented = block.split('\n').map((l) => (l ? '    ' + l : l)).join('\n');
  const wrapped = '- insert:\n' + indented;
  const nextText = current.replace(/\s+$/, '') + '\n\n# ── 任务模式 preset（make-task-preset.js 自动生成）──\n' + wrapped + '\n';
  fs.writeFileSync(file, nextText, 'utf8');
  return { file, backup: file + '.bak-task-' + stamp };
}

try {
  const text = render();
  if (has('--print')) {
    process.stdout.write(text);
  } else {
    fs.writeFileSync(OUT, text, 'utf8');
    console.log('已生成：' + OUT);
  }
  if (has('--apply')) {
    const r = apply(text);
    console.log('已写入：' + r.file);
    console.log('备份：' + r.backup);
    console.log('重启 DSH 后，会话模式里应出现「任务」。');
  }
} catch (e) {
  console.error('失败：' + (e && e.message ? e.message : e));
  process.exit(1);
}