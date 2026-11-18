// Team review workflow. All mutable review data stays inside the current project's S state.
function teamState(){
 if(!S.teamWorkflow)S.teamWorkflow={filters:{status:'',owner:'',type:'',reviewer:''},layout:'list',versions:{},reviews:{},events:[],sequence:0};
 return S.teamWorkflow;
}

function teamKey(index,version){
 const asset=assets[index],draft=asset.projectVersions?.find(item=>item.id===version)?.draftId;
 return asset.id+'@'+version+(draft?'@'+draft:'');
}

function teamRecord(index,version){
 const state=teamState(),seed=teamRows.find(r=>r[7]===index&&r[2]===version),key=teamKey(index,version);
 const stored=assets[index].projectVersions?.find(v=>v.id===version);
 if(!state.reviews[key])state.reviews[key]={key,index,version,status:stored?.status||(version===seed?.[2]?seed[3]:'草稿'),reviewer:'林青',note:'',events:[]};
 return state.reviews[key];
}

function teamItems(){
 const item=(index,version,owner,check)=>{
  const a=assets[index],review=teamRecord(index,version);
  return {name:a.name,type:a.type,index,version,owner,check,status:review.status,review};
 };
 const candidates=[];
 assets.forEach((asset,index)=>{
  if(isSvnPilotAsset(asset)){
   const draft=asset.projectVersions?.find(version=>version.draftId);
   if(draft)candidates.push(item(index,draft.id,asset.author||'林青','清单齐全'));
   return;
  }
  if(!asset._project)return;
  const owner=teamRows.find(row=>assets[row[7]].id===asset.origin?.asset)?.[4]||asset.author||'林青';
  for(const v of [...(asset.projectVersions||[])].reverse())candidates.push(item(index,v.id,owner,asset.type==='Tilemap'?'缺少配置':'清单齐全'));
 });
 return [...candidates,...teamRows.map(row=>item(row[7],row[2],row[4],row[5]))];
}

function teamFiltered(){
 const f=teamState().filters;return teamItems().filter(r=>(!f.status||r.status===f.status)&&(!f.owner||r.owner===f.owner)&&(!f.type||r.type===f.type)&&(!f.reviewer||(r.status==='待评审'&&r.review.reviewer===f.reviewer)));
}

function teamSelected(){const i=S.selected[0],version=teamState().versions[i];return teamFiltered().find(r=>r.index===i&&(!version||r.version===version));}

function teamSetFilter(key,value){teamState().filters[key]=value;closePop();shell();}

function teamResetFilters(){teamState().filters={status:'',owner:'',type:'',reviewer:''};shell();}

function teamSelect(index,version){
 const row=teamFiltered().find(r=>r.index===index&&(!version||r.version===version));if(!row)return;
 teamState().versions[index]=row.version;S.selected=[index];S.insTab='info';uiPanels.details=true;shell();
}

function teamSetLayout(layout){
 if(!['list','grid'].includes(layout)||teamState().layout===layout)return;
 teamState().layout=layout;shell();
 document.querySelector('.team-view-switch [aria-pressed="true"]')?.focus({preventScroll:true});
}

function teamSelectItem(key){
 const row=teamFiltered().find(r=>r.review.key===key);if(!row)return;
 teamState().versions[row.index]=row.version;S.selected=[row.index];S.insTab='info';
 // Keep the clicked item in place so the next click can open the same version.
 for(const item of document.querySelectorAll('[data-team-key]')){
  const selected=item.dataset.teamKey===key;
  item.classList.toggle('selected',selected);
  item.setAttribute('aria-pressed',String(selected));
 }
 const submit=document.getElementById('team-submit');
 submit.disabled=!teamCanSubmit(row);
 submit.title=submit.disabled?'请选择草稿、制作中或待修改的版本':'';
 document.getElementById('team-feedback').disabled=false;
 const detail=document.createElement('template');
 detail.innerHTML=inspector();
 document.querySelector('.studio-workspace .inspector').replaceChildren(...detail.content.firstElementChild.childNodes);
}

function teamOpenFeedback(key){
 const row=teamFiltered().find(r=>r.review.key===key);if(!row)return;
 teamOpenAsset(row.index,false,row.version,true);
}

function teamStartCandidateReview(assetId,version){
 const row=teamItems().find(r=>assets[r.index].id===assetId&&r.version===version);if(!row)return false;
 teamState().filters={status:'',owner:'',type:'',reviewer:''};
 S.agentOverlay=false;
 setView('team');teamSelect(row.index,version);
 if(teamCanSubmit(row))teamReviewDialog(row.index,version);
 return true;
}

function teamCanSubmit(row){return !!row&&['草稿','制作中','待修改'].includes(row.status)&&!(assets[row.index].status==='已发布'&&assets[row.index].version===row.version);}

function teamNavigator(){
 const items=teamItems(),f=teamState().filters;
 const link=(label,count,status='',owner='',reviewer='')=>navlink(label,'list',count,`teamNavigate('${status}','${owner}','${reviewer}')`,false,f.status===status&&f.owner===owner&&f.reviewer===reviewer);
 return `<aside class="navigator"><div class="nav-scroll"><div class="nav-top">${icon('team')}团队协作</div><div class="nav-section">评审工作区</div>${link('全部协作资源',items.length)}${link('待我评审',items.filter(r=>r.status==='待评审'&&r.review.reviewer==='林青').length,'','','林青')}${link('我负责的',items.filter(r=>r.owner==='林青').length,'','林青')}${link('待修改',items.filter(r=>r.status==='待修改').length,'待修改')}<div class="nav-section">项目管理</div>${navlink('成员与权限','team',4,"warehouse()")}${navlink('协作说明','doc',undefined,"teamHelp()")}<div class="team-nav-note">当前成员：林青<br>评审结果绑定具体版本。</div></div>${compactNavFooter()}</aside>`;
}

function teamNavigate(status='',owner='',reviewer=''){teamState().filters={status,owner,reviewer,type:''};S.view='team';S.preview=false;uiPanels.navigation=false;shell();}

function teamHelp(){openExperienceDialog('协作流程说明','<ol class="team-help"><li>在资产库制作并保存草稿，按需发起评审。</li><li>双击版本查看大图，写意见或添加标记。</li><li>评审结束后回到资产库确认提交。已入库版本可手动同步到链接项目。</li></ol><p class="layout-note">评审记录保存在此页面会话。</p>');}

function team(){
 const items=teamItems(),rows=teamFiltered(),f=teamState().filters,current=teamSelected();
 const options=(vals,selected)=>['',...vals].map(v=>`<option value="${esc(v)}" ${v===selected?'selected':''}>${esc(v||'全部')}</option>`).join('');
 const layout=teamState().layout;
 const itemAttributes=r=>`data-team-key="${esc(r.review.key)}" data-team-index="${r.index}" data-team-version="${esc(r.version)}"
  aria-label="查看${esc(r.name)}${esc(r.version)}评审" aria-pressed="${current?.review.key===r.review.key}" title="双击查看大图并批注"
  onclick="if(event.detail)teamSelectItem(this.dataset.teamKey);else teamOpenFeedback(this.dataset.teamKey)"
  ondblclick="teamOpenFeedback(this.dataset.teamKey)"`;
 const tableRow=r=>`<tr ${itemAttributes(r)} class="${current?.review.key===r.review.key?'selected':''}" tabindex="0" role="button"
  onkeydown="if(event.key==='Enter'||event.code==='Space'){event.preventDefault();teamOpenFeedback(this.dataset.teamKey)}">
 <td><div class="row"><span class="row-thumb">${versionArtwork(assets[r.index],r.index,r.version)}</span><div class="team-resource"><strong>${esc(r.name)}</strong><span>${esc(r.version)} · ${esc(r.type)}</span></div></div></td>
 <td>${statusBadge(r.status)}</td><td>${esc(r.owner)}</td><td>${r.status==='待评审'?esc(r.review.reviewer):'—'}</td></tr>`;
 const gridCard=r=>`<button type="button" ${itemAttributes(r)} class="team-card ${current?.review.key===r.review.key?'selected':''}">
  <span class="team-card-art">${versionArtwork(assets[r.index],r.index,r.version)}<span class="thumb-version">${esc(r.version)}</span></span>
  <span class="team-resource"><strong>${esc(r.name)}</strong><span>${esc(r.type)}</span></span>
  <span class="team-card-meta">${statusBadge(r.status)}<span>${esc(r.owner)}</span></span></button>`;
 const switcher=`<div class="team-view-switch" role="group" aria-label="评审视图">${[['list','列表视图'],['grid','网格视图']].map(([value,label])=>
  `<button type="button" class="outline ${layout===value?'active':''}" aria-label="${label}" title="${label}" aria-pressed="${layout===value}" onclick="teamSetLayout('${value}')">${icon(value)}</button>`).join('')}</div>`;
 const content=layout==='grid'? `<div class="team-grid">${rows.map(gridCard).join('')}</div>`:
  `<table class="list-table team-table"><thead><tr><th>资源与版本</th><th>状态</th><th>负责人</th><th>评审人</th></tr></thead><tbody>${rows.map(tableRow).join('')}</tbody></table>`;
 return toolbar('评审',`<span class="team-toolbar-count">${rows.length} 个版本</span>
  <button id="team-feedback" class="outline" aria-label="查看大图并批注" title="查看大图并批注" ${current?'':'disabled'} onclick="teamOpenFeedback(teamSelected()?.review.key)">${icon('chat')}批注</button>
  <button id="team-submit" class="primary" ${teamCanSubmit(current)?'':'disabled title="请选择草稿、制作中或待修改的版本"'} onclick="teamReviewDialog()">发起评审</button>`) +
 `<div class="team-controls"><label>状态<select aria-label="协作状态筛选" onchange="teamSetFilter('status',this.value)">${options(['草稿','制作中','待评审','待修改','已通过'],f.status)}</select></label>
 <label>负责人<select aria-label="协作负责人筛选" onchange="teamSetFilter('owner',this.value)">${options([...new Set(items.map(r=>r.owner))],f.owner)}</select></label>
 <label class="team-my-review"><input type="checkbox" aria-label="只看待我评审" ${f.reviewer?'checked':''} onchange="teamSetFilter('reviewer',this.checked?'林青':'')">待我评审</label>${Object.values(f).some(Boolean)?'<button class="team-clear" onclick="teamResetFilters()">清除筛选</button>':''}${switcher}</div>
 <div class="workspace-body team-body">${rows.length?content:'<div class="empty"><h3>没有匹配的评审</h3><button class="outline" onclick="teamResetFilters()">清除筛选</button></div>'}</div>`;
}

function teamInspector(){
 const r=teamSelected();
 if(!r)return `<aside class="inspector"><header class="info-head">评审详情</header><div class="inspector-empty">${icon('chat')}<h3>选择一个资源版本</h3></div></aside>`;
 const rev=r.review,history=rev.events.slice().reverse();
 const actions=r.status==='待评审'?`<footer class="info-actions"><button class="outline" onclick="teamDecisionDialog('return')">退回修改</button><button class="primary" onclick="teamDecisionDialog('approve')">通过评审</button></footer>`:
  r.status==='已通过'?`<footer class="info-actions"><button class="outline" onclick="teamReturnToAsset(${r.index})">返回资产库</button></footer>`:'';
 return `<aside class="inspector" tabindex="-1"><header class="info-head"><span>版本评审</span>${statusBadge(r.status)}</header>
 <div class="info-scroll"><button class="team-detail-art team-preview-open" aria-label="大图预览 ${esc(r.version)}" onclick="teamOpenAsset(${r.index})">${versionArtwork(assets[r.index],r.index,r.version)}<span>${icon('expand')}大图预览</span></button><div class="info-name">${esc(r.name)}</div>
 <div class="info-meta">${esc(r.version)} · ${esc(r.type)}</div>
 <div class="info-label">评审信息</div><div class="info-row"><span>负责人</span><span>${esc(r.owner)}</span></div>
 <div class="info-row"><span>评审人</span><span>${r.status==='草稿'||r.status==='制作中'?'待指派':esc(rev.reviewer)}</span></div>
 <button class="team-check-panel ${r.check==='清单齐全'?'':'warning'}" onclick="teamCheckDialog(${r.index})"><span>${r.check==='清单齐全'?'✓':'!'} ${esc(r.check)}</span>${icon('arrow')}</button>
 <div class="info-label">评审记录${history.length?' · '+history.length:''}</div>
 ${history.length?history.map(e=>`<article class="team-event"><div><strong>${esc(e.action)}</strong><span>${esc(e.time)}</span></div><p>${esc(e.note)}</p><small>${esc(e.actor)}</small>${e.regions?.length?`<div class="team-event-markers">${e.regions.map(number=>`<button class="small-link" onclick="teamOpenAsset(${r.index});locateAnnotation(${number-1})">定位标记 ${number}</button>`).join('')}</div>`:''}</article>`).join(''):`<p class="team-empty-record">${r.status==='待评审'?'等待 '+esc(rev.reviewer)+' 的意见。':'暂无记录。'}</p>`}</div>${actions}</aside>`;
}

function teamCheckDialog(index){
 const r=teamSelected();if(!r||r.index!==index)return;
 openExperienceDialog('交付检查 · '+r.version,`<div class="team-checklist"><div><span>源文件与版本</span><strong>✓ 已登记</strong></div><div><span>文件清单</span><strong>✓ 完整</strong></div><div><span>导入配置</span><strong class="${r.check==='清单齐全'?'':'warning'}">${r.check==='清单齐全'?'✓ 已提供':'! 缺少格尺寸与布局配置'}</strong></div></div><p class="layout-note">示例清单检查</p>`);
}

function teamReviewDialog(index=S.selected[0],version=teamSelected()?.version){

 const r=teamSelected();if(!r||r.index!==index||r.version!==version||!teamCanSubmit(r))return;
 const members=['林青','陆川','周野','夏禾'];
 openExperienceDialog('发起版本评审',`<div class="team-decision-target"><strong>${esc(r.name)}</strong><span>${esc(version)} · ${esc(r.type)}</span></div>
 <label class="team-field">评审人<select id="team-reviewer" aria-label="选择评审人">${members.map(m=>`<option ${m===r.review.reviewer?'selected':''}>${m}</option>`).join('')}</select></label>
 <label class="team-field">提交说明<textarea id="team-request-note" aria-label="评审提交说明" placeholder="希望评审人重点看什么？"></textarea></label>
 <div class="team-check-panel ${r.check==='清单齐全'?'':'warning'}">${r.check==='清单齐全'?'✓ 交付清单齐全':'! 缺少格尺寸与布局配置'}</div>
 <p class="team-form-error" id="team-form-error" role="alert"></p>`,`<button class="primary" data-version="${esc(version)}" onclick="teamSubmitReview(${index},this.dataset.version)">提交评审示例</button>`);
}

function teamSubmitReview(index,version){

 const r=teamSelected(),error=document.getElementById('team-form-error');
 const fail=message=>{if(error)error.textContent=message;return false;};
 if(!r||r.index!==index||r.version!==version||!teamCanSubmit(r))return fail('资源或版本状态已变化，请重新选择。');
 if(r.check!=='清单齐全')return fail('缺少导入配置，请补齐格尺寸与布局配置后再提交。');
 const reviewer=document.getElementById('team-reviewer')?.value,note=document.getElementById('team-request-note')?.value.trim();
 if(!['林青','陆川','周野','夏禾'].includes(reviewer))return fail('请选择项目内的评审人。');
 if(!note)return fail('请填写提交说明。');
 const rev=r.review;rev.status='待评审';rev.reviewer=reviewer;rev.note=note;teamEvent(rev,'发起评审',note,'当前成员 → '+reviewer);
 S.selected=[index];teamState().versions[index]=version;closeDialog();shell();toast(version+' 已进入待评审');return true;
}

function teamEvent(rev,action,note,actor='林青'){
 const state=teamState(),event={id:++state.sequence,key:rev.key,version:rev.version,action,note,actor,time:new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})};
 const a=assets[rev.index],v=a.projectVersions?.find(record=>record.id===rev.version&&(a._project||record.draftId));
 if(v){v.status=rev.status;if(a.version===rev.version)a.status=rev.status;}
 rev.events.push(event);state.events.push(event);
 return event;
}

function teamReviewRound(review){
 return review.events.findLast(event=>event.action==='发起评审')?.id||0;
}

function teamPreviewRow(){
 const origin=S.returnContext;
 if(!S.preview||!origin?.reviewKey||origin.index!==S.selected[0]||origin.version!==currentVersion())return null;
 return teamItems().find(row=>row.review.key===origin.reviewKey);
}

function teamPreviewActions(row){
 if(row.status!=='待评审')return '';
 const returning=S.returnContext.returning;
 return `<button class="${returning?'primary':'outline'}" onclick="teamDecisionDialog('return')">${returning?'填写退回意见':'退回修改'}</button>
  ${returning?'':'<button class="primary" onclick="teamDecisionDialog(\'approve\')">通过评审</button>'}`;
}

function teamPreviewInspector(){
 return `<aside class="inspector" tabindex="-1"><header class="info-head">评审批注</header><div class="info-scroll">${comments()}</div></aside>`;
}

function teamDecisionRegions(row){
 const round=teamReviewRound(row.review),seed=seededComments()?2:0;
 return (S.annotationSets?.[versionKey()]||[]).flatMap((region,i)=>
  region.reviewKey===row.review.key&&region.reviewRound===round?[seed+i+1]:[]);
}

function teamDecisionDialog(action){

 const previewRow=teamPreviewRow(),r=previewRow||(S.view==='team'?teamSelected():null);
 if(!r||r.status!=='待评审'){toast('请选择一个待评审版本');return;}
 if(previewRow&&S.regionDraft){toast('请先保存或取消正在编辑的标记');return;}
 const returning=action==='return';
 if(returning&&!previewRow){teamOpenAsset(r.index,true);return;}
 if(returning&&!S.returnContext.returning){
  S.returnContext.returning=true;S.annotationTool='rect';
  if(innerWidth<=760)uiPanels.details=false;
  shell();return;
 }
 const regions=returning?teamDecisionRegions(r):[];
 const title=returning?'退回修改':'确认通过评审';
 const followup=returning?`<p class="layout-note">${regions.length?'随退回记录附上标记 '+regions.join('、')+'。':'可先在画布上标记位置，也可直接填写整体意见。'}</p>`:
  '<p class="layout-note">通过后会记录评审结果。回到资产库可确认提交。</p>';
 const draft=returning?S.returnContext.decisionNote||'':'';
 openExperienceDialog(title,`<div class="team-decision-target"><strong>${esc(r.name)}</strong><span>${esc(r.version)} · ${esc(r.review.reviewer)}</span></div>
 <label class="team-field">评审意见<textarea id="team-decision-note" aria-label="评审意见" ${returning?'oninput="S.returnContext.decisionNote=this.value"':''} placeholder="${returning?'写明需要修改的内容与期望结果':'记录通过依据与检查范围'}">${esc(draft)}</textarea></label>
 ${followup}<p class="team-form-error" id="team-form-error" role="alert"></p>`,
 `${returning?'<button onclick="teamContinueMarking()">继续标记</button>':''}<button class="primary" data-key="${esc(r.review.key)}" onclick="teamConfirmDecision('${action}',this.dataset.key)">${returning?'确认退回':'确认通过'}</button>`);
}

function teamContinueMarking(){
 closeDialog();
 uiPanels.details=innerWidth>760;
 S.annotationTool='rect';
 shell();
}

function teamConfirmDecision(action,key){

 const rev=teamState().reviews[key],note=document.getElementById('team-decision-note')?.value.trim(),error=document.getElementById('team-form-error');
 const fail=message=>{if(error)error.textContent=message;return false;};
 if(!['approve','return'].includes(action)||!rev||rev.status!=='待评审')return fail('评审状态已变化，请关闭后重新查看。');
 if(!note)return fail('请填写评审意见后再确认。');
 const row=teamPreviewRow()||(S.view==='team'?teamSelected():null);
 if(!row||row.review.key!==key||action==='return'&&!S.returnContext?.returning)return fail('请重新选择要处理的版本。');
 if(row.check!=='清单齐全'&&action==='approve')return fail('交付配置尚未齐全，不能通过评审。');
 rev.status=action==='approve'?'已通过':'待修改';rev.note=note;
 const event=teamEvent(rev,action==='approve'?'通过评审':'退回修改',note,rev.reviewer);
 closeDialog();
 if(action==='approve'){
  if(S.preview)closePreview();else shell();
  toast(rev.version+' 已通过评审');
  return true;
 }
 event.regions=teamDecisionRegions(row);
 if(S.preview)closePreview();else shell();
 toast(rev.version+' 已记录退回意见（演示）');return true;
}

function teamReturnToAsset(index){
 const asset=assets[index];
 if(!asset)return;
 if(isSvnPilotAsset(asset)){openSvnPilotAsset();return;}
 S.scope='全部资源';S.query='';S.filters=defaultAssetFilters();S.directoryMode='library';
 setView('library');
 selectAsset(index);
 uiPanels.details=true;shell();
 document.querySelector('[data-asset-index="'+index+'"]')?.scrollIntoView({block:'nearest'});
}

function teamOpenAsset(index,returning=false,version=teamState().versions[index],marking=returning){
 const r=teamFiltered().find(row=>row.index===index&&(!version||version===row.version));if(!r)return;
 teamState().versions[index]=r.version;
 S.returnContext={view:'team',label:'返回评审',index,version:r.version,reviewKey:r.review.key,returning,scroll:document.querySelector('.workspace-body')?.scrollTop||0};
 openPreview(index,{version:r.version,tab:'comments',tool:marking?'rect':''});
}
