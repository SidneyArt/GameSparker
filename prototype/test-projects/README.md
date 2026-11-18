# Tiny Swords 本机测试工程

私有仓库的素材位于 `../../test-projects/tiny-swords`。deployment_host 的个人预览已预置，在项目名菜单选择 Tiny Swords 即可打开。选择「Tiny Swords · SVN 试点」可用 `Regular_07.png` 验证资产库提交与 Godot 同步。

在其他本机工作副本中，也可用已有目录生成单页入口。以下命令需在仓库根目录执行。

```sh
node prototype/build.mjs --with-test-project test-projects/tiny-swords/catalog.json .local-preview/GameSparker-ui.html
```

先创建 `.local-preview` 文件夹，再运行命令。把此页面保存在该文件夹，素材会从同一工作副本读取。
使用 Python 3.10+ 和 Node.js，从自己下载的三个压缩包生成 Tiny Swords 测试工程。在包含 `build.mjs` 的目录运行以下命令。

```sh
python test-projects/prepare_tiny_swords.py "/path/to/downloads" "/path/to/tiny-swords-test"
```

在 GameSparker 左侧资产库点项目名，选择 Tiny Swords。服务器上的通用原型首次会提示选择刚生成的文件夹，浏览器直接读取里面的 `catalog.json` 和 `game_project`。载入后可从同一处切回 Sylva，或选择「新建资产库」。各库的导入、筛选和草稿保存在当前页面会话。

也可将本机目录预置到同一个可切换的原型入口。

```sh
node build.mjs --with-test-project "/path/to/tiny-swords-test/catalog.json" "/path/to/GameSparker-ui.html"
```

保留测试工程的目录位置。其自带的 `GameSparker-ui.html` 会直接打开 Tiny Swords，并提供相同的切换菜单。目录整理见 `catalog.json`，逐项保留压缩包、原始路径、尺寸与 SHA-256。Aseprite 文件保留原始内容，在有对应 PNG 时显示该 PNG 作为预览。

按素材类型浏览目录，按免费包、敌人包或旧版筛选。工程预置四条评审与桥接记录，用于测试版本、大图批注和 Godot 交付清单。

Pixel Frog 允许将这些素材用于个人和商业项目，并限制素材再分发。生成后的目录用于本机测试，需要自行准备作者提供的压缩包。[Tiny Swords 下载与授权](https://pixelfrog-assets.itch.io/tiny-swords)
