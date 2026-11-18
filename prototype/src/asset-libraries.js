const assetLibraries=new Map([
 ['sylva',{id:'sylva',title:'Sylva / GameProject',detail:'原示例工程'}],
 ['tiny_swords',{id:'tiny_swords',title:'Tiny Swords',detail:'测试工程',catalog:prototypeFixture}],
]);
const sylvaReviews=teamRows,sylvaBindings=bindings;
let currentLibraryId='sylva';

function currentAssetLibrary(){return assetLibraries.get(currentLibraryId);}

function projectSwitchButton(){
 const projectName=esc(currentAssetLibrary().title);
 return `<button id="project-switch" class="project-switch" type="button" data-library-switch
  aria-label="切换资产库，当前 ${projectName}" aria-expanded="false" title="切换项目 · ${projectName}"
  onclick="librarySwitchMenu(this)">${icon('folder')}<span class="project-name">${projectName}</span>
  <span class="project-switch-chevron">${icon('down')}</span></button>`;
}

function librarySwitchMenu(anchor){
 if(S.pop?.mode==='asset-libraries'){closePop();return;}
 const list=[...assetLibraries.values()].map(library=>{
  const selected=library.id===currentLibraryId;
  const detail=library.id==='tiny_swords'&&!library.catalog?'需选择本机工程文件夹':library.detail;
  return `<button class="option library-switch-option" data-library="${library.id}" aria-current="${selected?'true':'false'}" onclick="openAssetLibrary(this.dataset.library)">
   ${icon('folder')}<span><strong>${esc(library.title)}</strong><small>${esc(detail)}</small></span>
   ${selected?icon('check'):''}</button>`;
 }).join('');
 S.pop={mode:'asset-libraries',anchor};
 anchor.setAttribute('aria-expanded','true');
 mountPop(anchor,`<div class="popover-head">切换项目<button class="icon-only" aria-label="关闭资产库切换" onclick="closePop()">×</button></div>
  <div class="library-switch-list">${list}${svnPilotAssetId?'<button class="option library-switch-option" onclick="openSvnPilotAsset()">'+icon('folder')+'<span><strong>Tiny Swords · SVN 试点</strong><small>Regular_07.png</small></span></button>':''}</div>
  <button class="option library-switch-create" onclick="newAssetLibraryDialog()">${icon('plus')}新建资产库</button>`,260);
}

function snapshotAssetLibrary(){
 const body=document.querySelector('.workspace-body');
 const directory=document.querySelector('.navigator .nav-scroll');
 const messages=document.querySelector('#agent-panel .agent-messages');
 if(messages?.getClientRects().length&&S.agentWorkspace)S.agentWorkspace.scrollTop=messages.scrollTop;
 return {assets,tags:tagGroups,state:{...S,pop:null},panels:{...uiPanels},
  scroll:body?.scrollTop||0,directoryScroll:directory?.scrollTop||0};
}

function libraryInitialSnapshot(library){
 const catalog=library.catalog;
 const files=(catalog?.assets||[]).map(asset=>({
  ...mk(asset.id,asset.name,asset.kind,asset.type,asset.format,asset.version,asset.status,asset.tags,asset.dim),
  ...structuredClone(asset),colors:[],color:'',
  ...(library.id==='tiny_swords'&&asset.format!=='MD'?{sourceUrl:'https://pixelfrog-assets.itch.io/tiny-swords'}:{}),
 }));
 const state=structuredClone(workspaceSeed.state);
 Object.assign(state,{view:'library',selected:files.length?[0]:[],target:'local'});
 return {assets:files,tags:structuredClone(catalog?.tags||{'用途':[]}),state,
  panels:{details:files.length>0&&innerWidth>760,hidden:false,navigation:false},scroll:0,directoryScroll:0};
}

function openAssetLibrary(id){
 const library=assetLibraries.get(id);
 if(!library)return;
 closePop();
 if(id===currentLibraryId)return;
 if(id==='tiny_swords'&&!library.catalog){tinySwordsFolderDialog();return;}
 closeDialog();
 currentAssetLibrary().snapshot=snapshotAssetLibrary();
 const next=library.snapshot||libraryInitialSnapshot(library);
 currentLibraryId=id;
 assets=next.assets;
 tagGroups=next.tags;
 teamRows=id==='sylva'?sylvaReviews:library.catalog?.reviews||[];
 bindings=id==='sylva'?sylvaBindings:library.catalog?.bindings||[];
 const {agentCollapsed,agentOverlay}=S;
 for(const key of Object.keys(S))delete S[key];
 Object.assign(S,next.state,{agentCollapsed,agentOverlay,detailDockInitialized:true});
 Object.assign(uiPanels,next.panels);
 applySvnPilotSnapshot();
 shell(next);
 if(svnPilotLibrary())refreshSvnPilot();
 const toggle=document.querySelector('[data-library-switch]');
 if(toggle?.getClientRects().length)toggle.focus({preventScroll:true});
}

function newAssetLibraryDialog(){
 closePop();
 openExperienceDialog('新建资产库',`<form id="new-library-form" onsubmit="event.preventDefault();createAssetLibrary(this)">
  <label class="team-field">资产库名称<input name="title" placeholder="例如 城镇原型" autocomplete="off" maxlength="60" required></label>
  <p class="layout-note">创建空资产库，可独立导入、筛选素材和制作草稿。当前页面会话保存资产库。</p>
  <p class="team-form-error" role="alert"></p>
 </form>`,`<button class="outline" onclick="closeDialog()">取消</button><button class="primary" type="submit" form="new-library-form">创建资产库</button>`);
}

function createAssetLibrary(form){
 const title=form.elements.title.value.trim();
 const error=form.querySelector('[role="alert"]');
 if(!title){error.textContent='请输入资产库名称。';return;}
 const key=title.toLocaleLowerCase();
 if([...assetLibraries.values()].some(library=>library.title.toLocaleLowerCase()===key)){
  error.textContent='这个名称已被使用。';return;
 }
 const id='library_'+prototypeUuid();
 assetLibraries.set(id,{id,title,detail:'本机资产库'});
 openAssetLibrary(id);
}

function tinySwordsFolderDialog(){
 openExperienceDialog('载入 Tiny Swords 测试工程',`<p>请选择本机生成的 <strong>tiny-swords</strong> 文件夹，其中应包含 catalog.json 和 game_project。</p>
  <p class="layout-note">文件在当前浏览器读取。载入后可直接在当前页面切换资产库。</p>
  <input type="file" webkitdirectory aria-label="选择 Tiny Swords 工程文件夹" onchange="loadTinySwordsFolder(this)">
  <p class="team-form-error" role="alert"></p>`,`<button class="outline" onclick="closeDialog()">取消</button>`);
}

function validateTinySwordsCatalog(catalog,byPath){
 const formats=['PNG','ASEPRITE','MD'];
 const statuses=['草稿','待评审','已通过'];
 const kinds=['doc','hero','map','tile','ui'];
 const labels=value=>Array.isArray(value)&&value.every(label=>typeof label==='string');
 if(catalog?.shortName!=='Tiny Swords'||!Array.isArray(catalog.assets)||!catalog.assets.length||
    !Array.isArray(catalog.reviews)||!Array.isArray(catalog.bindings)||
    !Object.values(catalog.tags||{}).every(labels))throw Error('该文件夹中的工程清单格式不正确。');
 const ids=new Set();
 for(const asset of catalog.assets){
  const file=asset?.localFile,path=file?.url;
  if(!/^game_project\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.(png|aseprite|md)$/.test(path)||!byPath.has(path))
   throw Error('工程文件缺失：'+(path||'未知路径'));
  if(file.size!==byPath.get(path).size)throw Error('文件与清单记录不一致：'+path);
  if(file.previewUrl&&!byPath.has(file.previewUrl))throw Error('预览文件缺失：'+file.previewUrl);
  const dimensions=[file.width,file.height,file.previewWidth??0,file.previewHeight??0];
  if(!/^TS-[A-F0-9]{12}$/.test(asset.id)||ids.has(asset.id)||file.ownerId!==asset.id||
     !path.endsWith('/'+file.name)||asset.folder!==path.slice(0,path.lastIndexOf('/'))||
     !formats.includes(asset.format)||!statuses.includes(asset.status)||!typeNames.includes(asset.type)||
     !kinds.includes(asset.kind)||asset.version!=='V1'||!labels(asset.tags)||
     !dimensions.every(value=>Number.isSafeInteger(value)&&value>=0)||
     typeof asset.name!=='string'||typeof asset.description!=='string')
   throw Error('资源记录格式不正确：'+path);
  ids.add(asset.id);
  asset.dim=file.width&&file.height?`${file.width} × ${file.height}`:'Markdown';
  asset.size=importSize(file.size);
  asset.author=asset.format==='MD'?'GameSparker':'Pixel Frog';
  asset.projectVersions=[{id:'V1',status:asset.status,at:'测试基线',note:'首次入库'}];
 }
 catalog.reviews=catalog.reviews.map(row=>{
  const index=row[7],asset=catalog.assets[index];
  if(!Number.isInteger(index)||!asset)throw Error('评审记录指向不存在的素材。');
  return [asset.name,asset.type,'V1',asset.status,'林青','清单齐全','—',index];
 });
 catalog.bindings=catalog.bindings.map(row=>{
  const index=row[5],asset=catalog.assets[index];
  if(!Number.isInteger(index)||asset?.format!=='PNG')throw Error('桥接记录指向不存在的 PNG。');
  return [asset.name,asset.id,'V1','V1',asset.localFile.name,index];
 });
}

async function loadTinySwordsFolder(input){
 const byPath=new Map([...input.files].map(file=>[file.webkitRelativePath.split('/').slice(1).join('/'),file]));
 if(!byPath.size)return;
 const dialog=input.closest('[role="dialog"]'),error=dialog.querySelector('[role="alert"]');
 error.textContent='';
 input.disabled=true;
 const urls=new Map();
 try{
  const manifest=byPath.get('catalog.json');
  if(!manifest)throw Error('没找到 catalog.json，请选择 Tiny Swords 工程的根文件夹。');
  const catalog=JSON.parse(await manifest.text());
  if(!dialog.isConnected)return;
  validateTinySwordsCatalog(catalog,byPath);
  const urlFor=path=>{
   if(!urls.has(path))urls.set(path,URL.createObjectURL(byPath.get(path)));
   return urls.get(path);
  };
  for(const {localFile} of catalog.assets){
   localFile.url=urlFor(localFile.url);
   if(localFile.previewUrl)localFile.previewUrl=urlFor(localFile.previewUrl);
  }
  assetLibraries.get('tiny_swords').catalog=catalog;
  openAssetLibrary('tiny_swords');
 }catch(problem){
  for(const url of urls.values())URL.revokeObjectURL(url);
  if(dialog.isConnected){error.textContent=problem.message;input.value='';input.disabled=false;}
 }
}
