---
name: format-existing-titles
description: 整理 Antigravity 已有标题，为符合条件的会话补充图标、中文分类和主题。
disable-model-invocation: true
---

# 整理旧标题

在 Antigravity 内置终端中，将工作目录切换到本插件的根目录，再运行：

```powershell
node ./scripts/title.mjs existing
```

终端从宿主取得本机会话服务的认证环境。v1.4.0 会处理空闲、未归档、尚未加花式前缀的主会话。现有普通标题可能包含手动命名，执行前需确认用户授权的范围覆盖这些会话。

以 JSON 中的扫描数、已更新数、变化跳过量、失败数和跳过原因为准。宿主接口环境缺失时，报告执行受阻。
