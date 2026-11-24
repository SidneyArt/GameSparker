const assert = require('node:assert/strict');
const test = require('node:test');
const { planSvnCommit } = require('../svn-commit.cjs');
const { maxSvnCommitBytes, versionCommand } = require('../vcs-command.cjs');

const status = (...entries) => '<status><target path=".">' + entries.join('') + '</target></status>';
const entry = (path, item, attributes = '') => '<entry path="' + path + '"><wc-status item="' + item + '" ' + attributes + '/></entry>';

test('the SVN selection limit applies to the whole batch while unrelated arguments stay bounded', () => {
  const files = Array.from({ length: 512 }, (_, i) => 'Assets/用于测试长文件路径的新增图片 ' + i + '.png');
  const value = JSON.stringify({ message: '测试 SVN 批量提交', files: [files[0], ...files] });
  assert.ok(Buffer.byteLength(value) > 8192);
  assert.deepEqual(versionCommand('svn', 'commitSelected', value), ['commitSelected', '测试 SVN 批量提交', ...files]);
  assert.throws(() => versionCommand('git', 'commit', value), /参数无效/);
  assert.throws(() => versionCommand('svn', 'commitSelected', 'x'.repeat(maxSvnCommitBytes + 1)), /清单过长/);
  assert.throws(() => versionCommand('svn', 'commitSelected', JSON.stringify({ message: 'test\0', files })), /提交说明/);
  assert.throws(() => versionCommand('svn', 'commitSelected', JSON.stringify({ message: 'test', files: ['one\ntwo'] })), /相对|工程/);
});

test('the SVN commit plan adds needed parents and handles a missing subtree once', () => {
  const report = status(
    entry('existing', 'normal', 'props="modified"'), entry('existing/改动 &amp; 复核.md', 'modified'),
    entry('unselected.md', 'modified'), entry('missing', 'missing'), entry('missing/old.md', 'missing'),
    entry('new', 'unversioned'), entry('staged', 'added'), entry('staged/selected.md', 'added'),
  );
  assert.deepEqual(planSvnCommit(report, [
    'existing/改动 & 复核.md', 'missing/old.md', 'clean.md', 'new/deep/selected.md', 'missing', 'staged/selected.md',
  ]), {
    additions: ['new/deep/selected.md'],
    deletions: ['missing'],
    targets: ['existing/改动 & 复核.md', 'new/deep/selected.md', 'new/deep', 'new', 'missing', 'staged/selected.md', 'staged'],
  });
});

test('copy roots require an explicit selection and externals or conflicted changes fail before staging', () => {
  const report = status(
    entry('other', 'external'), entry('one.md', 'modified', 'file-external="true"'),
    entry('conflict.md', 'normal', 'tree-conflicted="true"'), entry('copy', 'added', 'copied="true"'),
    entry('copy/edit.md', 'modified', 'copied="true"'), entry('ignored', 'ignored'),
  );
  for (const file of ['other/file.md', 'one.md', 'conflict.md', 'ignored/file.md']) {
    assert.throws(() => planSvnCommit(report, [file]), /无法提交所选路径/);
  }
  assert.throws(() => planSvnCommit(report, ['copy/edit.md']), /上级目录/);
  assert.deepEqual(planSvnCommit(report, ['copy/edit.md', 'copy']).targets, ['copy/edit.md', 'copy']);
  assert.throws(() => planSvnCommit(report, ['stale.md']), /没有可提交/);
  assert.throws(() => planSvnCommit('<status/>', []), /无法解析 SVN/);
});
