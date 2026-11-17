// Team review workflow. All mutable review data stays inside the current edition's S state.
function teamState(){
 if(!S.teamWorkflow)S.teamWorkflow={filters:{status:'',owner:'',type:'',reviewer:''},layout:'list',versions:{},reviews:{},events:[],sequence:0};
 return S.teamWorkflow;
}

function teamKey(index,version){return assets[index].id+'@'+version;}

function teamRecord(index,version){
 const state=teamState(),seed=teamRows.find(r=>r[7]===index),key=teamKey(index,version);
 if(!state.reviews[key])state.reviews[key]={key,index,version,status:version===seed?.[2]?seed[3]:'草稿',reviewer:'林青',note:'',events:[]};
 return state.reviews[key];
}

function teamItems(){
 const state=teamState();return teamRows.map(r=>{const version=state.versions[r[7]]||r[2],review=teamRecord(r[7],version);return {name:r[0],type:r[1],version,status:review.status,owner:r[4],check:r[5],lock:r[6],index:r[7],review};});
}

function teamFiltered(){
 const f=teamState().filters;return teamItems().filter(r=>(!f.status||r.status===f.status)&&(!f.owner||r.owner===f.owner)&&(!f.type||r.type===f.type)&&(!f.reviewer||(r.status==='待评审'&&r.review.reviewer===f.reviewer)));
}

function teamSelected(){return teamItems().find(r=>r.index===S.selected[0]);}

function teamSetFilter(key,value){teamState().filters[key]=value;closePop();shell();}

function teamResetFilters(){teamState().filters={status:'',owner:'',type:'',reviewer:''};shell();}

function teamSelect(index){S.selected=[index];S.insTab='info';uiPanels.details=true;shell();}

function teamNavigator(){
 const items=teamItems(),f=teamState().filters;
 const link=(label,count,status='',owner='',reviewer='')=>navlink(label,'list',count,`teamNavigate('${status}','${owner}','${reviewer}')`,false,f.status===status&&f.owner===owner&&f.reviewer===reviewer);
 return `<aside class="navigator"><div class="nav-scroll"><div class="nav-top">${icon('team')}团队协作</div><div class="nav-section">评审工作区</div>${link('全部协作资源',items.length)}${link('待我评审',items.filter(r=>r.status==='待评审'&&r.review.reviewer==='林青').length,'','','林青')}${link('我负责的',items.filter(r=>r.owner==='林青').length,'','林青')}${link('待修改',items.filter(r=>r.status==='待修改').length,'待修改')}<div class="nav-section">项目管理</div>${navlink('成员与权限','team',4,"warehouse()")}${navlink('协作说明','doc',undefined,"teamHelp()")}<div class="team-nav-note">当前成员：林青<br>评审结果绑定具体版本。</div></div>${compactNavFooter()}</aside>`;
}

function teamNavigate(status='',owner='',reviewer=''){teamState().filters={status,owner,reviewer,type:''};S.view='team';S.preview=false;uiPanels.navigation=false;shell();}

function teamHelp(){openExperienceDialog('协作流程说明','<ol class="team-help"><li>制作人提交一个明确版本，先核对交付清单。</li><li>指派评审人；意见与通过／退回结果绑定该版本。</li><li>退回后修改为新候选，再发起评审；旧记录保留。</li><li>通过评审仍需单独发布，工程不会自动更新。</li></ol><p class="layout-note">当前为界面流程演示，成员、检查结果和记录仅保存在此原型会话；未向真实成员发送通知。</p>');}

function team(){
 const state=teamState(),items=teamItems(),rows=teamFiltered(),f=state.filters;
 const options=(vals,selected)=>['',...vals].map(v=>`<option value="${esc(v)}" ${v===selected?'selected':''}>${v||'全部'}</option>`).join('');
 return toolbar('团队协作',`<span class="team-toolbar-count">待评审 ${items.filter(r=>r.status==='待评审').length} · 待修改 ${items.filter(r=>r.status==='待修改').length}</span><button class="${state.layout==='list'?'active':''}" aria-label="协作列表" onclick="teamState().layout='list';shell()">${icon('list')}列表</button><button class="${state.layout==='board'?'active':''}" aria-label="协作看板" onclick="teamState().layout='board';shell()">${icon('grid')}看板</button><button class="primary" onclick="teamReviewDialog()">发起评审</button>`)+`<div class="team-controls"><label>状态<select aria-label="协作状态筛选" onchange="teamSetFilter('status',this.value)">${options(['制作中','待评审','待修改','已通过'],f.status)}</select></label><label>负责人<select aria-label="协作负责人筛选" onchange="teamSetFilter('owner',this.value)">${options([...new Set(items.map(r=>r.owner))],f.owner)}</select></label><label>类型<select aria-label="协作类型筛选" onchange="teamSetFilter('type',this.value)">${options([...new Set(items.map(r=>r.type))],f.type)}</select></label><label class="team-my-review"><input type="checkbox" aria-label="只看待我评审" ${f.reviewer?'checked':''} onchange="teamSetFilter('reviewer',this.checked?'林青':'')">待我评审</label>${Object.values(f).some(Boolean)?'<button class="team-clear" onclick="teamResetFilters()">清除筛选</button>':''}</div><div class="workspace-body team-body">${!rows.length?'<div class="empty"><h3>没有匹配的协作资源</h3><button class="outline" onclick="teamResetFilters()">清除筛选</button></div>':state.layout==='list'?`<table class="list-table team-table"><thead><tr><th>资源与版本</th><th>状态</th><th>负责人</th><th>交付检查</th><th>评审人</th><th>资产占用</th></tr></thead><tbody>${rows.map(r=>`<tr data-team-index="${r.index}" class="${S.selected[0]===r.index?'selected':''}" tabindex="0" role="button" aria-label="查看${esc(r.name)}${r.version}评审" onclick="teamSelect(${r.index})" onkeydown="if(event.key==='Enter')teamSelect(${r.index})"><td><div class="row"><span class="row-thumb">${artwork(assets[r.index],r.index)}</span><div class="team-resource"><strong>${esc(r.name)}</strong><span>${r.version} · ${esc(r.type)}</span></div></div></td><td>${statusBadge(r.status)}</td><td>${r.owner}</td><td><button class="team-check ${r.check==='清单齐全'?'':'warning'}" onclick="event.stopPropagation();teamCheckDialog(${r.index})">${r.check==='清单齐全'?'✓ 清单齐全':'! 缺少配置'}</button></td><td>${r.status==='待评审'?r.review.reviewer:'—'}</td><td>${r.lock==='—'?'—':esc(r.lock)}</td></tr>`).join('')}</tbody></table>`:`<div class="team-board">${['制作中','待评审','待修改','已通过'].map(status=>{const group=rows.filter(r=>r.status===status);return `<section class="team-column"><header>${status}<span>${group.length}</span></header>${group.map(r=>`<button class="team-card ${S.selected[0]===r.index?'selected':''}" onclick="teamSelect(${r.index})"><div class="team-card-art">${artwork(assets[r.index],r.index)}</div><strong>${esc(r.name)}</strong><div><span>${r.version} · ${r.owner}</span><span class="${r.check==='清单齐全'?'':'warning'}">${r.check==='清单齐全'?'清单齐全':'缺少配置'}</span></div></button>`).join('')||'<p class="team-column-empty">暂无资源</p>'}</section>`;}).join('')}</div>`}</div><div class="main-foot"><span>${rows.length} 项协作资源${f.reviewer?' · 待 '+f.reviewer+' 评审':''}</span><span class="spacer"></span><span>评审与占用均为原型示例</span></div>`;
}

function teamInspector(){
 const r=teamSelected();
 if(!r||!teamFiltered().some(x=>x.index===r.index))return `<aside class="inspector"><header class="info-head">评审详情</header><div class="inspector-empty">${icon('chat')}<h3>选择一个协作版本</h3><p>查看交付检查、评审意见与处理记录。</p></div></aside>`;
 const rev=r.review,history=rev.events.slice().reverse();
 return `<aside class="inspector" tabindex="-1"><header class="info-head"><span>版本评审</span>${statusBadge(r.status)}</header><div class="info-scroll"><div class="team-detail-art">${artwork(assets[r.index],r.index,r.version==='V3'?3:4)}</div><div class="info-name">${esc(r.name)}</div><div class="info-meta">${assets[r.index].id} · <strong>${r.version}</strong></div><div class="team-version-note">本页操作只作用于 ${r.version}，历史和工程采用版本保持不变。</div><button class="outline team-open-resource" onclick="teamOpenAsset(${r.index})">${icon('eye')}查看资源与版本</button><div class="info-label">责任与交付</div>${[['负责人',r.owner],['评审人',rev.reviewer],['制作状态',r.status],['资产占用（示例）',r.lock==='—'?'未占用':r.lock]].map(([k,v])=>`<div class="info-row"><span>${k}</span><span>${esc(v)}</span></div>`).join('')}<button class="team-check-panel ${r.check==='清单齐全'?'':'warning'}" onclick="teamCheckDialog(${r.index})"><span>${r.check==='清单齐全'?'✓':'!'} ${r.check}</span>${icon('arrow')}</button>${r.status==='已通过'?'<p class="team-approved-note">此版本已通过评审。发布与引擎采用需在对应流程中单独确认。</p>':''}<div class="info-label">评审记录 <span class="muted">${history.length}</span></div>${history.length?history.map(e=>`<article class="team-event"><div><strong>${esc(e.action)}</strong><span>${esc(e.time)}</span></div><p>${esc(e.note)}</p><small>${esc(e.actor)} · ${r.version}</small></article>`).join(''):`<div class="team-event empty-event"><p>${r.status==='待评审'?'等待 '+rev.reviewer+' 对 '+r.version+' 提交意见。':'暂无本会话评审记录。'}</p></div>`}</div><footer class="info-actions">${r.status==='待评审'?`<button class="outline" onclick="teamDecisionDialog('return')">退回修改</button><button class="primary" onclick="teamDecisionDialog('approve')">通过评审</button>`:`<button class="primary" onclick="${r.status==='已通过'?'teamOpenAsset('+r.index+')':'teamReviewDialog('+r.index+')'}">${r.status==='已通过'?'查看评审版本':'发起评审'}</button>`}</footer></aside>`;
}

function teamCheckDialog(index){
 const r=teamItems().find(x=>x.index===index);if(!r)return;
 openExperienceDialog('交付检查 · '+r.version,`<div class="team-checklist"><div><span>源文件与版本</span><strong>✓ 已登记</strong></div><div><span>文件清单</span><strong>✓ 完整</strong></div><div><span>导入配置</span><strong class="${r.check==='清单齐全'?'':'warning'}">${r.check==='清单齐全'?'✓ 已提供':'! 缺少格尺寸与布局配置'}</strong></div></div>${r.check==='清单齐全'?'<p>可继续指定评审人并提交此版本。</p>':'<p>请制作人在新候选中补齐 Tilemap 的格尺寸、边距与布局配置，再重新检查。本原型会阻止该版本提交，避免把缺失配置带入评审。</p>'}<p class="layout-note">检查结果是预置示例，未读取或校验真实源文件。</p>`);
}

function teamVersionChoices(index){
 const r=teamItems().find(x=>x.index===index),a=assets[index];
 return [...new Set([r.version,...(a.projectVersions||[]).map(x=>x.id),...(r.status==='已通过'?[]:[a.version])])];
}

function teamReviewDialog(index=S.selected[0]){
 if(!allowProjectWrite())return;
 const r=teamItems().find(x=>x.index===index)||teamItems()[0];index=r.index;
 const choices=teamVersionChoices(index),members=['林青','陆川','周野','夏禾'];
 openExperienceDialog('发起版本评审',`<label class="team-field">资源<select id="team-review-resource" aria-label="评审资源" onchange="teamReviewDialog(Number(this.value))">${teamItems().map(x=>`<option value="${x.index}" ${x.index===index?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label><label class="team-field">提交版本<select id="team-review-version" aria-label="评审版本">${choices.map(v=>`<option>${v}</option>`).join('')}</select></label><label class="team-field">评审人<select id="team-reviewer" aria-label="选择评审人">${members.map(m=>`<option ${m===r.review.reviewer?'selected':''}>${m}</option>`).join('')}</select></label><label class="team-field">提交说明<textarea id="team-request-note" aria-label="评审提交说明" placeholder="说明本次需要重点检查的内容"></textarea></label><div class="team-check-panel ${r.check==='清单齐全'?'':'warning'}">${r.check==='清单齐全'?'✓ 交付清单齐全':'! 缺少配置，补齐后再发起评审'}</div><p class="team-form-error" id="team-form-error" role="alert"></p><p class="layout-note">仅记录本会话演示，不向成员发送通知。</p>`,`<button onclick="teamCheckDialog(${index})">查看检查项</button><button class="primary" onclick="teamSubmitReview(${index})">提交评审示例</button>`);
}

function teamSubmitReview(index){
 if(!allowProjectWrite())return false;
 const r=teamItems().find(x=>x.index===index),error=document.getElementById('team-form-error');
 const fail=message=>{if(error)error.textContent=message;return false;};
 if(!r)return fail('资源不存在，请重新选择。');
 if(r.check!=='清单齐全')return fail('缺少导入配置；请补齐格尺寸与布局配置后再提交。');
 const version=document.getElementById('team-review-version')?.value,reviewer=document.getElementById('team-reviewer')?.value,note=document.getElementById('team-request-note')?.value.trim();
 if(!teamVersionChoices(index).includes(version))return fail('请选择当前资源的有效版本。');
 if(!['林青','陆川','周野','夏禾'].includes(reviewer))return fail('请选择项目内的评审人。');
 const rev=teamRecord(index,version);
 if(rev.status==='已通过'||(assets[index].version===version&&assets[index].status==='已发布'))return fail('此版本已通过或已发布，请选择新的候选版本。');
 if(!note)return fail('请填写提交说明，方便评审人理解本次变更。');
 teamState().versions[index]=version;rev.status='待评审';rev.reviewer=reviewer;rev.note=note;teamEvent(rev,'发起评审',note,'当前成员 → '+reviewer);
 S.selected=[index];closeDialog();shell();toast(version+' 评审示例已登记，未发送通知');return true;
}

function teamEvent(rev,action,note,actor='林青'){
 const state=teamState(),event={id:++state.sequence,key:rev.key,version:rev.version,action,note,actor,time:new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})};
 rev.events.push(event);state.events.push(event);
}

function teamDecisionDialog(action){
 if(!allowProjectWrite())return;const r=teamSelected();if(!r||r.status!=='待评审'){toast('请选择一个待评审版本');return;}
 const title=action==='approve'?'确认通过评审':'退回修改';
 openExperienceDialog(title,`<div class="team-decision-target"><strong>${esc(r.name)}</strong><span>${r.version} · 以 ${r.review.reviewer} 的评审视角演示</span></div><label class="team-field">评审意见 <span class="warning">必填</span><textarea id="team-decision-note" aria-label="评审意见" placeholder="${action==='approve'?'记录通过依据与检查范围':'写明需要修改的位置和期望结果'}"></textarea></label><p class="team-form-error" id="team-form-error" role="alert"></p><p class="layout-note">${action==='approve'?'通过后状态变为“已通过”，不会自动发布或更新工程。':'退回后状态变为“待修改”，当前版本和全部记录保留。'}当前为会话内流程演示。</p>`,`<button class="${action==='approve'?'primary':'outline'}" onclick="teamConfirmDecision('${action}','${r.review.key}')">${action==='approve'?'确认通过':'确认退回'}</button>`);
}

function teamConfirmDecision(action,key){
 if(!allowProjectWrite())return false;
 const rev=teamState().reviews[key],note=document.getElementById('team-decision-note')?.value.trim(),error=document.getElementById('team-form-error');
 const fail=message=>{if(error)error.textContent=message;return false;};
 if(!['approve','return'].includes(action)||!rev||rev.status!=='待评审')return fail('评审状态已变化，请关闭后重新查看。');
 if(!note)return fail('请填写评审意见后再确认。');
 const row=teamItems().find(x=>x.index===rev.index);if(row.check!=='清单齐全'&&action==='approve')return fail('交付配置尚未齐全，不能通过评审。');
 rev.status=action==='approve'?'已通过':'待修改';rev.note=note;
 teamEvent(rev,action==='approve'?'通过评审':'退回修改',note,rev.reviewer);
 closeDialog();shell();toast(rev.version+' 已记录'+(action==='approve'?'通过':'退回')+'意见（演示）');return true;
}

function teamOpenAsset(index){
 const r=teamItems().find(x=>x.index===index);if(!r)return;
 S.returnContext={view:'team',label:'返回团队协作',selected:[index],teamFilters:structuredClone(teamState().filters),teamLayout:teamState().layout};
 S.detailOrigin='team';S.selected=[index];openPreview(index);S.previewVersion=r.version;S.insTab='comments';uiPanels.details=true;shell();
}
