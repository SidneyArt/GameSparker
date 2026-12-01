# Game Sparker 网页工作区

网页工作区在首次进入时显示新手引导，并为当前浏览器准备《像素农场》《窗畔晨昏》和《糖果三消》。可以在引导中连接模型，也可以跳过并稍后从「设置 → 智能体供应商」配置。点击首页模板卡片可在托管工作区或已连接的 SSH 主机新建工程。SSH 主机上的模板会写入所选父目录下的同名文件夹，游戏入口可直接试玩，素材和设计文档可在工程中编辑。也可以新建空白工程。浏览器会话各自保存工程、素材、白板、版本和模型设置。

在浏览器标签页中直接打开网页工作区，可在「应用设置 → 通知」里开启、停用和测试 Agent 的桌面通知。停用后再次开启会沿用浏览器已授予的通知权限。

托管工程可从「工程设置」或「版本管理」启用 Git 或连接 SVN。Git 初始化后可在工程设置中查看当前分支，并从「更多 Git 操作」配置 HTTPS 或 SSH 远端。私有 HTTPS 仓库的用户名和访问令牌填在独立字段。使用 SSH 时，先在「主机管理」添加主机并在远端账户授权网页工作区公钥。创建 SSH 工程可浏览远程目录，选择 Git 或检出 SVN。已有工程连接 SVN 时可选择远程工作副本。远程主机需要安装 Python 3 和对应的版本管理工具。处理中文等文件名时，SVN 会使用远端可用的 UTF-8 区域设置。

在主机设置中可以查看绑定到该 SSH 主机的工程，并独立配置 Agent、语义搜索、图片识别和资源生成模型。每台主机在首次保存模型配置前沿用网页工作区的模型设置。模型 API 可使用网页服务能访问的地址。如果 HTTP 模型只监听远端回环地址，可在对应 SSH 主机的模型配置中填写 `http://ssh.localhost:8000/v1`，端口和 API 路径按实际服务填写。请求经已验证主机指纹的 SSH 连接转发到远端回环地址，SSH 账号需已有 TCP 转发权限。

SSH 主机的「技能管理」沿用网页工作区的技能，直到首次为这台主机安装、启停或卸载技能。此后该主机使用独立的技能清单。网页 Agent 按工程所连接的主机读取技能和参考文件，技能文件保存在网页工作区。

在已连接的 SSH 工程中，点标签栏的「＋」并选择「新建终端」。终端从工程目录启动远程 Shell，关闭标签页会结束会话。

在 Chrome 或 Edge 中直接打开网页工作区，可从「更多导入方式 → 资源管理器目录」为每个资产库目录连接本机文件夹。「保存到本机」会从对应文件夹打开浏览器保存对话框，确认后写出素材原文件。目录连接保存在当前浏览器。跨站嵌入的页面可用「下载原文件」。

在支持文件夹拖放的浏览器中，将本机文件夹拖入资产库会保留文件路径和空子目录。也可从「更多导入方式 → 导入文件夹」选择素材目录。在资产库可复制多个文件，并在同一登录会话的另一个工程或浏览器标签里粘贴。系统剪贴板权限可用时，「粘贴文件」也能从其他应用导入图片。复制单张 PNG 后，可将图片粘贴到支持 PNG 的应用。浏览器限制剪贴板访问时，当前标签内仍可复制粘贴工程素材。

资产库的「快捷入口」可添加本机单文件 `.html` 或 `.htm`，并在浏览器页里使用设备预设、截图、元素选择和调试面板。浏览器支持本机文件连接时，重新加载会读取磁盘上的最新内容。在嵌入页面中，浏览器会保留选择时的 HTML 副本。本机试玩的文件保存在当前浏览器中。点击「手机预览 → 共享到手机」会在网页服务的内存中创建临时副本，链接有效期为 30 分钟，可随时停止共享。

托管工程初始化 Git 后，可以在 Agent 会话里查看工作区状态和差异，暂存改动，或提交指定文件。提交指定文件会保留其他文件的暂存状态。

## 导出部署文件

在源码工作区用 Git、Node.js 24 和 `tar` 运行导出命令。输出目录应为仓库之外的新目录，且其父目录已存在。

```sh
node app/deploy/modelscope-export.mjs ../gamesparker-studio-upload
```

导出得到 `Dockerfile`、`gamesparker-studio-source.tar.gz` 和 `README.md`。源码包读取当前工作树中已由 Git 跟踪的应用文件，以及导出脚本中列出的网页版入口。导出目录可直接用于 Docker 构建。也可加 `--plain` 导出完整目录结构。

## 预览与部署

对源码工作区根目录或导出的目录运行下面的命令。

```sh
docker build -t gamesparker-studio .
docker run --rm -p 127.0.0.1:7860:7860 -v gamesparker-studio-data:/var/lib/gamesparker-studio gamesparker-studio
```

用浏览器打开 [http://localhost:7860](http://localhost:7860)。对外部署使用 Docker 和端口 `7860`，并将 `GAMESPARKER_STUDIO_ORIGIN` 设为应用对外的 HTTPS 来源。魔搭部署将 `GAMESPARKER_STUDIO_DATA_DIR` 设为容器本地的 `/var/lib/gamesparker-studio`，并将 `GAMESPARKER_STUDIO_CHECKPOINT_DIR` 设为平台持久目录下的 `/mnt/workspace/gamesparker-checkpoints`。服务在本地运行数据库，写入请求成功前把工程、素材和会话签名一起保存为可恢复的检查点。该配置适用于单实例；多个实例需要共享数据库和对象存储。常规 Docker 部署则可使用上例的持久卷。模板试玩、白板编辑和素材加工可以直接使用。使用语义搜索、Agent 试玩和白板生成时，在网页工作区配置相应模型，或由部署方注入模型服务。[创空间 Docker 部署与持久化说明](https://modelscope.cn/posts/434564)

| 用途 | 网页服务配置 |
| --- | --- |
| Pi Agent 和白板文字生成 | `GAMESPARKER_STUDIO_PI_LOCAL_URL`、`GAMESPARKER_STUDIO_PI_LOCAL_MODEL`，由模型服务要求决定是否设置 `GAMESPARKER_STUDIO_PI_LOCAL_KEY` |
| 白板图片生成 | `GAMESPARKER_STUDIO_IMAGE_LOCAL_URL`，也可在「资源生成模型」配置对应供应商 |
| 语义搜索 | `GAMESPARKER_STUDIO_EMBEDDING_URL`、`GAMESPARKER_STUDIO_EMBEDDING_MODEL`，可另设 `GAMESPARKER_STUDIO_AUDIO_EMBEDDING_URL` |

部署密钥通过环境注入。浏览器配置的模型地址使用网页服务可访问的公网 HTTPS，部署方可通过 `GAMESPARKER_STUDIO_TRUSTED_ENDPOINTS` 指定额外的可信地址。部署到魔搭 Docker 创空间时，将导出文件上传到空间根目录。账号绑定和实名认证要求见[魔搭文档](https://modelscope.cn/docs/studios/docker)。

### 使用魔搭账号连接 Agent

在 Docker 创空间的「调整部署设置 → OAuth 设置」启用 OAuth，勾选 `openid`、`profile` 和 `api-inference` 后重新部署。平台会注入 `OAUTH_CLIENT_ID`、`OAUTH_CLIENT_SECRET`、`OAUTH_SCOPES` 和 `STUDIO_HOST`。自托管部署可以使用独立的魔搭互联应用，设置前三个变量和 `GAMESPARKER_STUDIO_ORIGIN`，并注册该 HTTPS 来源下的 `/auth/callback`。

网页版初始配置时，在「模型供应商 → 快捷接入」点「使用魔搭账号登录」。在新标签页点「确认授权」，返回 Game Sparker 后即可在 Agent 的模型菜单中选择魔搭 API-Inference 模型，用于对话、创建或修改工程资源。首次调用前，请确认魔搭账号已绑定通过实名认证的阿里云账号。

调用使用当前用户的账号额度。授权保存在网页服务内存中，服务重启或授权过期后需要重新登录。[检查账号绑定](https://www.modelscope.cn/my/settings/account) · [API-Inference 使用限制](https://modelscope.cn/docs/model-service/API-Inference/limits) · [创空间 OAuth 设置](https://modelscope.cn/docs/studios/oauth)

### Blender 建模

标准镜像含 Blender。在「插件管理」中可检测 Blender 并按主机与工程启用。在 Agent 会话里选择 Blender 插件，然后新建模型、继续编辑本会话的建模结果，或引用工程中内嵌纹理和缓冲区的 GLB 或 glTF 模型。Blender 在网页工作区运行。GLB、可编辑的 `.blend` 和 FBX 可以保存到托管工程，也可以写入 SSH 工程的远程目录。自行构建时可通过 `--build-arg GAMESPARKER_INSTALL_BLENDER=0` 省略 Blender，或用 `GAMESPARKER_STUDIO_BLENDER_EXECUTABLE` 指定运行环境中的其他安装。

自定义媒体供应商的 API 地址填完整生成端点，例如 `https://media.example.com/generate`。同一端点可按用途配置不同的模型 ID。服务返回图片、视频、音频或 GLB 的二进制内容，网页白板可预览结果并保存到资产库。私有端点由部署方逐个加入可信地址。

## 试玩反馈与复测

打开像素农场的 `index.html`，将 iPhone 18 Pro Max 预设切到竖屏（440 × 956 CSS 像素）。也可以在网页工作区地址后加 `?project=3625c442-0660-5e1c-9ed9-2d97b574d4b7&view=portrait` 直接打开。点空地让角色走过去，停步后镜头会平滑停稳。

打开试玩页工具栏的「开发者工具」，可以查看当前画面的元素、控制台消息和资源加载记录。网络面板会列出试玩沙箱阻止的加载。

地址栏可以输入工程内的 HTML 路径或 HTTP(S) 网址。网页预览沿用当前设备尺寸。遇到禁止嵌入的站点，可用工具栏的「在系统浏览器打开」。

在 Agent 会话中，可引用资产库里的 HTML，或直接说明工程文件的相对路径。Agent 会在共享试玩标签打开对应页面，可以继续切换设备、点击控件并检查布局。玩家和 Agent 都可以沿工程内的相对 HTML 链接进入下一页，试玩标签会保留当前设备尺寸。

原规则在角色停步后把镜头拉回选中的地块。本地 Chromium 在同样视口复测两条路线，旧规则下角色停稳后分别偏离画面中心 147 和 136 个 CSS 像素。改成持续跟随角色位置并保留缓动后，两条路线的停步位置均在画面中心。
