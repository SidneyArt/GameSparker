async function render(){
const {chromium}=require(process.env.GAMESPARKER_PLAYWRIGHT||'playwright'),fs=require('fs'),path=require('path'),{pathToFileURL}=require('url'),out=path.resolve(__dirname,'.qa');fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});try{
const page=await browser.newPage({viewport:{width:1600,height:960},deviceScaleFactor:1});const errors=[],network=[],checks=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:|^wss?:/.test(r.url()))network.push(r.url());});await page.goto(pathToFileURL(path.resolve(__dirname,'GameSparker-ui.html')).href);
const shots=[];async function shot(name){await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));await page.evaluate(()=>document.getElementById('toast').classList.add('hidden'));await page.screenshot({path:path.join(out,'GameSparker-UI-v091-'+name+'.png')});shots.push(name);}
async function eq(pass,name){if(!pass)throw Error(name);checks.push(name);}
await eq(await page.locator('.rail').count()===0,'旧左侧功能轨已移除');await eq(await page.locator('.agent-panel').isVisible(),'左侧 Agent 可见');
const radius=selector=>page.locator(selector).first().evaluate(el=>getComputedStyle(el).borderTopLeftRadius);
await eq(await radius('.grid .asset.selected')==='6px','资产卡片圆角 6 px');
await eq(await radius('.grid .thumb')==='2px'&&await radius('.ins-preview')==='2px','网格缩略图和详情预览圆角 2 px');
await shot('01-library');
const sample=await page.locator('.asset[data-id="AST-0241"] .thumb svg').first().screenshot({type:'png'});
await page.getByRole('button',{name:'导入素材',exact:true}).click();
await page.getByLabel('导入资源类型').selectOption('2D 角色原画');
await page.getByLabel('选择素材文件').setInputFiles({name:'forest_guardian.png',mimeType:'image/png',buffer:sample});
await shot('25-file-import');await page.keyboard.press('Escape');
await page.getByRole('button',{name:'收起 Agent 面板',exact:true}).click();await shot('23-agent-collapsed');await page.getByRole('button',{name:'展开 Agent 面板',exact:true}).click();await page.getByRole('button',{name:'按标签筛选',exact:true}).click();await page.locator('.popover [data-tag="森林阵营"]').click();await page.locator('.popover [data-tag="自然机械"]').click();await shot('02-tag-filter');await page.getByRole('button',{name:'应用标签筛选',exact:true}).click();await eq(await page.locator('.asset').count()===1,'标签 AND 筛选');await page.getByRole('button',{name:'清除tags',exact:true}).click();
await page.getByRole('button',{name:'打开目录 game_project/source/ui',exact:true}).click();await eq(await page.locator('.asset').count()>0&&await page.evaluate(()=>results().every(r=>r.a.type==='UI 资源')),'英文目录实际过滤');await page.getByRole('button',{name:'展开 game_project/source/ui',exact:true}).click();await shot('21-directories');
await page.getByLabel('搜索资源').fill('character_panel_ast_0206.psd');
await eq(await page.locator('.asset').count()===1,'按完整源文件名检索');
await page.getByRole('button',{name:'清空筛选',exact:true}).click();
await eq(await page.evaluate(()=>S.scope==='game_project/source/ui'&&results().every(row=>row.a.type==='UI 资源')),'清空筛选保持所在目录');
await page.evaluate(()=>setScope('全部资源'));
const click=label=>page.getByRole('button',{name:label,exact:true}).click();
await click('制作头像候选');await eq(await page.getByLabel('Agent 需求',{exact:true}).inputValue()!=='','快捷建议填入草稿');
await click('发送 Agent 需求');await click('演示检查');
await eq(await page.evaluate(()=>agentSession().messages.at(-1).phase==='needsFix'&&S.experience.aiUsed===0),'尺寸不符时显示反馈，尚未扣额');
await page.locator('.agent-worklog summary').click();await shot('19-agent-task');
await click('按反馈修正方案');await click('重新检查');
await page.getByRole('button',{name:'确认保存候选',exact:true}).click();await eq(await page.evaluate(()=>assets.length===31&&S.experience.aiUsed===1),'Agent 确认创建候选与扣额');await eq(await page.evaluate(()=>assets[0].version==='V4'&&assets[0].status==='已发布'),'源发布版本未覆盖');
const worklog=page.locator('.agent-worklog');
if(await worklog.evaluate(el=>el.open))await worklog.locator('summary').click();
await page.setViewportSize({width:1600,height:810});
await page.locator('.agent-resizer').press('Shift+ArrowRight');
await page.getByLabel('Agent 需求',{exact:true}).focus();
await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
const resultShot='24-agent-conversation';
await page.locator('#app>.agent-panel').screenshot({path:path.join(out,'GameSparker-UI-v091-'+resultShot+'.png')});
shots.push(resultShot);
await page.getByRole('button',{name:'查看候选',exact:true}).click();
await eq(await page.evaluate(()=>S.preview&&active()._project&&active().version==='V1'),'从对话直接打开刚保存的候选版本');
await page.getByRole('button',{name:'返回资产库',exact:true}).click();
await click('送审');
await page.getByLabel('评审提交说明').fill('请核对头像缩小后的轮廓。');
await click('提交评审示例');await eq(await page.evaluate(()=>teamSelected().version==='V1'&&teamSelected().status==='待评审'),'从候选将固定版本送至团队评审');
await click('资产');
await page.setViewportSize({width:1600,height:960});
await page.locator('.agent-resizer').dblclick();
await page.getByRole('button',{name:'会话历史',exact:true}).click();
await page.getByRole('button',{name:'归档当前会话',exact:true}).click();await shot('20-agent-history');await eq(await page.getByRole('button',{name:'恢复会话',exact:true}).isVisible(),'归档会话可恢复');await page.getByRole('button',{name:'恢复会话',exact:true}).click();
await page.locator('.asset[data-id="AST-0241"]').dblclick();await page.evaluate(()=>showDetailTab('comments'));await shot('03-preview');
await page.getByLabel('新增批注',{exact:true}).fill('测试版本批注隔离');await page.getByRole('button',{name:'发送批注',exact:true}).click();
await page.evaluate(()=>{openVersions();showDetailTab('versions')});await shot('04-history');await page.getByRole('button',{name:'与当前版对比',exact:true}).click();await shot('05-compare');await page.getByRole('button',{name:'叠加',exact:true}).click();await page.getByLabel('右侧透明度').fill('25');await eq(await page.locator('.overlay-right').evaluate(n=>getComputedStyle(n).opacity)==='0.25','叠加透明度');await shot('05b-overlay');
await page.evaluate(()=>{S.compare=false;chooseVersion('V3');showDetailTab('comments')});await eq(await page.locator('.comment').filter({hasText:'测试版本批注隔离'}).count()===0,'批注按版本隔离');
await page.evaluate(()=>setView('tags'));await shot('06-tags');
await page.getByRole('button',{name:'团队评审',exact:true}).click();await shot('07-team');await page.evaluate(()=>teamOpenAsset(0));await page.getByRole('button',{name:'返回团队协作',exact:true}).click();await eq(await page.evaluate(()=>S.view==='team'),'评审资源返回原页面');
await page.getByRole('button',{name:'交付菜单',exact:true}).click();await page.getByRole('button',{name:'Godot 桥接',exact:true}).click();await shot('08-godot');await page.evaluate(()=>bridgeOpenSource(0));await page.getByRole('button',{name:'返回 Godot 桥接',exact:true}).click();await eq(await page.evaluate(()=>S.view==='godot'),'Godot 来源返回');
await page.getByRole('button',{name:'运行配置',exact:true}).click();await page.getByRole('button',{name:'模型中心',exact:true}).last().click();await shot('09-models-cloud');
await page.evaluate(()=>{setView('library');packageDialog()});await shot('10-package');await page.evaluate(()=>closeDialog());
await page.getByLabel('版本预览').selectOption('local');await page.evaluate(()=>setView('library'));await shot('11-library-local');await eq(await page.evaluate(()=>!agentSession().messages.length),'Agent 环境隔离');
await page.evaluate(()=>setView('godot'));await shot('12-godot-local');await page.evaluate(()=>{setView('models');setTarget('local')});await shot('13-models-local');await page.evaluate(()=>setTarget('ssh'));await shot('14-models-ssh');
await page.getByLabel('版本预览').selectOption('studio');await page.evaluate(()=>{setView('library');openQuota()});await shot('15-quota');await page.evaluate(()=>{closeDialog();localFeatures()});await shot('16-local-features');await page.evaluate(()=>{closeDialog();setScope('全部资源')});
const layouts=[];for(const width of [1920,1600,1440,1280,980,560]){await page.setViewportSize({width,height:900});await page.evaluate(()=>{S.agentOverlay=false;uiPanels.details=false;setView('library')});await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));const r=await page.evaluate(()=>({width:innerWidth,bodyOverflow:document.documentElement.scrollWidth>innerWidth,agent:!!document.querySelector('.agent-panel').getClientRects().length,main:document.querySelector('.main').getBoundingClientRect().width}));layouts.push(r);await eq(!r.bodyOverflow,'无整页横向溢出 '+width);}
await page.setViewportSize({width:980,height:820});await page.getByRole('button',{name:'切换详情面板',exact:true}).click();await shot('17-narrow-detail');await page.getByRole('button',{name:'关闭详情',exact:true}).click();
await page.setViewportSize({width:560,height:840});await shot('18-small-library');await page.getByRole('button',{name:'展开 Agent 面板',exact:true}).click();await eq(await page.locator('.agent-panel').isVisible(),'窄屏 Agent 可展开');await shot('22-small-agent');
await eq(errors.length===0,'无页面异常');await eq(network.length===0,'无外部网络请求');fs.writeFileSync(path.join(out,'qa.json'),JSON.stringify({passed:checks.length,failed:0,checks,layouts,screens:shots,errors,network},null,2));console.log({passed:checks.length,screens:shots.length,errors});
}finally{await browser.close()}}
render().catch(e=>{console.error(e);process.exitCode=1});
