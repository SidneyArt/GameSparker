const { randomUUID } = require('node:crypto');
const { readFile, realpath, rename, stat, writeFile } = require('node:fs/promises');
const path = require('node:path');

function targetKind(filename) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.exe') return 'exe';
  if (ext === '.htm' || ext === '.html') return 'html';
  throw new Error('请选择本机 HTML 文件或 Windows 应用程序。');
}

async function checkedFile(filename) {
  if (!path.isAbsolute(filename) || filename.startsWith('\\\\')) throw new Error('请选择本机文件。');
  const resolved = await realpath(filename).catch(() => { throw new Error('找不到快捷入口指向的文件。'); });
  if (resolved.startsWith('\\\\') || targetKind(resolved) !== targetKind(filename) || !(await stat(resolved)).isFile())
    throw new Error('快捷入口的目标无效。');
  return resolved;
}

// Only the native picker supplies paths. The renderer receives project-bound opaque identifiers.
function fileShortcuts(store) {
  let pending = Promise.resolve();
  async function records() {
    try { return JSON.parse(await readFile(store, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function update(edit) {
    const run = pending.then(async () => {
      const rows = await records();
      const result = edit(rows);
      await writeFile(store + '.tmp', JSON.stringify(rows), { mode: 0o600 });
      await rename(store + '.tmp', store);
      return result;
    });
    pending = run.catch(() => {});
    return run;
  }
  function publicEntry(row) { return { id: row.id, kind: targetKind(row.filename), name: path.basename(row.filename) }; }
  return {
    async list(project) {
      await pending;
      return (await records()).filter(row => row.project === project).map(publicEntry);
    },
    async add(project, filename) {
      if (typeof project !== 'string' || !project || project.length > 180) throw new Error('工程无效。');
      const target = await checkedFile(filename);
      return update(rows => {
        let row = rows.find(item => item.project === project && path.relative(item.filename, target) === '');
        if (!row) { row = { id: randomUUID(), project, filename: target }; rows.push(row); }
        return publicEntry(row);
      });
    },
    async resolve(project, id) {
      await pending;
      const row = (await records()).find(item => item.project === project && item.id === id);
      if (!row) throw new Error('当前工程未保存这个快捷入口。');
      const filename = await checkedFile(row.filename);
      if (path.relative(filename, row.filename) !== '') throw new Error('文件路径已变更，请重新添加快捷入口。');
      return { kind: targetKind(filename), filename };
    },
    remove(project, id) {
      return update(rows => {
        const index = rows.findIndex(item => item.project === project && item.id === id);
        if (index !== -1) rows.splice(index, 1);
      });
    },
  };
}

module.exports = { fileShortcuts };
