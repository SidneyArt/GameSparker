function shell(){
 const old=document.querySelector('.workspace-body'),scroll=old?.scrollTop||0;
 if(S.view==='library'&&!S.preview){const visible=new Set(results().map(r=>r.i));S.selected=S.selected.filter(i=>visible.has(i));}
 const app=document.getElementById('app');app.className=[uiPanels.details?'detail-open':'',uiPanels.hidden?'inspector-hidden':'',uiPanels.navigation?'nav-open':'',S.preview?'is-preview':''].filter(Boolean).join(' ');
 app.innerHTML=appbar()+rail()+navigator()+`<main class="main" id="main">${main()}</main>`+inspector()+`<button class="panel-backdrop" aria-label="关闭侧栏" onclick="closePanels()"></button><footer class="global-status"><span class="status-online"><i class="status-dot"></i>${isStudio()?'创空间体验项目':'DGX 私有工作区'}</span><span class="spacer"></span><span>交互原型 v0.6 · AI、部署与引擎操作未执行</span></footer>`;
 const next=document.querySelector('.workspace-body');if(next)next.scrollTop=scroll;
 document.querySelector('.nav-top')?.insertAdjacentHTML('beforeend','<button class="nav-dismiss icon-only" aria-label="关闭目录" onclick="closePanels()">×</button>');
 bindPreview();
}

function navigator(){
 if(S.view==='team')return teamNavigator();
 let inner='';
 if(S.view==='models')inner=modelNavigator();
 else if(S.view==='godot')inner=godotNavigator();
 else inner=`<div class="nav-top">${icon('folder')}森屿计划</div><div class="nav-upload"><button class="primary" onclick="experienceImport()">${icon('upload')}导入素材</button></div>
 ${[['全部资源','grid'],['我的收藏','bookmark'],['最近添加','clock']].map(([n,i])=>navlink(n,i,undefined,`setScope('${n}')`,false,S.scope===n&&S.view==='library')).join('')}
 <div class="nav-section">文件夹</div>${[['角色与世界观','folder'],['场景与地形','folder'],['UI 与交互','folder']].map(([n,i])=>navlink(n,i,undefined,`setScope('${n}')`,false,S.scope===n)).join('')}
 <div class="nav-section">资产类型</div>${typeNames.slice(0,5).map((n,i)=>navlink(n,['doc','image','grid','image','box'][i],undefined,`setFilter('type','${n}')`,false,S.filters.type===n)).join('')}
 <details class="nav-group"><summary>标签与整理</summary>${navlink('标签管理','tag',undefined,"setView('tags')",false,S.view==='tags')}${['森林阵营','自然机械','角色'].map(t=>navlink(t,'tag',undefined,`quickTag('${t}')`,false,S.filters.tags.includes(t))).join('')}${['未分类','未标记'].map(n=>navlink(n,'folder',undefined,`setScope('${n}')`,false,S.scope===n)).join('')}</details>
 <details class="nav-group" ${S.saved.length?'open':''}><summary>智能集合${S.saved.length?' · '+S.saved.length:''}</summary>${S.saved.map((n,i)=>navlink(esc(typeof n==='string'?n:n.name),'filter',undefined,`loadSmart(${i})`)).join('')}${navlink('保存当前筛选','plus',undefined,"saveSmart()")}</details>`;
 return `<aside class="navigator"><div class="nav-scroll">${inner}</div>${compactNavFooter()}</aside>`;
}

function compactNavFooter(){return `<div class="nav-footer">${isStudio()?`<button aria-label="查看体验额度" onclick="openQuota()"><span>${formatMiB(S.experience.bytes)} / 100 MiB</span><span class="spacer"></span><span>${expiryLabel()}</span></button>`:''}<button onclick="localFeatures()">${icon('box')}私有部署功能<span class="spacer"></span>›</button></div>`;}

function library(){
 const selected=S.selected.length>0;
 return `<div class="library-toolbar"><div class="crumb"><strong>${esc(S.scope)}</strong><span class="library-count">${results().length}</span></div><span class="spacer"></span><button ${!selected?'disabled':''} onclick="creativeTask('organize')">${icon('spark')}AI 整理</button><button ${!selected?'disabled':''} onclick="packageDialog()">${icon('download')}导出</button><button aria-label="排序" title="${S.sort==='name'?'名称 A–Z':'最近更新'}" onclick="toggleSort()">${icon('down')}排序</button><button aria-label="显示设置" onclick="displaySettings(this)">${icon(S.layout==='grid'?'grid':'list')}显示</button></div>`+filterbar()+conditions()+selectionToolbar()+`<div class="workspace-body" id="library-scroll">${resourceContent()}</div><div class="main-foot"><span id="result-count">${results().length} 项资源</span><span>选中 ${S.selected.length} 项</span><span class="spacer"></span><span>双击预览 · 勾选多选</span></div>`;
}

function renderInspector(){
 if(teamPreviewRow())return teamPreviewInspector();
 if(S.view==='team')return teamInspector();if(S.view==='models')return modelInspector();if(S.view==='godot')return godotInspector();if(S.view==='tags')return tagInspector();if(S.selected.length>1&&!S.preview)return batchInspector();
 return `<aside class="inspector" tabindex="-1"><header class="info-head"><span>资源详情</span><button class="icon-only" aria-label="更多资源操作" onclick="assetMenu(event,${S.selected[0]})">•••</button></header><div class="info-tabs"><button class="${S.insTab==='info'?'active':''}" onclick="setTab('info')">信息</button><button class="${S.insTab==='comments'?'active':''}" onclick="setTab('comments')">批注</button><button class="${S.insTab==='versions'?'active':''}" onclick="openVersions()">版本</button></div><div class="info-scroll">${S.insTab==='versions'?versionPanel():S.insTab==='comments'?comments():assetInfo()}</div><footer class="info-actions">${active().localFile?.ownerId===active().id&&currentVersion()==='V1'?`<button class="outline" onclick="sourceFileAction()">${['ASEPRITE','MD'].includes(active().format)?'下载源文件':'下载原图'}</button>`:''}<button class="primary" onclick="creativeTask()">${icon('spark')}AI 创作</button></footer></aside>`;
}

function setView(v){if(v==='versions'){openVersions();return;}closePop();S.returnContext=null;S.view=v;S.preview=false;S.insTab='info';S.compare=false;if(v==='team')S.selected=[1];shell();}

function warehouse(){openExperienceDialog('项目设置',`<div class="quota-summary"><div class="quota-row"><span>版本存储</span><strong>内置版本库</strong></div><div class="quota-row"><span>项目</span><span>${isStudio()?'限额体验 · 临时保存':'私有团队 · 自主管理'}</span></div></div><div class="feature-shortcuts"><button onclick="featureDetail('team')">成员与权限 <span class="feature-state preview">方案预览</span></button><button onclick="featureDetail('svn')">SVN 部署与接入 <span class="feature-state local">私有版可选</span></button><button onclick="localFeatures()">私有部署功能与状态</button></div>`);}
