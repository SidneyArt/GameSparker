async function checkWorkspace(){
 const {chromium}=require(process.env.GAMESPARKER_PLAYWRIGHT||'playwright'),fs=require('fs'),path=require('path'),{pathToFileURL}=require('url');
 const source=path.resolve(__dirname,'GameSparker-ui.html'),output=path.resolve(__dirname,'.qa/workspace-v07-integration-qa.json');
 fs.mkdirSync(path.resolve(__dirname,'.qa'),{recursive:true});
 const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1440,height:940}});
 page.setDefaultTimeout(4000);const errors=[],network=[],results=[],layouts=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:|^wss?:/.test(r.url()))network.push(r.url())});
 const assert=(yes,message)=>{if(!yes)throw Error(message)};
 async function test(name,fn){try{await fn();results.push({name,status:'passed'})}catch(e){results.push({name,status:'failed',error:e.message});await page.screenshot({path:path.resolve(__dirname,'.qa/workspace-v07-failure-'+results.length+'.png')});}}
 async function click(name){await page.getByRole('button',{name,exact:true}).click();}
 async function clean(width){await page.setViewportSize({width,height:width<700?840:940});await page.goto(pathToFileURL(source).href);}
 async function inViewport(locator){const b=await locator.boundingBox(),v=page.viewportSize();return !!b&&b.x>=-1&&b.y>=-1&&b.x+b.width<=v.width+1&&b.y+b.height<=v.height+1;}
 try{
 for(const width of [1440,1280,980,560]){
 await clean(width);
 await test(width+' layout and primary entries',async()=>{
  assert(await page.locator('.rail').count()===0,'Old rail still exists');
  assert(await page.getByRole('button',{name:'资产',exact:true}).isVisible(),'Asset tab missing');
  assert(await page.getByRole('button',{name:'团队评审',exact:true}).isVisible(),'Review tab missing');
  const layout=await page.evaluate(()=>({width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,agent:getComputedStyle(document.querySelector('.agent-panel')).display,workspace:document.querySelector('.studio-workspace').getBoundingClientRect().width}));
  layouts.push(layout);assert(!layout.overflow,'Document horizontally overflows');assert((width>1100)===(layout.agent!=='none'),'Agent breakpoint mismatch');
 });
 await test(width+' Agent draft survives switching and collapse',async()=>{
  if(width<=1100)await click('切换 Agent 面板');
  await page.getByLabel('Agent 需求',{exact:true}).fill('保持森林角色轮廓 · '+width);
  await click('收起 Agent 面板');assert(!await page.locator('.agent-panel').isVisible(),'Agent still visible after collapse');
  await click('团队评审');
  if(width<1440&&await page.getByRole('button',{name:'关闭详情',exact:true}).isVisible())await click('关闭详情');
  await click('切换 Agent 面板');
  assert(await page.getByLabel('Agent 需求',{exact:true}).inputValue()==='保持森林角色轮廓 · '+width,'Agent draft lost on workspace switch');
  await click('收起 Agent 面板');await click('资产');
 });
 await test(width+' real directory and tag filter',async()=>{
  if(width<=720)await click('打开目录');
  await click('打开目录 game_project/source/ui');
  assert(await page.evaluate(()=>results().length>0&&results().every(r=>r.a.type==='UI 资源')),'Directory did not filter assets');
  await click('按标签筛选');
  assert(await inViewport(page.locator('.popover')),'Tag popover outside viewport');
  await page.locator('.popover [data-tag="界面"]').click();
  await click('应用标签筛选');
  assert(await page.evaluate(()=>results().length>0&&results().every(r=>r.a.type==='UI 资源'&&r.a.tags.includes('界面'))),'Tag filter lost directory intersection');
  if(width<=720)await click('打开目录');
  await page.locator('.navigator .nav-link').filter({hasText:'全部资源'}).first().click();
  assert(await page.evaluate(()=>S.scope==='全部资源'&&S.filters.tags.includes('界面')),'Leaving directory lost tags');
  await page.getByRole('button',{name:'清除tags',exact:true}).click();
  assert(await page.locator('.asset').count()===30,'Clearing scope/filter did not restore all');
 });
 await test(width+' Godot entry, source detail and return',async()=>{
  await click('交付菜单');assert(await inViewport(page.locator('.popover')),'Delivery menu outside viewport');await click('Godot 桥接');
  assert(await page.locator('.inspector').isVisible(),'Godot detail did not open');
  await page.locator('.inspector button').filter({hasText:'查看来源与历史版本'}).click();
  assert(await page.locator('#preview-stage').isVisible(),'Source preview missing');
  if(width<1440&&await page.getByRole('button',{name:'关闭详情',exact:true}).isVisible())await click('关闭详情');
  await click('返回 Godot 桥接');
  assert(await page.evaluate(()=>S.view==='godot'),'Did not return to Godot');
  if(width<1440&&await page.getByRole('button',{name:'关闭详情',exact:true}).isVisible())await click('关闭详情');
 });
 await test(width+' model entry and task configuration',async()=>{
  await click('运行配置');assert(await inViewport(page.locator('.popover')),'Runtime menu outside viewport');
  await page.locator('.popover').getByRole('button',{name:'模型中心',exact:true}).click();
  assert(await page.locator('.inspector').isVisible(),'Model configuration missing');
  await page.getByLabel('模型任务输入资源',{exact:true}).selectOption('1');
  await page.locator('.inspector').getByRole('button',{name:'预览任务',exact:true}).click();
  assert(await page.getByRole('dialog').isVisible(),'Model task dialog missing');
  await page.getByRole('button',{name:'关闭对话框',exact:true}).click();
  if(width<1440)await click('关闭详情');
  await click('关闭模型中心页签');assert(await page.evaluate(()=>S.view==='library'),'Close model tab did not return assets');
 });
 await test(width+' open tool tabs retain reachable controls',async()=>{
  await click('运行配置');await page.locator('.popover').getByRole('button',{name:'模型中心',exact:true}).click();
  if(width<1440)await click('关闭详情');
  await click('资产');
  for(const name of ['交付菜单','运行配置','切换详情面板'])assert(await inViewport(page.getByRole('button',{name,exact:true})),name+' pushed offscreen');
  if(width<=720){assert(await inViewport(page.getByRole('button',{name:'打开目录',exact:true})),'Directory entry offscreen');await click('打开目录');assert(await page.locator('.navigator').isVisible(),'Directory drawer missing');await click('关闭目录');}
  assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),'Page overflow after tool tabs');
 });
 await page.screenshot({path:path.resolve(__dirname,'.qa/workspace-v07-layout-'+width+'.png')});
 }
 await test('private model configuration uses same workspace',async()=>{
  await clean(1280);await page.getByLabel('版本预览').selectOption('local');
  await click('运行配置');await page.locator('.popover').getByRole('button',{name:'模型中心',exact:true}).click();
  await page.getByLabel('预留磁盘',{exact:true}).fill('100');await page.getByLabel('可用磁盘',{exact:true}).click();
  await page.getByRole('button',{name:'确认安装计划',exact:true}).click();
  assert(await page.getByRole('dialog').isVisible(),'Private plan confirmation missing');
  await page.getByRole('button',{name:'关闭对话框',exact:true}).click();await click('关闭详情');
  await click('SSH 远程安装');await page.locator('.model-table').getByRole('button',{name:'查看计划',exact:true}).first().click();assert(await page.locator('.inspector').isVisible(),'SSH plan detail missing');
  assert(await inViewport(page.locator('.inspector')),'SSH plan offscreen');
 });
 await test('no browser errors or network',async()=>{assert(errors.length===0,errors.join('; '));assert(network.length===0,network.join('; '));});
 }finally{
  await browser.close();const report={source,passed:results.filter(r=>r.status==='passed').length,failed:results.filter(r=>r.status==='failed').length,results,layouts,errors,network};fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));process.exitCode=report.failed?1:0;
 }
}
checkWorkspace().catch(e=>{console.error(e);process.exitCode=1});
