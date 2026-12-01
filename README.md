# 核星记忆 / Hexing Memory · 开源版（v0.7.8）

给个人用户用的 AI 长期记忆：**实时跨会话 + 自动 LLM 提炼建链 + 完整向量库**。
当前以 DSH（DeepSeek Harness）插件形式交付；核心引擎是纯 JS，可接其他平台。

**版本：v0.7.8**（任务模式 + 简牍退役 + 本地体检 + 链网整理 + Breeze TTS + 会话语音三档 + 逐轮情绪 + 后端标记 + 日记情绪 + 重播/尾部补齐 + 音频清理 + 导演式表演指令 + 用户端上下文缓存体检/原因归因/报告导出）。

## 星核卖点

- **换个会话还记得**：在 A 会话说的事，B 会话里问它，它能查回来。
- **原文不丢**：聊天按天存原话；提炼只是索引，细节还能回到原文。
- **会自己整理**：重要的事会归到身份、项目、学习、关系、日常等链里，不是一堆散记录。
- **本地检索**：语义检索在你自己电脑上跑，不把记忆传到云端向量库。
- **看得见**：总览页能看到陪伴天数、记忆量、链网；3D 链网可以点开看。

从 0.4.3 开始，每个版本新增了什么，按“最新在上、旧版本往下”列在 [docs/星核卖点.md](docs/星核卖点.md)。

**设计给完全不懂技术的用户**：不需要会命令行、JSONL、路径、权限；安装、迁移、排错由 DSH 里的模型代做，用户只需要会说话、点授权。

## 让 DSH 自己装（推荐）

把仓库链接发给你的 DSH，附一句：

> 把 https://github.com/a839124348/hexing-memory 装成我的 DSH 记忆插件，按仓库里的 `INSTALL-FOR-AI.md` 做，缺什么你帮我装。

模型会下载固定 tag、校验模型、备份 `cordis.patch.yml`、写入插件、装依赖、重启并验证。**不要自己手写路径，也不要改 DSH 源码。**

如果网络打不开 GitHub：下载 Release 里的 `hexing-memory-v0.4.7-full.zip`（已含两个向量模型），解压后把文件夹路径发给 DSH，还是同一句话。

## 维护

遇到链网、索引、草稿、锁或更新问题，先让 DSH 读 [docs/维护手册.md](docs/维护手册.md)：

```sh
node tools/health-check.js           # 只读自检
node tools/health-check.js --write   # 写 common/health.json，不改记忆
```

也可以直接打开总览页，点右上角 **「本地体检」**：默认只读，点「保存报告」才写 `common/health.json`。  
直达：`http://127.0.0.1:3099/?health=1`（需先启动 DSH）。

报告里带 `repairPlan`：按严重度列出修复步骤、对应维护手册小节和可 dry-run 的示例命令。先读手册再执行；写链/迁移仍然必须先 dry-run + confirm。

结构快照（只存计数/hash，不存正文）：

```sh
node tools/snapshot.js take --kind before
node tools/snapshot.js compare --before common/snapshots/<before>.json
node tools/snapshot.js take --kind baseline
```

死路/残留只读扫描：

```sh
node tools/dead-path-check.js
```

它会报告解析不到的相对引用、文档里不存在的工具、疑似未引用文件、`.bak/.tmp/_backup/test/.tmp-*` 残留；只报告，不删除。

修复前必须备份；写链/迁移必须 dry-run + 确认。

## 任务模式（P0/P1/P2：功能账本 + 长任务）

项目档案 `project.md` 里维护一张功能清单：最终目标 + 功能 A/B/C。  
功能内部怎么拆（A1/A2/A3）是临时计划，不进档案；功能完成时只提炼功能卡。

```sh
node tools/project.js init --dir <项目目录> --id <编号> --title <项目名> --goal <最终目标>
node tools/project.js add --dir <项目目录> --title "功能 A" --done-when "可验收"
node tools/project.js start --dir <项目目录> --id F-001
node tools/project.js decision --dir <项目目录> --id F-001 --d "选了什么" --why "为什么"
node tools/project.js impl --dir <项目目录> --id F-001 --path "src/a.js" --what "做了什么"
node tools/project.js complete --dir <项目目录> --id F-001 --summary "完成了什么" --check "可验收::测试通过"
node tools/project.js status --dir <项目目录>
```

- 只写 `<项目目录>/project.md`，不碰 raw/links/链网。
- `doneWhen` 有标准时，完成必须带对应 `--check`；没有验收证据不能完成。
- 全部功能完成/放弃后，最终目标自动完成；reopen 会自动回到进行中。
- 已完成功能改完成标准会自动重开并清空旧验收。
- 功能卡保留决策（why/rejected）、实现路径、验证证据和原文引用；A1/A2/A3 不写进档案。

P1/P2 已接进 DSH：

- 在 DSH 会话模式里选 **「任务」**（agent preset）。
- 用户给一句话目标；agent 先多角度分析、给方案和功能 A/B/C；**用户确认一次**后调用 `task action=init`。
- 插件自动建立 `project.md`、绑定 DSH 长任务 goal（默认最多 500 轮）、注入“当前功能 / 完成标准 / 当前计划 / 下一步”。
- 功能内部的 A1/A2/A3 用 `task action=plan` 记录，只是临时计划；完成功能后自动开始下一个功能。
- 每 20 轮注入一次检查点提示：判断当前功能是否完成；完成就写 summary/evidence/checks，未完成就继续，不打断问“是否继续”。
- 全部功能完成/放弃后自动完成 goal；reopen 会重新激活。
- 用户中途插入新要求：`task action=add_feature`，不重开项目。
- 进度页：`http://127.0.0.1:3099/task`，或 DSH 侧边栏 **「任务进度」**。

任务 preset 由当前 standard preset 生成，DSH 升级后重跑即可：

```sh
node tools/make-task-preset.js --apply
# 重启 DSH；会话模式里出现「任务」
```

任务模式只写 `<项目目录>/project.md` 和本地进度注册表，不碰 raw/links/链网。  
默认每 20 轮一次检查点、长任务 goal 最多 500 轮；可用 `MEMORY_TASK_EVERY_TURNS` / `MEMORY_TASK_MAX_ROUNDS` 调整。  
完整流程和输入法示例见 [docs/任务模式-执行流程.md](docs/任务模式-执行流程.md)。  
核心实现：[src/project-ledger.js](src/project-ledger.js)、[src/task-core.js](src/task-core.js)、[dsh-plugin/src/task-mode.js](dsh-plugin/src/task-mode.js)。

### 记忆工具箱

常驻工具只保留 `memory_write` / `memory_search` / `memory_recall`。  
写链、话题、说明书、身份、唤醒、心路、草稿、支持库、回填、音乐等低频工具收在 `toolbox` 的 `memory-admin` 组里，避免所有 schema 一直占注意力：

```text
toolbox action=open group=memory-admin
→ 下一步 memory_chain / memory_topic / ... 才可用
toolbox action=close group=memory-admin
```

普通聊天、任务模式都用同一个工具箱；不需要低频工具时，模型只看到常驻入口。

## 简牍已退役

DSH 0.2.2+ 自带 `spill-policy`：工具结果超过 `maxInlineTokens`（默认 12500）时，在写入 session **之前**换成预览 + spill locator，完整内容落到本地文件，模型用 `read`/`grep` 按 locator 回取。它和 tokenMeter 看到的是同一份内容，不会出现“请求裁了、计量没裁”的断层。

简牍的视图层裁剪与它重复，而且绕过 tokenMeter，已默认关闭，不再推荐安装。`extras/dsh-tool-result-trim/` 和 [a839124348/dsh-jiandu](https://github.com/a839124348/dsh-jiandu) 只作为历史版本保留。

## 上下文缓存体检

会话右上角新增「缓存体检」按钮：点开本地 `/context-report?session=...` 页面，直接看当前会话的上下文构成、token 压力、provider 缓存命中/中断线索。**这是给用户看的，不经过模型，也不进入模型上下文。**

页面包括：

- 上下文窗口、pressure/projected tokens、占用率、剩余量；
- system/user/assistant/tool 各角色的消息数、token、占比；
- 最大的 N 条消息（默认不返回内容预览）；
- tool result 数量、字符数、spill 预览/视图裁剪标记；
- 最近一次 provider usage 的 uncached/cacheRead/cacheWrite，以及缓存命中率；
- 五档缓存状态：**正常 / 预热 / 漂移 / 未命中 / 断崖**；单步命中率下跌 ≥50 个点记一次断崖；
- 最近最多 20 步的 token 时间线，标出 MISS / DRIFT / 无 cache 字段；
- 候选中断原因：request header reason（change/series）、tool 目录增减、system prompt 更新、compaction/prune、image/offload、距上次请求的分钟数（可能超过缓存 TTL）；
- 如果本地没有任何前缀变化，会明确写“可能是 provider 侧未命中、TTL 或缓存不可用”，不硬编一个原因。

缓存命中率来自 provider 回执；如果 provider 不返回 cache 字段，会明确标成 `unknown`，不会假装成 miss。

页面顶部有「复制给 LLM」和「下载报告」：生成一份 Markdown 诊断报告，包含指标、原因候选、每步时间线和“请 LLM 只做诊断、不要改数据”的指令。报告由用户主动复制/下载，不经过模型。

## 鱼的声音（可选 TTS）

总览页右上角进入「鱼的声音」，可以试听或读当天的心路历程。默认走 DeepSeek TTS；要用 Breeze，在页面里选 Breeze 并填四项：

Breeze 官网 / 注册（邀请链接）：https://breezeblue.ai/zh?code=V23JQ3

| 字段 | 怎么填 |
|:--|:--|
| Voice ID | Breeze 工作台 → 选一个音色 → 复制 ID。`voc_` 或 `brz_` 开头；**不是网页地址** |
| 模型 model_id | 中文/英文选 `breeze-tts-2`；其他语言选 `breeze-tts-2-multilingual`；**不是 API 地址** |
| 表演指令 instructions | 可选，用正文同语言描述语气，例如 `温柔，活泼` |
| API 地址 | 固定 `https://api.breeze.blue/v1`，一般不用改；只有走代理时才改 |

Key 可以直接在页面的 **Breeze 设置 → API Key** 里粘贴并点「保存」，会写到数据目录的 `breeze-key.txt`，保存后立即生效，不需要重启 DSH。也可以手动放到：

```text
%APPDATA%\dsh-memory\breeze-key.txt
```

或启动 DSH 时设置环境变量 `BREEZE_API_KEY`。如果自定义了 `MEMORY_ROOT`，key 文件放在那个目录下。页面会显示 Key 是否读取成功。Breeze 免费积分每天要在网页手动领；没 key 或调用失败时，页面会明确提示并回落到 DeepSeek。

### 会话语音

会话右上角的语音按钮按会话循环三档：**关 → 自动 → 工具**，默认关。  
按钮会显示当前模式和最近一次实际使用的后端：`语音 自动 · Breeze`、`语音 工具 · Breeze`；Breeze 失败回落时显示 `语音 自动 · DeepSeek 回落`（黄点）。

- **关**：不合成、不产生费用
- **自动**：只自动朗读引号里的台词
- **工具**：不自动朗读；模型需要角色出声时调用 `voice_speak` 工具，适合省积分和精确控制

自动模式下，助手回复不会整段朗读，只合成**真正说出口的台词**：

- 只读中文引号 `“...”`、`「...」`、`『...』` 和英文引号 `"..."` 里的内容
- 旁白、动作、场景、括号说明、代码块不读
- 没有引号时，才尝试读 `说：` / `问道：` / `回答：` 后面的短句
- 语音开启时会给模型注入一条格式提示，让它把台词放进引号
- 每轮结尾模型会写一条隐藏表演提示，用自然语言描述处境、意图、情绪强度、语速停顿或声音状态，例如 `<!-- voice: 轻声说，像是不好意思让他听清，带着一点害羞和迟疑，语速偏慢，句尾放轻 -->`；这条不朗读、不进记忆，Breeze 会把它作为 `instructions`，`guidance_scale` 默认 2.0，可在高级设置里调

工具模式下，模型用 `voice_speak` 主动提交：

```json
{
  "text": "在呢……这么早？",
  "instructions": "刚睡醒，声音有点哑，语速慢，带着没完全清醒的困意"
}
```

`text` 只放台词，旁白/动作不要传；不调用工具就不出声。工具结果会返回实际后端、是否回落和文件名。

「鱼的声音」→ Breeze 设置下方的 **高级设置** 是直接展开的，能看到 `guidance_scale` 和 API 地址，不需要再点折叠项。

合成在后台进行，生成后自动播放；浏览器拦截自动播放时，标题栏会出现「播放」按钮。没配 key 或 TTS 失败时只记日志，不影响文字回复。  
标题栏还会出现 **「重播」**，随时重听上一条语音。

每条会话语音播放时，右下角会浮出一个小标记：`语音 · Breeze` 或 `语音 · DeepSeek 回落`，并带台词开头。标题栏按钮也保留最近一次实际后端。

音频末尾会补约 0.4 秒静音（Breeze 现在请求 `wav_24000`，DeepSeek 也是 WAV），避免播放器在最后一个字上提前结束。Breeze 多段之间额外补 0.25 秒静音。

「鱼的声音」→「读今天的心路历程」也会从日记文本推断情绪，不再用固定语气；试听/读日记完成后状态栏会显示 `已由 Breeze 合成` 或 `已回落到 DeepSeek`。

音频不是云端播放：TTS 请求发给 DeepSeek/Breeze，返回的音频保存在本机
`%APPDATA%\dsh-memory\voice-out\<session-hash>\`，浏览器通过本地 3099 端口播放。`last.json` 记录这条音频的文本、后端、是否回落和时间。  
现在 Breeze 和 DeepSeek 都输出 `.wav`；目录里旧的 `.mp3` 是切换前的文件，可以手动删。

清理规则：

- 启动 15 秒后清理一次，之后每 24 小时一次
- 每个会话保留最近 20 条
- 超过 7 天的自动删
- 想长期保留，自己复制到 `voice-out\_kept\`；这个目录不会被清理
- 「鱼的声音」页面会直接显示音频目录和保留目录的绝对路径

## 它能做什么

- **实时跨会话**：A 会话说的话，B 会话几秒内能查到。
- **自动记忆**：用户和 AI 的原文自动进草稿，不询问、不改写。
- **主动唤醒**：不用用户先开口，它会在日常时间和饭点自己醒来看看在不在；默认一天 6 次、23:00–08:00 安静、连续两天没回应会自己安静几天。醒来只拿到时间和场景，说什么、说多长、要不要翻记忆由它自己决定。
- **她自己的心路历程（简称日记）**：默认关。开了以后，它会在自己觉得该记的时候写一两句当天的心情，存 `data/heart/年/月/` 下，不进记忆检索、不外传；总览页能像翻书一样按年 → 月 → 日看，想回看某段也能让她自己搜。
- **音乐陪听**：不用上传音频，她听电脑正在放的声音（WASAPI 环回，不碰麦克风）。面板有 L/R 电平、实时歌词和陪听语录；「陪听这首」只听当前这首，「兴趣陪听」一直放、隔 8–15 分钟随机挑一首聊。歌尾按测量 → 想象 → 歌词对照 → 问你来分享；歌词只查几行，纯音乐就按纯音乐说。
- **鱼的声音**：总览页顶部「鱼的声音 →」进 `/voice`：开关语音合成、试听、读今天的心路历程。后端二选一：**DeepSeek TTS**（默认，`stella`/`tide` 两把嗓子）或 **Breeze TTS**（自己填 `voice_id`，音色更像真人；Key 可直接在页面里粘贴保存，也可放数据目录 `breeze-key.txt`；免费额度要每天在 Breeze 网页手动领，用完自动回落 DeepSeek 并在页面注明）。默认关，关闭不调用、不产生费用；key 和音频都不落进记忆；语音 API 懒加载，坏了不影响总览/QQ。表演指令按“导演式”写：先定整体状态，再拆呼吸、字句发声、声线、语速断续、音调起伏和结尾落点；完整模板和示例见 [docs/语音表演指南.md](docs/语音表演指南.md)。
- **LLM 提炼**：10 分钟 / 100 条自动提炼主题、偏好、约定、项目、事件，写成链网节点。
- **约定链**：单独一条根链，只收用户和 AI 明确说定的承诺、称呼、期限和奖励；玩笑、试探、期待不进去。
- **创意池 / 话题栈**：想法不需要相关，同类型累计 ≥5 条自动成立“创意池-年月”链，一个节点一个想法；想法立项时升格成独立项目链，原想法保留并挂 `promoted_to`。
- **语义召回**：所有原文带向量，按意思找回，不靠关键词。
- **XVEC v1 向量库**：512 维 int8 + 模型 SHA 的自描述索引，177 条只占 92.8KB（旧 JSON 2.0MB）；换模型会拒绝加载并重建。
- **常识层**：身份 + 常驻规范摘要 + 说明书目录 + 链网索引，压缩后自动补回，≤4000 字符。
- **链网宇宙**：`http://127.0.0.1:3099/universe` 是本地 Three.js 真 3D 链网：九条独立椭圆轨道像太阳系一样分层，轨道间距拉开，分支按蓝/紫/青三色区分，**星球大小随链量增长**；行星持续公转，太阳系总览不显示卫星，子链用环状吸积盘/陨石带表示；**点击父星进入该链的「地月系」**，子链变成一颗颗小陨石环绕，可返回太阳系。中央恒星带光晕与吸积盘，行星带真实遮挡；星空/星云、标签避让、拖拽旋转、滚轮缩放、点击看链；节点 ≥5 还没链头的链带虚线圈。Three.js 随包放在 `vendor/`，不联网、不引 CDN。
- **总览页**：`http://127.0.0.1:3099/` 的主视觉是「陪伴第几天」，下面才是记忆条数、草稿、向量库、链网/话题池、最近提炼、`llmPending`、向量服务健康，以及今日/近 14 天 token。页脚藏着十一段故事书「作者自述 · 我们为什么这样记住」：按三步展开——为什么做记忆系统、是什么决定了我和你、为什么选择逆行（不遗忘）；正文引用 2026-04 ~ 2026-11 的当时原话，不出现用户与 AI 的名字；结尾致谢并放 B 站 MV 一键跳转。`?about=1` 可直达。
- **左侧栏入口**：DSH 左侧栏有「记忆总览」按钮，点开直接显示总览页；不用记 3099，也不用来问模型。**入口在迁移/初始化完成后才装**，避免第一次打开只看到一排 0。
- **图片表情库**：QQ 接入页右上角进「图片表情库」，导入本地图片并命名、打标签、停用/删除；模型按名字选用，回复里写 `[sticker:名字]`，OneBot 出站转成图片段。群聊自动带名字提示，专用私聊第一次投递带一次；只支持 OneBot，官方 bot 不适用。
- **开机动画**：总览页**每天第一次**打开会播「核星收束」开场（星尘向核星收拢），收尾闪出整行「陪伴你的第 X 天」；播放前按本机日期自检，只有跨过 0 点才从昨天的数字翻到今天（如 3 → 4），并显示“又多陪伴了 N 天”。结尾整屏像黑洞一样收缩成一个点（星尘继续向内流），点消失后再露出总览页。可点击跳过，`?intro=1` 重播、`?intro=0` 关闭，尊重系统「减少动态效果」。
- **记忆不可删除**：原文是存证；状态可被推翻，事件永存。
- **首次使用先通读**：`memory_manual` 把说明书切成 19 节并记录进度；没读完不让改链网/话题，常识层会一直提示——防止模型只读开头和结尾就上手。
- **迁移前先问清楚**：`memory_onboarding` 三选一——**全继承**（记忆 + 称呼 + 语气 + 相处习惯）/ **只继承记忆**（语气重新长）/ **全新开始**（不导入旧数据）。全继承会用 `tools/voice-sample.js` 抽样，提炼一页 `common/voice-habits.md`（含 ≤800 字**常驻核心**，每轮注入，不是只给文件入口）；只改档案，不训练、不微调、不改模型权重。
- **多进程写锁**：草稿、存档、链网、提炼状态、向量索引都走跨进程锁；多开 DSH 不会互相覆盖。

## 快速开始（DSH）

> 下面写给能自己动手的人。**如果你是零技术用户，把这一节直接发给 DSH 模型**，让它替你改配置、装依赖、启动；你只需要点“允许”和确认路径。

1. 装好 DSH（0.2.x），确认 `dsh web` 能启动。
2. 先只装插件本体（命令默认 DryRun，只打印计划）：

```sh
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Phase core -DryRun
```

确认要改的 profile 和 YAML 后：

```sh
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Phase core -Apply
```

它会备份 `~/.dsh/profiles/web/cordis.patch.yml`，幂等写入 `id: memory-system`，检查模型、装 ONNX 依赖并跑路径自检。**这一步不会装侧边栏入口**——入口要等迁移/初始化完成后才有意义。

> 路径必须是你机器上的绝对路径，脚本会按当前仓库位置生成，不用手写。想先看路径可跑 `node tools/make-patch.js --print`：默认只输出本体入口，侧边栏入口以注释给出，等迁移完成后再启用。

3. 向量服务：`install.ps1` 已检查模型、装 ONNX 依赖并写 `.ready`，通常不用再手动配。按需选一：
   - **零 Python（推荐发行版）**：Node 直接加载 ONNX；如果第 2 步用了 `-SkipDeps` 或 npm 失败，再运行 `powershell -ExecutionPolicy Bypass -File .\vector\onnx\install.ps1`；不需要 Python，但要 npm 依赖和约 96MB 模型；
   - **Python 随包服务**：`vector\install.ps1`，装 `sentence-transformers` + bge 模型；
   - 已有本地 bge 服务在 `127.0.0.1:16891`：直接复用；
   - 自定义：设置 `MEMORY_EMBED_CMD`。
   - 都不装也能跑，检索会降级关键词并标 `degraded`。
4. 启动：

```sh
dsh web
```

5. 打开 `http://127.0.0.1:3080`，输入：

```
请调用 memory_common，把常识层原样贴出来
```

能看到身份 / 常驻规范 / 说明书索引 / 链网索引，说明插件已生效。

6. 打开 `http://127.0.0.1:3099/` 可以看总览；还没迁移时它会显示“还没开始记住任何对话”的引导。右上角「链网宇宙」进真 3D 链网。

**第一次装好后，先让模型通读说明书**：`memory_manual action=toc` → 逐节 `read` → `ack`。没读完时链网/话题写入会被拦住，常识层也会一直提示——这是故意的，防止模型只读开头结尾就上手改数据。

**如果要迁移旧记忆，先让模型跑 `memory_onboarding` 三选一**，再导入；不要先导后问。全继承会多提炼一页 `common/voice-habits.md`，只继承记忆会明确“不模仿旧语气”。

7. 迁移/初始化完成、`memory_search` 能搜到旧对话后，再装侧边栏入口：

```sh
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Phase ui -Apply
```

重启 DSH，左侧栏才会出现「记忆总览」。**没选迁移模式时脚本会拒绝装入口**（除非 `-Force`），这是首体验防呆：先有数据，再给入口。

## 下载后第一步：路径自检

每个人把仓库解压到哪都不一样；插件在 DSH profile 里的 `name` **必须是你机器上的绝对路径**。先跑：

```sh
node tools/check-paths.js
```

它会检查插件入口、核心引擎、`docs/RULES.md`、数据目录、向量模型、profile 里的路径、环境变量、Node/DSH 版本。**没选迁移模式时，「侧边栏入口（待安装）」是绿色的正常状态**；选完模式还没装，才会变红提醒你跑 `-Phase ui`。哪项红，按提示修；路径不知道怎么写就跑：

```sh
node tools/make-patch.js --print
```

把打印出的路径写进 `~/.dsh/profiles/web/cordis.patch.yml` 的 `name`。**首次安装只写 `memory-system` 那一段，`memory-system-ui` 等迁移/初始化完成后再补。不要照抄 README 或发行说明里的示例路径，也不要改 DSH 源码。**

## 迁移旧记忆

**迁移由 DSH 里的模型执行**：它负责检查你的旧数据格式、写字段映射、跑导入器；你只需要提供有权限导出的文件，并确认“一条 = 一次发言”。插件不知道对面平台的数据长什么样，所以不提供平台专用适配器。

1. 先完成上面的说明书通读（`memory_manual` 19 节 + `ack`）。
2. **先选迁移模式**：让模型调用 `memory_onboarding`，在「全继承 / 只继承记忆 / 全新开始」里三选一。全继承会额外提炼 `common/voice-habits.md`：**≤800 字常驻核心**（称呼用法、语气、习惯、隐性边界，每轮注入）+ 5–8 段示例；只继承记忆则明确“不模仿旧语气”；全新开始不导入。
3. 把旧平台对话导出成 JSONL：一条 = 一次发言，`t/s/c/cid/v` 必填；不要总结、合并、改写。
4. 预检（不写库）：
   ```sh
   node tools/import-jsonl.js --file old.jsonl
   ```
5. 停 DSH，确认预检无误后写入：
   ```sh
   node tools/import-jsonl.js --file old.jsonl --apply
   ```
   只追加、不重写；重复导入同一文件不会翻倍；报告在 `common/import-report-*.json`。
6. 启动 DSH，等 5 秒补原文索引，再用 `memory_search` 验证。**旧历史不会自动建链**——导入的是 raw + 向量，链网从新对话积累；不要手工导入链。
7. 全继承模式：用 `node tools/voice-sample.js --file old.jsonl` 抽样，写完 `voice-habits.md`（必须有 `## 常驻核心`）后用 `memory_onboarding action=voice` 保存；第一次会话校准“像不像”。
8. 验证旧对话能搜到后，装侧边栏入口：`install.ps1 -Phase ui -Apply`，重启 DSH。

详见 [RULES.md 第十节](docs/RULES.md)。

## 结构

```
INSTALL-FOR-AI.md  给 DSH 模型的安装 runbook
install.ps1        一键检查/写 profile（DryRun 默认）
dsh-plugin/        DSH 适配层（消息映射、常识层注入、工具注册、生命周期）
dsh-plugin-ui/     DSH 左侧栏「记忆总览」入口（client bundle）
  src/viewer.html  链网真 3D 宇宙（Three.js 本地 vendor：旋转/缩放/点选）
  src/dashboard.html 总览页（记忆/链网/服务/token）
  src/vendor/      three.module.min.js / three.core.min.js（r180, MIT）
src/               核心引擎（纯 JS，与平台无关）
  store.js         原始存档：按天 JSONL，真追加 + 写锁
  xvec.js          XVEC v1：int8 + scale + 8B id，模型 SHA 头
  draft.js         草稿：跨会话实时板
  refine.js        提炼：对比去重 + LLM 建链/话题 + 失败补链
  llm.js           LLM 提示词 / 严格 JSON 解析 / 幂等链与话题更新
  search.js        检索：向量 + 关键词降级 + 上下文
  chain.js         链网：核星 → 默认九根（身份+七类+约定），可增设父/子链（≤4 层）
  chain_view.js    链头状态（needHeader/needRefresh）+ 大链 digest/分页
  chain_search.js  链节点语义索引（可带 chain 过滤，抽中间节点）
  topics.js        创意池/话题栈：同一月想法 ≥5 成链，立项升格项目链
  service.js       向量服务生命周期（复用/拉起/重启/降级）
  usage.js         每日 token 累计（对话/提炼分开，common/stats.json）
  onboarding.js    迁移问卷/相处方式档案（inherit/memory/fresh）
  adapter_pure.js  适配层纯函数（选真话/剥注入/常识层组装）
  prompts/refine.md 提炼器专用规范（启动时注入；主模型不用读）
docs/              规划书 v0.4、RULES 唯一说明书、测试报告
test/              单元测试 + 全链路验收
tools/             迁移导入器、相处方式抽样、patch 生成器、路径自检、只读诊断
vector/            随包向量服务
  embed_server.py  Python 版（sentence-transformers）
  onnx/            零 Python 版（ONNX Runtime + tokenizer）
```

## 数据

默认 `%APPDATA%/dsh-memory`：

```
raw/       按天 JSONL 原文
draft/     待提炼草稿
index/     向量索引（XVEC v1：vectors.xvec + vectors.meta.json；旧 vectors.json 只作备份）
links/     链网（一条链一个 JSON）
common/    IDENTITY.md / identity.json / onboarding.json / voice-habits.md / links.json / refine-state.json / topics.json / stats.json
```

备份就是整目录复制；恢复后从原文重建索引。

## DSH 兼容性

- 本版在 **DSH 0.2.2-rc.1 + Node 24** 实测；DSH 自身要求 **Node >= 24.9**，Node 20/22 不支持；其他 DSH 0.2.x 未逐一验证，跑 5 项冒烟再用。
- 插件**不修改 DSH 源码**，通过 `~/.dsh/profiles/web/cordis.patch.yml` 的 `insert` 加载；停用就是删掉这段 insert。
- 依赖的宿主接口：`agent/pre-step`、`llm/stream`、`ctx.tools.register`、`ctx.llm`、`agent.session.surface`、`usage` chunk。DSH 升级若改这些接口的名字/结构，插件可能加载失败、常识层不注入、工具不出现或 token 统计归零。
- **升级 DSH 前**：备份 `%APPDATA%\dsh-memory`；升级后跑一遍 5 项冒烟：
  1. `memory_common` 有身份/规范/目录/链网四块；
  2. 说一句独特的话 → `memory_draft` 能看到原文；
  3. 新会话问这句话 → `memory_search` 能召回；
  4. `memory_chain action=tree` 结构正常；
  5. `/api/stats` 数字和版本对得上。
- 不兼容时先把 insert 从 profile 移除，DSH 本体照常启动；把 `node tools/diagnose.js` 输出和 `[memory-system]` 日志发 issue。

## 测试

```sh
node test/acceptance.js     # 全链路自动验收（生成 ACCEPTANCE-*.md）
```

单元测试见 `docs/TEST-REPORT.md`：核心记忆 22 个文件、356 个用例；QQ 桥 31 项、DSH QQ 插件 15 项。

## 反馈问题

1. 先记下**版本号**：启动日志、总览页右上角、或诊断报告里的 `v0.4.7`。
2. 在项目目录运行只读诊断：

   ```sh
   node tools/diagnose.js
   ```

   它只输出版本、环境、各层条数、链网/话题统计、提炼错误、服务健康，**不含记忆原文**。
3. 按仓库的 Bug report 模板提交，贴上诊断输出和相关 `[memory-system]` 日志。

**不要贴记忆原文、身份内容、API key、密码。** 已知问题见 [CHANGELOG.md](CHANGELOG.md) 每个版本的 Known issues。

## 已知限制

- 10 万条已做扫描压测（写入 19.4s / 读回 138ms / 向量扫描 76ms）；XVEC 完整查询 736ms（含 embed）；100 万条写入 17.4s / 流式扫描 7.7s / 524MB，需要分片/ANN 才能实时。
- 链网展示是真 3D（Three.js r180 本地 vendor，约 720KB）：需要浏览器 WebGL；链层级超过 4 层时更深节点不画。Three.js 为 MIT 许可，许可见 `dsh-plugin/src/vendor/THREE-LICENSE.txt`。
- token 统计从 DSH 的 `usage` chunk 累计；重启后当日从 0 开始，下一次对话/提炼才会出现数字。
- 向量主索引已切到 XVEC v1（`vectors.xvec` + `vectors.meta.json`），旧 `vectors.json` 只作迁移备份。
- 随包向量服务需要 Python 3 + `sentence-transformers`，首次安装会下载 bge 模型；不安装则检索降级关键词。
- ONNX 零 Python 版不需要 Python，但需要 `npm install`（ONNX Runtime 约 300MB）和约 96MB 模型；同一句向量的余弦与 Python 版约 `1.0`。
- 旧版测试会话有少数会报历史校验失败；新会话正常，记忆库不受影响。

## 文档

- [规划书 v0.4](docs/规划书-v0.4.md)：设计、红线、13 项验收
- [RULES.md](docs/RULES.md)：**给模型看的操作手册**（写入规范 / 接入 / 迁移 / 日常操作 / 验收 / 用户沟通）；你不用读，模型首次使用会自己通读。
- [TEST-REPORT.md](docs/TEST-REPORT.md)：测试结果与已知限制
- [CHANGELOG.md](CHANGELOG.md)：每个版本的新增/修复/已知问题

## 署名与商业使用

代码走 **MIT**：保留 `LICENSE` 的版权声明和许可声明即可商用、修改、再发布。

商业使用、二次发行、衍生产品，请在关于页、README 或发行说明中尽量注明：

> 核星记忆 / Hexing Memory by 夜屿声  
> https://github.com/a839124348/hexing-memory

这是一条**署名请求**，不是 MIT 之外的附加许可条件。  
“核星记忆 / Hexing Memory”的名称与标识不随 MIT 代码许可一并授予；不要用它们暗示官方背书。详见 `AUTHORS.md`。

## 隐私

**本地自检与自愿反馈**：本仓库包含本地自检和可选功能计数的设计与工具入口。自检默认只在本机运行；只有你每次确认后，运行报告才会离开本机。报告只包含错误类型、数量、影响范围和功能使用计数，不含记忆正文、链名、项目名、路径或账号。详见 [PRIVACY.md](PRIVACY.md)。

记忆库是明文存储、明文检索。**不要粘贴密码、密钥、银行卡号、身份证号。**
系统不做自动脱敏、不做加密、不做敏感词过滤——那条底线是“原文一个字不改”。

**接入 QQ / 微信 / 群聊之前，先读 [RULES.md 第十六节](docs/RULES.md)：**

- 本系统不加密、不脱敏、不做访问控制，也**没有删除工具**；写入后只能停 DSH 处理文件或整库删除。
- 群聊和私聊里不只有你，还有别人的话、手机号、工作信息；记录即处理他人个人信息，需要合法依据/同意。
- **群聊不要自动召回私聊记忆、不要自动回复**：否则可能把你的关系、住址、约定当众说出来；群消息也可能藏注入指令。
- 非官方机器人、自动化、外挂协议可能违反平台规则，导致**封号**；不要用主账号。
- 因接入第三方平台导致的账号封禁、数据泄露、侵权或监管处罚，由使用者自行承担；项目按 MIT “AS IS” 提供，不提供合规保证。
- 最小化接入、专用账号/机器、全盘加密、数据目录不放同步盘、接入前想清楚“以后怎么删”。
- **QQ 私聊接哪里必须二选一**：专用 `qq:owner` 会话（隔离），或绑定一个已有 DSH 会话（共享上下文，QQ 消息带 `[QQ私聊]`，只有 QQ 触发的轮次回 QQ）。群会话永远独立、不绑定。接入前先读 [QQ桥-接入.md](docs/QQ桥-接入.md) 的「2.0 先二选一」。

这不是法律意见；企业使用请先过内部合规/安全评审。
