# 花式会话标题

**Antigravity、Codex 和 DSH 的全端标题插件与规则包**

将会话整理为 `图标 中文分类｜主题`，例如 `🐛 修复｜标题更新错过停止事件`。Antigravity 插件版本为 **v1.4.0**。Codex 和 Antigravity 复用同一份分类代码，DSH Skill 采用同样的八类格式和意图判断。

## 八类标题

| 图标与分类 | 判断依据 | 示例主题 |
| --- | --- | --- |
| ✨ 功能 | 开发、实现、安装、配置或完成实际操作 | 开发贴图映射插件 |
| 🎨 设计 | 视觉创作、绘制、界面设计或画面调整 | 设计登录界面 |
| 🐛 修复 | 修复故障、排查报错或定位异常 | 排查中文乱码 |
| ⚡ 优化 | 提升性能、效率或响应速度 | 优化着色器编译速度 |
| 🚀 发布 | 发版、上线或部署 | 部署新版网站 |
| 🔍 探索 | 解释、查询、识别或了解 | 查看 Codex 版本 |
| 📝 文档 | 编写说明、报告、演示稿或其他文字交付物 | 编写工具使用说明 |
| 🔬 研究 | 比较、分析、调研、验证或审查 | 对比两个图像生成模型 |

按用户要求执行的动作判断分类。分析画风属于研究，生成贴图属于设计，开发贴图工具属于功能。主题优先沿用会话的具体任务，分类代码可用脱敏请求补足含糊主题，主题最长保留 64 个 Unicode 码点。

## 目录

| 路径 | 用途 |
| --- | --- |
| `shared/title-rules.mjs` 和 `shared/title-rules.test.mjs` | 脱敏、分类、主题规则与 30 项测试 |
| `antigravity/` | v1.4.0 插件清单、钩子、脚本与两个旧标题命令 |
| `codex/` | 可迁移的 Stop 钩子、app-server 适配器与[接入说明](codex/README.md) |
| `dsh/skills/conversation-title-style/SKILL.md` | [DSH 标题技能](dsh/skills/conversation-title-style/SKILL.md) |
| `scripts/sync-all.mjs` | 预览和同步三端安装文件 |

## 安装与使用

需要 Node.js 22.15 或以上版本。以下命令均在仓库根目录运行。

### Antigravity

用同步脚本安装插件，或复制 `antigravity/` 的内容到 Antigravity 用户插件目录 `conversation-title-style`，再将 `shared/title-rules.mjs` 复制为该插件根下的 `shared/title-rules.mjs`。确认宿主已加载插件及其钩子。

新会话由 `SessionStart` 登记，由 `Stop` 在正常、完全空闲时尝试更新标题。宿主未给钩子提供本机接口时，插件会提示模型借助宿主工具运行 `current`。

- `/format-existing-titles` 对应 `existing`，用于整理旧标题。
- `/format-all-titles` 对应 `existing-all`，用于明确要求统一旧标题时调用。
- v1.4.0 的两个命令使用相同筛选条件。普通标题和手动标题可能一起进入候选。它们会跳过已有花式前缀、已归档、子会话以及运行中的会话。
- 执行前确认批量改名范围。插件将原名和执行结果保存在本机插件数据的 `title-migrations/`。

可用 `CONVERSATION_TITLE_RULES_FILE` 指向明确选用的规则模块。未设置时依次使用插件内置规则、仓库共享规则和原 Windows 安装位置的回退文件。

### Codex

现有部署用同步脚本更新运行目录中的两份规则文件。新部署按[接入说明](codex/README.md)将 `codex/auto-title.mjs` 注册到 Stop 钩子。它使用 app-server 更新并回读标题。已有会话可在用户明确要求时用共享规则生成预览，再通过原生改名入口应用。

### DSH

同步脚本将 Skill 写入 DSH 用户技能目录。也可以手动把本仓库的 `dsh/skills/conversation-title-style/` 复制到 DSH 的技能发现目录。读取 Skill 并确认目标会话后，可用已加载的 `@local/dsh-title-refresh` 插件写入或重新生成标题。

- `session_title_set` 写入指定会话的完整标题，适用于统一已有标题。
- `session_title_refresh` 或 `/retitle` 重新执行宿主的标题生成。生成结果由当前标题提供方决定。

## 三端同步

```powershell
node scripts/sync-all.mjs --dry-run
node scripts/sync-all.mjs
```

预览比较白名单文件并输出 JSON。实际同步仅写入有差异的文件，逐项回读核对。覆盖前将旧文件保存到仓库中受忽略的 `.tmp/`，回执给出备份路径。将对应备份文件复制回原目标即可撤销覆盖。若目标同步前不存在，回执会标为新增。

默认目标是当前 Windows 工作机的 Antigravity 用户插件目录、已有 Codex 标题治理目录和 DSH 用户技能目录。其他机器可以通过以下环境变量指定实际位置，先预览并核对路径。设置三个变量即可跨设备使用。

| 环境变量 | 应填写的目录 |
| --- | --- |
| `CONVERSATION_TITLE_ANTIGRAVITY_DIR` | Antigravity 的 `conversation-title-style` 插件根目录 |
| `CONVERSATION_TITLE_CODEX_DIR` | Codex 现用两份规则文件所在目录 |
| `CONVERSATION_TITLE_DSH_SKILLS_DIR` | DSH 技能发现目录，其下会安装 `conversation-title-style/SKILL.md` |

## 验证与隐私

```powershell
Get-ChildItem -Recurse -File -Filter '*.mjs' | ForEach-Object {
  node --check $_.FullName
  if ($LASTEXITCODE -ne 0) { throw "语法检查失败：$($_.Name)" }
}
node --test shared/title-rules.test.mjs
node scripts/sync-all.mjs --dry-run
```

规则测试使用合成消息和临时日志。仓库只存储源码、测试和说明。会话内容、认证资料、迁移日志、人工复核与运行状态留在用户自己的运行环境。Codex 可以在本机读取有限的请求文本作为分类依据，共享规则会先脱敏。同步只处理安装文件，无需读取个人会话记录。
