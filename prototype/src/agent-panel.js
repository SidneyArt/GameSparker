function agentState(){
 if(!S.agentWorkspace){const contexts=S.selected?.length?S.selected.slice(0,1).map(i=>agentAssetRef(i)):[];S.agentWorkspace={counter:1,current:'chat-1',provider:'builtin',target:isStudio()?'cloud':'local',historyOpen:false,sessions:[{id:'chat-1',title:'新会话',archived:false,draft:'',contexts,messages:[],error:'',updated:Date.now()}]};}
 return S.agentWorkspace;
}

function agentAssetRef(index){const a=assets[index];return {id:a.id,name:a.name,version:index===S.selected[0]?currentVersion():a.version};}

function agentSession(){const state=agentState();return state.sessions.find(s=>s.id===state.current)||state.sessions.find(s=>!s.archived)||state.sessions[0];}

function agentPanel(){
 const state=agentState(),chat=agentSession(),blocked=state.provider!=='builtin'||(!isStudio()&&state.target==='ssh');
 const history=state.sessions.filter(s=>!s.archived),archived=state.sessions.filter(s=>s.archived);
 return `<aside class="agent-panel" aria-label="Agent 对话面板">
 <div class="sidebar-brand-row"><div class="sidebar-brand" aria-label="GameSparker">${brandMark()}<span>GameSparker</span></div><button class="icon-only sidebar-collapse" aria-label="收起 Agent 面板" title="折叠侧栏" onclick="agentToggle()">${sidebarCollapseIcon()}</button></div><header class="agent-panel-head"><span>${icon('chat')}Agent</span><span class="spacer"></span><button class="icon-only" aria-label="会话历史" title="会话历史" onclick="agentToggleHistory()">${icon('history')}</button><button class="icon-only" aria-label="新建会话" title="新建会话" onclick="agentNewSession()">${icon('plus')}</button></header>
 ${state.historyOpen?`<div class="agent-history"><div class="agent-history-label">会话</div>${history.map(s=>agentHistoryRow(s)).join('')}<details ${chat.archived?'open':''}><summary>已归档的会话 · ${archived.length}</summary>${archived.length?archived.map(s=>agentHistoryRow(s)).join(''):'<p>暂无归档</p>'}</details></div>`:''}
 <div class="agent-conversation-heading"><span class="truncate">${esc(chat.title)}</span>${chat.archived?'<span class="badge">已归档</span>':`<button aria-label="归档当前会话" title="归档当前会话" class="icon-only" onclick="agentArchiveCurrent()">${icon('folder')}</button>`}</div>
 <div class="agent-messages" role="log" aria-label="会话内容">${chat.messages.length?chat.messages.map(m=>m.kind==='user'?`<div class="agent-message user"><div class="agent-message-label">你</div><p>${esc(m.text)}</p></div>`:agentTaskCard(m)).join(''):`<div class="agent-empty">${icon('spark')}<h3>围绕资源开始创作</h3><p>引用素材，描述修改目标。变更确认后保存为候选版本。</p><button onclick="agentSuggest('制作一个 256 × 256 的透明头像，保留角色特征。')">制作头像候选</button><button onclick="agentSuggest('根据当前设计规范检查素材，并给出修改方案。')">检查资源规格</button></div>`}</div>
 ${chat.archived?`<div class="agent-archived-footer"><span>归档会话只读</span><button class="outline" onclick="agentRestoreCurrent()">恢复会话</button></div>`:`<div class="agent-composer">
 <div class="agent-contexts">${chat.contexts.map((c,i)=>`<span class="agent-context-chip"><button title="查看 ${esc(c.name)} ${c.version}" onclick="agentOpenContext(${i})">${icon('image')}<span>${esc(c.name)}</span><strong>${c.version}</strong></button><button class="agent-context-remove" aria-label="移除上下文 ${esc(c.name)}" onclick="agentRemoveContext(${i})">×</button></span>`).join('')}</div>
 <textarea id="agent-prompt" aria-label="Agent 需求" placeholder="描述想做的修改…（Enter 发送）" oninput="agentSession().draft=this.value" onkeydown="if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();agentSend()}">${esc(chat.draft)}</textarea>
 ${chat.error?`<p class="agent-error" role="alert">${esc(chat.error)}</p>`:''}
 ${blocked?`<div class="agent-connection-note"><span>${state.provider!=='builtin'?'外部 Agent 尚未连接':'SSH 节点尚未连接'}</span><button onclick="agentConfigure()">配置</button></div>`:''}
 <div class="agent-compose-actions"><button aria-label="引用选中资源" title="将右侧选中的资源加入上下文" onclick="agentAttachSelection()">${icon('plus')}引用资源</button><span class="spacer"></span><button class="primary agent-send" aria-label="发送 Agent 需求" ${blocked?'disabled':''} onclick="agentSend()">↑</button></div>
 <div class="agent-settings"><select aria-label="选择 Agent" onchange="agentSetProvider(this.value)"><option value="builtin" ${state.provider==='builtin'?'selected':''}>内置 Agent</option>${!isStudio()?`<option value="codex" ${state.provider==='codex'?'selected':''}>Codex · ACP</option><option value="claude" ${state.provider==='claude'?'selected':''}>Claude Code · ACP</option>`:''}</select>${isStudio()?'<span class="agent-location">创空间 · 云端</span>':`<select aria-label="Agent 执行位置" onchange="agentSetTarget(this.value)"><option value="local" ${state.target==='local'?'selected':''}>DGX · 本机</option><option value="ssh" ${state.target==='ssh'?'selected':''}>SSH · 未连接</option></select>`}</div>
 <div class="agent-prototype-note">流程演示 · 未运行真实 AI</div>
 </div>`}
 </aside>`;
}

function agentHistoryRow(s){return `<div class="agent-history-row ${agentState().current===s.id?'active':''}"><button onclick="agentSelectSession('${s.id}')"><span>${esc(s.title)}</span><small>${new Date(s.updated).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</small></button></div>`;}

function agentTaskCard(task){
 const metadata=task.action==='organize',locked=agentSession().archived;const states={planned:'待检查',ready:'待确认',saved:metadata?'已应用建议':'已保存候选',cancelled:'已取消',blocked:'检查未通过'},done=['ready','saved'].includes(task.phase);
 return `<article class="agent-task" data-task-id="${task.id}"><div class="agent-task-heading">${icon('spark')}<strong>${metadata?'资源整理建议':'候选制作方案'}</strong><span class="spacer"></span><span class="badge">${states[task.phase]||task.phase}</span></div><p>${task.phase==='planned'?(metadata?'已固定输入资源，先预览属性建议，再确认应用。':'已固定输入版本。先查看规格检查，再决定是否保存候选。'):task.phase==='ready'?(metadata?'建议已经准备好，确认后只更新项目中的标签和描述。':'示例检查已完成。确认后创建候选，保留源资源与历史版本。'):task.phase==='saved'?(metadata?'整理建议已应用，文件版本保持不变。':'候选已加入当前项目，可以在右侧继续检查和评审。'):task.phase==='cancelled'?'本次方案已取消，没有创建候选或扣减额度。':'请处理提示后重新检查。'}</p>
 <details class="agent-worklog" ${(task.logOpen??(task.phase==='blocked'))?'open':''} ontoggle="agentSetTaskDisclosure('${task.id}','logOpen',this.open)"><summary>工作过程 · ${done?'3 项示例记录':'输入与检查'}</summary><ol><li><span>读取上下文</span><small>${task.contexts.map(c=>esc(c.name)+' '+c.version).join('、')}</small></li><li><span>${done?'规格检查 · 示例通过':'待演示规格检查'}</span><small>${metadata?'检查建议字段，不改名或移动源文件。':'输出 256 × 256 RGBA PNG；当前不检测真实文件。'}</small></li><li><span>${task.phase==='saved'?(metadata?'属性变更已登记':'候选记录已登记'):'待用户确认变更'}</span><small>${metadata?'更新项目标签与描述，文件版本不变。':'新增候选，不修改已发布源资源。'}</small></li></ol></details>
 <div class="agent-change-summary"><span>${icon('image')}${metadata?(task.phase==='saved'?'已整理 ':'建议整理 ')+task.suggestions.length+' 项属性':task.phase==='saved'?'已保存 1 项候选':'计划变更 1 项资源'}</span><small>${task.phase==='saved'?esc(task.output?.name||'')+' '+(task.output?.version||''):metadata?Math.ceil(task.bytes/1024)+' KiB 示例占用 · 1 次 AI 额度':'2 MiB 示例占用 · 1 次 AI 额度'}</small></div>
 ${metadata?'<details class="agent-suggestions" '+(task.suggestionsOpen?'open':'')+' ontoggle="agentSetTaskDisclosure(\''+task.id+'\',\'suggestionsOpen\',this.open)"><summary>查看属性变更</summary>'+task.suggestions.map(c=>'<div><strong>'+esc(c.name)+'</strong><p>标签：'+c.tags.map(esc).join('、')+'</p><p>描述：'+esc(c.description)+'</p></div>').join('')+'</details>':''}
 ${task.error?`<p class="agent-error" role="alert">${esc(task.error)}</p>`:''}
 <div class="agent-task-actions">${['planned','blocked'].includes(task.phase)?`<button ${locked?'disabled':''} class="primary" onclick="agentCheckTask('${task.id}')">演示检查</button>`:task.phase==='ready'?`<button ${locked?'disabled':''} class="primary" onclick="agentConfirmTask('${task.id}')">${metadata?'确认应用建议':'确认保存候选'}</button>`:task.phase==='saved'?`<button class="outline" onclick="agentViewOutput('${task.id}')">${metadata?'查看资源':'查看候选'}</button>`:''}${['planned','ready','blocked'].includes(task.phase)?`<button ${locked?'disabled':''} onclick="agentCancelTask('${task.id}')">取消</button>`:`<button ${locked?'disabled':''} onclick="agentRetryTask('${task.id}')">调整需求</button>`}</div>
 </article>`;
}

function bindAgentPanel(){const state=agentState(),el=document.querySelector('.agent-messages');if(state.scrollToEnd){if(el)el.scrollTop=el.scrollHeight;state.scrollToEnd=false;}else if(el)el.scrollTop=state.scrollTop||0;if(state.focusPrompt){document.getElementById('agent-prompt')?.focus();state.focusPrompt=false;}}

function agentToggleHistory(){agentState().historyOpen=!agentState().historyOpen;shell();}

function agentNewSession(){const state=agentState(),id='chat-'+(++state.counter);state.sessions.push({id,title:'新会话',archived:false,draft:'',contexts:[],messages:[],error:'',updated:Date.now()});state.current=id;state.historyOpen=false;state.focusPrompt=true;shell();}

function agentSelectSession(id){const state=agentState();if(!state.sessions.some(s=>s.id===id))return;state.current=id;state.historyOpen=false;state.scrollToEnd=true;shell();}

function agentArchiveCurrent(){const chat=agentSession();chat.archived=true;chat.updated=Date.now();agentState().historyOpen=true;shell();}

function agentRestoreCurrent(){agentSession().archived=false;agentState().historyOpen=false;shell();}

function agentSuggest(text){const chat=agentSession();if(chat.archived)return;chat.draft=text;chat.error='';agentState().focusPrompt=true;shell();}

function agentAttachSelection(){S.agentCollapsed=false;S.agentOverlay=true;if(agentSession().archived)agentNewSession();const chat=agentSession();if(!S.selected?.length){chat.error='先在右侧选择资源，再添加到上下文。';shell();return false;}for(const index of S.selected){if(!assets[index])continue;const ref=agentAssetRef(index);if(!chat.contexts.some(c=>c.id===ref.id&&c.version===ref.version))chat.contexts.push(ref);}chat.contexts=chat.contexts.slice(0,6);chat.error='';shell();return true;}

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
 if(!prompt){chat.error='请先描述制作或修改目标。';shell();state.focusPrompt=true;return false;}
 if(state.provider!=='builtin'||(!isStudio()&&state.target==='ssh')){chat.error='此执行目标尚未连接，请先完成配置。';shell();return false;}
 if(!chat.contexts.length){chat.error='请先引用至少一项资源，作为制作上下文。';shell();return false;}
 try{assertProjectWrite(0,true);}catch(e){chat.error=e.message;shell();return false;}
 const input=assets.find(a=>a.id===chat.contexts[0].id);if(!input){chat.error='输入资源已不存在，请重新引用。';shell();return false;}
 if(chat.messages.some(m=>m.kind==='task'&&['planned','ready','blocked'].includes(m.phase))){chat.error='请先确认或取消当前方案，再发送新需求。';shell();return false;}
 const action=/整理|标签|归类|命名/.test(prompt)?'organize':'image';let suggestions=[];if(action==='organize'){try{suggestions=agentBuildSuggestions(chat.contexts);}catch(e){chat.error=e.message;shell();return false;}}
 const bytes=action==='organize'?new TextEncoder().encode(JSON.stringify(suggestions)).byteLength:2*1024*1024;try{assertProjectWrite(bytes,true);}catch(e){chat.error=e.message;shell();return false;}
 chat.messages.push({kind:'user',text:prompt});
 chat.messages.push({kind:'task',id:'task-'+crypto.randomUUID().slice(0,8),phase:'planned',prompt,action,suggestions,bytes,contexts:structuredClone(chat.contexts),baseVersion:input.version,provider:state.provider,target:state.target,error:''});
 if(chat.title==='新会话')chat.title=prompt.slice(0,22);chat.draft='';chat.error='';chat.updated=Date.now();state.scrollToEnd=true;shell();return true;
}

function agentValidateTask(task){
 if(!task)throw Error('方案不存在');
 assertProjectWrite(agentTaskBytes(task),true);
 if(task.action==='organize'){for(const change of task.suggestions){const a=assets.find(a=>a.id===change.id);if(!a||a.version!==change.baseVersion||JSON.stringify(a.tags)!==JSON.stringify(change.originalTags)||a.description!==change.originalDescription)throw Error('资源或属性已发生变化，请重新生成整理建议。');}return assets.findIndex(a=>a.id===task.contexts[0].id);}
 const ref=task.contexts[0],index=assets.findIndex(a=>a.id===ref.id);if(index<0)throw Error('输入资源已不存在，请重新引用。');
 const a=assets[index];if(a.version!==task.baseVersion)throw Error('输入资源已有新版本，请取消当前方案并重新引用。');
 if(isStudio()&&a._project&&a.projectVersions.length>=EXPERIENCE_LIMITS.versions)throw Error('该资产已达到 5 个项目版本，请导出或重置体验。');
 return index;
}

function agentCheckTask(id){const chat=agentSession(),task=agentTask(id);if(chat.archived||!task||!['planned','blocked'].includes(task.phase))return false;try{agentValidateTask(task);task.phase='ready';task.error='';agentState().scrollToEnd=true;shell();return true;}catch(e){task.phase='blocked';task.error=e.message;shell();return false;}}

function agentCancelTask(id){const chat=agentSession(),task=agentTask(id);if(chat.archived||!task||!['planned','ready','blocked'].includes(task.phase))return false;task.phase='cancelled';task.error='';shell();return true;}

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
