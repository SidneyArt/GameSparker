const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.GAMESPARKER_PLAYWRIGHT||'playwright');

async function pixel(page,png,x,y){
 return page.evaluate(async({imageUrl,x,y})=>{
  const image=new Image();
  image.src=imageUrl;
  await image.decode();
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(image,Math.floor(image.width*x),Math.floor(image.height*y),1,1,0,0,1,1);
  return [...ctx.getImageData(0,0,1,1).data];
 },{imageUrl:'data:image/png;base64,'+png.toString('base64'),x,y});
}

async function main(){
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1600,height:960}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(path.resolve(__dirname,'GameSparker-ui.html')).href);
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const data=await page.evaluate(()=>{
   const canvas=document.createElement('canvas');
   canvas.width=24;canvas.height=8;
   const ctx=canvas.getContext('2d');
   ctx.fillStyle='rgb(192,96,32)';ctx.fillRect(0,0,8,8);
   ctx.fillStyle='rgba(192,96,32,.5)';ctx.fillRect(8,0,8,8);
   return canvas.toDataURL('image/png').split(',')[1];
  });
  await click('导入素材');
  await page.locator('#local-image-file').setInputFiles({
   name:'rgba_channel_test.png',mimeType:'image/png',buffer:Buffer.from(data,'base64'),
  });
  await click('导入 1 项');
  await page.locator('.asset[data-id^="IMG-"]').dblclick();
  const art=page.locator('#preview-art');
  const image=art.locator('image');
  const rgba=page.getByRole('button',{name:'恢复 RGBA 原图',exact:true});
  assert.equal(await rgba.getAttribute('aria-pressed'),'true');
  assert.equal(await image.getAttribute('filter'),null);
  const full=await art.screenshot();
  assert.deepEqual(await pixel(page,full,1/6,.5),[192,96,32,255]);

  for(const [label,value] of [['红色通道 R',192],['绿色通道 G',96],['蓝色通道 B',32]]){
   await click(label);
   assert.deepEqual(await pixel(page,await art.screenshot(),1/6,.5),[value,value,value,255]);
  }
  await click('透明度通道 Alpha');
  const alpha=await art.screenshot();
  assert.deepEqual(await pixel(page,alpha,1/6,.5),[255,255,255,255]);
  const half=await pixel(page,alpha,.5,.5);
  assert([127,128].includes(half[0])&&half[0]===half[1]&&half[0]===half[2]&&half[3]===255);
  assert.deepEqual(await pixel(page,alpha,5/6,.5),[0,0,0,255]);

  await click('红色通道 R');
  await page.getByRole('button',{name:'蓝色通道 B',exact:true}).click({modifiers:['Shift']});
  assert.deepEqual(await pixel(page,await art.screenshot(),1/6,.5),[192,0,32,255]);
  await click('棋盘背景');
  assert.equal(await page.getByRole('button',{name:'红色通道 R',exact:true}).getAttribute('aria-pressed'),'true');
  await click('放大');
  assert.equal(await page.locator('#zoom-label').innerText(),'110%');
  await click('恢复 RGBA 原图');
  assert.equal(await image.getAttribute('filter'),null);
  assert.equal(await page.locator('#zoom-label').innerText(),'110%');

  await click('透明度通道 Alpha');
  await click('返回资产库');
  await page.locator('.asset[data-id="AST-0241"]').dblclick();
  assert.equal(await page.getByRole('group',{name:'图像通道',exact:true}).count(),0);
  await click('返回资产库');
  await page.locator('.asset[data-id^="IMG-"]').dblclick();
  assert.equal(await page.getByRole('button',{name:'透明度通道 Alpha',exact:true}).getAttribute('aria-pressed'),'true');
  assert.deepEqual(errors,[]);
  console.log('Verified source pixels, channel combinations, transparency, zoom, and per-version preview state');
 }finally{
  await browser.close();
 }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
