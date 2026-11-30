/**
 * voice-speech.js — 从 AI 回复里挑出「真正说出口的台词」。
 *
 * 规则：
 *   - 只读引号里的内容：中文 “...” / 「...」 / 『...』，英文 "..."
 *   - 没有引号时，退而找「说：」「问道：」「回答：」后面的短句
 *   - 代码块、行内代码、括号动作、场景标记、URL 不读
 *
 * 这是纯函数，不依赖 DSH；语音开关只决定要不要调用它。
 */
'use strict'

function stripCode(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '')
}

function cleanSpeech(text) {
  return String(text || '')
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/【[^】]*】/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_~#>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @param {string} text AI 最终回复
 * @returns {string} 只含台词的文本；没有台词返回空字符串
 */
function extractSpeech(text) {
  const src = stripCode(text)
  if (!src.trim()) return ''

  const quotes = []
  const patterns = [
    /“([^”]{1,5000})”/g,
    /「([^」]{1,5000})」/g,
    /『([^』]{1,5000})』/g,
    /"([^"\n]{1,5000})"/g,
  ]
  for (const re of patterns) {
    let m
    while ((m = re.exec(src))) {
      const line = cleanSpeech(m[1])
      if (line) quotes.push(line)
    }
  }
  if (quotes.length) return quotes.join('\n').slice(0, 2000)

  const lines = []
  for (const line of src.split(/\r?\n/)) {
    const m = line.match(/(?:说|说道|问道|回答|喊道|轻声说|低声道|开口道)[：:]\s*(.+)$/)
    if (m) {
      const speech = cleanSpeech(m[1])
      if (speech) lines.push(speech)
    }
  }
  return lines.join('\n').slice(0, 2000)
}

function splitVoiceCue(text) {
  const src = String(text || '')
  const matches = [...src.matchAll(/<!--\s*voice\s*:\s*([\s\S]*?)-->/gi)]
  const instruction = matches.length ? cleanSpeech(matches[matches.length - 1][1]) : ''
  const cleaned = src.replace(/<!--\s*voice\s*:[\s\S]*?-->/gi, '').trim()
  return { text: cleaned, instruction }
}

/**
 * @param {string} text AI 最终回复
 * @returns {{speech:string, instruction:string}} 台词 + 这轮语气提示
 */
function extractVoice(text) {
  const split = splitVoiceCue(text)
  return {
    speech: extractSpeech(split.text),
    instruction: split.instruction,
  }
}

module.exports = { extractSpeech, extractVoice, splitVoiceCue, cleanSpeech, stripCode }