const importCategories={
 'UI 资源':{kind:'ui',path:'game_project/source/ui'},
 'Tilemap':{kind:'tile',path:'game_project/source/tilemaps'},
 '2D 角色原画':{kind:'hero',path:'game_project/source/characters'}
};

function importSize(bytes){
 if(bytes<1024)return bytes+' B';
 if(bytes<1048576)return (bytes/1024).toFixed(1)+' KiB';
 return (bytes/1048576).toFixed(2)+' MiB';
}

function experienceImport(files=[]){
 if(!allowProjectWrite())return;
 const preset=Object.entries(importCategories).find(([,entry])=>S.scope===entry.path||S.scope.startsWith(entry.path+'/'))?.[0]||'UI 资源';
 const options=Object.keys(importCategories).map(type=>`<option ${type===preset?'selected':''}>${esc(type)}</option>`).join('');
 openExperienceDialog('导入素材',`<div id="local-import-form" class="local-import-form">
 <label class="local-import-category">资源类型<select aria-label="导入资源类型">${options}</select></label>
 <div class="local-import-drop"><button type="button" onclick="document.getElementById('local-image-file').click()">${icon('upload')}选择图片</button><span>或拖到此处</span>
 <small>PNG、JPEG、WebP${isStudio()?' · 单文件最多 10 MiB':''}</small><input id="local-image-file" aria-label="选择素材文件" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onchange="setImportFiles(this.files)"></div>
 <div class="local-import-list" aria-live="polite"></div><div class="local-import-error" role="alert"></div>
 <div class="local-import-note">图片仅保存在本次页面会话中。</div></div>`,`<button id="local-import-confirm" class="primary" disabled onclick="commitLocalImport()">导入</button>`);
 setImportFiles(files);
}

function setImportFiles(files){
 const form=document.getElementById('local-import-form');if(!form||form.busy)return;
 const chosen=Array.from(files||[]);
 form.chosenFiles=chosen;
 form.querySelector('.local-import-error').textContent='';
 form.querySelector('.local-import-list').innerHTML=chosen.map(f=>`<div><span title="${esc(f.name)}">${esc(f.name)}</span><small>${importSize(f.size)}</small></div>`).join('');
 const submit=document.getElementById('local-import-confirm');
 submit.disabled=!chosen.length;
 submit.textContent=chosen.length?'导入 '+chosen.length+' 项':'导入';
}

function importImageType(bytes){
 if(bytes.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return {format:'PNG',mime:'image/png'};
 if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return {format:'JPEG',mime:'image/jpeg'};
 if(String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP')return {format:'WEBP',mime:'image/webp'};
 return null;
}

async function stageLocalImage(file,category,seen){
 if(!file.size)throw Error(file.name+' 是空文件。');
 if(isStudio()&&file.size>EXPERIENCE_LIMITS.fileBytes)throw Error(file.name+' 超过单文件 10 MiB 上限。');
 const bytes=new Uint8Array(await file.arrayBuffer()),type=importImageType(bytes);
 if(!type)throw Error(file.name+' 不是支持的 PNG、JPEG 或 WebP 图片。');
 const hash=await prototypeHash(bytes);
 if(seen.has(hash))return {hash};
 const url=URL.createObjectURL(new Blob([file],{type:type.mime}));
 try{
  const image=new Image();image.src=url;
  try{await image.decode();}catch{throw Error(file.name+' 无法解码，请选择完整的图片。');}
  const width=image.naturalWidth,height=image.naturalHeight;
  if(!width||!height)throw Error(file.name+' 缺少有效的图片尺寸。');
  const id='IMG-'+prototypeUuid().toUpperCase(),{kind}=importCategories[category];
  const name=file.name.replace(/\.[^.]+$/,'')||file.name;
  const asset=mk(id,name,kind,category,type.format,'V1','草稿',[],width+' × '+height);
  Object.assign(asset,{_project:true,author:'我',folder:importCategories[category].path,size:importSize(file.size),updatedAt:Date.now(),colors:[],color:'',origin:{instance:instanceId(),asset:id,version:'V1'},projectVersions:[{id:'V1',status:'草稿',at:'刚刚',note:'导入 '+file.name}],localFile:{ownerId:id,name:file.name,size:file.size,width,height,url,hash}});
  return {hash,asset};
 }catch(error){URL.revokeObjectURL(url);throw error;}
}

async function commitLocalImport(){
 const form=document.getElementById('local-import-form');
 if(!form||form.busy||!form.chosenFiles.length)return;
 const category=form.querySelector('select').value;
 if(!Object.hasOwn(importCategories,category))return;
 const initialAssets=assets,files=form.chosenFiles.slice(),submit=document.getElementById('local-import-confirm');
 const staged=[],seen=new Set(assets.filter(a=>a.localFile?.ownerId===a.id).map(a=>a.localFile.hash));
 form.busy=true;submit.disabled=true;form.querySelector('select').disabled=true;
 form.querySelector('.local-import-drop button').disabled=true;
 submit.textContent='正在读取…';form.querySelector('.local-import-error').textContent='';
 let adopted=false;
 try{
  assertProjectWrite();
  for(const file of files){
   if(!form.isConnected||assets!==initialAssets)return;
   const entry=await stageLocalImage(file,category,seen);
   staged.push(entry);seen.add(entry.hash);
  }
  if(!form.isConnected||assets!==initialAssets)return;
  const existing=new Map(assets.filter(a=>a.localFile?.ownerId===a.id).map(a=>[a.localFile.hash,a]));
  const added=staged.filter(e=>e.asset&&!existing.has(e.hash)).map(e=>e.asset);
  const total=added.reduce((sum,a)=>sum+a.localFile.size,0);
  assertProjectWrite();
  if(isStudio()&&S.experience.bytes+total>EXPERIENCE_LIMITS.bytes)throw Error('项目累计用量会超过 100 MiB，本批素材未导入。');
  for(const a of added)existing.set(a.localFile.hash,a);
  const selected=added[0]||existing.get(staged[0].hash);
  assets.push(...added);
  adopted=true;
  if(isStudio()&&added.length){S.experience.bytes+=total;S.experience.events.push({operation:'import-images',assets:added.map(a=>a.id),bytes:total});}
  S.selected=[assets.indexOf(selected)];S.view='library';S.scope='全部资源';S.filters=structuredClone(editionSeed.state.filters);S.query='';S.preview=false;S.previewVersion='';S.returnContext=null;S.insTab='info';S.compare=false;
  uiPanels.navigation=false;uiPanels.details=true;closeDialog();shell();
  document.querySelector('[data-asset-index="'+S.selected[0]+'"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  const duplicate=files.length-added.length;
  toast(added.length?'已导入 '+added.length+' 项'+(duplicate?'，跳过 '+duplicate+' 项相同内容':''):'相同图片已在库中，已选中原资源');
 }catch(error){if(form.isConnected)form.querySelector('.local-import-error').textContent=error.message||'图片读取失败，请重试。';}
 finally{
  for(const {asset} of staged)if(asset&&(!adopted||!assets.includes(asset)))URL.revokeObjectURL(asset.localFile.url);
  if(form.isConnected){form.busy=false;submit.disabled=false;form.querySelector('select').disabled=false;form.querySelector('.local-import-drop button').disabled=false;submit.textContent='导入 '+files.length+' 项';}
 }
}

function releaseLocalImages(list){
 const urls=new Set(list.flatMap(asset=>[asset.localFile?.url,...(asset.projectVersions||[]).map(version=>version.file?.url)]).filter(url=>url?.startsWith('blob:')));
 for(const url of urls)URL.revokeObjectURL(url);
}

function retrieveImportedFile(a){
 const file=a&&assetVersionFile(a,currentVersion());
 if(!file||file.ownerId!==a.id)return false;
 const link=document.createElement('a');link.href=file.url;link.download=file.name;link.click();
 return true;
}

function importDropTarget(event){
 if(!Array.from(event.dataTransfer?.types||[]).includes('Files'))return null;
 const form=document.getElementById('local-import-form');
 if(form)return form.closest('.dialog').contains(event.target)?form.querySelector('.local-import-drop'):null;
 if(document.querySelector('#modal .dialog')||S.view!=='library'||S.preview)return null;
 const importButton=event.target.closest('.asset-import-button');
 if(importButton)return importButton;
 return event.target.closest('.studio-workspace')?document.getElementById('main'):null;
}

for(const type of ['dragover','dragleave','drop'])document.addEventListener(type,event=>{
 const target=importDropTarget(event);
 if(!target)return;
 if(type==='dragover'){event.preventDefault();event.dataTransfer.dropEffect='copy';target.classList.add('local-import-over');return;}
 if(type==='dragleave'){if(!target.contains(event.relatedTarget))target.classList.remove('local-import-over');return;}
 event.preventDefault();target.classList.remove('local-import-over');
 if(document.getElementById('local-import-form'))setImportFiles(event.dataTransfer.files);
 else experienceImport(event.dataTransfer.files);
});
