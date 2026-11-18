import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const read=name=>fs.readFileSync(path.join(root,'src',name),'utf8').replaceAll('\r\n','\n');
const args=process.argv.slice(2);
if(args.length!==0&&(args.length!==3||!['--test-project','--with-test-project'].includes(args[0])))throw Error('Use --test-project or --with-test-project followed by <catalog.json> <output.html>.');
const catalog=args.length?JSON.parse(fs.readFileSync(args[1],'utf8')):null;
const output=args.length?path.resolve(args[2]):path.join(root,'GameSparker-ui.html');
const textureSources={};
if(catalog){
 const catalogDirectory=fs.realpathSync(path.dirname(path.resolve(args[1])));
 const relative=path.relative(path.dirname(output),catalogDirectory);
 const prefix=relative.split(path.sep).map(encodeURIComponent).join('/');
 for(const {localFile} of catalog.assets){
  const preview=localFile.previewUrl||localFile.url;
  if(prefix){
   localFile.url=prefix+'/'+localFile.url;
   if(localFile.previewUrl)localFile.previewUrl=prefix+'/'+localFile.previewUrl;
  }
  const mime={'.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg'}[path.extname(preview).toLowerCase()];
  const key=localFile.previewUrl||localFile.url;
  if(mime&&!Object.hasOwn(textureSources,key)){
   const fullPath=fs.realpathSync(path.resolve(catalogDirectory,preview));
   const sourcePath=path.relative(catalogDirectory,fullPath);
   if(sourcePath==='..'||sourcePath.startsWith('..'+path.sep)||path.isAbsolute(sourcePath))throw Error('Texture source is outside the test project.');
   textureSources[key]='data:'+mime+';base64,'+fs.readFileSync(fullPath).toString('base64');
  }
 }
}
const fixture='const prototypeFixture='+JSON.stringify(catalog).replaceAll('<','\\u003c')+';\nconst embeddedTextureSources='+JSON.stringify(textureSources).replaceAll('<','\\u003c')+';\nconst startInTestProject='+(args[0]==='--test-project')+';\nconst svnPilotAssetId=null;\n';
const hashLibrary='/*\n'+read('vendor/js-sha256/LICENSE.txt')+'\n*/\n'+read('vendor/js-sha256/sha256.js');
const js=hashLibrary+'\n'+fixture+["brand","artwork","asset-filters","app","experience","usability","team-workflow","godot-workflow","models-workflow","preview-textures","preview-channels","detail-workflow","compact-layout","asset-directory","project-delivery","agent-panel","agent-inputs","agent-workspace","disclosure-motion","local-import","asset-libraries","svn-pilot"].map(name=>read(name+'.js')).join('\n')+'\nif(startInTestProject)openAssetLibrary("tiny_swords");else shell();initUsability();';
new Function(js);
const documentTitle=catalog?'GameSparker · 本机测试工程':'GameSparker · DGX 私有工作区';
const html='<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+documentTitle+'</title><style>'+["app","usability","team-workflow","godot-workflow","models-workflow","compact-layout","asset-directory","agent-panel","agent-workspace","focused-ui","local-import","project-delivery","svn-pilot"].map(name=>read(name+'.css')).join('\n')+'</style></head><body><div id="app"></div><div id="pop"></div><div id="modal"></div><div id="toast" class="toast hidden" role="status"></div><script>'+js+'</script></body></html>\n';
fs.writeFileSync(output,html);
console.log(JSON.stringify({output,bytes:Buffer.byteLength(html)}));
