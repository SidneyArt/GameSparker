# Manage assets in batches with Agent

## Extract icons from an atlas and review the results
In Pixel Farm, reference `素材/农具与界面图集.png`. Ask Agent to extract the coin, seed packet, and fertilizer bag as separate PNGs with transparent backgrounds. Save all three to `素材/图标` as `金币.png`, `种子包.png`, and `肥料袋.png`. **Saved to Library** shows the files written to the project, their thumbnails, and their folders.

![Three farm atlas icons saved in list view](./screens/batch-select.webp)

Click a file or thumbnail to open it, or use the locate button to show it in the library. Click the heading to collapse the results, or use the view controls to switch between **List** and **Grid**.

![Coin, seed packet, and fertilizer bag thumbnails in grid view](./screens/batch-saved.webp)

## Specify where files should go
Use the locate button next to a result, then right-click the asset to copy its project-relative path. Ask Agent to brighten `素材/图标/金币.png` and update it, or save a separate copy as `素材/图标/金币-亮色.png`. Include the folder when files have the same name.

## Work with existing files and version control
Ask Agent to rename or remove specific icons by path. In a Git project, ask it to stage and commit the three extracted icons with a message such as “Extract farm item icons.” Review the files and the commit in the version control pane.
