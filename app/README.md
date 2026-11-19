# GameSparker 正式版

应用入口是 deployment_host 的 `8770` 端口。此前的原型也可从 deployment_host 的 `8765` 端口打开。正式版使用同一台机器上的 PostgreSQL、不可变图片对象库、标签识别队列、Agent 任务和 Godot 校验。首次进入可检测 Pi、Codex ACP 和图像标签服务，或直接打开 Tiny Swords 示例工程。首次设置可从工作区底部重新打开。

## 在 deployment_host 启动

需要 Node.js 24、Docker Compose、Tailscale 和已安装的 Godot 4。Codex CLI 使用 deployment_host 上运行服务的账号和该账号的本地登录。模型网络配置、数据库口令和管理员令牌保存在 `~/.config/gamesparker/production.env`，数据库在 Docker 命名卷，素材、候选与检查数据在 `~/.local/state/gamesparker/production`。

```sh
export GAMESPARKER_VISION_WEIGHTS=/path/to/qwen3.5-4b-nvfp4
bash app/deploy/vision-deployment_host.sh
bash app/deploy/deployment_host.sh
systemctl --user status gamesparker.service
```

视觉运行器在 deployment_host 的 `127.0.0.1:8092/v1` 接收图片。脚本使用本地准备好的 ARM64 vLLM 镜像与 Qwen3.5 4B NVFP4 权重。权重路径和镜像可通过 `GAMESPARKER_VISION_WEIGHTS`、`GAMESPARKER_VLLM_IMAGE` 配置。第一次启动可能需要编译 GPU 内核；以 `/v1/models` 和一条实际图片请求为就绪依据。

Pi 目前使用既有的 deployment_host `qwen3.8-flash-next` 服务。模型地址、模型 ID 和所需的服务密钥通过 `GAMESPARKER_PI_URL`、`GAMESPARKER_PI_MODEL`、`GAMESPARKER_PI_KEY` 设置。应用服务由 deployment_host 运行。Codex 接收用户选择发送的图片和已保存批注快照，通过 ACP 调用同一套受限素材工具。模型端点、自检和工具输出都会按运行结果显示。

## 工作流

- 导入 PNG、JPEG 或 WebP 后先生成草稿。图片识别从项目的现有标签中选择匹配项，用户可编辑结果。确认提交会移动资源库版本指针。
- 可以在预览中框选并保存意见。引用给 Agent 时可查看批注数。发送的消息固定原图、版本与批注快照。
- Pi 和 Codex ACP 可处理授权图片、检查尺寸和透明区域，并保留工具记录。保存候选时可新建素材，也可基于未发生变化的引用版本保存更新草稿。
- 评审按版本发起，由项目里的评审人处理。入库由素材所有者确认。交付页可打包已入库的 PNG，并在 deployment_host 的临时 Godot 工程中运行导入检查。

首次配置的步骤保存、连接检测和起点选择参考了 [OhMyGame 首次配置源码](https://github.com/WhiteTowerAI/ohmygame/blob/35648c4e90c85f7f0610a046560e45f9086ae094/src/renderer/onboarding.tsx) 与 [状态存储源码](https://github.com/WhiteTowerAI/ohmygame/blob/35648c4e90c85f7f0610a046560e45f9086ae094/src/daemon/onboarding.ts)。

## 验证

```sh
cd app
npm ci
npm run build
npm test
```

`test/live.mjs` 用真实模型、真实 PNG、数据库和 Godot 连接验证导入、标签识别和 Agent 候选的交付。请将 `GAMESPARKER_TEST_URL` 指向独立验收数据库的应用实例。此检查会新增验收工程、调用两个 Agent 并提交验收草稿。
