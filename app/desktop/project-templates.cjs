const path = require('node:path');
const { readFile, readdir } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');

const templateIds = Object.freeze(['pixel-farm', 'realistic-interior', 'cartoon-match']);
const templateRoot = path.join(__dirname, 'project-templates');
const assetExtensions = new Set(['.glb', '.md', '.mp3', '.wav', '.png', '.webp']);
const audioMarker = '<!-- template-audio -->';
const guideMarker = '<!-- template-guide -->';

async function readTemplate(templateId) {
  if (!templateIds.includes(templateId)) throw new Error('模板工程不存在。');
  return readFile(path.join(templateRoot, templateId + '.html'));
}

async function readTemplateFiles(templateId) {
  let html = (await readTemplate(templateId)).toString('utf8');
  const directory = path.join(templateRoot, templateId);
  const assets = [];
  async function collect(parent) {
    const entries = await readdir(path.join(directory, parent), { withFileTypes: true });
    for (const item of entries) {
      if (item.name.startsWith('.')) continue;
      const relative = parent ? parent + '/' + item.name : item.name;
      if (item.isDirectory()) await collect(relative);
      else if (item.isFile() && assetExtensions.has(path.extname(item.name))) {
        assets.push({ relative, bytes: await readFile(path.join(directory, relative)) });
      }
    }
  }
  await collect('');
  if (templateId === 'pixel-farm') {
    // Inline referenced sprites for the sandboxed player and keep source images in the project.
    html = html.replace(/'\.\/pixel-farm\/([^'\r\n]+\.webp)'/g, (_, relative) => {
      const asset = assets.find(file => file.relative === relative);
      if (!asset) throw new Error('模板工程缺少配图。');
      return "'data:image/webp;base64," + asset.bytes.toString('base64') + "'";
    });
  }
  if (templateId === 'realistic-interior') {
    const sleepingModels = Object.fromEntries(Object.entries({ cat: '睡猫', bed: '藤编猫窝' }).map(([id, name]) => {
      const asset = assets.find(file => file.relative === 'models/' + name + '.glb');
      if (!asset) throw new Error('窗畔晨昏模板缺少模型。');
      return [id, gzipSync(asset.bytes).toString('base64')];
    }));
    const thumbnail = assets.find(file => file.relative === 'textures/thumbnails/睡猫和猫窝.webp');
    if (thumbnail) sleepingModels.thumbnail = 'data:image/webp;base64,' + thumbnail.bytes.toString('base64');
    html = html.replace('/* template-sleeping-models */ null', () => JSON.stringify(sleepingModels));
  }
  if (html.includes(audioMarker)) {
    // The sandboxed HTML preview only loads inline media. Keep MP3s alongside the game
    // for editing while embedding the same files in the generated page for offline play.
    const audioFiles = assets.filter(({ relative }) => /^audio\/[a-z]+\.(?:mp3|wav)$/.test(relative));
    const audioSources = Object.fromEntries(audioFiles.map(({ relative, bytes }) => [
      path.parse(relative).name, 'data:audio/' + (relative.endsWith('.wav') ? 'wav' : 'mpeg') + ';base64,' + bytes.toString('base64'),
    ]));
    if (!audioSources.music) throw new Error('模板工程缺少背景音乐。');
    const player = await readFile(path.join(templateRoot, 'audio-playback.js'), 'utf8');
    const script = `<script>\nconst templateAudioSources = ${JSON.stringify(audioSources)};\n${player}</script>`;
    html = html.replace(audioMarker, () => script);
  }
  if (html.includes(guideMarker)) {
    const guide = await readFile(path.join(templateRoot, 'first-run-guide.js'), 'utf8');
    html = html.replace(guideMarker, () => `<script>\n${guide}</script>`);
  }
  return [...assets, { relative: 'index.html', bytes: Buffer.from(html) }];
}

async function templateSeed(templateId) {
  const files = (await readTemplateFiles(templateId)).map(({ relative, bytes }) => ({
    relative, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.toString('base64'),
  }));
  const entry = files.pop();
  return { ...entry, assets: files };
}

module.exports = { templateIds, readTemplateFiles, templateSeed };
