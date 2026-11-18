function detailBackLabel(){return S.returnContext?.label||'返回资产库';}

const sampleRegionCommentText=[
 '额部标记请与角色设定保持一致，检查缩小后的识别度。',
 '披风折线与轮廓已确认。',
];

function openPreview(i=S.selected[0],options={}){
 if(!assets[i])return;
 if(!S.preview&&!S.returnContext)S.returnContext={view:S.view,label:S.view==='team'?'返回评审':S.view==='godot'?'返回 Godot 桥接':'返回资产库',scroll:document.querySelector('.workspace-body')?.scrollTop||0};
 const version=options.version||(S.view==='team'&&teamSelected()?.index===i?teamSelected().version:assets[i].version);
 S.selected=[i];S.preview=true;S.view='library';S.insTab=options.tab||'info';S.zoom=100;S.rotation=0;S.panX=0;S.panY=0;S.previewVersion=version;S.compare=false;S.compareMode='side';S.annotationTool=options.tool||'';S.regionDraft=null;S.focusedAnnotation=null;S.commentError='';loadAnnotations();closePop();
 if(options.showDetails)uiPanels.hidden=false;
 uiPanels.details=Boolean(options.showDetails)||innerWidth>760;
 shell();
}

function closePreview(){
 const origin=S.returnContext;
 if(origin?.reviewKey){S.selected=[origin.index];teamState().versions[origin.index]=origin.version;}
 S.preview=false;S.compare=false;S.insTab='info';S.annotationTool='';S.regionDraft=null;S.focusedAnnotation=null;S.view=origin?.view||'library';S.returnContext=null;uiPanels.details=!!origin&&origin.view!=='library';closePop();shell();document.querySelector('.workspace-body')?.scrollTo(0,origin?.scroll||0);
}

function versionArtwork(asset,index,version,channelMask=null){
 const file=assetVersionFile(asset,version);
 return artwork(file===asset.localFile?asset:{...asset,localFile:file},index,['V2','V3'].includes(version)?3:4,channelMask);
}

function previewHeading(asset,review){
 const canBrowse=!review&&results().length>1;
 const actions=review?teamPreviewActions(review):
  `<div class="preview-resource-nav" role="group" aria-label="切换资源">
   <button class="outline preview-previous" ${canBrowse?'':'disabled'} onclick="nextAsset(-1)">${icon('arrow')}上一个资源</button>
   <button class="outline" ${canBrowse?'':'disabled'} onclick="nextAsset(1)">下一个资源${icon('arrow')}</button>
  </div>`;
 return `<header class="content-toolbar preview-heading">
  <button class="outline preview-back" onclick="closePreview()">${icon('arrow')}${esc(detailBackLabel())}</button>
  <div class="preview-identity"><strong title="${esc(asset.name)}">${esc(asset.name)}</strong><span class="preview-version">${review?'评审版本':'查看版本'} <b>${esc(currentVersion())}</b></span></div>
  ${actions?'<div class="preview-heading-actions">'+actions+'</div>':''}
 </header>`;
}

function preview(){
 const a=contextAsset();if(S.compare)return compareDetail();
 loadAnnotations();
 const draft=S.regionDraft?.key===versionKey()?S.regionDraft:null;
 const seed=seededComments()?2:0;
 const marks=(seed?annotationPin(1,sampleRegionCommentText[0])+annotationPin(2,sampleRegionCommentText[1],null,'second'):'')+
  S.annotations.map((rect,i)=>annotationPin(seed+i+1,rect.text,rect)).join('');
 const review=teamPreviewRow();
 const marking=S.annotationTool==='rect';
 const file=assetVersionFile(a,currentVersion());
 const aspect=file?.height?(file.previewWidth||file.width)/(file.previewHeight||file.height):null;
 const channelMask=canPreviewChannels(a,file)?currentPreviewChannels():null;
 return previewHeading(a,review)+
 `<div class="preview-toolbar">
  <div class="preview-view-tools" role="group" aria-label="画布视图">
   <button onclick="resetPreview()">适应窗口</button>
   <div class="preview-zoom-tools"><button aria-label="缩小" class="icon-only" onclick="zoom(-10)">−</button><span id="zoom-label">${S.zoom}%</span><button aria-label="放大" class="icon-only" onclick="zoom(10)">＋</button></div>
   ${previewBackgroundControls()}
   ${channelMask===null?'':channelPreviewControls(a)}
  </div>
  <div class="preview-edit-tools" role="group" aria-label="预览批注与版本">
   <button aria-pressed="${marking}" class="outline preview-mark ${marking?'active':''}" title="${marking?'退出框选批注':'在图上拖出区域并填写意见'}" onclick="setAnnotationTool('rect')">${icon('rect')}${marking?'退出框选':'框选批注'}</button>
   <button class="preview-context-action" onclick="showDetailTab('comments')">${icon('chat')}批注 ${commentCount()}</button>
   ${review?'':`<button class="preview-context-action" onclick="openVersions();showDetailTab('versions')">${icon('history')}历史版本</button>`}
  </div>
 </div>
 <div class="preview-stage ${currentPreviewBackground()==='checker'?'checker':''} ${S.annotationTool?'marking':''}" id="preview-stage" style="--preview-background:${previewBackgroundColor()}">
  <div class="preview-art" id="preview-art" style="${aspect?'--asset-aspect:'+aspect+';':''}transform:translate(${S.panX||0}px,${S.panY||0}px) scale(${S.zoom/100}) rotate(${S.rotation}deg)">
   ${versionArtwork(a,S.selected[0],currentVersion(),channelMask)}${channelMask===null?'':'<canvas class="preview-channel-canvas" aria-hidden="true"></canvas>'}${marks}${draft?`<div class="annotation region-draft" style="${regionStyle(draft.rect)}"></div>`:''}
  </div>
  <div class="region-comment-tooltip" id="region-comment-tooltip" role="tooltip" hidden></div>
  ${draft?regionEditor(draft):''}</div>
 <div class="preview-bottom"><span>${esc(file?.width&&file?.height?file.width+' × '+file.height:a.dim)}</span><span>${S.annotationTool?'在素材上拖出要批注的区域':'滚轮缩放 · 拖动平移'}</span>
 ${channelMask===null?'':'<span id="preview-channel-status" role="status"></span>'}</div>`;
}

function regionStyle(rect){
 return `left:${rect.x*100}%;top:${rect.y*100}%;width:${rect.w*100}%;height:${rect.h*100}%`;
}

function annotationPin(number,text,rect=null,extra=''){
 const selected=S.focusedAnnotation?.key===versionKey()&&S.focusedAnnotation.number===number;
 return `<button type="button" class="annotation region-pin ${extra} ${selected?'is-focused':''}" data-number="${number}"
  ${text?`data-comment="${esc(text)}"`:''} ${rect?`style="${regionStyle(rect)}"`:''}
  aria-label="查看区域 ${number} 的意见" onclick="openRegionComment(${number})"><span class="number">${number}</span></button>`;
}

function bindRegionCommentTooltip(stage){
 const pins=stage.querySelectorAll('.region-pin[data-comment]');
 if(!pins.length||stage.classList.contains('marking'))return null;
 const tooltip=stage.querySelector('.region-comment-tooltip');
 let marker=null,hideTimer;

 function position(){
  if(!marker)return;
  const area=stage.getBoundingClientRect(),box=marker.getBoundingClientRect();
  const left=Math.max(box.left,area.left),right=Math.min(box.right,area.right);
  const visible=left<right&&box.bottom>area.top&&box.top<area.bottom;
  tooltip.style.visibility=visible?'visible':'hidden';
  if(!visible)return;
  const inset=8,gap=10,width=tooltip.offsetWidth,height=tooltip.offsetHeight;
  const center=(left+right)/2-area.left;
  const above=box.top-area.top-height-gap,below=box.bottom-area.top+gap;
  tooltip.style.left=Math.max(inset,Math.min(center-width/2,area.width-width-inset))+'px';
  tooltip.style.top=(above>=inset?above:Math.max(inset,Math.min(below,area.height-height-inset)))+'px';
 }

 function dismiss(){
  clearTimeout(hideTimer);
  if(!marker)return false;
  marker.classList.remove('is-previewed');
  marker.removeAttribute('aria-describedby');
  marker=null;
  tooltip.hidden=true;
  return true;
 }

 function show(pin){
  dismiss();
  marker=pin;
  tooltip.textContent=pin.dataset.comment;
  tooltip.hidden=false;
  tooltip.scrollTop=0;
  pin.classList.add('is-previewed');
  pin.setAttribute('aria-describedby',tooltip.id);
  position();
 }

 function scheduleHide(){
  clearTimeout(hideTimer);
  hideTimer=setTimeout(dismiss,120);
 }

 for(const pin of pins){
  const row=document.getElementById('region-comment-'+pin.dataset.number);
  for(const target of [pin,row]){
   if(!target)continue;
   target.addEventListener('pointerenter',event=>{if(event.pointerType!=='touch')show(pin);});
   target.addEventListener('pointerleave',()=>{if(marker===pin)scheduleHide();});
  }
  pin.addEventListener('focus',()=>{if(pin.matches(':focus-visible'))show(pin);});
  pin.addEventListener('blur',()=>{if(marker===pin)dismiss();});
 }
 tooltip.addEventListener('pointerenter',()=>clearTimeout(hideTimer));
 tooltip.addEventListener('pointerleave',scheduleHide);
 const observer=new ResizeObserver(position);
 observer.observe(stage);
 return {position,dismiss,dispose(){observer.disconnect();dismiss();}};
}

function openRegionComment(number){
 S.focusedAnnotation={key:versionKey(),number};
 showDetailTab('comments');
 const entry=document.getElementById('region-comment-'+number);
 entry?.scrollIntoView({block:'nearest'});
 entry?.focus({preventScroll:true});
}

function regionEditor(draft){
 return `<form class="region-editor" aria-label="区域批注" onsubmit="event.preventDefault();saveRegionComment(this)"><label for="region-feedback">区域意见 · ${esc(currentVersion())}</label><textarea id="region-feedback" aria-label="区域意见" placeholder="这里需要怎么改？" required oninput="S.regionDraft.text=this.value;this.setCustomValidity('')">${esc(draft.text)}</textarea><div><button type="button" onclick="discardRegionDraft()">取消</button><button type="submit" class="primary">保存标记与意见</button></div></form>`;
}

function discardRegionDraft(){
 S.regionDraft=null;S.annotationTool='';shell();
}

window.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&document.querySelector('.region-editor')&&!document.querySelector('#modal [role="dialog"]')){
  event.preventDefault();event.stopImmediatePropagation();discardRegionDraft();
 }
},true);

function saveRegionComment(form){
 const draft=S.regionDraft;
 if(!draft||draft.key!==versionKey())return;
 const field=form.querySelector('textarea'),text=field.value.trim();
 if(!text){field.setCustomValidity('请填写区域意见');field.reportValidity();return;}
 loadAnnotations();
 const region={...draft.rect,text,asset:active().id,version:currentVersion(),resolved:false};
 const review=teamPreviewRow();
 if(review?.status==='待评审'){
  Object.assign(region,{reviewKey:review.review.key,reviewRound:teamReviewRound(review.review),actor:review.review.reviewer});
 }
 const index=draft.index??S.annotations.length;
 S.annotations[index]=region;
 S.focusedAnnotation={key:versionKey(),number:(seededComments()?2:0)+index+1};
 S.regionDraft=null;S.annotationTool='';S.insTab='comments';shell();
 const entry=document.getElementById('region-comment-'+S.focusedAnnotation.number);
 entry?.scrollIntoView({block:'nearest'});
}

function editLegacyRegion(i){
 const rect=S.annotations[i];
 if(!rect)return;
 locateAnnotation((seededComments()?2:0)+i);
 S.regionDraft={key:versionKey(),rect,index:i,text:''};shell();
 document.getElementById('region-feedback')?.focus({preventScroll:true});
}

function showDetailTab(tab){S.insTab=tab;uiPanels.hidden=false;if(innerWidth<=1180)uiPanels.details=true;shell();}

function assetInfo(){
 const a=contextAsset();return `${!S.preview?`<button class="ins-preview preview-open" aria-label="预览所选资源" onclick="openPreview(${S.selected[0]})">${artwork(a,S.selected[0])}</button>`:''}
 ${assetColorStrip(active(),a.version)}
 <div class="info-name focused-resource-name"><span>${esc(a.name)}</span><button class="icon-only fav ${a.mark?'on':''}" aria-label="收藏资源" title="收藏资源" aria-pressed="${!!a.mark}" onclick="toggleFavorite(${S.selected[0]})">${icon('bookmark')}</button></div><div class="info-meta">${a.format}<span>·</span>${a.version}<span class="spacer"></span>${statusBadge(a.status)}</div>
 ${isSvnPilotAsset(a)?svnPilotPanel():''}
 <div class="info-label">标签</div><div class="tag-chips">${a.tags.map(t=>`<button class="tag-chip" data-tag="${esc(t)}" aria-label="按标签${esc(t)}查找" title="查找同标签资源" onclick="quickTag(this.dataset.tag)">${esc(t)}</button>`).join('')}<button class="tag-add" onclick="openTagEditor(this)">＋ 添加标签</button></div>
 <div class="info-label">描述</div><textarea class="info-description" aria-label="资源描述" placeholder="添加资源描述" onchange="editDescription(this.value)">${esc(a.description)}</textarea>

 <details class="detail-group"><summary>文件信息</summary><div class="asset-source-path">${esc(assetSourcePath(a,S.selected[0]))}</div>${[['尺寸／规格',a.dim],['大小',a.size],['更新时间',assetCalendarDate(assetUpdatedAt(a,S.selected[0]))],['负责人',a.author],['资源 ID',a.id]].map(([k,v])=>`<div class="info-row"><span>${k}</span><span class="value">${esc(v)}</span></div>`).join('')}</details>
 <details class="detail-group"><summary>来源与引用</summary>${assetSourceLinkForm(a)}<div class="info-row"><span>版本存储</span><span>${isSvnPilotAsset(a)?'资产库 SVN':'内置版本库'}</span></div><button class="small-link" onclick="assetBindings()">查看引用关系</button></details>`;
}

function compareDetail(){
 const a=active(),records=resourceVersions(),right=S.compareRight||a.version,mode=S.compareMode||'side';
 const select=(side,value)=>`<select aria-label="${side==='left'?'左侧版本':'右侧版本'}" onchange="setCompareVersion('${side}',this.value)">${records.map(r=>`<option value="${r[0]}" ${r[0]===value?'selected':''}>${r[0]} · ${r[1]}</option>`).join('')}</select>`;
 const visual=v=>versionArtwork(a,S.selected[0],v);
 return toolbar(esc(a.name)+' / 版本对比',`<button onclick="S.compare=false;shell()">返回预览</button><button onclick="closePreview()">${detailBackLabel()}</button>`)+
 `<div class="compare-controls">${select('left',S.version)}<button class="icon-only" aria-label="交换版本" onclick="swapCompareVersions()">⇄</button>${select('right',right)}<span class="spacer"></span><button class="${mode==='side'?'active':''}" onclick="S.compareMode='side';shell()">并排</button><button class="${mode==='overlay'?'active':''}" onclick="S.compareMode='overlay';shell()">叠加</button>${isSvnPilotAsset(a)?'':'<button onclick="restoreDraftDialog()">基于左侧恢复</button>'}</div>
 ${mode==='overlay'?`<div class="compare-opacity"><label>右侧透明度 <input aria-label="右侧透明度" type="range" min="0" max="100" value="${S.compareOpacity??50}" oninput="S.compareOpacity=+this.value;document.querySelector('.overlay-right').style.opacity=this.value/100"></label></div>`:''}
 <div class="compare-area ${mode==='overlay'?'is-overlay':''}" id="compare-area"><section class="compare-half"><div class="compare-label">${S.version} · 左侧</div><div class="compare-art">${visual(S.version)}</div></section><section class="compare-half overlay-right" ${mode==='overlay'?`style="opacity:${(S.compareOpacity??50)/100}"`:''}><div class="compare-label">${right} · 右侧</div><div class="compare-art">${visual(right)}</div></section></div><div class="main-foot">${S.version} ↔ ${right}${isSvnPilotAsset(a)?'':'<span class="spacer"></span>恢复会创建新候选'}</div>`;
}

function setCompareVersion(side,v){const left=S.version,right=S.compareRight||active().version;if((side==='left'&&v===right)||(side==='right'&&v===left)){toast('请选择两个不同版本');shell();return false;}if(!resourceVersions().some(r=>r[0]===v))return false;if(side==='left'){S.version=v;S.previewVersion=v;loadAnnotations();}else S.compareRight=v;shell();return true;}

function swapCompareVersions(){const left=S.version;S.version=S.compareRight||active().version;S.compareRight=left;S.previewVersion=S.version;loadAnnotations();shell();}

function openVersions(){
 if(!S.preview)openPreview(S.selected[0]);
 S.insTab='versions';uiPanels.details=true;
 S.version=currentVersion();S.compare=false;
 closePop();shell();
}

function startComparison(){
 if(S.compare){S.compare=false;shell();return;}
 const a=active(),versions=resourceVersions(),currentIndex=versions.findIndex(r=>r[0]===a.version);
 const alternative=versions[currentIndex+1]||versions.find(r=>r[0]!==a.version);
 if(!alternative||alternative[0]===a.version)return;
 const viewed=currentVersion();
 S.version=viewed!==a.version&&versions.some(r=>r[0]===viewed)?viewed:alternative[0];
 S.compareRight=a.version;S.previewVersion=S.version;
 S.compare=true;S.compareMode='side';
 if(innerWidth<=760)uiPanels.details=false;
 shell();
}

function chooseVersion(v){
 if(S.compare)return setCompareVersion('left',v);
 if(v!==currentVersion()){S.regionDraft=null;S.focusedAnnotation=null;S.commentError='';}
 S.version=v;S.previewVersion=v;loadAnnotations();shell();
}

function comments(){
 loadAnnotations();
 const key=versionKey(),ver=currentVersion(),notes=S.reviewNotes?.[key]||[],draft=S.reviewDrafts?.[key]||'';
 const seed=seededComments()?2:0;
 const row=(number,author,text,resolved,action='')=>{
  const selected=S.focusedAnnotation?.key===key&&S.focusedAnnotation.number===number;
  return `<article class="comment ${selected?'is-focused':''}" tabindex="-1" id="region-comment-${number}"><div class="comment-title"><span class="comment-marker">${number}</span>${esc(author)}<span class="spacer"></span><span class="tiny muted">${resolved?'已解决':'待处理'}</span></div><p>${esc(text)}</p><div class="comment-footer"><button class="small-link" onclick="locateAnnotation(${number-1})">定位标记</button>${action}</div></article>`;
 };
 const toggle=(resolved,action)=>`<button class="small-link" onclick="${action}">${resolved?'重新打开':'标记已解决'}</button>`;
 const seeded=seed?row(1,'林青',sampleRegionCommentText[0],S.resolvedVersions[key],toggle(S.resolvedVersions[key],'resolveComment()'))+row(2,'周野',sampleRegionCommentText[1],true):'';
 const regions=S.annotations.map((r,i)=>row(seed+i+1,'林青',r.text||'此标记尚未填写意见。',r.resolved,r.text?toggle(r.resolved,`toggleRegionResolved(${i})`):`<button class="small-link" onclick="editLegacyRegion(${i})">填写意见</button>`)).join('');
 return `<div class="info-name">${esc(active().name)}</div><div class="info-meta">${esc(ver)} · ${commentCount()} 条批注</div>${seeded}${regions}
 ${notes.map((n,i)=>`<div class="comment ${n.resolved?'comment-resolved':''}"><div class="comment-title">林青<span class="spacer"></span><span class="tiny muted">${n.resolved?'已解决':'待处理'}</span></div><p>${esc(n.text)}</p>${toggle(n.resolved,`toggleReviewNote(${i})`)}</div>`).join('')}
 ${!notes.length&&!seed&&!regions?'<p class="empty-note">此版本还没有批注。</p>':''}
 <div class="comment-compose"><label for="detail-comment">新增批注 · ${esc(ver)}</label><textarea id="detail-comment" aria-label="新增批注" placeholder="给这个版本留意见…" oninput="(S.reviewDrafts??={})[versionKey()]=this.value">${esc(draft)}</textarea>${S.commentError?`<p class="form-error" role="alert">${esc(S.commentError)}</p>`:''}<button class="primary" onclick="submitReviewNote()">发送批注</button></div>`;
}

function toggleRegionResolved(index){
 const region=S.annotationSets?.[versionKey()]?.[index];
 if(region){region.resolved=!region.resolved;shell();}
}

function submitReviewNote(){const key=versionKey(),text=(document.getElementById('detail-comment')?.value||'').trim();if(!text){S.commentError='请先填写具体意见';shell();document.getElementById('detail-comment')?.focus();return false;}((S.reviewNotes??={})[key]??=[]).push({text,version:currentVersion(),asset:active().id,resolved:false});(S.reviewDrafts??={})[key]='';S.commentError='';shell();return true;}

function toggleReviewNote(i){const n=S.reviewNotes?.[versionKey()]?.[i];if(n){n.resolved=!n.resolved;shell();}}

function versionPanel(){
 const a=active(),viewed=currentVersion(),right=S.compareRight||a.version,records=resourceVersions(),pilot=isSvnPilotAsset(a);
 const create=pilot?'openSvnPilotDraftDialog()':'versionDraftDialog()';
 return `<div class="info-name">${esc(a.name)}</div>
 <div class="version-actions"><button class="outline" onclick="${create}">${icon('upload')}${pilot?'保存 PNG 草稿':'新增版本'}</button>
 ${records.length>1?`<button class="primary" onclick="startComparison()">${S.compare?'退出对比':'与当前版对比'}</button>`:''}</div>
 <div class="version-context">${S.compare?`对比 ${esc(S.version)} ↔ ${esc(right)}`:`正在查看 ${esc(viewed)}`}</div>
 ${records.map(([id,status,date,note])=>{
  const chosen=S.compare?[S.version,right].includes(id):id===viewed;
  return `<div class="detail-version ${chosen?'active':''}" role="button" tabindex="0" aria-label="查看${esc(id)}版本" data-version="${esc(id)}" onclick="chooseVersion(this.dataset.version)" onkeydown="if(event.key==='Enter')chooseVersion(this.dataset.version)">
   <div class="row"><div class="version-thumb">${versionArtwork(a,S.selected[0],id)}</div><div><strong>${esc(id)}</strong><div class="tiny muted">${esc(status)}</div></div>
   <span class="spacer"></span>${S.compare&&chosen?`<span class="badge">${id===right?'右侧':'左侧'}</span>`:''}</div>
   <p>${esc(note)}</p><div class="tiny muted">${esc(a.author)} · ${esc(date)}</div>
   ${!pilot&&!S.compare&&chosen&&id!==a.version?`<button class="small-link" onclick="event.stopPropagation();restoreDraftDialog()">基于 ${esc(id)} 恢复新候选</button>`:''}</div>`;
 }).join('')}`;
}


function commentCount(asset=active(),version=currentVersion()){
 const key=assetVersionKey(asset,version);
 return (seededComments(asset,version)?2:0)+(S.annotationSets?.[key]?.length||0)+(S.reviewNotes?.[key]?.length||0);
}
