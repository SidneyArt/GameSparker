// Run against an explicitly selected deployment_host pilot with no saved draft.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { chromium } = require(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');

async function run() {
 const url = process.env.GAMESPARKER_SVN_TEST_URL;
 assert(url, 'Set GAMESPARKER_SVN_TEST_URL to the pilot preview. This check commits one test version.');
 const browser = await chromium.launch({ channel:'chrome', headless:true });
 try {
  const page = await browser.newPage({ viewport:{width:1600,height:960}, reducedMotion:'reduce' });
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const panel=page.getByRole('region',{name:'SVN 工作流'});
  const state=()=>page.evaluate(async()=>{
   const response=await fetch('/svn-pilot/state');
   if(!response.ok)throw Error('Pilot state failed with HTTP '+response.status);
   return response.json();
  });
  const open=async()=>{
   assert.equal((await page.goto(url)).status(),200);
   await page.locator('#project-switch').click();
   await page.getByRole('button',{name:/^Tiny Swords · SVN 试点/}).click();
   await panel.getByText('资产库已提交',{exact:true}).waitFor();
  };
  const submit=async(label,action)=>{
   const [response]=await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/svn-pilot/'+action)&&response.request().method()==='POST',{timeout:90000}),
    click(label)
   ]);
   const result=await response.json();
   assert.equal(response.status(),200,JSON.stringify(result));
   await page.getByRole('dialog').waitFor({state:'hidden'});
   return result;
  };
  await open();
  const initial=await state();
  assert.equal(initial.draft,null,'The pilot already contains a draft.');
  const baseline=initial.versions[0];
  const png=Buffer.from(await page.evaluate(async revision=>{
   const response=await fetch('/svn-pilot/image?revision='+revision);
   const image=await createImageBitmap(await response.blob());
   const canvas=document.createElement('canvas');
   canvas.width=image.width;canvas.height=image.height;
   const graphics=canvas.getContext('2d');
   graphics.drawImage(image,0,0);
   const base=graphics.getImageData(canvas.width-5,canvas.height-5,1,1).data;
   graphics.fillStyle=base[0]===237?'#73b893':'#edb873';
   graphics.fillRect(canvas.width-5,canvas.height-5,4,4);
   image.close();
   return canvas.toDataURL('image/png').split(',')[1];
  },baseline.revision),'base64');
  const hash=createHash('sha256').update(png).digest('hex');
  assert.notEqual(hash,baseline.sha256);

  await click('保存 PNG 草稿');
  await page.getByLabel('修改后的 PNG').setInputFiles({name:'regular_07.png',mimeType:'image/png',buffer:png});
  const saved=await submit('保存草稿','draft');
  assert.equal(saved.draft.sha256,hash);
  assert.equal(saved.versions[0].revision,baseline.revision);
  assert.equal(saved.godot.revision,initial.godot.revision);
  assert(await panel.getByRole('button',{name:'发起评审（可选）',exact:true}).isVisible());
  assert.equal(await page.locator('.asset[data-id="'+initial.assetId+'"] .thumb-version').innerText(),'V'+baseline.version);

  await open();
  assert.equal((await state()).draft.id,saved.draft.id,'Saved draft did not survive reload.');
  await click('提交资产库');
  await page.keyboard.press('Escape');
  assert.equal((await state()).versions[0].revision,baseline.revision,'Opening the confirmation changed the repository.');
  await click('提交资产库');
  await page.getByLabel('提交说明').fill('deployment_host 单机验收：更新 Tiny Swords PNG 测试素材');
  const committed=await submit('确认提交资产库','commit');
  const source=committed.versions[0];
  assert.equal(source.version,baseline.version+1);
  assert(source.revision>baseline.revision);
  assert.equal(source.sha256,hash);
  assert.equal(committed.draft,null);
  assert.equal(committed.godot.revision,initial.godot.revision,'Publishing triggered a Godot commit.');
  assert.equal(await page.locator('.asset[data-id="'+initial.assetId+'"] .thumb-version').innerText(),'V'+source.version);

  await click('同步到 Godot');
  const synced=await submit('确认同步并提交 Godot SVN','sync');
  assert.equal(synced.godot.sourceRevision,source.revision);
  assert(synced.godot.revision>initial.godot.revision);
  assert.equal(synced.godot.sha256,hash);
  assert.equal(synced.versions[0].revision,source.revision);
  assert(await panel.getByText('已同步',{exact:true}).isVisible());
  await open();
  const reloaded=await state();
  assert.deepEqual(reloaded.godot,synced.godot);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({ version:source.version, assetRevision:source.revision,
   godotRevision:synced.godot.revision, width:source.width, height:source.height, sha256:hash }));
 }finally{await browser.close();}
}

run().catch(error=>{console.error(error);process.exitCode=1;});
