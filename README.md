# GameSparker

AI 游戏资产创作、版本管理与引擎复用平台。当前交付为 **v0.11 设计文档与 v0.6 交互原型**。

- [设计文档](docs/GameSparker%20设计文档.md)
- [交互原型](prototype/GameSparker-ui.html)：下载后用浏览器打开，顶栏可切换创空间体验与 DGX 私有部署预览。
- [v0.8 存档](archive/2026-11-18-v0.8/README.md)与 [v0.7 存档](archive/2026-11-17-v0.7/README.md)：保留供赛后改造。

## 设计范围

界面参考 Orange／ShareCreators：左侧目录、中间内容、右侧详情，主区域保留一行工具栏和必要筛选。采用中性灰、少量蓝色，素材保留原色；正文 14 px、辅助文字至少 12 px。资源历史放在详情页，支持左右版本选择、并排／叠加和恢复新候选。团队评审绑定具体版本；Godot 按固定版本检查交付；模型中心区分云端能力、本机与 SSH 安装计划。

首版版本管理采用内置版本库：不可变文件与数据库版本记录。SVN 保留为私有团队的可选后端，代码及文档仍使用 Git。设计包含并发检查、备份、恢复和历史清理要求，尚未实现后端存储服务。

创空间提供有限的生成、编辑、版本评审与 Godot 示例体验。初始设计额度为每项目增量 100 MiB、单文件 10 MiB、每资产五个版本、三次 AI 执行、24 小时有效期；这是产品预算，不是魔搭官方配额。DGX 私有版保留长期仓库、模型安装、SSH、正式权限、ACP 与本机 Godot 插件入口。两套实例不建立常驻连接，通过手动交付包交换资源。

当前原型可实际操作筛选、标签、批注、版本选择、评审、检查、计划确认和 JSON 清单下载。AI 推理、模型安装、SSH 连接、文件存储服务与引擎写入均未执行。

## 维护与验证

编辑 `prototype/src/` 后运行：

```sh
node prototype/build.mjs
node prototype/qa.cjs
node prototype/quota-check.cjs
```

验证需 Playwright 与 Chrome，可用 `GAMESPARKER_PLAYWRIGHT` 指定已安装的 Playwright 包目录。结果写入 `prototype/.qa/`。

本轮报告与页面截图位于 [ui-v06](docs/ui-v06/)；包括版本批注隔离、叠加对比、团队评审、Godot 固定版本交付、模型任务与安装计划、额度限制及 1440／1280／980／560 px 布局检查。这些结果只证明原型行为。

## 存档与同步

deployment_host 目录：`/home/operator/Projects/GameSparker`。文档、配图、原型及源码同步至 GitHub 私有仓库。

- `design-v0.10-before-simplification` 固定此次调整前的 `cc3e1a8`。
- 既有归档与标签继续保留。
- 发布清单记录各文件 SHA-256；既有存档保留原始校验信息。
