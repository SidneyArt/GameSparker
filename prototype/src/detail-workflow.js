function detailBackLabel(){return S.returnContext?.label||'返回资产库';}

function openPreview(i=S.selected[0]){
 if(!assets[i])return;
 if(!S.preview&&!S.returnContext)S.returnContext={view:S.view,label:S.view==='team'?'返回团队协作':S.view==='godot'?'返回 Godot 桥接':'返回资产库',scroll:document.querySelector('.workspace-body')?.scrollTop||0};
 const version=S.view==='team'?teamRows.find(r=>r[7]===i)?.[2]:assets[i].version;
 S.selected=[i];S.preview=true;S.view='library';S.insTab='info';S.zoom=100;S.rotation=0;S.panX=0;S.panY=0;S.previewVersion=version||active().version;S.compare=false;S.compareMode='side';S.annotationTool='';loadAnnotations();closePop();uiPanels.details=true;shell();
}

function closePreview(){const origin=S.returnContext;S.preview=false;S.compare=false;S.insTab='info';S.annotationTool='';S.view=origin?.view||'library';S.returnContext=null;uiPanels.details=!!origin&&origin.view!=='library';closePop();shell();document.querySelector('.workspace-body')?.scrollTo(0,origin?.scroll||0);}

function preview(){
 const a=contextAsset();if(S.compare)return compareDetail();
 return toolbar(esc(a.name),`<span class="badge">${currentVersion()}</span><button aria-label="上一个资源" class="icon-only" onclick="nextAsset(-1)">‹</button><button aria-label="下一个资源" class="icon-only" onclick="nextAsset(1)">›</button><button onclick="closePreview()">${icon('close')}${detailBackLabel()}</button>`)+
 `<div class="preview-toolbar"><button onclick="resetPreview()">适应窗口</button><button aria-label="缩小" class="icon-only" onclick="zoom(-10)">−</button><span id="zoom-label">${S.zoom}%</span><button aria-label="放大" class="icon-only" onclick="zoom(10)">＋</button><button class="${S.background?'active':''}" onclick="S.background=!S.background;shell()" title="切换预览背景">棋盘背景</button><span class="spacer"></span><button aria-label="矩形批注" class="${S.annotationTool==='rect'?'active':''}" onclick="setAnnotationTool('rect')">${icon('rect')}标记</button><button onclick="showDetailTab('comments')">${icon('chat')}批注 ${commentCount()}</button><button onclick="openVersions();showDetailTab('versions')">${icon('history')}版本</button></div>
 <div class="preview-stage ${S.background?'checker':''}" id="preview-stage"><div class="preview-art" id="preview-art" style="transform:translate(${S.panX||0}px,${S.panY||0}px) scale(${S.zoom/100}) rotate(${S.rotation}deg)">${artwork(a,S.selected[0],['V2','V3'].includes(currentVersion())?3:4)}${seededComments()?'<div class="annotation" data-number="1"><span class="number">1</span></div><div class="annotation second" data-number="2"><span class="number">2</span></div>':''}${S.annotations.map((r,i)=>`<div class="annotation" style="left:${r.x*100}%;top:${r.y*100}%;width:${r.w*100}%;height:${r.h*100}%"><span class="number">${i+3}</span></div>`).join('')}</div></div><div class="preview-bottom"><span>${a.dim}</span><span>${S.annotationTool?'拖动画出标记，再到右侧填写意见':'滚轮缩放 · 拖动平移'}</span><span>资源预览示例</span></div>`;
}

function showDetailTab(tab){S.insTab=tab;uiPanels.hidden=false;if(innerWidth<=1180)uiPanels.details=true;shell();}

function assetInfo(){
 const a=contextAsset();return `${!S.preview?`<button class="ins-preview preview-open" aria-label="预览所选资源" onclick="openPreview(${S.selected[0]})">${artwork(a,S.selected[0])}</button>`:''}
 <div class="info-name">${esc(a.name)}</div><div class="info-meta">${a.format}<span>·</span>${a.version}<span class="spacer"></span>${statusBadge(a.status)}</div>
 <div class="info-label">标签</div><div class="tag-chips">${a.tags.map(t=>`<span class="tag-chip">${esc(t)}<button aria-label="按标签${esc(t)}查找" onclick="quickTag('${esc(t)}')">⌕</button></span>`).join('')}<button class="tag-add" onclick="openTagEditor(this)">＋ 添加标签</button></div>
 <div class="info-label">描述</div><textarea class="info-description" aria-label="资源描述" placeholder="添加资源描述" onchange="editDescription(this.value)">${esc(a.description)}</textarea>
 <div class="info-label">颜色与评分</div><div class="color-strip">${(assetPalettes[a.kind]||assetPalettes.box).map(([c,label])=>`<button class="swatch" style="background:${c}" title="${label} ${c}" aria-label="按相似颜色查找" onclick="setFilter('color','${label}')"></button>`).join('')}</div><div class="rating">${[1,2,3,4,5].map(v=>`<button class="${a.rating>=v?'on':''}" aria-label="评为${v}星" onclick="rate(${v})">★</button>`).join('')}<span class="spacer"></span><button class="fav ${a.mark?'on':''}" aria-label="收藏资源" onclick="toggleFavorite(${S.selected[0]})">${icon('bookmark')}</button></div>
 <details class="detail-group" open><summary>文件信息</summary><div class="asset-source-path">${esc(assetSourcePath(a,S.selected[0]))}</div>${[['尺寸／规格',a.dim],['大小',a.size],['负责人',a.author],['资源 ID',a.id]].map(([k,v])=>`<div class="info-row"><span>${k}</span><span class="value">${esc(v)}</span></div>`).join('')}</details>
 <details class="detail-group"><summary>来源与引用</summary><div class="info-row"><span>版本存储</span><span>内置版本库</span></div><button class="small-link" onclick="assetBindings()">查看引用关系</button></details>`;
}

function compareDetail(){
 const a=active(),records=resourceVersions(),right=S.compareRight||a.version,mode=S.compareMode||'side';
 const select=(side,value)=>`<select aria-label="${side==='left'?'左侧版本':'右侧版本'}" onchange="setCompareVersion('${side}',this.value)">${records.map(r=>`<option value="${r[0]}" ${r[0]===value?'selected':''}>${r[0]} · ${r[1]}</option>`).join('')}</select>`;
 const visual=v=>art(a.kind,['V2','V3'].includes(v)?3:4);
 return toolbar(esc(a.name)+' / 版本对比',`<button onclick="S.compare=false;shell()">返回预览</button><button onclick="closePreview()">${detailBackLabel()}</button>`)+
 `<div class="compare-controls">${select('left',S.version)}<button class="icon-only" aria-label="交换版本" onclick="swapCompareVersions()">⇄</button>${select('right',right)}<span class="spacer"></span><button class="${mode==='side'?'active':''}" onclick="S.compareMode='side';shell()">并排</button><button class="${mode==='overlay'?'active':''}" onclick="S.compareMode='overlay';shell()">叠加</button><button onclick="restoreDraftDialog()">基于左侧恢复</button></div>
 ${mode==='overlay'?`<div class="compare-opacity"><label>右侧透明度 <input aria-label="右侧透明度" type="range" min="0" max="100" value="${S.compareOpacity??50}" oninput="S.compareOpacity=+this.value;document.querySelector('.overlay-right').style.opacity=this.value/100"></label></div>`:''}
 <div class="compare-area ${mode==='overlay'?'is-overlay':''}" id="compare-area"><section class="compare-half"><div class="compare-label">${S.version} · 左侧</div><div class="compare-art">${visual(S.version)}</div></section><section class="compare-half overlay-right" ${mode==='overlay'?`style="opacity:${(S.compareOpacity??50)/100}"`:''}><div class="compare-label">${right} · 右侧</div><div class="compare-art">${visual(right)}</div></section></div><div class="main-foot">${S.version} ↔ ${right}<span class="spacer"></span>示意图对比 · 恢复会创建新候选</div>`;
}

function setCompareVersion(side,v){const left=S.version,right=S.compareRight||active().version;if((side==='left'&&v===right)||(side==='right'&&v===left)){toast('请选择两个不同版本');shell();return false;}if(!resourceVersions().some(r=>r[0]===v))return false;if(side==='left'){S.version=v;S.previewVersion=v;loadAnnotations();}else S.compareRight=v;shell();return true;}

function swapCompareVersions(){const left=S.version;S.version=S.compareRight||active().version;S.compareRight=left;S.previewVersion=S.version;loadAnnotations();shell();}

function startComparison(){if(S.compare){S.compare=false;shell();return;}const a=active(),other=resourceVersions().find(r=>r[0]!==a.version);if(!other){toast('至少需要两个版本');return;}S.compareRight=a.version;if(!S.version||S.version===a.version)S.version=other[0];S.previewVersion=S.version;S.compare=true;S.compareMode='side';shell();}

function chooseVersion(v){if(S.compare)return setCompareVersion('left',v);S.version=v;S.previewVersion=v;loadAnnotations();shell();}

function comments(){
 loadAnnotations();const key=versionKey(),ver=currentVersion(),notes=S.reviewNotes?.[key]||[],draft=S.reviewDrafts?.[key]||'';
 return `<div class="info-name">${esc(active().name)}</div><div class="info-meta">${ver} · 批注绑定此版本</div>${seededComments()?`<div class="comment"><div class="comment-title"><span class="comment-marker">1</span>林青<span class="spacer"></span><span class="tiny muted">${S.resolvedVersions[key]?'已解决':'待处理'}</span></div><p>额部标记请与角色设定保持一致，检查缩小后的识别度。</p><div class="comment-footer"><button class="small-link" onclick="locateAnnotation(0)">定位标记</button><button class="small-link" onclick="resolveComment()">${S.resolvedVersions[key]?'重新打开':'标记已解决'}</button></div></div>`:''}
 ${seededComments()?`<div class="comment"><div class="comment-title"><span class="comment-marker">2</span>周野<span class="spacer"></span><span class="tiny muted">已解决</span></div><p>披风折线与轮廓已确认。</p><button class="small-link" onclick="locateAnnotation(1)">定位标记</button></div>`:''}
 ${S.annotations.map((r,i)=>`<div class="comment"><span class="comment-marker">${i+3}</span><span> 画布标记 · ${ver}</span><p class="tiny muted">可在下方填写对应意见。</p></div>`).join('')}
 ${notes.map((n,i)=>`<div class="comment ${n.resolved?'comment-resolved':''}"><div class="comment-title">林青<span class="spacer"></span><span class="tiny muted">${n.resolved?'已解决':'待处理'}</span></div><p>${esc(n.text)}</p><button class="small-link" onclick="toggleReviewNote(${i})">${n.resolved?'重新打开':'标记已解决'}</button></div>`).join('')}
 ${!notes.length&&!seededComments()&&!S.annotations.length?'<p class="empty-note">暂无批注，写下第一条意见。</p>':''}
 <div class="comment-compose"><label for="detail-comment">新增批注 · ${ver}</label><textarea id="detail-comment" aria-label="新增批注" placeholder="说明需要调整的内容…" oninput="(S.reviewDrafts??={})[versionKey()]=this.value">${esc(draft)}</textarea>${S.commentError?`<p class="form-error" role="alert">${esc(S.commentError)}</p>`:''}<button class="primary" onclick="submitReviewNote()">发送批注</button></div>`;
}

function submitReviewNote(){if(!allowProjectWrite())return false;const key=versionKey(),text=(document.getElementById('detail-comment')?.value||'').trim();if(!text){S.commentError='请先填写具体意见';shell();document.getElementById('detail-comment')?.focus();return false;}((S.reviewNotes??={})[key]??=[]).push({text,version:currentVersion(),asset:active().id,resolved:false});(S.reviewDrafts??={})[key]='';S.commentError='';shell();return true;}

function toggleReviewNote(i){if(!allowProjectWrite())return;const n=S.reviewNotes?.[versionKey()]?.[i];if(n){n.resolved=!n.resolved;shell();}}

function versionPanel(){const a=active(),viewed=currentVersion(),right=S.compareRight||a.version;return `<div class="info-name">${esc(a.name)}</div><div class="version-actions"><button class="outline" onclick="versionDraftDialog()">${icon('upload')}新增版本</button><button class="primary" onclick="startComparison()">${S.compare?'退出对比':'与当前版对比'}</button></div><div class="version-context">${S.compare?`对比 ${S.version} ↔ ${right}`:`正在查看 ${viewed}`}</div>${resourceVersions().map(r=>{const chosen=S.compare?[S.version,right].includes(r[0]):r[0]===viewed;return `<div class="detail-version ${chosen?'active':''}" role="button" tabindex="0" aria-label="查看${r[0]}版本" onclick="chooseVersion('${r[0]}')" onkeydown="if(event.key==='Enter')chooseVersion('${r[0]}')"><div class="row"><div class="version-thumb">${art(a.kind,['V2','V3'].includes(r[0])?3:4)}</div><div><strong>${r[0]}</strong><div class="tiny muted">${r[1]}</div></div><span class="spacer"></span>${S.compare&&chosen?`<span class="badge">${r[0]===right?'右侧':'左侧'}</span>`:''}</div><p>${esc(r[3])}</p><div class="tiny muted">${a.author} · ${r[2]}</div>${!S.compare&&chosen&&r[0]!==a.version?`<button class="small-link" onclick="event.stopPropagation();restoreDraftDialog()">基于 ${r[0]} 恢复新候选</button>`:''}</div>`;}).join('')}`;}


function commentCount(){return (seededComments()?2:0)+(S.annotationSets?.[versionKey()]?.length||0)+(S.reviewNotes?.[versionKey()]?.length||0);}
