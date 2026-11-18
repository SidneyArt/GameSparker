# GameSparker

## 发布功能与界面改动

每次完成 GameSparker 的功能修复、功能新增或界面改动，都要将同一提交推送到 GitHub，并同步到 deployment_host。

比赛所需的应用服务、SVN 仓库和 Godot 导入验证统一部署在同一台 deployment_host 上。

1. 完成相关验证并提交本次改动，推送到 GitHub 私有仓库 `SidneyArt/GameSparker` 的 `main` 分支。
2. 通过 `ssh deployment_host` 进入 `/home/operator/Projects/GameSparker`，将 `main` 快进到同一提交。原型改动需执行 `~/.local/bin/node prototype/build.mjs`。
3. 确认 GitHub 和 deployment_host 的提交一致，并在 deployment_host 预览 `http://192.0.2.12:8765/GameSparker-ui.html` 验证本次改动。
