async function main(){
 const {chromium}=require(process.env.GAMESPARKER_PLAYWRIGHT||'playwright'),fs=require('fs'),path=require('path'),{pathToFileURL}=require('url');
 const source=path.resolve(__dirname,'GameSparker-ui.html'),report=path.resolve(__dirname,'.qa/focused-flow-qa.json');
 fs.mkdirSync(path.resolve(__dirname,'.qa'),{recursive:true});const browser=await chromium.launch({channel:'chrome',headless:true});
 const page=await browser.newPage({viewport:{width:1600,height:960},acceptDownloads:true});page.setDefaultTimeout(4500);
 const results=[],errors=[],network=[],motion=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:|^wss?:/.test(r.url()))network.push(r.url());});
 const ok=(v,m)=>{if(!v)throw Error(m);};const click=n=>page.getByRole('button',{name:n,exact:true}).click();
 const openFilter=label=>click('按'+label+'筛选');
 const fresh=async()=>{await page.emulateMedia({reducedMotion:'no-preference'});await page.goto(pathToFileURL(source).href);};
 async function test(name,fn){try{await fresh();await fn();results.push({name,status:'passed'});}catch(e){results.push({name,status:'failed',error:e.message});await page.screenshot({path:path.resolve(__dirname,'.qa/focused-flow-failure-'+results.length+'.png')});}}
 async function modelPage(){await click('运行配置');await click('模型中心');}
 async function downloadFrom(action){const [d]=await Promise.all([page.waitForEvent('download'),action()]);return JSON.parse(fs.readFileSync(await d.path(),'utf8'));}
 try{
  await test('Filters open directly from the toolbar and sample colors are available below the preview',async()=>{
   const filters=page.getByRole('group',{name:'资源筛选'});
   for(const label of ['颜色','标签','尺寸','批注','来源链接','更新时间','类型','格式','状态']){
    ok(await filters.getByRole('button',{name:'按'+label+'筛选',exact:true}).isVisible(),'Missing direct '+label+' control');
   }
   const size=filters.getByRole('button',{name:'按尺寸筛选',exact:true});
   await size.press('Enter');
   ok(await size.getAttribute('aria-expanded')==='true'&&await page.getByLabel('最小宽度').isVisible(),'Size picker did not open directly');
   await page.keyboard.press('Escape');
   ok(await size.getAttribute('aria-expanded')==='false'&&await size.evaluate(el=>document.activeElement===el),'Escape did not return focus to the filter');
   const palette=page.getByRole('group',{name:'素材主色'});
   ok(await palette.evaluate(el=>el.previousElementSibling?.classList.contains('ins-preview')),'Palette is not below the preview');
   ok(await palette.getByRole('button').count()===5,'Sample palette does not show its representative colors');
   await palette.getByRole('button',{name:'按主色 #52745a 筛选',exact:true}).click();
   ok(await page.evaluate(()=>S.filters.color==='#52745a')&&await page.locator('#asset-filter-color .asset-filter-swatch').isVisible(),'Swatch did not activate the color filter');
   await click('清除color');
  });
  await test('Asset toolbar retains AND tag filtering, editable tags and favorites',async()=>{
   ok(await page.getByRole('button',{name:'保存智能集合',exact:true}).count()===0,'Smart collection entry remains');
   ok(await page.locator('.rating').count()===0,'Rating entry remains');
   await click('按标签筛选');await page.locator('.popover [data-tag="森林阵营"]').click();await page.locator('.popover [data-tag="自然机械"]').click();await click('应用标签筛选');
   ok(await page.locator('.asset').count()===1,'AND tag filter is not intersecting');await click('清除tags');
   const card=page.locator('.asset[data-id="AST-0241"]');await card.click({button:'right'});await click('编辑标签');
   const tag=page.locator('.popover [data-tag="装备"]'),before=await tag.getAttribute('aria-pressed');await tag.click();await click('应用资源标签');
   ok(await page.evaluate(()=>active().tags.includes('装备'))===(before!=='true'),'Tag edit was not applied');
   const favoriteBefore=await page.evaluate(()=>active().mark);await click('收藏资源');ok(await page.evaluate(()=>active().mark)!==favoriteBefore,'Favorite no longer works');
  });
  await test('Asset size, tags, query, folder, and version annotations intersect',async()=>{
   await click('打开目录 game_project/source');
   await page.getByLabel('搜索资源',{exact:true}).fill('璃光');
   await click('按标签筛选');await page.locator('.popover [data-tag="角色"]').click();await click('应用标签筛选');
   await openFilter('尺寸');
   await page.getByLabel('最小宽度').fill('2048');await page.getByLabel('最大宽度').fill('1024');
   await click('应用尺寸');ok(await page.getByRole('alert').textContent()==='最小尺寸不能超过最大尺寸。','Inverted size range was accepted');
   await page.getByLabel('最大宽度').fill('2048');await page.getByLabel('最小高度').fill('2048');await click('应用尺寸');
   const cards=page.locator('.grid .asset[data-id]');
   ok(await cards.count()===1&&await cards.first().getAttribute('data-id')==='AST-0241','Size did not combine with folder, query and tag');
   ok((await page.locator('#result-count').textContent()).includes('含子目录'),'Recursive scope is missing');
   await openFilter('批注');await click('有未解决批注');
   ok(await cards.count()===1,'Seeded open annotation did not match');
   await openFilter('批注');await click('无批注');ok(await cards.count()===0,'An annotated asset matched the no-annotation filter');
   await click('清除comment');ok(await cards.count()===1,'Clearing one condition removed other filters');
   await click('清空筛选');
   ok(await page.locator('[data-directory-path="game_project/source"]').getAttribute('aria-current')==='page'&&await page.locator('.library-folder-card').count()>0,'Clearing filters changed the active directory');
  });
  await test('Image colors, source links and local calendar dates work for imported assets',async()=>{
   const png=await page.evaluate(()=>{
    const image=document.createElement('canvas');image.width=128;image.height=64;
    const context=image.getContext('2d');context.fillStyle='#e31818';context.fillRect(0,0,64,64);
    return image.toDataURL('image/png').split(',')[1];
   });
   await click('导入素材');
   await page.getByLabel('选择素材文件').setInputFiles({name:'filter-scarlet.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
   await click('导入 1 项');
   const palette=page.getByRole('group',{name:'素材主色'});
   await palette.getByRole('button',{name:'按主色 #e31818 筛选',exact:true}).waitFor();
   ok(await palette.getByRole('button').count()===1,'Imported palette uses colors from transparent pixels or the sample asset');
   await page.locator('.inspector').getByText('来源与引用',{exact:true}).click();
   const source=page.getByLabel('来源链接',{exact:true});
   await source.fill('javascript:alert(1)');await click('保存来源链接');
   ok((await page.locator('.asset-source-link [role="alert"]').textContent()).includes('HTTP'),'Unsafe source URL was accepted');
   await source.fill('https://assets.example.test/scarlet');await click('保存来源链接');
   ok(await page.getByRole('link',{name:'打开链接'}).getAttribute('href')==='https://assets.example.test/scarlet','Saved link is missing');
   await openFilter('来源链接');await click('有链接');
   const asset=page.locator('.grid .asset[data-id]').filter({hasText:'filter-scarlet'});
   ok(await asset.count()===1&&await page.locator('.grid .asset[data-id]').count()===1,'Link filter did not use saved asset metadata');
   await openFilter('更新时间');
   const date=await page.evaluate(()=>assetCalendarDate(Date.now()));
   await page.getByLabel('起始日期').fill(date);await page.getByLabel('结束日期').fill(date);await click('应用日期');
   ok(await asset.count()===1,'A same-day range excluded a newly imported image');
   await openFilter('颜色');await page.getByLabel('筛选颜色').fill('#000000');await click('应用颜色');
   await page.locator('.asset-filter-progress').waitFor({state:'hidden'});
   ok(await asset.count()===0,'Transparent pixels matched black');
   await openFilter('颜色');await page.getByLabel('筛选颜色').fill('#e31818');await click('应用颜色');
   await asset.waitFor({state:'visible'});
   await page.getByLabel('搜索资源',{exact:true}).fill('assets.example.test');
   ok(await asset.count()===1,'Source URL query did not combine with other filters');
  });
  await test('Asset context menu exports a real JSON manifest and opens the correct preview',async()=>{
   const card=page.locator('.asset[data-id="AST-0241"]');await card.click({button:'right'});ok(await page.locator('.popover button.option').count()===3,'Context menu is not the focused three-action menu');await click('导出交付清单');
   const payload=await downloadFrom(()=>click('导出示例清单'));ok(payload.assets?.length===1&&payload.assets[0].sourceId==='AST-0241','Downloaded manifest does not match selection');
   if(await page.locator('#modal [role=dialog]').count())await page.keyboard.press('Escape');
   await card.click({button:'right'});await click('预览');ok(await page.locator('#preview-stage').isVisible(),'Context preview missing');ok(await page.getByRole('button',{name:'返回资产库',exact:true}).isVisible(),'Preview return missing');
  });
  await test('Resource versions, version-specific comments and comparison stay reachable',async()=>{
   const counts=page.locator('.agent-context-comments');
   await page.locator('.asset[data-id="AST-0241"]').dblclick();await click('引用选中资源');
   ok(await counts.first().innerText()==='2','Reference did not count existing comments');
   await counts.first().click();await page.getByLabel('新增批注',{exact:true}).fill('精简版验收：当前版本意见');
   ok(await counts.first().innerText()==='2','Unsent feedback changed the reference count');
   await click('发送批注');
   ok(await counts.first().innerText()==='3','Saved feedback did not update the reference count');
   await page.locator('.info-tabs').getByRole('button',{name:'版本',exact:true}).click();await click('查看V3版本');await page.locator('.info-tabs').getByRole('button',{name:'批注',exact:true}).click();ok(await page.locator('.comment').filter({hasText:'精简版验收：当前版本意见'}).count()===0,'Comments leaked into another version');
   await click('引用选中资源');
   ok((await counts.allInnerTexts()).join(',')==='3,0','References did not retain separate counts for their versions');
   await page.locator('.info-tabs').getByRole('button',{name:'版本',exact:true}).click();await click('与当前版对比');await click('叠加');await page.getByLabel('右侧透明度').fill('30');ok(await page.locator('.overlay-right').evaluate(e=>getComputedStyle(e).opacity)==='0.3','Comparison overlay broken');
   await counts.first().click();
   ok(await page.locator('.inspector .info-meta').getByText('V4 · 3 条批注',{exact:true}).isVisible(),'Count did not reopen the referenced version comments');
  });
  await test('Region comments show their own text above the matching frame on hover',async()=>{
   const tooltip=page.locator('#region-comment-tooltip');
   const pin=number=>page.locator(`.region-pin[data-number="${number}"]`);
   await page.locator('.asset[data-id="AST-0241"]').dblclick();
   await page.locator('.info-tabs').getByRole('button',{name:'批注',exact:true}).click();
   const first=page.locator('#region-comment-1 p');
   await first.hover();
   await tooltip.waitFor();
   ok(await tooltip.innerText()===await first.innerText(),'Sidebar hover showed the wrong comment');
   const bubble=await tooltip.boundingBox(),frame=await pin(1).boundingBox();
   ok(bubble.y+bubble.height<frame.y,'Comment did not appear above its frame');
   await pin(2).locator('.number').hover({position:{x:4,y:4}});
   ok(await tooltip.innerText()===await page.locator('#region-comment-2 p').innerText(),'Hovering a canvas number did not switch comments');
   await page.getByRole('button',{name:'适应窗口',exact:true}).hover();
   await tooltip.waitFor({state:'hidden'});

   await click('框选批注');
   const art=await page.locator('#preview-art').boundingBox();
   await page.mouse.move(art.x+art.width*.67,art.y+art.height*.35);
   await page.mouse.down();
   await page.mouse.move(art.x+art.width*.83,art.y+art.height*.49,{steps:5});
   await page.mouse.up();
   const text='请收窄 <左侧护甲>，\n保留边缘亮部。';
   await page.getByLabel('区域意见',{exact:true}).fill(text);
   await click('保存标记与意见');
   await pin(3).hover();
   ok(await tooltip.textContent()===text,'New region text was changed or missing');
   await page.mouse.wheel(0,-120);
   await page.waitForFunction(()=>document.getElementById('zoom-label')?.textContent==='110%');
   const zoomedTip=await tooltip.boundingBox(),zoomedFrame=await pin(3).boundingBox();
   ok(zoomedTip&&zoomedTip.y+zoomedTip.height<zoomedFrame.y,'Zoom detached the comment from its frame');
   await page.keyboard.press('Escape');
   await tooltip.waitFor({state:'hidden'});
   ok(await page.locator('#preview-stage').isVisible(),'Dismissing the comment closed the preview');
  });
  await test('Optional review keeps its history and leaves publication and delivery to explicit actions',async()=>{
   await click('评审');ok(await page.getByRole('button',{name:'协作看板',exact:true}).count()===0&&await page.getByLabel('协作类型筛选').count()===0,'Removed team controls remain');
   const index=await page.evaluate(()=>teamItems().find(x=>teamCanSubmit(x)&&x.check==='清单齐全'&&assets[x.index].status!=='已发布').index);
   await page.locator('[data-team-index="'+index+'"]').click();await page.locator('.main').getByRole('button',{name:'发起评审',exact:true}).click();await page.getByLabel('评审提交说明').fill('检查精简列表中的版本评审');await click('提交评审示例');
   await click('退回修改');await click('填写退回意见');await page.getByLabel('评审意见').fill('请调整边缘留白后再提交');await click('确认退回');ok(await page.locator('.inspector').innerText().then(t=>t.includes('待修改')),'Return decision missing');
   await page.locator('.main').getByRole('button',{name:'发起评审',exact:true}).click();await page.getByLabel('评审提交说明').fill('再次提交本演示版本');await click('提交评审示例');await click('通过评审');await page.getByLabel('评审意见').fill('规格和边缘均已核对');await click('确认通过');
   ok(await page.evaluate(index=>S.view==='team'&&teamItems().some(row=>row.index===index&&row.status==='已通过'&&row.review.events.length===4)&&
    !deliveryRows().some(row=>row.index===index)&&linkedProjectState().records.length===0,index),'Review approval published a draft or lost its history');
   await click('返回资产库');
   ok(await page.evaluate(index=>S.view==='library'&&S.selected[0]===index,index),'Approved draft cannot be opened from the asset library');
   await click('交付');
   ok(await page.getByRole('checkbox',{name:'选择交付 苔原地形 · Tileset V3',exact:true}).isEnabled(),'Published asset still requires review for delivery');
  });
  await test('Godot fixed-version plan can be checked, confirmed and downloaded',async()=>{
   await click('交付');await click('Godot 桥接');await click('检查所选资源');await click('确认交付方案');await click('确认方案（原型）');const data=await downloadFrom(()=>click('下载方案 JSON'));
   ok(data.schema==='gamesparker.godot.plan.v1'&&data.execution==='not-executed'&&data.assets.length===1&&!!data.assets[0].sourceVersion,'Godot plan lost version or execution status');
  });
  await test('Local and SSH model plans preserve budget validation and interruption retry',async()=>{
   await modelPage();ok(await page.getByLabel('安装模型',{exact:true}).count()===0,'Duplicate model selector remains');
   const options=page.locator('details').filter({has:page.locator('summary',{hasText:'演示选项'})});ok(await options.evaluate(e=>!e.open),'Advanced demo options open by default');await options.locator('summary').click();await page.getByLabel('可用磁盘',{exact:true}).fill('1');await page.getByLabel('预留磁盘',{exact:true}).click();await click('确认安装计划');ok(await page.locator('#modal').innerText().then(t=>t.includes('可用磁盘不足')),'Insufficient disk was not blocked');await click('返回修改');
   await click('SSH 远程安装');await click('SSH 配置');await page.getByLabel('SSH 节点名称').fill('QA 私有节点');await page.getByLabel('SSH 主机',{exact:true}).fill('qa-node.example');await click('保存示例配置');
   await page.locator('summary',{hasText:'演示选项'}).click();await page.getByLabel('安装演示场景').selectOption('network');await click('确认安装计划');ok(await page.locator('#modal').innerText().then(t=>t.includes('QA 私有节点')),'SSH target not shown in confirmation');await click('演示安装步骤');await click('下一步');await click('下一步');ok(await page.getByRole('button',{name:'重试此步骤',exact:true}).isVisible(),'Interrupted task has no retry');await click('重试此步骤');await click('下一步');await click('下一步');await click('下一步');ok(await page.locator('.inspector').innerText().then(t=>t.includes('步骤演示已结束')&&t.includes('待验证')),'Retry did not reach honest demo completion');
  });
  await test('Native detail disclosure and folder tree animate occupied height on close and open',async()=>{
   const d=page.locator('.detail-group').filter({has:page.locator('summary',{hasText:'文件信息'})});ok(await d.evaluate(e=>!e.open),'File information should start collapsed');await d.locator('summary').click();await page.waitForTimeout(240);const before=await d.evaluate(e=>e.getBoundingClientRect().height);await d.locator('summary').click();
   const closing=await d.evaluate(e=>({active:e.getAnimations().some(a=>a.playState==='running'),duration:e.getAnimations()[0]?.effect.getTiming().duration}));await page.waitForTimeout(70);const mid=await d.evaluate(e=>e.getBoundingClientRect().height);await page.waitForTimeout(180);const after=await d.evaluate(e=>({h:e.getBoundingClientRect().height,open:e.open}));
   ok(closing.active&&closing.duration===200&&mid<before&&mid>after.h&&!after.open,'Native detail close did not animate through intermediate height');await d.locator('summary').click();ok(await d.evaluate(e=>e.getAnimations().some(a=>a.playState==='running')),'Native detail opening not animated');await page.waitForTimeout(230);ok(await d.evaluate(e=>e.open),'Detail did not finish open');
   const toggle=page.getByRole('button',{name:'收起 game_project/source',exact:true});await toggle.click();const treeClose=await page.locator('.directory-children').evaluateAll(els=>els.some(e=>e.getAnimations().some(a=>a.playState==='running')));ok(treeClose,'Folder close not animated');await page.waitForTimeout(230);await click('展开 game_project/source');const treeOpen=await page.locator('.directory-children').evaluateAll(els=>els.some(e=>e.getAnimations().some(a=>a.playState==='running')));ok(treeOpen,'Folder open not animated');await page.waitForTimeout(230);motion.push({detail:{before,mid,after:after.h,duration:closing.duration},treeClose,treeOpen});
  });
  await test('Reduced motion toggles disclosures immediately and no removed tag administration remains',async()=>{
   await page.emulateMedia({reducedMotion:'reduce'});await page.reload();const d=page.locator('.detail-group').filter({has:page.locator('summary',{hasText:'文件信息'})});await d.locator('summary').click();ok(await d.evaluate(e=>e.open&&!e.getAnimations().some(a=>a.playState==='running')),'Reduced-motion detail still animates');await click('收起 game_project/source');ok(await page.getByRole('button',{name:'展开 game_project/source',exact:true}).isVisible(),'Reduced-motion folder did not close immediately');const reduced=await page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running').map(a=>({target:a.effect.target.className,duration:a.effect.getTiming().duration})));motion.push({reduced});ok(reduced.every(a=>a.duration<=1),'Reduced-motion folder still animates: '+JSON.stringify(reduced));
   await page.locator('.nav-group summary').first().click();await click('标签管理');ok(await page.getByRole('button',{name:'新增标签',exact:true}).isVisible(),'Core tag management unavailable');ok(!/合并标签|文件夹默认标签|团队标签池/.test(await page.locator('.studio-workspace').innerText()),'Removed tag-administration placeholder remains');
   ok(errors.length===0,'Page errors: '+errors.join('; '));ok(network.length===0,'Unexpected external requests');
  });
 }finally{await browser.close();}
 const failed=results.filter(r=>r.status==='failed').length;fs.writeFileSync(report,JSON.stringify({source,passed:results.length-failed,failed,results,motion,errors,network},null,2)+'\n');console.log(JSON.stringify({passed:results.length-failed,failed,report,results},null,2));if(failed)process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1});
