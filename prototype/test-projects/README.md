# Tiny Swords 本机测试工程

使用 Python 3.10+ 和 Node.js，从自己下载的三个压缩包生成独立的 GameSparker 测试工程。在包含 `build.mjs` 的目录运行以下命令。

```sh
python test-projects/prepare_tiny_swords.py "/path/to/downloads" "/path/to/tiny-swords-test"
```

在浏览器打开输出目录的 `GameSparker-ui.html`。保留同目录的 `game_project`，页面会从这一目录读取真实素材。目录整理见 `catalog.json`，逐项保留压缩包、原始路径、尺寸与 SHA-256。Aseprite 文件保留原始内容，在有对应 PNG 时显示该 PNG 作为预览。

按素材类型浏览目录，按免费包、敌人包或旧版筛选。工程预置四条评审与桥接记录，用于测试版本、大图批注和 Godot 交付清单。

Pixel Frog 允许将这些素材用于个人和商业项目，并限制素材再分发。生成后的目录用于本机测试，需要自行准备作者提供的压缩包。[Tiny Swords 下载与授权](https://pixelfrog-assets.itch.io/tiny-swords)
