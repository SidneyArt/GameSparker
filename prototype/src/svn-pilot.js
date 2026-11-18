const svnPilotState={snapshot:null,busy:false,error:''};
const svnPilotLibrary=()=>Boolean(svnPilotAssetId&&currentAssetLibrary().id==='tiny_swords');
const isSvnPilotAsset=asset=>svnPilotLibrary()&&asset?.id===svnPilotAssetId;
const svnPilotDraftVersion=draft=>'V'+draft.version+' 草稿';

function svnPilotFile(record,reference){
 return {ownerId:svnPilotAssetId,name:'regular_07.png',size:record.bytes,width:record.width,height:record.height,
  hash:record.sha256,url:'/svn-pilot/image?'+reference};
}

function applySvnPilotSnapshot(){
 const snapshot=svnPilotState.snapshot;
 const asset=svnPilotLibrary()&&assets.find(item=>item.id===svnPilotAssetId);
 if(!snapshot||!asset)return;
 const previous=new Map((asset.projectVersions||[]).map(version=>[version.file?.url,version]));
 const fileFor=(item,reference)=>{
  const file=svnPilotFile(item,reference);
  return previous.get(file.url)?.file||file;
 };
 const versions=[...snapshot.versions].reverse().map(item=>({
  id:'V'+item.version,status:'已发布',at:'资产库 SVN r'+item.revision,note:item.note,file:fileFor(item,'revision='+item.revision),
 }));
 const published=versions.at(-1),draft=snapshot.draft;
 if(draft){
  const file=fileFor(draft,'draft='+draft.id);
  const earlier=previous.get(file.url);
  versions.push({id:svnPilotDraftVersion(draft),draftId:draft.id,status:earlier?.status||'草稿',
   at:'基于资产库 SVN r'+draft.baseRevision,note:'已保存修改稿',file});
 }
 Object.assign(asset,{projectVersions:versions,version:published.id,status:'已发布',localFile:published.file,
  dim:published.file.width+' × '+published.file.height,size:importSize(published.file.size),
  updatedAt:Date.parse(snapshot.versions[0].time)});
 if(S.selected[0]===assets.indexOf(asset)&&S.preview&&S.previewVersion&&!versions.some(item=>item.id===S.previewVersion)){
  S.previewVersion=asset.version;
  S.compare=false;
 }
}

async function requestSvnPilot(action,payload){
 const options=payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{};
 const response=await fetch('/svn-pilot/'+action,options);
 const result=await response.json().catch(()=>null);
 if(!response.ok||!result)throw Error(result?.error||'无法访问 deployment_host 的 SVN 试点，请刷新状态后重试。');
 return result;
}

async function refreshSvnPilot(){
 if(!svnPilotLibrary()||svnPilotState.busy)return;
 svnPilotState.busy=true;
 svnPilotState.error='';
 try{
  svnPilotState.snapshot=await requestSvnPilot('state');
  applySvnPilotSnapshot();
 }catch(error){svnPilotState.error=error.message;}
 finally{
  svnPilotState.busy=false;
  if(svnPilotLibrary())shell();
 }
}

function openSvnPilotAsset(){
 if(!svnPilotAssetId)return;
 closePop();
 if(!svnPilotLibrary())openAssetLibrary('tiny_swords');
 const index=assets.findIndex(asset=>asset.id===svnPilotAssetId);
 if(index<0)return;
 S.view='library';S.preview=false;S.compare=false;S.returnContext=null;
 S.directoryMode='library';S.scope='全部资源';S.query=assets[index].name;
 S.filters=defaultAssetFilters();S.selected=[index];S.insTab='info';
 S.agentOverlay=false;uiPanels.details=true;uiPanels.navigation=false;
 shell();
 document.querySelector('[data-id="'+svnPilotAssetId+'"]')?.scrollIntoView({block:'nearest'});
 if(!svnPilotState.snapshot)refreshSvnPilot();
}

function svnPilotPanel({delivery=false}={}){
 const {snapshot,busy,error}=svnPilotState;
 const refresh=`<button class="icon-only svn-pilot-refresh" aria-label="刷新 SVN 状态" title="刷新 SVN 状态" onclick="refreshSvnPilot()" ${busy?'disabled':''}>${icon('refresh')}</button>`;
 const header=`<div class="svn-pilot-heading"><strong>${delivery?'Tiny Swords · Godot 工程 SVN':'SVN 试点'}</strong>${refresh}</div>`;
 if(!snapshot)return `<section class="svn-pilot-panel" aria-label="SVN 工作流">${header}<p role="status">${esc(error||'正在读取 SVN 版本…')}</p></section>`;
 const source=snapshot.versions[0],draft=snapshot.draft,godot=snapshot.godot;
 const pending=source.revision!==godot.sourceRevision;
 const adopted=`V${godot.version} · SVN r${godot.revision}`;
 const index=assets.findIndex(asset=>asset.id===svnPilotAssetId),disabled=busy?'disabled':'';
 const draftActions=draft?`<div class="svn-pilot-draft">
  <img src="/svn-pilot/image?draft=${esc(draft.id)}" alt="PNG 草稿预览">
  <div><button class="small-link" onclick="openPreview(${index},{version:'${svnPilotDraftVersion(draft)}'})">${svnPilotDraftVersion(draft)}</button><span class="muted">${draft.width} × ${draft.height} · 基于 r${draft.baseRevision}</span></div>
 </div><div class="svn-pilot-actions"><button class="primary" onclick="openSvnPilotCommitDialog()" ${disabled}>提交资产库</button><button class="outline" onclick="openSvnPilotDraftDialog()" ${disabled}>替换草稿</button><button onclick="teamStartCandidateReview(svnPilotAssetId,'${svnPilotDraftVersion(draft)}')" ${disabled}>发起评审（可选）</button></div>`:
  `<button class="outline" onclick="openSvnPilotDraftDialog()" ${disabled}>${icon('upload')}保存 PNG 草稿</button>`;
 return `<section class="svn-pilot-panel" aria-label="SVN 工作流">${header}
  <div class="info-row"><span>资产库已提交</span><strong>V${source.version} · SVN r${source.revision}</strong></div>
  ${delivery?'':draftActions}
  <div class="svn-pilot-target"><div class="info-row"><span>Godot 当前采用</span><strong>${adopted}</strong></div>
   <div class="asset-source-path">${esc(snapshot.targetPath)}</div>
   ${pending?`<button class="primary" onclick="openSvnPilotSyncDialog()" ${disabled}>同步到 Godot</button>`:
    '<span class="badge ok">已同步</span>'}
  </div>
  ${error?`<p role="alert" class="team-form-error">${esc(error)}</p>`:''}
 </section>`;
}

function svnPilotDeliveryView(){
 return toolbar('交付', '<button class="outline" onclick="openSvnPilotAsset()">在资产库中查看</button>')+
  '<div class="workspace-body linked-content">'+svnPilotPanel({delivery:true})+'</div>';
}

function svnPilotMappingView(){
 const snapshot=svnPilotState.snapshot;
 return toolbar('Tiny Swords · Godot','<button class="outline" onclick="openProjectDelivery()">查看同步状态</button>')+
  `<div class="workspace-body linked-content">${snapshot?`<div class="linked-map">
   <div class="linked-map-copy"><strong>${esc(snapshot.targetPath)}</strong><span>${esc(snapshot.sourcePath)}</span></div>
   <button class="outline" onclick="openSvnPilotAsset()">打开源素材</button></div>`:svnPilotPanel({delivery:true})}</div>`;
}

function svnPilotDialog(title,fields,label,handler){
 const form=`<form id="svn-pilot-form" class="svn-pilot-form" onsubmit="event.preventDefault();${handler}(this)">
  ${fields}<p role="alert" class="team-form-error"></p>
 </form>`;
 openExperienceDialog(title,form,`<button type="submit" form="svn-pilot-form" class="primary">${label}</button>`);
}

function openSvnPilotDraftDialog(){
 if(!svnPilotState.snapshot||svnPilotState.busy)return;
 svnPilotDialog('保存 PNG 草稿',
  '<label class="team-field">修改后的 PNG<input name="png" type="file" accept="image/png,.png" required></label><p class="layout-note">最多 8 MiB。确认提交前，资产库和 Godot 继续使用已入库版本。</p>',
  '保存草稿','submitSvnPilotDraft');
}

function openSvnPilotCommitDialog(){
 const draft=svnPilotState.snapshot?.draft;
 if(!draft||svnPilotState.busy)return;
 svnPilotDialog('确认提交资产库',
  `<input type="hidden" name="draft" value="${esc(draft.id)}">
  <div class="svn-pilot-draft"><img alt="待提交 PNG" src="/svn-pilot/image?draft=${esc(draft.id)}"><div><strong>Regular_07 · V${draft.version}</strong><span>资产库基线 SVN r${draft.baseRevision} · ${draft.width} × ${draft.height}</span></div></div>
  <label class="team-field">提交说明<textarea name="note" required maxlength="200"></textarea></label>`,
  '确认提交资产库','submitSvnPilotCommit');
}

function openSvnPilotSyncDialog(){
 const snapshot=svnPilotState.snapshot;
 if(!snapshot||svnPilotState.busy||snapshot.versions[0].revision===snapshot.godot.sourceRevision)return;
 const current=snapshot.versions[0];
 svnPilotDialog('同步到 Godot',
  `<input type="hidden" name="revision" value="${current.revision}">
  <p>将资产库 V${current.version}（SVN r${current.revision}）同步到 Tiny Swords Godot 的主干。导入验证通过后提交工程 SVN。</p>
  <div class="asset-source-path">${esc(snapshot.targetPath)}</div>`,
  '确认同步并提交 Godot SVN','submitSvnPilotSync');
}

function svnPilotFileData(file){
 if(!file||!file.size||file.size>8*1024*1024)return Promise.reject(Error('请选择不超过 8 MiB 的 PNG。'));
 return new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.onerror=()=>reject(Error('无法读取 PNG，请重新选择文件。'));
  reader.readAsDataURL(file);
 });
}

async function saveSvnPilotFile(file){
 if(!svnPilotState.snapshot)throw Error('请先刷新 SVN 状态。');
 const {versions,draft}=svnPilotState.snapshot;
 return requestSvnPilot('draft',{baseRevision:versions[0].revision,previousDraft:draft?.id||null,png:await svnPilotFileData(file)});
}

async function finishSvnPilotAction(form,work,message){
 if(svnPilotState.busy)return;
 const button=document.querySelector('button[form="svn-pilot-form"]');
 svnPilotState.busy=true;svnPilotState.error='';
 button.disabled=true;
 const text=button.textContent;
 button.textContent='正在处理…';
 try{
  const snapshot=await work();
  svnPilotState.snapshot=snapshot;
  applySvnPilotSnapshot();
  if(form.isConnected)closeDialog();
  toast(message(snapshot));
 }catch(error){
  if(form.isConnected)form.querySelector('[role="alert"]').textContent=error.message;
  else svnPilotState.error=error.message;
 }finally{
  svnPilotState.busy=false;
  button.disabled=false;button.textContent=text;
  if(svnPilotLibrary())shell();
 }
}

function submitSvnPilotDraft(form){
 return finishSvnPilotAction(form,()=>saveSvnPilotFile(form.elements.png.files[0]),()=> 'PNG 草稿已保存');
}

function submitSvnPilotCommit(form){
 const data=new FormData(form);
 return finishSvnPilotAction(form,()=>requestSvnPilot('commit',{draftId:data.get('draft'),note:data.get('note')}),
  snapshot=>'已提交资产库 SVN r'+snapshot.versions[0].revision);
}

function submitSvnPilotSync(form){
 const sourceRevision=Number(form.elements.revision.value);
 return finishSvnPilotAction(form,()=>requestSvnPilot('sync',{sourceRevision}),
  snapshot=>'已同步并提交 Godot SVN r'+snapshot.godot.revision);
}
