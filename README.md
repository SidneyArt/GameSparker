# GameSparker

AI 游戏资产创作、版本管理和引擎复用平台。当前交付为 **v0.10 设计文档与 v0.5 交互原型**，尚未部署真实创空间服务。

- [设计文档](docs/GameSparker%20设计文档.md)：有限体验范围、私有部署、技术实现和开发验收。
- [交互原型](prototype/GameSparker-ui.html)：下载后用浏览器打开，默认展示创空间限额体验；顶栏可预览 DGX 私有部署界面。
- [v0.8 存档](archive/2026-11-18-v0.8/README.md)：本次调整前的完整文档、配图、原型及源码。
- [v0.7 存档](archive/2026-11-17-v0.7/README.md)：早期完整产品方案，继续保留供赛后改造。

## 本次范围

创空间聚焦小范围 PNG／UI 的生成、编辑、检查修复、版本评审与 Godot 示例；五类资产用少量共享样本展示分类和预览。私有版保留完整仓库、模型安装、SSH、长期团队权限、ACP 与本机 Godot 插件入口。

初始体验方案：每项目增量 100 MiB、单文件 10 MiB、每资产五个版本、三次 AI 执行、24 小时有效期，实例最多 10 个活跃项目、推理并发一个。这些是产品设计额度，不是魔搭官方配额。模型、共享基线及临时缓存另行预算。

原型可演示用量变化、超额拒绝、到期只读导出、版本候选和两种环境的数据分离；JSON 清单可以实际下载、校验和导入。用量统计和虚拟候选为界面示例，未执行真实 AI、模型安装、SVN 或工程写入。私有功能分别标注“需私有部署”“方案预览”“开发中”，可下载的材料是设计说明，不是安装器。

界面采用高级灰，素材预览保留原色，主操作与选中使用少量蓝色；新增切角 G 与蓝色火花 LOGO。正文 14 px、辅助文字至少 12 px；窄屏保留详情和目录抽屉。工具栏分组、复选多选、跨页搜索、空结果恢复、日期筛选、排序反馈与智能集合均可操作。

两套实例独立保存数据和凭据，不建立常驻连接，不接入私人 DGX；资源通过手动交付包交换。DGX 单机真实部署仍是开发交付要求，两种部署如何验收待主办方确认。

## 维护与验证

编辑 `prototype/src/`，运行 `node prototype/build.mjs` 生成自包含 HTML，浏览器运行无网络依赖。

验证需 Playwright 与 Chrome：

```sh
node prototype/qa.cjs
node prototype/quota-check.cjs
node prototype/usability-check.cjs
```

可用 `GAMESPARKER_PLAYWRIGHT` 指定 Playwright 包位置，`GAMESPARKER_CHROME` 指定第二组检查的浏览器路径。结果写入 `prototype/.qa/`，不会修改源文件。

本次结果：[交互与截图检查](docs/ui-v05/qa.json)、[额度与可读性检查](docs/ui-v05/quota-qa.json)。这些检查验证原型行为，不代表真实服务已实现。

## 存档与同步

deployment_host 开发目录：`/home/operator/Projects/GameSparker`。设计、原型与存档同时保存在 GitHub 私有仓库。

- `design-v0.9-before-usability` 固定本次界面优化前版本 `5ae1bb3`。
- `design-v0.7-before-independent-editions` 固定最初版本。
- `design-v0.8-before-limited-experience` 固定本次修改前版本 `6ee4db2`。
- 每份存档带 SHA-256 清单，旧图与原文保持不变。
