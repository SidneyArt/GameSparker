function agentState(){
 if(!S.agentWorkspace){const contexts=S.selected?.length?S.selected.slice(0,1).map(i=>agentAssetRef(i)):[];S.agentWorkspace={counter:1,current:'chat-1',provider:'builtin',target:isStudio()?'cloud':'local',historyOpen:false,sessions:[{id:'chat-1',title:'新会话',archived:false,draft:'',contexts,messages:[],error:'',updated:Date.now()}]};}
 return S.agentWorkspace;
}

function agentAssetRef(index){const a=assets[index];return {id:a.id,name:a.name,version:index===S.selected[0]?currentVersion():a.version};}

function agentSession(){const state=agentState();return state.sessions.find(s=>s.id===state.current)||state.sessions.find(s=>!s.archived)||state.sessions[0];}

function agentPanel(){
 const state=agentState(),chat=agentSession();
 return `<aside class="agent-panel" aria-label="Agent 对话面板">
  <div class="sidebar-brand-row"><div class="sidebar-brand" aria-label="GameSparker">${brandMark()}<span>GameSparker</span></div><button class="icon-only sidebar-collapse" aria-label="收起 Agent 面板" title="折叠侧栏" onclick="agentToggle()">${sidebarCollapseIcon()}</button></div>
  <header class="agent-panel-head">
   ${icon('chat')}<h2 title="${esc(chat.title)}">${esc(chat.title)}</h2>${chat.archived?'<span class="badge">已归档</span>':''}
   <button class="icon-only" aria-label="会话历史" aria-expanded="${state.historyOpen}" title="会话历史" onclick="agentToggleHistory()">${icon('history')}</button>
   <button class="icon-only" aria-label="新建会话" title="新建会话" onclick="agentNewSession()">${icon('plus')}</button>
  </header>
  ${state.historyOpen?agentHistoryPanel(chat,state.sessions):''}
  <div class="agent-messages" role="log" aria-label="会话内容">${chat.messages.length?chat.messages.map(m=>m.kind==='user'?`<div class="agent-message user" aria-label="你"><p>${esc(m.text)}</p></div>`:agentTaskCard(m)).join(''):agentEmptyState(chat)}</div>
  ${chat.archived?`<div class="agent-archived-footer"><span>${icon('folder')} 已归档 · 只读</span><button class="outline" onclick="agentRestoreCurrent()">恢复会话</button></div>`:agentComposer(chat,state)}
 </aside>`;
}

function agentHistoryPanel(chat,sessions){
 const recent=sessions.filter(s=>!s.archived).sort((a,b)=>b.updated-a.updated),archived=sessions.filter(s=>s.archived).sort((a,b)=>b.updated-a.updated);
 return `<section class="agent-history" aria-label="会话列表"><div class="agent-history-top"><strong>最近会话</strong>${chat.archived?'':`<button aria-label="归档当前会话" onclick="agentArchiveCurrent()">${icon('folder')}归档当前会话</button>`}</div>
 ${recent.map(agentHistoryRow).join('')}<details ${chat.archived?'open':''}><summary>已归档的会话 · ${archived.length}</summary>${archived.length?archived.map(agentHistoryRow).join(''):'<p>暂无归档</p>'}</details></section>`;
}

function agentEmptyState(chat){
 if(chat.archived)return '<p class="agent-empty-note">会话中暂无消息</p>';
 return `<div class="agent-empty">
  <section aria-label="会话素材">
   <h3>引用素材</h3>
   ${chat.contexts.length?`<div class="agent-start-contexts">${chat.contexts.map(agentStartContext).join('')}</div>`:
   `<div class="agent-start-no-context"><span>从资产库选一项素材开始。</span><button class="small-link" onclick="agentAttachSelection()">${icon('plus')}引用当前所选</button></div>`}
  </section>
  <section aria-label="快捷操作">
   <h3>快捷操作</h3>
   <div class="agent-quick-actions">
    <button aria-label="制作头像候选" onclick="agentSuggest('制作一个 256 × 256 的透明头像，保留角色特征。')">${icon('image')}<span><strong>制作头像候选</strong><small>256 × 256 · PNG</small></span></button>
    <button aria-label="整理资源标签" onclick="agentSuggest('整理所选资源的标签和描述，先给出建议，确认后再应用。')">${icon('filter')}<span><strong>整理资源标签</strong><small>预览标签与描述建议</small></span></button>
   </div>
  </section>
 </div>`;
}

function agentStartContext(context,index){
 const assetIndex=assets.findIndex(asset=>asset.id===context.id),asset=assets[assetIndex];
 const thumbnail=asset?versionArtwork(asset,assetIndex,context.version):icon('image');
 return `<div class="agent-start-context">
  <button class="agent-start-reference" aria-label="查看 ${esc(context.name)} ${esc(context.version)}" onclick="agentOpenContext(${index})">
   <span class="agent-start-thumb" aria-hidden="true">${thumbnail}</span>
   <span class="agent-start-name"><strong title="${esc(context.name)}">${esc(context.name)}</strong><small>${esc(context.version)}${asset?' · '+esc(asset.format):''}</small></span>
  </button>
  <button class="icon-only agent-start-remove" aria-label="移除上下文 ${esc(context.name)}" title="移除引用" onclick="agentRemoveContext(${index})">×</button>
 </div>`;
}

function agentComposer(chat,state){
 const studio=isStudio(),blocked=state.provider!=='builtin'||(!studio&&state.target==='ssh');
 return `<div class="agent-composer"><div class="agent-input-surface">
 ${chat.messages.length&&chat.contexts.length?`<div class="agent-contexts">${chat.contexts.map((c,i)=>`<span class="agent-context-chip"><button title="查看 ${esc(c.name)} ${esc(c.version)}" onclick="agentOpenContext(${i})">${icon('image')}<span>${esc(c.name)}</span><strong>${esc(c.version)}</strong></button><button class="agent-context-remove" aria-label="移除上下文 ${esc(c.name)}" title="移除引用" onclick="agentRemoveContext(${i})">×</button></span>`).join('')}</div>`:''}
 <textarea id="agent-prompt" aria-label="Agent 需求" placeholder="${chat.contexts.length?'描述想做的修改…':'引用资源，写下你的需求…'}" oninput="agentSession().draft=this.value" onkeydown="if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();agentSend()}">${esc(chat.draft)}</textarea>
 ${chat.error?`<p class="agent-error" role="alert">${esc(chat.error)}</p>`:''}
 ${blocked?`<div class="agent-connection-note"><span>${state.provider!=='builtin'?'外部 Agent 尚未连接':'SSH 节点尚未连接'}</span><button onclick="agentConfigure()">配置</button></div>`:''}
 <div class="agent-compose-actions">
  <button class="agent-attach" aria-label="引用选中资源" title="引用右侧选中的资源" onclick="agentAttachSelection()">${icon('plus')}</button>
  <div class="agent-settings"><select aria-label="选择 Agent" title="选择 Agent" onchange="agentSetProvider(this.value)"><option value="builtin" ${state.provider==='builtin'?'selected':''}>内置 Agent</option>${!studio?`<option value="codex" ${state.provider==='codex'?'selected':''}>Codex · ACP</option><option value="claude" ${state.provider==='claude'?'selected':''}>Claude Code · ACP</option>`:''}</select>
  ${studio?'':`<select aria-label="Agent 执行位置" title="Agent 执行位置" onchange="agentSetTarget(this.value)"><option value="local" ${state.target==='local'?'selected':''}>DGX · 本机</option><option value="ssh" ${state.target==='ssh'?'selected':''}>SSH · 未连接</option></select>`}</div>
  <button class="primary agent-send" aria-label="发送 Agent 需求" title="发送 · Enter" ${blocked?'disabled':''} onclick="agentSend()"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" stroke-linejoin="round" stroke-linecap="round"/></svg></button>
 </div></div>
 <div class="agent-prototype-note"><span class="agent-location">${icon(studio?'server':'monitor')}${studio?'创空间 · 云端':'私有工作区'}</span><span>流程演示 · 未运行真实 AI</span></div>
 </div>`;
}
function agentHistoryRow(s){return `<div class="agent-history-row ${agentState().current===s.id?'active':''}"><button onclick="agentSelectSession('${s.id}')"><span>${esc(s.title)}</span><small>${new Date(s.updated).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</small></button></div>`;}

function agentTaskCard(task){
 const metadata=task.action==='organize',locked=agentSession().archived;
 const states={planned:'待检查',needsFix:'待修正',ready:'待确认',saved:metadata?'已应用':'已保存',cancelled:'已取消',blocked:'需处理'};
 const summary={planned:metadata?'已整理出以下属性建议。':task.specFeedback?'已按反馈调整输出计划，可以重新检查。':'已根据引用素材拟定头像输出规格。',needsFix:'当前方案沿用了素材规格。头像交付要求为 256 × 256 PNG，请修正输出计划。',ready:metadata?'示例检查通过，可以应用以下属性。':'输出计划通过规格检查，可以保存候选。',saved:metadata?'已更新所选资源的标签和描述。':'候选已保存，可以打开查看或发起评审。',cancelled:'已取消本次变更。',blocked:'检查未通过，请查看原因并重新检查。'};
 return `<article class="agent-task" data-task-id="${task.id}">
 <div class="agent-task-heading"><span class="agent-response-mark">${icon('spark')}</span><strong>Agent</strong><span class="badge">${states[task.phase]||esc(task.phase)}</span></div>
 <p>${summary[task.phase]||''}</p>${agentTaskChanges(task,metadata)}
 <details class="agent-worklog" ${(task.logOpen??(task.phase==='blocked'))?'open':''} ontoggle="agentSetTaskDisclosure('${task.id}','logOpen',this.open)"><summary>工作过程</summary><ol>
 <li><span>读取引用</span><small>${task.contexts.map(c=>`${esc(c.name)} ${esc(c.version)}`).join('、')}</small></li>
 ${task.specFeedback?`<li><span>首轮规格检查 · 需要修正</span><small>${esc(agentSpecLabel(task.specFeedback))} → 256 × 256 · PNG</small></li>`:''}
 ${task.specFeedback&&task.correctedSpec?'<li><span>已修正输出计划</span><small>256 × 256 · PNG</small></li>':''}
 <li><span>${task.phase==='blocked'?'检查未通过':['ready','saved'].includes(task.phase)?(task.correctedSpec?'复检通过':'检查通过'):task.correctedSpec?'待复检':task.phase==='needsFix'?'等待修正方案':'规格检查'}</span><small>${metadata?'核对输入版本、标签和描述。':'核对计划尺寸、格式、输入版本和候选额度。'}</small></li>
 <li><span>${task.phase==='saved'?'已确认变更':task.phase==='cancelled'?'方案已取消':'等待确认变更'}</span></li>
 </ol></details>
 ${task.phase==='ready'&&isStudio()?`<p class="agent-quota-note">确认后使用 1 次体验额度 · ${metadata?Math.ceil(task.bytes/1024)+' KiB':'2 MiB'}</p>`:''}
 ${task.error?`<p class="agent-error" role="alert">${esc(task.error)}</p>`:''}
 <div class="agent-task-actions">${['planned','blocked'].includes(task.phase)?`<button ${locked?'disabled':''} class="primary" onclick="agentCheckTask('${task.id}')">${task.correctedSpec?'重新检查':'演示检查'}</button>`:task.phase==='needsFix'?`<button ${locked?'disabled':''} class="primary" onclick="agentCorrectSpec('${task.id}')">按反馈修正方案</button>`:task.phase==='ready'?`<button ${locked?'disabled':''} class="primary" onclick="agentConfirmTask('${task.id}')">${metadata?'确认应用建议':'确认保存候选'}</button>`:task.phase==='saved'?`<button class="outline" onclick="agentViewOutput('${task.id}')">${metadata?'查看资源':'查看候选'}</button>`:''}
 ${task.phase==='saved'&&!metadata?`<button ${locked?'disabled':''} onclick="agentReviewOutput('${task.id}')">送审</button>`:['planned','ready','needsFix','blocked'].includes(task.phase)?`<button ${locked?'disabled':''} onclick="agentCancelTask('${task.id}')">取消</button>`:task.phase==='cancelled'?`<button ${locked?'disabled':''} onclick="agentRetryTask('${task.id}')">调整需求</button>`:''}</div>
 </article>`;
}

function agentTaskChanges(task,metadata){
 const saved=task.phase==='saved';
 if(metadata){
  return `<details class="agent-change-summary agent-suggestions" ${task.suggestionsOpen?'open':''} ontoggle="agentSetTaskDisclosure('${task.id}','suggestionsOpen',this.open)"><summary>${icon('doc')}<span>${saved?'已整理':'属性变更'} · ${task.suggestions.length} 项资源</span>${icon('down')}</summary>${task.suggestions.map(c=>`<div><strong>${esc(c.name)} · ${esc(c.version)}</strong><p>标签　${c.tags.map(esc).join('、')}</p><p>描述　${esc(c.description)}</p></div>`).join('')}</details>`;
 }
 const ref=saved&&task.output?task.output:task.contexts[0],index=assets.findIndex(a=>a.id===ref.id),asset=assets[index];
 const preview=asset?artwork(asset,index,['V2','V3'].includes(ref.version)?3:4):icon('image');
 const spec=saved&&asset?`${asset.dim} · ${asset.format}`:agentSpecLabel(agentOutputSpec(task));
 return `<div class="agent-change-summary agent-asset-change"><span class="agent-change-thumb" aria-hidden="true">${preview}</span><div><strong>${esc(ref.name)} <b>${esc(ref.version)}</b></strong><small>${saved?'已保存候选':'计划输出'} · ${esc(spec)}</small></div></div>`;
}
function bindAgentPanel(){const state=agentState(),el=document.querySelector('.agent-messages');if(state.scrollToEnd){if(el)el.scrollTop=el.scrollHeight;state.scrollToEnd=false;}else if(el)el.scrollTop=state.scrollTop||0;if(state.focusPrompt){document.getElementById('agent-prompt')?.focus();state.focusPrompt=false;}}

function agentToggleHistory(){agentState().historyOpen=!agentState().historyOpen;shell();}

function agentNewSession(){const state=agentState(),id='chat-'+(++state.counter);state.sessions.push({id,title:'新会话',archived:false,draft:'',contexts:[],messages:[],error:'',updated:Date.now()});state.current=id;state.historyOpen=false;state.focusPrompt=true;shell();}

function agentSelectSession(id){const state=agentState();if(!state.sessions.some(s=>s.id===id))return;state.current=id;state.historyOpen=false;state.scrollToEnd=true;shell();}

function agentArchiveCurrent(){const chat=agentSession();chat.archived=true;chat.updated=Date.now();agentState().historyOpen=true;shell();}

function agentRestoreCurrent(){agentSession().archived=false;agentState().historyOpen=false;shell();}

function agentSuggest(text){const chat=agentSession();if(chat.archived)return;chat.draft=text;chat.error='';agentState().focusPrompt=true;shell();}

function agentAttachSelection(){S.agentCollapsed=false;S.agentOverlay=true;if(agentSession().archived)agentNewSession();const chat=agentSession();if(!S.selected?.length){chat.error='先在右侧选择资源，再添加到上下文。';shell();return false;}for(const index of S.selected){if(!assets[index])continue;const ref=agentAssetRef(index);if(!chat.contexts.some(c=>c.id===ref.id&&c.version===ref.version))chat.contexts.push(ref);}const overLimit=chat.contexts.length>6;chat.contexts=chat.contexts.slice(0,6);chat.error=overLimit?'每次最多引用 6 项，当前输入框中已列出本次引用。':'';shell();return true;}

function agentRemoveContext(index){const chat=agentSession();if(chat.archived)return;chat.contexts.splice(index,1);shell();}

function agentOpenContext(index){const ref=agentSession().contexts[index],i=assets.findIndex(a=>a.id===ref?.id);if(i<0)return;S.selected=[i];openPreview(i);S.previewVersion=ref.version;loadAnnotations();shell();}

function agentSetProvider(value){if(!['builtin','codex','claude'].includes(value)||(isStudio()&&value!=='builtin'))return false;agentState().provider=value;agentSession().error='';shell();return true;}

function agentSetTarget(value){if(isStudio()||!['local','ssh'].includes(value))return false;agentState().target=value;agentSession().error='';shell();return true;}

function agentConfigure(){const state=agentState();if(state.provider!=='builtin')featureDetail('acp');else if(!isStudio()&&state.target==='ssh'){setView('models');setTarget('ssh');}else featureDetail('models');}

function agentTask(id){return agentSession().messages.find(m=>m.kind==='task'&&m.id===id);}

function agentSetTaskDisclosure(id,key,open){if(!['logOpen','suggestionsOpen'].includes(key))return;const task=agentTask(id);if(task)task[key]=open;}

function agentCheckWritable(chat=agentSession()){try{assertProjectWrite(2*1024*1024,true);return true;}catch(e){chat.error=e.message;shell();return false;}}

function agentSend(){
 const state=agentState(),chat=agentSession();if(chat.archived)return false;
 const prompt=(document.getElementById('agent-prompt')?.value??chat.draft).trim();
 if(!prompt){chat.error='请先描述制作或修改目标。';state.focusPrompt=true;shell();return false;}
 if(state.provider!=='builtin'||(!isStudio()&&state.target==='ssh')){chat.error='此执行目标尚未连接，请先完成配置。';shell();return false;}
 if(!chat.contexts.length){chat.error='请先引用至少一项资源，作为制作上下文。';shell();return false;}
 try{assertProjectWrite(0,true);}catch(e){chat.error=e.message;shell();return false;}
 const input=assets.find(a=>a.id===chat.contexts[0].id);if(!input){chat.error='输入资源已不存在，请重新引用。';shell();return false;}
 if(chat.messages.some(m=>m.kind==='task'&&['planned','ready','needsFix','blocked'].includes(m.phase))){chat.error='请先确认或取消当前方案，再发送新需求。';shell();return false;}
 const action=/整理|标签|归类|命名/.test(prompt)?'organize':'image';let suggestions=[];if(action==='organize'){try{suggestions=agentBuildSuggestions(chat.contexts);}catch(e){chat.error=e.message;shell();return false;}}
 const bytes=action==='organize'?new TextEncoder().encode(JSON.stringify(suggestions)).byteLength:2*1024*1024;try{assertProjectWrite(bytes,true);}catch(e){chat.error=e.message;shell();return false;}
 chat.messages.push({kind:'user',text:prompt});
 chat.messages.push({kind:'task',id:'task-'+prototypeUuid().slice(0,8),phase:'planned',prompt,action,suggestions,bytes,contexts:structuredClone(chat.contexts),baseVersion:input.version,provider:state.provider,target:state.target,error:'',outputSpec:action==='image'?{dim:input.dim,format:input.format}:undefined});
 if(chat.title==='新会话')chat.title=prompt.slice(0,22);chat.draft='';chat.error='';chat.updated=Date.now();state.scrollToEnd=true;shell();return true;
}

function agentValidateTask(task){
 if(!task)throw Error('方案不存在');
 assertProjectWrite(agentTaskBytes(task),true);
 if(task.action==='organize'){for(const change of task.suggestions){const a=assets.find(a=>a.id===change.id);if(!a||a.version!==change.baseVersion||JSON.stringify(a.tags)!==JSON.stringify(change.originalTags)||a.description!==change.originalDescription)throw Error('资源或属性已发生变化，请重新生成整理建议。');}return assets.findIndex(a=>a.id===task.contexts[0].id);}
 const ref=task.contexts[0],index=assets.findIndex(a=>a.id===ref.id);if(index<0)throw Error('输入资源已不存在，请重新引用。');
 const a=assets[index];if(a.version!==task.baseVersion)throw Error('输入资源已有新版本，请取消当前方案并重新引用。');
 if(isStudio()&&!needsSeparateCandidate(a,true)&&a.projectVersions.length>=EXPERIENCE_LIMITS.versions)throw Error('该资产已达到 5 个项目版本，请导出或重置体验。');
 return index;
}

function agentOutputSpec(task){
 const source=assets.find(a=>a.id===task.contexts[0]?.id);
 return task.outputSpec||{dim:source?.dim||'未知尺寸',format:source?.format||'未知格式'};
}

function agentSpecLabel(spec){return spec.dim+' · '+spec.format;}

function agentCheckTask(id){
 const task=agentTask(id);
 if(agentSession().archived||!task||!['planned','blocked'].includes(task.phase))return false;
 try{
  agentValidateTask(task);
  const spec=task.action==='image'?agentOutputSpec(task):null;
  const mismatch=spec&&(!/^256\s*[x×]\s*256(?:\s*px)?$/i.test(spec.dim.trim())||spec.format.toUpperCase()!=='PNG');
  if(mismatch)task.specFeedback={...spec};
  task.phase=mismatch?'needsFix':'ready';
  task.error='';agentState().scrollToEnd=true;shell();return !mismatch;
 }catch(e){task.phase='blocked';task.error=e.message;shell();return false;}
}

function agentCorrectSpec(id){
 const task=agentTask(id);
 if(agentSession().archived||task?.phase!=='needsFix')return false;
 task.outputSpec={dim:'256 × 256',format:'PNG'};task.correctedSpec=true;task.phase='planned';
 agentState().scrollToEnd=true;shell();return true;
}

function agentCancelTask(id){const chat=agentSession(),task=agentTask(id);if(chat.archived||!task||!['planned','ready','needsFix','blocked'].includes(task.phase))return false;task.phase='cancelled';task.error='';shell();return true;}

function agentConfirmTask(id){
 const chat=agentSession(),task=agentTask(id);if(chat.archived||!task||task.phase!=='ready')return false;
 if(task.action==='organize'){try{return agentConfirmMetadata(task);}catch(e){task.phase='blocked';task.error=e.message;shell();return false;}}
 let index;try{index=agentValidateTask(task);}catch(e){task.phase='blocked';task.error=e.message;shell();return false;}
 const previous={selected:[...S.selected],view:S.view,preview:S.preview,previewVersion:S.previewVersion,insTab:S.insTab};
 S.selected=[index];S.preview=true;S.previewVersion=task.contexts[0].version;
 const ok=createDemoCandidate({bytes:2*1024*1024,ai:true,note:'Agent 方案确认：'+task.prompt+'（流程演示，未执行 AI）'});
 if(!ok){Object.assign(S,previous);task.phase='blocked';task.error='保存未完成，请核对额度和输入后重试。';shell();return false;}
 task.phase='saved';task.output={id:active().id,name:active().name,version:active().version};task.error='';agentState().scrollToEnd=true;shell();return true;
}

function agentRetryTask(id){const chat=agentSession(),task=agentTask(id);if(chat.archived||!task)return;chat.draft=task.prompt;chat.contexts=structuredClone(task.contexts);chat.error='';agentState().focusPrompt=true;shell();}

function agentViewOutput(id){const task=agentTask(id),index=assets.findIndex(a=>a.id===task?.output?.id);if(index<0)return;S.selected=[index];openPreview(index);S.previewVersion=task.output.version;loadAnnotations();shell();}

function agentReviewOutput(id){
 const task=agentTask(id);
 if(agentSession().archived||task?.phase!=='saved'||!task.output)return;
 teamStartCandidateReview(task.output.id,task.output.version);
}

function agentStartFromSelection(prompt=''){S.agentCollapsed=false;S.agentOverlay=true;const chat=agentSession();if(chat.archived)agentNewSession();agentAttachSelection();if(prompt)agentSession().draft=prompt;agentState().focusPrompt=true;shell();}

function agentComposeTask(kind='image'){agentStartFromSelection(kind==='organize'?'整理所选资源的标签和描述，先给出建议，确认后再应用。':'制作一个 256 × 256 的透明头像，保留角色特征。');}

function agentTaskBytes(task){return task.action==='organize'?task.bytes:2*1024*1024;}

function agentBuildSuggestions(contexts){
 return contexts.map(c=>{const a=assets.find(a=>a.id===c.id);if(!a)throw Error('上下文资源已不存在，请重新引用。');const label={'UI 资源':'界面','Tilemap':'地形','策划设计':'设定','2D 角色原画':'角色','3D 角色资源':'角色'}[a.type]||'场景';
 return {id:a.id,name:a.name,version:c.version,baseVersion:a.version,originalTags:[...a.tags],originalDescription:a.description,tags:[...new Set([...a.tags,label])],description:a.type+' · '+a.dim+' · 来源 '+c.version+'（整理建议示例）'};
 });
}

function agentConfirmMetadata(task){
 const changes=task.suggestions,bytes=agentTaskBytes(task);assertProjectWrite(bytes,true);
 for(const change of changes){const a=assets.find(a=>a.id===change.id);if(!a||a.version!==change.baseVersion||JSON.stringify(a.tags)!==JSON.stringify(change.originalTags)||a.description!==change.originalDescription)throw Error('资源或属性已发生变化，请重新生成整理建议。');}
 for(const change of changes){const a=assets.find(a=>a.id===change.id);a.tags=[...change.tags];a.description=change.description;}
 if(isStudio()){S.experience.bytes+=bytes;S.experience.aiUsed++;S.experience.events.push({operation:'agent-organize',assets:changes.map(x=>x.id),bytes,ai:true});}
 task.output={id:changes[0].id,name:changes[0].name,version:changes[0].version};task.phase='saved';task.error='';agentState().scrollToEnd=true;shell();return true;
}
