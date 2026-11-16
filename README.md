# GameSparker

AI 游戏资产创作与管理平台，支持历史版本、团队协作和 Godot 桥接。当前交付为 v0.8 设计文档与 v0.3 交互原型，尚未部署真实创空间服务。

- [设计文档](docs/GameSparker%20设计文档.md)：产品设计、技术选型、独立部署与开发验收。
- [交互原型](prototype/GameSparker-ui.html)：下载后直接用浏览器打开；默认预览创空间，顶栏可切换 DGX 本地完整版。
- [旧版存档](archive/2026-11-17-v0.7/README.md)：完整保留 v0.7 文档、十张配图、原型、原 Obsidian 正文与 SHA-256 清单，供赛后改造。

## 两种独立部署

创空间版使用自己的资产、仓库、任务、模型算力和 Godot 示例工程；DGX 版运行私有完整服务，保留本机／SSH 模型安装、SVN 部署和 ACP 接入。两边不建立常驻连接，不共享数据库、凭据或任务队列；资源由用户手动导出、导入交付包。

原型分别保存两种预览的演示状态，可体验检索、标签、版本、批注和手动 JSON 清单交换。清单带 SHA-256，导入创建新候选并保留来源；不包含真实源文件。模型任务、安装和引擎写入均为界面演示。正式 ZIP、AI 和服务端验收见设计文档。

## 原型维护

编辑 `prototype/src/` 后运行 `node prototype/build.mjs`，生成自包含 HTML，无运行时网络依赖。直接打开 HTML 不需要安装依赖。

`prototype/qa.cjs` 使用 Playwright 与 Chrome 验证交互、版本上下文、两种预览的数据分离、云端节点限制、手动清单校验和页面溢出。安装 Playwright 后运行 `node prototype/qa.cjs`；截图及报告写入 `prototype/.qa/`。本次检查结果保存在 [界面校验记录](docs/ui-v03/qa.json)，不代表真实服务已实现。

## 存档与恢复

原始提交 `a691eb0cd2d6e56b2413d8256b7268a0c0136afb` 以标签 `design-v0.7-before-independent-editions` 固定。旧版存档独立包含可读文档与全部配图，不依赖新版文件。

deployment_host 开发目录：`/home/operator/Projects/GameSparker`。当前版本和存档同步保存在同一个私有仓库中。
