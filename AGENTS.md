# GameSparker

## 发布功能与界面改动

每次完成功能修复、功能新增或界面改动，先完成相关验证，再提交并推送到 Git 远端 `origin` 的 `main` 分支。

部署机、检出目录和预览地址由当前任务提供，或分别通过 `GAMESPARKER_DEPLOY_HOST`、`GAMESPARKER_DEPLOY_ROOT` 和 `GAMESPARKER_PREVIEW_URL` 在本地配置。向已配置的部署环境发布时，将部署检出的 `main` 快进到同一提交。原型改动在部署机执行 `node prototype/build.mjs`，再打开配置的预览地址验证。确认 Git 远端和部署检出指向同一提交。
