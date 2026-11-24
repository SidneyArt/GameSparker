// Construct command arguments on the trusted host for both local and SSH execution.
function versionCommand(provider, action, value = '') {
  if (typeof value !== 'string' || value.length > 8192 || value.includes('\0')) throw Error('操作参数无效。');
  const name = () => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(value) || value.includes('..') || value.includes('//')) throw Error('请输入有效的分支名。');
    return value;
  };
  const paths = () => {
    const items = value.split('\n');
    if (items.some(p => !p || /[:\\]/.test(p) || p.split('/').some(c => !c || ['.', '..', '.svn', '.git'].includes(c.toLowerCase())))) throw Error('请输入工程内的相对路径。');
    return items;
  };
  if (provider === 'svn') {
    if (action === 'discard') return ['revert', '--depth', 'empty', '--', ...paths().map(p=>p+'@')];
    if (action === 'commitFiles') {
      const [message, ...files] = value.split('\n');
      if (!message.trim() || !files.length || files.some(p => !p || /[:\\]/.test(p) || p.split('/').some(c => !c || ['.','..','.svn','.git'].includes(c.toLowerCase())))) throw Error('第一行填写说明，后续每行填写一个工程内路径。');
      return ['commit', '--depth', 'empty', '-m', message, '--', ...files.map(p => p + '@')];
    }
    if (action === 'history') return ['log', '-l', '30', '--', '.'];
    if (action === 'branch') return ['copy', '.', '^/branches/' + name(), '-m', 'Create branch ' + value];
    if (action === 'undoRevision' && /^[1-9][0-9]*$/.test(value)) return ['merge', '-c', '-' + value, '.', '.'];
    throw Error('SVN 操作无效。');
  }
  if (provider !== 'git') throw Error('版本管理类型无效。');
  switch (action) {
    case 'files': return ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'];
    case 'status': return ['status', '--short', '--branch', '--untracked-files=all'];
    case 'origin': {
      if (!URL.canParse(value)) break;
      const url = new URL(value);
      if (!['ssh:', 'https:'].includes(url.protocol) || !url.hostname || url.password || /[\s\x00-\x1f]/.test(value)) break;
      return ['remote', 'add', 'origin', value];
    }
    case 'publish': return ['push','--set-upstream','origin','HEAD'];
    case 'discard': return ['restore','--worktree','--',...paths()];
    case 'init': return ['init', '-b', 'main', '.'];
    case 'history': return ['log', '--oneline', '--decorate', '-30'];
    case 'branches': return ['branch', '--list'];
    case 'branch': return ['switch', '-c', name()];
    case 'switch': return ['switch', '--', name()];
    case 'update': return ['pull', '--ff-only'];
    case 'push': return ['push'];
    case 'undoRevision':
      if (/^[0-9a-f]{7,40}$/i.test(value)) return ['revert', '--no-edit', value];
      break;
    case 'commit':
      if (value.trim()) return ['commit', '-m', value];
      break;
    case 'stage':
    case 'unstage': {
      return action === 'stage' ? ['add', '-A', '--', ...paths()] : ['reset', '-q', '--', ...paths()];
    }
  }
  throw Error('请检查版本管理操作和输入。');
}
module.exports = { versionCommand };
