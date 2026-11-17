function bridgeState(){
 if(!S.bridgeFlow)S.bridgeFlow={selected:[0],active:0,step:0,checks:null,resolved:{},pins:{},paths:{},history:[],tab:'mapping'};
 return S.bridgeFlow;
}

function bridgeRows(){
 return bindings.map((r,i)=>({key:i,name:r[0],assetId:r[1],adopted:r[2],released:r[3],file:r[4],assetIndex:r[5],target:bridgeState().pins[i]||r[3],path:bridgeState().paths[i]||'res://GameSparker/'+r[1]+'/'+r[4],preset:i===2?'静态 GLB':'Godot · UI 纹理'}));
}

function bridgeScope(){return isStudio()?'创空间示例工程':'私有工程配置预览';}

function bridgeInvalidate(){const f=bridgeState();f.checks=null;f.step=0;}

function selectBridgeRow(i){bridgeState().active=i;if(innerWidth<=1180)uiPanels.details=true;shell();}

function toggleBridgeRow(i){const f=bridgeState();f.selected=f.selected.includes(i)?f.selected.filter(n=>n!==i):[...f.selected,i];f.active=i;bridgeInvalidate();shell();}

function bridgeSelectAll(){const f=bridgeState();f.selected=f.selected.length===bindings.length?[]:bindings.map((r,i)=>i);bridgeInvalidate();shell();}

function bridgeSetPin(i,value){bridgeState().pins[i]=value;bridgeInvalidate();shell();}

function bridgeOpenSource(i){const r=bridgeRows()[i];S.returnContext={view:'godot',label:'返回 Godot 桥接'};S.selected=[r.assetIndex];openPreview(r.assetIndex);S.previewVersion=r.target;loadAnnotations();shell();}

function bridgeIssue(i){
 const f=bridgeState(),r=bridgeRows()[i];
 if(!/^res:\/\/GameSparker\/[A-Z0-9-]+\/[a-zA-Z0-9_.-]+\.(png|glb)$/.test(r.path))return {kind:'path',text:'目标路径不符合受管资源目录',fix:'选择 res://GameSparker 内的安全文件名'};
 if(i===1&&!f.resolved[i])return {kind:'preset',text:'缺少像素纹理导入配置',fix:'补充最近邻采样预设后重新检查'};
 if(i===3&&!f.resolved[i])return {kind:'conflict',text:'目标文件存在本地修改',fix:'改为新路径，保留现有工程文件'};
 return null;
}

function bridgeRunCheck(){
 const f=bridgeState();if(!f.selected.length){openExperienceDialog('先选择资源','<p>勾选要检查的资源及固定版本，再运行示例检查。</p>');return false;}
 const rows=bridgeRows().filter(r=>f.selected.includes(r.key)),seen=new Set();
 f.checks=rows.map(r=>{let issue=bridgeIssue(r.key);if(seen.has(r.path))issue={kind:'duplicate',text:'多个资源使用同一目标路径',fix:'为每个资源指定独立目标路径'};seen.add(r.path);return {key:r.key,target:r.target,path:r.path,issue};});
 f.step=f.checks.some(c=>c.issue)?1:2;
 f.active=(f.checks.find(c=>c.issue)||f.checks[0]).key;
 f.tab='mapping';shell();return f.step===2;
}

function bridgeFix(i){
 if(!allowProjectWrite())return false;const issue=bridgeIssue(i);if(!issue)return;
 if(issue.kind==='preset'){openExperienceDialog('补充导入配置',`<p>为“${esc(bridgeRows()[i].name)}”选择像素纹理预设。此处保存方案配置，未运行 Godot。</p><div class="bridge-plan"><div><span>采样方式</span><strong>最近邻</strong></div><div><span>Mipmaps</span><strong>关闭</strong></div><div><span>目标类型</span><strong>2D 纹理</strong></div></div>`,`<button class="primary" onclick="bridgeApplyFix(${i})">应用配置并重检</button>`);}
 else{openExperienceDialog('保留工程内的修改',`<p>把交付物写到新的资源路径，再由使用者决定是否替换场景引用。当前工程文件保持原样。</p><div class="bridge-path">${esc(bridgeRows()[i].path.replace(/(\.[a-z]+)$/,'_candidate$1'))}</div><p class="layout-note">本原型只更新交付方案，不会修改工程或重新绑定引用。</p>`,`<button class="primary" onclick="bridgeApplyFix(${i})">改为新路径并重检</button>`);}
}

function bridgeApplyFix(i){
 if(!allowProjectWrite())return false;const f=bridgeState(),issue=bridgeIssue(i);
 f.resolved[i]=true;if(issue?.kind==='conflict')f.paths[i]=bridgeRows()[i].path.replace(/(\.[a-z]+)$/,'_candidate$1');
 closeDialog();bridgeRunCheck();
}

function bridgeConfirm(){
 const f=bridgeState();if(!allowProjectWrite())return false;if(!f.checks||f.step!==2||f.checks.some(c=>c.issue)){bridgeRunCheck();return false;}
 const rows=bridgeRows().filter(r=>f.selected.includes(r.key));
 openExperienceDialog('确认交付方案',`<p>将以下 ${rows.length} 项固定版本登记为本次交付方案，供下载 JSON 清单。未连接 Godot，也不会写入任何工程。</p><div class="bridge-plan">${rows.map(r=>`<div><span>${esc(r.name)}</span><strong>${r.adopted} → ${r.target}</strong></div>`).join('')}</div><p class="layout-note">目标：${bridgeScope()}。检查结论来自示例数据，真实文件、依赖与引擎兼容性仍需由实际插件验证。</p>`,`<button class="primary" onclick="bridgeSavePlan()">确认方案（原型）</button>`);
}

function bridgeSavePlan(){
 const f=bridgeState();if(!allowProjectWrite())return false;
 if(!f.checks||f.checks.some(c=>c.issue)||f.step!==2){closeDialog();bridgeRunCheck();return false;}
 const rows=bridgeRows().filter(r=>f.selected.includes(r.key));
 const fingerprint=rows.map(r=>[r.key,r.target,r.path].join('|')).join('\n');
 if(f.checks.map(c=>[c.key,c.target,c.path].join('|')).join('\n')!==fingerprint){closeDialog();bridgeInvalidate();shell();return false;}
 f.step=3;f.history.unshift({id:'PLAN-'+String(f.history.length+1).padStart(3,'0'),at:new Date().toISOString(),rows:structuredClone(rows),status:'方案已确认 · 未执行导入'});closeDialog();shell();return true;
}

function bridgeRestart(){const f=bridgeState();f.step=0;f.checks=null;f.tab='mapping';shell();}

async function bridgeExport(id){ const f=bridgeState(),record=id?f.history.find(h=>h.id===id):f.history[0];
 if((!id&&f.step!==3)||!record){openExperienceDialog('先确认交付方案','<p>选择资源、处理检查项并确认固定版本后，即可下载对应的 JSON 方案清单。</p>');return false;}
 const manifest={schema:'gamesparker.godot.plan.v1',prototype:true,containsSourceFiles:false,execution:'not-executed',instance:instanceId(),project:isStudio()?'STUDIO-SY':'PRIVATE-SY-PREVIEW',planId:record.id,createdAt:record.at,assets:record.rows.map(r=>({assetId:r.assetId,sourceVersion:r.target,previousEngineVersion:r.adopted,targetPath:r.path,format:r.file.endsWith('.glb')?'GLB':'PNG',importPreset:r.key===1?'Godot · 像素纹理（最近邻）':r.preset,dependencyCheck:'sample-only',fileHash:null}))};
 const canonical=JSON.stringify(manifest);const buffer=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical));manifest.manifestSha256=[...new Uint8Array(buffer)].map(n=>n.toString(16).padStart(2,'0')).join('');
 downloadText('GameSparker-'+record.id+'-Godot-plan.json',JSON.stringify(manifest,null,2),'application/json');
 return manifest;
}

function bridgeShowLogs(){bridgeState().tab='history';shell();}

function godotNavigator(){
 const f=bridgeState();return `<div class="nav-top">${icon('box')}Godot 桥接</div><div class="nav-section">项目</div>${navlink(isStudio()?'森屿 · 示例工程':'森屿 · 私有配置','folder',4,"bridgeState().tab='mapping';shell()",false,f.tab==='mapping')}${navlink('交付记录','clock',f.history.length,"bridgeShowLogs()",false,f.tab==='history')}<div class="nav-section">工程接入</div>${navlink('插件与运行条件','link',undefined,"featureDetail('godot')")}${navlink('交付包格式','doc',undefined,"openExperienceDialog('交付格式','<p>本原型下载固定资产版本、目标路径与导入预设的 JSON 方案。真实源文件和 Godot 工程包将在开发完成后提供。</p>')")}<div class="nav-section">后续适配</div>${navlink('Unity / UE · 规划中','box',undefined,"featureDetail('advanced')")}`;
}

function godot(){
 const f=bridgeState(),rows=bridgeRows(),chosen=rows.filter(r=>f.selected.includes(r.key)),issues=f.checks?.filter(c=>c.issue).length||0;
 const primary=f.step===3?'<button class="primary" onclick="bridgeExport()">下载方案 JSON</button>':f.step===2?'<button class="primary" onclick="bridgeConfirm()">确认交付方案</button>':`<button class="primary" ${!chosen.length?'disabled':''} onclick="bridgeRunCheck()">${f.step===1?'重新检查':'检查所选资源'}</button>`;
 return toolbar(isStudio()?'Godot / 森屿示例':'Godot / 私有配置',`<button onclick="featureDetail('godot')">${icon('link')}${isStudio()?'插件方案':'插件未连接'}</button><button data-action="details" onclick="toggleDetails()">${icon('split')}详情</button>${primary}`)+
 `<div class="bridge-tabs"><button class="${f.tab==='mapping'?'active':''}" onclick="bridgeState().tab='mapping';shell()">资源映射</button><button class="${f.tab==='history'?'active':''}" onclick="bridgeShowLogs()">交付记录 <span class="badge">${f.history.length}</span></button><span class="spacer"></span><span class="muted tiny">方案预览 · 未运行 Godot</span></div>
 <div class="workspace-body bridge-body">${f.tab==='history'?bridgeHistory():
 `<div class="bridge-selection"><strong>已选 ${chosen.length} 项</strong><button onclick="bridgeSelectAll()">${f.selected.length===rows.length?'取消全选':'全选资源'}</button><span class="spacer"></span>${f.step>0?'<button class="small-link" onclick="bridgeRestart()">重新选择</button>':''}</div>
 <table class="list-table bridge-table"><thead><tr><th>选择 / 资源</th><th>采用 → 交付</th><th>目标路径</th><th>检查状态</th></tr></thead><tbody>${rows.map(r=>{const check=f.checks?.find(c=>c.key===r.key),issue=bridgeIssue(r.key);return `<tr class="${f.active===r.key?'selected':''}" tabindex="0" data-bridge-row="${r.key}" onclick="selectBridgeRow(${r.key})" onkeydown="if(event.key==='Enter')selectBridgeRow(${r.key})"><td><div class="row"><input type="checkbox" aria-label="交付${esc(r.name)}" ${f.selected.includes(r.key)?'checked':''} onclick="event.stopPropagation();toggleBridgeRow(${r.key})"><span class="row-thumb">${artwork(assets[r.assetIndex],r.assetIndex)}</span><span class="table-name">${esc(r.name)}<small>${r.assetId}</small></span></div></td><td><span class="muted">${r.adopted}</span> → <strong>${r.target}</strong></td><td class="bridge-path">${esc(r.path)}</td><td>${check?`<span class="badge ${check.issue?'warn':'ok'}">${check.issue?'需处理':'示例通过'}</span>`:`<span class="badge">${issue?'待核对':'待检查'}</span>`}</td></tr>`;}).join('')}</tbody></table>
 ${f.checks?`<section class="bridge-result ${issues?'has-issues':''}"><div class="between"><h3>${issues?issues+' 项需要处理':f.step===3?'方案已确认，可下载清单':'方案检查完成，可继续确认'}</h3>${issues?'':`<button class="small-link" onclick="bridgeRunCheck()">重新检查</button>`}</div>${f.checks.filter(c=>c.issue).map(c=>`<div class="bridge-issue"><div><strong>${esc(rows[c.key].name)}</strong><p>${c.issue.text}</p></div><button class="outline" onclick="bridgeFix(${c.key})">${c.issue.kind==='preset'?'补充配置':'保留原文件'}</button></div>`).join('')}</section>`:''}`}</div>
 <div class="main-foot"><span>${rows.length} 项映射 · 发布版本快照</span><span class="spacer"></span><span>JSON 方案不含源文件</span></div>`;
}

function bridgeHistory(){
 const f=bridgeState();if(!f.history.length)return '<div class="empty"><h3>还没有交付记录</h3><p>检查资源并确认方案后，可在此找回固定版本清单。</p><button class="outline" onclick="bridgeState().tab=\'mapping\';shell()">返回资源映射</button></div>';
 return `<table class="list-table bridge-history-table"><thead><tr><th>方案</th><th>资源数</th><th>确认时间</th><th>执行状态</th><th>操作</th></tr></thead><tbody>${f.history.map(h=>`<tr><td>${h.id}</td><td>${h.rows.length}</td><td>${new Date(h.at).toLocaleString('zh-CN')}</td><td><span class="badge">未执行导入</span></td><td><button onclick="bridgeRecord('${h.id}')">查看</button><button onclick="bridgeExport('${h.id}')">${icon('download')}JSON</button></td></tr>`).join('')}</tbody></table>`;
}

function bridgeRecord(id){
 const r=bridgeState().history.find(x=>x.id===id);if(!r)return;
 openExperienceDialog(r.id+' · 交付方案',`<div class="bridge-plan">${r.rows.map(x=>`<div><span>${esc(x.name)} · ${x.target}</span><strong class="bridge-path">${esc(x.path)}</strong></div>`).join('')}</div><p class="layout-note">此记录固定资源版本和交付路径，未写入引擎。</p>`,`<button class="primary" onclick="bridgeExport('${id}')">下载方案 JSON</button>`);
}

function godotInspector(){
 const f=bridgeState(),r=bridgeRows()[f.active]||bridgeRows()[0],issue=bridgeIssue(r.key),check=f.checks?.find(c=>c.key===r.key);
 return `<aside class="inspector" tabindex="-1"><header class="info-head"><span>交付详情</span></header><div class="info-scroll"><div class="ins-preview">${artwork(assets[r.assetIndex],r.assetIndex)}</div><h2>${esc(r.name)}</h2><div class="info-meta">${r.assetId} · ${f.selected.includes(r.key)?'已选交付':'未选交付'}</div><button class="small-link" onclick="bridgeOpenSource(${r.key})">查看来源与历史版本 ↗</button><div class="divider"></div><div class="bridge-detail-label">固定交付版本</div><select aria-label="固定交付版本" onchange="bridgeSetPin(${r.key},this.value)">${[...new Set([r.released,r.adopted])].map(v=>`<option value="${v}" ${r.target===v?'selected':''}>${v}${v===r.released?' · 发布快照':' · 工程采用'}</option>`).join('')}</select><div class="bridge-plan"><div><span>工程当前采用</span><strong>${r.adopted}</strong></div><div><span>本次变化</span><strong>${r.adopted===r.target?'保持版本':'更新到 '+r.target}</strong></div><div><span>目标格式</span><strong>${r.file.endsWith('.glb')?'静态 GLB':'PNG'}</strong></div></div><div class="bridge-detail-label">目标路径</div><div class="bridge-path bridge-path-box">${esc(r.path)}</div><div class="bridge-detail-label">导入预设</div><p>${r.key===1?(f.resolved[r.key]?'像素纹理 · 最近邻':'待补充像素纹理配置'):r.preset}</p><div class="divider"></div><h3>检查与处理</h3><p class="bridge-detail-status">${check?check.issue?check.issue.text:'所选方案检查通过（示例）':'尚未运行方案检查'}</p>${issue?`<p class="tiny muted">${issue.fix}</p><button class="outline" onclick="bridgeFix(${r.key})">${issue.kind==='preset'?'补充导入配置':'查看冲突处理'}</button>`:'<p class="tiny muted">发布版本与路径来自固定示例。真实文件哈希、依赖和引擎结果由后续插件校验。</p>'}<div class="divider"></div><p class="tiny muted">${isStudio()?'创空间使用独立示例工程。':'插件尚未连接，当前仅配置预览。'} 本页不会连接私人 DGX 或写入引擎。</p></div><footer class="info-actions"><button class="outline" onclick="toggleBridgeRow(${r.key})">${f.selected.includes(r.key)?'取消此项交付':'加入交付'}</button><button onclick="bridgeRunCheck()">检查所选</button></footer></aside>`;
}
