const assetPalettes={"hero":[["#233e35","绿色"],["#52745a","绿色"],["#ad9860","金色"],["#b3c8b2","绿色"],["#2e363d","灰色"]],"tile":[["#1d342c","绿色"],["#6a8857","绿色"],["#b5a377","金色"],["#89714e","棕色"],["#83955c","绿色"]],"helmet":[["#26363d","灰色"],["#7f927f","绿色"],["#a7b4a0","灰色"],["#d4c899","金色"],["#abd5b8","绿色"]],"ui":[["#262c37","蓝色"],["#3c4653","灰色"],["#2e4d3e","绿色"],["#8cb398","绿色"],["#bcd2a0","绿色"]],"icons":[["#263d3b","绿色"],["#c7c49a","金色"],["#94b59c","绿色"],["#6a805f","绿色"],["#3f5950","绿色"]],"doc":[["#253334","灰色"],["#b2baa5","米色"],["#889b82","绿色"],["#647a63","绿色"],["#526e5a","绿色"]],"map":[["#22392d","绿色"],["#4d7251","绿色"],["#91a277","绿色"],["#8d9871","米色"],["#c0bd8b","金色"]],"box":[["#312e28","棕色"],["#9a9e73","金色"],["#53634c","绿色"],["#7d8d62","绿色"],["#a1ad7d","绿色"]]};
const assetColors={"hero":["绿色","金色","灰色"],"tile":["绿色","金色","棕色"],"helmet":["灰色","绿色","金色"],"ui":["蓝色","灰色","绿色"],"icons":["绿色","金色"],"doc":["灰色","米色","绿色"],"map":["绿色","米色","金色"],"box":["棕色","金色","绿色"]};
Object.assign(paths,{tag:'M3 3h8l10 10-8 8L3 11z M7 7h.01',star:'m12 2 3 6.5 7 1-5 5 1 7-6-3.5L6 22l1-7-5-5 7-1z',bookmark:'M6 3h12v19l-6-4-6 4z',list:'M8 5h13 M8 12h13 M8 19h13 M3 5h.1 M3 12h.1 M3 19h.1',close:'M5 5l14 14 M19 5 5 19',rotate:'M20 7a9 9 0 1 0 1 7 M20 2v6h-6',rect:'M3 4h18v16H3z',point:'M12 20s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z M9 8a3 3 0 1 0 6 0 3 3 0 0 0-6 0',color:'M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 1-4c-1-1 0-3 2-3h1a4 4 0 0 0 3-4c0-4-5-7-9-7 M7 8h.01 M12 6h.01 M17 8h.01 M6 13h.01',expand:'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6'});
const esc=t=>String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function prototypeUuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // The private HTTP preview still provides getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
const mk=(id,name,kind,type,format,version,status,tags,dim='2048 × 2048',rating=0,mark=false)=>({id,name,kind,type,format,version,status,tags,dim,rating,mark,description:'',author:'夏禾',color:(assetColors[kind]||assetColors.box)[0],colors:(assetColors[kind]||assetColors.box),folder:'角色与世界观',size:'24.6 MB'});
let assets=[
mk('AST-0241','璃光 · 守林者','hero','2D 角色原画','PSD','V4','已发布',['角色','自然机械','森林阵营'],'2048 × 2048',4,true),
mk('AST-0206','角色信息面板','ui','UI 资源','PSD','V3','待评审',['角色','界面','森林阵营'],'1920 × 1080',4),
mk('AST-0242','守林者 · 面甲','helmet','3D 角色资源','GLB','V2','已发布',['角色','自然机械'],'18,240 tris',5,true),
mk('AST-0188','苔原地形 · Tileset','tile','Tilemap','PNG','V3','已发布',['地形','森林阵营'],'1024 × 1024',4),
mk('AST-0214','森屿 · 技能图标','icons','UI 资源','PNG','V2','待修改',['图标','自然机械'],'256 × 256',3),
mk('AST-0260','璃光 · 角色设计','doc','策划设计','MD','V6','已发布',['角色','设定'],'Markdown',0,true),
mk('AST-0310','森屿 · 关卡概念','map','2D 场景','PSD','V1','制作中',['森林阵营','场景'],'2560 × 1440',3),
mk('AST-0307','遗迹 · 模块组件','box','3D 场景与道具','GLB','V2','已发布',['建筑','自然机械'],'6,400 tris',4),
mk('AST-0245','角色头像 · 候选','hero','UI 资源','PNG','V5','草稿',['角色','头像'],'256 × 256',0),
mk('AST-0331','夜色森林 · 氛围','map','2D 场景','PNG','V2','已发布',['场景','森林阵营'],'2560 × 1440',4,true),
mk('AST-0345','森林守卫 · 设定','hero','2D 角色原画','PSD','V2','待评审',['角色','森林阵营'],'2048 × 2048',3),
mk('AST-0298','装备栏 · 面板','ui','UI 资源','PNG','V4','已发布',['界面','装备'],'960 × 720',5),
mk('AST-0190','草地边缘 · Tileset','tile','Tilemap','PNG','V1','已发布',['地形','森林阵营'],'512 × 512',4),
mk('AST-0308','古城 · 石柱模块','box','3D 场景与道具','GLB','V1','待评审',['建筑'],'3,200 tris',3),
mk('AST-0249','森林守卫 · 头盔','helmet','3D 角色资源','GLB','V1','制作中',['角色','装备'],'12,800 tris',0),
mk('AST-0251','森屿 · 道具图标','icons','UI 资源','PNG','V3','已发布',['图标','装备'],'128 × 128',4,true),
mk('AST-0252','森屿 · 战斗规格','doc','策划设计','PDF','V2','已发布',['规范','战斗'],'16 页',0),
mk('AST-0322','遗迹入口 · 构图','map','2D 场景','PSD','V3','待修改',['场景','建筑'],'2560 × 1440',3),
mk('AST-0247','璃光 · 头像裁切','hero','UI 资源','PNG','V4','已发布',['角色','头像'],'256 × 256',4),
mk('AST-0299','对话框 · 九宫格','ui','UI 资源','PNG','V2','已发布',['界面'],'960 × 540',4),
mk('AST-0193','苔石地形 · 转角','tile','Tilemap','PNG','V2','已发布',['地形'],'512 × 512',3),
mk('AST-0313','遗迹 · 发光立方','box','3D 场景与道具','GLB','V3','已发布',['建筑','自然机械'],'4,800 tris',5,true),
mk('AST-0261','原画制作规范','doc','策划设计','MD','V3','已发布',['规范'],'Markdown',0),
mk('AST-0218','状态效果 · 图集','icons','UI 资源','PNG','V1','草稿',['图标'],'1024 × 1024',0),
mk('AST-0248','守林者 · 配色稿','hero','2D 角色原画','PNG','V2','制作中',['角色','自然机械'],'2048 × 2048',3),
mk('AST-0315','苔原 · 场景拼接','map','2D 场景','PNG','V1','已发布',['地形','场景'],'1920 × 1080',4),
mk('AST-0301','任务面板 · 组件','ui','UI 资源','PSD','V1','待评审',['界面'],'1280 × 720',3),
mk('AST-0250','守林者 · 低模','helmet','3D 角色资源','GLB','V2','已发布',['角色','自然机械'],'8,400 tris',4),
mk('AST-0411','收集箱 · 新素材','map','未分类','PNG','V1','草稿',[],'1920 × 1080',0),
mk('AST-0412','界面布局 · 草图','ui','UI 资源','PNG','V1','草稿',[],'1280 × 720',0)
];
assets[1].author='陆川';assets[2].author='周野';assets[3].author='周野';assets[4].author='陆川';assets[5].author='林青';
assets[0].description='森林阵营守卫角色。原画确认稿，关联头像交付物与 Godot UI 纹理。';
const typeNames=['策划设计','UI 资源','Tilemap','2D 角色原画','3D 角色资源','2D 场景','3D 场景与道具'];
let tagGroups={'题材与风格':['森林阵营','自然机械','建筑','场景'],'游戏用途':['角色','头像','界面','图标','地形','装备'],'制作规范':['规范','设定','战斗']};
const allTags=()=>[...new Set(Object.values(tagGroups).flat().concat(assets.flatMap(a=>a.tags)))];
const initialView=new URLSearchParams(location.search).get('view')||'library';
const thumbnailSize={min:144,default:168,max:300};
const S={view:initialView==='versions'?'library':initialView,selected:[0],scope:'全部资源',query:'',filters:defaultAssetFilters(),layout:'grid',thumb:thumbnailSize.default,preview:false,insTab:'info',target:new URLSearchParams(location.search).get('target')||'ssh',teamLayout:'list',version:'V3',tagGroup:'全部标签',zoom:100,rotation:0,annotationTool:'',annotations:[],background:true,pop:null,sort:'recent',saved:[],installations:{local:{running:false,model:'FLUX.1-schnell'},ssh:{running:false,model:'FLUX.1-schnell'}}};
const editionParam=new URLSearchParams(location.search).get('edition');
S.experience={bytes:0,aiUsed:0,expiresAt:Date.now()+24*60*60*1000,events:[]};
const editionSeed={assets:structuredClone(assets),tags:structuredClone(tagGroups),state:structuredClone({...S,pop:null})};
const editionStores={};
S.edition=editionParam==='local'?'local':'studio';
S.target=S.edition==='local'?(new URLSearchParams(location.search).get('target')==='ssh'?'ssh':'local'):'cloud';
S.installations.cloud={running:false,model:'图像生成'};
S.cloudCapability=0;
const editionLabel=()=>S.edition==='studio'?'创空间 · 限额体验':'DGX · 私有部署';
const instanceId=()=>S.edition==='studio'?'studio-demo':'dgx-private';
const isStudio=()=>S.edition==='studio';
const active=()=>assets[S.selected[0]??0];
function resourceVersions(){
 const a=active();
 if(a.projectVersions)return [...a.projectVersions].reverse().map(v=>[v.id,v.status,v.at,v.note]);
 let versions;
 if(a.id==='AST-0241'){
  versions=[['V5','草稿','今天 11:18','披风细节调整'],['V4','已发布','今天 10:32','校正色板与额部标记'],['V3','Godot 采用','昨天 17:40','第一轮确认稿'],['V2','历史版本','11 月 13 日','结构与轮廓调整']];
 }else{
  const team=teamRows.filter(r=>r[7]===S.selected[0]&&r[2]!==a.version).map(r=>[r[2],r[3],'今天 11:18','团队制作版本']);
  const rows=[...team,[a.version,a.status,'今天 10:32','当前资源版本'],['V1','历史版本','11 月 13 日','首次入库']];
  versions=rows.filter((v,i)=>rows.findIndex(x=>x[0]===v[0])===i);
 }
 for(const row of versions){
  const review=S.teamWorkflow?.reviews[a.id+'@'+row[0]];
  if(review?.events.length&&!['已发布','Godot 采用'].includes(row[1]))row[1]=review.status;
 }
 return versions;
}

const statusBadge=s=>`<span class="badge ${s==='已发布'||s==='已通过'?'ok':s==='待修改'?'warn':s==='待评审'?'blue':''}">${s}</span>`;
function assetVersionFile(asset,version){
 const record=asset.projectVersions?.find(entry=>entry.id===version);
 return record?.file||((version===asset.version||version==='V1')?asset.localFile:null);
}
function artwork(a,index=0,v=4,channelMask=null){
 const file=a.localFile;
 if(!file)return art(a.kind,v);
 if(['ASEPRITE','MD'].includes(a.format)&&!file.previewUrl)return art('doc',v);
 const width=file.previewWidth||file.width,height=file.previewHeight||file.height;
 const filter=channelMask===null?'':`<defs><filter id="preview-channel-filter" x="0%" y="0%" width="100%" height="100%" color-interpolation-filters="sRGB"><feColorMatrix id="preview-channel-matrix" type="matrix" values="${previewChannelMatrix(channelMask)}"/></filter></defs>`;
 return `<svg class="imported-artwork" aria-hidden="true" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">${filter}<image href="${esc(file.previewUrl||file.url)}" width="${width}" height="${height}" ${channelMask!==null&&channelMask!==15?'filter="url(#preview-channel-filter)"':''}/></svg>`;
}
const railItems=[['library','image','资产库'],['team','team','团队协作'],['godot','box','Godot 桥接'],['models','cpu','模型中心']];
function navlink(label,ic,count,action,sub=false,on=false){return `<div class="nav-link ${sub?'sub':''} ${on?'active':''}" role="button" tabindex="0" onclick="${action}" onkeydown="if(event.key==='Enter'){${action}}">${icon(ic)}<span class="truncate">${label}</span>${count!==undefined?`<span class="nav-count">${count}</span>`:''}</div>`;}
function legacy_app_navigator(){let inner='';if(S.view==='models'&&isStudio()){inner=`<div class="nav-top">${icon('cpu')}云端能力</div><div class="nav-section">独立体验环境</div>${nodeEntry('cloud','server','创空间运行环境','示例配置 · 独立云端算力')}<div class="nav-section">预置能力</div>${cloudCapabilities.map((r,i)=>navlink(r[0],i===2?'tag':'image',undefined,`selectCloudCapability(${i})`,false,S.cloudCapability===i)).join('')}<div class="nav-section">运行管理</div>${navlink('任务记录','list',0,"dialog('云端任务记录','任务只在本创空间实例内执行和保存；当前为界面演示。','关闭')")}${navlink('环境说明','doc',undefined,"cloudEnvironment()")}<div class="nav-section">私有部署功能</div>${navlink('本机／SSH 安装','server',undefined,"featureDetail('models')")}${navlink('SVN 部署','lock',undefined,"featureDetail('svn')")}${navlink('外部 Agent','spark',undefined,"featureDetail('acp')")}`;}else if(S.view==='models'){inner=`<div class="nav-top">${icon('cpu')}执行节点<span class="spacer"></span><button class="icon-only" title="添加 SSH 节点" aria-label="添加 SSH 节点" onclick="addSSH()">${icon('plus')}</button></div><div class="nav-section">本机</div>${nodeEntry('local','monitor','DGX Spark · 本机','Linux ARM64 · 本地执行器')}<div class="nav-section">远程机器 <span>1</span></div>${nodeEntry('ssh','server','团队 DGX Spark','SSH · 独立远程节点')}<div class="nav-section">模型目录</div>${navlink('全部模型','grid',3,"toast('已展示当前目标的模型目录')",false,true)}${navlink('能力状态示例','check',1,"toast('此处展示安装后的能力状态，当前未运行服务')")}${navlink('安装任务','download',S.installations[S.target].running?1:0,"document.querySelector('.inspector').focus()")}`;}
else if(S.view==='team'){inner=`<div class="nav-top">${icon('team')}团队协作</div><div class="nav-section">评审工作区</div>${navlink('全部资源','grid',8,"toast('已显示全部协作资源')",false,true)}${navlink('待我评审','chat',4,"filterTeam('待评审')")}${navlink('我负责的','bookmark',3,"toast('负责人已选择当前成员')")}${navlink('待修改','point',1,"filterTeam('待修改')")}<div class="nav-section">项目</div>${navlink('森屿计划','folder',8,"toast('当前项目：森屿计划')",false,true)}<div class="nav-section">管理</div>${navlink('发布清单','check',2,"dialog('发布清单','选择已通过的版本与依赖，固定为可供工程采用的发布清单。','查看清单')")}${navlink('成员与权限','team',4,"warehouse()")}${navlink('仓库设置','settings',undefined,"warehouse()")}`;}
else if(S.view==='godot'&&isStudio()){inner=`<div class="nav-top">${icon('box')}示例工程</div><div class="nav-section">Godot</div>${navlink('森屿 · 云端示例','box',4,"toast('独立示例工程：STUDIO-SY')",false,true)}${navlink('导入检查','check',undefined,"toast('检查在创空间自己的工程副本中执行')")}${navlink('下载工程包','download',undefined,"engineExport()" )}${navlink('本机 Godot 插件','link',undefined,"featureDetail('godot')")}<div class="nav-section">可移植交付</div>${navlink('PNG / GLB','doc',undefined,"packageDialog()") }<div class="nav-section">引擎适配</div>${navlink('Godot · 首版','box',undefined,"toast('优先完成 PNG 与 GLB 交付和版本追溯')")}${navlink('Unity / UE · 可选','box',undefined,"toast('后续按需增加适配器')")}`;}
else if(S.view==='godot'){inner=`<div class="nav-top">${icon('box')}引擎项目</div><div class="nav-section">Godot</div>${navlink('森屿原型','box',4,"toast('当前工程：SY-Prototype')",false,true)}${navlink('新增项目','plus',undefined,"dialog('关联 Godot 工程','安装 GameSparker EditorPlugin 后选择已打开的 Godot 工程，核对项目身份和目标目录。','关联工程')")}<div class="nav-section">引擎适配</div>${navlink('Godot · 私有插件示例','check',undefined,"toast('Godot 是首版完整桥接目标')")}${navlink('Unity · 可选','box',undefined,"toast('Unity 适配器为可选扩展')")}${navlink('Unreal Engine · 可选','box',undefined,"toast('UE 适配器为可选扩展')")}`;}
else{inner=`<div class="nav-top">${icon('folder')}森屿计划<span class="spacer"></span>${icon('down')}</div><label class="nav-search">${icon('search')}<input placeholder="定位目录或标签" aria-label="定位目录" oninput="filterNav(this.value)"></label><div class="nav-section">资源库</div>${[['全部资源','grid',assets.length],['未分类','folder',1],['未标记','tag',2],['我的收藏','bookmark',6],['最近添加','clock',8]].map(n=>navlink(...n,`setScope('${n[0]}')`,false,S.scope===n[0]&&S.view==='library')).join('')}${navlink('标签管理','tag',undefined,"setView('tags')",false,S.view==='tags')}<div class="nav-section">团队文件夹 <button class="icon-only" title="新建文件夹" onclick="dialog('新建文件夹','文件夹用于项目组织，可为新加入资源配置默认标签。','创建文件夹')">${icon('plus')}</button></div>${navlink('角色与世界观','folder',18,"setScope('角色与世界观')",false,S.scope==='角色与世界观')}${navlink('璃光 · 守林者','folder',8,"setScope('璃光 · 守林者')",true,S.scope==='璃光 · 守林者')}${navlink('场景与地形','folder',9,"setScope('场景与地形')",false,S.scope==='场景与地形')}${navlink('UI 与交互','folder',10,"setScope('UI 与交互')",false,S.scope==='UI 与交互')}<div class="nav-section">游戏资产类型</div>${typeNames.slice(0,5).map((n,i)=>navlink(n,['doc','image','grid','image','box'][i],assets.filter(a=>a.type===n).length,`setFilter('type','${n}')`,false,S.filters.type===n)).join('')}<div class="nav-section">常用标签</div>${['森林阵营','自然机械','角色'].map(t=>navlink(t,'tag',assets.filter(a=>a.tags.includes(t)).length,`quickTag('${t}')`,false,S.filters.tags.includes(t))).join('')}<div class="nav-section">智能集合</div>${navlink('本周待交付','filter',4,"setFilter('status','待评审')")}${S.saved.map((n,i)=>navlink(esc(typeof n==='string'?n:n.name),'filter',undefined,`loadSmart(${i})`)).join('')}`;}
return `<aside class="navigator"><div class="nav-scroll">${inner}</div><div class="nav-footer"><button onclick="localFeatures()">${icon('box')}私有部署功能</button><button onclick="warehouse()">${icon('settings')}仓库与成员</button><div style="margin-top:5px">${isStudio()?'独立演示空间':'本地团队空间'} · 4 名成员</div></div></aside>`;}
function nodeEntry(id,ic,name,desc){return `<div role="button" tabindex="0" class="node-entry ${S.target===id?'active':''}" onclick="setTarget('${id}')"><div class="row">${icon(ic)}<strong>${name}</strong><span class="spacer"></span><i class="status-dot"></i></div><p>${desc}</p></div>`;}
function toolbar(title,actions=''){return `<div class="content-toolbar"><div class="crumb">森屿计划 <span class="sep">/</span><span>${title}</span></div><span class="spacer"></span>${actions}</div>`;}
function main(){return S.view==='library'?(S.preview?preview():library()):S.view==='tags'?tagManager():S.view==='team'?team():S.view==='delivery'?projectDelivery():S.view==='godot'?godot():models();}
function results({ignoreColor=false}={}){
 const f=S.filters,query=S.query.trim().toLowerCase(),matches=assetFilterMatcher(f,ignoreColor);
 const data=assets.map((a,i)=>({a,i})).filter(({a,i})=>{
  if(S.scope==='未分类'&&a.type!=='未分类')return false;
  if(S.scope==='未标记'&&a.tags.length)return false;
  if(S.scope==='我的收藏'&&!a.mark)return false;
  if(S.scope==='最近添加'&&i<22)return false;
  if(S.scope==='璃光 · 守林者'&&!a.tags.includes('角色'))return false;
  if(S.scope==='场景与地形'&&!['Tilemap','2D 场景','3D 场景与道具'].includes(a.type))return false;
  if(S.scope==='UI 与交互'&&a.type!=='UI 资源')return false;
  if(query&&![a.name,a.id,a.format,a.type,a.description,a.sourceUrl,...a.tags,assetSourcePath(a,i)].join(' ').toLowerCase().includes(query))return false;
  if(f.tags.length&&!(f.logic==='all'?f.tags.every(t=>a.tags.includes(t)):f.tags.some(t=>a.tags.includes(t))))return false;
  if(f.exclude.some(t=>a.tags.includes(t)))return false;
  if(f.type&&a.type!==f.type)return false;
  if(f.status&&a.status!==f.status)return false;
  if(f.format&&a.format!==f.format)return false;
  if(f.rating&&a.rating<f.rating)return false;
  return matches(a,i);
 });
 if(S.sort==='name')data.sort((x,y)=>x.a.name.localeCompare(y.a.name,'zh'));
 else data.sort((x,y)=>assetUpdatedAt(y.a,y.i)-assetUpdatedAt(x.a,x.i));
 return directoryResults(data);
}
function resourceContent(){
 const rows=results(),folders=directoryBrowseEntries();
 if(!assets.length&&!directoryScopeActive()&&!assetFilteringActive())return '<div class="empty"><h2>资产库还是空的</h2><button class="primary" onclick="experienceImport()">导入素材</button></div>';
 if(!rows.length&&!folders.length&&directoryScopeActive())return directoryEmptyState();
 if(!rows.length&&!folders.length)return '<div class="empty"><h2>没有找到匹配资源</h2><p>试试减少筛选条件，或清除搜索词后查看全部资源。</p><button class="outline" onclick="clearFilters()">清除搜索与筛选</button></div>';
 if(S.layout==='list')return `<table class="list-table asset-list"><thead><tr><th style="width:38%">名称</th><th style="width:17%">类型</th><th>版本</th><th>状态</th><th>负责人</th></tr></thead><tbody>${folders.map(path=>directoryEntry(path,'list')).join('')}${rows.map(({a,i})=>`<tr data-id="${a.id}" data-asset-index="${i}" draggable="true" ondragstart="dragAgentAsset(event,${i})" tabindex="0" aria-selected="${S.selected.includes(i)}" class="${S.selected.includes(i)?'selected':''}" onclick="selectAsset(${i},event)" ondblclick="openPreview(${i})" onkeydown="if(event.key==='Enter'){event.preventDefault();openPreview(${i})}"><td><div class="row"><input class="asset-select" type="checkbox" aria-label="选择${esc(a.name)}" ${S.selected.includes(i)?'checked':''} onclick="event.stopPropagation();toggleAssetSelection(${i})"><span class="row-thumb">${artwork(a,i)}</span><span class="table-name" title="${esc(a.name)}">${esc(a.name)}</span></div></td><td>${a.type}</td><td>${a.version}</td><td>${statusBadge(a.status)}</td><td class="muted">${esc(a.author)}</td></tr>`).join('')}</tbody></table>`;
 return `<div class="grid" style="--thumb:${S.thumb}px">${folders.map(path=>directoryEntry(path,'grid')).join('')}${rows.map(({a,i})=>`<article class="asset ${S.selected.includes(i)?'selected':''}" data-id="${a.id}" data-asset-index="${i}" aria-selected="${S.selected.includes(i)}" tabindex="0" onclick="selectAsset(${i},event)" ondblclick="openPreview(${i})" onkeydown="if(event.target===this&&(event.code==='Space'||event.key==='Enter')){event.preventDefault();event.stopPropagation();openPreview(${i})}" oncontextmenu="assetMenu(event,${i})" draggable="true" ondragstart="dragAgentAsset(event,${i})"><div class="thumb">${artwork(a,i)}<span class="fmt">${a.format}</span><span class="thumb-version">${a.version}</span>${a.mark?'<span class="thumb-mark" title="已收藏">'+icon('bookmark')+'</span>':''}<input class="asset-select" type="checkbox" aria-label="选择${esc(a.name)}" ${S.selected.includes(i)?'checked':''} onclick="event.stopPropagation();toggleAssetSelection(${i})" ondblclick="event.stopPropagation()"><div class="hover-actions"><button title="收藏" onclick="event.stopPropagation();toggleFavorite(${i})">${icon('bookmark')}</button><button title="大图预览" onclick="event.stopPropagation();openPreview(${i})">${icon('eye')}</button></div></div><div class="asset-caption"><div class="asset-name" title="${esc(a.name)}">${esc(a.name)}</div><div class="asset-dim"><span>${a.dim}</span><span class="row tiny"><i class="status-dot ${a.status==='已发布'?'ok':a.status==='待修改'?'warn':''}" title="${a.status}"></i></span></div></div></article>`).join('')}</div>`;}
function legacy_app_renderInspector(){if(S.view==='models')return modelInspector();if(S.view==='godot')return godotInspector();if(S.view==='tags')return tagInspector();if(S.selected.length>1&&S.view==='library')return batchInspector();let a=active();let body=(S.preview&&S.insTab==='comments')?comments():assetInfo(a);return `<aside class="inspector" tabindex="-1"><header class="info-head"><span>${S.preview?'资源预览':'资源信息'}</span><button class="icon-only" title="更多属性" onclick="assetMenu(event,${S.selected[0]})">•••</button></header><div class="info-tabs"><button class="${S.insTab==='info'?'active':''}" onclick="setTab('info')">信息</button><button class="${S.insTab==='comments'?'active':''}" onclick="setTab('comments')">批注 <span class="tiny">${commentCount()}</span></button><button class="${S.insTab==='versions'?'active':''}" onclick="openVersions()">版本</button><button onclick="assetBindings()">引用</button></div><div class="info-scroll">${S.insTab==='versions'?versionPanel():S.insTab==='comments'?comments():body}</div><footer class="info-actions"><button class="outline" onclick="sourceFileAction()">${isStudio()?'下载源文件':'打开源文件'}</button><button class="primary" onclick="creativeTask()">${icon('spark')}创作</button></footer></aside>`;}
function legacy_app_assetInfo(a){a=contextAsset();return `${!S.preview?`<div class="ins-preview" onclick="openPreview(${S.selected[0]})">${artwork(a,S.selected[0])}</div>`:''}<div class="info-name">${a.name}</div><div class="info-meta">${a.id}<span>·</span>${a.format}<span class="spacer"></span>${statusBadge(a.status)}</div><div class="color-strip">${(assetPalettes[a.kind]||assetPalettes.box).map(([c,label])=>`<button class="swatch" style="background:${c}" title="查找相似颜色 ${c}" aria-label="按相似颜色查找" onclick="setFilter('color','${label}')"></button>`).join('')}</div><div class="rating" aria-label="资源评分">${[1,2,3,4,5].map(v=>`<button class="${a.rating>=v?'on':''}" title="${v} 星，再次点击取消" aria-label="评为${v}星" onclick="rate(${v})">★</button>`).join('')}<span class="spacer"></span><button class="fav ${a.mark?'on':''}" title="收藏" aria-label="收藏资源" onclick="toggleFavorite(${S.selected[0]})">${icon('bookmark')}</button></div><textarea class="info-description" aria-label="资源描述" placeholder="添加资源描述…" onchange="editDescription(this.value)">${esc(a.description)}</textarea><div class="info-label between"><span>标签</span><button class="small-link" onclick="setView('tags')">管理标签</button></div><div class="tag-chips">${a.tags.map(t=>`<span class="tag-chip">${t}<button title="按此标签查找" aria-label="按标签${t}查找" onclick="quickTag('${t}')">⌕</button></span>`).join('')}<button class="tag-add" onclick="openTagEditor(this)">＋ 添加标签</button></div><div class="info-label">文件夹</div><div class="info-link">${icon('folder')}森屿计划 / 角色与世界观</div><div class="divider"></div><div class="info-label">基本信息</div>${[['类型',a.type],['版本',a.version+(a.id==='AST-0241'?' · V5 草稿':'' )],['尺寸／规格',a.dim],['文件大小',a.size],['制作者',a.author],['示例更新时间',new Date(demoUpdatedAt(a,assets.findIndex(x=>x.id===a.id))).toLocaleDateString('zh-CN')]].map(([k,v])=>`<div class="info-row"><span>${k}</span><span class="value">${v}</span></div>`).join('')}<div class="divider"></div><div class="info-label">制作与使用</div><div class="info-row"><span>文件接收</span><span class="badge ${a._check&&a._check!=='清单齐全'?'warn':'ok'}">${a._check||'清单齐全'}</span></div><div class="info-row"><span>版本提交</span><span class="value">SVN r128</span></div><div class="info-row"><span>预览</span><span class="badge ok">已就绪</span></div>${a.id==='AST-0241'?`<div class="info-link" onclick="setView('godot')">${icon('box')}Godot · ${isStudio()?'云端示例':'私有工程'}<span class="spacer"></span>采用 V3 ↗</div><div class="info-link">${icon('doc')}璃光 · 角色设计<span class="spacer"></span>V6</div>`:'<button class="small-link" onclick="dialog(\'关联资源\',\'选择设计文档、制作依赖或引擎资源，与当前资产建立关系。\',\'选择资源\')">＋ 关联资源</button>'}`;}
function batchInspector(){
 const selected=S.selected.map(i=>assets[i]);
 const common=selected[0].tags.filter(tag=>selected.every(a=>a.tags.includes(tag)));
 return `<aside class="inspector"><header class="info-head">所选资源</header><div class="info-scroll">
 <div class="info-label">共同标签</div><div class="tag-chips">${common.map(tag=>`<span class="tag-chip">${esc(tag)}</span>`).join('')||'<span class="muted tiny">暂无共同标签</span>'}</div>
 <div class="info-label">资源与版本</div><ul class="batch-selection-list">${selected.map(a=>`<li>${icon('doc')}<span>${esc(a.name)}</span><small>${esc(a.version)}</small></li>`).join('')}</ul>
 </div></aside>`;
}
function legacy_app_preview(){const a=contextAsset();if(S.compare)return compareDetail();return toolbar(a.name,`<span class="badge ok">${S.previewVersion||a.version}</span><button class="icon-only" title="上一个" aria-label="上一个资源" onclick="nextAsset(-1)">‹</button><button class="icon-only" title="下一个" aria-label="下一个资源" onclick="nextAsset(1)">›</button><button onclick="closePreview()">${icon('close')}返回资源库</button>`)+`<div class="preview-toolbar"><button aria-label="缩小" onclick="zoom(-10)">−</button><button aria-label="放大" onclick="zoom(10)">＋</button><button onclick="resetPreview()">适应窗口</button><button onclick="S.zoom=100;updateTransform()">1:1</button><button title="旋转" aria-label="旋转预览" onclick="S.rotation+=90;updateTransform()">${icon('rotate')}</button><button class="${S.background?'active':''}" onclick="S.background=!S.background;shell()">透明背景</button><span class="annotation-tools"><button class="${S.annotationTool==='rect'?'active':''}" aria-label="矩形批注" onclick="setAnnotationTool('rect')">${icon('rect')}矩形批注</button><button class="${S.annotationTool==='point'?'active':''}" aria-label="点位批注" onclick="setAnnotationTool('point')">${icon('point')}</button></span><span class="spacer"></span><button onclick="setTab('comments')">${icon('chat')}批注 ${commentCount()}</button></div><div class="preview-stage ${S.background?'checker':''}" id="preview-stage"><div class="preview-art" id="preview-art" style="transform:translate(${S.panX||0}px,${S.panY||0}px) scale(${S.zoom/100}) rotate(${S.rotation}deg)">${artwork(a,S.selected[0],S.previewVersion==='V3'||S.previewVersion==='V2'?3:4)}${seededComments()?`<div class="annotation" data-number="1"><span class="number">1</span></div><div class="annotation second" data-number="2"><span class="number">2</span></div>`:payloadEmpty()}${S.annotations.map((r,i)=>`<div class="annotation" style="left:${r.x*100}%;top:${r.y*100}%;width:${r.w*100}%;height:${r.h*100}%"><span class="number">${i+3}</span></div>`).join('')}</div></div><div class="preview-bottom"><span>${a.dim}</span><span id="zoom-label">${S.zoom}%</span><span>${S.annotationTool?'在画布上拖动创建区域批注':'滚轮以光标为中心缩放 · 拖动画布平移 · Esc 返回'}</span></div>`;}
function tagManager(){
 const groups=Object.keys(tagGroups);
 return toolbar('标签管理',`<select aria-label="标签分组" onchange="S.tagGroup=this.value;shell()">${['全部标签',...groups].map(g=>`<option ${S.tagGroup===g?'selected':''}>${esc(g)}</option>`).join('')}</select><button onclick="newTag()">${icon('plus')}新增标签</button>`)+
 `<div class="workspace-body tag-management">${Object.entries(tagGroups).filter(([g])=>S.tagGroup==='全部标签'||g===S.tagGroup).map(([group,tags])=>`<section class="tag-management-section"><h3>${esc(group)}</h3>${tags.map(t=>`<button class="tag-option" data-tag="${esc(t)}" onclick="quickTag(this.dataset.tag)">${esc(t)}<span class="tag-count">${assets.filter(a=>a.tags.includes(t)).length}</span></button>`).join('')}</section>`).join('')}</div>`;
}

function tagInspector(){return `<aside class="inspector"><header class="info-head">项目标签</header><div class="info-scroll"><div class="info-row"><span>标签数量</span><span>${allTags().length}</span></div><p class="tiny muted" style="line-height:1.9">点击标签查找资源。选中素材后，在详情中编辑标签；多选可批量添加或移除。</p></div></aside>`;}

let teamRows=[['角色信息面板','UI 资源','V3','待评审','陆川','清单齐全','—',1],['守林者 · 面甲','3D 角色资源','V3','待评审','周野','清单齐全','—',2],['璃光 · 守林者','2D 角色原画','V5','制作中','夏禾','清单齐全','夏禾',0],['森屿 · 技能图标','UI 资源','V2','待修改','陆川','清单齐全','—',4],['璃光 · 角色设计','策划设计','V7','已通过','林青','清单齐全','—',5],['苔原地形 · Tileset','Tilemap','V4','制作中','周野','缺少配置','周野',3],['森林守卫 · 设定','2D 角色原画','V2','待评审','夏禾','清单齐全','—',10],['任务面板 · 组件','UI 资源','V1','待评审','陆川','清单齐全','—',26],['璃光 · 头像裁切','UI 资源','V4','已通过','夏禾','清单齐全','—',18],['守林者 · 面甲','3D 角色资源','V2','已通过','周野','清单齐全','—',2]];
function legacy_app_team(){let rows=teamRows.filter(r=>!S.teamFilter||r[3]===S.teamFilter);return toolbar('团队协作',`<button class="${S.teamLayout==='list'?'active':''}" onclick="S.teamLayout='list';shell()">${icon('list')}资源列表</button><button class="${S.teamLayout==='board'?'active':''}" onclick="S.teamLayout='board';shell()">${icon('grid')}状态看板</button><button onclick="warehouse()">${icon('settings')}仓库设置</button><button class="primary" onclick="dialog('发起评审','选择已提交并通过检查的具体版本，指派评审人。','选择版本')">发起评审</button>`)+`<div class="filterbar"><button onclick="filterTeam('')">状态：${S.teamFilter||'全部'} ${icon('down')}</button><button onclick="toast('负责人筛选入口')">负责人：全部 ${icon('down')}</button><button onclick="toast('按游戏资产类型筛选')">全部类型 ${icon('down')}</button><span class="spacer"></span><span class="tiny muted">待我评审 4</span></div><div class="workspace-body">${S.teamLayout==='list'?`<table class="list-table"><thead><tr><th style="width:30%">资源</th><th style="width:7%">版本</th><th style="width:11%">制作状态</th><th style="width:10%">负责人</th><th style="width:14%">交付检查</th><th style="width:11%">锁定者</th><th>批注</th></tr></thead><tbody>${rows.map((r,i)=>`<tr class="${S.selected[0]===r[7]?'selected':''}" onclick="S.selected=[${r[7]}];shell()"><td><div class="row"><span class="row-thumb">${artwork(assets[r[7]],r[7])}</span><div class="table-name">${r[0]}<div class="tiny muted">${r[1]}</div></div></div></td><td>${r[2]}</td><td>${statusBadge(r[3])}</td><td>${r[4]}</td><td><span class="badge ${r[5]==='清单齐全'?'ok':'warn'}">${r[5]}</span></td><td class="muted">${r[6]!=='—'?'🔒 ':''}${r[6]}</td><td class="muted">${i===3?'2 待处理':'—'}</td></tr>`).join('')}</tbody></table>`:`<div class="compact-board">${['制作中','待评审','待修改','已通过'].map(st=>`<section class="board-column"><header>${st}<span class="muted">${teamRows.filter(r=>r[3]===st).length}</span></header>${teamRows.filter(r=>r[3]===st).map(r=>`<div class="board-card" onclick="S.selected=[${r[7]}];setTab('comments')"><div class="mini">${artwork(assets[r[7]],r[7])}</div>${r[0]} ${r[2]}<p>${r[4]} · ${r[5]}</p></div>`).join('')}</section>`).join('')}</div>`}</div><div class="main-foot">${rows.length} 项协作资源<span class="spacer"></span>交付检查、制作状态和发布分别记录</div>`;}
let bindings=[['璃光 · 守林者','AST-0241','V3','V4','portrait.png',0],['苔原地形 · Tileset','AST-0188','V3','V3','tileset.png',3],['守林者 · 面甲','AST-0242','V2','V2','mask.glb',2],['角色信息面板','AST-0206','V2','V2','character_panel.png',1]];
function legacy_app_godot(){return toolbar(isStudio()?'Godot / 云端示例工程':'Godot / 私有工程',`<span class="badge">${isStudio()?'独立示例工程':'私有插件 · 示例'}</span><button onclick="toast('已读取示例工程资源映射')">${icon('refresh')}刷新</button><button class="primary" onclick="confirmGodot()">${isStudio()?'检查示例更新':'确认更新'}</button>`)+`<div class="filterbar"><button class="active">资源映射</button><button onclick="toast('显示引擎导入任务日志')">导入记录</button><span class="spacer"></span><span class="tiny muted">Godot 4.x · ${isStudio()?'STUDIO-SY':'LOCAL-SY'}</span></div><div class="summary-line"><i class="status-dot ok"></i>1 项有可用更新<span class="muted">V3 → V4 · 草稿 V5 已排除</span><span class="spacer"></span><button class="small-link" onclick="engineExport()">${isStudio()?'下载工程包 ↗':'打开 Godot ↗'}</button></div><div class="workspace-body"><table class="list-table"><thead><tr><th style="width:30%">平台资产</th><th style="width:10%">引擎采用</th><th style="width:10%">已发布</th><th style="width:39%">资源路径</th><th>状态</th></tr></thead><tbody>${bindings.map((r,i)=>`<tr class="${i===0?'selected':''}"><td><div class="row"><span class="row-thumb">${artwork(assets[r[5]],r[5])}</span><div class="table-name">${r[0]}<br><button class="small-link" onclick="bindingSource(${i})">${r[1]} ↗</button></div></div></td><td><span class="badge ${i===0?'blue':''}">${r[2]}</span></td><td><span class="badge ${i===0?'ok':''}">${r[3]}</span></td><td class="table-path">res://GameSparker/${r[1]}/${r[4]}</td><td class="tiny muted">${i===0?'可更新':'一致'}</td></tr>`).join('')}</tbody></table><div class="main-section-title">检查记录</div><div style="padding:0 12px"><div class="log-row"><span class="time">10:41:08</span>${isStudio()?'已读取云端示例工程引用':'已读取私有工程引用'}与当前版本</div><div class="log-row"><span class="time">10:41:09</span>交付物、哈希与导入配置检查通过</div><div class="log-row"><span class="time">10:41:10</span>等待确认更新，尚未写入工程</div></div></div><div class="main-foot"><span>${isStudio()?'仅处理本实例示例工程':'仅处理私有工程'} · PNG / GLB</span><span class="spacer"></span><span>Unity、UE 可选接入</span></div>`;}
function legacy_app_godotInspector(){return `<aside class="inspector"><header class="info-head">变更与导入配置</header><div class="info-scroll"><div class="info-name">璃光 · 守林者</div><div class="info-meta">AST-0241 · ${isStudio()?'云端示例':'私有工程'}</div><div class="divider"></div><div class="row"><span class="badge blue">当前 V3</span><span>→</span><span class="badge ok">目标 V4</span></div><div class="info-label">导入配置</div><select aria-label="导入配置" style="width:100%;height:29px"><option>Godot · UI 纹理</option><option>Godot · 2D 精灵</option></select>${[['目标资源身份','保持不变'],['交付文件','1 项更新'],['依赖','完整'],['用户修改','未发现冲突']].map(r=>`<div class="info-row"><span>${r[0]}</span><span>${r[1]}</span></div>`).join('')}<div class="divider"></div><div class="info-label">更新前检查</div><p class="tiny accent" style="line-height:2.4">✓ 已发布版本<br>✓ 文件与哈希检查通过<br>✓ 导入设置兼容</p><div class="divider"></div><div class="info-label">导入范围</div><p class="tiny muted" style="line-height:1.9">${isStudio()?'在创空间独立工程副本中检查和导入，交付包由用户下载。':'从本地仓库获取固定发布版本，插件重导入后回传结果并保留工程资源身份。'}</p></div><footer class="info-actions"><button class="outline" onclick="toast('示例检查通过')">重新检查</button><button class="primary" onclick="confirmGodot()">${isStudio()?'检查示例更新':'确认更新'}</button></footer></aside>`;}
function legacy_app_models(){if(isStudio())return cloudModels();let ssh=S.target==='ssh',install=S.installations[S.target];return toolbar('模型中心 / '+(ssh?'团队 DGX Spark':'DGX Spark · 本机'),`<button onclick="addSSH()">${icon('plus')}添加 SSH 节点</button><button onclick="toast('示例硬件已重新检测，配置仅针对当前目标节点')">${icon('refresh')}重新检测</button>`)+`<div class="filterbar"><button class="${S.target==='local'?'active':''}" aria-label="本机安装" onclick="setTarget('local')">${icon('monitor')}本机安装</button><button class="${S.target==='ssh'?'active':''}" aria-label="SSH 远程安装" onclick="setTarget('ssh')">${icon('server')}SSH 远程安装</button><span class="spacer"></span><span class="badge ok">${ssh?'SSH 方案预览':'本机方案预览'}</span></div><div class="hardware-strip"><div><span>目标系统</span>${ssh?'Linux ARM64':'Linux ARM64'}</div><div><span>${ssh?'CPU / GPU 内存':'CPU / GPU 内存'}</span>${ssh?'128 GB 统一内存':'128 GB 统一内存'}</div><div><span>可用磁盘 · 示例</span>${ssh?'1.2 TB':'286 GB'}</div><div><span>匹配配置</span>${ssh?'Spark ARM64':'Spark ARM64'}</div></div><div class="workspace-body"><table class="list-table"><thead><tr><th style="width:30%">模型与能力</th><th style="width:16%">用途</th><th style="width:18%">目标配置</th><th style="width:19%">状态</th><th>操作</th></tr></thead><tbody><tr class="selected"><td><strong style="font-weight:500">FLUX.1-schnell</strong><div class="tiny muted">Apache-2.0</div></td><td>图像生成</td><td class="muted">${ssh?'Spark ARM64':'Spark ARM64'}</td><td><span class="badge ${install.running?'warn':''}">${install.running?'步骤预览 62%':'安装方案预览'}</span></td><td><button class="${install.running?'':'primary'}" style="height:34px;font-size:12px" onclick="beginInstall('FLUX.1-schnell')">${install.running?'查看任务':'预览一键安装'}</button></td></tr><tr><td>Qwen-Image-Edit<div class="tiny muted">Apache-2.0</div></td><td>图像编辑</td><td class="muted">${ssh?'ARM64 配置':'ARM64 配置'}</td><td><span class="badge">配置待验证</span></td><td><button class="small-link" onclick="dialog('图像编辑安装方案','安装前核对所选节点的资源预算、模型版本、Pipeline 和自检样例。','查看方案')">查看方案</button></td></tr><tr><td>Qwen3-VL-8B<div class="tiny muted">本地多模态能力</div></td><td>描述与团队标签</td><td class="muted">${ssh?'Spark ARM64':'Spark ARM64'}</td><td><span class="badge ok">已安装状态示例</span></td><td><button class="small-link" onclick="toast('当前节点的图片描述能力已选中')">使用能力</button></td></tr></tbody></table><div class="main-section-title">能力状态示例</div><div style="padding:0 12px"><div class="info-row"><span class="tag-label">${icon('check')}图片描述与标签建议</span><span class="badge ok">运行状态示例</span></div><div class="info-row"><span class="muted">执行节点</span><span class="tiny">${ssh?'团队 DGX Spark / team-node.example':'DGX Spark / 本地执行器'}</span></div></div></div><div class="main-foot">需私有部署 · 当前仅预览安装方案<span class="spacer"></span>安装记录按节点保存</div>`;}
function legacy_app_modelInspector(){if(isStudio())return cloudModelInspector();let ssh=S.target==='ssh',install=S.installations[S.target];return `<aside class="inspector" tabindex="-1"><header class="info-head">${install.running?'安装流程预览':'部署计划'}<span class="badge ${install.running?'warn':''}">${install.running?'步骤演示':'待确认'}</span></header><div class="info-scroll"><div class="info-label">安装目标</div><h2>${ssh?'团队 DGX Spark · SSH 远程':'DGX Spark · 本机'}</h2><div class="info-meta" style="margin-top:5px">${ssh?'team-node.example':'DGX Spark / Models'}</div><div class="divider"></div><div class="info-row"><span>模型</span><span>${install.model}</span></div><div class="info-row"><span>配置</span><span>${ssh?'Spark ARM64':'Spark ARM64'}</span></div><div class="info-label">安装流程</div>${[['选择目标与配置','目标端硬件及资源预算'],['下载模型与依赖','版本固定 · 文件校验'],['准备运行环境','隔离环境与服务配置'],['样例自检','通过后登记为可用能力']].map((x,i)=>`<div class="install-step ${install.running?(i<2?'done':i===2?'current':''):i===0?'current':''}"><span class="step-number">${install.running&&i<2?'✓':i+1}</span><div>${x[0]}<div class="tiny muted">${x[1]}</div></div></div>`).join('')}${install.running?'<div class="between tiny"><span>准备环境（示例）</span><span class="accent">62%</span></div><div class="inline-progress"><span></span></div>':''}<div class="divider"></div><div class="info-label">任务执行</div><p class="tiny muted" style="line-height:1.9">${ssh?'下载和安装由目标端后台任务执行。SSH 断开后重新连接，继续核对同一任务。':'本机指私有部署版所在的 DGX Spark。权重与执行环境均保存在该机器；可另外选择私有团队节点。'}</p><button class="small-link" style="margin-top:9px" onclick="dialog('安装日志','任务 DEMO-007：已选择当前节点的配置，已校验下载清单，准备隔离环境。进度为界面演示。','返回')">查看任务日志 ↗</button></div><footer class="info-actions"><button class="${install.running?'outline':'primary'}" onclick="beginInstall('FLUX.1-schnell')">${install.running?'查看原安装流程预览':'预览此节点安装'}</button></footer></aside>`;}
function legacy_app_setView(v){if(v==='versions'){openVersions();return;}closePop();S.view=v;S.preview=false;S.insTab='info';S.compare=false;if(v==='team')S.selected=[1];shell();}
function setScope(t){S.scope=t;S.view='library';S.preview=false;closePop();shell();}
function setLayout(v){S.layout=v;closePop();shell();}
function setFilter(k,v){S.filters[k]=v;S.view='library';S.preview=false;closePop();shell();}
function quickTag(t){if(S.view==='tags'){S.scope='全部资源';S.query='';S.filters=structuredClone(editionSeed.state.filters);}S.filters.tags=[t];S.filters.logic='all';S.view='library';S.preview=false;S.compare=false;S.returnContext=null;if(innerWidth<=760)uiPanels.details=false;closePop();shell();}
function setQuery(q){const input=document.querySelector('.app-search input'),focused=document.activeElement===input,caret=input?.selectionStart;S.query=q;S.directoryMode='library';S.view='library';S.preview=false;S.compare=false;S.returnContext=null;S.regionDraft=null;closePop();const visible=new Set(results().map(r=>r.i));S.selected=S.selected.filter(i=>visible.has(i));shell();if(focused){const next=document.querySelector('.app-search input');next?.focus();if(next&&caret!==null&&caret!==undefined)next.setSelectionRange(caret,caret);}}
function clearFilter(k){if(k==='query'){S.query='';}else S.filters[k]=Array.isArray(S.filters[k])?[]:typeof S.filters[k]==='number'?0:'';closePop();shell();}
function clearFilters(){S.query='';S.filters=defaultAssetFilters();S.view='library';S.preview=false;S.compare=false;closePop();shell();}
function selectAsset(i,e={}){if(!assets[i])return;if(e.shiftKey){const list=results().map(r=>r.i),q=list.indexOf(i),p=list.indexOf(S.selectionAnchor??S.selected[0]);S.selected=p<0?[i]:list.slice(Math.min(p,q),Math.max(p,q)+1);}else if(e.ctrlKey||e.metaKey){S.selected=S.selected.includes(i)?S.selected.filter(n=>n!==i):[...S.selected,i];S.selectionAnchor=i;}else{S.selected=[i];S.selectionAnchor=i;}S.insTab='info';shell();if(e.type==='keydown')document.querySelector('[data-asset-index="'+i+'"]')?.focus();}
function setTab(t){S.insTab=t;closePop();shell();}
function legacy_app_closePreview(){S.preview=false;S.insTab='info';S.annotationTool='';S.compare=false;closePop();shell();document.querySelector('#library-scroll')?.scrollTo(0,S.gridScroll||0);}
function assetBindings(){if(active().id==='AST-0241')setView('godot');else dialog(active().name+' · 引用','查看该资产的依赖、派生资源和工程采用版本。完整桥接示例使用“璃光 · 守林者”。','返回资源');}
function bindingSource(i){if(i===0){S.selected=[0];openVersions();}else dialog(bindings[i][0]+' · 来源',bindings[i][1]+'，工程采用 '+bindings[i][2]+'，固定到当前资源路径。','返回桥接');}
function rate(v){if(!allowProjectWrite())return;active().rating=active().rating===v?0:v;shell();}
function toggleFavorite(i){if(!allowProjectWrite())return;assets[i].mark=!assets[i].mark;shell();}
function resizeThumb(v){S.thumb=Number(v);document.querySelector('.grid')?.style.setProperty('--thumb',v+'px');}
function toggleSort(){S.sort=S.sort==='recent'?'name':'recent';shell();const button=document.querySelector('[aria-label="排序"]');if(button){button.innerHTML=(S.sort==='name'?'名称 A–Z':'最近更新')+' '+icon('down');button.title=S.sort==='name'?'当前按名称排序，点击切换为最近更新':'当前按最近更新排序，点击切换为名称';}}
function saveSmart(){if(!allowProjectWrite())return;const snapshot={scope:S.scope,query:S.query,filters:structuredClone(S.filters),sort:S.sort};dialog('保存智能集合','保存当前目录、搜索词、标签、筛选及排序。之后点击左侧集合即可恢复。','保存集合');document.querySelector('.dialog p').insertAdjacentHTML('afterend','<label class="dialog-label" for="smart-name">集合名称</label><input id="smart-name" aria-label="集合名称" value="'+esc('自定义筛选 '+(S.saved.length+1))+'" maxlength="40">');const name=document.querySelector('#smart-name');name.focus();name.select();document.querySelector('.dialog .primary').onclick=()=>{if(!allowProjectWrite())return;const title=name.value.trim();if(!title){name.focus();toast('请填写集合名称');return;}S.saved.push({...snapshot,name:title});document.getElementById('modal').innerHTML='';shell();toast('已保存智能集合：'+title);};}
function filterNav(q){document.querySelectorAll('.navigator .nav-link').forEach(el=>{el.style.display=el.textContent.toLowerCase().includes(q.toLowerCase())?'':'none';});}
function filterTeam(st){S.teamFilter=st;S.view='team';shell();}
function setTarget(t){if(isStudio()&&t!=='cloud'){toast('本机与 SSH 节点仅属于私有部署版');return false;}if(!isStudio()&&!['local','ssh'].includes(t))return false;S.target=t;closePop();shell();return true;}
function legacy_app_warehouse(){if(isStudio()){openExperienceDialog('体验仓库与协作',`<p>共享样本只读保存一份；本项目保存自己的候选、标签、批注和评审上下文。临时项目在到期后回收，产物可提前导出。</p><div class="quota-summary"><div class="quota-row"><span>项目范围</span><strong>当前体验项目</strong></div><div class="quota-row"><span>成员与评审</span><span>示例角色 · 原型演示</span></div><div class="quota-row"><span>历史占用</span><span>所有项目候选累计计入额度</span></div></div><div class="feature-shortcuts"><button onclick="featureDetail('svn')">SVN 一键部署 <span class="feature-state local">需私有部署</span></button><button onclick="featureDetail('team')">正式团队权限 <span class="feature-state preview">方案预览</span></button></div>`);return;}featureDetail('svn');}
function addSSH(){if(isStudio()){featureDetail('ssh');return false;}dialog('SSH 节点配置预览','连接身份只保存在本地实例。当前为表单预览，保存不会连接远程机器。','保存示例配置',true);return true;}
function beginInstall(model){if(isStudio()){featureDetail('models');return false;}if(S.installations[S.target].running){toast('已定位该节点的步骤预览，未执行安装');return false;}S.installations[S.target].model=model;const target=S.target;dialog('一键安装方案预览','目标：'+(target==='ssh'?'团队 DGX Spark（SSH）':'DGX Spark（本机）')+'。未来流程包含硬件检测、下载、环境配置和自检；当前只演示步骤，不建立连接。','演示安装步骤');document.querySelector('.dialog .primary').onclick=()=>{document.getElementById('modal').innerHTML='';S.installations[target].running=true;if(innerWidth<=1180)uiPanels.details=true;shell();toast('步骤预览已展开，未下载或安装软件');};return true;}
function confirmGodot(){dialog(isStudio()?'在示例工程中更新 V3 → V4':'确认更新 V3 → V4',isStudio()?'仅写入创空间自己的示例工程副本，检查依赖和导入设置后生成可下载交付物。V5 草稿不进入此次更新。':'更新私有工程的已发布交付物及依赖，保持资源路径和工程身份。V5 草稿不进入此次导入。',isStudio()?'检查示例工程':'确认更新');}
function newTag(){if(!allowProjectWrite())return;dialog('新增团队标签','填写标签名称，新增标签归入游戏用途分组。','创建标签');document.querySelector('.dialog p').insertAdjacentHTML('afterend','<input id="new-tag" placeholder="标签名称" aria-label="新标签名称">');document.querySelector('.dialog .primary').onclick=()=>{if(!allowProjectWrite())return;let t=document.querySelector('#new-tag').value.trim();if(t&&!allTags().includes(t)){tagGroups['游戏用途'].push(t);}document.getElementById('modal').innerHTML='';shell();toast('标签已在原型中创建');};}
function closePop(){if(S.pop?.mode==='asset-libraries')S.pop.anchor?.setAttribute('aria-expanded','false');S.pop=null;document.getElementById('pop').innerHTML='';}
function mountPop(anchor,html,width=480){let pop=document.getElementById('pop');let rect=anchor.getBoundingClientRect();const w=Math.min(width,innerWidth-32);pop.innerHTML=`<div class="popover" style="width:${w}px;left:${Math.max(16,Math.min(rect.left,innerWidth-w-16))}px;top:0">${html}</div>`;const panel=pop.firstElementChild;const h=Math.min(panel.getBoundingClientRect().height,innerHeight*.8);panel.style.top=Math.max(16,Math.min(rect.bottom+8,innerHeight-h-16))+'px';}
function drawTagsPop(){
 const p=S.pop;if(!p)return;
 const editing=p.mode==='edit',q=p.query||'',title=editing?(S.selected.length>1?'批量添加／移除标签':'编辑资源标签'):'按标签过滤';
 const ruleOptions=!editing?`<details class="tag-filter-rules" ${p.rulesOpen?'open':''} ontoggle="if(S.pop?.key==='tags')S.pop.rulesOpen=this.open"><summary>匹配与排除</summary>
 <div class="logic-row"><label><input type="radio" name="logic" ${p.logic==='all'?'checked':''} onchange="S.pop.logic='all'">包含全部</label><label><input type="radio" name="logic" ${p.logic==='any'?'checked':''} onchange="S.pop.logic='any'">包含任一</label></div>
 <label>排除标签<select aria-label="添加排除标签" onchange="if(this.value){S.pop.rulesOpen=true;toggleDraftTag(this.value,true)}"><option value="">选择标签…</option>${allTags().filter(t=>!p.exclude.includes(t)).map(t=>`<option>${esc(t)}</option>`).join('')}</select></label>
 <div class="tag-exclusions">${p.exclude.map(t=>`<button data-tag="${esc(t)}" aria-label="取消排除${esc(t)}" onclick="S.pop.rulesOpen=true;toggleDraftTag(this.dataset.tag,true)">${esc(t)} ×</button>`).join('')}</div></details>`:'';
 mountPop(p.anchor,`<div class="popover-head">${title}<button class="icon-only" aria-label="关闭标签面板" onclick="closePop()">×</button></div><input type="search" aria-label="搜索标签" placeholder="搜索标签…" value="${esc(q)}" oninput="searchTagPop(this.value)"><div id="tag-pop-options">${tagPopOptions(q)}</div>${ruleOptions}<div class="pop-bottom"><span class="tiny muted">已选 ${p.draft.length} 个标签</span><span class="spacer"></span><button onclick="closePop()">取消</button><button class="primary" aria-label="${editing?'应用资源标签':'应用标签筛选'}" onclick="applyTagPop()">应用</button></div>`,440);
}
function searchTagPop(q){S.pop.query=q;document.getElementById('tag-pop-options').innerHTML=tagPopOptions(q);}
function assetMenu(e,i){e.preventDefault?.();if(!assets[i])return;if(!S.selected.includes(i))S.selected=[i];S.pop={mode:'menu'};const anchor={getBoundingClientRect:()=>({left:e.clientX||1000,bottom:e.clientY||250})};mountPop(anchor,`<div class="popover-head">${S.selected.length>1?'所选 '+S.selected.length+' 项':esc(assets[i].name)}</div><button class="option" onclick="closePop();openPreview(${i})">${icon('eye')}预览</button><button class="option" onclick="closePop();packageDialog()">${icon('download')}导出交付清单</button><button class="option" onclick="closePop();showDetailTab('info');openTagEditor(document.querySelector('.tag-add')||document.querySelector('.info-head'))">${icon('tag')}编辑标签</button>`,240);}

function dialog(title,text,cta='确认',ssh=false){closePop();document.getElementById('modal').innerHTML=`<div class="dialog-backdrop" onclick="if(event.target===this)document.getElementById('modal').innerHTML=''"><section class="dialog" role="dialog" aria-modal="true" aria-label="${title}"><div class="between"><h2>${title}</h2><button class="icon-only" aria-label="关闭对话框" onclick="document.getElementById('modal').innerHTML=''">×</button></div><p>${text}</p>${ssh?'<div class="dialog-label">节点名称</div><input aria-label="节点名称" value="DGX Spark"><div class="dialog-label">SSH 地址</div><input aria-label="SSH 地址" value="team-node.example"><div class="dialog-label">连接身份</div><select><option>从本地实例凭据存储选择</option></select>':''}<div class="tiny muted">界面原型 · 操作为演示</div><div class="dialog-actions"><button onclick="document.getElementById('modal').innerHTML=''">取消</button><button class="primary" onclick="document.getElementById('modal').innerHTML='';toast('操作已在原型中确认')">${cta}</button></div></section></div>`;}
function toast(t){let el=document.getElementById('toast');el.textContent=t;el.classList.remove('hidden');clearTimeout(window.toastTimer);window.toastTimer=setTimeout(()=>el.classList.add('hidden'),2600);}
function zoom(d){S.zoom=Math.max(30,Math.min(300,S.zoom+d));updateTransform();}
function resetPreview(){S.zoom=100;S.rotation=0;S.panX=0;S.panY=0;updateTransform();}
function updateTransform(){let el=document.getElementById('preview-art');if(el)el.style.transform=`translate(${S.panX||0}px,${S.panY||0}px) scale(${S.zoom/100}) rotate(${S.rotation}deg)`;let zl=document.getElementById('zoom-label');if(zl)zl.textContent=S.zoom+'%';}
function setAnnotationTool(tool){
 if(!allowProjectWrite())return;
 S.regionDraft=null;
 S.annotationTool=S.annotationTool===tool?'':tool;
 shell();
}

function locateAnnotation(index){
 const version=currentVersion(),number=index+1;
 if(!S.preview){openPreview();S.previewVersion=version;loadAnnotations();}
 S.compare=false;S.insTab='comments';S.annotationTool='';
 S.focusedAnnotation={key:versionKey(),number};
 if(innerWidth<=760)uiPanels.details=false;
 shell();
 const stage=document.getElementById('preview-stage'),marker=document.querySelector('.region-pin[data-number="'+number+'"]');
 if(!stage||!marker)return;
 S.zoom=Math.max(100,S.zoom);updateTransform();
 const viewport=stage.getBoundingClientRect(),box=marker.getBoundingClientRect();
 S.panX=(S.panX||0)+viewport.left+viewport.width/2-box.left-box.width/2;
 S.panY=(S.panY||0)+viewport.top+viewport.height/2-box.top-box.height/2;
 updateTransform();marker.focus({preventScroll:true});
}

function bindPreview(){
 bindPreview.editorObserver?.disconnect();
 bindPreview.editorTransform?.disconnect();
 const stage=document.getElementById('preview-stage'),artEl=document.getElementById('preview-art');
 if(!stage||!artEl)return;
 renderRawChannelPreview();
 const editor=stage.querySelector('.region-editor'),pending=artEl.querySelector('.region-draft');
 if(editor&&pending){
  const position=()=>{
   const s=stage.getBoundingClientRect(),r=pending.getBoundingClientRect(),w=editor.offsetWidth,h=editor.offsetHeight;
   const below=r.bottom-s.top+8,above=r.top-s.top-h-8;
   editor.style.left=Math.max(8,Math.min(s.width-w-8,r.left-s.left))+'px';
   editor.style.top=Math.max(8,Math.min(s.height-h-8,below+h<=s.height-8?below:above))+'px';
  };
  position();
  bindPreview.editorObserver=new ResizeObserver(position);
  bindPreview.editorObserver.observe(stage);bindPreview.editorObserver.observe(editor);
  bindPreview.editorTransform=new MutationObserver(position);
  bindPreview.editorTransform.observe(artEl,{attributes:true,attributeFilter:['style']});
 }
 stage.addEventListener('wheel',event=>{
  if(editor)return;
  event.preventDefault();
  const r=stage.getBoundingClientRect(),x=event.clientX-(r.left+r.width/2),y=event.clientY-(r.top+r.height/2),old=S.zoom;
  S.zoom=Math.max(30,Math.min(300,S.zoom+(event.deltaY<0?10:-10)));
  S.panX=x-(x-(S.panX||0))*S.zoom/old;S.panY=y-(y-(S.panY||0))*S.zoom/old;
  updateTransform();
 },{passive:false});
 stage.onpointerdown=event=>{
  if(event.button!==0||!event.isPrimary||editor||event.target.closest('button,textarea,form'))return;
  const drawing=!!S.annotationTool;
  if(drawing&&!artEl.contains(event.target))return;
  const box=artEl.getBoundingClientRect(),start={x:event.clientX,y:event.clientY},pan={x:S.panX||0,y:S.panY||0};
  const clamp=value=>Math.min(1,Math.max(0,value));
  const region=end=>{
   const x=clamp((start.x-box.left)/box.width),y=clamp((start.y-box.top)/box.height);
   const x2=clamp((end.clientX-box.left)/box.width),y2=clamp((end.clientY-box.top)/box.height);
   return {x:Math.min(x,x2),y:Math.min(y,y2),w:Math.abs(x2-x),h:Math.abs(y2-y)};
  };
  const outline=drawing?document.createElement('div'):null;
  if(outline){outline.className='annotation region-draft';outline.style.cssText=regionStyle(region(event));artEl.appendChild(outline);}
  event.preventDefault();stage.setPointerCapture(event.pointerId);
  stage.onpointermove=end=>{
   if(end.pointerId!==event.pointerId)return;
   if(outline)outline.style.cssText=regionStyle(region(end));
   else{S.panX=pan.x+end.clientX-start.x;S.panY=pan.y+end.clientY-start.y;updateTransform();}
  };
  const finish=end=>{
   if(end.pointerId!==event.pointerId)return;
   stage.onpointermove=stage.onpointerup=stage.onpointercancel=stage.onlostpointercapture=null;
   if(stage.hasPointerCapture(event.pointerId))stage.releasePointerCapture(event.pointerId);
   outline?.remove();
   if(!drawing||end.type!=='pointerup')return;
   const rect=region(end);
   if(rect.w*box.width<4||rect.h*box.height<4||!allowProjectWrite())return;
   S.regionDraft={key:versionKey(),rect,text:''};S.annotationTool='';
   shell();document.getElementById('region-feedback')?.focus({preventScroll:true});
  };
 stage.onpointerup=stage.onpointercancel=stage.onlostpointercapture=finish;
 };
}
function toggleOverlay(){let area=document.querySelector('.compare-area');let on=area.dataset.overlay==='true';area.dataset.overlay=String(!on);if(!on){area.style.position='relative';area.style.display='block';area.querySelectorAll('.compare-half').forEach((el,i)=>{el.style.cssText=`position:absolute;inset:0;opacity:${i?.5:1};pointer-events:none;`;});}else shell();}
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(document.getElementById('modal').innerHTML){document.getElementById('modal').innerHTML='';return;}if(S.pop){closePop();return;}if(S.preview)closePreview();}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();document.querySelector('.app-search input').focus();}if(e.code==='Space'&&!document.activeElement.matches('input, textarea, select, button, a, [role=button], [contenteditable=true]')&&S.view==='library'&&!S.preview){e.preventDefault();openPreview();}});
document.addEventListener('pointerdown',e=>{if(S.pop&&!e.target.closest('.popover')&&!e.target.closest('.filterbar')&&!e.target.closest('.tag-add')&&!e.target.closest('[data-library-switch]'))closePop();});
window.gs={state:S,setEdition,packageDialog,buildManifest,importManifest,getAssets:()=>structuredClone(assets),setView,setTarget,openPreview,closePreview,startDemoInstall(){if(isStudio())return false;S.installations[S.target].running=true;shell();return true;},openTagsFilter(){openFilter('tags',document.querySelector('[aria-label="按标签筛选"]'));},setDemoFilter(){S.filters.tags=['森林阵营'];S.filters.logic='all';S.filters.status='已发布';S.view='library';shell();},reset(){location.reload();}};
// These are two previews of isolated deployments, not a network switch.
const cloudCapabilities=[
  ['图像生成','FLUX.1-schnell','文本 → 候选图','固定 Pipeline · 方案待部署验证'],
  ['图像编辑','Qwen-Image-Edit','参考图 + 指令 → 新候选','独立云端 GPU · 方案待部署验证'],
  ['描述与标签','多模态模型适配器','描述 / 分类 / 团队标签','按实例配置 · 方案待部署验证']
];
function setEdition(edition){
  if(currentAssetLibrary().id!=='sylva'||!['studio','local'].includes(edition)||edition===S.edition)return;
  closePop();document.getElementById('modal').innerHTML='';document.getElementById('toast').classList.add('hidden');
  editionStores[S.edition]={assets:structuredClone(assets),tags:structuredClone(tagGroups),state:structuredClone({...S,pop:null})};
  const currentView=S.view==='tags'?'library':S.view;
  const saved=editionStores[edition];
  const next=saved||{assets:structuredClone(editionSeed.assets),tags:structuredClone(editionSeed.tags),state:{...structuredClone(editionSeed.state),view:currentView,edition,target:edition==='studio'?'cloud':'local',cloudCapability:0,installations:{...structuredClone(editionSeed.state.installations),cloud:{running:false,model:'图像生成'}}}};
  assets=structuredClone(next.assets);tagGroups=structuredClone(next.tags);
  for(const key of Object.keys(S))delete S[key];Object.assign(S,structuredClone(next.state),{edition,pop:null});
  shell();document.querySelector('.workspace-body')?.scrollTo(0,0);
}
function selectCloudCapability(index){if(!isStudio())return;S.cloudCapability=index;shell();}
function cloudModels(){return toolbar('模型中心 / 限额体验',`<button onclick="cloudEnvironment()">${icon('doc')}环境说明</button>`)+`<div class="filterbar"><button class="active">创空间预置能力</button><span class="spacer"></span><span class="badge">部署配置示例</span></div><div class="hardware-strip"><div><span>执行位置</span>创空间独立云端</div><div><span>算力</span>每项目 3 次任务 · 并发 1</div><div><span>运行数据</span>100 MiB · 24 小时</div><div><span>连接方式</span>不接入私人设备</div></div><div class="workspace-body"><table class="list-table"><thead><tr><th style="width:28%">预置能力</th><th style="width:28%">输入与产物</th><th style="width:28%">状态</th><th>操作</th></tr></thead><tbody>${cloudCapabilities.map((r,i)=>`<tr class="${S.cloudCapability===i?'selected':''}" onclick="selectCloudCapability(${i})"><td>${r[0]}<div class="tiny muted">${r[1]}</div></td><td class="tiny muted">${r[2]}</td><td><span class="badge">原型方案预览</span></td><td><button class="small-link" onclick="event.stopPropagation();selectCloudCapability(${i});creativeTask()">任务预览</button></td></tr>`).join('')}</tbody></table><div class="main-section-title">在线体验流程</div><div style="padding:0 12px"><div class="log-row">PNG / UI → 生成或编辑 → 检查修复 → 候选版本</div><div class="log-row">少量真实核心任务为开发目标；当前页面演示操作与额度变化</div></div><div class="feature-shortcuts"><button onclick="featureDetail('models')">本机模型安装 <span class="feature-state local">需私有部署</span></button><button onclick="featureDetail('ssh')">SSH 远程部署 <span class="feature-state preview">方案预览</span></button></div></div><div class="main-foot">原型展示配置与任务流程；未运行真实推理<span class="spacer"></span>模型与算力独立部署</div>`;}
function cloudModelInspector(){const r=cloudCapabilities[S.cloudCapability];return `<aside class="inspector"><header class="info-head">能力配置<span class="badge">设计示例</span></header><div class="info-scroll"><div class="info-name">${r[0]}</div><div class="info-meta">${r[1]}</div><div class="divider"></div>${[['运行实例','studio-demo'],['执行位置','本实例预置能力'],['数据范围','当前项目 · 限额保存'],['安装方式','由维护者预置']].map(([k,v])=>`<div class="info-row"><span>${k}</span><span>${v}</span></div>`).join('')}<div class="info-label">上线前检查</div>${[['算力与模型','固定模型、配置和独立云端资源'],['真实生成 / 编辑','运行样例并记录日志与耗时'],['版本登记','输出进入候选区并保留来源'],['Godot 检查','使用本实例的示例工程']].map((x,i)=>`<div class="install-step"><span class="step-number">${i+1}</span><div>${x[0]}<div class="tiny muted">${x[1]}</div></div></div>`).join('')}<div class="divider"></div><p class="tiny muted" style="line-height:1.9">本地与 SSH 模型安装属于私有部署版。点击下方入口查看私有安装方案与开发状态。</p><button class="small-link" onclick="localFeatures()">查看私有部署功能与状态 ↗</button></div><footer class="info-actions"><button class="primary" onclick="creativeTask()">预览创作任务</button></footer></aside>`;}
function cloudEnvironment(){openQuota();}
function creativeTask(kind='image'){if(!isStudio()){featureDetail('acp');return;}if(kind==='organize'){if(!allowProjectWrite())return;openExperienceDialog('AI 整理方案预览','<p>读取所选资源和项目规范，预览命名、描述、分类和标签变更，再由用户确认应用。共享样本的整理信息保存到项目增量，源文件保持原版本。</p><div class="quota-summary"><div class="quota-row"><span>作用范围</span><span>当前选择的 '+S.selected.length+' 项资源</span></div><div class="quota-row"><span>输出</span><span>可逐项确认的元数据变更清单</span></div><div class="quota-row"><span>当前状态</span><span>方案预览 · 未执行真实 AI</span></div></div>','<button class="primary" onclick="closeDialog();setView(\'models\')">查看预置模型能力</button>');return;}openTaskPreview(kind);}
function engineExport(){if(isStudio())dialog('下载 Godot 工程包','交付内容包含发布资源、依赖、导入配置与独立 Godot 示例工程。由用户下载后自行在本地打开；此原型仅演示交付入口。','预览交付清单');else toast('原型演示：在私有 Godot 工程中定位资产');}
function packageDialog(){
  closePop();document.getElementById('modal').innerHTML=`<div class="dialog-backdrop"><section class="dialog package-dialog" role="dialog" aria-modal="true" aria-label="手动交付包"><div class="between"><h2>手动交付包</h2><button class="icon-only" aria-label="关闭对话框" onclick="document.getElementById('modal').innerHTML=''">×</button></div><p>从当前实例导出，在另一实例手动导入。接收方创建新候选，保留来源并重新检查。</p><div class="package-summary"><div class="info-row"><span>当前实例</span><span>${instanceId()} · ${editionLabel()}</span></div><div class="info-row"><span>已选资源</span><span>${S.selected.length} 项 · 按指定版本</span></div><div class="info-row"><span>导入策略</span><span>新 ID / V1 草稿 · 不覆盖既有发布</span></div><div class="info-row"><span>连接与凭据</span><span>不包含</span></div></div><div class="package-actions"><button class="outline" onclick="downloadManifest()">${icon('download')}导出示例清单</button><button class="primary" onclick="document.getElementById('manifest-file').click()">${icon('upload')}导入示例清单</button></div><input id="manifest-file" type="file" accept="application/json,.json" hidden onchange="readManifestFile(this.files[0])"><p class="tiny muted">原型只传递带校验的 JSON 资源元数据，不包含源文件。正式交付包为含源文件、依赖与哈希清单的 ZIP。</p><div id="package-result" class="tiny accent" role="status"></div></section></div>`;
}
async function prototypeHash(bytes){
 if(!crypto.subtle)return window.sha256(bytes);
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
function recordHash(record){return prototypeHash(new TextEncoder().encode(JSON.stringify(record)));}
async function buildManifest(selection=S.selected){
  const selected=selection.map(i=>({a:structuredClone(assets[i]),version:i===S.selected[0]?currentVersion():assets[i].version}));
  const payload={schema:'gamesparker.prototype-manifest/v1',sourceInstanceId:instanceId(),bundleId:prototypeUuid(),createdAt:new Date().toISOString(),assets:[]};
  for(const {a,version} of selected){const record={sourceId:a.id,sourceVersion:version,name:a.name,type:a.type,format:a.format,kind:a.kind,dim:a.dim,tags:a.tags,rating:a.rating};payload.assets.push({...record,sha256:await recordHash(record)});}
  return payload;
}
async function downloadManifest(){const data=await buildManifest(),blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='GameSparker-'+data.sourceInstanceId+'-manifest.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);const result=document.getElementById('package-result');if(result)result.textContent='已导出示例清单；请在另一实例手动选择导入。';}
async function readManifestFile(file){if(!file)return;const result=document.getElementById('package-result');try{if(file.size>1024*1024)throw Error('示例清单不可超过 1 MB');const count=await importManifest(JSON.parse(await file.text()));document.getElementById('modal').innerHTML='';toast(count?'已导入 '+count+' 项新候选':'相同来源与内容已导入，未重复创建');}catch(e){if(result)result.textContent='导入失败：'+e.message;}}
async function importManifest(payload){
  if(payload?.schema!=='gamesparker.prototype-manifest/v1'||!['studio-demo','dgx-private'].includes(payload.sourceInstanceId)||!Array.isArray(payload.assets)||!payload.assets.length||payload.assets.length>100)throw Error('清单格式不正确');
  const targetEdition=S.edition,targetInstance=instanceId(),knownKinds=new Set(editionSeed.assets.map(a=>a.kind)),knownFormats=new Set([...editionSeed.assets.map(a=>a.format),'JPEG','WEBP']);
  if(payload.sourceInstanceId===targetInstance)throw Error('请选择来自另一实例的示例清单');
  const textOK=x=>typeof x==='string'&&x.length>0&&x.length<=100&&!/[<>"'\x60\\&\x00-\x1f]/.test(x);
  const allowed=['sourceId','sourceVersion','name','type','format','kind','dim','tags','rating','sha256'];const checked=[];
  for(const r of payload.assets){
    if(!r||Object.keys(r).some(k=>!allowed.includes(k))||!/^[-A-Z0-9]{1,70}$/.test(r.sourceId)||!/^V\d{1,5}$/.test(r.sourceVersion)||!textOK(r.name)||!typeNames.includes(r.type)||!knownFormats.has(r.format)||!knownKinds.has(r.kind)||!textOK(r.dim)||!Array.isArray(r.tags)||r.tags.length>30||!r.tags.every(textOK)||!Number.isInteger(r.rating)||r.rating<0||r.rating>5)throw Error('资源字段不符合原型清单规范');
    const record={sourceId:r.sourceId,sourceVersion:r.sourceVersion,name:r.name,type:r.type,format:r.format,kind:r.kind,dim:r.dim,tags:r.tags,rating:r.rating};
    if(await recordHash(record)!==r.sha256)throw Error('资源清单校验失败');checked.push({...record,sha256:r.sha256});
  }
  if(S.edition!==targetEdition)throw Error('预览环境已切换，请在目标环境重新导入');
  const existing=new Set(assets.map(a=>a.originKey).filter(Boolean)),incoming=[];
  for(const r of checked){const originKey=payload.sourceInstanceId+':'+r.sourceId+':'+r.sourceVersion+':'+r.sha256;if(existing.has(originKey))continue;existing.add(originKey);const a=mk('PKG-'+prototypeUuid().slice(0,8).toUpperCase(),r.name,r.kind,r.type,r.format,'V1','草稿',[...r.tags],r.dim,r.rating);a.originKey=originKey;a.origin={instance:payload.sourceInstanceId,asset:r.sourceId,version:r.sourceVersion};a.size='JSON 元数据（原型清单）';a.description='手动导入候选 · 来源 '+payload.sourceInstanceId+' / '+r.sourceId+' '+r.sourceVersion;incoming.push(a);}
  if(!incoming.length)return 0;const incomingBytes=new TextEncoder().encode(JSON.stringify(incoming)).length;assertProjectWrite(incomingBytes,false);const first=assets.length;const updatedAt=Date.now();incoming.forEach(a=>{a._project=true;a.updatedAt=updatedAt;a.projectVersions=[{id:'V1',status:'草稿',at:'刚刚',note:'手动导入示例清单'}];});if(isStudio())S.experience.bytes+=incomingBytes;assets.push(...incoming);S.view='library';S.preview=false;S.scope='全部资源';S.query='';S.filters=structuredClone(editionSeed.state.filters);S.selected=[first];S.insTab='info';shell();return incoming.length;
}



function legacy_app_compareDetail(){const a=active();return toolbar(a.name+' / 版本对比',`<span class="badge">${S.version} ↔ ${a.version}</span><button onclick="S.compare=false;shell()">返回资源预览</button><button onclick="closePreview()">${icon('close')}返回资源库</button>`)+`<div class="preview-toolbar"><span class="tiny muted">所选历史版与当前资源版本</span><span class="spacer"></span><button onclick="toggleOverlay()">${icon('eye')}叠加</button><button onclick="dialog('取回历史文件','按所选版本下载源文件及交付物，保留来源版本。','下载文件')">${icon('download')}取回文件</button></div><div class="compare-area" id="compare-area"><section class="compare-half"><div class="compare-label">${S.version}<span class="badge blue">${S.version==='V3'&&a.id==='AST-0241'?'Godot 当前采用':'所选历史版'}</span></div><div class="compare-art">${art(a.kind,S.version==='V3'||S.version==='V2'?3:4)}</div></section><section class="compare-half"><div class="compare-label">${a.version}${statusBadge(a.status)}</div><div class="compare-art">${art(a.kind,4)}</div></section></div><div class="main-foot">${a.id}<span class="spacer"></span>恢复历史内容时创建新版本</div>`;}

function payloadEmpty(){return "";}
function currentVersion(){if(S.preview)return S.previewVersion||active().version;if(S.view==='team')return teamSelected()?.version||active().version;return active().version;}
function contextAsset(){const a=active();let out={...a,version:currentVersion()};if(S.view==='team'){const r=teamSelected();if(r)Object.assign(out,{status:r.status,author:r.owner,_check:r.check});}else if(S.preview){const r=resourceVersions().find(r=>r[0]===out.version);if(r)out.status=r[1]==='Godot 采用'||r[1]==='历史版本'?'历史版本':r[1];}return out;}
function versionKey(){return active().id+':'+currentVersion();}
function loadAnnotations(){S.annotationSets||={};S.annotations=S.annotationSets[versionKey()]||=[];S.resolvedVersions||={};}
function seededComments(){return active().id==='AST-0241'&&currentVersion()==='V4';}
function commentCount(){return (seededComments()?2:0)+(S.annotationSets?.[versionKey()]?.length||0);}
function legacy_app_openPreview(i=S.selected[0]){if(!assets[i])return;const version=S.view==='team'?teamRows.find(r=>r[7]===i)?.[2]:assets[i].version;S.gridScroll=document.querySelector('#library-scroll')?.scrollTop||0;S.selected=[i];S.preview=true;S.view='library';S.insTab='info';S.zoom=100;S.rotation=0;S.panX=0;S.panY=0;S.previewVersion=version||active().version;S.compare=false;S.annotationTool='';loadAnnotations();closePop();shell();}
function nextAsset(d){const ids=results().map(r=>r.i);if(!ids.length)return;const n=ids.indexOf(S.selected[0]);S.selected=[ids[(n+d+ids.length)%ids.length]];S.previewVersion=active().version;S.version=resourceVersions().find(r=>r[0]!==active().version)?.[0]||active().version;S.compare=false;S.annotationTool='';S.panX=0;S.panY=0;S.zoom=100;S.rotation=0;loadAnnotations();shell();}
function openVersions(){if(!S.preview)openPreview(S.selected[0]);S.view='library';S.preview=true;S.insTab='versions';const older=resourceVersions().find(r=>r[0]!==active().version);S.version=active().id==='AST-0241'?'V3':older?.[0]||active().version;S.compare=false;closePop();shell();}
function legacy_app_chooseVersion(v){if(S.compare&&v===active().version){toast('当前资源版固定在右侧，请选择另一版本进行对比');return;}S.version=v;S.previewVersion=v;loadAnnotations();shell();}
function legacy_app_startComparison(){const other=resourceVersions().find(r=>r[0]!==active().version);if(!other){toast('至少需要两个不同版本才能对比');return;}if(S.version===active().version)S.version=other[0];S.compare=!S.compare;shell();}
function legacy_app_versionPanel(){const a=active(),records=resourceVersions(),viewed=currentVersion();return '<div class="info-name">'+a.name+'</div><div class="info-meta">'+a.id+' · '+records.length+' 个版本</div><div class="version-actions"><button class="primary" onclick="versionDraftDialog()">'+icon('upload')+'上传新版本</button><button class="outline" onclick="startComparison()">'+icon('split')+(S.compare?'退出对比':'与当前版对比')+'</button></div>'+(S.compare?'<div class="version-context">对比：'+S.version+' ↔ 当前 '+a.version+'<p class="tiny muted">点击其他历史版本可更换左侧对比内容。</p></div>':'<div class="version-context">正在查看 '+viewed+(viewed===a.version?' · 当前版本':' · 历史版本')+'</div>')+records.map(r=>{const chosen=S.compare?[S.version,a.version].includes(r[0]):viewed===r[0];return '<div class="detail-version '+(chosen?'active':'')+'" tabindex="0" role="button" aria-label="查看'+r[0]+'版本" aria-pressed="'+chosen+'" onclick="chooseVersion(\''+r[0]+'\')" onkeydown="if(event.key===\'Enter\'){chooseVersion(\''+r[0]+'\')}"><div class="row">'+(S.compare?'<span class="badge '+(chosen?'blue':'')+'">'+(r[0]===a.version?'当前':r[0]===S.version?'对比':'历史')+'</span>':'')+'<div class="version-thumb">'+art(a.kind,r[0]==='V2'||r[0]==='V3'?3:4)+'</div><div><strong>'+r[0]+'</strong><div class="tiny muted">'+r[1]+'</div></div></div><div class="info-row"><span>创建者</span><span>'+a.author+'</span></div><div class="info-row"><span>时间</span><span>'+r[2]+'</span></div><p class="tiny muted">'+r[3]+'</p>'+(!S.compare&&chosen&&r[0]!==a.version?'<button class="small-link" onclick="event.stopPropagation();restoreDraftDialog()">'+icon('history')+'基于 '+r[0]+' 恢复新候选</button>':'')+'</div>';}).join('')+'<div class="divider"></div><button class="small-link" onclick="restoreDraftDialog()">'+icon('history')+'基于历史版恢复</button>';}
function legacy_app_comments(){loadAnnotations();const key=versionKey(),ver=currentVersion(),seed=seededComments(),resolved=S.resolvedVersions[key];return `<div class="info-name">${active().name}</div><div class="info-meta">${ver} · 批注绑定此版本</div>${seed?`<div class="comment ${resolved?'comment-resolved':''}"><div class="comment-title"><span class="comment-marker">1</span><span>林青</span><span class="spacer"></span><span class="muted tiny">10:18</span></div><p>额部标记请与角色设定保持一致，检查缩小后的识别度。</p><div class="comment-footer"><button class="small-link" onclick="locateAnnotation(0)">定位区域</button><button class="small-link" onclick="resolveComment()">${resolved?'重新打开':'标记已解决'}</button></div></div><div class="comment"><div class="comment-title"><span class="comment-marker" style="background:#8caab3">2</span><span>陆川</span><span class="spacer"></span><span class="muted tiny">10:25</span></div><p>保留披风的绿色层次，头像裁切后仍需可读。</p><button class="small-link" onclick="locateAnnotation(1)">定位区域</button></div>`:''}${!seed&&!S.annotations.length?'<p class="tiny muted" style="margin:15px 0">此版本尚无批注。</p>':''}${S.annotations.map((r,i)=>`<div class="comment"><div class="comment-title"><span class="comment-marker">${i+(seed?3:1)}</span><span>林青 · 刚刚</span></div><p>区域批注，绑定 ${r.asset} ${r.version}。</p></div>`).join('')}<div class="comment"><div class="info-label">新增批注</div><textarea placeholder="输入反馈，或先在画布上标记区域" aria-label="新增批注" style="width:100%;height:75px"></textarea><button class="primary" style="margin-top:8px" onclick="toast('批注已关联 ${ver}（原型演示）')">发送批注</button></div>`;}
function openTagEditor(anchor){const union=[...new Set(S.selected.flatMap(i=>assets[i].tags))],counts=Object.fromEntries(union.map(t=>[t,S.selected.filter(i=>assets[i].tags.includes(t)).length]));S.pop={mode:'edit',key:'tags',anchor,draft:union,initial:union,counts,actions:{},group:'全部'};drawTagsPop();}
function tagState(t){const p=S.pop;if(p.mode!=='edit')return p.draft.includes(t)?'all':'none';if(p.actions[t])return p.actions[t]==='add'?'all':'none';return !p.counts[t]?'none':p.counts[t]===S.selected.length?'all':'mixed';}
function tagPopOptions(q=''){
 const html=Object.entries(tagGroups).map(([group,tags])=>{
  const visible=tags.filter(t=>t.toLowerCase().includes(q.trim().toLowerCase()));
  if(!visible.length)return '';
  return `<div class="tag-group"><div class="tag-group-title">${esc(group)}</div>${visible.map(t=>{
   const state=tagState(t);
   return `<button class="tag-option ${state!=='none'?'active':''} ${state==='mixed'?'mixed':''}" aria-pressed="${state==='mixed'?'mixed':state==='all'}" data-tag="${esc(t)}" onclick="toggleDraftTag(this.dataset.tag)">${state==='all'?'✓ ':state==='mixed'?'− ':''}${esc(t)}</button>`;
  }).join('')}</div>`;
 }).join('');
 return html||'<p class="empty-note">没有匹配的标签</p>';
}
function toggleDraftTag(t,exclude=false){const p=S.pop;if(p.mode==='edit'&&!exclude){const state=tagState(t);if(state==='mixed'){p.actions[t]='add';}else if(state==='all'){p.actions[t]='remove';}else if(p.counts[t]&&p.counts[t]<S.selected.length){delete p.actions[t];}else{p.actions[t]='add';}p.draft=[...new Set(p.initial.filter(n=>p.actions[n]!=='remove').concat(Object.keys(p.actions).filter(n=>p.actions[n]==='add')))];}else{const key=exclude?'exclude':'draft';p[key]=p[key].includes(t)?p[key].filter(n=>n!==t):[...p[key],t];}drawTagsPop();}
function applyTagPop(){const p=S.pop;if(p.mode==='edit'&&!allowProjectWrite())return;if(p.mode==='edit'){for(const i of S.selected){for(const [t,op] of Object.entries(p.actions)){if(op==='add'&&!assets[i].tags.includes(t))assets[i].tags.push(t);if(op==='remove')assets[i].tags=assets[i].tags.filter(n=>n!==t);}}}else{S.filters.tags=[...p.draft];S.filters.exclude=[...p.exclude];S.filters.logic=p.logic;}closePop();shell();}

function sourceFileAction(){if(retrieveImportedFile(active()))return;if(isStudio())dialog("下载源文件","按当前资源版本下载源文件。浏览器不会启动本地制作软件，本原型仅演示入口。","下载文件");else toast("界面演示：通过本地执行器在制作软件中打开源文件");}

// Asset dates are fixed demo metadata, independent of the viewer clock.
const DEMO_DATE_ANCHOR=Date.UTC(2026,10,18,2,32);
function demoUpdatedAt(a,i){return a._project?DEMO_DATE_ANCHOR+(i+1)*60000:DEMO_DATE_ANCHOR-i*86400000;}
function toggleAssetSelection(i){selectAsset(i,{ctrlKey:true});}
function clearSelection(){S.selected=[];S.insTab="info";shell();}
function selectVisibleAssets(){S.selected=results().map(r=>r.i);S.insTab="info";shell();}
function loadSmart(index){const saved=S.saved[index];if(!saved||typeof saved==="string"){toast("此集合没有保存条件，请重新保存");return;}Object.assign(S,{scope:saved.scope,query:saved.query,filters:structuredClone(saved.filters),sort:saved.sort,view:"library",preview:false,compare:false});const visible=new Set(results().map(r=>r.i));S.selected=S.selected.filter(i=>visible.has(i));closePop();shell();toast("已应用集合："+saved.name);}
