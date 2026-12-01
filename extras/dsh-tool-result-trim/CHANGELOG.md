# Changelog

## 0.4.0

- 默认预算提高到 `20000 / 12000 / 6000`，不再对 7k 级文件动手
- 新增 `skipTools`：默认跳过 `read` / `fs_read` / `read_file` / `read_text` / `view` / `cat` / `open`，避免切掉代码中段
- 通过 assistant 的 `tool-call` 建立 `callId -> toolName` 映射，`deriveMessages` 和 `deriveEventMessage` 都按工具名判断
- `skipTools` 变化会重置裁剪缓存，避免用旧副本
- README 同步新默认值、跳过规则和 tokenMeter 局限

## 0.3.3

- 配置路径遵循 `DSH_HOME`（和 `install.js` 保持一致），不再固定读 `~/.dsh`
- README 增加“已知局限”：tokenMeter 绕过视图补丁、头尾裁剪会丢中间、主会话 1M 窗口不建议开启
- 明确简牍定位：补充官方 pruner，不是替代

## 0.3.2

- 版本检查优先读取 codeload 的 main 分支包，完全绕开 GitHub API 限流
- GitHub API 和 jsDelivr 仍作为后备

## 0.3.1

- 更新包改用 GitHub codeload tar.gz，一次下载全部文件，避免 API 限流
- 更新检查在 GitHub API 限流时回退 jsDelivr 版本列表
- 核星 UI 的更新提示通过隐藏 iframe 桥接，避开页面 CSP
- 更新成功后提示“已更新”，并显示备份路径

## 0.3.0

- 更新检查支持 `--apply`：检查到新版本后询问用户
- 同意后从 GitHub 下载新文件，先备份到 `~/.dsh/jiandu-backups/`，再替换
- 更新失败自动回滚；更新后提示重启 DSH
- 核星 UI 增加更新提示和「更新并备份」按钮

## 0.2.0

- 新增 `update-check.js` / `npm run update-check`：只读检查 GitHub 仓库版本
- README 增加「优点」和「检查更新」说明
- `package.json` 补 repository / bugs / homepage
- 版本比较加入单元测试

## 0.1.0

- 首个版本：视图层裁剪 tool 结果
- 运行时开关 `~/.dsh/tool-result-trim.json`
- `install.js` 一条命令安装到 DSH profile
- 缓存对照测试通过