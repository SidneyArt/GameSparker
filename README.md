# GameSparker

GameSparker 提供游戏工程工作区、版本化素材库和 Agent 会话。Windows 客户端可以使用本机工作区，或通过 OpenSSH 连接 Linux 账号下的工作区服务。

- [安装、运行与配置](app/README.md)
- [桌面客户端源码](app/desktop)
- [工作区服务与网页客户端](app)
- [示例工程](test-projects)
- [素材授权与依赖](app/素材与依赖来源.md)

SSH 工作区服务可通过环境变量 `GAMESPARKER_SSH_SERVICE_PASSWORD` 设置额外密码。重启服务后，在桌面端添加或编辑 SSH 主机时输入同一密码。默认可留空，SSH 登录仍使用 OpenSSH 身份验证。
