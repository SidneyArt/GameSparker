const MODEL_CATALOG=[{name:'FLUX.1-schnell',use:'图像生成 · 首版安装方案示例',download:24,reserve:80},{name:'Qwen-Image-Edit',use:'图像编辑 · Pipeline 与 ARM64 配置待验证',download:40,reserve:120},{name:'Qwen3-VL-8B',use:'图片描述与标签建议 · 多模态配置待验证',download:16,reserve:48}];
function modelFlow(){
 if(!S.modelFlow)S.modelFlow={targets:{local:{model:0,budget:80,free:286,scenario:'success',phase:'plan',step:0,logs:[]},ssh:{model:0,budget:80,free:1200,scenario:'success',phase:'plan',step:0,logs:[]}},ssh:{name:'团队 DGX Spark',host:'team-node.example',port:22,directory:'/home/team/GameSparker/models'}};
 return S.modelFlow;
}

function modelCurrent(){const f=modelFlow();return f.targets[S.target==='ssh'?'ssh':'local'];}

function modelTargetName(){return S.target==='ssh'?modelFlow().ssh.name:'DGX Spark · 本机';}

function modelSelectTarget(target){if(!['local','ssh'].includes(target))return false;S.target=target;closePop();shell();return true;}

function modelSelect(index){const m=modelCurrent();m.model=index;if(m.phase==='plan'||m.phase==='cancelled'||m.phase==='complete'){m.phase='plan';m.budget=MODEL_CATALOG[index].reserve;}uiPanels.details=true;shell();}

function modelNavigator(){
 const f=modelFlow();
 return `<div class="nav-top">${icon('cpu')}执行目标</div><div class="nav-section">选择安装位置</div>${navlink('DGX Spark · 本机','monitor',undefined,"modelSelectTarget('local')",false,S.target==='local')}${navlink(f.ssh.name,'server',undefined,"modelSelectTarget('ssh')",false,S.target==='ssh')}<div class="nav-section">节点管理</div>${navlink('编辑 SSH 配置','settings',undefined,'modelSSHDialog()')}${navlink('部署能力说明','doc',undefined,"featureDetail('models')")}<div class="nav-section">当前节点</div>${navlink('安装计划','list',undefined,'modelShowPlan()')}${navlink('流程记录','clock',modelCurrent().logs.length,'modelTaskLog()')}`;
}

function models(){
 const m=modelCurrent(),ssh=S.target==='ssh',running=['steps','failed'].includes(m.phase);
 const rows=MODEL_CATALOG.map((model,i)=>{
  const disabled=running&&m.model!==i;
  const action=running?'modelShowPlan()':`modelSelect(${i})`;
  return `<tr class="${m.model===i?'selected':''}" role="button" tabindex="${disabled?-1:0}" aria-disabled="${disabled}" aria-label="选择 ${esc(model.name)}" ${disabled?'':`onclick="${action}" onkeydown="if(event.key==='Enter')${action}"`}>
  <td><strong>${esc(model.name)}</strong><small>${['图像生成','图像编辑','描述与标签'][i]}</small></td><td>${model.download} GiB</td><td>${model.reserve} GiB</td></tr>`;
 }).join('');
 return toolbar('模型中心',ssh?'<button onclick="modelSSHDialog()">SSH 配置</button>':'')+
 `<div class="model-target-tabs"><button class="${!ssh?'active':''}" aria-label="本机安装" onclick="modelSelectTarget('local')">${icon('monitor')}本机安装</button><button class="${ssh?'active':''}" aria-label="SSH 远程安装" onclick="modelSelectTarget('ssh')">${icon('server')}SSH 远程安装</button></div>
 <div class="model-node-summary"><strong>${esc(modelTargetName())}</strong><span>可用 ${m.free} GiB</span><span class="muted">硬件与预算示例</span></div>
 <div class="workspace-body model-workspace"><table class="list-table model-table"><thead><tr><th>模型</th><th>示例下载量</th><th>磁盘预留</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function modelPhaseLabel(phase){return ({plan:'待核对',steps:'步骤演示',failed:'失败示例',complete:'演示结束',cancelled:'已取消演示'})[phase]||'待核对';}

function modelInspector(){
 const f=modelFlow();
 const m=modelCurrent(),catalog=MODEL_CATALOG[m.model],ssh=S.target==='ssh';
 const content=m.phase==='steps'||m.phase==='failed'||m.phase==='complete'?modelStepContent():`<div class="model-plan-grid"><span>下载预算示例</span><strong>${catalog.download} GiB</strong><span>目录</span><strong>${esc(ssh?f.ssh.directory:'/home/operator/GameSparker/models')}</strong><span>运行环境</span><strong>ARM64 · 待实测</strong><span>磁盘预留</span><strong>${m.budget} GiB</strong></div><details class="detail-group"><summary>演示选项</summary><label class="model-field">预留磁盘（GiB，演示）<input type="number" min="1" max="10000" aria-label="预留磁盘" value="${m.budget}" onchange="modelSetBudget('budget',this.value)"></label><label class="model-field">可用磁盘（GiB，演示）<input type="number" min="0" max="10000" aria-label="可用磁盘" value="${m.free}" onchange="modelSetBudget('free',this.value)"></label><label class="model-field">演示场景<select aria-label="安装演示场景" onchange="modelCurrent().scenario=this.value"><option value="success" ${m.scenario==='success'?'selected':''}>完整走通</option><option value="network" ${m.scenario==='network'?'selected':''}>下载中断后重试</option></select></label><p class="model-help">这里只检查示例磁盘预算；能通过预算检查不表示该模型已适配 DGX。真实下载量须从固定权重清单计算。</p><button class="small-link" onclick="modelTaskLog()">查看流程记录</button></details>${m.phase==='cancelled'?'<div class="model-message">上一轮演示已取消，可修改计划后重新开始。</div>':''}`;
 return `<aside class="inspector" tabindex="-1"><header class="info-head"><span>安装计划</span><span class="badge">${modelPhaseLabel(m.phase)}</span></header><div class="info-scroll"><span class="eyebrow">${esc(modelTargetName())}</span><h2>${catalog.name}</h2>${content}</div><footer class="info-actions">${modelPlanActions()}</footer></aside>`;
}

function modelShowPlan(){uiPanels.hidden=false;uiPanels.details=true;shell();document.querySelector('.inspector')?.focus();return true;}

function modelSetBudget(key,value){const n=Number(value);modelCurrent()[key]=Number.isFinite(n)?n:0;}

function modelPlanActions(){
 const m=modelCurrent();if(m.phase==='steps')return `<button class="outline" onclick="modelCancel()">取消演示</button><button class="primary" onclick="modelStepNext()">下一步</button>`;
 if(m.phase==='failed')return `<button class="outline" onclick="modelCancel()">取消演示</button><button class="primary" onclick="modelRetry()">重试此步骤</button>`;
 if(m.phase==='complete')return `<button class="outline" onclick="modelTaskLog()">查看记录</button><button class="primary" onclick="modelNewPlan()">返回计划</button>`;
 return `<button class="primary" onclick="modelConfirmPlan()">确认安装计划</button>`;
}

function modelConfirmPlan(){
 const m=modelCurrent(),c=MODEL_CATALOG[m.model];let error='';
 if(!Number.isFinite(m.budget)||m.budget<c.download)error='预留空间不能小于下载预算示例 '+c.download+' GiB。请增加预留空间。';
 else if(!Number.isFinite(m.free)||m.free<m.budget)error='可用磁盘不足，请更换目录或释放空间后重新核对。';
 if(error){openExperienceDialog('计划需要调整',`<div class="model-message error">${esc(error)}</div><p>这里只验证演示预算，没有检测目标机器。</p>`,`<button class="primary" onclick="closeDialog();modelShowPlan()">返回修改</button>`);return false;}
 const target=S.target;
 openExperienceDialog('确认安装计划',`<p>请核对目标与范围。确认后进入可逐步查看的原型演示。</p><div class="model-plan-grid"><span>目标节点</span><strong>${esc(modelTargetName())}</strong><span>模型</span><strong>${c.name}</strong><span>下载预算示例</span><strong>${c.download} GiB</strong><span>磁盘预留示例</span><strong>${m.budget} / ${m.free} GiB</strong><span>场景</span><strong>${m.scenario==='network'?'下载中断后重试':'完整走通'}</strong></div><p class="layout-note">没有真实连接、下载、安装或自检。完成演示不会登记模型为可用。</p>`,`<button onclick="closeDialog()">返回修改</button><button class="primary" onclick="modelStart('${target}')">演示安装步骤</button>`);return true;
}

function modelStart(target){
 if(!['local','ssh'].includes(target))return false;
 const m=modelFlow().targets[target];m.phase='steps';m.step=0;m.failedOnce=false;m.logs=['已确认安装计划（示例）'];m.plan={model:m.model,budget:m.budget,free:m.free,scenario:m.scenario,target};S.target=target;S.installations[target].model=MODEL_CATALOG[m.model].name;S.installations[target].running=true;closeDialog();uiPanels.hidden=false;uiPanels.details=true;shell();return true;
}

function modelStepContent(){
 const m=modelCurrent(),steps=['核对目标与固定配置','下载权重并校验','准备隔离运行环境','运行样例与登记检查'];return `<p class="model-help">流程逐步演示 · 未在目标机器执行</p><div class="model-mini-steps">${steps.map((s,i)=>`<div class="${m.phase==='complete'||i<m.step?'done':i===m.step?'current':''}"><span>${m.phase==='complete'||i<m.step?'✓':i+1}</span><div>${s}<small>${m.phase==='complete'||i<m.step?'此阶段演示已查看':i===m.step?m.phase==='failed'?'中断示例 · 可重试':'当前步骤':'等待前一步'}</small></div></div>`).join('')}</div>${m.phase==='failed'?'<div class="model-message error"><strong>下载中断示例</strong><p>已保留任务与下载清单。实际部署应重试未完成文件并重新校验哈希；本次重试只推进演示。</p></div>':m.phase==='complete'?'<div class="model-message"><strong>步骤演示已结束</strong><p>真实目标尚未安装或自检，能力仍为“待验证”。可查看记录或返回计划。</p></div>':'<div class="model-message">点击“下一步”查看后续阶段；也可随时取消演示。</div>'}`;
}

function modelStepNext(){
 const m=modelCurrent();if(m.phase!=='steps')return false;
 if(m.step===1&&m.scenario==='network'&&!m.failedOnce){m.phase='failed';m.failedOnce=true;m.logs.push('下载中断示例：等待重试');shell();return false;}
 m.logs.push(['目标配置核对示例已查看','下载与哈希校验示例已查看','隔离环境准备示例已查看','样例自检方案已查看'][m.step]);
 if(m.step===3){m.phase='complete';S.installations[S.target].running=false;}else m.step++;
 shell();return true;
}

function modelRetry(){const m=modelCurrent();if(m.phase!=='failed')return false;m.logs.push('用户重试下载步骤（示例）');m.phase='steps';shell();return true;}

function modelCancel(){const m=modelCurrent();openExperienceDialog('取消当前演示','<p>保留已查看的步骤记录，返回安装计划。没有真实后台安装任务需要终止。</p>',`<button class="primary" onclick="modelCancelConfirmed('${S.target}')">确认取消演示</button>`);}

function modelCancelConfirmed(target){const m=modelFlow().targets[target];m.logs.push('用户取消步骤演示');m.phase='cancelled';S.installations[target].running=false;closeDialog();shell();}

function modelNewPlan(){const m=modelCurrent();m.phase='plan';m.step=0;shell();}

function modelTaskLog(){
 const m=modelCurrent();openExperienceDialog('当前节点的流程记录',`<p>${esc(modelTargetName())} · ${MODEL_CATALOG[m.model].name}</p><ol class="model-log">${m.logs.length?m.logs.map(s=>`<li>${esc(s)}</li>`).join(''):'<li>尚未开始步骤演示。</li>'}</ol><p class="layout-note">本记录只反映原型中的操作，不是远程机器日志。</p>`);
}

function modelSSHDialog(){
 const flow=modelFlow(),c=flow.ssh;
 if(['steps','failed'].includes(flow.targets.ssh.phase)){openExperienceDialog('节点配置已固定','<p>SSH 节点正在进行步骤演示。请先取消该节点的演示，再修改连接信息，避免计划与目标不一致。</p>',`<button class="primary" onclick="closeDialog();modelSelectTarget('ssh');modelShowPlan()">查看 SSH 演示</button>`);return false;}
 openExperienceDialog('SSH 节点配置预览',`<p>填写非敏感连接信息，用于安装目标展示。此表单不连接机器，也不接收密码或私钥。</p><div class="model-form-grid"><label class="model-field">节点名称<input id="model-ssh-name" aria-label="SSH 节点名称" maxlength="50" value="${esc(c.name)}"></label><label class="model-field">主机名或 IP<input id="model-ssh-host" aria-label="SSH 主机" value="${esc(c.host)}" placeholder="dgx-team.example"></label><label class="model-field">端口<input id="model-ssh-port" aria-label="SSH 端口" type="number" min="1" max="65535" value="${c.port}"></label><label class="model-field">目标模型目录<input id="model-ssh-dir" aria-label="SSH 模型目录" value="${esc(c.directory)}"></label></div><p id="model-ssh-error" class="model-form-error" role="alert"></p><p class="layout-note">正式版在私有实例中另行选择已有身份、验证主机指纹和执行权限。</p>`,`<button class="primary" onclick="modelSaveSSH()">保存示例配置</button>`);return true;
}

function modelSaveSSH(){
 const name=document.querySelector('#model-ssh-name').value.trim(),host=document.querySelector('#model-ssh-host').value.trim(),port=Number(document.querySelector('#model-ssh-port').value),directory=document.querySelector('#model-ssh-dir').value.trim();let error='';
 if(!name)error='请填写节点名称。';else if(!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(host)||host.includes('..'))error='请填写主机名或 IPv4 地址，不要包含协议、账号或空格。';else if(!Number.isInteger(port)||port<1||port>65535)error='端口须为 1 至 65535 的整数。';else if(!directory.startsWith('/')||directory.split('/').includes('..')||/[\r\n\0]/.test(directory))error='请填写绝对目录，不使用上级目录 ..。';
 if(error){document.querySelector('#model-ssh-error').textContent=error;return false;}
 modelFlow().ssh={name,host,port,directory};S.target='ssh';closeDialog();shell();toast('已保存示例配置，未连接远程节点');return true;
}
