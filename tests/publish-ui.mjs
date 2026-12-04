import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'shizhen-publish-'));
const extension=join(dir,'extension');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQ4YAAAAASUVORK5CYII=','base64');
const file=name=>({name,mimeType:'image/png',buffer:png});
let browser;
try {
  await cp(new URL('../extension/',import.meta.url),extension,{recursive:true});
  const template=await readFile(join(extension,'publish.html'),'utf8');
  await writeFile(join(extension,'component-publish.html'),template
    .replace('src="publish-entry.js"','src="publish.js"').replace('<body hidden>','<body>'));
  // Only this isolated fixture can return a successful submission.
  await writeFile(join(extension,'publish-client.js'),`
    sessionStorage.setItem('publisher-client-loaded','yes');
    const fixture=window.fixture={calls:[],released:[],status:{douyin:'login_required',kuaishou:'connected'},seq:0,outcome:'published'};
    export async function loadPublisher(){
      return location.hash==='#missing'?{asset:null,warning:'原文件已移除，请选择本地素材。'}:
        {asset:{id:'seed',kind:'image',name:'初稿.png'}};
    }
    export async function pickAssets(files){
      return files.map(f=>{
        if(f.name==='读取失败.png') throw Error('文件读取失败');
        if(f.name==='无法导入.png') return {id:'unsupported',name:f.name,kind:'unknown'};
        if(f.name==='复用首图.png') return {id:'seed',name:f.name,kind:'image'};
        return {id:'file-'+(++fixture.seq),name:f.name,kind:f.type.startsWith('image/')?'image':'video'};
      });
    }
    export async function releaseAsset(id){
      if(fixture.failRelease===id) {fixture.failRelease=null;throw Error('释放失败');}
      fixture.released.push(id);
    }
    export async function readAssetPreview(){ return null; }
    export async function publisherRequest(action,args){
      fixture.calls.push({action,...args}); const key=args.channel;
      if(action==='status') return {status:sessionStorage.getItem(location.hash+key) || fixture.status[key]};
      if(action==='login') return {status:fixture.status[key]='login_pending'};
      if(action==='cancel') return {status:fixture.status[key]='connected'};
      if(action==='prepare') return {status:fixture.status[key]='ready'};
      if(action==='submit'){
        await new Promise(r=>setTimeout(r,100));
        sessionStorage.setItem(location.hash+key,fixture.outcome);
        return {status:fixture.status[key]=fixture.outcome};
      }
      throw Error('Unknown action');
    }
  `);
  browser=await chromium.launchPersistentContext(join(dir,'profile'),{executablePath:process.env.CHROME_BIN || undefined,
    headless:process.env.PUBLISH_UI_HEADED!=='1',
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging'],viewport:{width:1200,height:900}});
  const cdp=await browser.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extension});
  const base='chrome-extension://'+id+'/';
  const page=browser.pages()[0];
  await page.goto(base+'popup.html#recent');
  const previousJob=await page.evaluate(async () => {
    const key='publish-'+crypto.randomUUID();
    await chrome.storage.session.set({[key]:{downloadId:1,outcomes:{}}});
    return key;
  });
  for(const hash of ['','#'+previousJob]) {
    await page.goto(base+'publish.html'+hash,{waitUntil:'commit'});
    await page.waitForURL(base+'popup.html#recent');
    await page.getByRole('button',{name:'最近保存',exact:true,pressed:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:/去发布|发布到抖音|发布到快手/}).count(),0);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('publisher-client-loaded')),null);
  }
  await page.goto(base+'component-publish.html');
  await page.getByText('尚未登录',{exact:true}).waitFor();
  const tabs = page.getByRole('tablist',{name:'发布渠道'}).getByRole('tab');
  assert.equal(await tabs.count(),2);
  await page.waitForFunction(()=>[...document.querySelectorAll('[role=tab] img')].every(i=>i.complete && i.naturalWidth===48));
  const icons=await tabs.evaluateAll(nodes=>nodes.map(tab=>tab.querySelector('img').src));
  assert.deepEqual(icons,[base+'icons/publish-douyin.png',base+'icons/publish-kuaishou.png']);
  const douyin=page.getByRole('tab',{name:'抖音',exact:true}),kuaishou=page.getByRole('tab',{name:'快手',exact:true});
  await douyin.focus();
  for (const [key,expected] of [['ArrowRight',kuaishou],['ArrowRight',douyin],['ArrowLeft',kuaishou],['Home',douyin],['End',kuaishou],['Home',douyin]]) {
    await page.keyboard.press(key);
    assert.equal(await expected.getAttribute('aria-selected'),'true');
    assert(await expected.evaluate(tab=>document.activeElement===tab && tab.tabIndex===0));
    assert.equal(await tabs.evaluateAll(ts=>ts.filter(t=>t.tabIndex===0).length),1);
    assert.equal(await page.getByRole('tabpanel').getAttribute('aria-labelledby'),await expected.getAttribute('id'));
  }
  await page.keyboard.press('Tab');
  assert(await page.getByRole('tabpanel',{name:'抖音'}).evaluate(panel=>document.activeElement===panel));
  assert.equal(await page.locator('#filename').textContent(),'初稿.png');
  assert(await page.locator('#prepare').isDisabled());
  await page.getByRole('button',{name:'登录抖音',exact:true}).click();
  await page.getByText('请在平台窗口完成登录',{exact:true}).waitFor();
  await page.evaluate(()=>{fixture.status.douyin='connected';});
  await page.locator('#refresh-account').click();
  await page.getByText('账号已连接',{exact:true}).waitFor();

  const choose=async(button,files)=>{
    const pick=page.waitForEvent('filechooser');
    await page.locator(button).click();
    await (await pick).setFiles(files);
    await page.waitForFunction(()=>!document.getElementById('title').disabled);
  };
  const calls = action=>page.evaluate(name=>fixture.calls.filter(c=>c.action===name),action);
  await choose('#add',[file('街景.png'),file('灯光.png')]);
  await page.getByRole('button',{name:'第 3 张，灯光.png'}).click();
  await page.locator('#earlier').click();
  assert.deepEqual(await page.locator('#asset-list button').evaluateAll(bs=>bs.map(b=>b.title)),['初稿.png','灯光.png','街景.png']);
  await choose('#replace',[file('夜景.png')]);
  await page.getByRole('button',{name:'第 3 张，街景.png'}).click();
  await page.locator('#remove').click();
  assert.deepEqual(await page.locator('#asset-list button').evaluateAll(bs=>bs.map(b=>b.title)),['初稿.png','夜景.png']);
  assert.deepEqual(await page.evaluate(()=>fixture.released),['file-2','file-1']);
  await choose('#replace',[file('读取失败.png')]);
  assert.equal(await page.locator('#filename').textContent(),'夜景.png');
  assert.deepEqual(await page.evaluate(()=>fixture.released),['file-2','file-1']);
  await page.evaluate(()=>{fixture.failRelease='unsupported';});
  await choose('#replace',[file('无法导入.png')]);
  await page.getByText(/所选文件未能读取/).waitFor();
  await page.getByText(/部分临时素材尚未释放/).waitFor();
  assert.equal(await page.locator('#filename').textContent(),'夜景.png');
  assert.deepEqual(await page.evaluate(()=>fixture.released),['file-2','file-1']);
  await page.getByLabel('自选图片').check();
  await page.waitForFunction(()=>fixture.released.includes('unsupported'));
  assert(await page.locator('#prepare').isDisabled());
  await choose('#choose-cover',[file('竖版封面.png')]);
  await page.locator('#title').fill('城市夜景');
  await page.locator('#description').fill('街灯亮起的一刻');
  await page.locator('#prepare').click(); await page.locator('#submit').waitFor();
  assert.deepEqual((await calls('prepare')).at(-1),{action:'prepare',channel:'douyin',materialIds:['seed','file-3'],
    coverId:'file-4',title:'城市夜景',description:'街灯亮起的一刻'});
  assert.equal((await calls('submit')).length,0);
  await page.locator('#title').fill('城市夜景 · 第二版');
  assert(await page.locator('#submit').isHidden()); assert.equal((await calls('cancel')).length,1);
  await choose('#choose-cover',[file('另一张封面.png')]);
  assert.equal(await page.evaluate(()=>fixture.released.at(-1)),'file-4');
  await choose('#choose-cover',[file('无法导入.png')]);
  assert.equal(await page.locator('#cover-name').textContent(),'另一张封面.png');
  assert.equal(await page.evaluate(()=>fixture.released.includes('file-5')),false);
  await choose('#choose-cover',[file('复用首图.png')]);
  assert.equal(await page.evaluate(()=>fixture.released.at(-1)),'file-5');
  await page.getByRole('tab',{name:'快手',exact:true}).click();
  assert(await page.getByLabel('自选图片').isDisabled());
  assert(await page.getByLabel('平台自动生成').isChecked());
  await page.getByText('快手当前仅支持平台自动封面。').waitFor();
  await page.locator('#prepare').click(); await page.locator('#submit').waitFor();
  assert.equal((await calls('prepare')).at(-1).coverId,null);
  await page.getByRole('tab',{name:'抖音',exact:true}).click();
  assert(await page.getByLabel('自选图片').isChecked());
  assert.equal(await page.locator('#cover-name').textContent(),'复用首图.png');
  await page.getByLabel('平台自动生成').check();
  assert.equal(await page.evaluate(()=>fixture.released.includes('seed')),false);
  await page.locator('#prepare').click(); await page.locator('#submit').waitFor();
  assert.equal((await calls('prepare')).at(-1).coverId,null);
  await page.evaluate(()=>{fixture.status.douyin='connected';});
  await page.locator('#refresh-account').click();
  await page.getByText(/平台草稿已关闭/).waitFor();
  assert(await page.locator('#submit').isHidden());
  await page.locator('#prepare').click(); await page.locator('#submit').waitFor();
  await page.getByRole('tab',{name:'快手',exact:true}).click();
  assert(await page.locator('#submit').isHidden());
  await page.locator('#prepare').click(); await page.getByRole('button',{name:'发布到快手'}).waitFor();
  await page.locator('#cancel').click(); assert(await page.locator('#submit').isHidden());
  await page.locator('#prepare').click(); await page.locator('#submit').waitFor();
  // A check that fails before the platform's publish button leaves the work editable.
  await page.evaluate(()=>{fixture.outcome='not_submitted';});
  await page.locator('#submit').click();
  await page.getByText(/作品没有发布，请核对后重新准备/).waitFor();
  assert(await page.locator('#submit').isHidden()); assert(await page.locator('#prepare').isVisible());
  assert(await page.locator('#title').isEnabled());
  await page.locator('#prepare').click(); await page.locator('#submit').waitFor();
  await page.evaluate(()=>{
    fixture.outcome='unknown'; const b=document.getElementById('submit'); b.click(); b.click();
  });
  await page.getByText(/发布结果尚未确认/).waitFor();
  // One call for the unsent attempt above, one for the double click.
  assert.equal((await calls('submit')).length,2);
  assert(await page.locator('#submit').isHidden());assert(await page.locator('#prepare').isHidden());
  await page.reload();
  await page.getByRole('tab',{name:'快手',exact:true}).click();
  await page.getByText(/发布结果尚未确认/).waitFor();
  assert(await page.locator('#prepare').isHidden());
  assert(await page.locator('#submit').isHidden());
  await page.evaluate(()=>{sessionStorage.setItem(location.hash+'kuaishou','published');});
  await page.locator('#refresh-account').click();await page.getByText(/作品已提交至快手/).waitFor();
  assert.equal(await page.locator('#creator').getAttribute('href'),'https://cp.kuaishou.com/');
  for(const colorScheme of ['dark','light']){
    await page.emulateMedia({colorScheme});
    for(const width of [390,1200]){
      await page.setViewportSize({width,height:850});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
  }
  if(process.env.PUBLISH_UI_SCREENSHOT)await page.screenshot({path:process.env.PUBLISH_UI_SCREENSHOT,fullPage:true});

  // Exercise recovery from a moved download and a single replacement video.
  await page.goto(base+'component-publish.html#missing');await page.reload();
  await page.getByText(/原文件已移除/).waitFor();
  await choose('#add',[{name:'演示.mp4',mimeType:'video/mp4',buffer:Buffer.from('test fixture')}]);
  await page.getByText('1 个视频',{exact:true}).waitFor();
  assert(await page.locator('#add').isHidden());
  await choose('#replace',[file('新图片.png')]);assert.equal(await page.locator('#filename').textContent(),'新图片.png');
  assert(await page.locator('#add').isVisible());

  console.log('Publisher UI: channels, login, material order, replacement, cover, edit invalidation, single submit and uncertain outcome passed.');
} finally { if(browser)await browser.close();await rm(dir,{recursive:true,force:true}); }
