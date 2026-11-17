function bridgeState(){
 if(!S.bridgeFlow)S.bridgeFlow={selected:bindings.length?[0]:[],active:0,step:0,checks:null,resolved:{},pins:{},paths:{},history:[],tab:'mapping'};
 return S.bridgeFlow;
}

function bridgeRows(){
 return bindings.map((r,i)=>({key:i,name:r[0],assetId:r[1],adopted:r[2],released:r[3],file:r[4],assetIndex:r[5],target:bridgeState().pins[i]||r[3],path:bridgeState().paths[i]||'res://GameSparker/'+r[1]+'/'+r[4],preset:assets[r[5]].format==='GLB'?'静态 GLB':currentAssetLibrary().id==='tiny_swords'?'Godot · 像素纹理':'Godot · UI 纹理'}));
}

function bridgeScope(){return isStudio()?'创空间示例工程':'私有工程配置预览';}

function bridgeInvalidate(){const f=bridgeState();f.checks=null;f.step=0;}

function selectBridgeRow(i){bridgeState().active=i;uiPanels.details=true;shell();}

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
 manifest.manifestSha256=await recordHash(manifest);
 downloadText('GameSparker-'+record.id+'-Godot-plan.json',JSON.stringify(manifest,null,2),'application/json');
 return manifest;
}

function bridgeShowLogs(){bridgeState().tab='history';shell();}

function godotNavigator(){
 const f=bridgeState();return `<div class="nav-top">${icon('box')}Godot 桥接</div><div class="nav-section">项目</div>${navlink(isStudio()?'森屿 · 示例工程':'森屿 · 私有配置','folder',4,"bridgeState().tab='mapping';shell()",false,f.tab==='mapping')}${navlink('交付记录','clock',f.history.length,"bridgeShowLogs()",false,f.tab==='history')}<div class="nav-section">工程接入</div>${navlink('插件与运行条件','link',undefined,"featureDetail('godot')")}${navlink('交付包格式','doc',undefined,"openExperienceDialog('交付格式','<p>本原型下载固定资产版本、目标路径与导入预设的 JSON 方案。真实源文件和 Godot 工程包将在开发完成后提供。</p>')")}<div class="nav-section">后续适配</div>${navlink('Unity / UE · 规划中','box',undefined,"featureDetail('advanced')")}`;
}

function godot(){
 const f=bridgeState(),rows=bridgeRows(),issues=f.checks?.filter(c=>c.issue)||[],mapping=f.tab==='mapping';
 const primary=f.step===3?'<button class="primary" onclick="bridgeExport()">下载方案 JSON</button>':f.step===2?'<button class="primary" onclick="bridgeConfirm()">确认交付方案</button>':`<button class="primary" ${f.selected.length?'':'disabled'} onclick="bridgeRunCheck()">${f.step===1?'重新检查':'检查所选资源'}</button>`;
 const tabs=`<div class="bridge-tabs"><button class="${mapping?'active':''}" onclick="bridgeState().tab='mapping';shell()">资源映射</button><button class="${mapping?'':'active'}" onclick="bridgeShowLogs()">交付记录${f.history.length?' · '+f.history.length:''}</button><span class="spacer"></span>${mapping?`<span class="muted tiny">已选 ${f.selected.length} 项</span>`:''}</div>`;
 const header=toolbar(isStudio()?'Godot / 森屿示例':'Godot / 私有配置',`<button onclick="featureDetail('godot')">${icon('link')}${isStudio()?'插件方案':'插件未连接'}</button>${mapping?primary:''}`);
 if(!mapping)return header+tabs+`<div class="workspace-body bridge-body">${bridgeHistory()}</div>`;
 if(!rows.length)return header+tabs+'<div class="workspace-body"><div class="empty"><h3>暂无 Godot 绑定</h3><button class="outline" onclick="setView(\'library\')">返回资产库</button></div></div>';
 const body=rows.map(r=>{
  const check=f.checks?.find(c=>c.key===r.key);
  const status=check?(check.issue?'需处理':'示例通过'):'待检查';
  return `<tr class="${f.active===r.key?'selected':''}" tabindex="0" data-bridge-row="${r.key}" onclick="selectBridgeRow(${r.key})" onkeydown="if(event.target===this&&event.key==='Enter')selectBridgeRow(${r.key})">
  <td><div class="row"><input type="checkbox" aria-label="交付${esc(r.name)}" ${f.selected.includes(r.key)?'checked':''} onclick="event.stopPropagation();toggleBridgeRow(${r.key})"><span class="row-thumb">${artwork(assets[r.assetIndex],r.assetIndex)}</span><span class="table-name">${esc(r.name)}</span></div></td>
  <td><span class="muted">${r.adopted}</span> → <strong>${r.target}</strong></td><td><span class="badge ${check?.issue?'warn':check?'ok':''}">${status}</span></td></tr>`;
 }).join('');
 const result=f.checks?`<section class="bridge-result ${issues.length?'has-issues':''}"><h3>${issues.length?issues.length+' 项需要处理':f.step===3?'已确认 · '+f.history[0].id:'检查通过，可以确认交付'}</h3>
 ${issues.map(c=>`<div class="bridge-issue"><div><strong>${esc(rows[c.key].name)}</strong><p>${esc(c.issue.text)}</p></div><button class="outline" onclick="bridgeFix(${c.key})">${c.issue.kind==='preset'?'补充配置':'保留原文件'}</button></div>`).join('')}</section>`:'';
 return header+tabs+`<div class="workspace-body bridge-body">${result}<table class="list-table bridge-table"><thead><tr><th><label class="bridge-all"><input type="checkbox" aria-label="全选资源" ${f.selected.length===rows.length?'checked':''} onclick="bridgeSelectAll()">资源</label></th><th>采用 → 交付</th><th>检查</th></tr></thead><tbody>${body}</tbody></table></div><div class="main-foot">交付方案仅含 JSON 清单</div>`;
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
 const f=bridgeState(),r=bridgeRows()[f.active]||bridgeRows()[0];
 if(!r)return '<aside class="inspector"><header class="info-head">交付详情</header><div class="inspector-empty"><h3>暂无 Godot 绑定</h3></div></aside>';
 if(f.tab==='history'){
  const record=f.history[0];
  return `<aside class="inspector" tabindex="-1"><header class="info-head">最近交付</header><div class="info-scroll">${record?`<h2>${esc(record.id)}</h2><span class="info-meta">${record.rows.length} 项固定版本</span><div class="bridge-plan">${record.rows.map(row=>`<div><span>${esc(row.name)}</span><strong>${esc(row.target)}</strong></div>`).join('')}</div>`:'<p class="muted">暂无已确认的方案。</p>'}</div></aside>`;
 }
 return `<aside class="inspector" tabindex="-1"><header class="info-head">交付详情</header>
 <div class="info-scroll"><div class="ins-preview">${artwork(assets[r.assetIndex],r.assetIndex)}</div><h2>${esc(r.name)}</h2><div class="info-meta">${r.assetId} · ${r.file.endsWith('.glb')?'GLB':'PNG'}</div>
 <button class="small-link" onclick="bridgeOpenSource(${r.key})">查看来源与历史版本 ↗</button><div class="divider"></div>
 <div class="bridge-detail-label">固定交付版本</div><select aria-label="固定交付版本" onchange="bridgeSetPin(${r.key},this.value)">${[...new Set([r.released,r.adopted])].map(v=>`<option value="${v}" ${r.target===v?'selected':''}>${v}${v===r.released?' · 发布快照':' · 工程采用'}</option>`).join('')}</select>
 <div class="bridge-detail-label">目标路径</div><div class="bridge-path bridge-path-box">${esc(r.path)}</div>
 <div class="bridge-detail-label">导入预设</div><p>${r.key===1?(f.resolved[r.key]?'像素纹理 · 最近邻':'待补充像素纹理配置'):esc(r.preset)}</p></div></aside>`;
}
