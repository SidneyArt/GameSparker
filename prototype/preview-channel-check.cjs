const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.GAMESPARKER_PLAYWRIGHT||'playwright');

// A 24 × 8 PNG with opaque, translucent, and fully transparent bands.
// The transparent band's stored RGB is different in the top and bottom halves.
const fixture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAICAYAAADjoT9jAAAAKUlEQVR4nGM4kKDwnwBuwIfX2t5mwIcZRi2guQXqlxsZ8OFRCxoIWQAAkItn0OgceqAAAAAASUVORK5CYII=','base64');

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
  await click('导入素材');
  await page.locator('#local-image-file').setInputFiles({
   name:'rgba_channel_test.png',mimeType:'image/png',buffer:fixture,
  });
  await click('导入 1 项');
  await page.locator('.asset[data-id^="IMG-"]').dblclick();
  const art=page.locator('#preview-art');
  const image=art.locator('image');
  const channels=art.locator('.preview-channel-canvas');
  const rendered=async()=>{
   await channels.waitFor({state:'visible'});
   return art.screenshot();
  };
  const stage=page.locator('#preview-stage');
  const background=page.getByRole('combobox',{name:'预览背景'});
  const custom=page.getByLabel('自定义背景颜色',{exact:true});
  const rgba=page.getByRole('button',{name:'恢复 RGBA 原图',exact:true});
  assert.equal(await rgba.getAttribute('aria-pressed'),'true');
  assert.equal(await image.getAttribute('filter'),null);
  const full=await art.screenshot();
  assert.deepEqual(await pixel(page,full,1/6,.5),[192,96,32,255]);

  for(const [label,value,hiddenTop,hiddenBottom,color] of [
   ['红色通道 R',192,173,39,'rgb(242, 150, 152)'],
   ['绿色通道 G',96,61,211,'rgb(141, 211, 165)'],
   ['蓝色通道 B',32,219,129,'rgb(145, 186, 255)'],
  ]){
   await click(label);
   const png=await rendered();
   assert.deepEqual(await pixel(page,png,1/6,.5),[value,value,value,255]);
   assert.deepEqual(await pixel(page,png,5/6,.25),[hiddenTop,hiddenTop,hiddenTop,255]);
   assert.deepEqual(await pixel(page,png,5/6,.75),[hiddenBottom,hiddenBottom,hiddenBottom,255]);
   const button=page.getByRole('button',{name:label,exact:true});
   assert.equal(await button.evaluate(node=>getComputedStyle(node).color),color);
  }
  await click('透明度通道 Alpha');
  const alpha=await rendered();
  assert.deepEqual(await pixel(page,alpha,1/6,.5),[255,255,255,255]);
  assert.deepEqual(await pixel(page,alpha,.5,.5),[128,128,128,255]);
  assert.deepEqual(await pixel(page,alpha,5/6,.5),[0,0,0,255]);

  await click('红色通道 R');
  await page.getByRole('button',{name:'蓝色通道 B',exact:true}).click({modifiers:['Shift']});
  assert.deepEqual(await pixel(page,await rendered(),5/6,.25),[173,0,219,255]);
  assert.equal(await page.getByRole('button',{name:'红色通道 R',exact:true}).getAttribute('aria-pressed'),'true');
  await click('放大');
  assert.equal(await page.locator('#zoom-label').innerText(),'110%');
  for(const [mode,color] of [['dark','rgb(30, 32, 35)'],['gray','rgb(119, 119, 119)'],['white','rgb(255, 255, 255)']]){
   await background.selectOption(mode);
   assert.equal(await stage.evaluate(node=>getComputedStyle(node).backgroundColor),color);
   assert.equal(await custom.isVisible(),false);
  }
  await background.selectOption('checker');
  assert.equal(await stage.evaluate(node=>node.classList.contains('checker')),true);
  await background.selectOption('custom');
  await custom.fill('#a43061');
  assert.equal(await stage.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(164, 48, 97)');
  assert.deepEqual(await pixel(page,await rendered(),5/6,.25),[173,0,219,255]);
  await click('恢复 RGBA 原图');
  assert.equal(await image.getAttribute('filter'),null);
  assert.equal(await channels.isVisible(),false);
  assert.deepEqual(await pixel(page,await art.screenshot(),5/6,.25),[164,48,97,255]);
  assert.equal(await page.locator('#zoom-label').innerText(),'110%');

  await click('透明度通道 Alpha');
  await click('返回资产库');
  await page.locator('.asset[data-id="AST-0241"]').dblclick();
  assert.equal(await page.getByRole('group',{name:'图像通道',exact:true}).count(),0);
  await click('返回资产库');
  await page.locator('.asset[data-id^="IMG-"]').dblclick();
  assert.equal(await page.getByRole('button',{name:'透明度通道 Alpha',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(await background.inputValue(),'custom');
  assert.equal(await custom.inputValue(),'#a43061');
  assert.deepEqual(errors,[]);
  console.log('Verified hidden RGB, channel colors, alpha, all backgrounds, zoom, and preview state');
 }finally{
  await browser.close();
 }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
