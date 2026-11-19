# GameSparker 正式版

应用入口是 deployment_host 的 `8770` 端口。此前的原型也可从 deployment_host 的 `8765` 端口打开。正式版使用同一台机器上的 PostgreSQL、不可变图片对象库、标签识别队列、Agent 任务和 Godot 校验。首次进入可检测两个 Pi 连接、Codex ACP 和图像标签服务，或直接打开 Tiny Swords 示例工程。首次设置可从工作区底部重新打开。

## 在 deployment_host 启动

需要 Node.js 24、Docker Compose、Tailscale 和已安装的 Godot 4。Codex CLI 使用 deployment_host 上运行服务的账号和该账号的本地登录。模型网络配置、数据库口令和管理员令牌保存在 `~/.config/gamesparker/production.env`，数据库在 Docker 命名卷，素材、候选与检查数据在 `~/.local/state/gamesparker/production`。

```sh
export GAMESPARKER_VISION_WEIGHTS=/path/to/qwen3.5-4b-nvfp4
bash app/deploy/vision-deployment_host.sh
GAMESPARKER_QWEN_PROFILE=pi-local bash app/deploy/vision-deployment_host.sh
bash app/deploy/image-deployment_host.sh
bash app/deploy/deployment_host.sh
systemctl --user status gamesparker.service
```

视觉运行器在 deployment_host 的 `127.0.0.1:8092/v1` 接收图片。脚本使用本地准备好的 ARM64 vLLM 镜像与 Qwen3.5 4B NVFP4 权重。权重路径和镜像可通过 `GAMESPARKER_VISION_WEIGHTS`、`GAMESPARKER_VLLM_IMAGE` 配置。第一次启动可能需要编译 GPU 内核；以 `/v1/models` 和一条实际图片请求为就绪依据。

Pi 默认使用既有的 deployment_host `qwen3.8-flash-next`。模型地址、ID 和密钥分别由 `GAMESPARKER_PI_URL`、`GAMESPARKER_PI_MODEL` 和 `GAMESPARKER_PI_KEY` 设置。在会话里选择“内置 Agent”，再将执行位置设为“deployment_host · 本机”，即可使用同机 `127.0.0.1:8094/v1` 的 Qwen3.5 4B。它支持工具调用和每轮一张图。已部署实例可在 `production.env` 加入 `GAMESPARKER_PI_LOCAL_URL=http://127.0.0.1:8094/v1` 与 `GAMESPARKER_IMAGE_LOCAL_URL=http://127.0.0.1:7871` 后重启应用服务。

Codex ACP 接收用户选择发送的原图和批注快照，并使用受限素材工具。Codex Image 通过已登录的 Codex CLI 调用图像工具。deployment_host 本机图像后端在固定版本的 Stable Diffusion v1.5 上运行 CUDA 文生图及参考图编辑。首次启动本机图像后端会下载权重，`/health` 在模型加载后返回就绪。模型条款见 [Stable Diffusion v1.5 模型卡](https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5)。

单机验收时，在 `production.env` 设置 `GAMESPARKER_SINGLE_DGX=true` 后重启应用服务。内置 Agent 会使用 deployment_host 本机 Qwen，标签识别和图像后端使用本机端点。在该模式下，Codex ACP 与 Codex Image 关闭。可以使用同机 Godot 验证本机模型生成的候选。

## 工作流

- 导入 PNG、JPEG 或 WebP 后先生成草稿。图片识别从项目的现有标签中选择匹配项，用户可编辑结果。确认提交会移动资源库版本指针。
- 可以在预览中框选并保存意见。引用给 Agent 时可查看批注数。发送的消息固定原图、版本与批注快照。
- Pi 和 Codex ACP 可处理授权图片、检查尺寸和透明区域，并保留工具记录。保存候选时可新建素材，也可基于未发生变化的引用版本保存更新草稿。
- 第一次 PNG 检查固定本轮的目标尺寸、透明度和留白。输入不符合规格时按同一目标复检，通过后才提供候选保存。最终画布包含留白。
- 选择“从模板创作”，使用像素道具图标模板。文生图从描述生成素材，参考图编辑固定选中版本。任务保存模型原图、提示词、模型和检查记录。通过检查的候选是 256 × 256 RGBA PNG，四周有至少 12 px 透明留白。本机模型生成的底色无法可靠去除时，最多再生成两次，并保留每次原图和失败原因。
- 作者可以直接确认草稿入库，也可以把指定版本送给项目评审人。退回后保存新草稿重提。通过时确认该版本入库，并自动生成固定版本的 Godot 交付包。交付页可下载 ZIP，并在 deployment_host 的临时 Godot 工程中运行导入检查。
- 在接收工程选择“导入交付 ZIP”，预检清单、PNG 与哈希。确认同名项的拟用名称后，将整包登记为草稿，并保留原项目、资源和版本的来源记录。

首次配置的步骤保存、连接检测和起点选择参考了 [OhMyGame 首次配置源码](https://github.com/WhiteTowerAI/ohmygame/blob/35648c4e90c85f7f0610a046560e45f9086ae094/src/renderer/onboarding.tsx) 与 [状态存储源码](https://github.com/WhiteTowerAI/ohmygame/blob/35648c4e90c85f7f0610a046560e45f9086ae094/src/daemon/onboarding.ts)。

## 在 deployment_host 开设限额试用

试用入口在 deployment_host 的 Tailscale 地址与 `8771` 端口。试用和私有工作区各用自己的数据库账号、项目数据库和文件目录。访客开启后获得林地营地示例工程，可邀请一位评审人通过独立会话加入。示例包含项目原创的路标晶石、营火余烬和林地羽叶，位于 `app/examples`。

```sh
bash app/deploy/deployment_host.sh --prepare
bash app/deploy/trial-deployment_host.sh
```

默认同时保留 8 个试用工程。每个工程有 100 MiB 空间、24 个版本和 18 次模型调用，可在 `~/.config/gamesparker/trial.env` 调整新工程的额度。已分配的额度与到期时间保存在工程记录中。到期前可创作 24 小时，到期后有 24 小时查看和导出。项目导出包含 PNG 等源文件、版本和 SHA-256 清单。

AI 调用按本机 Pi 请求、标签识别、提示词转换和生图尝试计数。排队先预留调用和暂存空间，处理完成后按实际文件空间结算。到期停止写入和模型任务，导出期限结束后按持久化清单回收。共享素材仍被其他工程引用时会保留。

`test/trial-live.mjs` 在 deployment_host 的隔离验收库验证两个会话之间的项目隔离、本机调用计数、并发版本提交、评审往返和 Godot 下载。还会推进测试工程的到期时间，并在恢复服务后检查只读导出和文件回收。

## 在 deployment_host 备份与恢复

备份会检查模型任务是否空闲。备份期间暂时停止对应的 GameSparker 应用服务，完成后恢复运行。快照包含 PostgreSQL、图片对象、候选、模型原图和文件哈希清单。部署配置与登录凭据由管理员单独保管。

```sh
mkdir -p "$HOME/.local/state/gamesparker/backups"
bash app/deploy/snapshot-deployment_host.sh backup "$HOME/.local/state/gamesparker/backups/example"
bash app/deploy/snapshot-deployment_host.sh restore "$HOME/.local/state/gamesparker/backups/example" \
  gamesparker_recovered "$HOME/.local/state/gamesparker/recovered"
```

恢复使用新数据库和新数据目录。脚本会检查快照哈希、当前版本及发布指针。验证通过后，可用指向新数据库和目录的配置启动验收实例。

## 验证

```sh
cd app
npm ci
npm run build
npm test
```

`test/live.mjs` 用真实模型、图片、数据库和 Godot 验证导入、标签识别和 Agent 候选的交付。可用 `GAMESPARKER_TEST_RUNNERS=pi-local` 验证单机内置 Agent。`test/image-live.mjs` 用两个图像后端各做一次文生图和参考图编辑，并核对原图、透明边界、版本、ZIP 哈希和 Godot 加载。请将 `GAMESPARKER_TEST_URL` 指向独立验收数据库的应用实例。这些检查会调用真实模型并提交验收素材。

`test/review-live.mjs` 用作者和评审人两个身份验收退回、更新后重提及自动交付。为隔离验收实例传入作者的 `GAMESPARKER_TEST_TOKEN` 和评审人 `GAMESPARKER_TEST_REVIEWER`。评审请求走该实例的登录校验。

`test/package-live.mjs` 将实际导出的两张 PNG 连同清单导回另一个工程，检查同名预检、全包登记、来源、哈希和重试。

在 deployment_host 的单机配置中，`test/live.mjs` 用 Pi 读取 Tiny Swords 的指定版本，发现 64 × 64 不符合目标后修正为 80 × 80 并复检。`test/image-live.mjs` 的本机后端实测了 256 × 256 道具生成、固定版本编辑和 Godot 4.7.2 加载。两个验收都使用 deployment_host 本机模型。
