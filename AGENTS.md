# GameSparker

## 发布功能与界面改动

每次完成 GameSparker 的功能修复、功能新增或界面改动，都要将同一提交推送到 GitHub，并同步到 DGX3。

比赛所需的应用服务、SVN 仓库和 Godot 导入验证统一部署在同一台 DGX3 上。

1. 完成相关验证并提交本次改动，推送到 GitHub 私有仓库 `SidneyArt/GameSparker` 的 `main` 分支。
2. 通过 `ssh dgx3` 进入 `/home/sidney/Projects/GameSparker`，将 `main` 快进到同一提交。原型改动需执行 `~/.local/bin/node prototype/build.mjs`。
3. 确认 GitHub 和 DGX3 的提交一致，并在 DGX3 预览 `http://100.64.170.74:8765/GameSparker-ui.html` 验证本次改动。
