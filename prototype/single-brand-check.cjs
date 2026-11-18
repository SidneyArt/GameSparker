async function main(){
 const {chromium}=require(process.env.GAMESPARKER_PLAYWRIGHT||'playwright'),fs=require('fs'),path=require('path'),{pathToFileURL}=require('url');
 const source=path.resolve(__dirname,'GameSparker-ui.html'),out=path.resolve(__dirname,'.qa');
 fs.mkdirSync(out,{recursive:true});const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1600,height:960}});
 page.setDefaultTimeout(4500);const errors=[],network=[],checks=[],layouts=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:|^wss?:/.test(r.url()))network.push(r.url())});
 const ok=(v,m)=>{if(!v)throw Error(m);};const click=n=>page.getByRole('button',{name:n,exact:true}).click();
 const settle=()=>page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
 const visibleMarks=()=>page.locator('#app .brand-mark').evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden').length);
 const fresh=async(width=1600)=>{await page.setViewportSize({width,height:width<700?840:960});await page.goto(pathToFileURL(source).href);await settle();};
 const shot=name=>page.screenshot({path:path.join(out,'single-brand-'+name+'.png')});
 async function test(name,fn){try{await fn();checks.push({name,status:'passed'})}catch(e){checks.push({name,status:'failed',error:e.message});await shot('failure-'+checks.length);}}
 async function inViewport(locator){const b=await locator.boundingBox(),v=page.viewportSize();return !!b&&b.x>=-1&&b.y>=-1&&b.x+b.width<=v.width+1&&b.y+b.height<=v.height+1;}
 async function drag(name,dx){const b=await page.locator('#app .'+name+'-resizer').boundingBox();ok(b,'Missing '+name+' resize handle');const x=b.x+b.width/2,y=b.y+Math.min(110,b.height/2);await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y,{steps:12});await page.mouse.up();}
 try{
  await fresh();await page.evaluate(()=>localStorage.clear());await page.reload();await settle();
  await test('The session header and centered empty state have separate roles',async()=>{
   ok(await page.locator('#app>.appbar').count()===0,'Old top app bar remains');ok(await visibleMarks()===2,'Expected a fixed rail mark and an empty state mark');
   ok(await page.locator('.agent-welcome').getByText('GameSparker',{exact:true}).isVisible(),'Empty state wordmark missing');ok(await page.locator('.agent-session-heading h2').innerText()==='新会话','Session title is missing');
   const p=await page.locator('#app>.agent-panel').boundingBox(),w=await page.locator('.studio-workspace').boundingBox();ok(p.y===w.y&&w.y===(await page.locator('.project-topbar').boundingBox()).height,'Panels are not aligned below the shared bar');
   const control=page.getByRole('button',{name:'收起 Agent 面板',exact:true});ok(await control.isVisible(),'Collapse action missing');ok(await control.evaluate(button=>button.id==='agent-rail-toggle'),'Collapse action is outside the logo');
   const logo=control.locator('.brand-mark'),glyph=control.locator('.agent-rail-toggle-icon');
   await page.mouse.move(180,243);await settle();
   ok(await logo.evaluate(el=>getComputedStyle(el).opacity)==='1','Logo not shown at rest');
   await control.hover();await settle();
   ok(await glyph.evaluate(el=>getComputedStyle(el).opacity)==='1','Panel glyph missing on hover');
   const paths=await control.locator('path').evaluateAll(ns=>ns.map(n=>n.getAttribute('d')).join(' '));ok(paths&&!paths.includes('M5 5l14 14 M19 5 5 19'),'Collapse action still uses close icon');
   await shot('expanded');
  });
  await test('Collapsed rail shows one logo, history restores panel and draft, motion stays active',async()=>{
   await page.getByLabel('Agent 需求',{exact:true}).fill('保留这条需求草稿');await click('收起 Agent 面板');
   ok(await page.evaluate(()=>document.getAnimations().some(a=>a.playState==='running')),'Collapse did not animate');await settle();
   ok(await visibleMarks()===1,'Collapsed duplicate product logos');const rail=page.locator('#app>.utility-rail');ok((await rail.boundingBox()).width===52,'Collapsed rail width');
   ok(!(await rail.innerText()).includes('GameSparker'),'Collapsed rail still shows product name');await shot('collapsed');
   await click('展开 Agent 面板');await settle();await click('会话历史');await settle();ok(await page.locator('#app .agent-history').isVisible(),'History shortcut did not open history');
   ok(await visibleMarks()===1,'History should show only the rail mark');await click('返回会话');ok(await page.getByLabel('Agent 需求',{exact:true}).inputValue()==='保留这条需求草稿','Draft lost through collapse');ok(await visibleMarks()===2,'Empty session brand did not return');
  });
  await test('Import precedes all assets and the project stays visible when Agent collapses',async()=>{
   const project=page.locator('#project-switch');
   ok(await page.locator('.project-topbar #project-switch').innerText()==='Sylva / GameProject','Top header does not show the current project');
   const projectBox=await project.boundingBox(),directory=page.locator('#asset-directory');
   const upload=await directory.getByRole('button',{name:'导入素材',exact:true}).boundingBox();
   const all=await directory.getByRole('button',{name:/^全部资源/}).boundingBox();
   ok(upload&&all&&upload.y<all.y,'Import is not above all assets');
   ok(!await page.locator('.project-topbar').getByRole('button',{name:'导入素材',exact:true}).count(),'Import still appears in the shared bar');
   await project.click();
   ok((await page.locator('#pop .popover-head').innerText()).startsWith('切换项目'),'Top project menu did not open');
   await click('关闭资产库切换');
   await click('收起 Agent 面板');await settle();
   await click('评审');
   ok(await project.isVisible()&&await project.innerText()==='Sylva / GameProject'&&(await project.boundingBox()).x===projectBox.x,'Project moved or disappeared when the panel collapsed');
   await project.click();
   ok((await page.locator('#pop .popover-head').innerText()).startsWith('切换项目'),'Project menu did not open');
   await click('新建资产库');
   await page.getByLabel('资产库名称').fill('测试资产库');
   await click('创建资产库');
   ok(await project.getAttribute('title')==='切换项目 · 测试资产库','New library did not become active');
   ok(await page.getByRole('button',{name:'展开 Agent 面板',exact:true}).isVisible(),'Switching libraries changed the panel state');
   await project.click();
   await page.locator('#pop').getByRole('button',{name:/Sylva \/ GameProject/}).click();
   await click('展开 Agent 面板');await settle();
  });
  await test('Relocated search, edition selector and project settings remain usable',async()=>{
   const search=page.getByLabel('搜索资源',{exact:true});ok(await search.locator('xpath=ancestor::*[contains(@class,"project-topbar")]').count()===1,'Search is not in the shared bar');
   await search.fill('角色');await settle();ok(await page.locator('#app .asset').count()>0,'Search has no results');await search.fill('');await page.keyboard.press('Control+k');ok(await search.evaluate(n=>document.activeElement===n),'Search shortcut failed');
   const edition=page.getByLabel('版本预览',{exact:true});ok(await edition.locator('xpath=ancestor::*[contains(@class,"global-status")]').count()===1,'Edition selector missing from footer');
   await edition.selectOption('local');await settle();ok(await page.evaluate(()=>!isStudio()),'Local edition switch failed');await edition.selectOption('studio');await settle();
   await click('运行配置');await click('项目设置');ok(await page.getByRole('heading',{name:'项目设置',exact:true}).isVisible(),'Project settings inaccessible');await page.evaluate(()=>closeDialog());
  });
  await test('Sidebar resize and memory survive the new header layout',async()=>{
   await fresh();const width=n=>page.locator('#app .'+(n==='directory'?'navigator':n==='detail'?'inspector':'agent-panel')).evaluate(e=>e.getBoundingClientRect().width);
   const directory=await width('directory'),detail=await width('detail');await drag('directory',30);await drag('detail',-40);
   ok(Math.abs(await width('directory')-directory-30)<2&&Math.abs(await width('detail')-detail-40)<2,'Sidebar drag failed');
   await page.reload();await settle();ok(Math.abs(await width('directory')-directory-30)<2&&Math.abs(await width('detail')-detail-40)<2,'Sidebar widths were not remembered');
   await page.locator('#app .directory-resizer').dblclick();await page.locator('#app .detail-resizer').dblclick();
   const geometry=await page.evaluate(()=>{const a=document.querySelector('.main').getBoundingClientRect(),b=document.querySelector('.studio-workspace>.inspector').getBoundingClientRect();return {main:a.width,overlap:a.right>b.left+1};});ok(geometry.main>=320&&!geometry.overlap,'Details overlap asset area');
  });
  await test('Desktop and narrow layouts show branding only in the appropriate locations',async()=>{
   for(const width of [1600,1280,980,560]){
    await fresh(width);ok(await visibleMarks()===(width>1100?2:1),'Visible brand count at '+width);ok(await page.locator('#app>.appbar').count()===0,'Appbar at '+width);
    const workspace=await page.locator('.studio-workspace').boundingBox();ok(workspace.y===(await page.locator('.project-topbar').boundingBox()).height,'Workspace top gap at '+width);
    const search=page.getByLabel('搜索资源',{exact:true}),edition=page.getByLabel('版本预览',{exact:true});ok(await inViewport(search)&&await inViewport(edition)&&await inViewport(page.getByRole('button',{name:'运行配置',exact:true})),'Control outside viewport at '+width);
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);ok(!overflow,'Page overflow at '+width);layouts.push({width,workspaceTop:workspace.y,overflow});
    if(width<=1100){await click('展开 Agent 面板');await settle();ok(await visibleMarks()===2,'Narrow drawer is missing its empty state brand');ok(await page.locator('.utility-rail .agent-rail-logo').isVisible(),'Opening the drawer moved the fixed brand control');ok((await page.locator('#app>.agent-panel').boundingBox()).y===workspace.y,'Narrow Agent covers the shared bar');if(width===560)await shot('mobile');await click('收起 Agent 面板');await settle();ok(await page.locator('.utility-rail .agent-rail-logo').isVisible(),'Narrow rail not restored');}
   }
  });
  await test('No browser errors or external requests',async()=>{ok(errors.length===0,errors.join('\n'));ok(network.length===0,'Unexpected external requests');});
  const report={passed:checks.filter(c=>c.status==='passed').length,failed:checks.filter(c=>c.status==='failed').length,checks,layouts,errors,networkRequests:network};fs.writeFileSync(path.join(out,'single-brand-qa.json'),JSON.stringify(report,null,2));console.log(report);if(report.failed)process.exitCode=1;
 }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
