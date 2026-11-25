# Game Sparker 架构概览

[项目主页](./README.zh-CN.md) · [文档索引](./docs/README.md) · [安装、部署与配置](./app/README.md)

Game Sparker 由 React 工作区、Fastify 工作区服务和 Electron 桌面端组成。桌面客户端默认启动内置本机工作区，也可以通过系统 OpenSSH 使用 Linux 账号下的工作区。工程所在主机决定文件操作、版本管理与 Agent 的执行位置。

## 1. 项目结构

```text
GameSparker/
├── app/
│   ├── web/            # React 工作区、Agent 面板、资源浏览与预览
│   ├── server/         # Fastify API、工程索引、会话和任务运行时
│   ├── desktop/        # Electron、Windows 本机能力和 SSH 连接
│   ├── shared/         # 接口契约、媒体类型和数据校验
│   ├── deploy/         # Linux 部署、推理服务辅助脚本和备份
│   ├── test/           # 应用测试与独立环境验收脚本
│   └── examples/       # 内置示例素材
├── docs/              # 文档索引与品牌素材
├── test-projects/      # 用于开发和验证的工程
└── .github/workflows/ # 开发检查与 Windows 正式发布
```

## 2. 运行拓扑

```mermaid
flowchart LR
    subgraph Windows["Windows 桌面"]
        UI["React 工作区"]
        Desktop["Electron 主进程"]
        Local["本机 Fastify 服务"]
        PGlite[("PGlite 与本机对象目录")]
        LocalFolder["本机工程目录"]
        LocalAgent["本机 Agent 运行时"]
        UI -->|"预加载 IPC"| Desktop
        UI -->|"经桌面协议转发 API"| Local
        Local --> PGlite
        Desktop -->|"文件与 Git / SVN"| LocalFolder
        Desktop --> LocalAgent
    end
    subgraph Linux["Linux 工作区主机"]
        Socket["账号私有 Unix 套接字"]
        Remote["Fastify 工作区服务"]
        PostgreSQL[("PostgreSQL 与主机对象目录")]
        RemoteFolder["SSH 工程目录"]
        RemoteAgent["主机 Agent 运行时"]
        Socket --> Remote
        Remote --> PostgreSQL
        Remote -->|"文件与 Git / SVN"| RemoteFolder
        Remote --> RemoteAgent
    end
    Desktop -->|"系统 OpenSSH"| Socket
    LocalAgent --> Models["配置的模型服务"]
    RemoteAgent --> Models
```

- **本机模式**。桌面启动 Fastify 子进程，服务监听回环地址，桌面协议转发请求并附上本次启动的工作区令牌。本机工程可在没有 SSH 连接时打开。在线模型仍需要相应网络和凭据。 [本机服务启动入口](./app/desktop/workspace-service.cjs)
- **SSH 模式**。桌面通过 OpenSSH 转发到目标账号的私有工作区套接字，在同一个窗口中展示远端工程。工程目录、会话记录和模型配置归该工作区。多台客户端访问同一账号的工作区时，可以继续已有会话。 [桌面 SSH 客户端](./app/desktop/ssh-workspace.cjs) · [服务端套接字](./app/server/ssh-workspace.ts)
- **浏览器访问**。Linux 服务也可按部署配置提供网页访问。生产网页入口由工作区来源和身份检查保护。 [访问控制](./app/server/access.ts)

## 3. 核心组件

| 层 | 职责与代码入口 |
| --- | --- |
| 工作区界面 | React 管理项目导航、资源库、差异、预览和会话。细节组件使用共享数据契约。 [应用入口](./app/web/main.tsx) · [工作区](./app/web/workspace.tsx) · [共享契约](./app/shared/contracts.ts) |
| 桌面进程 | Electron 管理主窗口、预加载桥接、目录授权、内置浏览器、系统剪贴板和客户端更新。 [主进程](./app/desktop/main.cjs) · [预加载](./app/desktop/preload.cjs) |
| 工作区 API | Fastify 处理工程访问、文件索引、标签、素材版本、会话和任务进度。 [服务入口](./app/server/index.ts) |
| 文件与版本管理 | 本机目录走桌面进程，SSH 工程由服务通过主机目录接口操作。Git 和 SVN 的状态、差异、提交与历史使用各自的 CLI。 [本机目录](./app/desktop/project-directories.cjs) · [主机目录](./app/server/host-directory.ts) · [版本管理命令](./app/desktop/vcs-command.cjs) |
| Agent 与模型 | 会话服务保存运行状态和产物。执行主机提供 Pi SDK、Codex app-server 或 ACP 运行时。图片、音视频、3D 和检索服务按主机配置。 [Agent 调度](./app/server/agent.ts) · [Pi](./app/server/pi.ts) · [Codex](./app/server/codex-runtime.ts) · [ACP](./app/server/acp-runtime.ts) |

## 4. 关键数据流

### 工程与资源

1. 新建工程时选择本机或 SSH 主机及目录。模板工程会在选定的父目录下创建子目录，写入所选模板的初始文件。 [模板实现](./app/desktop/project-templates.cjs)
2. 导入或扫描刷新资源索引。目录工程中的可工作文件保存在工程目录里。工作区管理的文件以 SHA-256 寻址，可按版本读取对应内容。 [资源库](./app/server/library.ts) · [文件对象](./app/server/files.ts)
3. 资源库版本记录保存资源、草稿和已发布指针。Git 或 SVN 提交由工程目录中的工作副本完成，其状态和提交历史由各自仓库提供。 [数据表](./app/server/schema.sql)

### Agent 会话与产物

1. 发送消息时固定本次引用的资源版本和批注。工作区服务记录会话、运行和引用的快照。
2. 按工程与供应商选择执行主机。运行进度、工具事件和输出由工作区 API 通过 SSE 提供给界面。主机会使用自己的模型配置与账号。
3. 生成结果可以留在会话里预览。用户确认批量保存或明确指定保存路径后，由资源写入流程处理，并检查目标与文件版本。 [附件](./app/server/agent-attachments.ts) · [产物](./app/server/agent-outputs.ts) · [写入](./app/server/agent-library-save.ts)

## 5. 持久化与配置

| 数据或配置 | 位置与归属 |
| --- | --- |
| 工程目录 | 用户选择的本机或 SSH 路径，保存工作文件以及 Git 或 SVN 的工作副本。 |
| 项目元数据、索引和会话 | Windows 默认使用 `%APPDATA%\GameSparker\workspace` 下的 PGlite。Linux 部署使用工作区的 PostgreSQL。两种模式共用服务端的数据表定义。 [数据库初始化](./app/server/database.ts) |
| 工作区对象和任务产物 | 保存在对应工作区的数据目录。部署脚本默认使用 `~/.local/state/gamesparker/production`。 |
| Linux 部署设置 | 部署脚本首次生成 `~/.config/gamesparker/production.env`，用于数据库连接、监听和服务配置。 [安装脚本](./app/deploy/workspace.sh) |
| 备份 | Linux 快照工具备份数据库、工作区对象及校验清单。位于其他地方的工程目录由其所属主机单独备份。 [备份脚本](./app/deploy/snapshot.sh) |

## 6. 访问与外部集成

- **工作区身份**。内置本机服务通过桌面工作区令牌限制请求。SSH 工程使用系统 OpenSSH 认证并核对主机密钥，随后访问远端账号拥有的套接字。可通过 `GAMESPARKER_SSH_SERVICE_PASSWORD` 为套接字入口加设密码，设置后在客户端添加或编辑主机时填入同一密码。生产网页入口可采用 Tailscale 身份，项目接口检查访问权限。 [访问控制](./app/server/access.ts) · [SSH 配置](./app/README.md#在多台设备打开同一-ssh-工作区)
- **桌面账号**。Google 和 GitHub 登录由 Supabase OAuth 处理，使用系统浏览器、PKCE 和一次性回环回调。桌面会话由系统安全存储加密。 [桌面账号实现](./app/desktop/account.cjs)
- **模型与工具**。模型服务设置按执行主机维护。可按需接入 Blender、FFmpeg 或配置的模型服务。项目文件变更由工作区的工具和相应工程目录处理。 [模型与 Agent 配置](./app/README.md#配置模型和-agent)

## 7. 构建、测试与发布

- `npm --prefix app run build` 检查 TypeScript 并生成 Vite 前端产物。 `npm --prefix app run test:all` 运行工作区和桌面端的回归测试。真实数据库、模型和第三方服务的验收使用独立环境。 [验收配置](./app/README.md#验证)
- `npm --prefix app/desktop run build` 打包 Windows 客户端、React 前端、本机服务和数据库初始化资源。 [桌面构建入口](./app/desktop/build.cjs)
- 开发由 `dev` 和合入 `main` 的 PR 触发检查。正式发布从 `main` 生成 Windows 安装包和签名更新清单，上传到 GameSparker 私有 Releases。桌面启动时检查更新，之后每 15 分钟检查一次。下载前验证更新清单签名，下载后核对安装包的大小和 SHA-256。私有发布访问使用运行 Game Sparker 的 Windows 用户的 GitHub CLI 登录。 [开发检查](./.github/workflows/dev-check.yml) · [发布工作流](./.github/workflows/publish-main.yml) · [更新实现](./app/desktop/update.cjs)
