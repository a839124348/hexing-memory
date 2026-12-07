#!/usr/bin/env node
/**
 * snapshot.js — 核星结构快照 CLI
 *
 * 用法：
 *   node tools/snapshot.js take --kind before
 *   node tools/snapshot.js take --kind after
 *   node tools/snapshot.js take --kind baseline
 *   node tools/snapshot.js compare --before common/snapshots/xxx-before.json
 *   node tools/snapshot.js compare --before before.json --after after.json
 *   node tools/snapshot.js latest --kind baseline
 *   node tools/snapshot.js list
 *
 * 只存结构指标/hash，不存 raw 正文。默认数据目录：
 *   %APPDATA%/dsh-memory 或 MEMORY_ROOT。
 */
const fs = require('fs');
const path = require('path');
const {
  buildSnapshot,
  saveSnapshot,
  loadSnapshot,
  latestSnapshot,
  compareSnapshots,
  snapshotDir,
} = require('./snapshot-lib');

function arg(name, def = '') {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function has(name) {
  return process.argv.includes(name);
}

const dataRoot = path.resolve(
  arg('--data')
  || process.env.MEMORY_ROOT
  || path.join(process.env.APPDATA || path.join(process.env.HOME || '.', '.dsh'), 'dsh-memory'),
);
const cmd = String(process.argv[2] || 'take').toLowerCase();

function print(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function fail(message, extra = {}) {
  print({
    ok: false,
    error: {
      code: extra.code || 'snapshot.error',
      message: String(message),
      ...(extra.detail ? { detail: String(extra.detail).slice(0, 300) } : {}),
    },
  });
  process.exit(1);
}

function take(kind) {
  const snapshot = buildSnapshot({ dataRoot, kind });
  const saved = saveSnapshot(dataRoot, snapshot);
  print({
    ok: true,
    command: 'take',
    kind,
    file: saved.file,
    id: saved.snapshot.id,
    summary: {
      rawRecords: snapshot.raw.records,
      indexItems: snapshot.index.items,
      chains: snapshot.totals.chains,
      activeNodes: snapshot.totals.activeNodes,
      sameDayMax: snapshot.totals.sameDayMax,
      deadRefs: snapshot.deadRefs,
    },
  });
}

function compare() {
  const beforeArg = arg('--before');
  if (!beforeArg) fail('compare 需要 --before <snapshot.json|latest>');
  const before = beforeArg === 'latest'
    ? (latestSnapshot(dataRoot, 'before') || latestSnapshot(dataRoot))
    : loadSnapshot(dataRoot, beforeArg);
  if (!before) fail('读不到 before 快照：' + beforeArg);
  let after = null;
  const afterArg = arg('--after');
  if (afterArg) {
    after = loadSnapshot(dataRoot, afterArg);
    if (!after) fail('读不到 after 快照：' + afterArg);
  } else {
    after = buildSnapshot({ dataRoot, kind: 'after' });
  }
  const diff = compareSnapshots(before, after);
  print({ ...diff, command: 'compare', dataRoot });
}

function latest(kind) {
  const s = latestSnapshot(dataRoot, kind);
  if (!s) fail('没有找到快照' + (kind ? '：' + kind : ''));
  print({ ok: true, command: 'latest', snapshot: s, dir: snapshotDir(dataRoot) });
}

function list() {
  const dir = snapshotDir(dataRoot);
  const file = path.join(dir, 'index.json');
  let index = { snapshots: [] };
  try { index = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 空库 */ }
  print({ ok: true, command: 'list', dir, snapshots: index.snapshots || [] });
}

try {
  if (cmd === 'take') {
    const kind = String(arg('--kind', 'manual')).trim() || 'manual';
    if (!['before', 'after', 'baseline', 'manual'].includes(kind)) fail('kind 只能是 before / after / baseline / manual');
    take(kind);
  } else if (cmd === 'compare') {
    compare();
  } else if (cmd === 'latest') {
    latest(String(arg('--kind', '')).trim());
  } else if (cmd === 'list') {
    list();
  } else if (cmd === 'help' || has('--help')) {
    print({
      ok: true,
      usage: [
        'node tools/snapshot.js take --kind before|after|baseline|manual',
        'node tools/snapshot.js compare --before <file> [--after <file>]',
        'node tools/snapshot.js latest --kind baseline',
        'node tools/snapshot.js list',
      ],
      dataRoot,
    });
  } else {
    fail('未知命令：' + cmd);
  }
} catch (e) {
  const permission = e && (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'LOCK_PERMISSION');
  fail(
    permission ? '快照写入失败：数据目录不可写' : (e && e.message ? e.message : String(e)),
    {
      code: permission ? 'data_not_writable' : 'snapshot.error',
      detail: e && (e.code || e.message) ? String(e.code || e.message) : '',
    },
  );
}