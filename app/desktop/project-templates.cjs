const path = require('node:path');
const { readFile, readdir } = require('node:fs/promises');
const { createHash } = require('node:crypto');

const templateIds = Object.freeze(['pixel-farm', 'realistic-interior', 'cartoon-match']);
const templateRoot = path.join(__dirname, 'project-templates');
const assetExtensions = new Set(['.glb', '.png', '.webp']);

async function readTemplate(templateId) {
  if (!templateIds.includes(templateId)) throw new Error('模板工程不存在。');
  return readFile(path.join(templateRoot, templateId + '.html'));
}

async function readTemplateFiles(templateId) {
  const entry = { relative: 'index.html', bytes: await readTemplate(templateId) };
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
  return [...assets, entry];
}

async function templateSeed(templateId) {
  const files = (await readTemplateFiles(templateId)).map(({ relative, bytes }) => ({
    relative, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.toString('base64'),
  }));
  const entry = files.pop();
  return { ...entry, assets: files };
}

module.exports = { templateIds, readTemplateFiles, templateSeed };
