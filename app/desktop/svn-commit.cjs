const path = require('node:path');
const { SaxesParser } = require('saxes');

function readSvnStatus(report) {
  const changes = new Map();
  const paths = new Set();
  const normalize = value => value?.replaceAll('\\', '/').replace(/^\.\//, '');
  const parser = new SaxesParser();
  let entry;
  parser.on('opentag', ({name, attributes}) => {
    if (name === 'target') paths.add(normalize(attributes.path));
    if (name === 'entry') entry = normalize(attributes.path);
    if (name === 'wc-status' && entry) changes.set(entry, attributes);
  });
  parser.on('closetag', ({name}) => {
    if (name === 'entry') entry = undefined;
  });
  try {
    parser.write(report).close();
  } catch {
    throw Error('无法解析 SVN 返回的数据。');
  }
  return { changes, paths };
}

const eligible = new Set(['normal', 'modified', 'added', 'deleted', 'missing', 'replaced', 'unversioned']);

function checkStatus(status, file) {
  if (status && (!eligible.has(status.item) || status.props === 'conflicted' ||
    status['tree-conflicted'] === 'true' || status['file-external'] === 'true')) {
    throw Error('无法提交所选路径，请检查忽略规则、外部工作副本或冲突。\n' + file);
  }
}

function planSvnCommit(report, files) {
  const { changes, paths } = readSvnStatus(report);
  if (!paths.has('.')) throw Error('无法解析 SVN 返回的数据。');
  const selected = new Set(files);
  const targets = new Set();
  const additions = [];
  const deletions = [];
  for (const file of selected) {
    const status = changes.get(file);
    checkStatus(status, file);
    const parents = [];
    const omitted = [];
    let unversioned = status?.item === 'unversioned';
    let parentDeleted = false;
    for (let parent = path.posix.dirname(file); parent !== '.'; parent = path.posix.dirname(parent)) {
      const ancestor = changes.get(parent);
      if (!ancestor) {
        omitted.push(parent);
        continue;
      }
      checkStatus(ancestor, parent);
      if (['deleted', 'missing'].includes(ancestor.item) && selected.has(parent)) parentDeleted = true;
      if ((ancestor.item === 'added' && ancestor.copied === 'true' || ancestor.item === 'replaced') && !selected.has(parent)) {
        throw Error('请同时选择复制、移动或替换的上级目录。\n' + parent);
      }
      if (ancestor.item === 'unversioned') {
        unversioned = true;
        parents.push(...omitted, parent);
        omitted.length = 0;
      }
      if (ancestor.item === 'added') parents.push(parent);
    }
    if (parentDeleted || (!unversioned && (!status || status.item === 'normal' && status.props !== 'modified'))) continue;
    if (unversioned) additions.push(file);
    if (status?.item === 'missing') deletions.push(file);
    targets.add(file);
    for (const parent of parents) targets.add(parent);
  }
  if (!targets.size) throw Error('所选文件没有可提交的改动，请刷新后重选。');
  return { additions, deletions, targets: [...targets] };
}

module.exports = { planSvnCommit, readSvnStatus };
