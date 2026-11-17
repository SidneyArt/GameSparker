let textureReadbackContext=null;
let lastPreviewTexture=null;

function previewTexture(source){
 if(lastPreviewTexture?.source===source)return lastPreviewTexture.promise;
 const entry={source,promise:readPreviewTexture(source)};
 lastPreviewTexture=entry;
 entry.promise.catch(()=>{if(lastPreviewTexture===entry)lastPreviewTexture=null;});
 return entry.promise;
}

async function readPreviewTexture(source){
 if(!textureReadbackContext||textureReadbackContext.isContextLost()){
  textureReadbackContext=document.createElement('canvas').getContext('webgl');
 }
 const gl=textureReadbackContext;
 if(!gl)throw Error('浏览器无法读取原始图像通道。');
 const bundled=Object.hasOwn(embeddedTextureSources,source)?embeddedTextureSources[source]:null;
 const response=await fetch(bundled||source);
 if(!response.ok)throw Error('图像源文件读取失败。');
 const bitmap=await createImageBitmap(await response.blob(),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
 let texture,framebuffer;
 try{
  const {width,height}=bitmap,maxDimension=gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if(width>maxDimension||height>maxDimension||width*height>32*1024*1024)throw Error('图像超出原始通道预览尺寸。');
  texture=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  // Read the unassociated color samples before compositing the image onto the preview.
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,bitmap);
  framebuffer=gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('原始通道读取失败。');
  const pixels=new Uint8Array(width*height*4);
  gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
  if(gl.getError()!==gl.NO_ERROR)throw Error('原始通道读取失败。');
  return {width,height,pixels};
 }finally{
  if(framebuffer)gl.deleteFramebuffer(framebuffer);
  if(texture)gl.deleteTexture(texture);
  bitmap.close();
 }
}

function drawPreviewChannels(canvas,texture,mask){
 const {width,height,pixels}=texture;
 if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
 const ctx=canvas.getContext('2d');
 const output=ctx.createImageData(width,height);
 const data=output.data,solo=[1,2,4,8].indexOf(mask);
 for(let i=0;i<pixels.length;i+=4){
  if(solo>=0){
   data[i]=data[i+1]=data[i+2]=pixels[i+solo];
   data[i+3]=255;
  }else{
   data[i]=mask&1?pixels[i]:0;
   data[i+1]=mask&2?pixels[i+1]:0;
   data[i+2]=mask&4?pixels[i+2]:0;
   data[i+3]=mask&8?pixels[i+3]:255;
  }
 }
 ctx.putImageData(output,0,0);
}
