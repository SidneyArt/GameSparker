function shell(){
 if(!S.detailDockInitialized){uiPanels.details=innerWidth>760;S.detailDockInitialized=true;}
 const scroll=document.querySelector('.workspace-body')?.scrollTop||0;
 const agentScroll=document.querySelector('.agent-messages');if(agentScroll&&S.agentWorkspace)S.agentWorkspace.scrollTop=agentScroll.scrollTop;
 const focused=document.activeElement, focusId=focused?.id, caret=focused?.selectionStart;
 if(S.view==='library'&&!S.preview){const visible=new Set(results().map(r=>r.i));S.selected=S.selected.filter(i=>visible.has(i));}
 const showNav=['library','tags'].includes(S.view)&&!S.preview;
 const app=document.getElementById('app');app.className=[S.agentCollapsed?'agent-collapsed':'',S.agentOverlay?'agent-overlay-open':''].filter(Boolean).join(' ');
 const wc=['studio-workspace',showNav?'with-directory':'without-directory',uiPanels.details?'details-open':'',uiPanels.navigation?'directory-open':'',S.preview?'asset-preview':''].filter(Boolean).join(' ');
 app.innerHTML=appbar()+agentPanel()+`<section class="${wc}" aria-label="资产工作区">${workspaceTabs()}${navigator()}<main class="main" id="main">${main()}</main>${inspector()}<button class="workspace-backdrop" aria-label="关闭工作区侧栏" onclick="closePanels()"></button></section><button class="agent-backdrop" aria-label="关闭 Agent 面板" onclick="agentToggle()"></button><footer class="global-status">${isStudio()?`<button aria-label="查看体验额度" onclick="openQuota()">体验额度 ${formatMiB(S.experience.bytes)} / 100 MiB · AI ${S.experience.aiUsed} / 3<span>${expiryLabel()}</span></button>`:'<span>DGX 私有工作区 · 方案预览</span>'}<span class="spacer"></span><span>交互原型 v0.7.1 · 未执行真实 AI、部署或引擎写入</span></footer>`;
 const next=document.querySelector('.workspace-body');if(next)next.scrollTop=scroll;
 document.querySelector('.nav-top')?.insertAdjacentHTML('beforeend','<button class="nav-dismiss icon-only" aria-label="关闭目录" onclick="closePanels()">×</button>');
 bindPreview();bindAgentPanel();bindAgentResize();
 if(focusId&&document.getElementById(focusId)){const input=document.getElementById(focusId);input.focus({preventScroll:true});if(typeof caret==='number'&&input.setSelectionRange)try{input.setSelectionRange(caret,caret);}catch{}}
}

function appbar(){return `<header class="appbar"><div class="brand">${brandMark()}<span>GameSparker</span></div><button class="agent-toggle" aria-label="切换 Agent 面板" title="显示或收起 Agent" onclick="agentToggle()">${icon('chat')}Agent</button><span class="project-label">Sylva <span class="muted">/</span> GameProject</span><span class="spacer"></span><label class="app-search">${icon('search')}<input type="search" placeholder="搜索资产、标签…" aria-label="搜索资源" value="${esc(S.query)}" oncompositionstart="this.dataset.composing='true'" oncompositionend="delete this.dataset.composing;setQuery(this.value)" oninput="if(!this.dataset.composing)setQuery(this.value)"><span class="keycap">Ctrl K</span></label><select class="edition-select" aria-label="版本预览" onchange="setEdition(this.value)"><option value="studio" ${isStudio()?'selected':''}>创空间 · 限额体验</option><option value="local" ${!isStudio()?'selected':''}>DGX · 私有部署</option></select><button class="icon-only" aria-label="项目设置" title="项目设置" onclick="warehouse()">${icon('settings')}</button></header>`;}

function workspaceTabs(){
 const open=S.openToolTabs||[],tools=[...new Set([...open,...(['godot','models'].includes(S.view)?[S.view]:[])])];
 return `<nav class="workspace-tabs" aria-label="工作区页面"><div class="workspace-tabstrip"><button class="${['library','tags'].includes(S.view)?'active':''}" aria-current="${['library','tags'].includes(S.view)?'page':'false'}" onclick="setView('library')">${icon('image')}资产</button><button class="${S.view==='team'?'active':''}" aria-current="${S.view==='team'?'page':'false'}" onclick="setView('team')">${icon('team')}团队评审</button>${tools.map(v=>`<div class="workspace-tab ${S.view===v?'active':''}"><button onclick="setView('${v}')">${icon(v==='godot'?'box':'cpu')}${v==='godot'?'Godot':'模型中心'}</button><button class="tab-close" aria-label="关闭${v==='godot'?'Godot':'模型中心'}页签" onclick="closeWorkspaceTab('${v}')">×</button></div>`).join('')}</div><div class="workspace-utilities"><button aria-label="交付菜单" title="交付" onclick="deliveryMenu(this)">${icon('download')}<span class="utility-label">交付</span>${icon('down')}</button><button aria-label="运行配置" title="运行配置" onclick="runtimeMenu(this)">${icon('settings')}<span class="utility-label">运行配置</span>${icon('down')}</button><button class="workspace-directory-toggle icon-only" aria-label="打开目录" title="项目目录" onclick="toggleNavigation()">${icon('folder')}</button><button class="icon-only ${uiPanels.details?'active':''}" data-action="details" aria-label="切换详情面板" title="资源与任务详情" onclick="toggleDetails()">${icon('split')}</button></div></nav>`;
}

function deliveryMenu(anchor){S.pop={mode:'delivery',anchor};mountPop(anchor,`<div class="popover-head">项目交付<button class="icon-only" aria-label="关闭交付菜单" onclick="closePop()">×</button></div><button class="option" aria-label="Godot 桥接" onclick="closePop();setView('godot')">${icon('box')}Godot 桥接<span class="spacer"></span>›</button><button class="option" ${!S.selected.length?'disabled':''} onclick="closePop();packageDialog()">${icon('download')}资源交付包</button><div class="menu-note">Unity / Unreal · 后续可选适配</div>`,300);}

function runtimeMenu(anchor){S.pop={mode:'runtime',anchor};mountPop(anchor,`<div class="popover-head">运行配置<button class="icon-only" aria-label="关闭运行配置" onclick="closePop()">×</button></div><button class="option" aria-label="模型中心" onclick="closePop();setView('models')">${icon('cpu')}模型中心<span class="spacer"></span>›</button><button class="option" onclick="closePop();featureDetail('acp')">${icon('spark')}Agent 接入<span class="spacer"></span><span class="muted tiny">${isStudio()?'需私有部署':'未连接'}</span></button>${isStudio()?'<button class="option" onclick="closePop();openQuota()">体验额度与保存期限</button>':''}<button class="option" onclick="closePop();localFeatures()">私有部署功能与状态</button>`,320);}

function closeWorkspaceTab(v){S.openToolTabs=(S.openToolTabs||[]).filter(x=>x!==v);if(S.view===v)setView('library');else shell();}

function navigator(){return `<aside class="navigator"><div class="nav-scroll">${assetDirectoryContent()}</div><div class="nav-footer"><button onclick="localFeatures()">${icon('box')}私有部署功能<span class="spacer"></span>›</button></div></aside>`;}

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
 window.addEventListener('resize',applyAgentWidth);
 const modal=document.getElementById('modal');let restore=null,hadDialog=false;
 new MutationObserver(()=>{const dialog=modal.querySelector('[role=dialog]');if(dialog&&!hadDialog){restore=document.activeElement;hadDialog=true;queueMicrotask(()=>dialog.querySelector('input,select,textarea,button')?.focus());}if(!dialog&&hadDialog){hadDialog=false;restore?.isConnected&&restore.focus();}}).observe(modal,{childList:true,subtree:true});
 document.addEventListener('keydown',e=>{const dialog=modal.querySelector('[role=dialog]');if(dialog&&e.key==='Tab'){const nodes=[...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea,[tabindex="0"]')].filter(n=>n.getClientRects().length),first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}
 if(e.key==='Escape'&&!dialog&&!S.pop&&(uiPanels.details||uiPanels.navigation||S.agentOverlay)){e.preventDefault();e.stopImmediatePropagation();closePanels();}},true);
 document.addEventListener('click',e=>{if(e.target.closest('.navigator .nav-link')&&innerWidth<=720&&uiPanels.navigation){uiPanels.navigation=false;shell();}});
}

const agentWidthStorageKey='gamesparker.agentPanelWidth.v1';
let agentPreferredWidth=null,agentResizeCleanup=null;
try{const value=Number(localStorage.getItem(agentWidthStorageKey));if(Number.isFinite(value)&&value>=280&&value<=640)agentPreferredWidth=value;}catch{}
function agentWidthBounds(){return {min:280,max:Math.max(280,Math.min(640,innerWidth-780))};}
function agentDefaultWidth(){return innerWidth>=1750?380:innerWidth<=1439?320:340;}
function applyAgentWidth(){
 const app=document.getElementById('app');if(!app)return;
 const {min,max}=agentWidthBounds(),width=Math.round(Math.max(min,Math.min(max,agentPreferredWidth??agentDefaultWidth())));
 app.style.setProperty('--agent-width',width+'px');
 const handle=app.querySelector('.agent-resizer');if(handle){handle.setAttribute('aria-valuemin',min);handle.setAttribute('aria-valuemax',max);handle.setAttribute('aria-valuenow',width);handle.setAttribute('aria-valuetext',width+' 像素');}
}
function saveAgentWidth(){try{if(agentPreferredWidth===null)localStorage.removeItem(agentWidthStorageKey);else localStorage.setItem(agentWidthStorageKey,String(agentPreferredWidth));}catch{}}
function bindAgentResize(){
 agentResizeCleanup?.();
 const panel=document.querySelector('#app>.agent-panel');if(!panel)return;
 panel.id='agent-panel';
 panel.insertAdjacentHTML('beforeend','<div class="agent-resizer" role="separator" tabindex="0" aria-label="调整 Agent 面板宽度" aria-orientation="vertical" aria-controls="agent-panel" title="拖动调整宽度 · 双击恢复默认 · 方向键微调"></div>');
 const handle=panel.querySelector('.agent-resizer');let drag=null;
 const finish=cancel=>{if(!drag)return;const previous=drag;drag=null;if(cancel)agentPreferredWidth=previous.preferred;document.body.classList.remove('agent-resizing');if(handle.hasPointerCapture(previous.id))handle.releasePointerCapture(previous.id);applyAgentWidth();if(!cancel)saveAgentWidth();};
 agentResizeCleanup=()=>finish(true);
 handle.addEventListener('pointerdown',e=>{if(e.button!==0||innerWidth<=1100)return;e.preventDefault();handle.focus({preventScroll:true});drag={id:e.pointerId,x:e.clientX,width:panel.getBoundingClientRect().width,preferred:agentPreferredWidth};handle.setPointerCapture(e.pointerId);document.body.classList.add('agent-resizing');});
 handle.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;const {min,max}=agentWidthBounds();agentPreferredWidth=Math.round(Math.max(min,Math.min(max,drag.width+e.clientX-drag.x)));applyAgentWidth();});
 handle.addEventListener('pointerup',()=>finish(false));handle.addEventListener('pointercancel',()=>finish(true));handle.addEventListener('lostpointercapture',()=>finish(true));
 handle.addEventListener('dblclick',()=>{finish(true);agentPreferredWidth=null;saveAgentWidth();applyAgentWidth();});
 handle.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag){e.preventDefault();finish(true);return;}if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const {min,max}=agentWidthBounds(),step=e.shiftKey?40:16;agentPreferredWidth=e.key==='Home'?min:e.key==='End'?max:Math.max(min,Math.min(max,panel.getBoundingClientRect().width+(e.key==='ArrowRight'?step:-step)));saveAgentWidth();applyAgentWidth();});
 applyAgentWidth();
}
