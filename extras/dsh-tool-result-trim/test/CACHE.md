# 缓存对照测试

目标：确认简牍不会让前缀缓存暴跌。

## 方法

用 DSH `headless` 跑同一个 session 的连续两轮：

1. 测试工具 `big_result` 返回约 140k 字符
2. 关掉 DSH 自带 `tool-result-pruner`，把 `spill-policy.maxInlineTokens` 调高
3. 对照组不装简牍，实验组装简牍（`maxChars=6000`）
4. 比较每步 `status.phase=step_end` 里的 `usage.inputTokens` / `usage.cacheReadTokens`
5. 第二轮只发一条短消息，观察历史前缀是否还能命中缓存

测试 patch：

```yaml
- id: tool-result-pruner
  disabled: true
- id: spill-policy
  config:
    maxInlineTokens: 1000000
- insert:
    - id: jiandu-big-tool
      name: 'file:///绝对路径/test/fixtures/big-tool.js'
```

实验组再追加：

```yaml
- insert:
    - id: jiandu-test
      name: 'file:///绝对路径/index.js'
      config:
        enabled: true
        maxChars: 6000
        headChars: 4000
        tailChars: 1500
```

运行：

```sh
dsh --profile headless --patch control.yml --json \
  "Use the big_result tool exactly once. After it returns, reply exactly DONE and do not summarize the content."

dsh --profile headless --patch trim.yml --json \
  "Use the big_result tool exactly once. After it returns, reply exactly DONE and do not summarize the content."
```

记录返回的 `sessionId`，第二轮：

```sh
dsh --profile headless --patch trim.yml --json --session-id <session-id> \
  "Reply exactly SECOND-ONLY. Do not use any tools."
```

## 结果

| 场景 | 工具结果进入请求 | inputTokens | cacheReadTokens |
|:--|:--|--:|--:|
| 不裁剪，工具结果后的下一步 | 约 140k 字符 | 120,096 | 6,144 |
| 简牍，工具结果后的下一步 | 约 5.5k 字符 | 1,495 | 9,472 |
| 不裁剪，下一轮短消息 | 历史保留 | 180 | 126,080 |
| 简牍，下一轮短消息 | 历史保留 | 235 | 10,752 |
| 简牍，再执行一次大工具 | 再裁到约 5.5k | 4,758 | 11,136 |

## 结论

- 工具结果那一步的输入从约 12 万 token 降到约 1.5 千 token
- 下一轮短消息的缓存命中率：对照组 99.9%，简牍 97.8%
- 再执行一次大工具时，旧前缀仍命中 11,136 token，没有归零
- 缓存绝对 token 数随上下文变小而变小，符合预期；命中率没有塌

这套测试依赖真实 LLM 凭据，不在 `npm test` 里自动跑；上面的数字是 2026-11-30 在本机 DSH 上的实测结果。