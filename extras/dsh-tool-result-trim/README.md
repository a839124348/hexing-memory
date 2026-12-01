# 简牍 · dsh-jiandu

> 工具结果太长时，只把「有界的结果」交给模型，不把整桶原始日志塞进上下文。

「简牍」取竹简记事的意象：留下的是一段有边界、可读的记录，而不是整车原始木料。  
它只改模型看到的工具结果视图，不改会话事件存储，也不删除任何原始内容。

> 注意：这是**内容盲的头尾裁剪**，不判断中间是否重要。默认跳过 `read` 等读文件类工具；但如果代码、配置是通过其他工具返回的，中间仍可能被切。它适合长日志、MCP 返回、网页正文这类“中间通常不是结论”的输出。原料还在 session log，但模型在请求里拿不到中间，也没有回取入口。

## 它做什么

- 只处理 `role === 'tool'` 的文本块
- 总文本超过 `maxChars`：保留头部 + 尾部，中间换成一行标记
- **默认跳过读文件类工具**（`read` / `fs_read` / `read_file` / `read_text` / `view` / `cat` / `open`），避免切掉代码中段
- 小结果原样返回
- 图片、结构化块保持原顺序
- **不改会话事件存储**；原始结果仍在 session log 里
- 关掉 `enabled`，下一轮恢复原样

裁剪后的样子：

```text
[... 前 12000 字 ...]

[... tool result trimmed: 120000 -> 18100 chars; original remains in the session log]

[... 后 6000 字 ...]
```

## 优点

- **省上下文**：一个 12 万 token 的工具结果，进入请求时压到约 1.5 千 token
- **不误伤文件读取**：默认跳过读文件类工具，代码/配置的中间实现不会被切掉
- **缓存安全**：同一个结果每次裁出的文本逐字相同，历史前缀不因下一轮而改变
- **不改数据**：只包视图出口，session log 里的原始结果永远保留
- **随时开关**：运行时开关下一轮生效，不用卸载、不用重启
- **零依赖**：不引入新工具、不调用 LLM、不落盘裁剪结果
- **失败不阻断**：DSH 内部方法不存在时只是不裁剪，不影响对话
- **可单独安装**：不依赖核星数据目录，也不绑定任务模式
- **适合长任务**：大日志、MCP 返回、网页正文、搜索结果这类“用过即弃”的内容最划算

## 检查更新

简牍提供“先检查、再询问、同意后备份更新”的流程：

```sh
node update-check.js          # 只检查
node update-check.js --apply  # 有新版本时询问，同意后下载并备份更新
```

也可以用 npm 脚本：

```sh
npm run update-check
```

更新流程：

1. 读取 GitHub 仓库里的 `package.json` 版本
2. 发现新版本时，显示当前版本和最新版本，询问是否更新
3. 同意后先备份到 `~/.dsh/jiandu-backups/<旧版本>-to-<新版本>-<时间>/`
4. 从 GitHub 下载 `index.js`、`package.json` 等文件，校验后替换
5. 任何一步失败都会回滚，原版本不动
6. 更新完成提示重启 DSH，新 `index.js` 才会加载

装了核星 UI 后，DSH 右下角会自动弹出更新提示：

- **更新并备份**：执行上面的下载/备份/替换
- **稍后**：本次不再提示这个版本

也可以在 **插件 → 内置插件配置 → 工具结果裁剪** 页面手动检查和更新。

DSH 插件管理器不会自动升级本地路径 `insert` 的插件；自动检查只负责提示，更新必须经过你确认。

## 安装

### 一条命令

```sh
node install.js --profile web
```

`install.js` 会：

- 在 `~/.dsh/profiles`（或 `DSH_HOME`）里找 profile
- 只向 `cordis.patch.yml` 末尾追加一段 `- insert:`
- 写前备份为 `cordis.patch.yml.bak-jiandu-<时间>`
- 发现 `id: tool-result-trim` 已存在就停止，不重复追加

桌面端、web、headless 用实际启动的 profile 名：

```sh
node install.js --profile desktop
node install.js --profile headless
```

先看要写什么：

```sh
node install.js --profile web --dry-run
```

### 手动安装

在 DSH 实际启动的 profile 的 `cordis.patch.yml` 末尾加：

```yaml
- insert:
    - id: tool-result-trim
      name: 'D:/你的路径/dsh-jiandu/index.js'
      config:
        enabled: true
        maxChars: 20000
        headChars: 12000
        tailChars: 6000
```

重启 DSH。它不依赖核星数据目录，也不注册工具；可以单独装，也可以和核星一起装。

## 运行时开关

装好核星 UI 后，DSH 左侧 **插件 → 内置插件配置 → 工具结果裁剪** 里有一个开关。  
开关写：

```text
~/.dsh/tool-result-trim.json
{ "enabled": true }
```

插件每轮 `agent/pre-step` 读一次，下一轮生效，不用重启 DSH。  
关掉后，后续请求恢复原始工具结果；原始结果从未被改写。

没有核星 UI 时，也可以直接编辑这个 JSON 文件。

## 配置

| 字段 | 默认 | 说明 |
|:--|:--|:--|
| `enabled` | `true` | 运行时开关；`false` 时视图返回原消息 |
| `maxChars` | `20000` | 超过这个字符数才裁剪 |
| `headChars` | `12000` | 保留头部字符数 |
| `tailChars` | `6000` | 保留尾部字符数 |
| `skipTools` | `read` / `fs_read` / `read_file` / `read_text` / `view` / `cat` / `open` | 这些工具的结果不裁；可传数组或逗号分隔字符串 |

profile 里的 `config` 是启动默认值；`~/.dsh/tool-result-trim.json` 里的同名字段覆盖它。  
`headChars + tailChars` 超过 `maxChars` 时会自动按比例缩到预算内。  
读文件类工具默认不裁；如果某个工具名不在列表里，可以自己加进 `skipTools`。

## 缓存影响

裁剪发生在**请求前的视图层**，不是每轮重新改写历史：

- 同一个工具结果、同一份配置，每次得到的裁剪文本逐字相同
- 已经进入历史的工具结果不会因为下一轮到来而改变
- 因此前缀缓存仍然可复用；缓存不会因为插件存在而“暴跌”

用 DSH `headless` 做过对照测试：一个测试工具返回约 140k 字符，同一 session 连续两轮，比较 `cacheReadTokens`。

| 场景 | 工具结果进入请求 | 该请求 inputTokens | cacheReadTokens |
|:--|:--|--:|--:|
| 不裁剪，工具结果后的下一步 | 约 140k 字符 | 120,096 | 6,144 |
| 简牍，工具结果后的下一步 | 约 5.5k 字符 | 1,495 | 9,472 |
| 不裁剪，下一轮短消息 | 历史保留 | 180 | 126,080 |
| 简牍，下一轮短消息 | 历史保留 | 235 | 10,752 |
| 简牍，再执行一次大工具 | 再裁到约 5.5k | 4,758 | 11,136 |

结论：

- 裁剪后，工具结果那一步的输入从约 12 万 token 降到约 1.5 千 token
- 下一轮短消息的缓存命中率：对照组 99.9%，简牍 97.8%
- 再执行一次大工具时，旧前缀仍然命中 11,136 token，没有归零
- 缓存的绝对 token 数会随上下文变小而变小，这是预期的；命中率没有塌

测试时关掉了 DSH 自带的 `tool-result-pruner`，并把 `spill-policy.maxInlineTokens` 调高，避免其他裁剪层干扰。

## 边界

- 第一版不做按轮折叠、落盘、ref、取回工具、LLM 摘要
- 不处理图片和结构化块
- 错误结果也会被裁剪；错误信息通常在前面，头部预算要留够
- 依赖 DSH 的 `deriveMessages` / `deriveEventMessage` 视图出口；DSH 改内部方法名时会在第一次挂载失败，不影响对话
- 裁剪只影响模型请求，不影响 Web UI 里的完整工具结果

## 已知局限

### tokenMeter 不经过视图补丁

DSH 的 token-meter 走模块级 `deriveEventMessage`，不是 session 实例上的补丁。简牍只包了实例出口，所以：

- 模型实际收到的是裁剪后的结果；
- tokenMeter 仍按完整原文估算上下文水位；
- 长会话接近阈值时，compaction 可能比实际需要更早触发；
- compaction 会写 `compaction/prune` / `surfaceOp: replace`，真的替换历史。

也就是说，简牍省下来的空间，可能被提前触发的压缩吃掉。这不是简牍单独能修的；除非 DSH 允许 `tool/result` 走消息投影，或者改用会在压缩时写日志的官方 `tool-result-pruner`。

### 中间内容不可回取

头尾裁剪不保留中间，marker 只说明“原文在 session log”，模型没有工具去读它。不要把简牍当成“保留有效信息”的压缩器；读文件、读代码这类场景不应该开。

### 定位

简牍是**补充**，不是官方 pruner 的替代。它适合小窗口模型或真正的超长噪声输出；1M 窗口的主会话不建议开启。

## 测试

```sh
npm test
```

当前 21 个单元测试，覆盖短结果、长结果、图片块、多文本块、重复裁剪、读文件跳过、工具名映射、运行时开关、`deriveMessages` 和 `deriveEventMessage` 两条路径，以及版本比较。

## License

MIT