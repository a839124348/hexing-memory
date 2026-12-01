/**
 * 简牍 (dsh-jiandu) — 工具结果视图层裁剪
 *
 * 目标只有一件事：工具结果太长时，只把「有界的结果」交给模型，不把整桶原始日志塞进上下文。
 *
 * 做法：
 *   - 不碰会话事件存储，只包 session.deriveMessages / deriveEventMessage 的视图出口
 *   - 只处理 role === 'tool' 的文本块
 *   - 文本超过 maxChars：保留 head + tail，中间换成一行标记
 *   - 小结果原样返回；图片/结构化块保持原顺序
 *   - 原始结果仍在会话日志里；enabled=false 时返回原消息
 *
 * 运行时开关：
 *   ~/.dsh/tool-result-trim.json  { "enabled": true }
 *   每轮 pre-step 读取；不用卸载插件、不用重启 DSH。
 *
 * 第一版不做：按轮折叠、落盘、ref、取回工具、LLM 摘要。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = 'tool-result-trim';

const DEFAULTS = {
  enabled: true,
  maxChars: 20000,
  headChars: 12000,
  tailChars: 6000,
  skipTools: ['read', 'fs_read', 'read_file', 'read_text', 'view', 'cat', 'open'],
};

const TRIM_MARK = '[... tool result trimmed';
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const CONFIG_PATH = process.env.TOOL_RESULT_TRIM_CONFIG
  || path.join(DSH_HOME, 'tool-result-trim.json');

const PATCHED = new WeakSet();
const COPIES = new WeakMap();   // original message -> { key, copy }
const ORIGINAL = new WeakMap(); // trimmed copy -> original message
const TOOL_NAMES = new WeakMap(); // session -> Map<toolCallId, toolName>

function normalizeSkipTools(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : DEFAULTS.skipTools;
  return [...new Set(list.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))];
}

function resolveConfig(raw = {}) {
  const maxChars = Math.max(200, Number(raw.maxChars) || DEFAULTS.maxChars);
  let headChars = Math.max(0, Number(raw.headChars) || 0);
  let tailChars = Math.max(0, Number(raw.tailChars) || 0);
  if (headChars === 0 && tailChars === 0) {
    headChars = DEFAULTS.headChars;
    tailChars = DEFAULTS.tailChars;
  }
  if (headChars + tailChars > maxChars) {
    const scale = maxChars / (headChars + tailChars);
    headChars = Math.floor(headChars * scale);
    tailChars = Math.floor(tailChars * scale);
  }
  return {
    enabled: raw.enabled !== false,
    maxChars,
    headChars,
    tailChars,
    skipTools: normalizeSkipTools(raw.skipTools),
  };
}

function readConfigFile() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function loadLiveConfig(base = {}) {
  return resolveConfig({ ...(base || {}), ...readConfigFile() });
}

function configKey(cfg) {
  return cfg.maxChars + '/' + cfg.headChars + '/' + cfg.tailChars + '|' + (cfg.skipTools || []).join(',');
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') out += block.text;
  }
  return out;
}

function codePoints(text) {
  return Array.from(String(text || ''));
}

function trimMessage(input, cfg, toolName) {
  const msg = ORIGINAL.get(input) || input;
  if (!msg || msg.role !== 'tool') return msg;
  if (!cfg.enabled) return msg;
  if (toolName && Array.isArray(cfg.skipTools) && cfg.skipTools.includes(String(toolName).toLowerCase())) return msg;

  const content = msg.content;
  const text = textOf(content);
  if (!text || text.includes(TRIM_MARK)) return msg;

  const chars = codePoints(text).length;
  if (chars <= cfg.maxChars) return msg;

  const key = configKey(cfg);
  const cached = COPIES.get(msg);
  if (cached && cached.key === key) return cached.copy;

  const all = codePoints(text);
  const head = all.slice(0, cfg.headChars).join('');
  const tail = cfg.tailChars > 0 ? all.slice(-cfg.tailChars).join('') : '';
  const marker = `\n\n${TRIM_MARK}: ${chars} -> ${cfg.headChars + cfg.tailChars} chars; `
    + 'original remains in the session log]\n\n';
  const trimmedText = head + marker + tail;

  let out;
  if (typeof content === 'string') {
    out = { ...msg, content: trimmedText };
  } else if (Array.isArray(content)) {
    const blocks = [];
    let inserted = false;
    for (const block of content) {
      if (block && block.type === 'text') {
        if (!inserted) {
          blocks.push({ ...block, text: trimmedText });
          inserted = true;
        }
      } else {
        blocks.push(block);
      }
    }
    out = { ...msg, content: blocks };
  } else {
    return msg;
  }

  COPIES.set(msg, { key, copy: out });
  ORIGINAL.set(out, msg);
  return out;
}

function toolNameMap(messages) {
  const names = new Map();
  for (const msg of messages || []) {
    if (!msg || msg.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (block && block.type === 'tool-call' && block.id) {
        names.set(String(block.id), String(block.name || ''));
      }
    }
  }
  return names;
}

function visibleMessage(msg, cfg, toolName) {
  if (!cfg.enabled) return ORIGINAL.get(msg) || msg;
  return trimMessage(msg, cfg, toolName);
}

/**
 * 给一个 session 挂上视图层裁剪。失败返回 false，不影响对话。
 * @param {object} session
 * @param {object|Function} rawConfigOrGetter 配置对象，或返回实时配置的函数
 */
export function patchSession(session, rawConfigOrGetter = {}) {
  if (!session || typeof session !== 'object') return false;
  if (PATCHED.has(session)) return true;

  const getConfig = typeof rawConfigOrGetter === 'function'
    ? rawConfigOrGetter
    : () => resolveConfig(rawConfigOrGetter);

  const origDeriveMessages = session.deriveMessages;
  const origDeriveEvent = session.deriveEventMessage;
  if (typeof origDeriveMessages !== 'function' || typeof origDeriveEvent !== 'function') return false;

  try {
    // 请求路径：覆盖已缓存的历史消息，也覆盖后续新消息。
    session.deriveMessages = function (...args) {
      const out = origDeriveMessages.apply(session, args);
      try {
        if (!Array.isArray(out)) return out;
        const cfg = getConfig();
        const names = toolNameMap(out);
        TOOL_NAMES.set(session, names);
        return out.map((msg) => visibleMessage(msg, cfg, msg && msg.toolCallId ? names.get(String(msg.toolCallId)) : undefined));
      } catch {
        return out;
      }
    };

    // 压缩/导出等逐条读取路径。
    session.deriveEventMessage = function (event) {
      const out = origDeriveEvent.apply(session, arguments);
      try {
        const names = TOOL_NAMES.get(session);
        return visibleMessage(out, getConfig(), out && out.toolCallId && names ? names.get(String(out.toolCallId)) : undefined);
      } catch {
        return out;
      }
    };

    PATCHED.add(session);
    return true;
  } catch {
    return false;
  }
}

export function apply(ctx, rawConfig = {}) {
  let liveConfig = resolveConfig(rawConfig);
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      liveConfig = loadLiveConfig(rawConfig);
      const session = payload && payload.agent && payload.agent.session;
      if (session) patchSession(session, () => liveConfig);
    } catch {
      // 投影失败不影响对话
    }
    return next();
  });
}

export { DEFAULTS, TRIM_MARK, CONFIG_PATH, resolveConfig, loadLiveConfig, trimMessage, visibleMessage };