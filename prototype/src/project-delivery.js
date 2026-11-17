const engineDeliveryProfiles = {
 godot: {
  name:'Godot', root:'res://', managedRoot:'res://GameSparker', formats:['PNG','GLB'],
  importHint:'由 Godot 导入纹理或场景，提交源文件与适用的导入配置，排除 .godot 缓存。',
 },
 unity: {
  name:'Unity', root:'Assets/', managedRoot:'Assets/GameSparker', formats:['PNG','FBX'],
  importHint:'由 Unity 导入为 Sprite、纹理或模型，提交资源和对应 .meta，保留已有 GUID。',
 },
 unreal: {
  name:'Unreal Engine', root:'Content/', managedRoot:'Content/GameSparker', formats:['PNG','FBX'],
  importHint:'在 Unreal Editor 中导入并保存资产包，提交生成的 .uasset 及其依赖。',
 },
};

function linkedProjectState() {
 if(!S.linkedProjects){
  S.linkedProjects={
   engine:'godot', mapping:null, selection:[], checked:null, records:[], tab:'plan',
   projects:Object.keys(engineDeliveryProfiles).map(engine=>{
    const profile=engineDeliveryProfiles[engine];
    return {
     engine, name:(currentAssetLibrary().id==='sylva'?'Sylva':currentAssetLibrary().title)+' · '+profile.name,
     repositoryPath:'trunk/'+engine,
     mappings:[
      {id:'ui',source:DIRECTORY_ROOT+'/source/ui',target:profile.managedRoot+'/ui'},
      {id:'characters',source:DIRECTORY_ROOT+'/source/characters',target:profile.managedRoot+'/characters'},
      {id:'tilemaps',source:DIRECTORY_ROOT+'/source/tilemaps',target:profile.managedRoot+'/tilemaps'},
      ...(currentAssetLibrary().id!=='sylva'?[{id:'environments',source:DIRECTORY_ROOT+'/source/environments',target:profile.managedRoot+'/environments'}]:[]),
     ],
    };
   }),
  };
 }
 return S.linkedProjects;
}

function linkedProject() {
 const state=linkedProjectState();
 return state.projects.find(project=>project.engine===state.engine);
}

function linkedProjectOptions() {
 const state=linkedProjectState();
 return state.projects.map(project=>`<option value="${project.engine}" ${project.engine===state.engine?'selected':''}>${esc(project.name)}</option>`).join('');
}

function selectLinkedProject(engine) {
 const state=linkedProjectState();
 if(!state.projects.some(project=>project.engine===engine)||state.engine===engine)return;
 Object.assign(state,{engine,mapping:null,selection:[],checked:null,tab:'plan',approval:null});
 shell();
}

function switchDirectoryMode(mode) {
 if(!['library','linked'].includes(mode))return;
 S.directoryMode=mode;
 if(S.view!=='library')setView('library');
 else {
  if(mode==='linked')uiPanels.details=false;
  shell();
 }
 document.getElementById('directory-mode-title')?.focus({preventScroll:true});
}

function directoryModeControl() {
 const linked=S.directoryMode==='linked';
 return `<div class="directory-mode">
  <button class="icon-only" aria-label="切换到资产库目录" title="资产库目录" ${linked?'':'disabled'} onclick="switchDirectoryMode('library')">‹</button>
  <strong id="directory-mode-title" tabindex="-1" onkeydown="if(event.key==='ArrowLeft')switchDirectoryMode('library');if(event.key==='ArrowRight')switchDirectoryMode('linked')">${linked?'已链接项目目录':'资产库目录'}</strong>
  <button class="icon-only" aria-label="切换到已链接项目目录" title="已链接项目目录" ${linked?'disabled':''} onclick="switchDirectoryMode('linked')">›</button>
 </div>`;
}

function linkedDirectoryContent() {
 const project=linkedProject(),state=linkedProjectState();
 return `<label class="linked-project-picker">链接项目<select aria-label="链接项目" onchange="selectLinkedProject(this.value)">${linkedProjectOptions()}</select></label>
 <div class="linked-directory-tree">${project.mappings.map(mapping=>`<button class="linked-directory-row ${state.mapping===mapping.id?'active':''}" data-id="${esc(mapping.id)}" aria-pressed="${state.mapping===mapping.id}" title="${esc(mapping.target)}" onclick="selectProjectMapping(this.dataset.id)">
  ${icon('folder')}<span>${esc(mapping.target.split('/').at(-1))}</span>${icon('link')}
 </button>`).join('')}</div>
 <button class="linked-add small-link" onclick="projectMappingDialog()">${icon('plus')}添加目录映射</button>`;
}

function selectProjectMapping(id) {
 const state=linkedProjectState();
 state.mapping=state.mapping===id?null:id;
 uiPanels.navigation=false;
 shell();
}

function linkedDirectoryOverview() {
 const project=linkedProject(),state=linkedProjectState(),profile=engineDeliveryProfiles[project.engine];
 const mappings=project.mappings.filter(mapping=>!state.mapping||state.mapping===mapping.id);
 return toolbar(esc(project.name),'<button onclick="openProjectDelivery()">'+icon('upload')+'准备交付</button>')+
 `<div class="workspace-body linked-content">
 <div class="linked-summary"><strong>目录映射</strong><span class="muted">SVN 示例 · ${esc(project.repositoryPath)}</span></div>
 <div class="linked-map-list">${mappings.map(mapping=>`<article class="linked-map">
  <div class="linked-map-copy"><strong>${esc(mapping.target)}</strong><span>${esc(mapping.source)}</span></div>
  <span class="tiny muted">${directoryCount(mapping.source)} 项库内素材</span>
  <button class="outline" data-source="${esc(mapping.source)}" onclick="S.directoryMode='library';directorySetScope(this.dataset.source)">打开源目录</button>
  <button class="icon-only" aria-label="编辑 ${esc(mapping.target)} 的映射" data-id="${esc(mapping.id)}" onclick="projectMappingDialog(this.dataset.id)">${icon('settings')}</button>
 </article>`).join('')}</div>
 <p class="linked-engine-note">${esc(profile.importHint)}</p>
 </div>`;
}

function projectMappingDialog(id) {
 const project=linkedProject(),mapping=project.mappings.find(item=>item.id===id),profile=engineDeliveryProfiles[project.engine];
 const options=directoryTree().filter(path=>path!==DIRECTORY_ROOT&&path!==DIRECTORY_ROOT+'/exports'&&!path.startsWith(DIRECTORY_ROOT+'/exports/'));
 openExperienceDialog(mapping?'编辑目录映射':'添加目录映射',`
  <div class="project-map-fields">
   <label>资产库目录<select id="mapping-source" aria-label="资产库目录">${options.map(path=>`<option ${(mapping?.source||S.scope)===path?'selected':''}>${esc(path)}</option>`).join('')}</select></label>
   <label>引擎目标目录<input id="mapping-target" value="${esc(mapping?.target||profile.managedRoot+'/')}" spellcheck="false"></label>
   <p class="form-error" id="mapping-error" role="alert"></p>
  </div>`,`<button class="primary" data-id="${esc(id||'')}" onclick="saveProjectMapping(this.dataset.id)">保存映射</button>`);
}

function saveProjectMapping(id) {
 if(!allowProjectWrite())return;
 const project=linkedProject(),profile=engineDeliveryProfiles[project.engine],error=document.getElementById('mapping-error');
 const source=document.getElementById('mapping-source').value;
 const target=document.getElementById('mapping-target').value.trim().replace(/\/+$/,'');
 const relative=target.slice(profile.root.length);
 if(!target.startsWith(profile.root)||!relative.split('/').every(part=>/^[a-z0-9][a-z0-9_-]*$/i.test(part))){
  error.textContent='目标目录须以 '+profile.root+' 开头，各级使用字母、数字、下划线或连字符。';return;
 }
 if(!directoryTree().includes(source)||source===DIRECTORY_ROOT||source===DIRECTORY_ROOT+'/exports'||source.startsWith(DIRECTORY_ROOT+'/exports/')){
  error.textContent='请选择可映射的资产库目录。';return;
 }
 if(project.mappings.some(mapping=>mapping.id!==id&&(mapping.source===source||mapping.target.toLowerCase()===target.toLowerCase()))){
  error.textContent='该来源或目标已存在映射，请编辑现有映射。';return;
 }
 const mapping=project.mappings.find(item=>item.id===id);
 if(mapping)Object.assign(mapping,{source,target});
 else project.mappings.push({id:prototypeUuid(),source,target});
 linkedProjectState().checked=null;
 closeDialog();shell();
}

function approvedDeliveryVersions() {
 return teamItems().filter(row=>row.status==='已通过').map(row=>{
  const asset=assets[row.index];
  return {key:row.review.key,index:row.index,asset,version:row.version,source:assetDirectoryPath(asset)};
 });
}

function deliveryRows() {
 const project=linkedProject(),profile=engineDeliveryProfiles[project.engine];
 return approvedDeliveryVersions().map(row=>{
  const mapping=project.mappings.filter(item=>directoryContains(item.source,row.asset)).sort((a,b)=>b.source.length-a.source.length)[0];
  const format=row.asset.format.toUpperCase();
  const filename=row.asset.id.toLowerCase().replaceAll('-','_')+'.'+(project.engine==='unreal'?'uasset':format.toLowerCase());
  const subfolder=mapping?row.source.slice(mapping.source.length):'';
  const target=mapping?mapping.target+subfolder+'/'+filename:'';
  const issue=!profile.formats.includes(format)?'需要 '+profile.formats.join(' 或 ')+' 交付版本':!mapping?'缺少目录映射':'';
  return {...row,mapping,format,target,issue};
 });
}

function openProjectDelivery(index,version) {
 const state=linkedProjectState();
 state.tab='plan';
 state.approval=null;
 if(index!==undefined){
  const key=teamKey(index,version);
  const row=deliveryRows().find(row=>row.key===key);
  if(!row)return;
  const record=state.records.find(record=>record.engine===state.engine&&record.assets.some(file=>file.reviewKey===key));
  state.tab=record?'records':'plan';
  state.selection=record||row.issue?[]:[key];
  state.checked=null;
 }
 S.agentOverlay=false;
 setView('delivery');
}

function submitApprovedVersion(key) {
 const state=linkedProjectState(),row=deliveryRows().find(item=>item.key===key);
 state.selection=[];
 state.checked=null;
 const record=row&&!row.issue?saveDeliveryPlan(linkedProject(),[row]):null;
 state.approval={key,recordId:record?.id};
 state.tab=record?'records':'plan';
 S.agentOverlay=false;
 setView('delivery');
 document.querySelector('.linked-content').scrollTop=0;
}

function toggleDeliveryVersion(key,selected) {
 const state=linkedProjectState();
 const row=deliveryRows().find(item=>item.key===key);
 if(!row||row.issue)return;
 const otherVersions=new Set(deliveryRows().filter(item=>item.asset.id===row.asset.id).map(item=>item.key));
 state.selection=state.selection.filter(item=>!otherVersions.has(item));
 if(selected)state.selection.push(key);
 state.checked=null;
 shell();
}

function deliverySelection() {
 const state=linkedProjectState(),rows=deliveryRows().filter(row=>state.selection.includes(row.key));
 const targets=rows.map(row=>row.target.toLowerCase());
 const issue=rows.length!==state.selection.length?'所选版本已失去评审资格。':
  rows.find(row=>row.issue)?.issue||(new Set(targets).size!==targets.length?'多个资源指向同一目标文件。':'');
 return {rows,issue};
}

function deliveryFiles(rows) {
 return rows.map(row=>({
  assetId:row.asset.id,version:row.version,reviewKey:row.key,format:row.format,
  sourceDirectory:row.source,target:row.target,mappingId:row.mapping.id,
 }));
}

function checkProjectDelivery() {
 const state=linkedProjectState(),{rows,issue}=deliverySelection();
 if(!rows.length||issue){state.checked=null;toast(issue||'请先选择交付版本');return;}
 state.checked=JSON.stringify(deliveryFiles(rows));
 shell();
}

function saveProjectDelivery() {
 if(!allowProjectWrite())return;
 const state=linkedProjectState(),project=linkedProject(),{rows,issue}=deliverySelection();
 if(!state.checked||issue||!rows.length||JSON.stringify(deliveryFiles(rows))!==state.checked){
  state.checked=null;shell();toast('素材或映射有变动，请重新检查');return;
 }
 saveDeliveryPlan(project,rows);
 state.selection=[];state.checked=null;state.tab='records';shell();
}

function saveDeliveryPlan(project,rows) {
 const state=linkedProjectState(),files=deliveryFiles(rows),signature=JSON.stringify(files);
 const existing=state.records.find(record=>record.engine===project.engine&&record.repositoryPath===project.repositoryPath&&JSON.stringify(record.assets)===signature);
 if(existing)return existing;
 const record={
  id:'SVN-PLAN-'+String(state.records.length+1).padStart(3,'0'),
  engine:project.engine, project:project.name, repositoryPath:project.repositoryPath,
  assets:files, createdAt:new Date().toISOString(), status:'待执行', svnRevision:null,
 };
 state.records.unshift(record);
 return record;
}

async function downloadProjectDelivery(id) {
 const record=linkedProjectState().records.find(item=>item.id===id);
 if(!record)return;
 const manifest={schema:'gamesparker.svn.delivery-plan.v1',...record,prototype:true,containsSourceFiles:false,execution:'not-executed'};
 manifest.manifestSha256=await recordHash(manifest);
 downloadText('GameSparker-'+record.id+'.json',JSON.stringify(manifest,null,2),'application/json');
}

function viewProjectDelivery(id) {
 const record=linkedProjectState().records.find(item=>item.id===id);
 if(!record)return;
 openExperienceDialog(record.id,`<p>${esc(record.project)} · ${esc(record.repositoryPath)} · 待执行</p>
 <div class="linked-map-list">${record.assets.map(asset=>`<div class="linked-map-copy linked-map"><strong>${esc(asset.target)}</strong><span>${esc(asset.assetId)} · ${esc(asset.version)}</span></div>`).join('')}</div>`,
 `<button class="primary" data-id="${record.id}" onclick="downloadProjectDelivery(this.dataset.id)">下载方案 JSON</button>`);
}

function projectDelivery() {
 const state=linkedProjectState(),project=linkedProject(),profile=engineDeliveryProfiles[project.engine];
 const rows=deliveryRows(),picked=deliverySelection(),ready=state.checked&&!picked.issue;
 const primary=ready?'<button class="primary" onclick="saveProjectDelivery()">保存 SVN 提交方案</button>':
  `<button class="primary" ${state.selection.length?'':'disabled'} onclick="checkProjectDelivery()">检查交付</button>`;
 const header=toolbar('交付',state.tab==='plan'?primary:'');
 const tabs=`<div class="project-delivery-bar">
  <button class="${state.tab==='plan'?'active':''}" onclick="linkedProjectState().tab='plan';shell()">待交付</button>
  <button class="${state.tab==='records'?'active':''}" onclick="linkedProjectState().tab='records';shell()">提交方案</button>
  <span class="spacer"></span><select aria-label="交付目标项目" onchange="selectLinkedProject(this.value)">${linkedProjectOptions()}</select>
 </div>`;
 const records=state.records.filter(record=>record.engine===project.engine);
 const approved=rows.find(row=>row.key===state.approval?.key);
 const recordId=state.approval?.recordId;
 const outcome=approved&&(recordId||approved.issue)?`<p class="${recordId?'delivery-pass':'delivery-issue'}" role="status">
  ${esc(approved.asset.name)} ${esc(approved.version)} 已通过评审。${recordId?`已生成 ${esc(recordId)}，等待执行 SVN 提交。`:`暂无法交付：${esc(approved.issue)}。`}
 </p>`:'';
 const content=state.tab==='records'?projectDeliveryRecords(records):projectDeliveryTable(rows,state.selection);
 return header+tabs+`<div class="workspace-body linked-content">
  <div class="linked-summary"><strong>${esc(profile.name)} · SVN 示例</strong><span class="muted">${esc(project.repositoryPath)}</span></div>
  <p class="linked-engine-note">${esc(profile.importHint)}</p>
  ${outcome}
  ${ready&&state.tab==='plan'?'<p class="delivery-pass" role="status">评审状态、格式和映射路径检查通过，可以保存提交方案。</p>':''}
  ${content}
  <div class="delivery-secondary"><button class="small-link" onclick="showLinkedProjectDirectory()">${icon('link')}管理目录映射</button>
 ${project.engine==='godot'?'<button class="small-link" aria-label="Godot 桥接" onclick="setView(\'godot\')">Godot 导入示例</button>':''}
   <button class="small-link" onclick="packageDialog()">跨实例交付清单</button>
  </div>
 </div>`;
}

function projectDeliveryTable(rows,selected) {
 if(!rows.length)return '<div class="empty"><h3>暂无通过评审的版本</h3><button class="outline" onclick="setView(\'team\')">前往评审</button></div>';
 return `<div class="delivery-list">${rows.map(row=>`<article class="delivery-row">
  <label class="delivery-version">
   <input type="checkbox" aria-label="选择交付 ${esc(row.asset.name)} ${esc(row.version)}" ${selected.includes(row.key)?'checked':''} ${row.issue?'disabled':''} data-key="${esc(row.key)}" onchange="toggleDeliveryVersion(this.dataset.key,this.checked)">
   <span><strong>${esc(row.asset.name)}</strong><small>${esc(row.version)} · ${esc(row.format)}</small></span>
  </label>
  <span class="delivery-destination ${row.issue?'muted':''}" title="${esc(row.target)}">${esc(row.issue||row.target)}</span>
 </article>`).join('')}</div>`;
}

function projectDeliveryRecords(records) {
 if(!records.length)return '<div class="empty"><h3>暂无提交方案</h3><p>检查待交付版本后即可保存方案。</p></div>';
 return `<div class="delivery-list">${records.map(record=>`<article class="delivery-row">
  <div><strong>${record.id}</strong><div class="tiny muted">${record.assets.length} 个固定版本 · 待执行</div></div>
  <span class="spacer"></span>
  <button data-id="${record.id}" onclick="viewProjectDelivery(this.dataset.id)">查看方案</button>
  <button class="outline" data-id="${record.id}" onclick="downloadProjectDelivery(this.dataset.id)">下载方案 JSON</button>
 </article>`).join('')}</div>`;
}

function showLinkedProjectDirectory() {
 S.directoryMode='linked';linkedProjectState().mapping=null;setView('library');
}
