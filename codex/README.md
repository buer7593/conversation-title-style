# Codex 接入

`auto-title.mjs` 是可迁移的 Stop 钩子，规则来自 `../shared/title-rules.mjs`。`app-server.mjs` 使用 Codex 的本机 app-server 通过逐行 JSON 访问会话。保留仓库中的相对目录结构。

## 接入新设备

1. 确认可从 PATH 启动 `codex`，或将 `CODEX_BIN` 指向当前 Codex 的实际可执行文件。Windows 中文件路径可以包含空格。
2. 在活动 Codex 配置目录的 `hooks.json` 中，为适用的 Stop 匹配组添加一个 command 项。把下面命令中的路径替换为实际仓库路径，并保留已有钩子。
3. 新建可用于验证的会话。等宿主生成初始主题后，在 Stop 执行完成时回读标题。

```json
{
  "type": "command",
  "command": "node \"<仓库绝对路径>/codex/auto-title.mjs\"",
  "timeout": 30
}
```

该片段填入 Stop 匹配组的 `hooks` 数组。事件通过标准输入提供会话 ID 和可选的日志路径。钩子只处理主会话，更新前检查标题，更新后回读。之后的手工改名将被保留。已有部署仍可通过 `scripts/sync-all.mjs` 单独升级规则与同目录的测试。

## 统一旧标题

先在本机为明确选中的旧会话制作预览。将主题和经过筛选的用户请求交给 `proposedTitle(主题, 请求列表)`，确认后使用 Codex 原生改名入口逐条应用。这里的 Stop 钩子面向当前会话，批量历史迁移需要单独确定目标名单。

```powershell
node --input-type=module -e "import { proposedTitle } from './shared/title-rules.mjs'; console.log(proposedTitle('整理工具使用说明').title)"
```

本机状态默认写入 `CODEX_HOME` 或用户的 `.codex` 下的 `conversation-title-style/状态/`，也可用 `CODEX_TITLE_STATE_DIR` 单独指定。状态记录上次写入的标题和摘要哈希。保存在运行环境内，供检测并保护用户的改名。
