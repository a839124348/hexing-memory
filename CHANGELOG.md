# Changelog

本项目遵循 [SemVer](https://semver.org/)；每个版本记录新增、变更、修复和**已知问题**。
用户反馈时，请带上启动日志或诊断报告里的版本号（`v0.4.8`）。

> 用户向的星核卖点见 [docs/星核卖点.md](docs/星核卖点.md)；本文件保留技术明细。

## [Unreleased]

### Fixed

- 提炼写入 `日常` / `日常-*` / `项目链-*` 时接入 `ChainStore.upsertDay`：同一天只保留一条，不再因多轮提炼追加碎节点；项目链明确为一天一节点。
- 提炼提示词统一节点粒度：身份/关系/学习/约定等按事实/结论，项目链/日常链按天聚合；补充“游戏内事件不进项目链”的正反例。
- 增加提炼写入路径的同日 upsert 回归测试（直接覆盖 `applyChainUpdates`，不只测 `ChainStore.upsertDay`）。
- `upsertDay` / `mergeDays` 增加单日硬上限：项目链 4,000 字、日常链 300 字；超限默认返回 `day_text_overflow` 并拒绝写入，不自动截断；确认保留全文才传 `allowOversize=true`。`mergeDays` dry-run 返回 `maxTextLen` / `overLimitDays`。
- 新增 `memory_chain action=set_day_summary`：把某天节点替换成 ≤300 字日常摘要（项目链 ≤4,000 字）；同日多条时保留一条、其余标 `superseded`，refs 取并集，写前备份。
- `health-check` 增加 `daily_node_oversized`（日常 >300 字）和 `chain_node_oversized`（其它链 >2,000 字），聚合 count/maxChars/链名/日期。
- `ChainStore` 增加 `readOnly` 模式：只读体检/快照不再创建 `.write.lock`；`health-check.js`、`snapshot-lib.js` 使用只读链存储。
- 写锁错误区分权限与竞争：`EACCES`/无锁文件的 `EPERM` 返回 `LOCK_PERMISSION`，不再误报 `LOCK_TIMEOUT`。
- `snapshot.js` 错误输出统一为 `{ok:false,error:{code,message,detail}}`；权限错误映射为 `data_not_writable`。
- `health-check` 增加 `relationship_state`：关系链出现 `state` 报 warn，提示逐条判断，不批量 repair。
- `memory_chain` 增加 `set_node_type`：只改节点 `state/event` 类型，保留正文/时间/refs，写前备份，需 confirm。

## [0.7.8] - 2026-12-01

### Added

- 缓存体检页新增「复制给 LLM」和「下载报告」：导出 Markdown 诊断报告，含指标、原因候选、每步时间线和“只诊断、不改数据”的指令。
- 报告由用户主动复制/下载，不经过模型、不进入上下文。

## [0.7.7] - 2026-12-01

### Added

- **缓存原因归因**：`/context-report` 增加五档状态（正常/预热/漂移/未命中/断崖）、断崖计数、最近 20 步 token 时间线。
- 归因线索：`request/header` 的 `reason=change/series`、tool 目录增减、system prompt 更新、compaction/prune、image/offload、距上次请求分钟数（可能超过缓存 TTL）。
- 没有任何本地变化时明确写“可能是 provider 侧未命中/TTL”，不硬编原因。
- 页面增加 observed/estimated 说明和严格命中率公式。

## [0.7.6] - 2026-12-01

### Changed

- **缓存体检改为用户页面**：从模型工具 `context_cache_report` 改为会话右上角「缓存体检」按钮 + 本地 `/context-report` 页面；只读分析，不进入模型上下文。
- 新增 `/api/context-report` 只读接口，按 session 返回上下文构成、token 压力、provider cache 命中/中断线索。
- 模型工具列表恢复为原来的常驻记忆工具，不额外占 schema。

## [0.7.5] - 2026-12-01

### Added

- **`context_cache_report` 只读工具**：分析当前会话的上下文构成、token 压力、provider 缓存命中/中断线索；不改历史、不裁剪。
- 报告包含角色分布、最大消息、tool result spill/裁剪标记、最近 usage 的 cacheRead/cacheWrite、request header/tool 目录/compaction/prune 等候选中断原因。

### Changed

- **简牍退役**：DSH 0.2.2+ 自带 `spill-policy`，在 append 前完成工具结果预算 + spill locator；简牍的视图层裁剪重复且绕过 tokenMeter，默认关闭，不再推荐安装。
- README 更新简牍定位和 `context_cache_report` 使用说明。

## [0.7.4] - 2026-12-01

### Changed

- **同场景只换关键词**：自动/工具提示要求保留导演本的句式、顺序和连接词，只替换场景、情绪、动作、呼吸和结尾口吻；不要整段重写成另一套模板。
- 教程补充固定句式和“关键词替换”对照示例。
- 注入标记升到 `auto:v6` / `tool:v3`，已有会话会重新注入。

## [0.7.3] - 2026-12-01

### Changed

- **表演指令改为导演式**：自动/工具模式不再只要求 2–3 个标签，而是先定整体状态，再写呼吸、字句间的短促发声、声线、语速/断续、音调起伏和结尾落点。
- **语音场景教程重写**：加入官方优化模板、完整长版示例、各场景导演本，以及音频标签、同语言规则和 1000 字上限。
- 自动/工具注入标记升版，已有会话会重新注入新提示。

## [0.7.2] - 2026-12-01

### Added

- **语音场景描述教程**：新增 [docs/语音表演指南.md](docs/语音表演指南.md)，讲清自动/工具模式读什么、表演指令怎么写、常见场景对照、隐藏提示、音频标签、`guidance_scale`、排查和清理。
- 「鱼的声音」页面的 instructions 提示旁增加教程入口。

## [0.7.1] - 2026-12-01

### Added

- **音频定期清理**：启动 15 秒后跑一次，之后每 24 小时一次；每个会话保留最近 20 条，超过 7 天的删除。
- **手动保留目录**：`voice-out/_kept/` 不被自动清理；页面显示音频目录和保留目录路径。
- `.gitignore` 增加 `breeze-key.txt` / `voice-key.txt` / `voice.json` / `voice-sessions.json` / `voice-out/`，防止密钥和音频误提交。

## [0.7.0] - 2026-12-01

### Added

- **会话语音三档**：关 / 自动 / 工具。右上角按钮点击循环；按 session 保存，旧 `enabled` 状态自动迁移为自动模式。
- **`voice_speak` 工具**：工具模式下模型主动提交台词和表演指令才合成；不调用就不出声。`text` 只放台词，`instructions` 写自然语言表演方式。
- 工具模式下自动朗读关闭，避免同一句被合成两次；工具结果返回实际后端、是否回落和文件名。
- 语音会话状态新增 `mode` 字段；头部按钮显示 `语音 自动 · Breeze` / `语音 工具 · Breeze`。

## [0.6.2] - 2026-12-01

### Changed

- 鱼的声音 Breeze 设置中加入官网/注册邀请链接：`https://breezeblue.ai/zh?code=V23JQ3`。
- API Base URL 仍固定 `https://api.breeze.blue/v1`；邀请链接只是注册入口，不能当 API 地址用。

## [0.6.1] - 2026-12-01

### Fixed

- **音频最后一个字被截断**：Breeze 改为请求 `wav_24000`，DeepSeek 也是 WAV；所有输出末尾补 0.4 秒静音，Breeze 多段之间补 0.25 秒。播放器不再在最后一个字上提前结束。
- **会话语音可重播**：会话标题栏新增「重播」按钮，重听上一条语音。
- **轮询防重**：语音会话桥接加 `polling` 锁，避免同一音频被重复取到导致播放中断/重头开始。
- Breeze 和 DeepSeek 现在都输出 `.wav`；旧 `.mp3` 保留可手动清理。

## [0.6.0] - 2026-12-01

### Added

- **每条会话语音带后端标记**：右下角浮出 `语音 · Breeze` / `语音 · DeepSeek 回落` + 台词开头，持续 6 秒；标题栏按钮保留最近后端。
- **读日记带情绪**：`/api/voice/diary` 从日记文本推断语气（害羞/疲惫/哭腔等），用自然语言 `instructions` 合成；试听/读日记状态栏显示实际后端。
- 语音输出元数据增加 `fallback` / `note`，排查回落更直接。

## [0.5.9] - 2026-12-01

### Changed

- **高级设置改为直接展开**：Breeze 设置下方直接显示「高级设置」，不再藏在折叠项里；`guidance_scale` 和 API 地址一眼可见。
- **会话语音显示实际后端**：右上角按钮显示 `语音 开 · Breeze`；Breeze 失败回落时显示 `语音 开 · DeepSeek 回落`，黄点提示。
- 语音输出元数据记录 `provider` / `fallback` / `note`，方便排查“到底是哪家在念”。

## [0.5.8] - 2026-12-01

### Fixed

- **Breeze Key 粘贴后自动保存**：API Key 输入框支持粘贴自动保存、回车保存、失焦保存，避免“贴了但没点保存”导致 key 丢失。
- Key 输入提示改为“粘贴后点保存或按 Enter”。

## [0.5.7] - 2026-12-01

### Changed

- **按 Breeze 官方 Voice instruction prompting 调整**：隐藏提示改成自然语言，要求包含处境、意图、情绪强度、语速停顿、身体/声音状态中的 2-3 项，不再用逗号关键词堆叠。
- `guidance_scale` 默认从 4.0 改为 2.0（官方建议有情绪台词用 1–3）；高级设置可调 1–10。
- 场景兜底也改成自然语言描述，害羞场景写成“轻声、不好意思被听清、害羞迟疑、句尾放轻”。
- 语音格式提示升级 v3，旧会话自动补发。

## [0.5.6] - 2026-12-01

### Fixed

- **会话语音不再回落全局“温柔，活泼”**：会话语音始终使用当轮场景/隐藏提示；全局表演指令只用于试听和读日记。
- **害羞/娇羞场景**：`害羞/娇羞/脸红/耳根/低下头/不好意思/扭捏/羞涩` 优先推断为“害羞，声音轻，语速偏慢，带一点娇羞”；这类场景里的“笑”不再按开朗处理。
- 语音页面的“表演指令”提示改为“试听/读日记默认语气；会话语音优先用当轮场景和隐藏提示”。

## [0.5.5] - 2026-12-01

### Fixed

- **模型不写语气提示时不再固定“温柔，活泼”**：从场景/动作兜底推断情绪，例如“刚睡醒/迷迷糊糊/睁不开” → 刚睡醒、声音沙哑、语速慢、带困意；模型写了 `<!-- voice: ... -->` 时仍优先用模型的。

## [0.5.4] - 2026-12-01

### Changed

- **逐轮语音情绪**：模型在回复末尾写隐藏提示 `<!-- voice: 刚睡醒，声音沙哑，语速慢 -->`，TTS 用这条作为本轮 `instructions`，不再固定用全局“温柔，活泼”。
- Breeze 有 `instructions` 时附带 `voice_settings.guidance_scale: 4.0`，让情绪更贴合。
- 语音提示会从草稿/记忆里剥掉，不会写进长期记忆。
- 语音格式提示升级到 v2；旧会话会自动补发新提示。

## [0.5.3] - 2026-12-01

### Added

- **会话语音开关**：DSH 会话右上角「语音 开/关」，按 session 保存，默认关。
- **只读台词**：助手回复只合成引号里的内容（中文 `“”` / `「」` / `『』`、英文 `""`），旁白、动作、场景、括号说明、代码块不读。
- **语音格式提示**：会话语音开启时自动注入一次提示，让模型把台词放引号；压缩后会自动补。
- **会话语音播放链路**：TTS 结果写入 `voice-out/<session>/`，DSH 头部按钮轮询并自动播放；自动播放被拦时出现「播放」按钮。

## [0.5.2] - 2026-12-01

### Added

- **鱼的声音页面直接填 Breeze Key**：API Key 密码框 + 保存/清除按钮；保存到数据目录 `breeze-key.txt`，只写本机，不回传页面。
- Key 保存后立即生效，不需要重启 DSH；页面显示 Key 来源和文件路径。

## [0.5.1] - 2026-12-01

### Changed

- **鱼的声音 / Breeze TTS 接入说明**：Voice ID、模型、表演指令、API 地址分开标注；模型改成下拉框，URL 误填进模型会被纠正。
- Breeze Key 状态显示来源和 `breeze-key.txt` 路径；支持 `BREEZE_API_KEY` 环境变量。
- 支持自定义 Breeze API Base URL（高级项，默认官方地址）。
- 模型只接受 `breeze-tts-2` / `breeze-tts-2-multilingual`；422 错误提示更具体。
- 新增 Breeze 自定义地址、多语言模型和 URL 误填纠正的单元测试。

## [0.5.0] - 2026-12-01

### Added

- **任务模式 P0-P2**：项目档案 `project.md` 功能账本、`task` 工具、task preset、当前功能/下一步注入、每 20 轮检查点、完成一个功能自动开始下一个、全部完成后完成 goal；功能内部的 A1/A2/A3 只进临时计划，不进项目档案。
- **任务进度页**：DSH 侧边栏「任务进度」和 `/task` 页面，显示最终目标、进度、当前功能、验收状态、临时计划和 goal 轮数。
- **记忆工具箱**：常驻 `memory_write` / `memory_search` / `memory_recall`，其余低频记忆工具收进 `toolbox` 的 `memory-admin` 分组，按需打开。
- **简牍（工具结果裁剪）**：独立插件 `extras/dsh-tool-result-trim`，视图层裁剪 tool 结果；插件页有开关，发现新版本会询问，同意后下载完整更新包、备份、替换、失败回滚。
- **本地体检与结构快照**：`/api/health`、`/api/snapshot`、总览页「本地体检」、`tools/health-check.js`、`tools/snapshot.js`；只读检查、显式保存、修复前后结构对比。
- **链节点来源 `refs`**：`append` / `upsertDay` 接受 `refs`（也兼容 `rawIds`），去重后写进节点，最多 200 条；104 条一轮的段压缩可完整放下，超限记 refsTotal/refsTruncated；合并时取并集，方便回溯原文。
- **链节点检索回传 `refs`**：`ChainSearch.query` 的结果会按 chain/index 回读节点，补上 `refs` / `refsTotal`，检索到链节点后可直接回原文。
- **`ChainStore.upsertDay(name, node, { day })`**：日常/项目链按天写。同一天只保留一条，新要点并进当天最后一条；合并前 `_backup`，按首行去重，`mergeCount` / `mergedAt` 记录合并次数和时间；跨天仍各一条。星枢通用提炼写「日常」「项目链-*」时调用。
- **图片表情库**：QQ 接入页右上角新增「图片表情库」，可导入/命名/停用/删除本地图片（png/jpg/gif/webp，≤2MB）。库在 `qq/stickers.json` + `qq/stickers/`；群聊 system 提示和专用私聊首次投递会带名字/标签，模型写 `[sticker:名字]` 时 OneBot 出站转成 image 段。QQ 官方机器人不适用。
- **OneBot 出站支持 face 段**：回复里的 `[face:14]` / `[face:微笑]` 会转成原生表情段；未知名字留在原文并 warning。

### Changed

- **链头整理进入提炼任务**：`needHeader` / `needRefresh` 的链即使没有新节点，也会把最近节点和整理要求交给模型；每轮最多 8 条。
- **体检从“只看”变成“可修”**：体检报告带 `repairPlan`，按严重度列出步骤、对应手册小节和 dry-run 示例；写操作固定走“只读检查 → 读手册 → dry-run → 用户确认 → 备份 → 执行 → 回读验收”。

## [0.4.9] - 2026-11-19

唤醒简报从「只有时间和场景」改成「给事实不给台词」。起因是群友反馈：她醒来什么都不做。

问题不在频率，在上下文——原来简报只有三行（现在几点 / 你醒了 / 按你自己的想法来），模型没有被判断的对象，只能回一句干巴巴的问候或者干脆不动。同时 `admit()` 已经算好了上次醒来时间和上次说过的话，调用方却把返回值丢了。

### Changed

- **唤醒简报给原料**：现在带「距上次醒多久（含上次的时间点）/ 距上次说话多久 / 上次你说什么 / 期间新增多少条对话、多少草稿待提炼 / 他最近 7 天常在几点说话 / 未闭合话题」。一句关心台词都不写，说什么仍由她自己定；缺哪项就不输出哪一行，不会出现占位。第一次醒来把「从上次醒到现在」换成「最近 24 小时」。
- **两条唤醒路径合并成一套文案**：定时器（`wakeTick`）和 DSH schedule 消息（`decide`）原来各有一套（`buildWakeText` / `buildBrief`），内容不一致——前者什么都不给，后者给得较全还禁止一切工具。现在 `buildBrief` 只是从 state 取原料再调 `buildWakeText` 的薄壳，提醒（`buildReminderText`）保持独立。
- **唤醒轮工具策略收紧成只读**：`memory_write` / `memory_chain append·create` / `memory_topic add` 一律拒绝。理由是她的话本来就以 `origin:'wake'` 进 raw，想看自己说过什么用 `memory_recall` 就够；往草稿/链网写会触发提炼、产出「我今天醒来想到…」这类低价值节点，还会把 AI 的自言自语混进记忆结构。
- **唤醒简报的文案与策略对齐**：删掉「不要调用任何工具」（和 `wake_tools` 允许读取相反），改成「可以读文件、可以查记忆；不要写记忆，不要执行任务」。也删掉「不要发 QQ」——出站闸门本来就挡住了，写着反而暗示她有这个能力。

### Added

- **唤醒回复可发到 QQ 私聊（仅第三方 OneBot 接入）**：出站闸门原来只放行「本轮用户消息 `source.kind === 'hexing-qq'`」，而唤醒消息是 `'memory-wake'`，所以唤醒轮的话永远发不出去。现在加一个例外 `allowWakePrivate = (transport === 'onebot')`：命中时私聊放行；官方 bot 不放行（主动推送有平台限制），群聊永远不放行。
- **`recentActivity(root, sinceMs, now)`**：统计上次醒来之后 raw 里新增的真人发言条数。只扫今天和昨天，只在真正要醒的那一刻调一次，不进 30 秒的定时循环。

### Docs

- `RULES.md` 写清 `ignoredStreak` 的真实语义：它测的是「从上次唤醒到现在，全局有没有真人发言」（`noteUserMessage` 由任何会话的真人消息触发），不是「这条唤醒有没有被接住」——后者要看 `wake-care.json` 的 `response`。
- `RULES.md` 补「出站两道闸门」和唤醒例外。

### 已知问题

- `maxPerDay` 硬上限是 **6**（不是 10），且 `generalCount = maxPerDay - 2`（给午饭、晚饭留位），所以 `maxPerDay=6` 实际是 4 次日常 + 2 顿饭。想提高频率要改源码。
- `pickTimes` 的 `count` 也钳在 6（`wake_scheduler.js:43`）。
- 唤醒绑到 QQ 群会话不会发到群（出站闸门挡着），但唤醒 notice 会进那个群会话的历史。

## [0.4.8] - 2026-11-17

按位置取原话的工具 + 索引对账。两条都以“索引只放真话”为前提：`memory_search` 给散点，`memory_recall` 给连续片段；向量索引不再留指向已删记录的悬空条目。

### Added

- **鱼的声音多一个后端：Breeze TTS**（默认仍是 DeepSeek，升级不会静默换嗓子）。在 `/voice` 选 Breeze，填一个 `voice_id`（`voc_` 开头，工作台里挑音色），key 放数据目录 `breeze-key.txt` 或设 `BREEZE_API_KEY`。Breeze 单次上限 1000 字符，超了按句切块再拼（900 字符/块，只在标点处断）；失败（key 无效 / 429 额度用完）自动回落 DeepSeek，页面明示"已回落到…"，不静默；没配 DeepSeek 时如实报错。免费积分要每天在 Breeze 网页手动领，这一点写在页面提示里，不做自动领取。
- **按位置读原话 `memory_recall`**：和 `memory_search`（相关性、散点）互补的只读工具——按顺序取一段**连续原话**，三种模式 `around`（围绕某条/某个时间点，默认前 4 后 12）/ `tail`（最近一段）/ `after`（用上次的 `nextAfter` 续翻），默认当前会话（不用模型知道 cid），每条带 `[raw:id]`；按整条消息切，不截半句；预算默认 2000 字。用途：search 命中一条“改成 A 了”但不知道上下文时，一次补齐指代，不用反复检索。常识层加一行“散点用 search、连续用 recall”，说明书工具表同步。
- **私聊也能回答公开资料**：新增只读 `memory_support`，读 `common/support-kb.md`（≤3000 字），返回仓库地址、安装、收费、隐私、QQ 接入等公开信息；常识层加一行“公开资料先调 memory_support”。群聊原本就注入这份知识库，逻辑不变。
- **群聊 @ 要地址固定回复**：群里 @ 机器人问“仓库/项目地址/链接/下载”时，不再让模型自由发挥，直接回「版本 + 网页介绍 + 仓库地址」；卖点交给网页讲，群里不再刷清单。

### Fixed

- **向量索引不再留悬空条目**：`buildIndex` 每次都会拿 raw 里实际存在的 id 对一遍索引，把指向已删记录的条目清掉（返回多一个 `pruned` 计数）。修的是“raw 清理/迁移/删测试数据后，`memory_search` 还能搜到原文里已经不存在的内容”——本机实测 275 条索引里 11 条指向已删记录（4.0%）；清理后索引 264 条 = raw 264 条。raw 整库为空时不执行清理，避免把索引写成 0 维。

## [0.4.7] - 2026-11-16

旧链修复版：提炼规范独立成 `src/prompts/refine.md` 并常驻提炼器；旧链可按规范用 `audit → repair/move/drop` 整理；用户 LLM 的常识层留了规范入口。

### Security

- **公开示例去个人化**：测试夹具和提炼规范示例里残留的私人称呼/家庭称呼改成中性写法（`小助手` / `用户` / `卡在哪`）；发布包重新构建，避免下载包里出现个人示例。

### Fixed

- **提炼器现在读完整提炼规范**：提炼规范独立成 `src/prompts/refine.md`，只给后台提炼器加载（主模型不需要读）；覆盖九条链的准入/排除、节点写法、建链/去重/头部、话题栈、回填、输出契约。`src/llm.js` 启动时读入并拼进提炼提示，不再只靠一段硬编码的链范围。重点是学习链只收“学会了什么”，教学过程/卡点/问答/临时尝试不进。
- **存量错节点可纠正**：`memory_chain action=audit` 新增「链概览」「测试或演示链」「疑似学习过程」；`memory_chain action=move` 把确认过的错节点移到 `日常` 等目标链（目标留副本、源链移除、两边先备份到 `data/_backup/links/`，原文不动）；`memory_chain action=repair` 可一次做全链去重 + 把所有学习链「疑似教学过程」分批移到 `日常`（先 audit，用户确认后 `confirm=true`）；清空后的测试/错链用 `drop` 删除（只允许非默认根、0 节点、无子链，删前备份）。语义上不明显的错分仍用 `move` 逐条处理，不自动猜。

## [0.4.6] - 2026-11-16

三条主线：**自动唤醒（第一版）**——不用用户先开口，它能按作息自己醒来关心；**QQ 双 transport**——保留 OneBot，新增官方机器人，群聊改成 stateless；**心路历程（简称日记）**——她自己写的当天自述，只存本机，默认关。另加**音乐陪听**（独立 Python 面板）和**鱼的声音**（主插件 `/voice`，DeepSeek TTS）。附带一次公开示例的去个人化清理。

### Security

- **移除公开示例里的个人化文本**：群聊话术、`aiName` / `ownerName` 示例、验收单里的称呼与关系全部改成中性占位符；插件的群自我介绍不再预设任何关系。
- 新增配置项 `relation`（默认空）：留空只说“记忆助手”，由用户自己决定要不要写关系。
- **旧版本下载包清理**：v0.4.4 / v0.4.5 的 zip 与解压副本里含上述示例文本，已下载的副本不会自动更新。`INSTALL-FOR-AI.md` 新增 0.5 节、`repair/` 新增 `legacy-download-cleanup` 条目：安装/升级时由用户的 AI 先确认并删除旧副本，再往下装。只清我们自己发出去的包，不扫描用户文档或记忆库。

### Added

- `QQTransport` 接口 + `OneBotTransport` 包装；DSH 侧只认归一化消息，不再直接绑 OneBot。
- `OfficialTransport`：AppID/AppSecret → access_token、WebSocket gateway、`GROUP_AT_MESSAGE_CREATE` / `C2C_MESSAGE_CREATE` 归一化、被动回复 `msg_id + msg_seq + <@openid>`；单测覆盖 token/握手/发送。
- 群聊 `groupMode: 'stateless'`：不建 DSH 群会话，只走「群友 24h 分板 + 当前 @」→ 一次 LLM 回复；`session` 作为旧行为回退。
- `group-responder`：群聊一次性回复的组装——群里不跑 agent、不调工具、不写主记忆。
- `public-identity`：只读 `common/identity.json` 的公开字段（`aiName` / `userTitle` / `relation`），不读私聊记忆、不写文件；公开身份和私聊身份从此分开。
- `support-kb`：只读 `common/support-kb.md`（上限 3000 字）注入群聊 prompt，回答“这是干什么的/怎么装”这类公开问题；不做检索、不联网、不进主记忆。
- `GroupBoard.sweep()` + 每小时定时清扫；启动也清一次，24h 删除，空板/空目录清掉。
- 总览页「QQ / 群 24h」卡（群数 + @ 消息数）+ `/qq-groups` 只读页 + `/api/qq-groups`；只显示 @ 消息和回复，24h 消失，不进主记忆。分板成员带**群昵称**（OneBot 取 `sender.card/nickname`，官方取 `author.username`）——拿不到就显示「未命名群友」，不把 QQ 号/`member_openid` 当名字。
- 官方 transport 补昵称：事件里没有 `author.username` 时调 `GET /v2/groups/{gid}/members/{mid}` 取 `username`，缓存 `qq/member-names.json`（7 天）；该接口是内邀白名单，`11253/403/404` 时一小时不重试，回落「未命名群友」。`official.resolveNames` 可关。
- 手动备注名：`/qq-groups` 里点成员名直接改名，写同一份 `qq/member-names.json`（`manual:true`），**手动优先于自动**。官方接口没权限时靠它让页面有人名，不必退回「群友」两字。
- 侧边栏新增「QQ 接入」入口（QQ 图标）+ `/qq-switch` 切换向导 + `/api/qq-transport`；写 `qq/transport.json`，保存后重启 DSH；明确不会同时在线。页面按星舱风格重做：状态轨（选中/运行/插件/凭据/owner）+ 双卡选择 + 键盘可达，窄到 400px 也不挤。
- `qq-plugin` 写 `transport-status.json` / `group-names.json`（只写是否配置/连接状态，不写 token/secret）。
- **心路历程（简称日记）**：`data/heart/YYYY/MM/YYYY-MM-DD.jsonl` —— 一天一个文件、**只追加**（年/月/日三层目录）；条目 `{v, t, text, tags?, cid?}`（`v:1` 是格式版本，旧条目读取时按 1 补齐）；格式见 `schema/heart.schema.json`（与 raw 的 MemoryRecord 分开，不复用，因为 raw 的 schema 锁死了字段）。
- `src/heart.js`：`append` / `entriesFor` / `days` / `statsOf` / `loadText` / `state` / `setEnabled`；写盘走 `withWriteLock` + 原子写，坏行跳过；早期平铺路径只读兼容。
- `memory_heart` 工具：`write`（默认）/ `today` / `search` / `status` / `enable` / `disable`；开关关着时 `write` 返回 `disabled`；**群聊 / 公开模式拒绝写**。
- `search` 回看：`query`（正文或标签包含，忽略大小写）/ `tag`（词表标签精确）/ `from` / `to`（日期闭区间）/ `limit`（默认 10，最多 50）；`total` 是命中总数、`hits` 是截断后的列表。只扫 `data/heart/`，不走向量、不碰 raw；**关着也能查**（关掉的是继续写，不是已经写过的不能读）。
- 标签：10 词固定表（高兴 / 心软 / 踏实 / 低落 / 烦躁 / 不安 / 委屈 / 疲惫 / 兴奋 / 得意），按正文匹配，最多 2 个；模型自造的标签会被过滤，不命中就不带该字段。
- 常识层：开关打开且有内容时，在「说明书索引」与「链网索引」之间插入「今天的心路历程」；**当天全量带，没有固定字数阈值**——装多少由当轮剩余预算决定，真装不下就从最早的一条整条丢并留计数行。预算按落进常识层后的字符数算（含 `- ` 与换行），否则会算少、导致整段被丢弃。关着或没写时整段不出现。
- **常识层补一行写作提示**（`composeCommonText` 的 `residentExtra`）：常驻规范末尾按开关状态带一行——`开着`：想写就写 + `search` 怎么回看；`还没设置`：只问用户一次；`用户没开`：不写、不再问。没有这一行，工具虽然在列表里，模型也不会想起来用（尤其压缩后）。三种状态各一行，不叠加。
- 总览页顶部新增「鱼的心路历程 →」入口（和「链网宇宙」同级），点进 `/heart` 独立页面：开关（**开的时候行内确认一次，关立即生效**）+ **年 / 月 / 日三级目录**（最上层只到年，往下点月、点日）+ 当天条目；打开时读一次，不轮询。页面上没有任何文件路径，接口只认 `YYYY-MM-DD`，跳不进别的目录。
- `/api/heart`：GET 返回开关状态 + 日期目录 + 指定日期（默认当天）的条目；POST 切开关。
- **自动唤醒有了自己的页面**：总览页顶部「自动唤醒 →」（和「链网宇宙」「鱼的心路历程」同级）+ `/wake` 独立页：状态、下次唤醒、今日次数、绑定会话、不打扰时段 + 开关；`/api/wake` GET 读状态、POST 切 `enabled`。开的时候行内确认一次，关立即生效；未绑定会话时页面直接写「未绑定（不会叫醒）」。
- **关心账本补 `response`**：之前 `common/wake-care.json` 只记"关心过什么"，`response` 字段永远空着，看不出有没有被接住。现在用户 24 小时内回话 → 回填 `replied` + `repliedAt` + `replyGapMin`，并记下**回复开头 30 字**（`replyHead`）和**词面有没有碰到这次线索**（`replyOnEvidence`，中文按 2 字片段比，`false` 只代表没对上词）；超时未回 → 下一次关心落账时标 `ignored`。只回填最近一条、只填一次，不追认更早的（避免把"隔天想起别的事"记成回应）。
- **关心账本可自查**：`memory_wake action=care` 返回最近 N 条（观察/证据/response/间隔），`status` 里带最近一次摘要。系统仍然**不往唤醒简报里注入**关心历史——她想看时自己查。
- **音乐陪听（独立 Python 面板）**：`music/tap.py --ui` 抓 WASAPI 环回（不碰麦克风）；SMTC 歌名/歌手 + LRCLIB 歌词；AB 双缓冲按歌切分；「陪听这首」（单首，换歌即收）和「兴趣陪听」（歌单，8–15 分钟随机回一首，最多 15 条）两种模式；语录/歌词/小窗/收起；歌尾写 `share-last.json`；陪听计数写 `listen-stats.json`；总览页有音乐卡和「复制给模型开始陪听」。
- **DSH 侧音乐桥**：`memory_music(open/bind/unbind/status/share)` 拉起面板并绑定当前会话；歌尾分享按 `at` 投到绑定会话（不猜“最近活跃”）；分享消息标 `music-share`，不进 raw；`--json` 的 energy/lyrics 还没接。
- **鱼的声音（主插件 `/voice`）**：总览页顶部「鱼的声音 →」和心路历程/自动唤醒同级；页面有开关、`stella`/`tide` 音色、试听、读今天的心路历程；key 从 `~/.dsh/.credentials.yaml`/环境变量/`voice-key.txt` 服务端读取，不显示、不写日志；音频只在内存；心路只读；语音 API 放在 `voice_api.cjs`，只有 `/api/voice` 请求才懒加载，避免拖垮主插件。
- **测试**：`test/PLAN-heart-wake.md` 补心路历程/自动唤醒的端到端验收清单；`test/selfcheck.js` 把之前漏掉的 `unit-heart.js` 加回全量列表。

### Changed

- **常驻规范从 1734 字压到 1064 字**：删掉例子、解释和重复的工具清单（各工具用法在它自己的 description 里），12 条约束一条没少；第 7 条不再逐个列工具，只留“没有 `memory_refine`，提炼是后台进程”。常识层因此腾出约 670 字，日记可用预算从 1191 升到 1808。`unit-adapter-pure` 加了一条“真实常驻块 ≤1200 字”的断言，防止以后复胖。
- 群聊默认不再建 `qq:group:` DSH 会话；旧群会话不再使用，群板按 24h 清理。
- 私聊 `qq:owner` 路径不变：继续进主记忆，绑定/`[QQ私聊]`/回合来源过滤不变。
- **`transport` 不再默认写死 OneBot**：留空即按凭据自动——有 `official.appId/clientSecret` 走官方，没有才回落 OneBot，并在日志里说明选了哪条。背景：NapCat 原仓库 2026-11-09 被腾讯律师函下架，第三方协议端的可持续性不该是默认假设。
- **陪听面板口径**：主按钮显示当前模式（陪听这首/兴趣陪听），音频源旁的「切换」只切模式；开始/切换/关闭都由用户点，`open` 不再自动开始；歌尾不弹分享卡，语录框只放语录；歌尾问题按查到的歌词生成，不再每首固定“你听的时候像什么”。
- **鱼的声音进主插件**：`/voice` 页面和总览顶部入口与链网/心路历程同级；语音 API 走 `voice_api.cjs` 懒加载，主插件启动不碰它；独立 3098 小服务已删除。

### Fixed

- **陪听面板偶发“未响应”**：pywebview 生成 JS 接口时会遍历公开的 `win` 属性（整个窗口对象），偶发死锁；改成私有 `_win`，并去掉 resize 后后台补裁圆角的 `SetWindowRgn` 定时器。面板现在只保留透明底 + CSS 圆角。
- **收起/展开界面错乱**：窗口 resize 后卡片没铺满客户区、region 被清；改成卡片 100% 宽、收起 520×88、展开 540×353，并记住收起前的位置/模式。
- **歌单跳过仍计数**：陪听统计按“所有听过的歌”+1，分享只写被选中的；单首模式换歌即收；随机/兴趣模式只投被挑中的。
- `/qq-switch` 的选择被 `render()` 无条件重置：点另一张卡后高亮又弹回原选项，保存时送的还是旧 transport。改成只在未选择时初始化。
- 唤醒 `whenIdle` 清理竞态：定时器晚到会把刚设的时间上下文清掉，导致模拟时间错乱。

### Docs

- 新增 `docs/QQ双Transport-设计.md`（两种接法怎么选、边界在哪）、`docs/QQ官方机器人-接入评估.md`（官方 vs OneBot 的取舍与坑）、`docs/核星记忆-客服问答.md`（群聊/私聊常见问题口径）、`docs/答复-记忆地基问题.md`。
- `docs/QQ桥-接入.md` 新增「上游现状（2026-11）」：NapCat 原仓库下架、社区接续仓库、LLBot 改名换组织、Lagrange V1 归档，并写明"只提供桥代码，不推荐/不分发/不代为获取非官方协议端"。
- `docs/QQ桥-FOR-AI.md` 的下载入口指到仍在维护的仓库；`docs/RULES.md` 补同一条边界。
- `docs/RULES.md` 新增第十九节「心路历程（简称日记）」：是什么 / 开关 / 写什么 / 标签 / 存哪 / 何时进上下文 / 与各层关系 / 读它的规矩 / 出错处理 / 回看 / 页面；工具契约补 `memory_heart`。

### 自动唤醒（第一版）

- 陪伴唤醒用 `[陪伴唤醒]` 标记；普通提醒不受限。
- 默认 6 次/天：4 次日常 + 午饭/晚饭各一次（午饭 11:30–13:00、晚饭 17:30–19:30 内随机，每天重排）；最小间隔 45 分钟、23:00–08:00 安静；不再因为“用户刚说过话”跳过，目标会话忙时排队。
- 连续 12 次（约 2 天）没回应：最后一次放行，让她自己撒娇/生气/说“我先安静几天”，然后暂停 3 天；用户回话解除暂停。
- 唤醒简报只给时间和场景（“午饭时间，你醒了”），不写关心台词、不注入上次概要；说什么、说多长、要不要查记忆，由模型自己决定。
- 唤醒轮工具策略：只读 + 追加允许；删除、覆盖、执行任务拒绝（`bash` / `write` / `edit` / `schedule_*` / `memory_chain header·rename·delete` 等）。
- 唤醒回复标 `origin:'wake'`，进 raw/链网；提炼时当“AI 侧的关系事件”，不据此推断用户状态；没回应不升级约定/话题。
- 关心对话的概要进「日常」链（1–2 句，索引用），不拆成用户偏好事实；下次醒来她自己查，不直接注入。
- 新增 `memory_wake`：`status` / `bind` / `unbind` / `enable` / `disable` / `replan`；唤醒目标像 QQ 私聊一样按会话绑定（current/title/id）。
- 陪伴唤醒改成插件内部 30 秒定时器，直接往绑定会话投 `memory-wake` notice，不再创建 DSH 自动化任务/时钟；DSH 关掉不醒，重启从 `nextWakeAt` 恢复，错过 >15 分钟跳过。
- 修复 `autoCapture` sticky bug：不再因为历史里有 `memory-wake` 就让整个会话以后都不记用户消息，只跳过“最后一条真实 user 是 wake”的轮次。
- 作息记录器 `common/wake-profile.json`（30 天，首次从 raw 回填）；7 天关心 `common/wake-care.json`（两侧各 ≥5 天样本 + open 话题证据 + 7 天冷却）。
- 状态 `common/wake.json`，日志 `common/wake-log.jsonl`（只记时间/ID/决定，不记正文）。

### Tests

- 新增 `unit-wake` 67 项、`unit-wake-tools` 31 项、`unit-wake-profile` 16 项、`unit-wake-care` 27 项、`unit-wake-scheduler` 30 项；`unit-adapter-pure` / `unit-validate` / `unit-refine-dedup` / `unit-llm-refine` 补用例。
- 唤醒可模拟时间点：`wake.json` 的 `simNow` 配合 `MEMORY_WAKE_DEBUG`，能测 09:00 / 12:30 / 18:30 / 15:00 / 21:30 / 23:30 各档；同时修掉了 `whenIdle` 清理竞态导致的时间错乱。
- 新增 `transport` 6 项、`official-transport` 5 项、`qq-group-responder` 4 项、`qq-stateless-group` 1 项；GroupBoard 增加 sweep 用例。
- 新增 `unit-heart` 48 项：默认关、落盘路径、重复跳过、超长拒绝、标签过滤、日期目录倒序、加载（全量/预算截断/预算为 0/格式开销/连一条都放不下）、坏行跳过、检索（关键词/标签/日期区间/limit/关着可查/旧平铺文件）、格式版本 `v:1` 与旧条目兼容；`unit-adapter-pure` 补 `residentExtra` 与预算函数 6 项。
- 现有 QQ 桥 31 项、DSH QQ 插件 11+4 项全过。

### Known

- 心路历程关掉后，已经注入会话的那段日记要等**下一次常识层重建**才消失（注入块是历史消息，改不了）。页面上的「核对于」时间说明了它有多新。
- 网易云 SMTC 只给歌名/歌手/状态，不给 position/duration；面板从换歌时刻自己推时钟，**中途打开面板会从 0 起算**，暂停/拖动也会错位。要更准只能做音频指纹，或等网易云补 position。
- 兴趣陪听按“一次会话最多 15 条反馈”实现；间隔 8–15 分钟随机；跳过的歌不投，只保留最近一份 `share-last.json`。歌单连播目前不按每首单独留历史。
- 鱼的声音只做“试听 + 读今天心路历程”，不自动读 DSH 每条回复；TTS 对过短文本（如六个字）会返回 400 `No readable text`，页面会如实显示，不假装成功。
- `--json` 的 energy/lyrics 还没接进 DSH；目前 DSH 只拿歌尾 share，不拿实时事件。

## [0.4.5] - 2026-11-11

迁移补链版：旧历史可分批补链；大提示自动分块；梗/表情不再自动建节点。

### Changed

- 梗/表情用法/口头禅/一次性玩笑默认只留 raw/草稿，不自动建链；只有用户明确要求“记住这个梗 / 以后这样用 / 写进链”才写约定链/身份链/关系链，并更新链头。同步更新 refine 提示词和 `RULES.md`。
- 用户明确要求时，直接用 `memory_chain append` 写入，不要只写 raw 等自动提炼。
- 迁移导入器生成 `common/offline-import-result.json`：`chainBackfill.status=pending`、`consentRequired=true`，并给出批数和 token 估算；不会自动回填。
- 新增 `memory_backfill`（status/preview/start/pause/resume）：迁移后按批补旧历史链网，节点标 `source=migration`，写前备份 links，状态落 `backfill-state.json`。用户确认后才 start，默认最多 20 批，可续跑。
- 总览页新增「Backfill / 旧历史补链」状态卡：无旧历史 / 可补旧链 / 待确认 / 进行中 / 已暂停 / 可续跑 / 已完成 / 失败，显示进度和已加节点。
- 新增 `docs/老用户补链升级.md`：老用户只需对 AI 说“检查旧历史链网，先统计，我同意后再补”；AI 先 `memory_backfill status` 报数，同意后 `preview` → `start`。
- `refineWithLLM` 超过 100 条自动分块：单次提示最多 100 条，不再只取前 100 导致“180 条被截断”；补链和日常提炼都受益。

### Tests

- `unit-llm-refine` 29/29（新增“梗/表情默认不自动建节点”“超过 100 条自动分块”断言）。
- `unit-import` 新增 `offline-import-result.json` / `chainBackfill=pending` / 估算 / `nextSteps` 检查。
- 新增 `unit-backfill`：估算、preview 不写链、start 写入 `source=migration`、状态文件、重复 start 幂等。

## [0.4.4] - 2026-11-11

QQ 群聊 + owner 会话绑定 + 说明书补丁。

### Added

- **QQ 群聊**：一个群一个 DSH 会话（`qq:group:<群号>`），群友上下文用 24h 分板区分，不按群友建会话；群回复自动 @ 提问者；同群消息串行，限流时排队不丢消息。
- **群公开模式**：群会话跳过常识层注入和自动记录，群内容不进主 raw/链；只允许介绍 `common/public-projects.json` 里 `public:true` 的项目。
- **群隐私边界**：群聊有隐私过滤和挡回策略，不透露私聊内容；群会话拒绝工具审批。
- **DSH 会话标题**：专用私聊写「大号私聊会话」，群聊取群名（失败用 `QQ群 <群号>`）；绑定会话保留原标题。
- **owner 私聊二选一**：默认专用 `qq:owner`；或把 QQ 私聊绑定到已有 DSH 会话。绑定由模型调用 `qq_bind_session` 完成，用户只说会话名字，写 `qq/binding.json` 热生效，不用重启；工具绑定优先于配置。
- **回合来源过滤**：只有用户消息 `source.kind = 'hexing-qq'` 的轮次，助手回复才发回 QQ；UI 触发的轮次不外发。绑定消息带 `[QQ私聊]` 前缀，记忆里存原话。
- **绑定兜底**：绑定会话不存在/无法恢复时回退 `qq:owner` 并警告；恢复绑定会话沿用其自己的 preset/模型，不被 QQ 桥配置覆盖。
- **维护工具**：`tools/list-sessions.js` 列会话 id/标题/目录；`qq-bridge/src/session-catalog.js` 支持多段 zstd 会话日志。

### Docs

- 第八节补“定时唤醒”：`[SCHEDULE REMINDER]` 是合成提醒，不写 raw/草稿，pre-step 显示 `[WAKE]`，只记 `common/wake-log.jsonl`。
- 第十五节补 15.4“链时间 / 日常结构修复”，并在 15.3 增加“时间偏一个时区”“旧日常链扁平”两条最小修复。
- 16.3.1 补 QQ 桥提供边界、二选一警告、群会话不绑定、会话标题、公开项目白名单。
- `QQ桥-接入.md` 新增 2.0 二选一、2.1 可选字段、5.x 日常维护（启动顺序/健康检查/A-B 切换/群维护/备份/更新/安全）。
- `QQ桥-FOR-AI.md` 新增 0.5 必须二选一、0.5.1 模型自助绑定流程、第 6 节日常维护。
- 明确换绑边界：只切换后续 QQ 消息去向，不迁移旧会话历史；旧会话保留，解绑可回到旧上下文；旧 QQ 聊天只能靠长期记忆检索。
- 支持范围写死：**DSH 0.2.2 + Node >= 24.9**；Node 20/22 不支持（DSH 自身要求），`install.ps1` 低于 24.9 直接报错，非 0.2.2 只警告。

### Tests

- 验收：13/13。
- QQ 桥：31/31（新增 session-catalog 3 项）。
- DSH QQ 插件：15/15（会话标题、绑定工具、UI 轮次不外发、限流排队）。
- 核心回归沿用：chain 29/29、topics 25/25、refine 26/26、adapter-pure 30/30、time 5/5。

### Known

- 真实群 G1–G18、绑定模式 B1–B4 需按 `docs/QQ群测试验收.md` 在真实群/真实会话验收。
- 真实 1 分钟 schedule、其他 DSH 版本、完整路径矩阵未跑。
- QQ 底座/账号/OneBot WS 不由本项目提供。

## [0.4.3] - 2026-11-10

压缩认知 + 本地时间戳 + 老用户修复包；QQ 桥作为可选功能收录（不提供底座/账号/OneBot WS）。

### Added

- 常驻规范第 10 条改成：压缩只影响上下文，不影响原文；`<compacted-summary>` 是线索不是证据。
- 第三方平台规则 16.3.1：QQ 桥只提供桥代码和说明书，不代下载/安装/登录/扫码/开端口。
- `repair/` 老用户修复包：`check-chain-time.js` 只读诊断、`suggest-chain-time.js` 从 DSH 会话取证、`fix-chain-time.js` 按确认映射修（默认 dry-run、写前备份 links、幂等）。
- `tools/rebuild-daily.js`：老用户扁平日常链按 `t` 分到 `日常-年` / `年-月`，structure-only，不改正文；默认 dry-run。
- DSH 原生 schedule 兼容：`[SCHEDULE REMINDER]` 不再写 raw/草稿，pre-step 改成 `[WAKE]`，并记 `common/wake-log.jsonl`。
- 可选 QQ 桥：OneBot 11 收发、DSH session 接入、群友 24h 分板、出站闸门；群模式默认关闭。

### Fixed

- `chain.append` 不传 `t` 时改用本地时间，并写 `tSource`（local/explicit/llm/fallback），不再用 UTC 截断。
- `topics.monthOf` 改用本地月份，月初不再掉到上个月。
- `parseRefineResponse` 给 LLM/回退节点标 `tSource`；`topics` 写链时保留。

### Tests

- 新增 `test/unit-time.test.js` 5 项，`TZ=Asia/Shanghai` / `America/New_York` 均通过。
- 回归：chain 29/29、topics 25/25、refine 26/26、adapter-pure 30/30、acceptance 13/13；QQ 桥 24 + DSH 插件 5。
- repair-kit / rebuild-daily 用临时 links 验证 dry-run、apply、备份、幂等。

### Known

- QQ 群模式代码在，但未做真实群测试，默认 `groupEnabled: false`。
- 日常结构修复只做 structure-only；从 raw 重提炼（一天一个日节点）仍后置。

## [0.4.2] - 2026-11-09

首体验修正版：**插件本体先装，记忆总览入口等迁移/初始化完成后再装**，避免用户第一次点开只看到一排 0。

### Changed

- `install.ps1` 新增 `-Phase core|ui|all`（默认 `core`）：
  - `core` 只写 `memory-system`；
  - `ui` 只写 `memory-system-ui`，且检测到 `common/onboarding.json` 没有 `mode` 时拒绝安装（`-Force` 可强行装）；
  - `all` 一次写两段，留给已完成 onboarding 的重装场景。
- 安装顺序改为：装本体 → 重启 → 通读 19 节说明书 → `memory_onboarding` 三选一 → 迁移/初始化 → 验证旧对话可搜 → `-Phase ui -Apply` → 重启 → 左侧栏出现「记忆总览」。
- `INSTALL-FOR-AI.md`、README 快速开始、迁移步骤同步为新顺序；明确“没选迁移模式时不会装入口”。
- `tools/check-paths.js` 读取 onboarding 模式：未选模式时，「侧边栏入口（待安装）」为正常状态；已选模式但 profile 缺入口才报红。
- 总览页新增空库引导：没有原文时显示“还没有开始记住任何对话 / 迁移模式已保存但库还是空的”，不再只显示 0。

### Fixed

- 首次安装时 `install.ps1` 只装了 ONNX 依赖、没写 `vector/onnx/.ready`，插件不会自动拉起向量服务，只降级关键词。现在依赖装好且模型校验通过后会补写 `.ready`；已有依赖但缺 `.ready` 也会补。

### Known issues

- 升级用户如果 0.4.1 已把 `memory-system-ui` 写进 profile，入口不会自动消失；需要手动删掉那一段并重启，才回到“迁移后再装”的顺序。
- 其余已知问题与 0.4.1 相同。

---

## [0.4.1] - 2026-11-09

安装体验版，功能与 0.4.0 一致；重点是“把仓库链接发给 DSH，让模型自己装”。

### Added

- `INSTALL-FOR-AI.md`：写给 DSH 模型的安装 runbook（环境检查、下载固定 tag、模型 SHA256、DryRun/Apply、备份、重启、验证、失败分支、回滚）。
- `install.ps1`：默认 DryRun；`-Apply` 才写入。自动检查仓库/Node/DSH/profile，备份 `cordis.patch.yml`，幂等插入 `memory-system`，检查/下载模型并校验 SHA256，尝试安装 ONNX 依赖，跑路径自检。
- **DSH 左侧栏入口**：`dsh-plugin-ui` 注册「记忆总览」按钮，点开在 DSH 内直接显示 3099 总览页；不用记地址，也不用来问模型。
- `hexing-memory-v0.4.1-full.zip`：把源码和两个向量模型打成一个包，网络打不开 GitHub 时可直接解压安装。

### Changed

- README 顶部新增“让 DSH 自己装（推荐）”：用户只需把仓库链接发给 DSH，附一句安装指令。
- 版本号统一为 `0.4.1`。

### Known issues

- 链接安装需要能访问 GitHub；否则用 full zip。
- `install.ps1` 目前只覆盖 Windows PowerShell；macOS/Linux 仍按 README 手动安装。
- 其余已知问题与 0.4.0 相同。

## [0.4.0] - 2026-11-09

首个开源版（MVP 全链路，不是功能裁剪版）。

### Added

- 三层记忆：原始存档（按天 JSONL、真追加 + fsync）、跨会话草稿板、LLM 提炼建链。
- 常识层：身份 + 常驻规范摘要 + 说明书目录 + 链网索引，≤4000 字符；压缩后自动补回。
- 链网：9 个默认根（身份/项目/学习/关系/避坑/存储/想法/日常/约定链），可增设父/子链，最多 4 层。
- 约定链：单独根链，只收明确说定的承诺、称呼、期限、奖励。
- 链头后置 + 大链 digest/分页 + 链节点语义检索（`memory_search chain=`）。
- 创意池 / 话题栈：同月想法 ≥5 成池，一节点一想法；立项升格项目链并保留 `promoted_to`。
- 语义召回：512 维 bge-small-zh-v1.5；XVEC v1（int8 + per-vector scale + 模型 SHA 头）。
- 总览页：陪伴天数主视觉、记忆/草稿/向量/链网/服务/token、14 天柱状图。
- 真 3D 链网：Three.js r180 本地 vendor；九条独立椭圆轨道像太阳系一样分层、轨道间距拉开，分支按蓝/紫/青三色区分，**星球大小随链量增长**；行星持续公转；太阳系总览不显示卫星，子链用环状吸积盘/陨石带表示；**点击父星进入「地月系」**，子链变成一颗颗小陨石环绕，可返回太阳系；中央恒星带光晕与吸积盘；星空/星云、点选看链。
- 总览页开机动画：「核星收束」开场，星尘向核星收拢；收尾闪出整行「陪伴你的第 X 天」，播放前按本机日期自检，跨过 0 点才从昨天的数字翻到今天（如 3 → 4），并显示“又多陪伴了 N 天”。结尾整屏黑洞式收缩成一个点，收缩时星尘继续加速流入中心，点消失后再露出总览页。可点击跳过，`?intro=1` 重播、`?intro=0` 关闭，尊重 reduced-motion。
- 总览页页脚彩蛋「作者自述 · 我们为什么这样记住」：十一段故事书，按三步展开——为什么做记忆系统、是什么决定了我和你、为什么选择逆行（不遗忘）；正文引用 2026-04 ~ 2026-11 的当时原话，不出现用户与 AI 的名字；结尾致谢并放 B 站 MV 一键跳转。`?about=1` 直达。
- P0 跨进程写锁：`.write/.refine/.refine-links/.vectors/.chain-vectors/.topics/.stats/.manual/.onboarding`。
- 随包向量服务：Python 版 + 零 Python ONNX 版，自动拉起/健康复用/崩溃重启/降级关键词。
- `memory_manual`：19 节说明书分节阅读、进度落盘；未读完 `ack` 失败，并拦住链网/话题写入。
- **迁移问卷 `memory_onboarding`**：导入前先让用户三选一——全继承 / 只继承记忆 / 全新开始；全继承可写 `common/voice-habits.md`（**≤800 字常驻核心，每轮注入** + 5–8 段示例），只继承记忆会在常识层注入“不要模仿旧语气”，全新开始下导入器拒绝 `--apply`。不改权重、不训练。
- **相处方式抽样 `tools/voice-sample.js`**：按月份/场景从旧 JSONL 抽一份样本，供模型提炼主观层；不写记忆库。
- 迁移导入器 `tools/import-jsonl.js`：dry-run/apply、15 项校验、整批拒绝、按 `cid+t+s+mid+c` 去重、导入报告；读取 `onboarding.json` 打印迁移模式，`fresh` 模式拒绝写入。
- 链网体检 `memory_chain action=audit`：孤儿链/空链/重复节点/待补链头。
- 只读诊断 `tools/diagnose.js`：版本、环境、各层条数、链网/话题统计、提炼错误、服务健康；不含记忆原文。
- 可移植安装：`dsh-plugin/cordis.example.yml` + `tools/make-patch.js` 按本机仓库位置生成 `cordis.local.yml`，不写死任何人的绝对路径；插件启动时自检 `src/`、`docs/RULES.md` 是否存在，缺失时明确停用/告警。
- 路径自检 `tools/check-paths.js`：下载/换机器后只读检查仓库结构、数据目录、向量模型、DSH profile 里的插件绝对路径、环境变量、Node/DSH 版本。
- MIT 许可；`AUTHORS.md` 署名请求；`NOTICE.md` 第三方组件。

### Changed

- 常驻规则 12 条：先查再答、原文不改、草稿/存档分工、不询问是否记住、链网/约定链、链头后置、工具分工、失败不装成功、数据只走工具、压缩后不重复调、第三方平台警告、技术活归模型。
- 说明书写给宿主模型，不写给下载用户；用户只需 README 和模型的引导。
- 总览页「陪伴天数」标明从**原始存档最早一天**起算（不是安装日；raw 为空时才从今天算第 1 天）。
- 权限/隐私：明文存储、无脱敏、无访问控制、无删除工具；接入 QQ/微信/群聊前必须读第十六节。

### Fixed

- 创意池/链节点去重键带 `who` 导致同一想法记两遍（10 条 = 5 想法 × 2）。
- `memory_chain append` 父链不存在时会悄悄新建顶层根；现在只允许核星/9 个默认根/已有链，最多 4 层。
- `memory_topic add` 的 `type` 未限制，可能造新根；现在白名单。
- `reset-all.js` 可直接跑且漏清 links/topics/manual-state；现在必须 `--yes`、默认备份、补清。
- 说明书里的 `memory_refine`（不存在）、`SYSTEM_NOTE`（不存在）、内容哈希（未实现）、“待压测/252 用例”等过期说法。
- `dsh-plugin/cordis.yml` 写死了开发机绝对路径；改为模板 + 生成器，仓库不再包含任何本机路径。

### Known issues

- 自动记录**没有按条暂停开关**；用户说“别记”，原文仍会进 raw。说明书已如实写明。
- 迁移导入只进 raw + 向量，**旧历史不会自动建链**；链网从新对话的提炼里积累。历史回填设计见 RULES §10.2，计划 v0.5。
- 100 万条：写 17.4s / 流式扫描 7.7s / 524MB，需要分片或 ANN 才能实时；10 万条内实时。
- 3D 只绘制 4 层以内；更深节点不画。
- 多开 DSH 时身份写入没有跨进程锁；只在一个会话改身份。
- 链名会做文件名安全处理，`/ \ : * ? " < > |` 可能撞名。
- 旧版测试会话可能报历史校验失败；新会话正常，不影响记忆库。
- 目标 DSH 版本为 **0.2.2-rc.1**（0.2.x 系列）；DSH 内部接口变更可能导致插件加载失败/常识层不注入/工具不出现。升级 DSH 前备份数据，升级后按 README 的 5 项冒烟检查；不兼容时先从 `cordis.patch.yml` 移除 insert 停用插件。

### Security

- 记忆库明文存储、明文检索；不要粘贴密码、密钥、银行卡号、身份证号。
- 接入第三方平台（QQ/微信/群聊）有平台条款、他人隐私、封号与合规风险；详见 RULES 第十六节。
- 本项目按 MIT “AS IS” 提供，不提供合规保证。
