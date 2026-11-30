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

/** 模型没写语气提示时，从场景/动作里兜底推断。只做明显场景，不硬猜。 */
function inferInstruction(text) {
  const s = String(text || '')
  const cues = []
  const add = (cue) => cues.push(cue)
  const shy = /害羞|娇羞|脸红|耳根|低下头|不好意思|扭捏|羞涩|局促/.test(s)
  const smile = /笑|笑意|弯了弯|轻笑/.test(s)

  // 害羞/娇羞优先；这类场景里的“笑”通常是抿嘴/不好意思，不按开朗处理。
  if (shy) add('害羞，声音轻，语速偏慢，带一点娇羞')
  if (/刚醒|睡醒|迷迷糊糊|困|打哈欠|睁不开|没睡醒/.test(s)) add('刚睡醒，声音沙哑，语速慢，带困意')
  if (/哽咽|哭|泪|抽泣|鼻音/.test(s)) add('带哭腔，声音发颤')
  if (/生气|发怒|怒|咬牙|压着/.test(s)) add('压着怒气，语气冷')
  if (/低声|轻声|悄悄|耳语|小声/.test(s)) add('低声，轻柔')
  if (smile && !shy) add('带笑意，语气轻松')
  if (/急|喘|跑|慌/.test(s)) add('语速偏快，带喘息')
  if (/累|疲惫|叹气/.test(s)) add('疲惫，语速慢')
  return cues.slice(0, 2).join('，')
}

/**
 * @param {string} text AI 最终回复
 * @returns {{speech:string, instruction:string}} 台词 + 这轮语气提示
 */
function extractVoice(text) {
  const split = splitVoiceCue(text)
  return {
    speech: extractSpeech(split.text),
    instruction: split.instruction || inferInstruction(split.text),
  }
}

module.exports = { extractSpeech, extractVoice, splitVoiceCue, inferInstruction, cleanSpeech, stripCode }