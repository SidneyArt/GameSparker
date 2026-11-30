const maxSvnCommitBytes = 4 * 1024 * 1024;
const maxGitStatusBytes = 32 * 1024 * 1024;
const maxVcsArgument = 8192;

// Construct command arguments on the trusted host for both local and SSH execution.
function versionCommand(provider, action, value = '') {
  const selectedCommit = provider === 'svn' && action === 'commitSelected';
  if (typeof value !== 'string' || value.includes('\0') || (!selectedCommit && value.length > maxVcsArgument)) throw Error('操作参数无效。');
  if (selectedCommit && Buffer.byteLength(value) > maxSvnCommitBytes) throw Error('本次提交的文件清单过长，请分批选择。');
  const name = () => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(value) || value.includes('..') || value.includes('//')) throw Error('请输入有效的分支名。');
    return value;
  };
  const paths = () => {
    const items = value.split('\n');
    if (items.some(p => !p || /[:\\]/.test(p) || p.split('/').some(c => !c || ['.', '..', '.svn', '.git'].includes(c.toLowerCase())))) throw Error('请输入工程内的相对路径。');
    return items;
  };
  const file = () => {
    if (paths().length !== 1) throw Error('请选择一个文件。');
    return value;
  };
  if (action === 'revisionDiff') {
    const {revision,path,deleted} = JSON.parse(value);
    if (typeof path !== 'string') throw Error('文件路径无效。');
    value = path;
    file();
    if (provider === 'git' && /^[a-f0-9]{40,64}$/.test(revision)) return ['show','--format=','--first-parent','--no-ext-diff','--no-textconv',revision,'--',path];
    if (provider === 'svn' && /^[1-9][0-9]*$/.test(revision)) return ['diff','--internal-diff','-c',revision,'--','^/'+path.split('/').map(encodeURIComponent).join('/')+'@'+(deleted ? Number(revision)-1 : revision)];
    throw Error('修订编号无效。');
  }
  if (action === 'previewFile') return ['previewFile', file()];
  if (provider === 'svn') {
    if (action === 'agentStatus') return ['agentStatus'];
    if (action === 'fileStatusChanges') return ['status','--xml','--no-ignore','--ignore-externals','--','.'];
    if (action === 'fileStatus') return ['status','--xml','--verbose','--no-ignore','--ignore-externals','--','.'];
    if (action === 'files') return ['status','--xml','--ignore-externals','--','.'];
    if (action === 'revisions') return ['log','--xml','-r','HEAD:1','-l','40','--','.'];
    if (action === 'repositoryPath') return ['info','--show-item','relative-url','--','.'];
    if (action === 'revisionFiles' && /^[1-9]\d*$/.test(value)) return ['log','--xml','-v','-r',value,'--','^/'];
    if (action === 'diff') return ['diff','--internal-diff','--','./'+file()];
    if (action === 'addFiles') return ['add','--force','--depth','empty','--parents','--',...paths().map(p=>'./'+p+'@')];
    if (action === 'update') return ['update','--ignore-externals','--','.'];
    if (action === 'discard') return ['revert', '--depth', 'empty', '--', ...paths().map(p=>p+'@')];
    if (action === 'commitSelected') {
      const {message,files} = JSON.parse(value) ?? {};
      if (typeof message !== 'string' || !message.trim() || message.length > maxVcsArgument || message.includes('\0') || !Array.isArray(files) || !files.length ||
          files.some(p=>typeof p !== 'string' || !p || /[\\:\x00-\x1f]/.test(p) || p.split('/').some(c=>!c || ['.','..','.git','.svn'].includes(c.toLowerCase())))) throw Error('请选择工程内的文件并填写提交说明。');
      return ['commitSelected',message,...new Set(files)];
    }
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
    case 'diff': case 'stagedDiff': return ['diff','--no-ext-diff','--no-textconv',...(action === 'stagedDiff' ? ['--cached'] : []),'--',file()];
    case 'revisions': return ['log','-40','-z','--format=%H%x1f%as%x1f%an%x1f%s','--ignore-missing','HEAD','--'];
    case 'revisionFiles':
      if (/^[a-f0-9]{40,64}$/.test(value)) return ['diff-tree','--root','--first-parent','-m','--no-commit-id','--name-status','--no-renames','-r','-z',value];
      break;
    case 'fileStatus': return ['fileStatus', ...(value === 'snapshot' || /^[a-f0-9]{64}$/.test(value) ? [value] : [])];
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
    case 'branches': return ['for-each-ref','--format=%(HEAD) %(refname:lstrip=2)','refs/heads/'];
    case 'branch':
    case 'switch':
      if (!value || value.startsWith('-') || /[\s~^:?*\[\\]/u.test(value) || value.includes('@{') || value.includes('..')) break;
      return action === 'branch' ? ['switch', '-c', value] : ['switch', '--', value];
    case 'update': return ['pull', '--ff-only'];
    case 'push': return ['push'];
    case 'undoRevision':
      if (/^[0-9a-f]{7,40}$/i.test(value)) return ['revert', '--no-edit', value];
      break;
    case 'commit':
      if (value.trim()) return ['commit', '-m', value];
      break;
    case 'commitSelected': {
      const input = JSON.parse(value);
      if (typeof input?.message !== 'string' || !input.message.trim() || input.message.includes('\0') ||
          !Array.isArray(input.paths) || !input.paths.length || input.paths.some(p => typeof p !== 'string' || /[\x00-\x1f]/.test(p))) break;
      value = input.paths.join('\n');
      return ['commit', '--only', '-m', input.message, '--', ...paths()];
    }
    case 'stage':
    case 'unstage': {
      return action === 'stage' ? ['add', '-A', '--', ...paths()] : ['reset', '-q', '--', ...paths()];
    }
  }
  throw Error('请检查版本管理操作和输入。');
}

// Translate the scoped Agent protocol on the host that actually owns the checkout.
function agentVersionOperation(provider, { operation, paths = [], message } = {}) {
  const git = provider === 'git';
  if (!git && provider !== 'svn') throw Error('工程版本管理设置不匹配。');
  if (!Array.isArray(paths) || paths.length > 100 || paths.some(p => typeof p !== 'string' || !p || p.length > 420 ||
      /[<>:"\\|?*\x00-\x1f]/.test(p) || p.split('/').some(part => !part || part.endsWith('.') || part.endsWith(' ') ||
        /^\.(?:git|svn|gamesparker(?:[-.].*)?)$/i.test(part)))) throw Error('请选择工程内的具体文件。');
  if (['diff', 'stagedDiff'].includes(operation) ? paths.length !== 1 :
      ['stage', 'unstage', 'commit'].includes(operation) ? !paths.length : paths.length) throw Error('此操作的文件范围无效。');
  if (['commit', 'commitStaged'].includes(operation)) {
    if (typeof message !== 'string' || !message.trim() || message.length > 2048 || message.includes('\0')) throw Error('请填写提交说明。');
  } else if (message !== undefined) throw Error('仅提交操作需要说明。');
  const files = [...new Set(paths)];
  switch (operation) {
    case 'status': return { action: git ? 'files' : 'agentStatus' };
    case 'diff': return { action: 'diff', value: files[0] };
    case 'history': return { action: 'history' };
    case 'stage': return { action: git ? 'stage' : 'addFiles', value: files.join('\n') };
    case 'commit': return { action: 'commitSelected', value: JSON.stringify(git ? { message, paths: files } : { message, files }) };
    case 'stagedDiff': if (git) return { action: 'stagedDiff', value: files[0] }; break;
    case 'unstage': if (git) return { action: 'unstage', value: files.join('\n') }; break;
    case 'commitStaged': if (git) return { action: 'commit', value: message }; break;
  }
  throw Error('当前版本管理不支持此操作。');
}
module.exports = { agentVersionOperation, maxGitStatusBytes, maxSvnCommitBytes, versionCommand };
