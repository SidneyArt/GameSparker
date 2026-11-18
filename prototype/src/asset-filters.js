const assetFilterItems=[
 ['color','颜色'],['tags','标签'],['size','尺寸'],['comment','批注'],['link','来源链接','链接'],
 ['date','更新时间','日期'],['type','类型'],['format','格式'],['status','状态']
];
const sizeFields=[['minWidth','最小宽度'],['maxWidth','最大宽度'],['minHeight','最小高度'],['maxHeight','最大高度']];
const datePresets=new Map([['今天',1],['昨天',0],['最近七天',7],['最近一个月',30],['最近 90 天',90],['最近一年',365]]);
const largeAssetSize='长边 ≥ 2048';
const defaultAssetFilters=()=>({...Object.fromEntries(assetFilterItems.map(([key])=>[key,''])),tags:[],logic:'all',exclude:[],rating:0});

function assetFilterLabel(key,value){
 if(typeof value!=='object')return value;
 if(key==='date')return [value.start||'不限',value.end||'不限'].join(' 至 ');
 const range=(name,min,max)=>min===null&&max===null?'':name+' '+(min===max?min:(min??'不限')+'–'+(max??'不限'))+' px';
 return [range('宽',value.minWidth,value.maxWidth),range('高',value.minHeight,value.maxHeight)].filter(Boolean).join(' · ');
}

function conditions(){
 const filters=S.filters,items=[];
 if(filters.tags.length)items.push(['tags','标签'+(filters.logic==='all'?'全部':'任一'),filters.tags.join('、')]);
 if(filters.exclude.length)items.push(['exclude','排除标签',filters.exclude.join('、')]);
 for(const [key,label] of assetFilterItems){
  if(key!=='tags'&&filters[key])items.push([key,label,assetFilterLabel(key,filters[key])]);
 }
 if(S.query.trim())items.push(['query','搜索',S.query.trim()]);
 if(!items.length)return '';
 return `<div class="conditions">${items.map(([key,label,value])=>`<span class="condition">${key==='color'?assetFilterSwatch(value):''}${label}：${esc(value)}<button aria-label="清除${key}" title="清除${label}" onclick="clearFilter('${key}')">×</button></span>`).join('')}<button class="clear" onclick="clearFilters()">清空筛选</button></div>`;
}

function filterbar(){
 return `<div class="filterbar" role="group" aria-label="资源筛选">${assetFilterItems.map(([key,label,text=label])=>{
  const value=S.filters[key];
  const applied=key==='tags'?value.length||S.filters.exclude.length:value;
  const color=key==='color'?(assetFilterSwatch(value)||icon('color')):'';
  return `<button id="asset-filter-${key}" type="button" aria-label="按${label}筛选" aria-expanded="false" class="${applied?'active':''}" onclick="openFilter('${key}',this)">${color}<span>${text}</span>${icon('down')}</button>`;
 }).join('')}</div>`;
}

function openFilter(key,anchor){
 if(!anchor)return;
 const alreadyOpen=S.pop?.mode==='filter'&&S.pop.anchor===anchor;
 closePop();
 if(alreadyOpen)return;
 S.pop={mode:'filter',key,anchor};
 anchor.setAttribute('aria-expanded','true');
 if(key==='tags'){
  Object.assign(S.pop,{draft:[...S.filters.tags],exclude:[...S.filters.exclude],logic:S.filters.logic});
  drawTagsPop();
  document.querySelector('#pop input[type="search"]')?.focus({preventScroll:true});
  return;
 }
 const label=assetFilterItems.find(([name])=>name===key)?.[1]||'评分';
 const options={
  type:typeNames,status:['草稿','制作中','待评审','待修改','已通过','已发布'],
  format:[...new Set(assets.map(a=>a.format))],
  rating:[[3,'3 星及以上'],[4,'4 星及以上'],[5,'5 星']],
  size:[largeAssetSize],comment:['有批注','有未解决批注','无批注'],
  link:['有链接','无链接'],date:[...datePresets.keys()]
 }[key]||[];
 const selected=S.filters[key]||'';
 const unlimited=['type','status','format'].includes(key)?'全部':'不限';
 const choices=[['',unlimited],...options.map(option=>Array.isArray(option)?option:[option,option])].map(([value,text])=>
  `<button type="button" class="option ${selected===value?'active':''}" aria-pressed="${selected===value}" data-value="${esc(value)}" onclick="applyAssetFilterChoice('${key}',this.dataset.value)">${esc(text)}</button>`).join('');
 const form=key==='color'?assetColorForm():key==='size'||key==='date'?assetRangeForm(key):'';
 mountPop(anchor,`<div class="popover-head"><strong>按${label}筛选</strong><button class="icon-only" aria-label="关闭筛选" onclick="closePop()">×</button></div><div class="${key==='date'?'asset-date-presets':''}">${choices}</div>${form}`,key==='size'?350:320);
 const panel=document.querySelector('#pop .popover');
 (panel.querySelector('.option.active')||panel.querySelector('.option'))?.focus({preventScroll:true});
}

function applyAssetFilterChoice(key,value){
 setFilter(key,key==='rating'?Number(value):value);
}

function assetRangeForm(key){
 const selection=S.filters[key];
 const inputs=key==='size'
  ?sizeFields.map(([name,label])=>`<label>${label}<input name="${name}" type="number" min="1" max="1000000" step="1" placeholder="不限" value="${selection?.[name]??''}"></label>`).join('')
  :[['start','起始日期'],['end','结束日期']].map(([name,label])=>`<label>${label}<input name="${name}" type="date" value="${selection?.[name]??''}"></label>`).join('');
 return `<form class="asset-filter-form" onsubmit="event.preventDefault();applyAssetRangeFilter('${key}',this)">
  <strong>${key==='size'?'自定义像素尺寸':'自定义日期范围'}</strong><div class="asset-filter-fields">${inputs}</div>
  <p class="asset-filter-error" role="alert"></p><button class="primary" type="submit">${key==='size'?'应用尺寸':'应用日期'}</button>
 </form>`;
}

function applyAssetRangeFilter(key,form){
 const values=new FormData(form),error=form.querySelector('[role="alert"]');
 if(key==='size'){
  const range=Object.fromEntries(sizeFields.map(([field])=>[field,values.get(field)===''?null:Number(values.get(field))]));
  const {minWidth,maxWidth,minHeight,maxHeight}=range;
  if((minWidth??0)>(maxWidth??Infinity)||(minHeight??0)>(maxHeight??Infinity)){
   error.textContent='最小尺寸不能超过最大尺寸。';return;
  }
  setFilter(key,Object.values(range).some(value=>value!==null)?range:'');
  return;
 }
 const start=values.get('start'),end=values.get('end');
 if(start&&end&&start>end){error.textContent='起始日期不能晚于结束日期。';return;}
 setFilter(key,start||end?{start,end}:'');
}

function assetColorHex(value){
 return typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value)?value.toLowerCase():'';
}

function assetFilterSwatch(color){
 const hex=assetColorHex(color);
 return hex?`<i class="asset-filter-swatch" aria-hidden="true" style="--swatch:${hex}"></i>`:'';
}

function assetColorForm(){
 const color=assetColorHex(S.filters.color)||'#52745a';
 return `<form class="asset-filter-form" onsubmit="event.preventDefault();setFilter('color',assetColorHex(this.elements.color.value))">
  <label class="asset-filter-color">相近主色<input name="color" type="color" value="${color}" aria-label="筛选颜色" oninput="this.nextElementSibling.value=this.value"><output>${color}</output></label>
  <button class="primary" type="submit">应用颜色</button>
 </form>`;
}

function assetPixelDimensions(asset){
 const file=assetVersionFile(asset,asset.version);
 if(file?.width>0&&file.height>0)return [file.width,file.height];
 return /^(\d+)\s*[×x]\s*(\d+)\s*(?:px)?$/i.exec(asset.dim)?.slice(1).map(Number)||null;
}

function assetSizeMatches(asset,size){
 const dimensions=assetPixelDimensions(asset);
 if(!dimensions)return false;
 const [width,height]=dimensions;
 if(size===largeAssetSize)return Math.max(width,height)>=2048;
 return width>=(size.minWidth??0)&&width<=(size.maxWidth??Infinity)&&height>=(size.minHeight??0)&&height<=(size.maxHeight??Infinity);
}

function assetNoteMatches(asset,filter){
 const prefix=asset.id+':',seeded=asset.id==='AST-0241';
 const open=filter==='有未解决批注';
 const seededMatch=seeded&&(!open||!S.resolvedVersions?.[prefix+'V4']);
 const storedMatch=[S.reviewNotes,S.annotationSets].some(store=>Object.entries(store||{})
  .some(([key,notes])=>key.startsWith(prefix)&&notes.some(note=>!open||!note.resolved)));
 return filter==='无批注'?!(seededMatch||storedMatch):seededMatch||storedMatch;
}

function assetUpdatedAt(asset,index){
 return asset.updatedAt??demoUpdatedAt(asset,index);
}

function assetCalendarDate(timestamp){
 const date=new Date(timestamp);
 return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}

function assetFilterDateRange(value){
 if(typeof value==='object')return value;
 const days=datePresets.get(value);
 const day=new Date();
 const end=assetCalendarDate(day);
 day.setDate(day.getDate()-(days?days-1:1));
 const start=assetCalendarDate(day);
 return {start,end:days?end:start};
}

function assetSourceUrl(value){
 if(!value)return '';
 try{
  const url=new URL(value);
  return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:'';
 }catch{return '';}
}

function assetSourceLinkForm(asset){
 const source=assetSourceUrl(asset.sourceUrl);
 return `<form class="asset-source-link" onsubmit="event.preventDefault();saveAssetSourceLink(this)">
  <label for="asset-source-url">来源链接</label>
  <input id="asset-source-url" name="source" type="url" value="${esc(source)}" placeholder="https://…" maxlength="2048" oninput="this.form.querySelector('[role=alert]').textContent=''">
  <p class="asset-filter-error" role="alert"></p>
  <div><button class="outline" type="submit">保存来源链接</button>${source?`<a href="${esc(source)}" target="_blank" rel="noopener noreferrer">打开链接</a>`:''}</div>
 </form>`;
}

function saveAssetSourceLink(form){
 const input=form.elements.source,value=input.value.trim();
 const source=assetSourceUrl(value);
 if(value&&!source){
  form.querySelector('[role="alert"]').textContent='请输入有效的 HTTP 或 HTTPS 网址。';
  input.focus();return;
 }
 const asset=active();
 asset.sourceUrl=source;
 shell();
 const sourceSection=document.querySelector('.asset-source-link')?.closest('details');
 if(sourceSection&&active()===asset){
  sourceSection.open=true;
  sourceSection.querySelector('input').focus({preventScroll:true});
 }
 toast(source?'已保存来源链接':'已移除来源链接');
}

function assetFilterMatcher(filters,ignoreColor=false){
 const color=ignoreColor?'':assetColorHex(filters.color),target=color&&assetRgb(color);
 const range=filters.date&&assetFilterDateRange(filters.date);
 return (asset,index)=>{
  if(filters.size&&!assetSizeMatches(asset,filters.size))return false;
  if(filters.comment&&!assetNoteMatches(asset,filters.comment))return false;
  if(filters.link&&Boolean(assetSourceUrl(asset.sourceUrl))!==(filters.link==='有链接'))return false;
  if(range){
   const day=assetCalendarDate(assetUpdatedAt(asset,index));
   if((range.start&&day<range.start)||(range.end&&day>range.end))return false;
  }
  if(target)return assetColorPalette(asset).some(color=>colorDistanceSquared(color,target)<=72**2);
  return ignoreColor||!filters.color||(asset.colors||[asset.color]).includes(filters.color);
 };
}

const assetImagePalettes=new WeakMap();
let assetPaletteScan;

function assetRgb(hex){
 return [1,3,5].map(offset=>parseInt(hex.slice(offset,offset+2),16));
}

function colorDistanceSquared([r,g,b],[red,green,blue]){
 return (r-red)**2+(g-green)**2+(b-blue)**2;
}

function assetPaletteFile(asset,version=asset.version){
 const file=assetVersionFile(asset,version);
 return file&&(file.previewUrl||['PNG','JPEG','JPG','WEBP'].includes(asset.format))?file:null;
}

function assetColorPalette(asset,version=asset.version){
 const file=assetPaletteFile(asset,version);
 if(file)return assetImagePalettes.get(file)?.colors||[];
 return asset.localFile?[]:(assetPalettes[asset.kind]||assetPalettes.box).map(([hex])=>assetRgb(hex));
}

function assetPaletteButtons(colors){
 const distinct=[];
 for(const color of colors){
  if(distinct.some(existing=>colorDistanceSquared(existing,color)<15**2))continue;
  distinct.push(color);
  if(distinct.length===5)break;
 }
 const selected=assetColorHex(S.filters.color);
 return distinct.map(rgb=>{
  const hex='#'+rgb.map(value=>Math.round(value).toString(16).padStart(2,'0')).join('');
  return `<button type="button" aria-label="按主色 ${hex} 筛选" aria-pressed="${selected===hex}" title="筛选相近主色 ${hex}" style="--swatch:${hex}" onclick="setFilter('color','${hex}')"></button>`;
 }).join('');
}

function assetColorStrip(asset,version){
 const file=assetPaletteFile(asset,version);
 const pending=file&&!assetImagePalettes.get(file)?.colors;
 const buttons=assetPaletteButtons(assetColorPalette(asset,version));
 if(!pending&&!buttons)return '';
 return `<div class="asset-palette" role="group" aria-label="素材主色"${pending?' aria-busy="true"':''}>
  <span class="muted">主色</span><div class="asset-palette-colors">${pending?'<span class="muted">分析中…</span>':buttons}</div>
 </div>`;
}

function bindAssetColorStrip(){
 const strip=document.querySelector('.asset-palette[aria-busy="true"]');
 if(!strip||!uiPanels.details)return;
 const file=assetPaletteFile(active(),currentVersion());
 if(!file)return;
 loadAssetImagePalette(file).then(colors=>{
  if(!strip.isConnected)return;
  if(!colors.length){strip.remove();return;}
  strip.querySelector('.asset-palette-colors').innerHTML=assetPaletteButtons(colors);
  strip.removeAttribute('aria-busy');
 });
}

function loadAssetImagePalette(file){
 const cached=assetImagePalettes.get(file);
 if(cached)return cached.promise;
 const entry={};
 entry.promise=readAssetImagePalette(file).then(colors=>entry.colors=colors);
 assetImagePalettes.set(file,entry);
 return entry.promise;
}

async function readAssetImagePalette(file){
 try{
  const image=new Image();
  const source=file.previewUrl||file.url;
  image.src=Object.hasOwn(embeddedTextureSources,source)?embeddedTextureSources[source]:source;
  await image.decode();
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,48/Math.max(image.naturalWidth,image.naturalHeight));
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const context=canvas.getContext('2d');
  context.imageSmoothingEnabled=false;
  context.drawImage(image,0,0,canvas.width,canvas.height);
  const pixels=context.getImageData(0,0,canvas.width,canvas.height).data,buckets=new Map();
  let opaque=0;
  for(let i=0;i<pixels.length;i+=4){
   if(pixels[i+3]<128)continue;
   const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
   const key=(r>>5)*64+(g>>5)*8+(b>>5),bucket=buckets.get(key)||[0,0,0,0];
   bucket[0]+=r;bucket[1]+=g;bucket[2]+=b;bucket[3]++;
   buckets.set(key,bucket);opaque++;
  }
  return [...buckets.values()].filter(([, , ,count])=>count>=opaque*.025)
   .sort((a,b)=>b[3]-a[3]).slice(0,12).map(([r,g,b,count])=>[r/count,g/count,b/count]);
 }catch{return [];}
}

function updateAssetColorScan(){
 if(!assetColorHex(S.filters.color))return false;
 const files=new Set(results({ignoreColor:true}).map(({a})=>assetPaletteFile(a)).filter(file=>file&&!assetImagePalettes.get(file)?.colors));
 if(assetPaletteScan?.library===assets){
  assetPaletteScan.queue=new Set([...files].filter(file=>!assetPaletteScan.running.has(file)));
 }else if(files.size){
  assetPaletteScan={library:assets,queue:files,running:new Set()};
  runAssetPaletteScan(assetPaletteScan);
 }
 return files.size>0;
}

async function runAssetPaletteScan(scan){
 const current=()=>assetPaletteScan===scan&&assets===scan.library&&S.view==='library'&&!S.preview&&S.directoryMode!=='linked'&&assetColorHex(S.filters.color);
 const worker=async()=>{
  while(current()&&scan.queue.size){
   const file=scan.queue.values().next().value;
   scan.queue.delete(file);
   scan.running.add(file);
   await loadAssetImagePalette(file);
   scan.running.delete(file);
  }
 };
 await Promise.all(Array.from({length:6},worker));
 if(assetPaletteScan!==scan)return;
 const refresh=current();
 assetPaletteScan=null;
 if(refresh){
  const progress=document.querySelector('.asset-filter-progress');
  if(!progress)return;
  const body=document.getElementById('library-scroll'),scroll=body.scrollTop;
  body.innerHTML=resourceContent();
  body.scrollTop=scroll;
  document.getElementById('result-count').textContent=libraryResultLabel(results().length);
  progress.remove();
 }
}
