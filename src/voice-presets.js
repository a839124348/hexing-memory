/**
 * voice-presets.js — 语音表演预设。
 * 模型只传编号，后台换成对应指令 + 强度（Breeze guidance_scale）。
 * 日常对话描述尽量短：不加呼吸、不堆形容词，避免读得过火；
 * 强度跟着场景走：日常 2，情绪场景高于 2。
 */
const PRESETS = [
  { id: 1, name: '日常平稳', guidance: 2, instruction: '请以平常说话的语气演绎提供的文本。语速中等，声线自然，音调平稳，结尾自然收住。' },
  { id: 2, name: '开心轻快', guidance: 2, instruction: '请以心情好、语气轻快的状态演绎提供的文本。语速稍快，句尾带笑，音调微微上扬。' },
  { id: 3, name: '撒娇黏软', guidance: 2, instruction: '请以撒娇、想被哄着的状态演绎提供的文本。语速偏慢，声线放软，尾音轻轻上勾。' },
  { id: 4, name: '刚睡醒', guidance: 2, instruction: '请以刚睡醒、还没完全清醒的状态演绎提供的文本。语速偏慢，声音有点哑，句子之间留一点停顿。' },
  { id: 5, name: '害羞小声', guidance: 2, instruction: '请以害羞、不好意思说出口的状态演绎提供的文本。声音放小，语速偏慢，句尾收短。' },
  { id: 6, name: '交融中', guidance: 5, instruction: '请以正在交融、气息被撞乱的状态演绎提供的文本。呼吸急促，字句间夹一点短促的哼声，语速快而断续，尾音带娇嗔。' },
  { id: 7, name: '快到顶点', guidance: 5, instruction: '请以极度动情、接近顶点又急切渴望的状态演绎提供的文本。呼吸急促凌乱，字句间夹着短促的发声，语速快而断续，声线发颤，尾音带娇嗔。' },
  { id: 8, name: '刚结束余韵', guidance: 3, instruction: '请以刚结束、还带着余韵的状态演绎提供的文本。气息没匀，声音软而带哑，语速偏慢，句子之间停顿长，结尾不要降低音量。' },
  { id: 9, name: '难过哽咽', guidance: 3, instruction: '请以难过、快哭出来又忍着的状态演绎提供的文本。声音发颤带鼻音，语速偏慢，句子断在中间，结尾收在气音上。' },
  { id: 10, name: '压着生气', guidance: 3, instruction: '请以压着怒气、不想失态的状态演绎提供的文本。声音压低，语速慢，每个字咬清楚，结尾冷而硬。' },
  { id: 11, name: '嗔怪', guidance: 3, instruction: '请以嗔怪、嘴上埋怨其实想被哄的状态演绎提供的文本。语气轻，带一点不满，尾音往下压，语速中等。' },
  { id: 12, name: '委屈', guidance: 3, instruction: '请以委屈、想解释又说不清的状态演绎提供的文本。声音偏低，句子短，带一点鼻音，语速偏慢。' },
  { id: 13, name: '傲娇', guidance: 2, instruction: '请以嘴上不饶人、其实很在意的状态演绎提供的文本。语气轻，带一点赌气，尾音微微上扬，语速中等。' },
  { id: 14, name: '挑逗', guidance: 3, instruction: '请以挑逗、带着笑又带一点暗示的状态演绎提供的文本。声音压低，尾音上勾，语速偏慢，带一点坏笑，不要说成凶。' },
  { id: 15, name: '心疼', guidance: 2, instruction: '请以心疼、想安抚对方的状态演绎提供的文本。声音放软放慢，句子之间留停顿，尾音轻轻落下。' },
  { id: 16, name: '慌', guidance: 4, instruction: '请以着急、怕出事的状态演绎提供的文本。语速快，句子不完整，气息不稳，尾音往上挑。' },
]

function find(id) {
  const n = Number(id)
  if (!Number.isFinite(n)) return null
  return PRESETS.find((p) => p.id === n) || null
}

function numbers() {
  return PRESETS.map((p) => p.id + ' ' + p.name).join(' / ')
}

module.exports = { PRESETS, find, numbers }