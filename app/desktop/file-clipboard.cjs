const { spawn } = require('node:child_process');
const path = require('node:path');

// FileDrop is the Windows clipboard format used by Explorer for copying real files.
function writeFileDrop(paths) {
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    '$files=New-Object System.Collections.Specialized.StringCollection',
    '$data=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))',
    'foreach ($file in (ConvertFrom-Json $data)) { [void]$files.Add($file) }',
    '[System.Windows.Forms.Clipboard]::SetFileDropList($files)',
  ].join('\n');
  return new Promise((resolve,reject) => {
    const exe = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child = spawn(exe,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
      {windowsHide:true,timeout:12000,stdio:['pipe','ignore','ignore']});
    child.once('error',reject);
    child.stdin.on('error',reject);
    child.once('close',code=>code===0?resolve():reject(Error('无法写入系统文件剪贴板。')));
    child.stdin.end(Buffer.from(JSON.stringify(paths)).toString('base64'));
  });
}
module.exports = { writeFileDrop };
