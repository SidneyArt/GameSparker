# GameSparker

面向游戏制作的 AI 素材创作与引擎交付平台。当前交付为 **v0.15.13 设计文档与 v0.10.18 交互原型**。参赛设计以道具生成与编辑、Pi、ACP 和 Codex Image 贯穿版本评审、Godot 交付。

- [设计文档](docs/GameSparker%20设计文档.md)
- [交互原型](prototype/GameSparker-ui.html)：下载后用浏览器打开，底部状态栏可切换创空间体验与 DGX 私有部署预览。
- [v0.8 存档](archive/2026-11-18-v0.8/README.md)与 [v0.7 存档](archive/2026-11-17-v0.7/README.md)：保留供赛后改造。
- [Tiny Swords 本机测试工程](prototype/test-projects/README.md)。可用自己下载的素材生成独立测试工程，预览 PNG 和 Aseprite 源文件，验证评审与 Godot 交付。

共享顶栏中的项目名可打开菜单，切换 Sylva 示例、Tiny Swords 测试工程或新建本机库。Agent 收起后仍可从顶栏切换项目。“导入素材”位于资产目录的“全部资源”上方。deployment_host 的个人预览已预置 Tiny Swords。官方素材保存在私有仓库的 test-projects/tiny-swords。项目状态保存在当前页面会话。

## 设计范围

左侧与 Agent 对话，右侧是资产工作区。目录从窗口顶端开始，资产页签和搜索排在目录右侧，详情固定占据最右一列。Agent、目录和详情可分别拖宽，浏览器记住宽度。双击分隔线恢复默认，方向键可微调。桌面为素材区至少保留 320 px，窄屏从详情页返回资产库。

最左窄栏的 Logo 可展开和收起 Agent。悬停或键盘聚焦时显示带方向箭头的面板图标。历史和新建会话在窄栏中保持原位。会话标题位于项目选择器下方，空会话内容区居中显示放大的 GameSparker 标志和名称。首条消息发送后，标识淡出，消息淡入，输入框位置保持稳定。开场提示紧贴快捷建议和底部输入框，发送后可在上方查看消息和候选结果。会话历史在同一区域切换，开合保留草稿与引用。

“资产”“评审”“交付”依次排列。快捷栏底部是头像，运行配置在头像上方。目录栏通过箭头切换资产库和已链接项目，可增改源目录到引擎目标目录的映射。目录使用英文 snake_case，中文显示名称和标签保留。

资产库按名称、标签、源文件名或扩展名搜索。目录名、筛选与视图共用一条工具栏，清除筛选保留当前目录。资源详情可对比历史版本或在预览图上框选并留言。评审详情可拖宽、点击缩略图打开指定版本的大图，退回记录可关联本轮区域标记。模型页从右栏配置任务，Godot 从检查、确认到下载使用同一个主操作位置。

图片预览的 RGBA 显示原图。R、G、B、A 用红、绿、蓝、灰白区分，单击显示对应灰度通道，按住 Shift 单击可组合通道。查看 PNG 的 R、G、B 时，Alpha 为 0 的像素仍会显示存储的颜色。背景可选棋盘、深色、中灰、白色或自定义颜色，切换时保留缩放和所选通道。原始通道无法读取时，预览会显示提示。参考 [RenderDoc 纹理查看器](https://github.com/baldurk/renderdoc/blob/v1.x/docs/window/texture_viewer.rst#channels-selector)。

Agent 支持选中或拖入引用。浏览器读取文件，按需求调整图片尺寸、输出 PNG 并复检。结果直接出现在对话里，工具记录可展开查看。图片可存为候选并按版本送审。产品方案中的内置 Agent 使用 Pi 内核，原型目前使用浏览器本地工具。

内置版本库管理资产原件和候选。评审支持列表、网格与双击批注。确认通过会将固定版本直接送入当前链接项目的交付流程，检查通过即生成待执行的 SVN 提交方案。比赛首版优先验收 Godot，Unity 和 Unreal 提供配置预览。由私有服务执行实际导入与 SVN 提交，并以仓库 revision 确认交付。代码及设计文档使用 Git。

创空间提供有限的生成、编辑、版本评审与 Godot 示例体验。初始设计额度为每项目增量 100 MiB、单文件 10 MiB、每资产五个版本、三次 AI 执行、24 小时有效期；这是产品预算，不是魔搭官方配额。DGX 私有版保留长期仓库、模型安装、SSH、正式权限、ACP 与本机 Godot 插件入口。两套实例不建立常驻连接，通过手动交付包交换资源。

可直接拖入 PNG、JPEG 或 WebP，在当前页面会话内查重、查看原图和批注。刷新或关闭后会清除图片。交付功能下载版本与路径的 JSON 清单。AI 推理、模型安装、SSH 连接、长期存储和引擎写入仍属于正式版实施范围。

## 维护与验证

编辑 `prototype/src/` 后运行：

```sh
node prototype/build.mjs
node prototype/qa.cjs
node prototype/workspace-check.cjs
node prototype/focused-flow-check.cjs
node prototype/quota-check.cjs
node prototype/single-brand-check.cjs
```

验证需 Playwright 与 Chrome，可用 `GAMESPARKER_PLAYWRIGHT` 指定已安装的 Playwright 包目录。结果写入 `prototype/.qa/`。

本轮报告与页面截图位于 [ui-v1011](docs/ui-v1011/)；包括三栏调宽、宽度记忆与复位、版本批注隔离、叠加对比、逐层浏览资产目录、双击展开目录树、递归筛选子目录、评审视图切换、双击批注、自动交付、Godot 固定版本交付、模型任务与安装计划、额度限制及响应式布局检查。这些结果只证明原型行为。

## 存档与同步

deployment_host 是开发、部署与单台 DGX Spark 验证节点。通过 `ssh deployment_host` 进入后，在 `/home/operator/Projects/GameSparker` 下开发，`main` 跟踪 GitHub 私有仓库的 `origin/main`。

在 deployment_host 上运行 `~/.local/bin/node prototype/build.mjs` 构建原型。预览由用户服务 `gamesparker-prototype-preview.service` 提供，监听 deployment_host 的 Tailscale 地址和 8765 端口。原型和 Tiny Swords 测试资源均由 deployment_host 提供。

首轮验证覆盖 ARM64 构建、HTTP 预览、素材读取与 NVIDIA GB10 的 CUDA 显存分配和数据读写。接入正式服务后，再在同一台 deployment_host 验收 Agent、图像推理、版本库和 Godot 交付。

- `design-v0.11-before-agent-workspace` 保留 Agent 工作区调整前的 `0dcd38e`。
- `design-v0.12-before-docked-details` 保留固定详情栏与 Agent 调宽前的 `f3cf250`。
- `design-v0.12.1-before-focused-workspace` 保留三栏调宽与功能精简前的 `f459327`。
- `design-v0.13-before-single-brand` 保留品牌与顶栏调整前的 `162ab25`。
- `design-v0.13.1-before-full-height-directory` 保留目录顶端对齐前的 `3254a2d`。
- `design-v0.13.2-before-conversation-refresh` 保留会话与工作区外观调整前的 `78e9df5`。
- `design-v0.14-before-asset-corners` 保留调整资产圆角前的 `492ad8c`。
- `design-v0.14.1-before-linked-projects` 保留目录与交付调整前的 `f677382`。
- `design-v0.15-before-shared-rail` 保留合并快捷栏前的 `619c97f`。
- `design-v0.15.1-before-review-feedback` 保留评审交互调整前的 `bee6d9a`。
- `design-v0.15.2-before-agent-start` 保留调整新会话布局前的 `2837706`。
- `design-v0.15.3-before-agent-composer` 保留输入框与快捷栏调整前的 `bd9f969`。
- `design-v0.15.4-before-agent-chat` 保留本轮 Agent 对话调整前的 `755d437`。
- 既有归档与标签继续保留。
- 发布清单记录各文件 SHA-256；既有存档保留原始校验信息。
- `design-v0.15.5-before-review-delivery` 保留调整评审视图与自动交付前的 `2056fd3`。
- `design-v0.15.6-before-directory-expand` 保留目录双击展开前的 `e892c47`。
- `design-v0.15.7-before-directory-filter` 保留启用子目录筛选前的 `2b16692`。
- `design-v0.15.8-before-agent-navigation` 保留重排 Agent 侧栏前的 `39e5890`。
- `design-v0.15.9-before-agent-welcome` 保留调整空会话品牌位置前的 `0a0522f`。
- `design-v0.15.10-before-agent-welcome-motion` 保留放大标识和增加首条消息过渡前的 `e2849cc`。
