<div align="center">
  <img src="./docs/assets/branding/game-sparker-logo.png" alt="" width="96" height="96">
  <h1>Game Sparker</h1>
  <p><strong>A game development workspace for assets, version control, and Agent sessions</strong></p>
  <p><strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a></p>
  <p>
    <a href="https://github.com/SidneyArt/GameSparker/releases/latest">Windows download</a> ·
    <a href="./docs/README.md">Documentation</a> ·
    <a href="./ARCHITECTURE.md">Architecture (中文)</a>
  </p>
  <img src="./docs/assets/branding/game-sparker-cover.webp" alt="An isometric game environment alongside its mesh, sprites, and material samples" width="960">
</div>

## Game Sparker in use

Browse the asset library and reference a specific file directly in the Agent composer.

![Asset library and Agent composer with an attached environment reference](./docs/assets/screenshots/workspace.webp)

Mark up an asset in the preview and review the changes to project files in version control.

| Visual annotations | Git changes |
| --- | --- |
| ![An annotation drawn on a scene reference in the image preview](./docs/assets/screenshots/visual-annotation.webp) | ![Git view showing a diff of a level design file](./docs/assets/screenshots/version-control.webp) |

## What you can do

| Workspace | What it supports |
| --- | --- |
| Projects | Open a local folder or an SSH workspace from the same Windows client. Start from a blank project or a playable HTML template. |
| Asset library | Import files and folders, tag and search assets, preview images, models, audio, video, Markdown, and HTML, and leave visual annotations. |
| Agent | Reference specific asset versions and annotations in a session. Preview generated results, save them in batches, or update a file at a specified path. |
| Git and SVN | Review working-copy changes and history. Stage files in Git or select files to submit in SVN. |

Configure the model endpoints and sign-ins you want to use on each execution host. See [model and Agent configuration](./app/README.md#配置模型和-agent).

## A typical workflow

1. [Create a project](./app/web/tutorials/first-project.en.md) in a local folder or on an SSH host.
2. [Import and preview assets](./app/web/tutorials/assets.en.md), then reference a file or annotation in an Agent conversation.
3. [Review and save the results](./app/web/tutorials/batch.en.md). Use [Git](./app/web/tutorials/git.en.md) or [SVN](./app/web/tutorials/svn.en.md) to commit changes when the project uses version control.

## Quick start

### Windows desktop

1. Download the installer from [Releases](https://github.com/SidneyArt/GameSparker/releases/latest).
2. Open Game Sparker. On first launch, choose and configure an Agent provider.
3. From Home, select **New Project** or open a **Project Templates** card and choose a destination folder.

The Windows package includes the local workspace service and its embedded database. See the guides for [in-app updates](./app/README.md#windows-发布与更新) and [Google or GitHub account sign-in](./app/README.md#windows-客户端账号登录).

### Linux workspace and SSH

Use Node.js 24 and a PostgreSQL 17 workspace. The deployment script can provision PostgreSQL with Docker Compose and register a systemd user service. Run it from the repository root under the Linux account that owns the workspace.

```sh
bash app/deploy/workspace.sh
```

In the Windows client, open **Host Management → Add Host** and choose a project from the connected host. See [workspace deployment](./app/README.md#从源码包复现) and the [SSH tutorial](./app/web/tutorials/ssh.en.md) for setup and connection details.

## Architecture

The React workspace runs in Electron on Windows and is also served by the Fastify application. Windows local mode runs the workspace service with embedded PGlite. A Linux workspace uses PostgreSQL and exposes an account-owned socket to the SSH connection. Projects bind to their own directories, while the workspace service tracks the asset catalog and Agent sessions.

| Directory | Contents |
| --- | --- |
| [`app/web`](./app/web) | Project workspace, asset previews, Agent UI, and tutorials |
| [`app/server`](./app/server) | Workspace API, persistence, and Agent orchestration |
| [`app/desktop`](./app/desktop) | Electron shell, local filesystem access, SSH, and Windows packaging |
| [`app/shared`](./app/shared) | Shared contracts and data formats |
| [`app/deploy`](./app/deploy) | Linux setup, model service helpers, and backup scripts |

See [ARCHITECTURE.md](./ARCHITECTURE.md) for component boundaries, data flows, storage, and release behavior.

## Development

Run from the repository root with Node.js 24. Run the Windows packaging command on Windows.

```powershell
npm --prefix app ci
npm --prefix app/desktop ci
npm --prefix app run test:all
npm --prefix app run build
npm --prefix app/desktop run build
```

Development changes go through `dev` and CI checks before merging into `main`. The main release workflow publishes the installer and signed update manifest to GitHub Releases. See the [release guide](./app/README.md#windows-发布与更新).

## Documentation

- [Documentation index and tutorials](./docs/README.md)
- [Installation, deployment, and model configuration (中文)](./app/README.md)
- [Architecture (中文)](./ARCHITECTURE.md)
- [Optional integrations and third-party notices (中文)](./app/素材与依赖来源.md)
