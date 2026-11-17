import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const read=name=>fs.readFileSync(path.join(root,'src',name),'utf8');
const args=process.argv.slice(2);
if(args.length!==0&&(args.length!==3||!['--test-project','--with-test-project'].includes(args[0])))throw Error('Use --test-project or --with-test-project followed by <catalog.json> <output.html>.');
const catalog=args.length?JSON.parse(fs.readFileSync(args[1],'utf8')):null;
const output=args.length?path.resolve(args[2]):path.join(root,'GameSparker-ui.html');
if(catalog){
 const relative=path.relative(path.dirname(output),path.dirname(path.resolve(args[1])));
 const prefix=relative.split(path.sep).map(encodeURIComponent).join('/');
 for(const {localFile} of catalog.assets){
  if(prefix){
   localFile.url=prefix+'/'+localFile.url;
   if(localFile.previewUrl)localFile.previewUrl=prefix+'/'+localFile.previewUrl;
  }
 }
}
const fixture='const prototypeFixture='+JSON.stringify(catalog).replaceAll('<','\\u003c')+';\nconst startInTestProject='+(args[0]==='--test-project')+';\n';
const hashLibrary='/*\n'+read('vendor/js-sha256/LICENSE.txt')+'\n*/\n'+read('vendor/js-sha256/sha256.js');
const js=hashLibrary+'\n'+fixture+["brand","artwork","app","experience","usability","team-workflow","godot-workflow","models-workflow","preview-channels","detail-workflow","compact-layout","asset-directory","project-delivery","agent-panel","agent-workspace","disclosure-motion","local-import","asset-libraries"].map(name=>read(name+'.js')).join('\n')+'\nif(startInTestProject)openAssetLibrary("tiny_swords");else shell();initUsability();';
new Function(js);
const documentTitle=catalog?'GameSparker · 本机测试工程':'GameSparker · 限额体验与私有部署';
const html='<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+documentTitle+'</title><style>'+["app","usability","team-workflow","godot-workflow","models-workflow","compact-layout","asset-directory","agent-panel","agent-workspace","focused-ui","local-import","project-delivery"].map(name=>read(name+'.css')).join('\n')+'</style></head><body><div id="app"></div><div id="pop"></div><div id="modal"></div><div id="toast" class="toast hidden" role="status"></div><script>'+js+'</script></body></html>\n';
fs.writeFileSync(output,html);
console.log(JSON.stringify({output,bytes:Buffer.byteLength(html)}));
