const { Arch, Platform, build } = require('electron-builder');
const path = require('node:path');
const { productName, version } = require('./package.json');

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
    productName,
    executableName: 'GameSparker',
    directories: { output: path.join(output, 'release') },
    win: { icon: path.join(__dirname, 'gamesparker.ico'), signAndEditExecutable: false },
    nsis: {
      artifactName: 'GameSparker-Setup-${version}.${ext}',
      oneClick: true,
      shortcutName: productName,
      perMachine: false,
      deleteAppDataOnUninstall: false,
      differentialPackage: false,
      // Extract straight to the install directory instead of copying a second tree from TEMP.
      useZip: true,
    },
  },
}).catch(error => { console.error(error.message); process.exitCode = 1; });
