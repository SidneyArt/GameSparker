const agentAssetDragType='application/x-gamesparker-asset-refs';

function dragAgentAsset(event,index){
 const selected=S.selected.includes(index)?S.selected:[index];
 event.dataTransfer.effectAllowed='copy';
 event.dataTransfer.setData(agentAssetDragType,JSON.stringify({
  library:currentAssetLibrary().id,edition:instanceId(),
  refs:selected.filter(i=>assets[i]).map(i=>agentAssetRef(i))
 }));
 event.dataTransfer.setData('text/plain',assets[index].id);
}

function agentAttachContexts(refs){
 if(!refs.length)return false;
 showAgentPanel();
 const state=agentState();
 state.historyOpen=false;
 if(agentSession().archived)agentNewSession();
 const chat=agentSession();
 for(const ref of refs){
  const duplicate=chat.contexts.some(current=>(current.id===ref.id&&current.version===ref.version&&current.versionKey===ref.versionKey)||
   (ref.file&&ref.file===current.file));
  if(!duplicate)chat.contexts.push(ref);
 }
 chat.error=chat.contexts.length>6?'每次最多引用 6 项，已添加前 6 项。':'';
 chat.contexts=chat.contexts.slice(0,6);
 shell();
 return true;
}

function agentDropTarget(event){
 if(document.querySelector('#modal .dialog'))return null;
 if(!Array.from(event.dataTransfer?.types||[]).some(type=>type==='Files'||type===agentAssetDragType))return null;
 return event.target.closest('#agent-panel, #agent-rail-toggle');
}

for(const type of ['dragover','dragleave','drop','dragend'])document.addEventListener(type,event=>{
 if(type==='dragend'){
  document.querySelector('.agent-drop-over')?.classList.remove('agent-drop-over');
  return;
 }
 const target=agentDropTarget(event);
 if(!target)return;
 if(type==='dragover'){
  event.preventDefault();
  event.dataTransfer.dropEffect='copy';
  target.classList.add('agent-drop-over');
  return;
 }
 if(type==='dragleave'){
  if(!(event.relatedTarget instanceof Node)||!target.contains(event.relatedTarget))target.classList.remove('agent-drop-over');
  return;
 }
 event.preventDefault();
 target.classList.remove('agent-drop-over');
 const files=Array.from(event.dataTransfer.files);
 if(files.length){
  agentAttachContexts(files.map(file=>({id:'file-'+prototypeUuid(),name:file.name,version:'',file})));
  return;
 }
 try{
  const payload=JSON.parse(event.dataTransfer.getData(agentAssetDragType));
  if(payload.library!==currentAssetLibrary().id||payload.edition!==instanceId())return;
  agentAttachContexts(payload.refs.flatMap(ref=>{
   const asset=agentContextAsset(ref);
   return asset?[agentAssetRef(assets.indexOf(asset),ref.version)]:[];
  }));
 }catch{toast('这次拖入没有可引用的资源。');}
});

function agentRasterFile(file){
 return /^(image\/(png|jpeg|webp|gif|bmp|avif))$/i.test(file.type)||
  /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name);
}

async function describeAgentFile(file){
 const bytes=new Uint8Array(await file.slice(0,4096).arrayBuffer());
 const text=new TextDecoder().decode(bytes);
 const readable=/^text\//i.test(file.type)||/\.(md|txt|json|csv|yaml|yml|ini|gd|js|ts|xml|svg|css|glsl)$/i.test(file.name)||
  (!file.type&&bytes.length>0&&!/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text));
 return {
  name:file.name,detail:importSize(file.size)+(file.type?' · '+file.type:''),
  text:readable?text.slice(0,1500):'',
  binary:!readable&&bytes.length?[...bytes.slice(0,16)].map(byte=>byte.toString(16).padStart(2,'0')).join(' '):'',
 };
}

function agentImageSource(asset,ref){
 const file=assetVersionFile(asset,ref.version);
 if(file){
  const url=file.previewUrl||file.url;
  return {url:embeddedTextureSources[url]||url,sample:!!file.previewUrl};
 }
 const template=document.createElement('template');
 template.innerHTML=versionArtwork(asset,0,ref.version);
 const svg=template.content.firstElementChild;
 if(svg?.localName!=='svg')throw Error('这个资源没有可处理的图像。');
 svg.setAttribute('width','512');
 svg.setAttribute('height','512');
 return {blob:new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'}),sample:true};
}

async function describeAgentReference(ref,asset){
 if(ref.file)return describeAgentFile(ref.file);
 if(!asset)return {name:ref.name,detail:'资源已不可用'};
 const file=assetVersionFile(asset,ref.version);
 const brief={name:ref.name+' · '+ref.version,detail:[asset.format,asset.dim,file?importSize(file.size):asset.size].filter(Boolean).join(' · '),text:asset.description};
 if(file){
  try{
   const response=await fetch(embeddedTextureSources[file.url]||file.url);
   if(response.ok){
    const reader=response.body.getReader();
    const {value}=await reader.read();
    void reader.cancel().catch(()=>{});
    const {text,binary}=await describeAgentFile(new File(value?[value]:[],file.name,{type:response.headers.get('content-type')||''}));
    return {...brief,text:text||brief.text,binary};
   }
  }catch{/* Standalone catalogs can still show the metadata. */}
 }
 return brief;
}

function agentTargetSize(prompt){
 const size=prompt.match(/(\d+)\s*[×xX＊*]\s*(\d+)/);
 if(!size)return /头像/.test(prompt)?[256,256]:null;
 const dimensions=size.slice(1).map(Number);
 if(dimensions.some(value=>value<1||value>2048))throw Error('当前尺寸处理支持 1 至 2,048 px。');
 return dimensions;
}

async function agentProcessImage(source,dimensions,transparentBorder){
 const localUrl=source.blob?URL.createObjectURL(source.blob):null;
 try{
  const image=new Image();
  image.src=localUrl||source.url;
  try{await image.decode();}catch{throw Error('无法读取这张图片，请检查文件格式或重新拖入。');}
  const original=[image.naturalWidth,image.naturalHeight];
  const [width,height]=dimensions||original;
  if(Math.max(width,height)>2048)throw Error('请指定 2,048 px 以内的输出尺寸。');
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const padding=transparentBorder?Math.floor(Math.min(width,height)*.035):0;
  const scale=Math.min((width-2*padding)/original[0],(height-2*padding)/original[1]);
  const fitWidth=original[0]*scale,fitHeight=original[1]*scale;
  canvas.getContext('2d').drawImage(image,(width-fitWidth)/2,(height-fitHeight)/2,fitWidth,fitHeight);
  const url=canvas.toDataURL('image/png');
  const blob=await (await fetch(url)).blob();
  const output=await createImageBitmap(blob);
  const passed=blob.type==='image/png'&&output.width===width&&output.height===height;
  output.close();
  if(!passed)throw Error('输出文件未通过 PNG 尺寸检查。');
  return {file:blob,url,original,width,height,sample:!!source.sample};
 }finally{if(localUrl)URL.revokeObjectURL(localUrl);}
}
