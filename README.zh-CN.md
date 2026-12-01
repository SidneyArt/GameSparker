<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/branding/game-sparker-banner-v3-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/branding/game-sparker-banner-v3-light.png">
    <img src="./docs/assets/branding/game-sparker-banner-v3-dark.png" alt="Game Sparker" width="680">
  </picture>

  <p><strong>资产优先、工程先行的 AI 游戏开发工作台。</strong></p>
  <p>
    <a href="./README.md">English</a> | <strong>简体中文</strong>
  </p>
  <p>
    <img alt="Electron 45" src="https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white">
    <img alt="NVIDIA DGX Spark" src="https://img.shields.io/badge/NVIDIA-DGX%20Spark-76B900?logo=nvidia&logoColor=white">
    <img alt="Agents: Pi · Codex · ACP" src="https://img.shields.io/badge/Agents-Pi%20%C2%B7%20Codex%20%C2%B7%20ACP-6C63FF">
    <a href="https://github.com/SidneyArt/GameSparker/releases/latest"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/SidneyArt/GameSparker?label=release&color=2EA043"></a>
    <a href="./LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-007EC6"></a>
  </p>
  <p>
    <a href="https://github.com/SidneyArt/GameSparker/releases/latest"><strong>下载 Windows 版</strong></a> ·
    <a href="#快速开始">快速开始</a> · <a href="#功能总览">功能总览</a> · <a href="./docs/README.md">操作教程</a>
  </p>
  <img src="./docs/assets/screenshots/playtest.webp" alt="桌面客户端左侧 Pi Agent 检索资产并核验布局，右侧使用 iPhone 18 Pro Max 横屏预设试玩像素农场" width="1200">
  <p><em>左侧内置 Pi Agent（Qwen3.8-27B）按资产路径检索、修改并自动检查布局，右侧同窗口以 iPhone 18 Pro Max 横屏试玩像素农场。</em></p>
</div>

## 为什么做 Game Sparker

市面上的 AI 做游戏工具大多把重心放在“一句话生成 Demo”——对话结束时素材散落、版本断层、代码与资源路径脱节，很难持续迭代。**Game Sparker 基于「资产优先、工程先行」的理念而建**：一切从规范化的工程目录与多模态资产库出发，把素材检索、本地／云端全模态生成、2D/3D 加工、无限白板、多运行时 Agent、跨设备试玩与 Git／SVN 收拢进同一套工程闭环，让 AI 游戏开发从一次性玩具走向可维护、可回溯的工程化生产。

## 内置 Agent（Pi）与外部 Agent 接入

- **GameSparker 内置 Agent（Pi 内核）**：选用开源 `pi-coding-agent` + `pi-ai`，默认系统提示词控制在 **1,000 Token 以内**，启动与每轮 Prefill 更快；极低上下文开销特别契合单台 DGX Spark 上托管的 `Qwen3.8-27B` 等本地开源模型，并补齐了单图历史清理、长对话自动压缩、推理档位映射与 JSONL 工程分支。
- **外部编程 Agent 接入**：通过 **Stdio JSON-RPC** 桥接 **Codex**，并通过 **ACP** 接入 **Claude Code、OpenCode、DeepSeek Harness、Antigravity CLI 与 CodeBuddy Code**；每轮动态拉起仅绑定本机的 **临时工作区 MCP 服务**，把 GameSparker 的资产检索、规格门禁、白板、Blender 与试玩工具反向暴露给外部 CLI 共用。

<p align="center">
  <img src="./docs/assets/screenshots/supported-agent-runtimes.webp" alt="GameSparker 支持的多运行时 Agent 生态：内置 Pi、Codex、Claude Code、OpenCode、DeepSeek Harness、Antigravity CLI 与 CodeBuddy Code" width="1120">
</p>

## 从素材到试玩

| 步骤 | 在桌面客户端中操作 |
| --- | --- |
| **找到素材** | 导入文件或打开已有工程，按标签、类型、颜色和尺寸筛选。配置向量服务后，可以按画面内容做语义搜索。 |
| **编辑与生成** | 在白板上连接参考素材和生成节点，产出直接保存到工程。支持像素重采样和描边、图片与视频的绿底／紫底／自定义色抠像，也可以拖动视频帧标记，预览并导出序列帧。 |
| **与 Agent 一起检查** | 在素材或试玩画面上标注，把文件版本和批注发给 Agent，并审阅改动。打开 GLB 可检查材质通道、线框、尺寸和动画。 |
| **试玩与版本管理** | 打开 HTML 入口、切换设备预设与方向，或让 Agent 检视和操作试玩。查看差异和历史，批量暂存 Git 文件、操作 Git 远端，也可更新和提交 SVN 工作副本。 |

<p align="center">
  <img src="./docs/assets/screenshots/workspace.webp" alt="像素农场资产库里的池塘、树苗、背景和精灵图集" width="1200">
  <br><em>从模板新建的像素农场工程及其资产库。</em>
</p>

## 功能总览

| 功能与实际用法 | 桌面实录（点击放大） |
| --- | --- |
| **工程与资产**<br>打开模板或已有目录，在终端查看同一批文件。按尺寸、颜色或标签筛选，在详情里核对版本。 | <a href="./docs/assets/screenshots/project-terminal.webp"><img src="./docs/assets/screenshots/project-terminal.webp" alt="桌面端左侧的 PowerShell 列出像素农场素材，右侧显示同一目录的缩略图" width="145"></a> <a href="./docs/assets/screenshots/asset-details.webp"><img src="./docs/assets/screenshots/asset-details.webp" alt="Game Sparker 资产库中选中像素农场的鱼池素材，右侧显示详情" width="145"></a> |
| **按内容找素材**<br>在 Tiny Swords 根目录搜「水花」。普通搜索无匹配；开启 AI 后，子目录中的 Water Splash.png 排在首位。 | <a href="./docs/assets/screenshots/search-comparison.webp"><img src="./docs/assets/screenshots/search-comparison.webp" alt="左侧关闭 AI，右侧开启 AI，Water Splash.png 排在首位" width="320"></a> |
| **白板与生成**<br>将场景和角色图集连到生成节点，按节点自选生成模型，选中白板节点时 Agent 输入框自动同步当前上下文，生成结果直接存回工程。 | <a href="./docs/assets/screenshots/whiteboard.webp"><img src="./docs/assets/screenshots/whiteboard.webp" alt="像素农场白板中的场景、鱼池、角色动作图集和农具图集" width="320"></a> |
| **像素与透明素材**<br>支持主色聚类像素重采样与精确描边；色键去底新增滑动对比预览与「边缘净化」（自动修色、内缩去边、纯色收边、邻色收边），后两张图对比去绿边效果。 | <a href="./docs/assets/screenshots/pixel-tools.webp"><img src="./docs/assets/screenshots/pixel-tools.webp" alt="胡萝卜筐从 150 × 150 重采样到 75 × 75 的并排对比" width="76"></a> <a href="./docs/assets/screenshots/outline.webp"><img src="./docs/assets/screenshots/outline.webp" alt="胡萝卜筐添加 2 px 白色纯色描边前后的并排对比" width="76"></a> <a href="./docs/assets/screenshots/chroma-key.webp"><img src="./docs/assets/screenshots/chroma-key.webp" alt="绿底色键滑动对比并开启邻色收边 2 px" width="76"></a> <a href="./docs/assets/screenshots/chroma-key-edge-compare.webp"><img src="./docs/assets/screenshots/chroma-key-edge-compare.webp" alt="关闭边缘净化残留绿边与开启邻色收边 2 px 后的轮廓细节对比" width="76"></a> |
| **视频与序列帧**<br>使用与图片同款的色键与「边缘净化」（自动修色、内缩去边、纯色收边、邻色收边）实时去底并导出透明 WebM，或拖动时间轴取帧点并导出序列帧。 | <a href="./docs/assets/screenshots/video-key.webp"><img src="./docs/assets/screenshots/video-key.webp" alt="视频色键工具去除紫底并开启 2 px 邻色收边" width="145"></a> <a href="./docs/assets/screenshots/video-tools.webp"><img src="./docs/assets/screenshots/video-tools.webp" alt="视频时间轴、取帧点和序列帧播放预览" width="145"></a> |
| **Blender 与模型检视**<br>支持后台 Blender 建模或调用开源 3D API（`Pixal3D` + `SkinTokens`），并在内置 3D 检视器对照 PBR 材质通道、线框和 3D 测距。 | <a href="./docs/assets/screenshots/model-inspection.webp"><img src="./docs/assets/screenshots/model-inspection.webp" alt="AnisotropyBarnLamp.glb 在桌面端内置 3D 检视器中显示多个材质通道" width="145"></a> <a href="./docs/assets/screenshots/model-wireframe.webp"><img src="./docs/assets/screenshots/model-wireframe.webp" alt="桌面 3D 预览中壁灯金属材质上覆盖着线框" width="145"></a> |
| **批注与 Agent**<br>在定格画面标出围栏入口，将编号、坐标和素材版本送入会话，让 Agent 针对同一画面列出修改步骤。 | <a href="./docs/assets/screenshots/visual-annotation.webp"><img src="./docs/assets/screenshots/visual-annotation.webp" alt="在像素农场场景的土路上标出围栏缺口并添加批注" width="145"></a> <a href="./docs/assets/screenshots/agent-plan.webp"><img src="./docs/assets/screenshots/agent-plan.webp" alt="像素农场桌面工程左侧开启 Agent 计划模式，右侧显示资产库" width="145"></a> |
| **通过 MCP 连接游戏引擎与软件**<br>主机配置内置「MCP 管理」，带 Godot、Unity、Unreal Engine、Blender 与 Aseprite 快捷模板，启用后自动注入 ACP Agent 会话。 | <a href="./docs/assets/screenshots/host-mcp.webp"><img src="./docs/assets/screenshots/host-mcp.webp" alt="主机配置中的 MCP 管理界面，展示 Godot、Unity、Unreal Engine、Blender 与 Aseprite 预设和已配置服务" width="320"></a> |
| **试玩与提交**<br>旋转设备检查镜头和操作栏，再审阅对应文件的差异。Git 可暂存选定文件，SVN 可按文件提交工作副本改动。 | <a href="./docs/assets/screenshots/playtest-portrait.webp"><img src="./docs/assets/screenshots/playtest-portrait.webp" alt="桌面客户端右侧使用 440 × 956 CSS 像素的 iPhone 18 Pro Max 竖屏预设试玩像素农场" width="145"></a> <a href="./docs/assets/screenshots/version-control.webp"><img src="./docs/assets/screenshots/version-control.webp" alt="像素农场工作区的版本管理面板显示游戏设计文档的 Git 差异" width="145"></a> |

**试玩时如何判断改动有效？** 在像素农场横屏试玩中，商店标签拉宽后出现变形。修复时保留两端像素，只重铺中段纹理，再检查竖屏时镜头能否随角色平稳停下。糖果三消则用固定开局复测同一步交换，同时核对分数从 0 到 30、剩余步数从 10 到 9。

<details>
<summary>完整功能索引与配置细节</summary>

### 工程与工作区

- **工程入口**　创建空白目录工程、从三个内置模板创建工程，或打开已有目录。每个模板都附有可编辑素材、试玩入口和游戏设计文档。

- **工作区布局**　在侧栏切换工程，并排使用 Agent 和工作区。用标签页切换资产库、白板、设计文档、试玩、终端和版本管理。

- **主机与目录**　管理本机与 SSH 主机、选择工程位置、检查连接。在远程终端处理工程文件，多台客户端可连接同一 SSH 工作区。

### 资产库与检索

- **导入与整理**　导入文件或目录、将素材直接拖拽到文件夹移动整理、框选多项、管理工程标签与收藏；桌面端本机与 SSH 工程均已解除素材体积上限。

- **筛选与定位**　按名称、标签、颜色、尺寸、批注、日期、类型和格式缩小范围；在工程目录定位文件，本机工程还可在资源管理器打开。

- **语义与以图搜图**　启用 AI 模式后，可用文字描述检索图像、视频、模型、Markdown 和音频，也可拖入或粘贴参考图查找相似图片与视频。向量检索需配置嵌入服务，音频内容检索使用 CLAP。

- **素材版本与文档**　在版本化工程中浏览历史版本，给 Agent 引用指定版本。打开 Markdown 可按大纲跳转、预览正文并引用选段。

### 白板与媒体制作

- **白板编排**　在工程内保存白板，摆放图片、模型、音视频、文件与 Markdown 卡片。通过连线给生成节点传参考，用画笔、形状、箭头、颜色和橡皮做标记，支持撤销与重做。

- **素材模板**　从角色、动作帧、地图、道具 UI、生物、场景、换装和特效预设开始。动作覆盖待机、行走、奔跑、攻击、受击与倒地。模板面板也提供 3D 道具、视频过场、循环配乐、音效、配音以及任务和对话文案。

- **生成与回存**　按主机配置生成文字、图片、视频、3D、配音、音效或音乐。图像编辑可引用原图；预览候选结果后保存到工程，供白板或试玩继续使用。

- **图片工具**　裁剪、重采样为像素画、调节像素块与色板、切换抖动、添加描边。可按网格拆分图集，或将绿底、紫底与自定义底色转为透明通道，并配合「边缘净化」（自动修色、内缩去边、纯色收边与邻色收边）清除轮廓残边。

- **音视频与序列帧**　预览播放并设置入点、出点做快速剪辑。视频支持色键抠像与图片同款「边缘净化」（自动修色、内缩去边、纯色收边、邻色收边），实时导出带透明通道的 WebM，也支持拖动取帧位置并导出序列帧。

### 3D 检视与画面反馈

- **模型检视**　旋转、缩放、切换视角和网格，检查线框、法线、金属度、粗糙度等材质通道，播放骨骼动画，用测量线段核对尺寸。

- **模型比较与导出**　并排、叠加或擦拭比较两个版本，可同步视角。调整材质后保存，导出含贴图的 GLB，或生成旋转展示 GIF。配置 Blender 后可保留可编辑的场景源文件。

- **画面批注**　在素材预览或试玩定格画面上画框、箭头、手绘或编号文字。试玩支持拾取 DOM 元素，把选区、元素和视口信息一起带入 Agent 会话。


### Agent 协作与试玩

- **运行时与模型**　内置 Pi 运行时（`@earendil-works/pi-coding-agent`）支持多模型供应商，另通过 Stdio JSON-RPC 连接 Codex，以及经 ACP + 随轮次启停的 Streamable HTTP MCP 接入 Claude Code、OpenCode、DeepSeek Harness、Antigravity CLI 与 CodeBuddy Code。

- **会话与上下文**　新建、切换和恢复会话，引用文件、图片、素材版本、批注或消息选段。使用斜杠命令、技能与插件；支持的运行时可使用计划模式、目标和子 Agent。

- **执行与审阅**　查看工具调用和执行进度、处理授权与提问、排队发送后续消息、运行中补充指示。预览候选产物、保存结果，并查看会话用量。

- **设备预览**　运行工程 HTML，切换自适应、手机预设、自定义视口或全屏。可旋转横竖屏、收藏机型、显示设备外框与摄像头开孔，并通过局域网预览入口在真机打开。

- **Agent 操控试玩**　让 Agent 打开游戏、读取页面、选择设备、检查布局、点击、输入、按键和截图。可用同一任务复查两个方向下的按钮和面板位置。

### 版本管理、设置与运维

- **Git**　初始化仓库、检查工作区和暂存区、逐项或批量暂存与取消暂存，查看文件差异、提交和分支历史，拉取、推送或首次发布分支。

- **SVN**　连接仓库与工作副本，查看改动，选择文件提交，更新工作副本，按修订查看历史与文件差异，检查命令输出。

- **个人设置与引导**　切换中英文、明暗主题和内容字号，单独调整 Agent 与 Markdown 字号。管理通知、重进新手引导，通过首页教程练习工程、素材、SSH、Git、SVN 与快捷键。

- **主机配置与部署**　按主机管理供应商、技能、插件、外部 MCP 服务和服务模型，选择默认项并测试连接。Windows 支持本机工作区与客户端更新，Linux 可部署远程工作区、备份和恢复；管理员还可开设带时间及用量限制的试用工程。

</details>

## 三个可试玩的模板

| 模板工程 | 可以体验什么 |
| --- | --- |
| **像素农场** | 种植作物，把收获送到商店，再解锁苹果树、鱼池和蜂箱。工程里的精灵图集、音频和游戏设计文档可以直接编辑。 |
| **窗畔晨昏** | 切换台灯、打开柜门，在光线随时间变化的房间里摆放物件，并加入可交互触发骨骼舔爪动画与呼噜声的橘猫猫窝。场景使用可编辑 3D 素材。 |
| **糖果三消** | 在竖屏 6 × 6 棋盘上交换糖果、触发连消，观察小熊对消除结果的反应。 |

<p align="center">
  <img src="./docs/assets/screenshots/templates-home.webp" alt="Game Sparker 桌面客户端主页的三个模板和内置教程" width="1200">
  <br><em>从首页创建像素农场、窗畔晨昏或糖果三消工程，打开后即可试玩。</em>
</p>

## 快速开始

### Windows 客户端

1. 下载 Windows 安装包。[GitHub Releases](https://github.com/SidneyArt/GameSparker/releases/latest)
2. 打开 Game Sparker，在首次引导中选择 Agent 供应商，也可以稍后在设置里配置。[Agent 教程](./app/web/tutorials/first-agent.zh-CN.md)
3. 在「模板工程」中选择「像素农场」，为新工程选一个目录。从资产库打开 `index.html` 开始试玩。[创建工程教程](./app/web/tutorials/first-project.zh-CN.md)

### 网页版初始配置

在新手引导的「模型供应商 → 快捷接入」点「使用魔搭账号登录」，在新标签页点「确认授权」。返回后即可在 Agent 中选择魔搭 API-Inference 模型，用于对话、创建和修改工程资源。首次调用需要为魔搭账号绑定已实名认证的阿里云账号。[网页工作区](https://modelscope.cn/studios/Sidney000/GameSpaker) · [API-Inference 使用限制](https://modelscope.cn/docs/model-service/API-Inference/limits)

### Linux 与 SSH 工作区

用持有工程文件的 Linux 账号在仓库根目录运行部署脚本。脚本使用 Node.js 24，可通过 Docker Compose 准备 PostgreSQL 17，并注册 systemd 用户服务。

```sh
bash app/deploy/workspace.sh
```

在 Windows 客户端的「主机管理」里添加 SSH 主机，然后打开该主机上的工程。[SSH 教程](./app/web/tutorials/ssh.zh-CN.md) · [部署手册](./app/README.md#从源码包复现)

## 配置

| 配置项 | 操作入口 |
| --- | --- |
| **Agent 供应商** | 为工程所在的执行主机选择 Agent 运行时与模型。[Agent 配置教程](./app/web/tutorials/first-agent.zh-CN.md) |
| **MCP 管理** | 按主机添加 Stdio 或 Streamable HTTP 外部 MCP 服务，一键连接 Godot、Unity、Unreal Engine、Blender 与 Aseprite。 |
| **语义搜索与素材生成** | 在主机设置中填写模型服务地址和所需凭据，或接入单台 DGX Spark 本地全模态服务。[模型服务配置](./app/README.md#配置模型和-agent) |
| **Blender** | 在执行主机上配置 Blender，供 Agent 编辑场景并导出 GLB 检视。[可选服务](./app/素材与依赖来源.md) |

### 单台 DGX Spark 本地模型生态

在单台 **NVIDIA DGX Spark（128 GB 统一内存）** 上，只固定语义检索底座（**`Qwen3-VL-Embedding-8B`** · `8.0 GiB` + `CLAP`）常驻以保障跨模态找素材在线，其余推理与 2D／3D／视频／音频模型按开发阶段自由拼装至 **94.8–101.1 GiB**（预留约 19–24 GiB 系统缓冲）：

- **全离线开发 + 过场视频（`94.8 GiB`）**：`Embedding` + `Qwen3.8-27B`（TensorFold，8k–32k 上下文 Prefill 约 `1,630–1,860 tok/s`，单路 Decode 约 `58 tok/s`，代码投机采样可达 `136.9 tok/s`）+ `MiniMax-H3-768p`（Sol-H3 Spark 实测 `1344 × 768` / 5 s 有声视频热推理 `56.32 s`）。
- **全本地 2D / 3D / 音频工坊（`96.6 GiB`）**：`Embedding` + `27B` + `FLUX.2 [klein] 4B` 像素 LoRA + 独立 HTTP API 接入的开源 3D 建模/绑骨模型（`Pixal3D` + `SkinTokens`）+ `ACE-Step` / `Qwen3-TTS` / CPU `Stable Audio 3 Small-SFX`。
- **2K 原画 → 3D 绑骨产线（`95.9 GiB`，免 `27B`）**：`Embedding` + `MiniMax-H3-Image`（SGLang MXFP8 `2048 × 2048`）+ `Pixal3D` + `SkinTokens`。
- **2D 原画 + 像素 + 精品音画批产（`101.1 GiB`，免 `27B`）**：`Embedding` + `H3-Image` + `FLUX` + `MiniMax-Music3` + `Qwen3-TTS`，Agent 侧配合云端 Codex / Claude。

<p align="center">
  <img src="./docs/assets/screenshots/dgx-model-combinations.png" alt="单台 128 GB DGX Spark 上固定 8.0 GiB 语义检索底座与四套满载模型组合" width="1000">
  <br><em>单台 DGX Spark 上固定 8.0 GiB 语义检索底座与四套满载模型组合。</em>
</p>

<p align="center">
  <img src="./docs/assets/screenshots/service-settings.webp" alt="桌面客户端的服务模型页，展开了语义搜索配置" width="1200">
  <br><em>在「服务模型」中为执行主机配置语义搜索。资源生成与 Agent 供应商各有设置入口。</em>
</p>

## 架构

Windows 客户端由 Electron 和 React 工作区组成，Fastify 提供资产、主机配置、Agent 调度和版本管理服务。Agent 内核全部采用 **TypeScript（ESM）** 编写，将内置 Pi 运行时（`@earendil-works/pi-coding-agent`）、Stdio JSON-RPC 桥接的 Codex 以及通过 ACP + 临时 Streamable HTTP MCP 接入的外部 CLI 统一到同一套经 TypeBox／Zod 校验的工作区工具层。客户端本机模式内嵌 PGlite，Linux 工作区使用 PostgreSQL 17，工程文件保存在执行主机上。

| 目录 | 内容 |
| --- | --- |
| [`app/web`](./app/web) | 工作区界面、素材工具与试玩 |
| [`app/server`](./app/server) | 工作区接口、存储和 Agent 调度 |
| [`app/desktop`](./app/desktop) | Electron、SSH、桌面打包和可试玩模板 |
| [`app/shared`](./app/shared) | 共享接口与文件格式 |
| [`app/deploy`](./app/deploy) | Linux 部署和模型服务脚本 |

## 开发

使用 Node.js 24。最后一条命令在 Windows 上运行，用于打包客户端。

```powershell
npm --prefix app ci
npm --prefix app/desktop ci
npm --prefix app run test:all
npm --prefix app run build
npm --prefix app/desktop run build
```

## 许可证

Game Sparker 采用 [Apache License 2.0](./LICENSE)。第三方素材和依赖遵循各自的许可条款。[第三方来源与署名](./app/素材与依赖来源.md)

## 文档

- [操作教程和快捷键](./docs/README.md)
- [架构概览](./ARCHITECTURE.md)
- [Windows 发布与更新](./app/README.md#windows-发布与更新)
- [网页工作区与魔搭部署](./app/deploy/modelscope.md)
- [素材与依赖来源](./app/素材与依赖来源.md)
