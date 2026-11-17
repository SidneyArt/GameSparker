const previewChannels=[
 {mask:15,label:'RGBA',name:'恢复 RGBA 原图'},
 {mask:1,label:'R',name:'红色通道 R'},
 {mask:2,label:'G',name:'绿色通道 G'},
 {mask:4,label:'B',name:'蓝色通道 B'},
 {mask:8,label:'A',name:'透明度通道 Alpha'},
];

function canPreviewChannels(asset){
 const file=asset.localFile;
 return Boolean(file&&(file.previewUrl||['PNG','JPEG','WEBP'].includes(asset.format)));
}

function currentPreviewChannels(){
 return S.previewChannelMasks?.[versionKey()]??15;
}

function previewChannelMatrix(mask){
 const channel=[1,2,4,8].indexOf(mask);
 if(channel>=0){
  const value=[0,0,0,0,0];
  value[channel]=1;
  return [...value,...value,...value,0,0,0,0,1].join(' ');
 }
 return [
  mask&1?1:0,0,0,0,0,
  0,mask&2?1:0,0,0,0,
  0,0,mask&4?1:0,0,0,
  0,0,0,mask&8?1:0,mask&8?0:1,
 ].join(' ');
}

function channelPreviewControls(asset){
 const mask=currentPreviewChannels();
 const proxy=asset.format==='ASEPRITE'?'（关联 PNG 预览）':'';
 return `<div class="preview-channel-tools" role="group" aria-label="图像通道${proxy}">
  ${previewChannels.map(option=>{
   const pressed=option.mask===15?mask===15:mask!==15&&Boolean(mask&option.mask);
   const hint=option.mask===15?option.name:option.name+' · 单击单看，按住 Shift 单击组合';
   return `<button type="button" data-channel-mask="${option.mask}" aria-label="${option.name}" aria-pressed="${pressed}"
    title="${hint}${proxy}" onclick="setPreviewChannels(${option.mask},event.shiftKey)">${option.label}</button>`;
  }).join('')}
 </div>`;
}

function setPreviewChannels(channel,combine=false){
 const controls=document.querySelector('.preview-channel-tools');
 const matrix=document.getElementById('preview-channel-matrix');
 if(!controls||!matrix)return;
 const mask=combine&&channel!==15?(currentPreviewChannels()^channel)||15:channel;
 S.previewChannelMasks??={};
 if(mask===15)delete S.previewChannelMasks[versionKey()];
 else S.previewChannelMasks[versionKey()]=mask;
 matrix.setAttribute('values',previewChannelMatrix(mask));
 const image=document.querySelector('#preview-art .imported-artwork > image');
 if(mask===15)image.removeAttribute('filter');
 else image.setAttribute('filter','url(#preview-channel-filter)');
 for(const button of controls.querySelectorAll('[data-channel-mask]')){
  const bit=Number(button.dataset.channelMask);
  button.setAttribute('aria-pressed',String(bit===15?mask===15:mask!==15&&Boolean(mask&bit)));
 }
}
