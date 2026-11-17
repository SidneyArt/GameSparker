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
 const sourceId=a.origin?.asset||a.id;
 if(a.type==='策划设计')return DIRECTORY_ROOT+'/design/'+(sourceId==='AST-0260'?'characters':'game_design');
 if(a.type==='2D 角色原画'||a.type==='3D 角色资源')return DIRECTORY_ROOT+'/source/characters/'+(['AST-0345','AST-0249'].includes(sourceId)?'forest_warden':'forest_guardian');
 if(a.type==='UI 资源')return DIRECTORY_ROOT+'/source/ui/'+(a.kind==='hero'?'portraits':a.kind==='icons'?'icons':'panels');
 if(a.type==='Tilemap')return DIRECTORY_ROOT+'/source/tilemaps/forest';
 if(a.type==='2D 场景'||a.type==='3D 场景与道具')return DIRECTORY_ROOT+'/source/environments/'+(a.kind==='box'||sourceId==='AST-0322'?'ruins':'forest');
 return DIRECTORY_ROOT+'/references/inbox';
}

function assetSourcePath(a,index=0){
 const stableId=String(a.id||'asset_'+index).toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');
 const role=DIRECTORY_ASSET_NAMES[a.id]||({hero:'character_art',ui:'ui_panel',icons:'icon_atlas',tile:'tileset',doc:'design_document',map:'environment_art',helmet:'character_model',box:'environment_model'}[a.kind])||'asset';
 const format=String(a.format||'bin').toLowerCase().replace(/[^a-z0-9]/g,'')||'bin';
 return assetDirectoryPath(a)+'/'+role+'_'+stableId+'.'+format;
}

function directoryTree(){
 const paths=new Set([DIRECTORY_ROOT,DIRECTORY_ROOT+'/design',DIRECTORY_ROOT+'/source',DIRECTORY_ROOT+'/exports',DIRECTORY_ROOT+'/exports/godot',DIRECTORY_ROOT+'/exports/unity',DIRECTORY_ROOT+'/exports/unreal',DIRECTORY_ROOT+'/references']);
 assets.forEach(a=>{const parts=assetDirectoryPath(a).split('/');for(let i=1;i<=parts.length;i++)paths.add(parts.slice(0,i).join('/'));});
 const rank={design:0,source:1,exports:2,references:3,game_design:0,characters:1,environments:2,ui:3,tilemaps:4,godot:0,unity:1,unreal:2};
 return [...paths].sort((a,b)=>{const parentA=a.slice(0,a.lastIndexOf('/')),parentB=b.slice(0,b.lastIndexOf('/'));if(parentA===parentB){const x=a.split('/').at(-1),y=b.split('/').at(-1);return (rank[x]??10)-(rank[y]??10)||x.localeCompare(y);}return a.localeCompare(b);});
}

function directoryChildren(path){return directoryTree().filter(p=>p!==path&&p.slice(0,p.lastIndexOf('/'))===path);}
function directoryContains(path,a){const p=assetDirectoryPath(a);return p===path||p.startsWith(path+'/');}
function directoryCount(path){return assets.filter(a=>directoryContains(path,a)).length;}
function directoryScopeActive(){return S.scope===DIRECTORY_ROOT||S.scope.startsWith(DIRECTORY_ROOT+'/');}
function directoryResults(rows){return directoryScopeActive()?rows.filter(({a})=>directoryContains(S.scope,a)):rows;}
function directoryExpanded(path){S.directoryExpanded??={[DIRECTORY_ROOT]:true,[DIRECTORY_ROOT+'/design']:true,[DIRECTORY_ROOT+'/source']:true};return !!S.directoryExpanded[path];}
function directoryToggle(path){if(!directoryTree().includes(path))return;const expanded=directoryExpanded(path);S.directoryExpanded[path]=!expanded;shell();}

function directorySetScope(path){
 if(!directoryTree().includes(path)){toast('目录不存在');return false;}
 S.scope=path;S.view='library';S.preview=false;S.compare=false;S.returnContext=null;
 const parts=path.split('/');for(let i=1;i<parts.length;i++){S.directoryExpanded??={};S.directoryExpanded[parts.slice(0,i).join('/')]=true;}
 if(typeof uiPanels!=='undefined'){uiPanels.navigation=false;uiPanels.details=false;}
 closePop();shell();return true;
}

function directoryNode(path,depth=0){
 const children=directoryChildren(path),expanded=directoryExpanded(path),selected=S.scope===path&&S.view==='library',name=path.split('/').at(-1),count=directoryCount(path);
 return '<div class="directory-item"><div class="directory-row '+(selected?'active':'')+'" style="--directory-depth:'+depth+'">'+
 (children.length?'<button class="directory-chevron" aria-label="'+(expanded?'收起':'展开')+' '+path+'" aria-expanded="'+expanded+'" onclick="directoryToggle(\''+path+'\')">'+(expanded?'▾':'▸')+'</button>':'<span class="directory-chevron-placeholder"></span>')+
 '<button class="directory-select" aria-label="打开目录 '+path+'" aria-current="'+(selected?'page':'false')+'" title="'+path+'" onclick="directorySetScope(\''+path+'\')">'+icon('folder')+'<span>'+name+'</span><span class="directory-count">'+count+'</span></button></div>'+
 (children.length&&expanded?'<div class="directory-children">'+children.map(p=>directoryNode(p,depth+1)).join('')+'</div>':'')+'</div>';
}

function assetDirectoryContent(){
 return '<div class="nav-top">'+icon('folder')+'项目资源</div><div class="nav-upload"><button class="primary" onclick="experienceImport()">'+icon('upload')+'导入素材</button></div>'+
 [['全部资源','grid',assets.length],['我的收藏','bookmark',assets.filter(a=>a.mark).length],['最近添加','clock',Math.max(0,assets.length-22)]].map(([label,ic,count])=>navlink(label,ic,count,"setScope('"+label+"')",false,S.scope===label&&S.view==='library')).join('')+
 '<div class="nav-section">项目目录</div><div class="asset-directory" aria-label="项目目录">'+directoryNode(DIRECTORY_ROOT)+'</div>'+
 '<details class="nav-group"><summary>标签与整理</summary>'+navlink('标签管理','tag',undefined,"setView('tags')",false,S.view==='tags')+
 ['未分类','未标记'].map(label=>navlink(label,'folder',undefined,"setScope('"+label+"')",false,S.scope===label)).join('')+'</details>'+
 '<details class="nav-group" '+(S.saved.length?'open':'')+'><summary>智能集合'+(S.saved.length?' · '+S.saved.length:'')+'</summary>'+
 S.saved.map((n,i)=>navlink(esc(typeof n==='string'?n:n.name),'filter',undefined,'loadSmart('+i+')')).join('')+
 navlink('保存当前筛选','plus',undefined,'saveSmart()')+'</details>';
}

function directoryEmptyState(){
 if(!directoryScopeActive())return '';
 const isExport=S.scope===DIRECTORY_ROOT+'/exports'||S.scope.startsWith(DIRECTORY_ROOT+'/exports/');
 return '<div class="empty"><h2>'+(isExport?'暂无交付产物':'此目录暂无匹配资源')+'</h2><p>'+(isExport?'exports 用于归档各引擎的交付文件；当前原型仅提供交付计划。':'当前标签、搜索和类型筛选仍然生效。')+'</p>'+
 (isExport?'<button class="outline" onclick="setView(\'godot\')">打开 Godot 交付</button>':'<button class="outline" onclick="clearFilters()">清除搜索与筛选</button>')+'</div>';
}
