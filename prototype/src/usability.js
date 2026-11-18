const uiPanels={details:false,hidden:false,navigation:false};

function legacy_usability_shell(){
  const old=document.querySelector('.workspace-body'),scroll=old?.scrollTop||0;
  if(S.view==='library'&&!S.preview){const visible=new Set(results().map(r=>r.i));S.selected=S.selected.filter(i=>visible.has(i));}
  const app=document.getElementById('app');
  app.className=[uiPanels.details?'detail-open':'',uiPanels.hidden?'inspector-hidden':'',uiPanels.navigation?'nav-open':''].filter(Boolean).join(' ');
  app.innerHTML=appbar()+rail()+navigator()+`<main class="main" id="main">${quotaStrip()}${main()}</main>`+inspector()+`<button class="panel-backdrop" aria-label="关闭侧栏" onclick="closePanels()"></button><footer class="global-status"><span class="status-online"><i class="status-dot"></i>${isStudio()?'创空间体验项目':'DGX 私有工作区'}</span><span>${instanceId()}</span><span class="spacer"></span><span>原型 v0.5 · AI、部署与引擎操作未执行</span></footer>`;
  const next=document.querySelector('.workspace-body');if(next)next.scrollTop=scroll;
  const navTop=document.querySelector('.nav-top');
  navTop?.insertAdjacentHTML('beforeend','<button class="nav-dismiss icon-only" aria-label="关闭目录" onclick="closePanels()">×</button>');
  bindPreview();
}

function appbar(){return `<header class="appbar"><div class="brand" aria-label="GameSparker">${brandMark()}<span>GameSparker</span></div><select class="edition-select" aria-label="版本预览" title="切换独立部署的原型预览" onchange="setEdition(this.value)"><option value="studio" ${isStudio()?'selected':''}>创空间 · 限额体验</option><option value="local" ${!isStudio()?'selected':''}>DGX · 私有部署</option></select><span class="app-instance muted tiny">森屿计划</span><span class="spacer"></span><label class="app-search">${icon('search')}<input type="search" placeholder="搜索资产名称、标签…" aria-label="搜索资源" value="${esc(S.query)}" oncompositionstart="this.dataset.composing='true'" oncompositionend="delete this.dataset.composing;setQuery(this.value)" oninput="if(!this.dataset.composing)setQuery(this.value)"><span class="keycap">Ctrl K</span></label><button class="nav-toggle icon-only" data-action="navigation" aria-label="打开目录" onclick="toggleNavigation()">${icon('folder')}</button><button class="icon-only" data-action="details" aria-label="切换详情面板" title="显示或收起详情" onclick="toggleDetails()">${icon('split')}</button><span class="avatar" title="演示成员：林青">林</span></header>`;}

function rail(){const short={library:'资产库',team:'协作',godot:'桥接',models:'模型'};return `<nav class="rail" aria-label="工作区">${railItems.map(([id,ic,label])=>`<button title="${label}" aria-label="${label}" aria-current="${S.view===id?'page':'false'}" class="${S.view===id||(S.view==='tags'&&id==='library')?'active':''}" onclick="closePanels(false);setView('${id}')">${icon(ic)}<span class="rail-label">${short[id]}</span></button>`).join('')}<button class="rail-bottom" aria-label="仓库与成员" title="仓库与成员" onclick="warehouse()">${icon('settings')}<span class="rail-label">设置</span></button></nav>`;}

function legacy_usability_library(){
 const hasSelection=S.selected.length>0;
 return `<div class="library-heading"><div class="crumb"><span>森屿计划</span><span class="sep">/</span><strong>${esc(S.scope)}</strong><span class="library-count">${results().length}</span></div><button data-action="details" onclick="toggleDetails()">${icon('split')}详情</button></div>
 <div class="library-actions"><div class="action-group"><button class="primary" onclick="experienceImport()">${icon('upload')}导入素材</button><button ${!hasSelection?'disabled':''} onclick="creativeTask('organize')">${icon('spark')}AI 整理</button><button ${!hasSelection?'disabled':''} onclick="packageDialog()">${icon('download')}交付包</button></div><div class="view-controls"><button aria-label="排序" onclick="toggleSort()">${S.sort==='name'?'名称 A–Z':'最近更新'} ${icon('down')}</button><button aria-label="显示设置" onclick="displaySettings(this)">${icon(S.layout==='grid'?'grid':'list')}显示 ${icon('down')}</button></div></div>`+
 filterbar()+conditions()+selectionToolbar()+`<div class="workspace-body" id="library-scroll">${resourceContent()}</div><div class="main-foot"><span id="result-count">${results().length} 项资源</span><span>选中 ${S.selected.length} 项</span><span class="spacer"></span><span>双击预览 · 勾选可多选</span></div>`;
}

function filterbar(){const filters=[['tags','tag','标签'],['type','grid','类型'],['status','check','状态']];const extra=['format','size','comment','date'].filter(k=>S.filters[k]).length;return `<div class="filterbar">${filters.map(([key,ic,label])=>`<button aria-label="按${label}筛选" class="${(Array.isArray(S.filters[key])?S.filters[key].length:S.filters[key])?'active':''}" onclick="openFilter('${key}',this)">${icon(ic)}${label}${icon('down')}</button>`).join('')}<button aria-label="更多筛选" class="${extra?'active':''}" onclick="moreFilters(this)">${icon('filter')}更多${extra?' · '+extra:''}</button></div>`;}

function selectionToolbar(){
 if(S.selected.length<2)return '';
 return `<div class="selection-bar"><strong>已选 ${S.selected.length} 项</strong><button onclick="openTagEditor(this)">${icon('tag')}批量标签</button><button onclick="creativeTask('organize')">${icon('spark')}AI 整理</button><button onclick="packageDialog()">${icon('download')}导出清单</button><span class="spacer"></span><button onclick="selectVisibleAssets()">全选结果</button><button onclick="clearSelection()">取消选择</button></div>`;
}

function displaySettings(anchor){
 S.pop={mode:'display',anchor};
 const option=(value,label)=>`<option value="${value}" ${S.sort===value?'selected':''}>${label}</option>`;
 mountPop(anchor,`<div class="popover-head">视图与排序<button class="icon-only" aria-label="关闭显示设置" onclick="closePop()">×</button></div>
 <div class="display-choices"><button aria-label="网格视图" aria-pressed="${S.layout==='grid'}" class="${S.layout==='grid'?'active':''}" onclick="setLayout('grid')">${icon('grid')}网格</button><button aria-label="列表视图" aria-pressed="${S.layout==='list'}" class="${S.layout==='list'?'active':''}" onclick="setLayout('list')">${icon('list')}列表</button></div>
 <label class="display-sort">排序<select aria-label="资源排序" onchange="S.sort=this.value;closePop();shell()">${option('recent','最近更新')}${option('name','名称 A–Z')}</select></label>
 ${S.layout==='grid'?`<label class="display-size">缩略图大小<input aria-label="缩略图大小" type="range" min="${thumbnailSize.min}" max="${thumbnailSize.max}" value="${S.thumb}" oninput="resizeThumb(this.value)"></label>`:''}`,280);
}

function moreFilters(anchor){S.pop={mode:'more',anchor};const labels=[['format','格式'],['size','尺寸'],['comment','批注'],['date','更新时间']];mountPop(anchor,`<div class="popover-head">更多筛选<button class="icon-only" aria-label="关闭更多筛选" onclick="closePop()">×</button></div>${labels.map(([k,v])=>`<button class="option" onclick="openFilter('${k}',document.querySelector('[aria-label=\\'更多筛选\\']'))"><span>${v}</span><span class="spacer"></span><span class="muted">${S.filters[k]||'不限'}</span>${icon('down')}</button>`).join('')}`,320);}

function inspector(){
 if(S.view==='library'&&!S.preview&&!S.selected.length)return `<aside class="inspector"><header class="info-head">资源详情<button class="icon-only panel-close" aria-label="关闭详情" onclick="hideDetails()">×</button></header><div class="inspector-empty">${icon('image')}<h3>选择一个素材</h3><p>查看标签、版本与批注。勾选多个素材可批量整理。</p></div></aside>`;
 let html=renderInspector();
 html=html.replace('</header>','<button class="icon-only panel-close" aria-label="关闭详情" title="收起详情" onclick="hideDetails()">×</button></header>');
 return html;
}

function toggleDetails(){uiPanels.navigation=false;if(innerWidth<=1180)uiPanels.details=!uiPanels.details;else uiPanels.hidden=!uiPanels.hidden;shell();}

function hideDetails(){if(innerWidth<=1180)uiPanels.details=false;else uiPanels.hidden=true;shell();}

function toggleNavigation(){uiPanels.navigation=!uiPanels.navigation;uiPanels.details=false;shell();}

function closePanels(render=true){uiPanels.details=false;uiPanels.navigation=false;if(render)shell();}

function initUsability(){
 const modal=document.getElementById('modal');let restore=null,hadDialog=false;
 new MutationObserver(()=>{
  const dialog=modal.querySelector('[role=dialog]');
  if(dialog&&!hadDialog){restore=document.activeElement;hadDialog=true;queueMicrotask(()=>dialog.querySelector('input,select,textarea,button')?.focus());}
  if(!dialog&&hadDialog){hadDialog=false;restore?.isConnected&&restore.focus();}
 }).observe(modal,{childList:true,subtree:true});
 document.addEventListener('keydown',e=>{
  const dialog=modal.querySelector('[role=dialog]');
  if(dialog&&e.key==='Tab'){
   const focusable=[...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea,[tabindex="0"]')].filter(n=>n.getClientRects().length);
   const first=focusable[0],last=focusable.at(-1);
   if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
   else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
  }
  if(e.key==='Escape'&&!dialog&&!S.pop&&(uiPanels.details||uiPanels.navigation)){e.preventDefault();e.stopImmediatePropagation();closePanels();}
 },true);
 document.addEventListener('click',e=>{
  if(e.target.closest('.navigator .nav-link')&&innerWidth<=720&&uiPanels.navigation){uiPanels.navigation=false;document.getElementById('app').classList.remove('nav-open');}
  if(e.target.closest('.asset,.asset-list tbody tr')&&!e.target.closest('.asset-check,.asset-select,input[type=checkbox],button')&&innerWidth<=1180){
   uiPanels.details=true;document.getElementById('app').classList.add('detail-open');
  }
 });
}
