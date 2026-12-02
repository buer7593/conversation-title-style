---
name: format-all-titles
description: 按用户明确要求统一 Antigravity 已有标题，范围可包含普通标题和以前自定义的标题。
disable-model-invocation: true
---

# 统一旧标题

在 Antigravity 内置终端中，将工作目录切换到本插件的根目录，再运行：

```powershell
node ./scripts/title.mjs existing-all
```

脚本使用宿主提供的本机会话服务。v1.4.0 仍会跳过归档、运行中、子会话和已有花式前缀的会话。写入前将原名记入本机插件数据，写入后逐条回读。

根据 JSON 回执报告扫描数、已更新数、失败数和跳过原因。宿主接口环境缺失时，报告执行受阻。
