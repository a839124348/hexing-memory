#!/usr/bin/env node
/**
 * 简牍更新：只读检查 + 用户同意后备份更新。
 *
 * 用法：
 *   node update-check.js                 # 只检查
 *   node update-check.js --json          # 机器可读
 *   node update-check.js --apply         # 检查到更新后询问，同意才下载
 *   node update-check.js --apply --yes   # 非交互环境：同意更新
 *
 * 更新前会备份到 ~/.dsh/jiandu-backups/<当前版本>-<时间>/。
 * 更新后需要重启 DSH 才会加载新的 index.js。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OWNER = 'a839124348';
const REPO = 'dsh-jiandu';
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
const CDN = `https://cdn.jsdelivr.net/gh/${OWNER}/${REPO}`;
const FILES = ['index.js', 'package.json', 'install.js', 'update-check.js', 'README.md', 'LICENSE', 'CHANGELOG.md'];
const REQUIRED = new Set(['index.js', 'package.json']);

function parseVersion(value) {
  return String(value || '0')
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

/** 比较两个版本号：a<b 返回 -1，a=b 返回 0，a>b 返回 1。 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i++) {
    const x = left[i] || 0;
    const y = right[i] || 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

function localVersion(dir = __dirname) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return String(pkg.version || '0.0.0');
}

function headers() {
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'dsh-jiandu-update-check',
  };
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: headers() });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  return res.json();
}

async function fetchCdn(relative, ref) {
  const path = String(relative).split('/').map(encodeURIComponent).join('/');
  const url = `${CDN}@${encodeURIComponent(ref)}/${path}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'dsh-jiandu-update-check' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`CDN HTTP ${res.status}`);
  return res.text();
}

async function fetchCdnLatestVersion() {
  const res = await fetch(`https://data.jsdelivr.com/v1/packages/gh/${OWNER}/${REPO}`, {
    headers: { 'User-Agent': 'dsh-jiandu-update-check' },
  });
  if (!res.ok) throw new Error(`jsDelivr API HTTP ${res.status}`);
  const data = await res.json();
  const versions = Array.isArray(data.versions) ? data.versions.map((x) => String(x.version || '')) : [];
  versions.sort((a, b) => compareVersions(b, a));
  return versions[0] || '';
}

async function fetchMainPackageVersion() {
  const url = `https://codeload.github.com/${OWNER}/${REPO}/tar.gz/refs/heads/main`;
  const res = await fetch(url, { headers: { 'User-Agent': 'dsh-jiandu-update-check' } });
  if (!res.ok) throw new Error(`codeload HTTP ${res.status}`);
  const tar = gunzipSync(Buffer.from(await res.arrayBuffer()));
  for (const [name, data] of parseTar(tar)) {
    if (name.endsWith('/package.json')) {
      return String(JSON.parse(data.toString('utf8')).version || '');
    }
  }
  return '';
}

/** 极简 tar 读取器：只取普通文件，足够读 GitHub 的源码 tar.gz。 */
function parseTar(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = Number.parseInt(sizeText, 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = offset + 512;
    if (type === '0' || type === '\0' || type === '') {
      entries.set(name, buffer.subarray(dataStart, dataStart + size));
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

async function downloadBundle(latest) {
  const refs = [`refs/tags/v${latest}`, 'refs/heads/main'];
  for (const ref of refs) {
    const url = `https://codeload.github.com/${OWNER}/${REPO}/tar.gz/${ref}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'dsh-jiandu-update-check' } });
    if (!res.ok) continue;
    const tar = gunzipSync(Buffer.from(await res.arrayBuffer()));
    const entries = parseTar(tar);
    const files = new Map();
    for (const [name, data] of entries) {
      const parts = name.split('/');
      if (parts.length < 2) continue;
      const relative = parts.slice(1).join('/');
      if (FILES.includes(relative)) files.set(relative, data.toString('utf8'));
    }
    if (files.has('index.js') && files.has('package.json')) return files;
  }
  throw new Error('下载更新包失败');
}

export async function checkForUpdate(dir = __dirname) {
  const current = localVersion(dir);
  let latest = '';
  try {
    latest = await fetchMainPackageVersion();
  } catch (_) {
    try {
      const data = await fetchJson(`${API}/contents/package.json`);
      if (!data || !data.content) throw new Error('远端 package.json 内容为空');
      const remote = JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'));
      latest = String(remote.version || '0.0.0');
    } catch (_) {
      // GitHub API 可能限流；用 jsDelivr 的版本列表兜底。
      latest = await fetchCdnLatestVersion();
      if (!latest) {
        const text = await fetchCdn('package.json', 'main');
        if (text) latest = String(JSON.parse(text).version || '0.0.0');
      }
    }
  }
  if (!latest) throw new Error('读取远端版本失败');
  const cmp = compareVersions(current, latest);
  return {
    current,
    latest,
    updateAvailable: cmp < 0,
    localAhead: cmp > 0,
    url: `https://github.com/${OWNER}/${REPO}`,
  };
}

function backupRoot(pluginDir, current, latest) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(os.homedir(), '.dsh', 'jiandu-backups', `${current}-to-${latest}-${stamp}`);
}

function shouldSkipBackup(src) {
  const parts = String(src).split(/[\\/]/);
  return parts.includes('.git') || parts.includes('node_modules') || parts.includes('jiandu-backups');
}

/**
 * 下载最新版本并备份更新当前目录。
 * @param {{current:string, latest:string}} result
 * @param {(text:string)=>void} log
 */
export async function applyUpdate(result, log = () => {}) {
  const pluginDir = __dirname;
  const bundle = await downloadBundle(result.latest);
  for (const relative of REQUIRED) {
    if (!bundle.has(relative)) throw new Error(`更新包缺少必需文件：${relative}`);
  }
  const files = FILES.filter((relative) => bundle.has(relative))
    .map((relative) => ({ relative, text: bundle.get(relative) }));
  const remotePkg = JSON.parse(files.find((x) => x.relative === 'package.json').text);
  if (String(remotePkg.version) !== String(result.latest)) {
    throw new Error(`远端版本不一致：期望 ${result.latest}，实际 ${remotePkg.version}`);
  }
  const index = files.find((x) => x.relative === 'index.js').text;
  if (!index.includes('export function apply') || !index.includes('tool result trimmed')) {
    throw new Error('远端 index.js 校验失败');
  }

  const backup = backupRoot(pluginDir, result.current, result.latest);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.cpSync(pluginDir, backup, { recursive: true, filter: (src) => !shouldSkipBackup(src) });
  log(`已备份：${backup}`);

  const written = [];
  try {
    for (const file of files) {
      const dest = path.join(pluginDir, file.relative);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.jiandu-new-' + process.pid;
      fs.writeFileSync(tmp, file.text, 'utf8');
      try {
        fs.renameSync(tmp, dest);
      } catch {
        fs.rmSync(dest, { force: true });
        fs.renameSync(tmp, dest);
      }
      written.push(file.relative);
      log(`已写入：${file.relative}`);
    }
  } catch (error) {
    for (const relative of written) {
      if (!fs.existsSync(path.join(backup, relative))) {
        fs.rmSync(path.join(pluginDir, relative), { force: true });
      }
    }
    fs.cpSync(backup, pluginDir, { recursive: true, force: true });
    throw new Error(`更新失败，已回滚：${error.message}`);
  }

  return {
    ok: true,
    from: result.current,
    to: result.latest,
    backup,
    files: files.map((x) => x.relative),
    restartRequired: true,
  };
}

async function confirmUpdate(result) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`简牍 ${result.current} -> ${result.latest}，是否更新？(y/N) `);
    return /^(y|yes|是|更新)$/i.test(String(answer).trim());
  } finally {
    rl.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const apply = args.includes('--apply');
  const assumeYes = args.includes('--yes');
  try {
    const result = await checkForUpdate();
    if (!apply) {
      if (json) {
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
        return;
      }
      console.log('简牍');
      console.log('本地版本：' + result.current);
      console.log('远端版本：' + result.latest);
      if (result.updateAvailable) {
        console.log('状态：有更新');
        console.log('更新：node update-check.js --apply');
      } else if (result.localAhead) {
        console.log('状态：本地版本领先远端（开发版）');
      } else {
        console.log('状态：已是最新');
      }
      console.log('仓库：' + result.url);
      return;
    }

    if (!result.updateAvailable) {
      if (json) {
        process.stdout.write(JSON.stringify({ ok: true, ...result, applied: false }) + '\n');
        return;
      }
      console.log(result.localAhead ? '本地版本领先远端，不更新。' : '已是最新，不更新。');
      return;
    }

    if (!assumeYes) {
      if (!process.stdin.isTTY) {
        throw new Error('非交互环境需要加 --yes 才会更新');
      }
      if (!(await confirmUpdate(result))) {
        if (json) process.stdout.write(JSON.stringify({ ok: true, ...result, applied: false, canceled: true }) + '\n');
        else console.log('已取消。');
        return;
      }
    }

    const applied = await applyUpdate(result, json ? () => {} : (text) => console.error(text));
    if (json) {
      process.stdout.write(JSON.stringify({ ok: true, ...result, applied }) + '\n');
      return;
    }
    console.log('已更新：' + applied.from + ' -> ' + applied.to);
    console.log('备份：' + applied.backup);
    console.log('重启 DSH 后加载新版本。');
  } catch (error) {
    if (json) {
      process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error) }, null, 2) + '\n');
    } else {
      console.error('检查失败：' + (error.message || error));
      console.error('可以手动打开：' + `https://github.com/${OWNER}/${REPO}`);
    }
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();