const { readFileSync, writeFileSync } = require('node:fs');

const english = {
  '选择素材保存目录': 'Choose where to save assets',
  '选择原文件保存目录': 'Choose where to save the original file',
  '无法访问此目录，请选择另一个保存目录。': 'This folder is inaccessible. Choose another save location.',
  '文件未准备好，请重新拖出。': 'The file is not ready. Try dragging it again.',
  '无法拖出选中的文件。': 'Could not drag out the selected file.',
  '添加本机快捷入口': 'Add a local shortcut',
  'HTML 或 Windows 应用程序': 'HTML files or Windows applications',
  '选择本机版本目录': 'Choose the local version folder',
  '选择本机工程目录': 'Choose the local project folder',
  '无法在系统浏览器中打开链接。': 'Could not open the link in the system browser.',
  '无法准备下载文件，请检查本机临时目录。': 'Could not prepare the download. Check your local temporary folder.',
  '未能保存原文件。请检查连接和保存目录后重试。': 'Could not save the original file. Check the connection and save location, then try again.',
  '开发者工具': 'Developer tools',
  '保存网页截图': 'Save web screenshot',
  '网页截图.png': 'Web screenshot.png',
  'PNG 图片': 'PNG images',
  '选取网页元素': 'Pick a web element',
  'Esc 取消': 'Esc to cancel',
};

function desktopLanguage(file) {
  let current = 'zh-CN';
  try { if (readFileSync(file, 'utf8').trim() === 'en') current = 'en'; } catch {}
  return {
    current: () => current,
    text: key => current === 'en' && Object.hasOwn(english, key) ? english[key] : key,
    update(next) {
      if ((next !== 'en' && next !== 'zh-CN') || current === next) return;
      current = next;
      try { writeFileSync(file, current, 'utf8'); } catch {}
    },
  };
}

module.exports = { desktopLanguage };
