function shell(){
 const previousLayout=capturePanelLayout();
 if(!S.detailDockInitialized){uiPanels.details=innerWidth>760;S.detailDockInitialized=true;}
 const scroll=document.querySelector('.workspace-body')?.scrollTop||0;
 const agentScroll=document.querySelector('.agent-messages');if(agentScroll&&S.agentWorkspace)S.agentWorkspace.scrollTop=agentScroll.scrollTop;
 const focused=document.activeElement, focusId=focused?.id, caret=focused?.selectionStart;
 if(S.view==='library'&&!S.preview){const visible=new Set(results().map(r=>r.i));S.selected=S.selected.filter(i=>visible.has(i));}
 const showNav=['library','tags'].includes(S.view)&&!S.preview;
 const app=document.getElementById('app');app.className=[S.agentCollapsed?'agent-collapsed':'',S.agentOverlay?'agent-overlay-open':''].filter(Boolean).join(' ');
 const wc=['studio-workspace',showNav?'with-directory':'without-directory',uiPanels.details?'details-open':'',uiPanels.navigation?'directory-open':'',S.preview?'asset-preview':''].filter(Boolean).join(' ');
 app.innerHTML=agentRail()+agentPanel()+`<section class="${wc}" aria-label="资产工作区">${workspaceTabs()}${navigator()}<main class="main" id="main">${main()}</main>${inspector()}<button class="workspace-backdrop" aria-label="关闭工作区侧栏" onclick="closePanels()"></button></section><button class="agent-backdrop" aria-label="关闭 Agent 面板" onclick="agentToggle()"></button>${workspaceStatus()}`;
 const next=document.querySelector('.workspace-body');if(next)next.scrollTop=scroll;
 document.querySelector('.nav-top')?.insertAdjacentHTML('beforeend','<button class="nav-dismiss icon-only" aria-label="关闭目录" onclick="closePanels()">×</button>');
 bindPreview();bindAgentPanel();bindAgentResize();
 animatePanelLayout(previousLayout);
 if(typeof bindDisclosureMotion==='function')bindDisclosureMotion();
 if(focusId&&document.getElementById(focusId)){const input=document.getElementById(focusId);input.focus({preventScroll:true});if(typeof caret==='number'&&input.setSelectionRange)try{input.setSelectionRange(caret,caret);}catch{}}
}

function sidebarCollapseIcon(){return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m7-12-4 4 4 4"/></svg>';}
function workspaceSearch(){return `<label class="app-search workspace-search">${icon('search')}<input type="search" placeholder="搜索资产、标签…" aria-label="搜索资源" value="${esc(S.query)}" oncompositionstart="this.dataset.composing='true'" oncompositionend="delete this.dataset.composing;setQuery(this.value)" oninput="if(!this.dataset.composing)setQuery(this.value)"></label>`;}
function workspaceStatus(){return `<footer class="global-status">${isStudio()?`<button aria-label="查看体验额度" onclick="openQuota()">体验额度 ${formatMiB(S.experience.bytes)} / 100 MiB · AI ${S.experience.aiUsed} / 3<span>${expiryLabel()}</span></button>`:'<span>DGX 私有工作区</span>'}<span class="spacer"></span><small class="prototype-status">交互原型 v0.8.2</small><select class="edition-select" aria-label="版本预览" title="部署预览" onchange="setEdition(this.value)"><option value="studio" ${isStudio()?'selected':''}>创空间 · 限额体验</option><option value="local" ${!isStudio()?'selected':''}>DGX · 私有部署</option></select><button class="icon-only" aria-label="项目设置" title="项目设置" onclick="warehouse()">${icon('settings')}</button></footer>`;}


function agentRail(){return `<aside class="agent-rail" aria-label="Agent 折叠栏"><button class="agent-rail-logo" aria-label="展开 Agent 面板" title="展开 Agent" onclick="agentOpenFromRail()">${brandMark()}</button><button class="icon-only" aria-label="展开 Agent 历史会话" title="历史会话" onclick="agentOpenFromRail(true)">${icon('history')}</button></aside>`;}
function agentOpenFromRail(history=false){S.agentCollapsed=false;S.agentOverlay=innerWidth<=1100;if(history)agentState().historyOpen=true;shell();}

function capturePanelLayout(){const app=document.getElementById('app'),workspace=app?.querySelector('.studio-workspace');if(!workspace)return null;const panels={};for(const [key,selector] of [['agent','.agent-panel'],['directory','.navigator'],['detail','.inspector']]){const n=app.querySelector(selector);if(n?.getClientRects().length)panels[key]={node:n.cloneNode(true),rect:n.getBoundingClientRect()};}return {appColumns:getComputedStyle(app).gridTemplateColumns,workspaceColumns:getComputedStyle(workspace).gridTemplateColumns,agent:!!panels.agent,directory:!!panels.directory,detail:!!panels.detail,panels};}
let panelTransitionCleanup=()=>{};
function animatePanelLayout(previous){
 panelTransitionCleanup();
 if(!previous||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
 const app=document.getElementById('app'),workspace=app.querySelector('.studio-workspace'),next=capturePanelLayout(),options={duration:220,easing:'cubic-bezier(.2,.7,.2,1)'},animations=[],ghosts=[];
 const animate=(node,frames)=>{const animation=node.animate(frames,options);animations.push(animation);return animation;};
 panelTransitionCleanup=()=>{for(const a of animations)a.cancel();for(const n of ghosts)n.remove();};
 if(previous.appColumns!==next.appColumns)animate(app,[{gridTemplateColumns:previous.appColumns},{gridTemplateColumns:next.appColumns}]);
 if(previous.workspaceColumns!==next.workspaceColumns)animate(workspace,[{gridTemplateColumns:previous.workspaceColumns},{gridTemplateColumns:next.workspaceColumns}]);
 for(const [key,selector,direction] of [['agent','.agent-panel',-1],['directory','.navigator',-1],['detail','.inspector',1]]){
  if(!previous[key]&&next[key])animate(app.querySelector(selector),[{opacity:0,transform:`translateX(${direction*14}px)`},{opacity:1,transform:'translateX(0)'}]);
  if(previous[key]&&!next[key]){const {node,rect}=previous.panels[key];node.removeAttribute('id');node.querySelectorAll('[id]').forEach(n=>n.removeAttribute('id'));node.querySelectorAll('.panel-resizer').forEach(n=>n.remove());node.setAttribute('aria-hidden','true');node.inert=true;node.classList.add('panel-transition-ghost');Object.assign(node.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',bottom:'auto',width:rect.width+'px',height:rect.height+'px',maxWidth:'none',display:'flex',margin:'0',zIndex:'90',pointerEvents:'none'});document.body.append(node);ghosts.push(node);animate(node,[{opacity:1,transform:'translateX(0)'},{opacity:0,transform:`translateX(${direction*14}px)`}]).finished.then(()=>node.remove()).catch(()=>{});}
 }
}

function workspaceTabs(){
 const open=S.openToolTabs||[],tools=[...new Set([...open,...(['godot','models'].includes(S.view)?[S.view]:[])])];
 return `<nav class="workspace-tabs" aria-label="工作区页面"><div class="workspace-tabstrip"><button class="${['library','tags'].includes(S.view)?'active':''}" aria-current="${['library','tags'].includes(S.view)?'page':'false'}" onclick="setView('library')">${icon('image')}资产</button><button class="${S.view==='team'?'active':''}" aria-current="${S.view==='team'?'page':'false'}" onclick="setView('team')">${icon('team')}团队评审</button>${tools.map(v=>`<div class="workspace-tab ${S.view===v?'active':''}"><button onclick="setView('${v}')">${icon(v==='godot'?'box':'cpu')}${v==='godot'?'Godot':'模型中心'}</button><button class="tab-close" aria-label="关闭${v==='godot'?'Godot':'模型中心'}页签" onclick="closeWorkspaceTab('${v}')">×</button></div>`).join('')}</div>${workspaceSearch()}<div class="workspace-utilities"><button aria-label="交付菜单" title="交付" onclick="deliveryMenu(this)">${icon('download')}<span class="utility-label">交付</span>${icon('down')}</button><button aria-label="运行配置" title="运行配置" onclick="runtimeMenu(this)">${icon('settings')}<span class="utility-label">运行配置</span>${icon('down')}</button><button class="workspace-directory-toggle icon-only" aria-label="打开目录" title="项目目录" onclick="toggleNavigation()">${icon('folder')}</button><button class="icon-only ${uiPanels.details?'active':''}" data-action="details" aria-label="切换详情面板" title="资源与任务详情" onclick="toggleDetails()">${icon('split')}</button></div></nav>`;
}

function deliveryMenu(anchor){S.pop={mode:'delivery',anchor};mountPop(anchor,`<div class="popover-head">项目交付<button class="icon-only" aria-label="关闭交付菜单" onclick="closePop()">×</button></div><button class="option" aria-label="Godot 桥接" onclick="closePop();setView('godot')">${icon('box')}Godot 桥接<span class="spacer"></span>›</button><button class="option" ${!S.selected.length?'disabled':''} onclick="closePop();packageDialog()">${icon('download')}资源交付包</button>`,300);}

function runtimeMenu(anchor){S.pop={mode:'runtime',anchor};mountPop(anchor,`<div class="popover-head">运行配置<button class="icon-only" aria-label="关闭运行配置" onclick="closePop()">×</button></div><button class="option" aria-label="模型中心" onclick="closePop();setView('models')">${icon('cpu')}模型中心<span class="spacer"></span>›</button><button class="option" onclick="closePop();featureDetail('acp')">${icon('spark')}Agent 接入<span class="spacer"></span><span class="muted tiny">${isStudio()?'需私有部署':'未连接'}</span></button>`,320);}

function closeWorkspaceTab(v){S.openToolTabs=(S.openToolTabs||[]).filter(x=>x!==v);if(S.view===v)setView('library');else shell();}

function navigator(){return `<aside class="navigator"><div class="nav-scroll">${assetDirectoryContent()}</div></aside>`;}

function library(){const selected=S.selected.length>0;return `<div class="library-toolbar"><div class="crumb" title="${esc(S.scope)}"><strong>${esc(S.scope)}</strong><span class="library-count">${results().length}</span></div><span class="spacer"></span><button ${!selected?'disabled':''} onclick="agentAttachSelection()">${icon('plus')}加入对话</button><button aria-label="排序" title="${S.sort==='name'?'名称 A–Z':'最近更新'}" onclick="toggleSort()">${icon('down')}排序</button><button aria-label="显示设置" onclick="displaySettings(this)">${icon(S.layout==='grid'?'grid':'list')}显示</button></div>`+filterbar()+conditions()+selectionToolbar()+`<div class="workspace-body" id="library-scroll">${resourceContent()}</div><div class="main-foot"><span id="result-count">${results().length} 项资源</span><span>选中 ${S.selected.length} 项</span><span class="spacer"></span><button ${!selected?'disabled':''} onclick="toggleDetails()">查看详情</button><span>双击预览</span></div>`;}

function toolbar(title,actions=''){return `<div class="content-toolbar"><div class="crumb"><span>${title}</span></div><span class="spacer"></span>${actions}</div>`;}

function setView(v){if(v==='versions'){openVersions();showDetailTab('versions');return;}closePop();S.workspaceSelections??={};if(!S.preview)S.workspaceSelections[S.view]=[...S.selected];S.returnContext=null;S.view=v;S.preview=false;S.insTab='info';S.compare=false;uiPanels.navigation=false;uiPanels.details=['team','models','godot'].includes(v);if(S.workspaceSelections[v])S.selected=S.workspaceSelections[v].filter(i=>assets[i]);if(v==='team'&&!teamItems().some(r=>r.index===S.selected[0]))S.selected=[1];if(['godot','models'].includes(v))S.openToolTabs=[...new Set([...(S.openToolTabs||[]),v])];shell();}

function toggleDetails(){uiPanels.navigation=false;uiPanels.details=!uiPanels.details;uiPanels.hidden=!uiPanels.details;shell();}

function hideDetails(){uiPanels.details=false;uiPanels.hidden=true;shell();}

function toggleNavigation(){uiPanels.navigation=!uiPanels.navigation;uiPanels.details=false;shell();}

function closePanels(render=true){uiPanels.details=false;uiPanels.navigation=false;S.agentOverlay=false;if(render)shell();}

function agentToggle(){if(innerWidth<=1100){S.agentOverlay=!S.agentOverlay;S.agentCollapsed=false;}else{S.agentCollapsed=!S.agentCollapsed;S.agentOverlay=false;}shell();}

function setScope(t){S.scope=t;S.view='library';S.preview=false;S.returnContext=null;uiPanels.details=false;uiPanels.navigation=false;closePop();shell();}

function showDetailTab(tab){S.insTab=tab;uiPanels.hidden=false;uiPanels.details=true;shell();}

function setTab(t){S.insTab=t;closePop();uiPanels.details=true;shell();}

function creativeTask(kind='image'){agentComposeTask(kind);}

function initUsability(){
 window.addEventListener('resize',applyPanelWidths);
 const modal=document.getElementById('modal');let restore=null,hadDialog=false;
 new MutationObserver(()=>{const dialog=modal.querySelector('[role=dialog]');if(dialog&&!hadDialog){restore=document.activeElement;hadDialog=true;queueMicrotask(()=>dialog.querySelector('input,select,textarea,button')?.focus());}if(!dialog&&hadDialog){hadDialog=false;restore?.isConnected&&restore.focus();}}).observe(modal,{childList:true,subtree:true});
 document.addEventListener('keydown',e=>{const dialog=modal.querySelector('[role=dialog]');if(dialog&&e.key==='Tab'){const nodes=[...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea,[tabindex="0"]')].filter(n=>n.getClientRects().length),first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}
 if(e.key==='Escape'&&activePanelDrag){e.preventDefault();e.stopImmediatePropagation();activePanelDrag(true);return;}
 if(e.key==='Escape'&&!dialog&&!S.pop&&(uiPanels.details||uiPanels.navigation||S.agentOverlay)){e.preventDefault();e.stopImmediatePropagation();closePanels();}},true);
 document.addEventListener('click',e=>{if(e.target.closest('.navigator .nav-link')&&innerWidth<=720&&uiPanels.navigation){uiPanels.navigation=false;shell();}});
}

const panelWidthSpecs={
 agent:{selector:'#app>.agent-panel',id:'agent-panel',label:'Agent 面板',css:'--agent-width',storage:'gamesparker.agentPanelWidth.v1',min:280,max:640,direction:1,default:()=>innerWidth>=1750?380:innerWidth<=1439?320:340},
 directory:{selector:'.studio-workspace>.navigator',id:'asset-directory',label:'文件夹目录栏',css:'--workspace-directory',storage:'gamesparker.directoryPanelWidth.v1',min:180,max:360,direction:1,default:()=>innerWidth>=1750?216:innerWidth<=1439?188:196},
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
 const clamp=(n,min,max)=>Math.round(Math.max(min,Math.min(max,n))),agent=clamp(preferredPanelWidths.agent??panelWidthSpecs.agent.default(),280,Math.max(280,Math.min(640,innerWidth-780)));
 const width=document.getElementById('app')?.clientWidth||innerWidth,workspace=width-(panelDocked('agent')?agent:52),budget=workspace-320;
 const desired={directory:preferredPanelWidths.directory??panelWidthSpecs.directory.default(),detail:preferredPanelWidths.detail??panelWidthSpecs.detail.default()};
 const present=['directory','detail'].filter(panelDocked),total=present.reduce((sum,n)=>sum+desired[n],0),minimum=present.reduce((sum,n)=>sum+panelWidthSpecs[n].min,0);
 if(total>budget){const order=[panelFitPriority,...present.filter(n=>n!==panelFitPriority)].filter(n=>present.includes(n));let remaining=budget;for(let i=0;i<order.length;i++){const name=order[i],reserve=order.slice(i+1).reduce((sum,n)=>sum+panelWidthSpecs[n].min,0);desired[name]=Math.max(panelWidthSpecs[name].min,Math.min(desired[name],remaining-reserve));remaining-=desired[name];}}
 const widths={agent,directory:Math.round(desired.directory),detail:Math.round(desired.detail)};
 const bounds={agent:{min:280,max:Math.max(280,Math.min(640,innerWidth-780))}};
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
 app.style.setProperty('--layout-directory',panelDocked('directory')?widths.directory+'px':'0px');app.style.setProperty('--layout-detail',panelDocked('detail')?widths.detail+'px':'0px');
}
function savePanelWidth(name){try{const key=panelWidthSpecs[name].storage;if(preferredPanelWidths[name]===null)localStorage.removeItem(key);else localStorage.setItem(key,String(preferredPanelWidths[name]));localStorage.setItem('gamesparker.panelFitPriority.v1',panelFitPriority);}catch{}}
function bindAgentResize(){
 activePanelDrag?.(true);
 for(const [name,spec] of Object.entries(panelWidthSpecs)){
  const panel=document.querySelector(spec.selector);if(!panel)continue;panel.id=spec.id;
  panel.insertAdjacentHTML('beforeend',`<div class="panel-resizer ${name}-resizer" role="separator" tabindex="0" aria-label="调整 ${spec.label}宽度" aria-orientation="vertical" aria-controls="${spec.id}" title="拖动调整宽度 · 双击恢复默认 · 方向键微调"></div>`);
  const handle=panel.querySelector('.'+name+'-resizer');let drag=null;
  const finish=cancel=>{if(!drag)return;const previous=drag;drag=null;activePanelDrag=null;if(cancel)preferredPanelWidths[name]=previous.preferred;document.body.classList.remove('panel-resizing');if(handle.hasPointerCapture(previous.id))handle.releasePointerCapture(previous.id);applyPanelWidths();if(!cancel)savePanelWidth(name);};
  handle.addEventListener('pointerdown',e=>{if(e.button!==0||!panelDocked(name))return;e.preventDefault();handle.focus({preventScroll:true});drag={id:e.pointerId,x:e.clientX,width:panel.getBoundingClientRect().width,preferred:preferredPanelWidths[name]};if(name!=='agent')panelFitPriority=name;activePanelDrag=finish;handle.setPointerCapture(e.pointerId);document.body.classList.add('panel-resizing');});
  handle.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;if(!panelDocked(name)){finish(true);return;}const {min,max}=panelWidthLayout().bounds[name];preferredPanelWidths[name]=Math.round(Math.max(min,Math.min(max,drag.width+(e.clientX-drag.x)*spec.direction)));applyPanelWidths();});
  handle.addEventListener('pointerup',()=>finish(false));handle.addEventListener('pointercancel',()=>finish(true));handle.addEventListener('lostpointercapture',()=>finish(true));
  handle.addEventListener('dblclick',()=>{finish(true);if(name!=='agent')panelFitPriority=name;preferredPanelWidths[name]=null;savePanelWidth(name);applyPanelWidths();});
  handle.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const {min,max}=panelWidthLayout().bounds[name],step=(e.shiftKey?40:16)*spec.direction;if(name!=='agent')panelFitPriority=name;preferredPanelWidths[name]=e.key==='Home'?min:e.key==='End'?max:Math.max(min,Math.min(max,panel.getBoundingClientRect().width+(e.key==='ArrowRight'?step:-step)));savePanelWidth(name);applyPanelWidths();});
 }
 applyPanelWidths();
}
