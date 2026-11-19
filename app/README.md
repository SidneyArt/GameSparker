# GameSparker 正式版

应用入口是 deployment_host 的 `8770` 端口。此前的原型也可从 deployment_host 的 `8765` 端口打开。正式版使用同一台机器上的 PostgreSQL、不可变图片对象库、标签识别队列、Agent 任务和 Godot 校验。首次进入可检测 Pi、Codex App Server 和图像标签服务，或直接打开林地营地示例工程。首次设置可从工作区底部重新打开。

## 从源码包复现

从仓库导出 `app` 即可获得独立源码包。包内有部署脚本、道具制作模板、Godot 校验工程以及项目原创的三张像素素材。首次配置、试用和验证脚本都使用 `app/examples` 中的素材。 [素材与依赖来源](素材与依赖来源.md)

```sh
git archive --format=zip --prefix=GameSparker/ -o GameSparker-source.zip HEAD app
```

在同一台 DGX Spark 上解压后，进入 `GameSparker` 并准备 Node.js 24、Docker Compose、NVIDIA Container Toolkit、已登录的 Tailscale、`curl`、`unzip` 和 Hugging Face CLI。按以下版本下载 Qwen 权重和 Godot ARM64。模型目录须包含 tokenizer 和图像处理配置。 [Qwen3.5 4B NVFP4](https://huggingface.co/LostGentoo/Qwen3.5-4B-NVFP4/tree/15ee6967ae92b3f71ebc362858952595734a2265) · [Godot 4.7.2](https://github.com/godotengine/godot-builds/releases/tag/4.7.2-stable)

```sh
export GAMESPARKER_VISION_WEIGHTS="$HOME/.local/opt/gamesparker-qwen"
hf download LostGentoo/Qwen3.5-4B-NVFP4 \
  --revision 15ee6967ae92b3f71ebc362858952595734a2265 \
  --local-dir "$GAMESPARKER_VISION_WEIGHTS"
printf '%s  %s\n' d8573c8126bd1ac4c748e9bf8878b303b57d69c2cd62035a4d9931870950ef95 \
  "$GAMESPARKER_VISION_WEIGHTS/model.safetensors" | sha256sum -c -

godot_dir="$HOME/.local/opt/gamesparker-godot-4.7.2"
godot_zip="$godot_dir/Godot_v4.7.2-stable_linux.arm64.zip"
mkdir -p "$godot_dir"
curl -fL -o "$godot_zip" \
  https://github.com/godotengine/godot-builds/releases/download/4.7.2-stable/Godot_v4.7.2-stable_linux.arm64.zip
printf '%s  %s\n' 5dd0d86405cf7e8adf79fb6377b38ba682a2846cb378ffe5364f38c01ad29b9d \
  "$godot_zip" | sha256sum -c -
unzip -o "$godot_zip" -d "$godot_dir"
export GAMESPARKER_GODOT_BIN="$godot_dir/Godot_v4.7.2-stable_linux.arm64"
```

按下节启动本机服务，随后从同一台机器的 Tailscale 地址打开 `8770` 端口。依次点击「开始设置」「继续」「打开示例工程」，用工作区的引导打开路标晶石、引用素材和进入交付。

## 在 deployment_host 启动

需要 Node.js 24、Docker Compose、Tailscale 和已安装的 Godot 4。Codex CLI 使用 deployment_host 上运行服务的账号和该账号的本地登录。模型网络配置、数据库口令和管理员令牌保存在 `~/.config/gamesparker/production.env`，数据库在 Docker 命名卷，素材、候选与检查数据在 `~/.local/state/gamesparker/production`。以下命令使用 NVIDIA vLLM 26.05.post1 的 ARM64 镜像。 [NVIDIA DGX Spark 镜像说明](https://docs.nvidia.com/nemoclaw/latest/user-guide/hermes/inference/local-inference/set-up-vllm)

```sh
export GAMESPARKER_VISION_WEIGHTS="${GAMESPARKER_VISION_WEIGHTS:-$HOME/.local/opt/gamesparker-qwen}"
export GAMESPARKER_VLLM_IMAGE=nvcr.io/nvidia/vllm@sha256:9204569b17ee4c0eff75194b8e6e458479c8aee18953b5ab9cf359fcdac659e2
docker pull "$GAMESPARKER_VLLM_IMAGE"
bash app/deploy/vision-deployment_host.sh
GAMESPARKER_QWEN_PROFILE=pi-local bash app/deploy/vision-deployment_host.sh
GAMESPARKER_IMAGE_TORCH_CU130=true bash app/deploy/image-deployment_host.sh
GAMESPARKER_SINGLE_DGX=true bash app/deploy/deployment_host.sh
systemctl --user status gamesparker.service
```

视觉运行器在 deployment_host 的 `127.0.0.1:8092/v1` 接收图片。脚本使用本地准备好的 ARM64 vLLM 镜像与 Qwen3.5 4B NVFP4 权重。权重路径和镜像可通过 `GAMESPARKER_VISION_WEIGHTS`、`GAMESPARKER_VLLM_IMAGE` 配置。第一次启动可能需要编译 GPU 内核；以 `/v1/models` 和一条实际图片请求为就绪依据。

私有部署可将默认 Pi 接到已有语言模型。deployment_host 私有版连接 deployment_host 的 `qwen3.8-flash-next`，地址、ID 和密钥分别由 `GAMESPARKER_PI_URL`、`GAMESPARKER_PI_MODEL` 和 `GAMESPARKER_PI_KEY` 设置。会话中的模型列表显示已配置的模型名。选择 `qwen3.5-4b-nvfp4` 可使用同机 `127.0.0.1:8094/v1` 的 Qwen3.5 4B，支持工具调用和每轮一张图。已部署实例可在 `production.env` 加入 `GAMESPARKER_PI_LOCAL_URL=http://127.0.0.1:8094/v1` 与 `GAMESPARKER_IMAGE_LOCAL_URL=http://127.0.0.1:7871` 后重启应用服务。

内置 Agent 通过 Pi SDK 保存和续接原生会话。Codex 直接连接 `codex app-server`，从登录账号获取模型列表，并为每个 GameSparker 会话续接 Codex 原生线程。两者接收当前消息引用的原图与批注快照，共用项目资源工具。用户可以让 Agent 搜索素材、切换到指定版本的批注页、更新素材描述或标签，并在浏览器查看结果。

Codex 对话中的生图和重绘可直接回传原生图像生成结果，显示可预览和保存的 PNG 候选。图像模板也可使用固定版本的 Stable Diffusion v1.5 在 deployment_host 执行文生图和参考图编辑。首次启动会下载权重，`/health` 在模型加载后返回就绪。 [Stable Diffusion v1.5 模型卡](https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5)

公开镜像配置使用 PyTorch 2.13 CUDA 13.0，并按版本和哈希安装实际加载的 CUDA 库。deployment_host 上重新构建后，固定的文生图和参考图编辑用例均通过检查，生成原图的 SHA-256 与先前实测一致。 [图像依赖锁](image-worker/cuda-arm64.lock)

单机验收时，在 `production.env` 设置 `GAMESPARKER_SINGLE_DGX=true` 后重启应用服务。内置 Agent 会使用 deployment_host 本机 Qwen，标签识别和图像后端使用本机端点。在该模式下，Codex 与 Codex Image 关闭。可以使用同机 Godot 验证本机模型生成的候选。

## 工作流

- 导入 PNG、JPEG 或 WebP 后先生成草稿。图片识别从项目的现有标签中选择匹配项，用户可编辑结果。确认提交会移动资源库版本指针。
- 可以在预览中框选并保存意见。引用给 Agent 时可查看批注数。发送的消息固定原图、版本与批注快照。
- Pi 和 Codex 可处理授权图片、检查尺寸和透明区域，并保留工具记录。保存候选时可新建素材，也可基于未发生变化的引用版本保存更新草稿。
- 第一次 PNG 检查固定本轮的目标尺寸、透明度和留白。输入不符合规格时按同一目标复检，通过后才提供候选保存。最终画布包含留白。
- 选择“从模板创作”，使用像素道具图标模板。文生图从描述生成素材，参考图编辑固定选中版本。任务保存模型原图、提示词、模型和检查记录。通过检查的候选是 256 × 256 RGBA PNG，四周有至少 12 px 透明留白。本机模型生成的底色无法可靠去除时，最多再生成两次，并保留每次原图和失败原因。
- 作者可以直接确认草稿入库，也可以把指定版本送给项目评审人。退回后保存新草稿重提。通过的 PNG 会出现在交付页，等待作者确认入库。作者在资源详情确认后，交付记录自动固定到该版本。交付页可下载 ZIP，并由作者在 deployment_host 的临时 Godot 工程中发起导入检查。
- 在接收工程选择“导入交付 ZIP”，预检清单、PNG 与哈希。确认同名项的拟用名称后，将整包登记为草稿，并保留原项目、资源和版本的来源记录。

首次配置的步骤保存、连接检测和起点选择参考了 [OhMyGame 首次配置源码](https://github.com/WhiteTowerAI/ohmygame/blob/35648c4e90c85f7f0610a046560e45f9086ae094/src/renderer/onboarding.tsx) 与 [状态存储源码](https://github.com/WhiteTowerAI/ohmygame/blob/35648c4e90c85f7f0610a046560e45f9086ae094/src/daemon/onboarding.ts)。

### 用 Godot 独立验证交付 ZIP

将 `app/godot` 复制到空目录，解压交付 ZIP，使 `manifest.json` 与 `project.godot` 位于同一层。在 Godot 项目管理器导入这个 `project.godot` 后，按 F5 运行主场景。场景按交付清单加载 PNG，并检查尺寸与 SHA-256。

在 deployment_host 也可用 Godot 4.7.2 在命令行验证。从解压的 `GameSparker` 目录执行，将 `delivery_zip` 指向下载的 ZIP，`GAMESPARKER_GODOT_BIN` 使用上文配置的 Godot 路径。

```sh
delivery_zip=/path/to/GameSparker-delivery.zip
godot_check=$(mktemp -d)
cp -a app/godot/. "$godot_check/"
unzip "$delivery_zip" -d "$godot_check"
"$GAMESPARKER_GODOT_BIN" --headless --path "$godot_check" --import
"$GAMESPARKER_GODOT_BIN" --headless --path "$godot_check" --quit-after 60 -- verify
```

通过时日志显示 `GAMESPARKER_GODOT_OK` 及加载的图片数。每张图的版本 ID、实际尺寸和文件哈希会出现在对应的 `GAMESPARKER_ASSET` 行。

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

`test/live.mjs` 用真实模型、图片、数据库和 Godot 验证导入、标签识别和 Agent 候选的交付。用 `GAMESPARKER_TEST_RUNNERS=pi-local` 验证单机内置 Agent，加上 `GAMESPARKER_TEST_REQUIRE_REPAIR=true` 核对实际失败、修正和复检记录。`test/image-live.mjs` 用两个图像后端各做一次文生图和参考图编辑，并核对原图、透明边界、版本、ZIP 哈希和 Godot 加载。用 `GAMESPARKER_TEST_IMAGE_BACKENDS=local` 验证单机图像后端。请将 `GAMESPARKER_TEST_URL` 指向独立验收数据库的应用实例。这些检查会调用真实模型并提交验收素材。

`test/review-live.mjs` 用作者和评审人两个身份验收退回、更新后重提、确认入库和固定版本交付。为隔离验收实例传入作者的 `GAMESPARKER_TEST_TOKEN` 和评审人 `GAMESPARKER_TEST_REVIEWER`。评审请求走该实例的登录校验。

`test/package-live.mjs` 将实际导出的两张 PNG 连同清单导回另一个工程，检查同名预检、全包登记、来源、哈希和重试。

在 deployment_host 的单机配置中，`test/live.mjs` 用 Pi 读取路标晶石的指定版本，检查 64 × 64 的初稿，修正为 80 × 80 并复检。`test/image-live.mjs` 的本机后端实测了 256 × 256 道具生成、固定版本编辑和 Godot 4.7.2 加载。两个验收都使用 deployment_host 本机模型。
