const { Arch, Platform, build } = require('electron-builder');
const path = require('node:path');
const { version } = require('./package.json');

// Balanced compression keeps Electron release builds practical on Windows runners.
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= '3';

const output = path.join(__dirname, 'dist', version);
build({
  projectDir: __dirname,
  prepackaged: path.join(output, 'GameSparker-win32-x64'),
  targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
  publish: 'never',
  config: {
    appId: 'com.gamesparker.desktop',
    productName: 'GameSparker',
    directories: { output: path.join(output, 'release') },
    win: { icon: path.join(__dirname, 'gamesparker.ico'), signAndEditExecutable: false },
    nsis: {
      artifactName: 'GameSparker-Setup-${version}.${ext}',
      oneClick: true,
      perMachine: false,
      deleteAppDataOnUninstall: false,
      differentialPackage: false,
    },
  },
}).catch(error => { console.error(error.message); process.exitCode = 1; });
