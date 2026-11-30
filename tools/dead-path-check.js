#!/usr/bin/env node
/**
 * dead-path-check.js — 只读死路/残留扫描
 *
 * 只报告，不删除、不修改。检查：
 * 1. 相对 import/require 解析不到；
 * 2. 文档里提到的 tools/*.js 不存在；
 * 3. 疑似没有被任何入口/文件引用的代码文件；
 * 4. .bak / .tmp / _backup / test/.tmp-* / 运行日志等残留。
 *
 * 用法：
 *   node tools/dead-path-check.js
 *   node tools/dead-path-check.js --root "D:/星绪/.../AI-SF-14-..."
 *   node tools/dead-path-check.js --json
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve((() => {
  const i = process.argv.indexOf('--root');
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : path.join(__dirname, '..');
})());

const SKIP_DIRS = new Set(['node_modules', '.git', 'data', 'release', 'video', 'music', '.tmp', '_backup']);
const SCAN_DIRS = ['src', 'dsh-plugin/src', 'dsh-plugin-ui/lib', 'tools', 'test', 'qq-bridge/src'];
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts']);
const ENTRY = new Set([
  'src/cli.js', 'src/serve.js', 'src/app.js',
  'dsh-plugin/src/index.ts', 'dsh-plugin/src/qq-plugin.js',
  'dsh-plugin-ui/lib/index.js',
]);

const issues = [];
function add(code, severity, message, extra = {}) {
  issues.push({ code, severity, message, ...extra });
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.tmp')) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(p, out);
    } else if (entry.isFile()) {
      out.push(p);
    }
  }
  return out;
}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

function dirSize(dir) {
  let bytes = 0;
  let files = 0;
  for (const p of walk(dir)) {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) { bytes += st.size; files += 1; }
    } catch { /* ignore */ }
  }
  return { bytes, files };
}

function resolveRelative(fromFile, spec) {
  const clean = String(spec || '').replace(/[?#].*$/, '');
  const base = path.resolve(path.dirname(fromFile), clean);
  const candidates = [
    base,
    base + '.js', base + '.mjs', base + '.cjs', base + '.ts', base + '.json',
    path.join(base, 'index.js'), path.join(base, 'index.ts'),
  ];
  return candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile()) || '';
}

function scanImports(files) {
  const importRe = /(?:from\s*|import\s*\(\s*|import\s*)['"](\.[^'"]+)['"]/g;
  const requireRe = /require\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  const referenced = new Set();
  for (const file of files) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const specs = new Set();
    for (const re of [importRe, requireRe]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) specs.add(m[1]);
    }
    for (const spec of specs) {
      const hit = resolveRelative(file, spec);
      if (hit) referenced.add(hit);
      else add('dead_import', 'warn', '相对引用解析不到：' + spec, { file: rel(file) });
    }
  }
  return referenced;
}

function scanDocs() {
  const docs = [
    path.join(ROOT, 'README.md'),
    path.join(ROOT, 'INSTALL-FOR-AI.md'),
    ...walk(path.join(ROOT, 'docs')).filter((p) => p.endsWith('.md')),
  ].filter((p) => fs.existsSync(p));
  const re = /((?:[A-Za-z0-9_.-]+[\\/])*tools[\\/][A-Za-z0-9._-]+\.js)/g;
  for (const file of docs) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const m of text.matchAll(re)) {
      const relPath = m[0].replace(/\\/g, '/');
      if (!fs.existsSync(path.join(ROOT, relPath))) {
        add('dead_doc_tool', 'warn', '文档提到的工具不存在：' + relPath, { file: rel(file) });
      }
    }
  }
}

function scanUnreferenced(files, referenced) {
  const textByFile = new Map();
  for (const file of files) {
    try { textByFile.set(file, fs.readFileSync(file, 'utf8')); } catch { /* ignore */ }
  }
  for (const file of files) {
    const r = rel(file);
    if (ENTRY.has(r)) continue;
    if (r.startsWith('tools/') || r.startsWith('test/') || r.includes('/vendor/')) continue;
    if (referenced.has(file)) continue;
    const base = path.basename(file);
    let mentioned = false;
    for (const [other, text] of textByFile) {
      if (other === file) continue;
      if (text.includes(base) || text.includes(r)) { mentioned = true; break; }
    }
    if (!mentioned) add('dead_file_suspect', 'info', '疑似没有被引用：' + r, { file: r });
  }
}

function scanStale() {
  const tmpTest = path.join(ROOT, 'test');
  if (fs.existsSync(tmpTest)) {
    const dirs = fs.readdirSync(tmpTest, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('.tmp'))
      .map((e) => path.join(tmpTest, e.name));
    if (dirs.length) {
      const size = dirs.reduce((n, d) => n + dirSize(d).files, 0);
      add('stale_artifact', 'info', 'test/.tmp-* 临时目录：' + dirs.length + ' 个', { kind: 'test-tmp', count: dirs.length, files: size, path: 'test/' });
    }
  }
  for (const name of ['_backup', 'test/.tmp-acceptance', 'test/.tmp-refine-llm']) {
    const dir = path.join(ROOT, name);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    const s = dirSize(dir);
    add('stale_artifact', 'info', name + ' 残留：' + s.files + ' 个文件', { kind: 'backup', count: 1, files: s.files, bytes: s.bytes, path: name });
  }
  const roots = [ROOT, path.join(ROOT, 'dsh-plugin'), path.join(ROOT, 'test')].filter((d) => fs.existsSync(d));
  let bak = 0;
  let logs = 0;
  for (const dir of roots) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      if (/\.bak(?:-|$)|\.tmp$/.test(e.name)) bak += 1;
      if (/^_dsh_run\d*\.log$/i.test(e.name)) logs += 1;
    }
  }
  if (bak) add('stale_artifact', 'info', '.bak/.tmp 文件：' + bak + ' 个', { kind: 'bak', count: bak });
  if (logs) add('stale_artifact', 'info', 'DSH 运行日志：' + logs + ' 个', { kind: 'log', count: logs });
}

function scan() {
  const files = [];
  for (const d of SCAN_DIRS) {
    for (const p of walk(path.join(ROOT, d))) {
      if (CODE_EXT.has(path.extname(p).toLowerCase())) files.push(p);
    }
  }
  const referenced = scanImports(files);
  scanDocs();
  scanUnreferenced(files, referenced);
  scanStale();
  const errors = issues.filter((x) => x.severity === 'error').length;
  const warnings = issues.filter((x) => x.severity === 'warn').length;
  return {
    schema: 1,
    checkedAt: new Date().toISOString(),
    root: ROOT,
    ok: errors === 0,
    summary: { errors, warnings, issues: issues.length, files: files.length },
    issues,
  };
}

if (require.main === module) {
  const report = scan();
  console.log(JSON.stringify(report, null, 2));
  if (report.summary.errors) process.exitCode = 2;
}

module.exports = { scan, resolveRelative, walk };