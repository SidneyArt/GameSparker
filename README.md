<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/branding/game-sparker-banner-v3-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/branding/game-sparker-banner-v3-light.png">
    <img src="./docs/assets/branding/game-sparker-banner-v3-dark.png" alt="Game Sparker" width="680">
  </picture>

  <p><strong>An asset-first, engineering-first AI game development workbench.</strong></p>
  <p>
    <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <img alt="Electron 45" src="https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white">
    <img alt="NVIDIA DGX Spark" src="https://img.shields.io/badge/NVIDIA-DGX%20Spark-76B900?logo=nvidia&logoColor=white">
    <img alt="Agents: Pi · Codex · ACP" src="https://img.shields.io/badge/Agents-Pi%20%C2%B7%20Codex%20%C2%B7%20ACP-6C63FF">
    <a href="https://github.com/SidneyArt/GameSparker/releases/latest"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/SidneyArt/GameSparker?label=release&color=2EA043"></a>
    <a href="./LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-007EC6"></a>
  </p>
  <p>
    <a href="https://github.com/SidneyArt/GameSparker/releases/latest"><strong>Download for Windows</strong></a> ·
    <a href="#quick-start">Quick start</a> · <a href="#feature-guide">Feature guide</a> · <a href="./docs/README.md">Tutorials</a>
  </p>
  <img src="./docs/assets/screenshots/playtest.webp" alt="Built-in Pi Agent running asset search and layout checks beside Pixel Farm in the iPhone 18 Pro Max landscape preset" width="1200">
  <p><em>Left: built-in Pi Agent (Qwen3.8-27B) locating project assets, editing code, and verifying layout. Right: Pixel Farm running in the iPhone 18 Pro Max landscape preset with the device picker open.</em></p>
</div>

## Why Game Sparker

Most AI game tools stop at one-shot chat demos—leaving assets scattered across download folders, revisions untracked, and code detached from real files. **Game Sparker is built around an asset-first, engineering-first workflow**: starting from a structured project directory and multimodal asset library, it unifies semantic search, local/cloud generation, 2D/3D processing, infinite whiteboards, multi-runtime Agents, cross-device playtesting, and Git/SVN in one closed loop so AI game development scales into maintainable production.

## Built-in Pi Agent & External Agent Runtimes

- **Built-in GameSparker Agent (Pi kernel)**: Powered by open-source `pi-coding-agent` + `pi-ai`, keeping the default system prompt **under 1,000 tokens** for faster startup and prefill. Its minimal overhead fits local 27B models (such as `Qwen3.8-27B` on a single DGX Spark) alongside cloud APIs, with single-image history trimming, automatic context compaction, reasoning-level mapping, and JSONL branching.
- **External coding Agents**: Bridges **Codex** over **Stdio JSON-RPC** and connects **Claude Code, OpenCode, DeepSeek Harness, Antigravity CLI, and CodeBuddy Code** via **ACP**. Because external CLIs ship only generic file/shell tools, GameSparker spins up a per-turn loopback **ephemeral workspace MCP server** to expose its asset search, spec gate, whiteboard, Blender, and playtest tools to every runtime.

<p align="center">
  <img src="./docs/assets/screenshots/supported-agent-runtimes.webp" alt="Supported multi-runtime Agent ecosystem in GameSparker: built-in Pi, Codex, Claude Code, OpenCode, DeepSeek Harness, Antigravity CLI, and CodeBuddy Code" width="1120">
</p>

## From assets to playtest

| Step | In the desktop client |
| --- | --- |
| **Find the asset** | Import files or open an existing project. Filter by tag, type, color, or size. With an embedding service configured, use semantic search to find assets by what they depict. |
| **Edit or generate** | Connect references and generation nodes on a whiteboard. Save the output to the project. Use pixel resampling and outlines, key out green, purple, or a custom background color from images and video, or drag frame markers and preview a sprite sequence before exporting. |
| **Review with an Agent** | Mark up an asset or the playable view, attach the version and annotation, and review proposed file changes. Open a GLB to inspect material channels, wireframes, measurements, and animation. |
| **Play and track changes** | Open the HTML entry point, switch device presets and orientation, or use Agent playtest tools to inspect and interact with the game. Review diffs and history, stage Git changes in bulk, work with Git remotes, or update and commit an SVN working copy. |

<p align="center">
  <img src="./docs/assets/screenshots/workspace.webp" alt="Pixel Farm asset library showing the pond, tree, background, and sprite sheets" width="1200">
  <br><em>The asset library in a fresh Pixel Farm project.</em>
</p>

## Feature guide

| Feature and workflow | Desktop captures (click to enlarge) |
| --- | --- |
| **Workspace and assets**<br>Open a template or folder and work on the same files in the terminal. Filter by size, color or tag, then inspect the asset revision. | <a href="./docs/assets/screenshots/project-terminal.webp"><img src="./docs/assets/screenshots/project-terminal.webp" alt="The desktop PowerShell terminal lists Pixel Farm assets beside the same folder in the asset library" width="145"></a> <a href="./docs/assets/screenshots/asset-details.webp"><img src="./docs/assets/screenshots/asset-details.webp" alt="The Pixel Farm asset library with the pond selected and the details panel open" width="145"></a> |
| **Search by content**<br>Search the Tiny Swords root for 水花 (water splash). Text search finds no match. AI search ranks Water Splash.png from a subfolder first. | <a href="./docs/assets/screenshots/search-comparison.webp"><img src="./docs/assets/screenshots/search-comparison.webp" alt="Left: AI off. Right: AI on, with Water Splash.png ranked first." width="320"></a> |
| **Boards and generation**<br>Connect scene and character sheets to a generation node, pick per-node models, and keep Agent references synced with the active board node. | <a href="./docs/assets/screenshots/whiteboard.webp"><img src="./docs/assets/screenshots/whiteboard.webp" alt="A Pixel Farm whiteboard connecting the scene, pond, character sprites, and tool sprites" width="320"></a> |
| **Pixel art and transparency**<br>Resample with dominant-color clustering and outlines, or remove solid backgrounds with sliding wipe preview and edge cleanup (auto despill, inward choke, solid edge color, and interior neighbor extension). | <a href="./docs/assets/screenshots/pixel-tools.webp"><img src="./docs/assets/screenshots/pixel-tools.webp" alt="Carrot crate resampling from 150 × 150 to 75 × 75 in the desktop pixel tool" width="76"></a> <a href="./docs/assets/screenshots/outline.webp"><img src="./docs/assets/screenshots/outline.webp" alt="Carrot crate before and after applying a 2 px solid white outline" width="76"></a> <a href="./docs/assets/screenshots/chroma-key.webp"><img src="./docs/assets/screenshots/chroma-key.webp" alt="Sliding wipe preview of chroma keying with neighbor-color edge cleanup" width="76"></a> <a href="./docs/assets/screenshots/chroma-key-edge-compare.webp"><img src="./docs/assets/screenshots/chroma-key-edge-compare.webp" alt="Contour detail comparing edge cleanup off vs interior neighbor extension at 2 px" width="76"></a> |
| **Video and frame sequences**<br>Key out purple, green, or custom backgrounds with WebGL2 edge cleanup (auto despill, inward choke, solid edge color, and neighbor extension) and export Alpha WebM, or drag timeline markers to export sprite sequences. | <a href="./docs/assets/screenshots/video-key.webp"><img src="./docs/assets/screenshots/video-key.webp" alt="Video chroma key removing purple backdrop with 2 px neighbor-color edge cleanup" width="145"></a> <a href="./docs/assets/screenshots/video-tools.webp"><img src="./docs/assets/screenshots/video-tools.webp" alt="The desktop video tool shows a timeline with frame markers and a sequence preview" width="145"></a> |
| **Blender and model inspection**<br>Keep editable Blender scenes or call local open-source 3D APIs (`Pixal3D` + `SkinTokens`), then open GLBs to inspect PBR channels, wireframes, and 3D measurements. | <a href="./docs/assets/screenshots/model-inspection.webp"><img src="./docs/assets/screenshots/model-inspection.webp" alt="AnisotropyBarnLamp.glb in the desktop 3D viewer with its material channels shown" width="145"></a> <a href="./docs/assets/screenshots/model-wireframe.webp"><img src="./docs/assets/screenshots/model-wireframe.webp" alt="The brass lamp with a wireframe overlaid in the desktop 3D viewer" width="145"></a> |
| **Annotations and Agent tasks**<br>Mark the fence entrance on a frozen frame. Send the numbered note, coordinates and asset revision into the session so the Agent can plan the edit against that frame. | <a href="./docs/assets/screenshots/visual-annotation.webp"><img src="./docs/assets/screenshots/visual-annotation.webp" alt="A numbered annotation marks where to leave a gap in the Pixel Farm fence" width="145"></a> <a href="./docs/assets/screenshots/agent-plan.webp"><img src="./docs/assets/screenshots/agent-plan.webp" alt="The Pixel Farm desktop project with Agent plan mode active and the asset library visible" width="145"></a> |
| **External engines & DCC via MCP**<br>Manage Stdio and Streamable HTTP MCP servers per host with built-in presets for Godot, Unity, Unreal Engine, Blender, and Aseprite, automatically injected into ACP Agent sessions. | <a href="./docs/assets/screenshots/host-mcp.webp"><img src="./docs/assets/screenshots/host-mcp.webp" alt="Host MCP Management showing Godot, Unity, Unreal Engine, Blender, and Aseprite presets and servers" width="320"></a> |
| **Playtest and commit**<br>Rotate the device to check the camera and controls, then review the file diff. Stage selected files in Git or commit selected working-copy changes in SVN. | <a href="./docs/assets/screenshots/playtest-portrait.webp"><img src="./docs/assets/screenshots/playtest-portrait.webp" alt="Pixel Farm running in the desktop iPhone 18 Pro Max portrait preview at 440 × 956 CSS pixels" width="145"></a> <a href="./docs/assets/screenshots/version-control.webp"><img src="./docs/assets/screenshots/version-control.webp" alt="The Pixel Farm version control panel shows the game design document diff" width="145"></a> |

**How do you verify a playtest fix?** In Pixel Farm, widening the shop label stretched its artwork. The fix preserved both ends and tiled the center. A separate portrait check followed the camera as the player stopped. Candy Match uses a fixed opening board so the same swap can be replayed and checked against two values: score moves from 0 to 30 and remaining moves from 10 to 9.

<details>
<summary>Full feature index and configuration details</summary>

### Projects and workspace

- **Projects**　Create a directory project, start from one of three playable templates, or open an existing folder. Each template includes editable assets, an entry point, and a game design document.

- **Workspace layout**　Switch projects from the sidebar and keep the Agent beside the workspace. Open tabs for the library, boards, design notes, playtests, terminal, and version control.

- **Hosts and directories**　Manage local and SSH hosts, choose a project location, and check connectivity. Work with project files in a remote terminal or connect multiple clients to one SSH workspace.

### Asset library and search

- **Import and organize**　Import files or folders, drag assets onto folders to move them, marquee-select items, manage project tags and favorites, and work without desktop file size caps on both local and SSH projects.

- **Filter and locate**　Narrow results by name, tag, color, dimensions, annotation, date, type, or format. Locate a file in the project tree or open it in Windows Explorer for local projects.

- **Semantic and image search**　Enable AI mode to search images, videos, models, Markdown, and audio by description. Drop or paste a reference image to find similar images and videos. Configure an embedding service for semantic search and CLAP for audio content.

- **Versions and documents**　Browse asset history in versioned projects and attach a particular revision to an Agent request. Navigate Markdown by heading, preview the document, and quote selected passages.

### Whiteboards and media production

- **Canvas editing**　Save boards in the project and arrange images, models, media, files, and Markdown cards. Connect references to generation nodes, draw with pens, shapes and arrows, erase marks, and undo or redo edits.

- **Asset presets**　Start from character, animation, map, item and UI, creature, scene, outfit, or effect presets. Animation presets cover idle, walk, run, attack, hit reaction, and defeat. The same picker includes 3D props, video cutscenes, music loops, sound effects, voiceover, and quest or dialogue writing.

- **Generation and saving**　Use the configured host services for text, images, video, 3D, voice, effects, or music. Reference an original image for edits, inspect candidate outputs, and save them to the project for reuse.

- **Image tools**　Crop, resample as pixel art, adjust block size and palette, toggle dithering, and add outlines. Split sprite sheets by grid or key out green, purple, or a custom color with edge cleanup (auto despill, inward choke, solid edge color, and interior neighbor extension).

- **Audio, video, and frames**　Play media and trim it with in and out points. Key a background color out of video with full edge cleanup (auto despill, inward choke, solid edge color, and neighbor color extension) and export with alpha, or drag frame markers, preview the sampled sequence, and export the frames.

### 3D inspection and visual feedback

- **Model inspection**　Orbit, zoom, switch views and toggle the grid. Inspect wireframes, normals, metalness, and roughness, play skeletal animations, and measure distances on the model.

- **Comparison and export**　Compare versions side by side, as an overlay, or with a wipe and synchronized cameras. Save material edits, export a textured GLB, or generate a turntable GIF. A configured Blender host can also save editable scene files.

- **Visual annotations**　Mark asset previews or frozen playtest frames with boxes, arrows, drawings, and numbered notes. Pick DOM elements during a playtest and send the selection, element, and viewport context to the Agent.


### Agent collaboration and playtesting

- **Runtimes and models**　Configure multiple model providers for the built-in Pi runtime (`@earendil-works/pi-coding-agent`), connect Codex over Stdio JSON-RPC, or use Claude Code, OpenCode, DeepSeek Harness, Antigravity CLI, and CodeBuddy Code via ACP + ephemeral Streamable HTTP MCP. Models, reasoning options, and tools depend on the host and runtime.

- **Sessions and context**　Create, switch, and resume sessions. Attach files, images, asset versions, annotations, or quoted messages. Use slash commands, skills, and plugins, with plans, goals, and subagents on supported runtimes.

- **Execution and review**　Inspect tool calls and progress, respond to approvals and questions, queue follow-ups, and steer a running task. Preview candidates, save outputs, and inspect session usage.

- **Device preview**　Run project HTML in adaptive, preset, custom-size, or fullscreen views. Rotate orientation, favorite devices, toggle frames and camera cutouts, and open a LAN preview on a physical device.

- **Agent-operated playtests**　Have the Agent open a game, inspect the page, select a device, check layout, click, type, press keys, and capture screenshots. Recheck controls and panels in both orientations from one task.

### Version control, settings, and operations

- **Git**　Initialize a repository, inspect working and staged changes, stage or unstage individually or in bulk, read diffs and commit history, pull updates, push commits, and publish a branch.

- **SVN**　Connect a repository and working copy, inspect changes, select files to commit, update the working copy, browse revisions and diffs, and inspect command output.

- **Preferences and onboarding**　Switch language, theme, and text size, including separate Agent and Markdown sizing. Manage notifications, revisit onboarding, and follow home tutorials for projects, assets, SSH, Git, SVN, and shortcuts.

- **Host configuration and deployment**　Manage providers, skills, plugins, external MCP servers, and service models per host, choose defaults, and test connections. Use the local Windows workspace and desktop updater, deploy and back up a Linux workspace, restore data, or provision time- and quota-limited trial projects.

</details>

## Three playable templates

| Template | What you can try |
| --- | --- |
| **Pixel Farm** | Plant crops, carry harvests to the shop, and unlock the apple tree, pond, and beehive. Edit the sprites, audio, and game design document in the project. |
| **Dawn and Dusk by the Window** | Switch the lamp, open the cabinet, and arrange objects in a room with changing light, plus an interactive orange cat in a woven bed with skeletal paw-licking animation and purring audio. |
| **Candy Match-3** | Swap candies on a portrait 6 × 6 board, trigger cascades, and see how the bear mascot reacts. |

<p align="center">
  <img src="./docs/assets/screenshots/templates-home.webp" alt="The Game Sparker desktop home screen with three templates and built-in tutorials" width="1200">
  <br><em>Create a Pixel Farm, Dawn and Dusk by the Window, or Candy Match-3 project from home and open it to play.</em>
</p>

## Quick start

### Windows desktop

1. Download the Windows installer. [GitHub Releases](https://github.com/SidneyArt/GameSparker/releases/latest)
2. Open Game Sparker. Select an Agent provider in the first-run guide, or set one up later in Settings. [Agent tutorial](./app/web/tutorials/first-agent.en.md)
3. Select **Pixel Farm** under **Template Projects** and choose a folder for the new project. Open its `index.html` from the asset library. [First project tutorial](./app/web/tutorials/first-project.en.md)

### Web setup

In the first-run guide, open **Model providers → Quick connect** and select **Sign in with ModelScope**. Confirm authorization in the new tab, then return to Agent and select a ModelScope API-Inference model to chat, create assets, or edit project files. API-Inference requires a linked, identity-verified Alibaba Cloud account. [Web workspace](https://modelscope.cn/studios/Sidney000/GameSpaker) · [API-Inference requirements](https://modelscope.cn/docs/model-service/API-Inference/limits)

### Linux and SSH workspaces

To host a remote workspace, run the deployment script from the repository root under the Linux account that will own the project files. The script uses Node.js 24 and can provision PostgreSQL 17 with Docker Compose and register a systemd user service.

```sh
bash app/deploy/workspace.sh
```

Add the host under **Host Management** in the Windows client, then open the project on that host. [SSH tutorial](./app/web/tutorials/ssh.en.md) · [Deployment guide (中文)](./app/README.md#从源码包复现)

## Configuration

| Configure | Where to start |
| --- | --- |
| **Agent providers** | Select a runner and model for the host where the project runs. [Agent setup](./app/web/tutorials/first-agent.en.md) |
| **MCP servers** | Connect Godot, Unity, Unreal Engine, Blender, Aseprite, or custom Stdio / Streamable HTTP MCP tools per host. |
| **Semantic search and media generation** | Supply the model endpoints and any required credentials in the host settings, or run a full local stack on a single DGX Spark. [Model configuration (中文)](./app/README.md#配置模型和-agent) |
| **Blender** | Configure Blender on the executing host to let an Agent work with an editable scene and export a GLB for inspection. [Optional integrations (中文)](./app/素材与依赖来源.md) |

### Single DGX Spark local model ecosystem

On a single **NVIDIA DGX Spark (128 GB unified memory)**, only the semantic search base (**`Qwen3-VL-Embedding-8B`** · `8.0 GiB` + `CLAP`) stays permanently resident so cross-modal search works at all times, while reasoning and media generation models are freely combined to fill the unified memory budget (`94.8–101.1 GiB`) across workflows:

- **Offline dev + video cutscenes (`94.8 GiB`)**: `Qwen3-VL-Embedding-8B` + `Qwen3.8-27B` (TensorFold, ~`1,630–1,860 tok/s` prefill at 8k–32k, ~`58 tok/s` single-stream decode or up to `136.9 tok/s` with code speculative drafting) + `MiniMax-H3-768p` (Sol-H3 Spark, `56.32 s` warm for `1344 × 768` 5 s video with audio).
- **Local 2D / 3D / audio studio (`96.6 GiB`)**: `Embedding` + `27B` + `FLUX.2 [klein] 4B` pixel LoRA + standalone HTTP `Pixal3D` & `SkinTokens` 3D rigging APIs + `ACE-Step` / `Qwen3-TTS` / CPU `Stable Audio 3 Small-SFX`.
- **2K artwork → 3D rigging pipeline (`95.9 GiB`, without `27B`)**: `Embedding` + `MiniMax-H3-Image` (SGLang MXFP8 `2048 × 2048`) + `Pixal3D` + `SkinTokens`.
- **2K art + pixel + music batch (`101.1 GiB`, without `27B`)**: `Embedding` + `MiniMax-H3-Image` + `FLUX` + `MiniMax-Music3` + `Qwen3-TTS`, pairing with cloud Codex / Claude agents.

<p align="center">
  <img src="./docs/assets/screenshots/dgx-model-combinations.png" alt="Full-capacity model combinations on a single 128 GB DGX Spark anchored on Qwen3-VL-Embedding-8B" width="1000">
  <br><em>Single DGX Spark flexible model combinations anchored on the 8.0 GiB semantic search base.</em>
</p>

<p align="center">
  <img src="./docs/assets/screenshots/service-settings.webp" alt="The desktop Service Models screen with Semantic Search configuration expanded" width="1200">
  <br><em>Configure semantic search for the execution host. Asset generation and Agent providers have their own settings pages.</em>
</p>

## Architecture

The Windows client uses Electron and a React workspace. Fastify handles assets, host configuration, Agent orchestration, and version control in TypeScript (ESM): the built-in Pi runtime (`@earendil-works/pi-coding-agent`), Codex over Stdio JSON-RPC, and external ACP CLIs with per-turn loopback Streamable HTTP MCP bridges share one TypeBox/Zod-validated workspace tool layer. Local mode packages PGlite with the client, while Linux workspaces can use PostgreSQL 17 with project files on the execution host.

| Directory | Contents |
| --- | --- |
| [`app/web`](./app/web) | Workspace UI, asset tools, and playtest |
| [`app/server`](./app/server) | Workspace APIs, storage, and Agent orchestration |
| [`app/desktop`](./app/desktop) | Electron, SSH, desktop packaging, and playable templates |
| [`app/shared`](./app/shared) | Shared interfaces and file formats |
| [`app/deploy`](./app/deploy) | Linux deployment and model service scripts |

## Development

Use Node.js 24. Run the last command on Windows to package the client.

```powershell
npm --prefix app ci
npm --prefix app/desktop ci
npm --prefix app run test:all
npm --prefix app run build
npm --prefix app/desktop run build
```

## License

Game Sparker is licensed under the [Apache License 2.0](./LICENSE). Third-party assets and dependencies retain their respective licenses. [Third-party sources and attributions](./app/素材与依赖来源.md)

## Documentation

- [Tutorials and keyboard shortcuts](./docs/README.md)
- [Architecture (中文)](./ARCHITECTURE.md)
- [Windows releases and updates (中文)](./app/README.md#windows-发布与更新)
- [Hosted web workspace and ModelScope deployment (中文)](./app/deploy/modelscope.md)
- [Third-party assets and dependencies (中文)](./app/素材与依赖来源.md)
