async function render(){
const {chromium}=require(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright'),fs=require('fs'),path=require('path'),{pathToFileURL}=require('url');const out=path.resolve(__dirname,'.qa');fs.mkdirSync(out,{recursive:true});const browser=await chromium.launch({channel:'chrome',headless:true});
try{const page=await browser.newPage({viewport:{width:1600,height:960},deviceScaleFactor:1});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(pathToFileURL(path.resolve(__dirname,'GameSparker-ui.html')).href);
const shots=[];async function shot(name){await page.evaluate(()=>document.getElementById('toast').classList.add('hidden'));await page.screenshot({path:path.join(out,'GameSparker-UI-v06-'+name+'.png')});shots.push(name);}
await shot('01-library');await page.getByRole('button',{name:'按标签筛选',exact:true}).click();const popBox=await page.locator('.popover').boundingBox();if(!popBox||popBox.y<0||popBox.y+popBox.height>960)throw Error('Tag popover outside viewport');await page.locator('.popover [data-tag="森林阵营"]').click();await page.locator('.popover [data-tag="自然机械"]').click();await shot('02-tag-filter');await page.getByRole('button',{name:'应用标签筛选',exact:true}).click();if(await page.locator('.asset').count()!==1)throw Error('Tag AND filter failed');await page.getByRole('button',{name:'清除tags',exact:true}).click();
await page.locator('.asset[data-id="AST-0241"]').dblclick();await page.evaluate(()=>showDetailTab('comments'));await shot('03-preview');
await page.locator('[aria-label="新增批注"]').fill('缩小后保持标记可辨识');await page.getByRole('button',{name:'发送批注',exact:true}).click();if(!await page.locator('.comment').filter({hasText:'缩小后保持标记可辨识'}).count())throw Error('Comment not saved');
await page.evaluate(()=>{openVersions();showDetailTab('versions')});await shot('04-history');await page.getByRole('button',{name:'与当前版对比',exact:true}).click();await shot('05-compare');
await page.getByRole('button',{name:'叠加',exact:true}).click();await page.getByLabel('右侧透明度').fill('25');await shot('05b-overlay');
if(await page.locator('.overlay-right').evaluate(n=>getComputedStyle(n).opacity)!=='0.25')throw Error('Opacity not applied');
await page.evaluate(()=>{S.compare=false;chooseVersion('V3');showDetailTab('comments')});if(await page.locator('.comment').filter({hasText:'缩小后保持标记可辨识'}).count())throw Error('Version comment leak');
await page.evaluate(()=>gs.setView('tags'));await shot('06-tags');
await page.evaluate(()=>gs.setView('team'));await shot('07-team');
await page.evaluate(()=>gs.setView('godot'));await shot('08-godot');
await page.evaluate(()=>gs.setView('models'));await shot('09-models-cloud');
await page.evaluate(()=>{gs.setView('library');gs.packageDialog()});await shot('10-package');await page.evaluate(()=>closeDialog());
await page.evaluate(()=>{gs.setEdition('local');gs.setView('library')});await shot('11-library-local');
await page.evaluate(()=>gs.setView('godot'));await shot('12-godot-local');
await page.evaluate(()=>{gs.setView('models');gs.setTarget('local')});await shot('13-models-local');
await page.evaluate(()=>gs.setTarget('ssh'));await shot('14-models-ssh');
await page.evaluate(()=>{gs.setEdition('studio');gs.setView('library');gs.openQuota()});await shot('15-quota');await page.evaluate(()=>{closeDialog();gs.localFeatures()});await shot('16-local-features');await page.evaluate(()=>closeDialog());
await page.evaluate(()=>{setView('team');teamOpenAsset(0)});if(await page.evaluate(()=>S.view!=='library'||!S.preview))throw Error('Team preview missing');await page.getByRole('button',{name:'返回团队协作',exact:true}).click();if(await page.evaluate(()=>S.view!=='team'))throw Error('Team return missing');await page.evaluate(()=>{setView('godot');bridgeOpenSource(0)});await page.getByRole('button',{name:'返回 Godot 桥接',exact:true}).click();if(await page.evaluate(()=>S.view!=='godot'))throw Error('Bridge return missing');await page.evaluate(()=>setView('library'));
await page.setViewportSize({width:980,height:820});await page.locator('.asset[data-id="AST-0241"]').click();await shot('17-narrow-detail');
await page.setViewportSize({width:560,height:840});await page.evaluate(()=>closePanels());await shot('18-small-library');
if(errors.length)throw Error(JSON.stringify(errors));fs.writeFileSync(path.join(out,'qa.json'),JSON.stringify({screens:shots,errors,checks:['comment saved','version isolation','opacity slider','all page render']},null,2));console.log({shots:shots.length,errors});
}finally{await browser.close()}}
render().catch(e=>{console.error(e);process.exitCode=1});
