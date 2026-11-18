function shell(librarySnapshot=null){
 const previousLayout=capturePanelLayout();
 if(!S.detailDockInitialized){uiPanels.details=innerWidth>760&&S.view!=='delivery';S.detailDockInitialized=true;}
 const scroll=librarySnapshot?.scroll??document.querySelector('.workspace-body')?.scrollTop??0;
 const directoryScroll=librarySnapshot?.directoryScroll??document.querySelector('.navigator .nav-scroll')?.scrollTop??0;
 const agentScroll=document.querySelector('#agent-panel .agent-messages');if(!librarySnapshot&&agentScroll?.getClientRects().length&&S.agentWorkspace)S.agentWorkspace.scrollTop=agentScroll.scrollTop;
 const focused=document.activeElement, focusId=focused?.id, caret=focused?.selectionStart;
 if(S.view==='library'&&!S.preview){const visible=new Set(results().map(r=>r.i));S.selected=S.selected.filter(i=>visible.has(i));}
 const showNav=['library','tags'].includes(S.view)&&!S.preview;
 const app=document.getElementById('app');app.className=[S.agentCollapsed?'agent-collapsed':'',S.agentOverlay?'agent-overlay-open':''].filter(Boolean).join(' ');
 const wc=['studio-workspace',showNav?'with-directory':'without-directory',uiPanels.details?'details-open':'',uiPanels.navigation?'directory-open':'',S.preview?'asset-preview':''].filter(Boolean).join(' ');
 app.innerHTML=utilityRail()+projectTopbar()+agentPanel()+`<section class="${wc}" aria-label="资产工作区">${navigator()}<main class="main" id="main">${main()}</main>${S.view==='delivery'?'':inspector()}<button class="workspace-backdrop" aria-label="关闭工作区侧栏" onclick="closePanels()"></button></section><button class="agent-backdrop" aria-label="关闭 Agent 面板" onclick="agentToggle()"></button>${workspaceStatus()}`;
 const next=document.querySelector('.workspace-body');if(next)next.scrollTop=scroll;
 const directory=document.querySelector('.navigator .nav-scroll');if(directory)directory.scrollTop=directoryScroll;
 bindPreview();bindAgentPanel();bindAgentResize();
 animatePanelLayout(previousLayout);
 if(typeof bindDisclosureMotion==='function')bindDisclosureMotion();
 if(focusId&&document.getElementById(focusId)){const input=document.getElementById(focusId);input.focus({preventScroll:true});if(typeof caret==='number'&&input.setSelectionRange)try{input.setSelectionRange(caret,caret);}catch{}}
}

function workspaceSearch(){return `<label class="app-search workspace-search">${icon('search')}<input type="search" placeholder="搜索资产、标签…" aria-label="搜索资源" value="${esc(S.query)}" oncompositionstart="this.dataset.composing='true'" oncompositionend="delete this.dataset.composing;setQuery(this.value)" oninput="if(!this.dataset.composing)setQuery(this.value)"></label>`;}
function workspaceStatus(){if(currentAssetLibrary().id!=='sylva')return `<footer class="global-status"><span>${esc(currentAssetLibrary().title)} · ${esc(currentAssetLibrary().detail)}</span><span class="spacer"></span><small class="prototype-status">本地素材库</small></footer>`;return `<footer class="global-status">${isStudio()?`<button aria-label="查看体验额度" onclick="openQuota()">体验额度 ${formatMiB(S.experience.bytes)} / 100 MiB · AI ${S.experience.aiUsed} / 3<span>${expiryLabel()}</span></button>`:'<span>DGX 私有工作区</span>'}<span class="spacer"></span><small class="prototype-status">交互原型 v0.10.18</small><select class="edition-select" aria-label="版本预览" title="部署预览" onchange="setEdition(this.value)"><option value="studio" ${isStudio()?'selected':''}>创空间 · 限额体验</option><option value="local" ${!isStudio()?'selected':''}>DGX · 私有部署</option></select></footer>`;}


function agentRailControls(){
 const open=agentPanelOpen(),historyOpen=open&&agentState().historyOpen;
 const label=open?'收起 Agent 面板':'展开 Agent 面板';
 const arrow=open?'M17 12h-5m2-2-2 2 2 2':'M12 12h5m-2-2 2 2-2 2';
 const brand=`<button id="agent-rail-toggle" class="agent-rail-logo" type="button" aria-label="${label}" aria-expanded="${Boolean(open)}"
   aria-controls="agent-panel" title="${label}" onclick="agentToggle()">${brandMark()}
   <svg class="icon agent-rail-toggle-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14 ${arrow}" stroke-linecap="round" stroke-linejoin="round"/>
   </svg></button>`;
 return `<div class="agent-rail">
  ${brand}
  <div class="agent-rail-actions">
   <button id="agent-history-toggle" class="icon-only" aria-label="会话历史" aria-expanded="${historyOpen}" ${historyOpen?'aria-controls="agent-history"':''} title="会话历史" onclick="agentToggleHistory()">${icon('history')}</button>
   <button class="icon-only" aria-label="新建会话" title="新建会话" onclick="agentNewSession()">${icon('plus')}</button>
  </div>
 </div>`;
}
function agentPanelOpen(){return innerWidth<=1100?S.agentOverlay:!S.agentCollapsed;}
function showAgentPanel(){S.agentCollapsed=false;S.agentOverlay=innerWidth<=1100;}

function capturePanelLayout(){
 const app=document.getElementById('app'),workspace=app?.querySelector('.studio-workspace');
 if(!workspace)return null;
 const panels={};
 for(const [key,selector] of [['agent','.agent-panel'],['directory','.navigator'],['detail','.inspector']]){
  const panel=app.querySelector(selector);
  if(!panel?.getClientRects().length)continue;
  panels[key]={node:panel.cloneNode(true),rect:panel.getBoundingClientRect()};
  if(key==='agent'){
   panels.agent.clipPath=getComputedStyle(panel).clipPath;
   panels.agent.contentWidth=panel.firstElementChild.getBoundingClientRect().width;
   panels.agent.scrollTop=panel.querySelector('.agent-messages,.agent-history')?.scrollTop||0;
  }
 }
 const projectWidth=app.querySelector('.project-controls')?.getBoundingClientRect().width;
 return {projectWidth,topbarStacked:app.classList.contains('topbar-stacked'),appColumns:getComputedStyle(app).gridTemplateColumns,workspaceColumns:getComputedStyle(workspace).gridTemplateColumns,panels,backdrop:!!app.querySelector('.agent-backdrop')?.getClientRects().length};
}

let panelTransitionCleanup=()=>{};
function animatePanelLayout(previous){
 panelTransitionCleanup();
 if(!previous||prefersReducedMotion())return;
 const app=document.getElementById('app'),workspace=app.querySelector('.studio-workspace'),next=capturePanelLayout();
 const options={duration:220,easing:'cubic-bezier(.2,.7,.2,1)'},animations=[],ghosts=[];
 const animate=(node,frames)=>{const animation=node.animate(frames,options);animations.push(animation);return animation;};
 const removeAfter=(node,frames)=>animate(node,frames).finished.then(()=>node.remove()).catch(()=>{});
 const addGhost=node=>{
  node.removeAttribute('id');
  node.querySelectorAll('[id]').forEach(child=>child.removeAttribute('id'));
  node.setAttribute('aria-hidden','true');
  node.inert=true;
  node.classList.add('panel-transition-ghost');
  document.body.append(node);
  ghosts.push(node);
 };
 panelTransitionCleanup=()=>{for(const a of animations)a.cancel();for(const n of ghosts)n.remove();};
 if(previous.appColumns!==next.appColumns)animate(app,[{gridTemplateColumns:previous.appColumns},{gridTemplateColumns:next.appColumns}]);
 if(previous.workspaceColumns!==next.workspaceColumns)animate(workspace,[{gridTemplateColumns:previous.workspaceColumns},{gridTemplateColumns:next.workspaceColumns}]);
 const closedClip='inset(0 100% 0 0)',openClip='inset(0 0% 0 0)';
 for(const [key,selector,direction] of [['agent','.agent-panel',-1],['directory','.navigator',-1],['detail','.inspector',1]]){
  const before=previous.panels[key],after=next.panels[key];
  if(!before&&after){
   const panel=app.querySelector(selector);
   if(key==='agent'){
    if(next.backdrop)animate(panel,[{clipPath:closedClip},{clipPath:openClip}]);
   }else animate(panel,[{opacity:0,transform:'translateX('+(direction*14)+'px)'},{opacity:1,transform:'translateX(0)'}]);
  }
  if(before&&!after){
   const {node,rect}=before;
   node.querySelectorAll('.panel-resizer').forEach(handle=>handle.remove());
   Object.assign(node.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',bottom:'auto',width:rect.width+'px',height:rect.height+'px',maxWidth:'none',display:'flex',margin:'0',zIndex:key==='agent'?'85':'90',pointerEvents:'none'});
   addGhost(node);
   if(key==='agent'){
    node.firstElementChild.style.width=before.contentWidth+'px';
    const scrollable=node.querySelector('.agent-messages,.agent-history');
    if(scrollable)scrollable.scrollTop=before.scrollTop;
    removeAfter(node,[{clipPath:before.clipPath==='none'?openClip:before.clipPath},{clipPath:closedClip}]);
   }else removeAfter(node,[{opacity:1,transform:'translateX(0)'},{opacity:0,transform:'translateX('+(direction*14)+'px)'}]);
  }
 }
 if(innerWidth>1100&&!previous.topbarStacked&&!next.topbarStacked&&previous.projectWidth!==next.projectWidth&&Boolean(previous.panels.agent)!==Boolean(next.panels.agent)){
  animate(app.querySelector('.project-controls'),[{flexBasis:previous.projectWidth+'px'},{flexBasis:next.projectWidth+'px'}]);
 }
 if(!previous.backdrop&&next.backdrop)animate(app.querySelector('.agent-backdrop'),[{opacity:0},{opacity:1}]);
 if(previous.backdrop&&!next.backdrop){
  const backdrop=document.createElement('div');
  backdrop.className='agent-backdrop-fade';
  addGhost(backdrop);
  removeAfter(backdrop,[{opacity:1},{opacity:0}]);
 }
}

function projectTopbar(){
 return `<header class="project-topbar" aria-label="项目工具栏">
  <div class="project-controls">
   <div class="project-menu-slot">${projectSwitchButton()}</div>
  </div>
  ${workspaceTabs()}
 </header>`;
}

function workspaceTabs(){
 const open=S.openToolTabs||[],tools=[...new Set([...open,...(['godot','models'].includes(S.view)?[S.view]:[])])];
 const tabs=[['library','image','资产'],['team','team','评审'],['delivery','upload','交付']];
 const activeView=teamPreviewRow()?'team':S.view;
 const primary=tabs.map(([view,glyph,label])=>{
  const active=activeView===view||(view==='library'&&activeView==='tags');
  const action=view==='delivery'?'openProjectDelivery()':view==='library'?"S.directoryMode='library';setView('library')":"setView('team')";
  return `<button class="${active?'active':''}" aria-label="${label}" aria-current="${active?'page':'false'}" title="${label}" onclick="${action}">${icon(glyph)}<span>${label}</span></button>`;
 }).join('');
 const extra=tools.map(view=>{
  const label=view==='godot'?'Godot':'模型中心';
  return `<div class="workspace-tab ${S.view===view?'active':''}"><button onclick="setView('${view}')">${icon(view==='godot'?'box':'cpu')}${label}</button><button class="tab-close" aria-label="关闭${label}页签" onclick="closeWorkspaceTab('${view}')">×</button></div>`;
 }).join('');
 const linked=S.view==='library'&&S.directoryMode==='linked'&&!S.preview;
 return `<nav class="workspace-tabs" aria-label="工作区页面"><div class="workspace-tabstrip">${primary}${extra}</div>${linked?'':workspaceSearch()}<div class="workspace-utilities"><button class="workspace-directory-toggle icon-only" aria-label="打开目录" title="资产库与已链接项目目录" onclick="toggleNavigation()">${icon('folder')}</button>${S.view==='delivery'||linked?'':`<button class="icon-only ${uiPanels.details?'active':''}" data-action="details" aria-label="切换详情面板" title="资源与任务详情" onclick="toggleDetails()">${icon('split')}</button>`}</div></nav>`;
}

function utilityRail(){
 return `<aside class="utility-rail" aria-label="快捷栏">
 ${agentRailControls()}
 <button class="icon-only" aria-label="运行配置" title="运行配置" onclick="runtimeMenu(this)">${icon('settings')}</button>
 <button class="account-avatar" aria-label="林青的账户" title="林青" onclick="accountMenu(this)">林</button>
 </aside>`;
}

function railPopover(anchor,mode,html){
 if(S.pop?.mode===mode){closePop();return;}
 S.pop={mode,anchor};
 mountPop(anchor,html,290);
 const panel=document.querySelector('#pop .popover');
 const rect=anchor.getBoundingClientRect();
 panel.style.position='fixed';
 panel.style.left=Math.min(rect.right+12,innerWidth-panel.offsetWidth-12)+'px';
 panel.style.top='auto';
 panel.style.bottom=Math.max(12,innerHeight-rect.bottom)+'px';
}

function runtimeMenu(anchor){
 railPopover(anchor,'runtime',`<div class="popover-head">运行配置<button class="icon-only" aria-label="关闭运行配置" onclick="closePop()">×</button></div>
 <button class="option" aria-label="模型中心" onclick="closePop();setView('models')">${icon('cpu')}模型中心</button>
 <button class="option" onclick="closePop();featureDetail('acp')">${icon('spark')}Agent 接入</button>
 <button class="option" onclick="closePop();warehouse()">${icon('settings')}项目设置</button>`);
}

function accountMenu(anchor){
 railPopover(anchor,'account',`<div class="popover-head">林青<button class="icon-only" aria-label="关闭账户菜单" onclick="closePop()">×</button></div><p class="account-context">${isStudio()?'创空间 · 限额体验':'DGX · 私有工作区'}</p>`);
}

function closeWorkspaceTab(v){S.openToolTabs=(S.openToolTabs||[]).filter(x=>x!==v);if(S.view===v)setView('library');else shell();}

function navigator(){return `<aside class="navigator"><div class="nav-scroll">${assetDirectoryContent()}</div></aside>`;}

function libraryResultLabel(count){
 if(!directoryScopeActive())return count;
 return assetFilteringActive()?`${count} 个结果 · 含子目录`:`${directoryBrowseEntries().length} 文件夹 · ${count} 资源`;
}

function library(){
 if(S.directoryMode==='linked')return linkedDirectoryOverview();
 const browsingFolder=directoryScopeActive(),scopeName=browsingFolder?S.scope.split('/').at(-1):S.scope;
 const parent=browsingFolder&&directoryParent(S.scope);
 const analyzingColors=updateAssetColorScan();
 const resultCount=results().length;
 const count=libraryResultLabel(resultCount);
 return `<header class="library-toolbar library-browser-tools">
  <div class="crumb" title="${esc(S.scope)}">${parent?`<button class="icon-only directory-up" aria-label="返回上一级目录" title="返回 ${esc(parent)}" data-parent="${esc(parent)}" onclick="directorySetScope(this.dataset.parent)">${icon('arrow')}</button>`:''}<strong>${esc(scopeName)}</strong><span class="library-count" id="result-count">${count}</span></div>
  ${filterbar()}
  <button class="library-view-options" aria-label="显示设置" title="视图与排序" onclick="displaySettings(this)">${icon(S.layout==='grid'?'grid':'list')}<span>视图</span></button>
 </header>${conditions()}${analyzingColors?'<div class="asset-filter-progress" role="status">正在分析素材主色…</div>':''}${selectionToolbar()}<div class="workspace-body" id="library-scroll">${analyzingColors&&!resultCount?'':resourceContent()}</div>`;
}

function toolbar(title,actions=''){return `<div class="content-toolbar"><div class="crumb"><span>${title}</span></div><span class="spacer"></span>${actions}</div>`;}

function setView(v){if(v==='versions'){openVersions();showDetailTab('versions');return;}closePop();S.workspaceSelections??={};if(!S.preview)S.workspaceSelections[S.view]=[...S.selected];S.returnContext=null;S.view=v;S.preview=false;S.insTab='info';S.compare=false;uiPanels.navigation=false;uiPanels.details=['team','models','godot'].includes(v);if(S.workspaceSelections[v])S.selected=S.workspaceSelections[v].filter(i=>assets[i]);if(v==='team'){const rows=teamItems();if(!rows.some(r=>r.index===S.selected[0]))S.selected=rows.length?[rows[0].index]:[];}if(['godot','models'].includes(v))S.openToolTabs=[...new Set([...(S.openToolTabs||[]),v])];shell();}

function toggleDetails(){uiPanels.navigation=false;uiPanels.details=!uiPanels.details;uiPanels.hidden=!uiPanels.details;shell();}

function hideDetails(){uiPanels.details=false;uiPanels.hidden=true;shell();}

function toggleNavigation(){uiPanels.navigation=!uiPanels.navigation;uiPanels.details=false;shell();}

function closePanels(render=true){uiPanels.details=false;uiPanels.navigation=false;S.agentOverlay=false;if(render)shell();}

function agentToggle(){
 const open=agentPanelOpen();
 if(!open)showAgentPanel();
 else{S.agentOverlay=false;S.agentCollapsed=innerWidth>1100;}
 closePop();
 shell();
 document.getElementById('agent-rail-toggle')?.focus({preventScroll:true});
}

function setScope(t){S.directoryMode='library';S.scope=t;S.view='library';S.preview=false;S.returnContext=null;if(innerWidth<=1399)uiPanels.details=false;uiPanels.navigation=false;closePop();shell();}

function showDetailTab(tab){S.insTab=tab;uiPanels.hidden=false;uiPanels.details=true;shell();}

function setTab(t){S.insTab=t;closePop();uiPanels.details=true;shell();}

function creativeTask(kind='image'){agentComposeTask(kind);}

function initUsability(){
 let agentDocked=innerWidth>1100;
 window.addEventListener('resize',()=>{
  const docked=innerWidth>1100;
  if(docked!==agentDocked){agentDocked=docked;shell();}
  else applyPanelWidths();
 });
 const modal=document.getElementById('modal');let restore=null,hadDialog=false;
 new MutationObserver(()=>{const dialog=modal.querySelector('[role=dialog]');if(dialog&&!hadDialog){restore=document.activeElement;hadDialog=true;queueMicrotask(()=>dialog.querySelector('input,select,textarea,button')?.focus());}if(!dialog&&hadDialog){hadDialog=false;restore?.isConnected&&restore.focus();}}).observe(modal,{childList:true,subtree:true});
 document.addEventListener('keydown',e=>{const dialog=modal.querySelector('[role=dialog]');if(dialog&&e.key==='Tab'){const nodes=[...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea,[tabindex="0"]')].filter(n=>n.getClientRects().length),first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}
 if(e.key==='Escape'&&activePanelDrag){e.preventDefault();e.stopImmediatePropagation();activePanelDrag(true);return;}
 if(e.key==='Escape'&&!dialog&&!S.pop&&innerWidth<=1100&&S.agentOverlay){e.preventDefault();e.stopImmediatePropagation();agentToggle();return;}
 if(e.key==='Escape'&&!dialog&&!S.pop&&(uiPanels.details||uiPanels.navigation||S.agentOverlay)){e.preventDefault();e.stopImmediatePropagation();closePanels();}},true);
 document.addEventListener('click',e=>{if(e.target.closest('.navigator .nav-link')&&innerWidth<=720&&uiPanels.navigation){uiPanels.navigation=false;shell();}});
}

const panelWidthSpecs={
 agent:{selector:'#app>.agent-panel',id:'agent-panel',label:'Agent 面板',css:'--agent-width',storage:'gamesparker.agentPanelWidth.v1',min:280,max:640,direction:1,default:()=>innerWidth>=1750?360:innerWidth<=1439?300:320},
 directory:{selector:'.studio-workspace>.navigator',id:'asset-directory',label:'文件夹目录栏',css:'--workspace-directory',storage:'gamesparker.directoryPanelWidth.v1',min:180,max:360,direction:1,default:()=>innerWidth>=1750?200:innerWidth<=1439?180:188},
 detail:{selector:'.studio-workspace>.inspector',id:'asset-details',label:'资源详情栏',css:'--workspace-detail',storage:'gamesparker.detailPanelWidth.v1',min:280,max:520,direction:-1,default:()=>innerWidth>=1750?340:320}
};
const preferredPanelWidths={};let activePanelDrag=null,panelFitPriority='detail';
try{if(localStorage.getItem('gamesparker.panelFitPriority.v1')==='directory')panelFitPriority='directory';}catch{}
for(const [name,spec] of Object.entries(panelWidthSpecs)){preferredPanelWidths[name]=null;try{const value=Number(localStorage.getItem(spec.storage));if(Number.isFinite(value)&&value>=spec.min&&value<=spec.max)preferredPanelWidths[name]=value;}catch{}}
function panelDocked(name){
 const workspace=document.querySelector('.studio-workspace');
 if(name==='agent')return innerWidth>1100&&!S.agentCollapsed;
 if(name==='detail')return innerWidth>760&&!!uiPanels.details;
 return innerWidth>720&&workspace?.classList.contains('with-directory')&&!(uiPanels.details&&innerWidth<=1399);
}
function panelWidthLayout(){
 const clamp=(n,min,max)=>Math.round(Math.max(min,Math.min(max,n))),agent=clamp(preferredPanelWidths.agent??panelWidthSpecs.agent.default(),280,Math.max(280,Math.min(640,innerWidth-832)));
 const width=document.getElementById('app')?.clientWidth||innerWidth,workspace=width-52-(panelDocked('agent')?agent:0),budget=workspace-320;
 const desired={directory:preferredPanelWidths.directory??panelWidthSpecs.directory.default(),detail:preferredPanelWidths.detail??panelWidthSpecs.detail.default()};
 const present=['directory','detail'].filter(panelDocked),total=present.reduce((sum,n)=>sum+desired[n],0),minimum=present.reduce((sum,n)=>sum+panelWidthSpecs[n].min,0);
 if(total>budget){const order=[panelFitPriority,...present.filter(n=>n!==panelFitPriority)].filter(n=>present.includes(n));let remaining=budget;for(let i=0;i<order.length;i++){const name=order[i],reserve=order.slice(i+1).reduce((sum,n)=>sum+panelWidthSpecs[n].min,0);desired[name]=Math.max(panelWidthSpecs[name].min,Math.min(desired[name],remaining-reserve));remaining-=desired[name];}}
 const widths={agent,directory:Math.round(desired.directory),detail:Math.round(desired.detail)};
 const bounds={agent:{min:280,max:Math.max(280,Math.min(640,innerWidth-832))}};
 for(const name of ['directory','detail']){const spec=panelWidthSpecs[name],other=name==='directory'?'detail':'directory';bounds[name]={min:spec.min,max:Math.max(spec.min,Math.min(spec.max,budget-(panelDocked(other)?widths[other]:0)))};}
 return {widths,bounds};
}
function applyPanelWidths(){
 const app=document.getElementById('app');if(!app)return;
 const {widths,bounds}=panelWidthLayout();
 for(const [name,spec] of Object.entries(panelWidthSpecs)){
  app.style.setProperty(spec.css,widths[name]+'px');
  const handle=app.querySelector('.'+name+'-resizer');if(handle){const enabled=panelDocked(name);handle.hidden=!enabled;handle.tabIndex=enabled?0:-1;handle.setAttribute('aria-valuemin',bounds[name].min);handle.setAttribute('aria-valuemax',bounds[name].max);handle.setAttribute('aria-valuenow',widths[name]);handle.setAttribute('aria-valuetext',widths[name]+' 像素');}
 }
 const agentDocked=panelDocked('agent'),directoryDocked=panelDocked('directory');
 app.classList.toggle('topbar-stacked',!agentDocked&&!directoryDocked);
 app.style.setProperty('--topbar-agent-width',agentDocked?widths.agent+'px':'0px');
 app.style.setProperty('--layout-directory',directoryDocked?widths.directory+'px':'0px');app.style.setProperty('--layout-detail',panelDocked('detail')?widths.detail+'px':'0px');
}
function savePanelWidth(name){try{const key=panelWidthSpecs[name].storage;if(preferredPanelWidths[name]===null)localStorage.removeItem(key);else localStorage.setItem(key,String(preferredPanelWidths[name]));localStorage.setItem('gamesparker.panelFitPriority.v1',panelFitPriority);}catch{}}
function bindAgentResize(){
 activePanelDrag?.(true);
 for(const [name,spec] of Object.entries(panelWidthSpecs)){
  const panel=document.querySelector(spec.selector);if(!panel)continue;panel.id=spec.id;
  const parent=name==='detail'?panel.parentElement:panel;
  parent.insertAdjacentHTML('beforeend',`<div class="panel-resizer ${name}-resizer" role="separator" tabindex="0" aria-label="调整 ${spec.label}宽度" aria-orientation="vertical" aria-controls="${spec.id}" title="拖动调整宽度 · 双击恢复默认 · 方向键微调"></div>`);
  const handle=parent.lastElementChild;let drag=null;
  const finish=cancel=>{if(!drag)return;const previous=drag;drag=null;activePanelDrag=null;if(cancel)preferredPanelWidths[name]=previous.preferred;document.body.classList.remove('panel-resizing');if(handle.hasPointerCapture(previous.id))handle.releasePointerCapture(previous.id);applyPanelWidths();if(!cancel)savePanelWidth(name);};
  handle.addEventListener('pointerdown',e=>{if(e.button!==0||!panelDocked(name))return;e.preventDefault();handle.focus({preventScroll:true});drag={id:e.pointerId,x:e.clientX,width:panel.getBoundingClientRect().width,preferred:preferredPanelWidths[name]};if(name!=='agent')panelFitPriority=name;activePanelDrag=finish;handle.setPointerCapture(e.pointerId);document.body.classList.add('panel-resizing');});
  handle.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;if(!panelDocked(name)){finish(true);return;}const {min,max}=panelWidthLayout().bounds[name];preferredPanelWidths[name]=Math.round(Math.max(min,Math.min(max,drag.width+(e.clientX-drag.x)*spec.direction)));applyPanelWidths();});
  handle.addEventListener('pointerup',()=>finish(false));handle.addEventListener('pointercancel',()=>finish(true));handle.addEventListener('lostpointercapture',()=>finish(true));
  handle.addEventListener('dblclick',()=>{finish(true);if(name!=='agent')panelFitPriority=name;preferredPanelWidths[name]=null;savePanelWidth(name);applyPanelWidths();});
  handle.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const {min,max}=panelWidthLayout().bounds[name],step=(e.shiftKey?40:16)*spec.direction;if(name!=='agent')panelFitPriority=name;preferredPanelWidths[name]=e.key==='Home'?min:e.key==='End'?max:Math.max(min,Math.min(max,panel.getBoundingClientRect().width+(e.key==='ArrowRight'?step:-step)));savePanelWidth(name);applyPanelWidths();});
 }
 applyPanelWidths();
}
