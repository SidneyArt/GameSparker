// Engine-neutral logical directories. This prototype never moves source files on disk.
const DIRECTORY_ROOT='game_project';
const DIRECTORY_ASSET_NAMES={
 'AST-0241':'guardian_concept','AST-0206':'character_panel','AST-0242':'guardian_face_mask',
 'AST-0188':'tundra_tileset','AST-0214':'skill_icons','AST-0260':'guardian_design',
 'AST-0310':'forest_level_concept','AST-0307':'ruins_modules','AST-0245':'guardian_portrait_candidate',
 'AST-0331':'forest_night_mood','AST-0345':'warden_concept','AST-0298':'inventory_panel',
 'AST-0190':'grass_edges_tileset','AST-0308':'ruins_pillar','AST-0249':'warden_helmet',
 'AST-0251':'item_icons','AST-0252':'combat_spec','AST-0322':'ruins_entrance_concept',
 'AST-0247':'guardian_portrait','AST-0299':'dialog_nine_patch','AST-0193':'moss_corner_tileset',
 'AST-0313':'ruins_emissive_cube','AST-0261':'concept_art_spec','AST-0218':'status_effect_atlas',
 'AST-0248':'guardian_color_study','AST-0315':'tundra_level_blockout','AST-0301':'quest_panel',
 'AST-0250':'guardian_low_poly','AST-0411':'reference_image','AST-0412':'ui_layout_sketch'
};

function assetDirectoryPath(a){
 if(a.localFile?.ownerId===a.id)return a.folder;
 const sourceId=a.origin?.asset||a.id;
 if(a.type==='策划设计')return DIRECTORY_ROOT+'/design/'+(sourceId==='AST-0260'?'characters':'game_design');
 if(a.type==='2D 角色原画'||a.type==='3D 角色资源')return DIRECTORY_ROOT+'/source/characters/'+(['AST-0345','AST-0249'].includes(sourceId)?'forest_warden':'forest_guardian');
 if(a.type==='UI 资源')return DIRECTORY_ROOT+'/source/ui/'+(a.kind==='hero'?'portraits':a.kind==='icons'?'icons':'panels');
 if(a.type==='Tilemap')return DIRECTORY_ROOT+'/source/tilemaps/forest';
 if(a.type==='2D 场景'||a.type==='3D 场景与道具')return DIRECTORY_ROOT+'/source/environments/'+(a.kind==='box'||sourceId==='AST-0322'?'ruins':'forest');
 return DIRECTORY_ROOT+'/references/inbox';
}

function assetSourcePath(a,index=0){
 if(a.localFile?.ownerId===a.id)return assetDirectoryPath(a)+'/'+a.localFile.name;
 const stableId=String(a.id||'asset_'+index).toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');
 const role=DIRECTORY_ASSET_NAMES[a.id]||({hero:'character_art',ui:'ui_panel',icons:'icon_atlas',tile:'tileset',doc:'design_document',map:'environment_art',helmet:'character_model',box:'environment_model'}[a.kind])||'asset';
 const format=String(a.format||'bin').toLowerCase().replace(/[^a-z0-9]/g,'')||'bin';
 return assetDirectoryPath(a)+'/'+role+'_'+stableId+'.'+format;
}

function directoryTree(){
 const paths=new Set([DIRECTORY_ROOT,DIRECTORY_ROOT+'/design',DIRECTORY_ROOT+'/source',DIRECTORY_ROOT+'/exports',DIRECTORY_ROOT+'/exports/godot',DIRECTORY_ROOT+'/references']);
 assets.forEach(a=>{const parts=assetDirectoryPath(a).split('/');for(let i=1;i<=parts.length;i++)paths.add(parts.slice(0,i).join('/'));});
 const rank={design:0,source:1,exports:2,references:3,game_design:0,characters:1,environments:2,ui:3,tilemaps:4,godot:0,unity:1,unreal:2};
 return [...paths].sort((a,b)=>{const parentA=a.slice(0,a.lastIndexOf('/')),parentB=b.slice(0,b.lastIndexOf('/'));if(parentA===parentB){const x=a.split('/').at(-1),y=b.split('/').at(-1);return (rank[x]??10)-(rank[y]??10)||x.localeCompare(y);}return a.localeCompare(b);});
}

function directoryParent(path){return path.substring(0,path.lastIndexOf('/'));}
function directoryChildren(path){return directoryTree().filter(p=>p!==path&&directoryParent(p)===path);}
function directoryContains(path,a){const p=assetDirectoryPath(a);return p===path||p.startsWith(path+'/');}
function directoryCount(path){return assets.filter(a=>directoryContains(path,a)).length;}
function directoryScopeActive(){return S.scope===DIRECTORY_ROOT||S.scope.startsWith(DIRECTORY_ROOT+'/');}
function assetFilteringActive(){
 return Boolean(S.query.trim()||Object.entries(S.filters).some(([key,value])=>
  key!=='logic'&&(Array.isArray(value)?value.length:value)));
}

function directoryBrowseEntries(){
 return directoryScopeActive()&&!assetFilteringActive()?directoryChildren(S.scope):[];
}

function directoryResults(rows){
 if(!directoryScopeActive())return rows;
 const scope=S.scope;
 if(assetFilteringActive())return rows.filter(({a})=>directoryContains(scope,a));
 return rows.filter(({a})=>assetDirectoryPath(a)===scope);
}
function directoryExpanded(path){S.directoryExpanded??={[DIRECTORY_ROOT]:true,[DIRECTORY_ROOT+'/design']:true,[DIRECTORY_ROOT+'/source']:true};return !!S.directoryExpanded[path];}
function directorySetScope(path,keepNavigation=false){
 if(!directoryTree().includes(path)){toast('目录不存在');return false;}
 S.directoryMode='library';S.scope=path;S.view='library';S.preview=false;S.compare=false;S.returnContext=null;
 const parts=path.split('/');for(let i=1;i<parts.length;i++){S.directoryExpanded??={};S.directoryExpanded[parts.slice(0,i).join('/')]=true;}
 if(!keepNavigation)uiPanels.navigation=false;
 if(innerWidth<=1399)uiPanels.details=false;
 closePop();shell();
 document.getElementById('library-scroll').scrollTop=0;
 return true;
}

function directorySelect(event,button){
 const path=button.dataset.directoryPath;
 const canExpand=button.parentElement.querySelector('.directory-chevron')!==null;
 // The first click redraws the tree, so use the browser's click count.
 if(canExpand&&event.detail===2&&S.scope===path){
  if(!directoryExpanded(path))directoryToggle(path);
  return;
 }
 const keepNavigation=canExpand&&event.detail>0&&event.pointerType!=='touch';
 directorySetScope(path,keepNavigation);
}

function directoryNode(path,depth=0){
 const children=directoryChildren(path),expanded=directoryExpanded(path),selected=S.scope===path&&S.view==='library',name=path.split('/').at(-1),count=directoryCount(path);
 return '<div class="directory-item"><div class="directory-row '+(selected?'active':'')+'" style="--directory-depth:'+depth+'">'+
 (children.length?'<button class="directory-chevron" aria-label="'+(expanded?'收起':'展开')+' '+path+'" aria-expanded="'+expanded+'" onclick="directoryToggle(\''+path+'\')">'+(expanded?'▾':'▸')+'</button>':'<span class="directory-chevron-placeholder"></span>')+
 '<button class="directory-select" data-directory-path="'+path+'" aria-label="打开目录 '+path+'" aria-current="'+(selected?'page':'false')+'" title="'+path+(children.length&&!expanded?' · 双击展开':'')+'" onclick="directorySelect(event,this)">'+icon('folder')+'<span>'+name+'</span><span class="directory-count" title="包含下级的资源数">'+count+'</span></button></div>'+
 (children.length&&expanded?'<div class="directory-children">'+children.map(p=>directoryNode(p,depth+1)).join('')+'</div>':'')+'</div>';
}

function assetDirectoryContent(){
 const projectName=esc(currentAssetLibrary().title);
 const heading=`<div class="nav-top project-directory-title"><button class="library-switch" data-library-switch aria-label="切换资产库，当前 ${projectName}" aria-expanded="false" title="${projectName}" onclick="librarySwitchMenu(this)">${icon('folder')}<span>${projectName}</span>${icon('down')}</button></div>`;
 if(S.directoryMode==='linked')return heading+directoryModeControl()+linkedDirectoryContent();
 return heading+'<div class="nav-upload"><button class="primary" onclick="experienceImport()">'+icon('upload')+'导入素材</button></div>'+
 [['全部资源','grid',assets.length],['我的收藏','bookmark',assets.filter(a=>a.mark).length],['最近添加','clock',Math.max(0,assets.length-22)]].map(([label,ic,count])=>navlink(label,ic,count,"setScope('"+label+"')",false,S.scope===label&&S.view==='library')).join('')+
 directoryModeControl()+'<div class="asset-directory" aria-label="资产库目录">'+directoryNode(DIRECTORY_ROOT)+'</div>'+
 '<details class="nav-group"><summary>标签与整理</summary>'+navlink('标签管理','tag',undefined,"setView('tags')",false,S.view==='tags')+
 ['未分类','未标记'].map(label=>navlink(label,'folder',undefined,"setScope('"+label+"')",false,S.scope===label)).join('')+'</details>';
}

function directoryEntry(path,layout){
 const name=esc(path.split('/').at(-1));
 const attrs=`type="button" data-folder-path="${esc(path)}" aria-label="打开文件夹 ${name}" title="双击打开 ${name}"
  onclick="if(!event.detail||event.pointerType==='touch')directorySetScope(this.dataset.folderPath)"
  ondblclick="directorySetScope(this.dataset.folderPath)"`;
 if(layout==='list')return `<tr class="library-folder-row"><td><button class="library-folder-name" ${attrs}>${icon('folder')}<strong>${name}</strong></button></td><td>文件夹</td><td colspan="3"></td></tr>`;
 return `<button class="asset library-folder-card" ${attrs}><span class="thumb library-folder-art">${icon('folder')}</span><span class="asset-caption"><strong class="asset-name">${name}</strong><span class="asset-dim">文件夹</span></span></button>`;
}

function directoryEmptyState(){
 if(assetFilteringActive()){
  return '<div class="empty"><h2>此目录及其子目录暂无匹配资源</h2><button class="outline" onclick="clearFilters()">清除搜索与筛选</button></div>';
 }
 return '<div class="empty"><h2>此文件夹为空</h2></div>';
}
