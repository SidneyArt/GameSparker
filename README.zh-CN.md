<div align="center">
  <img src="./docs/assets/branding/game-sparker-logo.png" alt="" width="96" height="96">
  <h1>Game Sparker</h1>
  <p><strong>集资源库、版本管理和 Agent 会话于一体的游戏开发工作区</strong></p>
  <p><a href="./README.md">English</a> · <strong>简体中文</strong></p>
  <p>
    <a href="https://github.com/SidneyArt/GameSparker/releases/latest">下载 Windows 版</a> ·
    <a href="./docs/README.md">文档索引</a> ·
    <a href="./ARCHITECTURE.md">架构概览</a>
  </p>
  <img src="./docs/assets/branding/game-sparker-cover.webp" alt="等距游戏场景及其网格、精灵图和材质样本" width="960">
</div>

## 运行界面

浏览工程素材，选中图片后可直接引用到 Agent 输入框。

![资产库与带图片引用的 Agent 输入框](./docs/assets/screenshots/workspace.webp)

在预览中直接标记画面，再到版本管理查看工程文件的差异。

| 画面批注 | Git 变更 |
| --- | --- |
| ![在场景参考图上添加区域批注](./docs/assets/screenshots/visual-annotation.webp) | ![Git 变更面板打开关卡设计文档的差异](./docs/assets/screenshots/version-control.webp) |

## 核心能力

| 工作区 | 能做什么 |
| --- | --- |
| 工程 | 在同一个 Windows 客户端打开本机目录或 SSH 工作区。从空工程开始，或创建可试玩的 HTML 模板工程。 |
| 资源库 | 导入文件和目录，打标签与搜索，预览图片、模型、音视频、Markdown 和 HTML，并在画面上批注。 |
| Agent | 在会话中引用指定版本的素材和批注。预览生成结果、批量保存，或按指定路径更新已有文件。 |
| Git 和 SVN | 查看工作副本的变更、差异和提交历史。在 Git 中暂存文件，在 SVN 中勾选本次要提交的文件。 |

模型与生成服务按执行主机配置。选择需要的服务，并填写地址、模型和密钥，或完成对应的账号登录。详见[模型和 Agent 配置](./app/README.md#配置模型和-agent)。

## 一次典型操作

1. 在本机或 SSH 主机上[创建工程](./app/web/tutorials/first-project.zh-CN.md)。
2. [导入和预览资源](./app/web/tutorials/assets.zh-CN.md)，把文件或画面批注引用给 Agent。
3. [检查并保存结果](./app/web/tutorials/batch.zh-CN.md)。已启用版本管理的工程可通过 [Git](./app/web/tutorials/git.zh-CN.md) 或 [SVN](./app/web/tutorials/svn.zh-CN.md) 提交改动。

## 快速开始

### Windows 客户端

1. 从[正式发布页](https://github.com/SidneyArt/GameSparker/releases/latest)下载安装器。
2. 打开 Game Sparker，首次进入时选择并配置一个 Agent 供应商。
3. 回到主页，点击 **新建工程**，或点选一张 **模板工程** 卡片并选择创建目录。

Windows 包内置本机工作区服务和数据库。详细配置见[应用内更新](./app/README.md#windows-发布与更新)和 [Google、GitHub 账号登录](./app/README.md#windows-客户端账号登录)。

### Linux 工作区和 SSH

工作区使用 Node.js 24 和 PostgreSQL 17。部署脚本可以通过 Docker Compose 准备 PostgreSQL，并注册 systemd 用户服务。在拥有工程的 Linux 账号下，从仓库根目录运行以下命令。

```sh
bash app/deploy/workspace.sh
```

在 Windows 客户端打开 **主机管理 → 添加主机**，连接后即可选择远端工程。详细步骤见[部署说明](./app/README.md#从源码包复现)和 [SSH 教程](./app/web/tutorials/ssh.zh-CN.md)。

## 架构

React 工作区在 Windows 上由 Electron 承载，也可以由 Fastify 服务提供网页访问。Windows 本机工作区使用内嵌的 PGlite。Linux 工作区使用 PostgreSQL，并通过运行账号的私有套接字接入 SSH。工程文件可以保存在绑定目录，资源索引和 Agent 会话由工作区服务管理。

| 目录 | 内容 |
| --- | --- |
| [`app/web`](./app/web) | 工程工作区、资源预览、Agent 面板和教程 |
| [`app/server`](./app/server) | 工作区 API、持久化和 Agent 调度 |
| [`app/desktop`](./app/desktop) | Electron 桌面端、本机文件访问、SSH 和 Windows 打包 |
| [`app/shared`](./app/shared) | 两端共享的接口和数据格式 |
| [`app/deploy`](./app/deploy) | Linux 部署、模型服务辅助脚本和备份 |

组件职责、数据流、存储和发布边界见[架构文档](./ARCHITECTURE.md)。

## 开发与验证

使用 Node.js 24，在仓库根目录执行以下命令。Windows 客户端打包命令需要在 Windows 上运行。

```powershell
npm --prefix app ci
npm --prefix app/desktop ci
npm --prefix app run test:all
npm --prefix app run build
npm --prefix app/desktop run build
```

开发改动先进入 `dev`，通过 CI 检查后再合并到 `main`。正式发布流程会把安装器和签名更新清单发布到GitHub Releases。详见[发布与更新](./app/README.md#windows-发布与更新)。

## 文档

- [文档索引与操作教程](./docs/README.md)
- [安装、部署与模型配置](./app/README.md)
- [架构概览](./ARCHITECTURE.md)
- [可选服务与第三方署名](./app/素材与依赖来源.md)
