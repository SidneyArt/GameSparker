# GameSparker

AI 游戏资产创作、版本管理与引擎复用平台。当前交付为 **v0.13.2 设计文档与 v0.8.2 交互原型**。

- [设计文档](docs/GameSparker%20设计文档.md)
- [交互原型](prototype/GameSparker-ui.html)：下载后用浏览器打开，底部状态栏可切换创空间体验与 DGX 私有部署预览。
- [v0.8 存档](archive/2026-11-18-v0.8/README.md)与 [v0.7 存档](archive/2026-11-17-v0.7/README.md)：保留供赛后改造。

## 设计范围

左侧固定 Agent 对话，右侧为资产工作区。Agent、目录和详情三栏支持独立拖动调宽并记忆，双击恢复默认，也可用方向键调整；动态上限为素材主体保留至少 320 px。窗口变窄时临时限制宽度，保留原记忆。资源详情占据固定右栏；窄屏改为可关闭返回的详情内容页。

界面不设全宽顶栏。Agent 展开时，左侧顶部显示 Logo、GameSparker 与侧栏收起图标；折叠后只在 52 px 窄栏显示 Logo 和历史按钮。窄屏展开 Agent 时隐藏窄栏，避免重复品牌。目录栏从窗口顶部贯穿工作区；页签与搜索排列在目录右侧，项目路径位于目录顶部，部署预览与项目设置位于底部状态栏。面板与目录树开合使用短过渡，拖宽即时跟随，并支持减少动态效果。

资产与团队评审常驻页签，Godot 从“交付”进入，模型与 ACP 从“运行配置”进入，私有功能说明集中在“项目设置”。目录按英文 snake_case 组织 design/source/references/exports，首版交付目录为 exports/godot；中文名称和标签保留。界面采用中性灰与少量蓝色，素材保留原色；正文 14 px、辅助文字至少 12 px。

资源整理聚焦目录、标签、收藏和状态；常驻筛选为标签、类型、状态，其余常用条件按需打开。资源历史放在详情页，支持并排／叠加比较与恢复新候选。团队采用具体版本评审列表，检查清单和意见放在详情。模型安装按节点、模型、计划展开，模拟参数和流程记录收进“演示选项”。

Agent 支持会话历史、归档恢复、固定版本上下文、折叠工作过程和变更确认。候选制作与属性整理分别保存；过期、额度、版本冲突与未连接 ACP 均有明确状态。

首版版本管理采用内置版本库：不可变文件与数据库版本记录。SVN 保留为私有团队的可选后端，代码及文档仍使用 Git。设计包含并发检查、备份、恢复和历史清理要求，尚未实现后端存储服务。

创空间提供有限的生成、编辑、版本评审与 Godot 示例体验。初始设计额度为每项目增量 100 MiB、单文件 10 MiB、每资产五个版本、三次 AI 执行、24 小时有效期；这是产品预算，不是魔搭官方配额。DGX 私有版保留长期仓库、模型安装、SSH、正式权限、ACP 与本机 Godot 插件入口。两套实例不建立常驻连接，通过手动交付包交换资源。

当前原型可实际操作筛选、标签、批注、版本选择、评审、检查、计划确认和 JSON 清单下载。AI 推理、模型安装、SSH 连接、文件存储服务与引擎写入均未执行。

## 维护与验证

编辑 `prototype/src/` 后运行：

```sh
node prototype/build.mjs
node prototype/qa.cjs
node prototype/workspace-check.cjs
node prototype/focused-flow-check.cjs
node prototype/single-brand-check.cjs
```

验证需 Playwright 与 Chrome，可用 `GAMESPARKER_PLAYWRIGHT` 指定已安装的 Playwright 包目录。结果写入 `prototype/.qa/`。

本轮报告与页面截图位于 [ui-v082](docs/ui-v082/)；包括三栏调宽、宽度记忆与复位、版本批注隔离、叠加对比、团队评审、Godot 固定版本交付、模型任务与安装计划、额度限制及响应式布局检查。这些结果只证明原型行为。

## 存档与同步

deployment_host 目录：`/home/operator/Projects/GameSparker`。文档、配图、原型及源码同步至 GitHub 私有仓库。

- `design-v0.11-before-agent-workspace` 保留 Agent 工作区调整前的 `0dcd38e`。
- `design-v0.12-before-docked-details` 保留固定详情栏与 Agent 调宽前的 `f3cf250`。
- `design-v0.12.1-before-focused-workspace` 保留三栏调宽与功能精简前的 `f459327`。
- `design-v0.13-before-single-brand` 保留品牌与顶栏调整前的 `162ab25`。
- `design-v0.13.1-before-full-height-directory` 保留目录顶端对齐前的 `3254a2d`。
- 既有归档与标签继续保留。
- 发布清单记录各文件 SHA-256；既有存档保留原始校验信息。
