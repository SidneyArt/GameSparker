const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');

const templateIds = Object.freeze(['pixel-farm', 'realistic-interior', 'cartoon-match']);

async function readTemplate(templateId) {
  if (!templateIds.includes(templateId)) throw new Error('模板工程不存在。');
  return readFile(path.join(__dirname, 'project-templates', templateId + '.html'));
}

async function templateSeed(templateId) {
  const bytes = await readTemplate(templateId);
  return { relative: 'index.html', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.toString('base64') };
}

module.exports = { templateIds, readTemplate, templateSeed };
