function agentState(){
 if(!S.agentWorkspace){const contexts=[];S.agentWorkspace={counter:1,current:'chat-1',provider:'builtin',target:'local',historyOpen:false,sessions:[{id:'chat-1',title:'新会话',archived:false,draft:'',contexts,messages:[],error:'',updated:Date.now()}]};}
 return S.agentWorkspace;
}

function agentAssetRef(index,version=S.preview&&index===S.selected[0]?currentVersion():assets[index].version){
 const asset=assets[index];
 return {id:asset.id,name:asset.name,version,versionKey:assetVersionKey(asset,version)};
}

function agentContextAsset(ref){
 const asset=assets.find(asset=>asset.id===ref?.id);
 if(asset&&(!ref.versionKey||ref.versionKey===assetVersionKey(asset,ref.version)))return asset;
}

function agentSession(){const state=agentState();return state.sessions.find(s=>s.id===state.current)||state.sessions.find(s=>!s.archived)||state.sessions[0];}

function agentPanel(){
 const state=agentState(),chat=agentSession();
 return `<aside class="agent-panel" aria-label="Agent 对话面板">
 <div class="agent-panel-body">
  <div class="agent-session-heading">
   ${state.historyOpen?`<button class="icon-only agent-history-back" aria-label="返回会话" title="返回会话" onclick="agentToggleHistory()">${icon('arrow')}</button><h2>会话历史</h2>`:
   `${icon('chat')}<h2 title="${esc(chat.title)}">${esc(chat.title)}</h2>${chat.archived?'<span class="badge">已归档</span>':''}`}
  </div>
  ${state.historyOpen?agentHistoryPanel(chat,state.sessions):agentConversation(chat)}
  ${chat.archived?`<div class="agent-archived-footer"><span>${icon('folder')} 已归档 · 只读</span><button class="outline" onclick="agentRestoreCurrent()">恢复会话</button></div>`:state.historyOpen?'':agentComposer(chat,state)}
 </div>
 </aside>`;
}

function agentConversation(chat){
 if(!chat.messages.length)return `<div class="agent-welcome"><div>${brandMark()}<span>GameSparker</span></div></div>`;
 return `<div class="agent-messages" role="log" aria-label="会话内容">${chat.messages.map(message=>
  message.kind==='user'?`<div class="agent-message user" aria-label="你"><p>${esc(message.text)}</p>${message.contexts?.length?`<small class="agent-message-context">${message.contexts.map(esc).join("、")}</small>`:''}</div>`:agentTaskCard(message)).join('')}</div>`;
}

function agentHistoryPanel(chat,sessions){
 const recent=sessions.filter(s=>!s.archived).sort((a,b)=>b.updated-a.updated),archived=sessions.filter(s=>s.archived).sort((a,b)=>b.updated-a.updated);
 return `<section class="agent-history" id="agent-history" aria-label="会话列表"><div class="agent-history-top"><strong>最近会话</strong>${chat.archived?'':`<button aria-label="归档当前会话" onclick="agentArchiveCurrent()">${icon('folder')}归档当前会话</button>`}</div>
 ${recent.map(agentHistoryRow).join('')}<details ${chat.archived?'open':''}><summary>已归档的会话 · ${archived.length}</summary>${archived.length?archived.map(agentHistoryRow).join(''):'<p>暂无归档</p>'}</details></section>`;
}

function agentEmptyState(chat){
 return `<div class="agent-empty">
  <span class="agent-intro-symbol">${icon('spark')}</span>
  <div><h3>${chat.contexts.length?'想怎么处理这些素材？':'从素材开始'}</h3>
  <p>${chat.contexts.length?'写下你的需求，或试试快捷建议。':'选中素材直接发送，也可以把资源或本机文件拖到这里。'}</p></div>
 </div>`;
}

function agentContextChip(context,index){
 const asset=agentContextAsset(context);
 const thumbnail=asset?versionArtwork(asset,assets.indexOf(asset),context.version):icon('doc');
 const label=esc('查看 '+[context.name,context.version].filter(Boolean).join(' '));
 const count=asset?commentCount(asset,context.version):null;
 return `<span class="agent-context-chip">
  <button aria-label="${label}" title="${label}" onclick="agentOpenContext(${index})">
   <span class="agent-context-thumb" aria-hidden="true">${thumbnail}</span>
   <span>${esc(context.name)}</span><strong>${esc(context.version||"文件")}</strong>
  </button>
  ${count===null?'':`<button class="agent-context-comments ${count?'':'is-empty'}" aria-label="${label} 的批注（${count} 条）" title="${count} 条批注" onclick="agentOpenContext(${index},'comments')">${icon('chat')}${count}</button>`}
  <button class="agent-context-remove" aria-label="移除上下文 ${esc(context.name)}" title="移除引用" onclick="agentRemoveContext(${index})">×</button>
 </span>`;
}

function agentComposer(chat,state){
 const blocked=state.provider!=='builtin'||state.target==='ssh',running=chat.messages.some(message=>message.phase==='running');
 return `<div class="agent-composer">
 ${chat.messages.length?'':`${agentEmptyState(chat)}<div class="agent-quick-actions" aria-label="快捷建议">
  <button onclick="agentSuggest('制作一个 256 × 256 的透明头像，保留角色特征。')">${icon('image')}制作头像候选</button>
  <button onclick="agentSuggest('整理所选资源的标签和描述，先给出建议，确认后再应用。')">${icon('tag')}整理资源标签</button>
 </div>`}
 ${chat.error?`<p class="agent-error" id="agent-input-error" role="alert">${esc(chat.error)}</p>`:''}
 <div class="agent-input-surface">
 ${chat.contexts.length?`<div class="agent-contexts" aria-label="引用素材">${chat.contexts.map(agentContextChip).join('')}</div>`:''}
 <textarea id="agent-prompt" aria-label="Agent 需求" ${chat.error?'aria-describedby="agent-input-error"':''} placeholder="${chat.contexts.length?'描述想做的修改…':'描述你的需求，或拖入文件…'}" oninput="agentSession().draft=this.value" onkeydown="if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();agentSend()}">${esc(chat.draft)}</textarea>
 ${blocked?`<div class="agent-connection-note"><span>${state.provider!=='builtin'?'外部 Agent 尚未连接':'SSH 节点尚未连接'}</span><button onclick="agentConfigure()">配置</button></div>`:''}
 <div class="agent-compose-actions">
  <button class="agent-attach" aria-label="引用选中资源" title="引用右侧选中的资源" onclick="agentAttachSelection()">${icon('plus')}</button>
  <div class="agent-settings"><select aria-label="选择 Agent" title="选择 Agent" onchange="agentSetProvider(this.value)"><option value="builtin" ${state.provider==='builtin'?'selected':''}>内置 Agent</option><option value="codex" ${state.provider==='codex'?'selected':''}>Codex · ACP</option><option value="claude" ${state.provider==='claude'?'selected':''}>Claude Code · ACP</option></select>
  <select aria-label="Agent 执行位置" title="Agent 执行位置" onchange="agentSetTarget(this.value)"><option value="local" ${state.target==='local'?'selected':''}>DGX · 本机</option><option value="ssh" ${state.target==='ssh'?'selected':''}>SSH · 未连接</option></select></div>
  <button class="primary agent-send" aria-label="发送 Agent 需求" title="发送 · Enter" ${blocked||running?'disabled':''} onclick="agentSend()"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" stroke-linejoin="round" stroke-linecap="round"/></svg></button>
 </div></div>
 <div class="agent-prototype-note"><span class="agent-location">${icon('monitor')}私有工作区</span><span>本地工具演示 · 未连接 AI</span></div>
 </div>`;
}
function agentHistoryRow(s){return `<div class="agent-history-row ${agentState().current===s.id?'active':''}"><button onclick="agentSelectSession('${s.id}')"><span>${esc(s.title)}</span><small>${new Date(s.updated).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</small></button></div>`;}

function agentTaskCard(task){
 const locked=agentSession().archived,metadata=task.action==='organize';
 const pilot=!metadata&&svnPilotLibrary()&&task.source?.id===svnPilotAssetId;
 const saveLabel=metadata?'确认应用建议':pilot?(svnPilotState.snapshot?.draft?'替换 SVN 草稿':'保存 SVN 草稿'):'保存候选';
 const busy=task.phase==='running',saved=task.phase==='saved',ready=task.phase==='ready';
 const error=task.error?'<p class="agent-error" role="alert">'+esc(task.error)+'</p>':'';
 const actions=busy?'<button onclick="agentCancelTask(\''+task.id+'\')" '+(locked?'disabled':'')+'>停止</button>':
  ready?'<button class="primary" '+(locked?'disabled':'')+' onclick="agentConfirmTask(\''+task.id+'\')">'+saveLabel+'</button>':
  saved?'<button class="outline" onclick="agentViewOutput(\''+task.id+'\')">'+(metadata?'查看资源':'查看候选')+'</button>'+
   (!metadata?'<button '+(locked?'disabled':'')+' onclick="agentReviewOutput(\''+task.id+'\')">送审</button>':''):
  task.phase==='failed'||task.phase==='cancelled'?'<button '+(locked?'disabled':'')+' onclick="agentRetryTask(\''+task.id+'\')">调整需求</button>':'';
 const summaries={running:'正在处理…',ready:metadata?'整理了这些属性建议。':task.result?.sample?'已用素材预览制作示例 PNG。':'已处理图片，PNG 尺寸检查通过。',saving:'正在保存…',saved:metadata?'已更新标签和描述。':'候选已保存。',cancelled:'已停止这次处理。',done:'已读取引用文件。',failed:'这次处理未完成。'};
 return `<article class="agent-task" data-task-id="${task.id}">
 <div class="agent-task-heading"><span class="agent-response-mark">${icon('spark')}</span><strong>Agent</strong></div>
 <p>${summaries[task.phase]||''}</p>${agentTaskResult(task)}${error}
 ${task.log.length?`<details class="agent-worklog" ${task.logOpen?'open':''} ontoggle="agentSetTaskDisclosure('${task.id}','logOpen',this.open)"><summary>工具记录</summary><ul>${task.log.map(item=>'<li>'+esc(item)+'</li>').join('')}</ul></details>`:''}
 ${actions?'<div class="agent-task-actions">'+actions+'</div>':''}</article>`;
}

function agentTaskResult(task){
 if(task.phase==='running'||task.phase==='cancelled'||task.phase==='failed')return '';
 if(task.action==='organize'){
  return `<details class="agent-change-summary agent-suggestions" ${task.suggestionsOpen?'open':''} ontoggle="agentSetTaskDisclosure('${task.id}','suggestionsOpen',this.open)"><summary>${icon('doc')}<span>属性变更 · ${task.suggestions.length} 项资源</span>${icon('down')}</summary>${task.suggestions.map(c=>`<div><strong>${esc(c.name)} · ${esc(c.version)}</strong><p>标签　${c.tags.map(esc).join('、')}</p><p>描述　${esc(c.description)}</p></div>`).join('')}</details>`;
 }
 if(task.result){
  const {url,width,height}=task.result;
  return `<figure class="agent-result"><img alt="处理结果" src="${esc(url)}"><figcaption>PNG · ${width} × ${height}${task.output?' · '+esc(task.output.version):''}</figcaption></figure>`;
 }
 return task.reads.map(agentReferenceSummary).join('');
}

function agentReferenceSummary(ref){
 return `<div class="agent-reference-result"><strong>${esc(ref.name)}</strong><small>${esc(ref.detail)}</small>
  ${ref.text?`<pre>${esc(ref.text)}</pre>`:ref.binary?`<small>文件头　${esc(ref.binary)}</small>`:''}</div>`;
}

function bindAgentPanel(){const state=agentState(),el=document.querySelector('.agent-messages');if(state.scrollToEnd){if(el)el.scrollTop=el.scrollHeight;state.scrollToEnd=false;}else if(el)el.scrollTop=state.scrollTop||0;if(state.focusPrompt){document.getElementById('agent-prompt')?.focus();state.focusPrompt=false;}}

function agentNewSession(){const state=agentState(),id='chat-'+(++state.counter);state.sessions.push({id,title:'新会话',archived:false,draft:'',contexts:[],messages:[],error:'',updated:Date.now()});state.current=id;state.historyOpen=false;state.focusPrompt=true;showAgentPanel();shell();}

function agentSelectSession(id){const state=agentState();if(!state.sessions.some(s=>s.id===id))return;state.current=id;state.historyOpen=false;state.scrollToEnd=true;shell();}

function agentArchiveCurrent(){const chat=agentSession();chat.archived=true;chat.updated=Date.now();agentState().historyOpen=true;shell();}

function agentRestoreCurrent(){agentSession().archived=false;agentState().historyOpen=false;shell();}

function agentSuggest(text){const chat=agentSession();if(chat.archived)return;chat.draft=text;chat.error='';agentState().focusPrompt=true;shell();}

function agentAttachSelection(){
 if(agentAttachContexts(agentSelectedContexts()))return true;
 agentSession().error='选中资产，或把本机文件拖到 Agent 面板。';shell();return false;
}

function agentRemoveContext(index){const chat=agentSession();if(chat.archived)return;chat.contexts.splice(index,1);shell();}

async function agentOpenContext(index,tab){
 const chat=agentSession(),ref=chat.contexts[index];
 if(ref?.file){
  try{
   const description=await describeAgentFile(ref.file);
   if(agentSession()===chat&&chat.contexts.includes(ref))openExperienceDialog('引用文件',agentReferenceSummary(description));
  }catch{toast('无法读取引用文件。');}
  return;
 }
 const asset=agentContextAsset(ref);
 if(!asset){toast('引用资源已不可用，请重新添加。');return;}
 const i=assets.indexOf(asset);
 if(tab){
  S.agentOverlay=false;
  if(S.preview&&!S.compare&&S.selected[0]===i&&currentVersion()===ref.version){showDetailTab(tab);return;}
 }
 openPreview(i,{version:ref.version,tab,showDetails:Boolean(tab)});
}

function agentSetProvider(value){if(!['builtin','codex','claude'].includes(value))return false;agentState().provider=value;agentSession().error='';shell();return true;}

function agentSetTarget(value){if(!['local','ssh'].includes(value))return false;agentState().target=value;agentSession().error='';shell();return true;}

function agentConfigure(){const state=agentState();if(state.provider!=='builtin')featureDetail('acp');else if(state.target==='ssh'){setView('models');setTarget('ssh');}else featureDetail('models');}

function agentTask(id){return agentSession().messages.find(m=>m.kind==='task'&&m.id===id);}

function agentSetTaskDisclosure(id,key,open){if(!['logOpen','suggestionsOpen'].includes(key))return;const task=agentTask(id);if(task)task[key]=open;}



function animateAgentFirstReply(welcome,top,height){
 const panel=document.querySelector('#agent-panel .agent-panel-body');
 const messages=panel?.querySelector('.agent-messages');
 if(!messages)return;
 welcome.classList.add('agent-welcome-leaving');
 welcome.setAttribute('aria-hidden','true');
 welcome.inert=true;
 welcome.style.top=top+'px';
 welcome.style.height=height+'px';
 panel.append(welcome);
 const fade=welcome.animate([{opacity:1},{opacity:0}],{duration:210,easing:'ease-out'});
 fade.finished.then(()=>welcome.remove(),()=>welcome.remove());
 messages.animate([{opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],
  {duration:230,delay:55,easing:'ease-out',fill:'backwards'});
}

function agentSelectedContexts(){
 return (S.selected||[]).slice(0,6).filter(index=>assets[index]).map(index=>agentAssetRef(index));
}

function agentSend(){
 const state=agentState(),chat=agentSession();
 if(chat.archived||chat.messages.some(m=>m.phase==='running'))return false;
 const prompt=(document.getElementById('agent-prompt')?.value??chat.draft).trim();
 if(!prompt){chat.error='请先写下你的需求。';state.focusPrompt=true;shell();return false;}
 if(state.provider!=='builtin'||state.target==='ssh'){chat.error='此执行目标尚未连接，请先完成配置。';shell();return false;}
 const contexts=chat.contexts.length?[...chat.contexts]:agentSelectedContexts();
 if(!contexts.length){chat.error='选择资产或拖入文件后再发送。';shell();return false;}
 const inputs=contexts.map(ref=>ref.file?null:agentContextAsset(ref));
 if(contexts.some((ref,i)=>!ref.file&&!inputs[i])){chat.error='引用资源已不可用，请重新添加。';shell();return false;}
 const images=contexts.flatMap((ref,index)=>{
  const asset=inputs[index],file=asset&&assetVersionFile(asset,ref.version);
  return (ref.file?agentRasterFile(ref.file):file?.previewUrl||/^(PNG|JPEG|JPG|WEBP|PSD|ASEPRITE)$/i.test(asset.format))?[index]:[];
 });
 const action=/整理|标签|归类|命名/.test(prompt)&&inputs.every(Boolean)?'organize':
  images.length&&(/\d+\s*[×xX＊*]\s*\d+|制作|生成|处理|转换|缩放|调整|改成|修改|输出/.test(prompt))?'image':'read';
 if(action!=='read'){
 }
 const welcome=!chat.messages.length&&!prefersReducedMotion()?document.querySelector('#agent-panel .agent-welcome'):null;
 const welcomeTop=welcome?.offsetTop,welcomeHeight=welcome?.offsetHeight;
 const task={kind:'task',id:'task-'+prototypeUuid().slice(0,8),phase:'running',prompt,action,contexts,log:[],reads:[],error:''};
 const imageIndex=images[0];
 task.source=imageIndex===undefined?null:contexts[imageIndex];
 task.baseVersion=imageIndex===undefined?null:inputs[imageIndex]?.version;
 chat.messages.push({kind:'user',text:prompt,contexts:contexts.map(ref=>[ref.name,ref.version].filter(Boolean).join(' '))},task);
 if(chat.title==='新会话')chat.title=prompt.slice(0,22);
 chat.draft='';chat.error='';chat.updated=Date.now();state.scrollToEnd=true;shell();
 if(welcomeHeight)animateAgentFirstReply(welcome,welcomeTop,welcomeHeight);
 void agentRunTask(state,chat,task,inputs,imageIndex);
 return true;
}

function agentRefreshTask(state,chat){
 if(S.agentWorkspace===state&&state.current===chat.id&&!state.historyOpen){
  const input=document.getElementById('agent-prompt');
  const caret=input&&document.activeElement===input?[input.selectionStart,input.selectionEnd]:null;
  if(caret)state.focusPrompt=true;
  state.scrollToEnd=true;
  shell();
  if(caret)document.getElementById('agent-prompt')?.setSelectionRange(...caret);
 }
}

async function agentRunTask(state,chat,task,inputs,imageIndex){
 try{
  const source=task.action==='image'?(task.source.file?{blob:task.source.file}:agentImageSource(inputs[imageIndex],task.source)):null;
  const suggestions=task.action==='organize'?agentBuildSuggestions(task.contexts):null;
  task.reads=await Promise.all(task.contexts.map((ref,index)=>describeAgentReference(ref,inputs[index])));
  if(task.phase!=='running')return;
  task.log.push('读取引用 · '+task.reads.map(ref=>ref.name).join('、'));
  if(task.action==='image'){
   const result=await agentProcessImage(source,agentTargetSize(task.prompt),/透明|alpha|留白/i.test(task.prompt));
   if(task.phase!=='running')return;
   const before=result.original.join(' × '),after=result.width+' × '+result.height;
   task.log.push('读取图像尺寸 · '+before);
   task.log.push(before!==after?'按目标尺寸自动缩放 · '+before+' → '+after:'转换为 PNG · 尺寸保持 '+after);
   task.log.push('复检通过 · '+after+' · PNG');
   task.result=result;
  }else if(suggestions){
   task.suggestions=suggestions;
   task.log.push('已核对当前资产版本和属性。');
  }else{
   task.log.push('已读取文本内容或文件信息。');
  }
  task.phase=task.action==='read'?'done':'ready';
 }catch(error){
  if(task.phase!=='running')return;
  task.phase='failed';task.error=error.message;
 }
 agentRefreshTask(state,chat);
}

function agentCancelTask(id){
 const chat=agentSession(),task=agentTask(id);
 if(chat.archived||task?.phase!=='running')return;
 task.phase='cancelled';
 shell();
}

function agentCandidateSource(task){
 if(task.source.file)return null;
 const asset=assets.find(item=>item.id===task.source.id);
 if(!asset||asset.version!==task.baseVersion)throw Error('来源资产已更新，请重新引用当前版本。');
 return asset;
}

async function agentConfirmTask(id){
 const state=agentState(),chat=agentSession(),task=agentTask(id);
 if(chat.archived||task?.phase!=='ready')return false;
 let staged,adopted=false;
 try{
  if(task.action==='organize')return agentConfirmMetadata(task);
  const sourceAsset=agentCandidateSource(task);
  task.phase='saving';task.error='';shell();
  if(isSvnPilotAsset(sourceAsset)){
   if(svnPilotState.busy)throw Error('正在处理 SVN 操作，请稍后重试。');
   svnPilotState.busy=true;
   try{
    const snapshot=await saveSvnPilotFile(task.result.file);
    svnPilotState.snapshot=snapshot;
    applySvnPilotSnapshot();
    task.phase='saved';
    task.output={id:sourceAsset.id,version:svnPilotDraftVersion(snapshot.draft),draftId:snapshot.draft.id};
   }finally{svnPilotState.busy=false;}
   agentRefreshTask(state,chat);
   return true;
  }
  const name=task.source.name.replace(/\.[^.]+$/,'')+' · 图片候选';
  staged=(await stageLocalImage(new File([task.result.file],name+'.png',{type:'image/png'}),'UI 资源',new Set())).asset;
  if(S.agentWorkspace!==state||chat.archived)throw Error('请返回原会话保存候选。');
  const source=agentCandidateSource(task);
  const target=source?.agentPortrait?source:staged;
  const v=target===staged?'V1':'V'+(target.projectVersions.length+1);
  staged.localFile.ownerId=target.id;
  const version={id:v,status:'草稿',at:'刚刚',note:task.prompt,file:staged.localFile};
  if(target===staged){
   Object.assign(target,{agentPortrait:true,origin:{instance:instanceId(),asset:source?.id||task.source.name,version:task.source.version||'文件引用'},projectVersions:[version]});
   assets.push(target);
  }else{
   target.projectVersions.push(version);
   Object.assign(target,{localFile:staged.localFile,dim:staged.dim,size:staged.size,updatedAt:staged.updatedAt,version:v,status:'草稿'});
  }
  adopted=true;
  task.phase='saved';task.output={id:target.id,name:target.name,version:v};
  agentRefreshTask(state,chat);
  return true;
 }catch(error){
  task.phase='ready';task.error=error.message;
  agentRefreshTask(state,chat);
  return false;
 }finally{
  if(staged&&!adopted)URL.revokeObjectURL(staged.localFile.url);
 }
}

function agentRetryTask(id){const chat=agentSession(),task=agentTask(id);if(chat.archived||!task)return;chat.draft=task.prompt;chat.contexts=structuredClone(task.contexts);chat.error='';agentState().focusPrompt=true;shell();}

function agentViewOutput(id){
 const task=agentTask(id),index=assets.findIndex(a=>a.id===task?.output?.id);
 if(index<0)return;
 const {version,draftId}=task.output;
 if(draftId&&svnPilotState.snapshot?.draft?.id!==draftId){
  const published=svnPilotState.snapshot?.versions.find(item=>item.draftId===draftId);
  if(published)openPreview(index,{version:'V'+published.version});
  else toast('该草稿已被替换');
 }else openPreview(index,{version});
}

function agentReviewOutput(id){
 const task=agentTask(id);
 if(agentSession().archived||task?.phase!=='saved'||!task.output)return;
 if(task.output.draftId&&svnPilotState.snapshot?.draft?.id!==task.output.draftId){toast('请选择当前待提交的草稿');return;}
 teamStartCandidateReview(task.output.id,task.output.version);
}

function agentStartFromSelection(prompt=''){agentAttachSelection();if(prompt)agentSession().draft=prompt;agentState().focusPrompt=true;shell();}

function agentComposeTask(kind='image'){agentStartFromSelection(kind==='organize'?'整理所选资源的标签和描述，先给出建议，确认后再应用。':'制作一个 256 × 256 的透明头像，保留角色特征。');}



function agentBuildSuggestions(contexts){
 return contexts.map(c=>{const a=assets.find(a=>a.id===c.id);if(!a)throw Error('上下文资源已不存在，请重新引用。');const label={'UI 资源':'界面','Tilemap':'地形','策划设计':'设定','2D 角色原画':'角色','3D 角色资源':'角色'}[a.type]||'场景';
 return {id:a.id,name:a.name,version:c.version,baseVersion:a.version,originalTags:[...a.tags],originalDescription:a.description,tags:[...new Set([...a.tags,label])],description:a.type+' · '+a.dim+' · 来源 '+c.version+'（整理建议示例）'};
 });
}

function agentConfirmMetadata(task){
 const changes=task.suggestions;
 for(const change of changes){const a=assets.find(a=>a.id===change.id);if(!a||a.version!==change.baseVersion||JSON.stringify(a.tags)!==JSON.stringify(change.originalTags)||a.description!==change.originalDescription)throw Error('资源或属性已发生变化，请重新生成整理建议。');}
 for(const change of changes){const a=assets.find(a=>a.id===change.id);a.tags=[...change.tags];a.description=change.description;}
 task.output={id:changes[0].id,name:changes[0].name,version:changes[0].version};task.phase='saved';task.error='';agentState().scrollToEnd=true;shell();return true;
}
