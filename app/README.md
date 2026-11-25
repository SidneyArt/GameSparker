# GameSparker 正式版

GameSparker 使用 PostgreSQL、版本化素材库、标签识别队列、Agent 任务和 Godot 校验。首次进入可选择并配置 Agent 供应商，完成后进入首页。首次设置也可从工作区底部打开。

## 从源码包复现

从仓库导出 `app` 即可获得独立源码包。包内有部署脚本、道具制作模板、Godot 校验工程以及三张示例像素素材。 [素材与依赖来源](素材与依赖来源.md)

```sh
git archive --format=zip --prefix=GameSparker/ -o GameSparker-source.zip HEAD app
```

准备 Node.js 24、npm 和 PostgreSQL 17。Linux 的便捷脚本通过 Docker Compose 启动 PostgreSQL，并注册 systemd 用户服务。在仓库或源码包的根目录运行下面的命令。

```sh
bash app/deploy/workspace.sh
```

默认打开 `http://127.0.0.1:8770/`。首次运行生成 `~/.config/gamesparker/production.env`，数据库使用 Docker 命名卷，素材默认保存在 `~/.local/state/gamesparker/production`。安装 Godot 4 后，脚本会在 PATH 中查找 `godot` 或 `godot4`，也可用 `GAMESPARKER_GODOT_BIN` 指定目标系统的可执行文件。

在已有 PostgreSQL 的环境中，也可以在 `app` 目录安装依赖并构建。将环境文件中的示例数据库地址替换为自己实例的连接串。

```sh
cd app
npm ci
npm run build
node --env-file=.env server/index.ts
```

最小配置只需在 `app/.env` 中填入数据库连接串。

```dotenv
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/gamesparker
```

应用默认只监听回环地址。需要从自己的其他设备访问时，通过 `GAMESPARKER_BIND` 指定本机的 Tailscale 监听地址，通过 `GAMESPARKER_OWNER` 指定所有者登录名。若使用自定义访问地址，通过 `GAMESPARKER_ORIGIN` 设置完整来源。便捷脚本只在首次运行时写入环境文件，之后直接编辑环境文件并重启服务。

## 在多台设备打开同一 SSH 工作区

在保存工程的 Linux 账号下运行 `bash app/deploy/workspace.sh`。服务通过该账号私有的 Unix 套接字提供工程列表、资源和会话。桌面客户端使用系统 OpenSSH 配置及已验证的主机密钥连接，需要目标主机提供 Python 3.8 或更新版本。从「主机管理 → 添加主机」填写该账号的 SSH 地址。连接后可在工程选择器打开已有工程，也可在主机概览打开完整远程工作区。各台设备的 SSH 别名可以不同，应核对远端主机名和登录账号。

工程目录、数据库和素材存储都属于运行服务的账号。更换客户端后，连接相同服务即可继续工作。仅能登录 SSH 时，可在目标账号检查 `systemctl --user status gamesparker.service`。更新服务时重新运行安装脚本，已有数据库和素材目录继续使用。

在已打开的 SSH 工程标签栏点击「+ → 新建终端」。已绑定目录的终端从工程目录启动，主机托管工程从 SSH 账号的主目录启动。

## Windows 客户端账号登录

从左侧栏的「我」打开账号面板，选择 Google 或 GitHub。授权在系统浏览器中进行，完成后身份会显示在客户端。退出登录可在同一个面板操作。

发布时为 GameSparker 准备独立的 Supabase 项目，分别启用 Google 和 GitHub 提供方。两个 OAuth 应用的服务端回调使用 Supabase 项目提供的 `https://<project>.supabase.co/auth/v1/callback`。在 Supabase 的 Redirect URLs 中添加 `http://127.0.0.1:*/auth/callback/**`。供应商的 Client Secret 填入 Supabase 提供方设置。

Google 的 Web OAuth 客户端使用 Supabase 项目 URL 作为已获授权的 JavaScript 来源。GameSparker 的 Google 登录请求 `openid email profile`。根据 Google 的测试模式规则，用户凭这组权限即可授权，无需添加到测试名单。 [Google OAuth 受众设置](https://support.google.com/cloud/answer/15549945)

运行 `npm --prefix app/desktop run build` 时，构建从 `desktop/account-public-config.json` 读取 GameSparker 的 Supabase URL 和发布密钥。测试其他项目时，可同时设置 `GAMESPARKER_SUPABASE_URL` 与 `GAMESPARKER_SUPABASE_PUBLISHABLE_KEY` 覆盖构建配置，也可将这两个变量传给开发环境中的桌面进程。账号会话由 Windows 加密存储。流程参考 [OhMyGame 的桌面认证实现](https://github.com/WhiteTowerAI/ohmygame/blob/main/src/desktop/oauth.ts)。

## Windows 发布与更新

日常开发提交到 `dev`。GitHub Actions 在推送到 `dev` 和发起合并至 `main` 的 PR 时运行构建和测试。验证通过并合并后，`main` 的工作流生成 Windows 安装器和签名清单，并发布到 GameSparker 私有仓库的 Releases。

从旧发布渠道或便携版迁移时，先从 Releases 安装一次新版 Windows 安装包。应用内更新复用运行 GameSparker 的 Windows 账号所保存的 GitHub CLI 登录。使用具有 GameSparker 仓库读取权限的账号执行 `gh auth login` 后，有新版本时头像上方会显示更新按钮。点击后会下载并校验安装器，关闭并重新打开 GameSparker。

头像菜单中的「软件更新」可以手动检查版本，并查看 GitHub CLI 安装、登录或仓库权限问题。直接下载时，在系统浏览器使用有仓库读取权限的 GitHub 账号打开 Releases。Windows 安装器按用户安装，账号和项目数据沿用现有目录。 [Windows 正式包](https://github.com/SidneyArt/GameSparker/releases/latest)

本地运行 `npm --prefix app/desktop run build` 生成完整便携目录。运行 `npm --prefix app/desktop run build:installer` 还会在 `app/desktop/dist/<version>/release/` 生成 NSIS 安装器。正式发布工作流使用 `UPDATE_SIGNING_KEY` 签发清单，客户端用随包分发的公钥校验。

## 配置模型和 Agent

在「设置 → 插件管理 → Blender」可以管理当前工程的开关，选择要配置的执行主机，检测 Blender 或填写可执行文件的绝对路径。本机和 SSH 主机各自保存设置，初始为关闭。启用后可在会话输入 `/` 并选择 Blender。编辑已有模型时，可以在消息里指定工程内的文件名。Agent 在工程所在主机后台建模，保留原文件。点击候选的「预览与批注」可以继续调整，点击「保存到工程」会写入同名 GLB 和可编辑的 Blender 场景。已有模型的格式及外部依赖由该主机 Blender 的导入器处理。

在会话输入 `/` 可浏览命令、执行主机上启用的 Codex 技能和内置插件。`/new` 新建会话，`/model` 打开模型菜单，`/status` 查看上下文用量和额度，`/skills` 或 `$` 筛选当前执行主机的技能。Codex 和 GameSparker Agent 可以用输入框右下角的 Plan 或 `/plan` 切换计划模式，按只读方式检查资料并给出计划。`/goal` 打开当前会话的目标设置，也可以直接输入 `/goal <目标>`、`/goal pause`、`/goal resume` 或 `/goal clear`。启用的目标会随这个会话后续的文字请求发送。

工作区顶端的标签支持在左右栏内排序及跨栏移动。将最后一个标签移走后，空栏保留「＋」，可新开网页或移入当前会话、资产或版本管理。每个工程分别记住布局。

在图片、候选图和 3D 预览左上角点击「画面批注」，可在定格画面上画线、画箭头、框选或写字。序列帧、视频和试玩页也可定格批注。资产详情的「批注 → 回看画面」可以还原当时的画面，通过「引用批注」可把标记和文字带入会话。

从左下角「主机管理」选择主机，点击齿轮进入设置。「智能体供应商」中展开「GameSparker Agent」可添加多个模型供应商，为每个供应商填写 API 地址、密钥并添加模型。在会话中选择「GameSparker Agent」，再从模型菜单选择具体模型。Codex 有独立的账号和模型列表。「服务模型」可配置图片标签、图像生成与编辑、语义搜索，以及视频、3D、配音、音效和音乐。各类生成服务可单独选择默认供应商并手动测试。

本机目录工程的 Agent 由绑定目录的 Windows 客户端启动，并使用该设备的账号和模型配置。「主机管理 → 本机 → 智能体供应商」可以查看和配置本机的接入。会话历史由工作区服务保存。SSH 工程使用目标主机的配置。后端与某个 SSH 连接使用同一运行账号时，可通过 `GAMESPARKER_NATIVE_AGENT_HOSTS` 声明对应别名，主机列表和工程筛选会将它们合并。

Claude Code、OpenCode 和 DeepSeek Harness 通过 ACP 接入，并使用执行主机上对应程序的账号和模型。在「主机配置 → 智能体供应商」打开对应开关，展开条目可检测连接和模型列表。然后在会话输入框下方切换 Agent。模型和推理选项来自该程序报告的配置。

在执行主机上可将三个程序安装到 GameSparker 查找的目录。也可使用已安装在 PATH 中的程序。

```sh
npm install --prefix "$HOME/.local/share/gamesparker/agent-clis" --save-exact \
  @agentclientprotocol/claude-agent-acp@0.109.0 opencode-ai@1.19.5 @deepseek-ai/dsh@0.2.2-rc.5
```

本机已安装 DeepSeek Harness 桌面版时，GameSparker 会使用它自带的 ACP 程序，并读取当前 Windows 用户的模型配置。原有账号凭据由 DeepSeek Harness 使用。手动点击「检测连接」会发送一条简短消息验证模型回复。在需要指定程序时，分别用 `GAMESPARKER_CLAUDE_ACP_BIN`、`GAMESPARKER_OPENCODE_BIN` 和 `GAMESPARKER_DSH_BIN` 填写可执行文件或 Node.js 入口的绝对路径。DeepSeek Harness 默认启动 `acp` profile，可用 `GAMESPARKER_DSH_PROFILE` 指定其他兼容的 profile。外部智能体通过 MCP 访问本轮引用的资源和 GameSparker 工具。 [Claude ACP](https://github.com/agentclientprotocol/claude-agent-acp) · [OpenCode ACP](https://opencode.ai/docs/cli/acp/) · [DeepSeek Harness ACP](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)

本机和 SSH 目录未连接 SVN 时，资产库展示当前文件，编辑后保存到工程目录。首次在桌面打开内置示例并准备好本机目录后，示例也使用这个流程。在目录工程的「版本管理」页连接 SVN 后，可查看工作副本变更、添加路径、拉取更新和提交。资源详情仍可查看 GameSparker 的素材版本。

管理员也可在服务环境文件中设置默认值。语言和标签服务的 URL 与模型 ID 成对配置。

| 服务 | 环境变量 |
| --- | --- |
| GameSparker Agent | `GAMESPARKER_PI_URL`、`GAMESPARKER_PI_MODEL`、可选 `GAMESPARKER_PI_KEY` 和 `GAMESPARKER_PI_CONTEXT` |
| 本机模型 | `GAMESPARKER_PI_LOCAL_URL`、`GAMESPARKER_PI_LOCAL_MODEL`、可选 `GAMESPARKER_PI_LOCAL_KEY` 和 `GAMESPARKER_PI_LOCAL_CONTEXT` |
| 标签识别 | `GAMESPARKER_VISION_URL`、`GAMESPARKER_VISION_MODEL`、可选 `GAMESPARKER_VISION_KEY` |
| 图像生成与编辑 | `GAMESPARKER_IMAGE_LOCAL_URL`，使用本机图像工作进程的地址 |
| 语义搜索 | `GAMESPARKER_EMBEDDING_URL`、`GAMESPARKER_EMBEDDING_MODEL`，可选 `GAMESPARKER_AUDIO_EMBEDDING_URL` |
| Codex | `GAMESPARKER_CODEX_BIN` 指定 CLI，默认从 PATH 查找 `codex` |

升级既有部署时，在环境文件为每个已配置地址显式填写实际模型 ID。启用仅本机模式的部署应设置 `GAMESPARKER_LOCAL_ONLY=true`。该模式关闭 Codex 和 Codex Image，并要求模型使用回环地址。主机先前保存的接入配置会继续生效。

GameSparker Agent 通过 Pi SDK 保存和续接原生会话。Codex 直接连接模型执行主机上的 `codex app-server`，从该主机的运行账号获取模型列表，也可在「智能体供应商 → Codex」绑定账号。两种 Agent 接收当前消息引用的原图与批注快照，共用项目资源工具。Codex 对话中的生图和重绘可直接回传可预览和保存的 PNG 候选。

生成前可以指定去向，例如「生成三个道具图标，作为新文件保存到 items」，也可以先预览，再在同一会话中指定「把第二张覆盖到 items/shield.png」。生成结果支持勾选多项并一次存入同一目录。要把部分改动纳入版本管理，可以直接指定文件，例如「暂存 items/shield.png，提交这一个文件，提交说明写‘更新盾牌图标’」。

### 语义搜索

点击搜索框内的「AI 模式」开启语义搜索。用描述搜索图片、视频、音频、3D 模型和 Markdown，也可在搜索框粘贴、拖入或上传 PNG、JPEG、WebP 图片来查找相似图片和视频。首次搜索某一目录时会建立索引，结果会随进度出现。视频索引使用 FFmpeg 抽帧，3D 模型使用浏览器生成的多角度预览，音频内容由 CLAP 检索。

在应用主机上用 llama.cpp 加载 [Qwen3-VL-Embedding-8B 的 Q4_K_M 和 FP16 投影文件](https://huggingface.co/mradermacher/Qwen3-VL-Embedding-8B-GGUF/tree/main)。以下示例为本机搜索服务提供 OpenAI 兼容的文字和图片向量端点。

```sh
llama-server -m Qwen3-VL-Embedding-8B.Q4_K_M.gguf \
  --mmproj Qwen3-VL-Embedding-8B.mmproj-f16.gguf \
  --alias gamesparker-qwen3-vl-embedding --host 127.0.0.1 --port 8782 \
  --embeddings --pooling last --ctx-size 4096 --batch-size 4096 --ubatch-size 4096 --parallel 1 --gpu-layers 99
```

在目标主机的「服务模型 → 语义搜索」填入 `http://127.0.0.1:8782/v1` 和模型 ID。在独立目录安装 `@huggingface/transformers@4.3.2`，将 `app/deploy/clap-embedding.mjs` 放入该目录并用 Node.js 24 启动，可在 `http://127.0.0.1:8783` 接入 CPU 音频向量服务。搜索中文音频描述时，会优先用配置的主机语言模型翻译关键词。用「测试连接」检查两个向量服务。

### 可选的本机推理进程

可以使用已有的兼容模型 API，或用容器启动本机推理。使用 `app/deploy/vllm-model.sh` 时，先设置与目标硬件兼容的 `GAMESPARKER_VLLM_IMAGE` 并拉取镜像，再为 `GAMESPARKER_MODEL_WEIGHTS` 指定权重目录。视觉配置默认发布在回环端口 8000，模型 ID 取自 `GAMESPARKER_VISION_MODEL`。设置 `GAMESPARKER_MODEL_PROFILE=pi-local` 可启动本机 Agent 模型，默认端口 8001，模型 ID 取自 `GAMESPARKER_PI_LOCAL_MODEL`。使用 `GAMESPARKER_MODEL_PORT` 覆盖外部端口，模型专用的工具调用解析器、推理解析器和 GPU 内存参数作为脚本参数传给 vLLM。启动后用 `/v1/models` 检查服务提供的模型 ID。

图像工作进程使用固定版本的 Stable Diffusion v1.5。在有兼容 CUDA 运行时的机器上，向 `GAMESPARKER_IMAGE_BASE` 提供带 Python 与 PyTorch 的容器镜像，再运行 `bash app/deploy/image-worker.sh`。默认发布在回环端口 7871，可用 `GAMESPARKER_IMAGE_PORT` 覆盖。首次启动下载权重，`/health` 在模型加载后返回就绪。可选的 `GAMESPARKER_IMAGE_TORCH_CU130=true` 仅用于与锁定依赖相匹配的 ARM64 CUDA 13.0 环境。 [Stable Diffusion v1.5 模型卡](https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5) · [图像依赖锁](image-worker/cuda-arm64.lock)

### SSH 工程的 Agent

可从 SSH 工程右键菜单打开工程设置，再点「主机模型设置」。同一 SSH 主机的工程共用 Agent 接入、Codex 登录、额度和服务模型。工程会话与素材索引记录由项目服务保存。

工作区服务可在生产环境文件中用 `GAMESPARKER_NATIVE_AGENT_HOSTS` 声明指向同一账号的 SSH 别名，多个地址以逗号分隔。工作区安装脚本会登记当前 Node.js、配置文件和 Agent 程序的位置。SSH 工程的技能、模型设置和执行进程使用目标账号的运行环境。

## Windows 客户端

双击 `GameSparker.exe` 会启动内置的本机工作区。项目列表、版本记录和工作区管理的素材保存在 `%APPDATA%\GameSparker\workspace`，可以离线新建和打开本机工程。绑定目录的文件保存在所选目录。SSH 工程和在线模型仍使用各自配置的连接。

选中素材与版本，在「资源操作」中选择「选择本机保存目录」，再点「下载原图」或「用 Photoshop 打开」。后者会把原图保存到目录，再交给本机安装的 Photoshop。首次操作时也可以直接选目录。同名文件会按顺序另存为 `素材 (2).png` 等副本。保存目录在一次运行中有效，重启后可重新选择。网页和客户端均可从左下角切换浅色和深色，客户端的右上角窗口按钮也会切换颜色。

在 Windows 上用 Node.js 24 构建和测试两端。

```powershell
npm --prefix app ci
npm --prefix app/desktop ci
npm --prefix app/desktop run build
npm --prefix app run test:all
```

桌面包位于 `app/desktop/dist/<版本>/GameSparker-win32-x64`，需保留整个目录。要连接已有的工作区，把根地址写入可执行文件旁的 `workspace-url.txt`，或设置 `GAMESPARKER_DESKTOP_URL`。支持 HTTPS、本机回环地址和 Tailscale IPv4 地址。将设置改为 `local` 可切回本机工作区。

## 工作流

- 「更多导入方式 → 导入文件夹」保留目录层级和不同路径下的同内容文件。Aseprite 保留原文件，可在预览中播放和逐帧查看。
- 3D 查看器支持 GLB、内嵌资源的 glTF、FBX、OBJ、STL。可切换材质通道、检查 UV、调整灯光或载入 HDR 环境、播放动画，并排比较两个版本。材质编辑可保存为新的 GLB 草稿。
- 双击音频或视频可播放并定位进度。Markdown 可以预览或编辑，并保存为新的资源版本。
- 打开本机目录工程时，由绑定目录的 Windows 客户端读取文件；打开 SSH 工程时，项目服务连接所选主机，按工程目录中的文件更新资源列表。连接中断后，工程显示主机或目录状态，可在页面中重新连接。
- 导入 PNG、JPEG 或 WebP 后先生成草稿。图片识别从项目的现有标签中选择匹配项，用户可编辑结果。确认提交会移动资源库版本指针。
- 可以在预览中框选并保存意见。引用给 Agent 时可查看批注数。发送的消息固定原图、版本与批注快照。
- Pi 和 Codex 可处理授权图片、检查尺寸和透明区域，并保留工具记录。保存候选时可新建素材，也可基于未发生变化的引用版本保存更新草稿。
- 第一次 PNG 检查固定本轮的目标尺寸、透明度和留白。输入不符合规格时按同一目标复检，通过后才提供候选保存。最终画布包含留白。
- 选择“从模板创作”，使用像素道具图标模板。文生图从描述生成素材，参考图编辑固定选中版本。任务保存模型原图、提示词、模型和检查记录。通过检查的候选是 256 × 256 RGBA PNG，四周有至少 12 px 透明留白。本机模型生成的底色无法可靠去除时，最多再生成两次，并保留每次原图和失败原因。
- 项目列表只显示本人拥有的工程。已连接 SVN 的工程可在资源详情中直接确认最新草稿入库，批注随对应版本保留。


### 用 Godot 独立验证历史交付 ZIP

将 `app/godot` 复制到空目录，解压交付 ZIP，使 `manifest.json` 与 `project.godot` 位于同一层。在 Godot 项目管理器导入这个 `project.godot` 后，按 F5 运行主场景。场景按交付清单加载 PNG，并检查尺寸与 SHA-256。

也可用 Godot 4 在命令行验证。从解压的 `GameSparker` 目录执行，将 `delivery_zip` 指向已有的历史交付 ZIP，`GAMESPARKER_GODOT_BIN` 使用上文配置的 Godot 路径。

```sh
delivery_zip=/path/to/GameSparker-delivery.zip
godot_check=$(mktemp -d)
cp -a app/godot/. "$godot_check/"
unzip "$delivery_zip" -d "$godot_check"
"$GAMESPARKER_GODOT_BIN" --headless --path "$godot_check" --import
"$GAMESPARKER_GODOT_BIN" --headless --path "$godot_check" --quit-after 60 -- verify
```

通过时日志显示 `GAMESPARKER_GODOT_OK` 及加载的图片数。每张图的版本 ID、实际尺寸和文件哈希会出现在对应的 `GAMESPARKER_ASSET` 行。

## 开设限额试用

试用默认监听 `127.0.0.1:8771`。试用和私有工作区各用自己的数据库账号、项目数据库和文件目录。访客开启后获得林地营地示例工程。示例包含项目原创的路标晶石、营火余烬和林地羽叶，位于 `app/examples`。

```sh
bash app/deploy/workspace.sh --prepare
bash app/deploy/trial.sh
```

试用默认启用仅本机模式，可复用上述本机推理进程。首次部署前导出对应的模型变量，或者在部署后编辑试用环境文件。若需修改监听，首次部署可指定 `GAMESPARKER_BIND`、`GAMESPARKER_TRIAL_PORT` 和 `GAMESPARKER_TRIAL_ORIGIN`。

默认同时保留 8 个试用工程。每个工程有 100 MiB 空间、24 个版本和 18 次模型调用，可在 `~/.config/gamesparker/trial.env` 调整新工程的额度。已分配的额度与到期时间保存在工程记录中。到期前可创作 24 小时，到期后有 24 小时查看和导出。项目导出包含 PNG 等源文件、版本和 SHA-256 清单。

AI 调用按本机 Pi 请求、标签识别、提示词转换和生图尝试计数。排队先预留调用和暂存空间，处理完成后按实际文件空间结算。到期停止写入和模型任务，导出期限结束后按持久化清单回收。共享素材仍被其他工程引用时会保留。

`test/trial-live.mjs` 在隔离验收库验证两个会话之间的项目隔离、本机调用计数、并发版本提交、批注和个人入库。还会推进测试工程的到期时间，并在恢复服务后检查只读导出和文件回收。

## 备份与恢复

备份会检查模型任务是否空闲。备份期间暂时停止对应的 GameSparker 应用服务，完成后恢复运行。快照包含 PostgreSQL、图片对象、候选、模型原图和文件哈希清单。部署配置与登录凭据由管理员单独保管。

```sh
mkdir -p "$HOME/.local/state/gamesparker/backups"
bash app/deploy/snapshot.sh backup "$HOME/.local/state/gamesparker/backups/example"
bash app/deploy/snapshot.sh restore "$HOME/.local/state/gamesparker/backups/example" \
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

`test/live.mjs` 用真实模型、图片和数据库验证导入、标签识别和 Agent 候选入库。用 `GAMESPARKER_TEST_RUNNERS=pi-local` 验证单机GameSparker Agent，加上 `GAMESPARKER_TEST_REQUIRE_REPAIR=true` 核对实际失败、修正和复检记录。`test/image-live.mjs` 用两个图像后端各做一次文生图和参考图编辑，并核对原图、透明边界、版本和发布文件哈希。用 `GAMESPARKER_TEST_IMAGE_BACKENDS=local` 验证单机图像后端。请将 `GAMESPARKER_TEST_URL` 指向独立验收数据库的应用实例。这些检查会调用真实模型并提交验收素材。

`test/review-live.mjs` 验证个人工程直接入库、并发确认、拒绝过时草稿和批注保留。`test/package-live.mjs` 验证旧的团队交付和 ZIP 导入接口已下线。设置 `GAMESPARKER_TEST_URL` 指向隔离验收实例。需要认证时同时传入 `GAMESPARKER_TEST_TOKEN`。将 `GAMESPARKER_TEST_DATABASE_URL` 指向该实例的独立测试数据库，还会验证历史成员撤权和旧草稿入库。

在单机验收配置中，`test/live.mjs` 用 Pi 读取路标晶石的指定版本，检查 64 × 64 的初稿，修正为 80 × 80 并复检。`test/image-live.mjs` 的本机后端实测了 256 × 256 道具生成、固定版本编辑和结果文件校验。两个验收都使用本机模型。
