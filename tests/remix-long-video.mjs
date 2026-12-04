import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {cp,mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'shizhen-long-video-'));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const extension=join(dir,'extension');
let context,releaseGeneration;
try {
  // A different unpacked path isolates this extension from native connectors registered for the daily browser.
  await cp(fileURLToPath(new URL('../extension/',import.meta.url)),extension,{recursive:true});
  const clip=join(dir,'五分钟分镜测试.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=s=240x144:r=1:d=300',
    '-vf','hue=H=2*PI*floor(t/30)/10','-c:v','libx264','-g','1','-pix_fmt','yuv420p',clip]);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    executablePath:process.env.CHROME_BIN || undefined,channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true,viewport:{width:1300,height:880},reducedMotion:'reduce',
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extension});
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  const tab=context.pages()[0],errors=[];
  tab.setDefaultTimeout(12000);
  tab.on('pageerror',error=>errors.push(error.message));
  const workbench='chrome-extension://'+id+'/remix.html',key='remix-'+randomUUID();
  await tab.goto(workbench);
  await tab.evaluate(key=>chrome.storage.session.set({[key]:{filename:'五分钟分镜测试.mp4'}}),key);
  await tab.goto(workbench+'?sample#'+key);
  const tabs=tab.locator('#storyboard-tabs');
  const pageTab=name=>tabs.getByRole('tab',{name:String(name),exact:true});
  const all=pageTab('全部');
  const coverage=tab.locator('#video-coverage');
  const preview=()=>tab.locator('#picture').evaluate(async img=>{
    const blob=await (await fetch(img.src)).blob();
    const hash=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
  });
  async function openClip(path,count) {
    await tab.locator('#local-file').setInputFiles(path);
    await tab.waitForFunction(n=>document.querySelectorAll('#storyboard-tabs [role=tab]').length===n+1,count);
    assert.equal(await all.getAttribute('aria-selected'),'true');
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(),['全部',...Array.from({length:count},(_,i)=>String(i+1))]);
  }
  async function selectPage(name) {
    await pageTab(name).click();
    await tab.waitForFunction(label=>document.querySelector('#storyboard-tabs [aria-selected=true]')?.textContent===label &&
      !document.querySelector('#preview[aria-busy=true],#storyboard-tabs[aria-busy=true]'),String(name));
  }

  const example=join(dir,'两分钟片段.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-i',clip,'-t','123','-c','copy',example]);
  // Under four minutes the plan keeps 48 frames: eight pages in two batches.
  await openClip(example,8);
  assert.match(await coverage.innerText(),/0:00–2:03.*4 次/);
  await tab.getByRole('tab',{name:'API',exact:true}).click();
  await tab.getByRole('tab',{name:'DeepSeek',exact:true}).click();
  if(process.env.SHIZHEN_LONG_VIDEO_SCREENSHOT) {
    await tab.locator('#video-tools').screenshot({path:process.env.SHIZHEN_LONG_VIDEO_SCREENSHOT});
  }
  await all.press('End');
  await tab.waitForFunction(()=>document.activeElement?.textContent==='8' && document.activeElement.getAttribute('aria-selected')==='true');
  await pageTab(8).press('Home');
  assert.equal(await all.getAttribute('aria-selected'),'true');

  await openClip(clip,10);
  assert.match(await coverage.innerText(),/0:00–5:00.*6 次/);
  const pages=[];
  for(let i=1;i<=10;i++) {
    await selectPage(i);
    pages.push(await preview());
  }
  assert.equal(new Set(pages).size,10);
  await selectPage('全部');
  assert.equal(await preview(),pages[0],'全片默认展示第一页的实际分镜');

  const analysisCalls=[],generationCalls=[],sampleTimes=[];
  let hourCheck=false,exampleHash,exampleTimes;
  let generationStarted;
  const secondGeneration=new Promise(resolve=>{generationStarted=resolve});
  const generationGate=new Promise(resolve=>{releaseGeneration=resolve});
  await context.route('https://api.deepseek.com/**',async route=>{
    const req=route.request();
    if(new URL(req.url()).pathname==='/models') {
      return route.fulfill({json:{data:[{id:'deepseek-flash',input_modalities:['text','image'],output_modalities:['text']}]}});
    }
    assert.equal(new URL(req.url()).pathname,'/responses');
    const body=req.postDataJSON();
    let text;
    if(Array.isArray(body.input)) {
      const parts=body.input[0].content,images=parts.filter(p=>p.type==='input_image');
      const hashes=images.map(p=>digest(Buffer.from(p.image_url.split(',')[1],'base64')));
      const description=parts.filter(p=>p.type==='input_text').map(p=>p.text).join('\n');
      const times=Array.from(description.matchAll(/(\d+(?:\.\d+)?)s\b/g),match=>Number(match[1]));
      let group;
      if(exampleHash) {
        assert.deepEqual(hashes,[exampleHash],'按编号仅提交标签中显示的那一页');
        assert.deepEqual(times,exampleTimes,'123 秒样本只发送最后一页标注的取样时间');
        group=8;
      } else if(hourCheck && hashes.length===1) {
        assert.deepEqual(times,Array.from({length:6},(_,i)=>3572.5+5*i));
        group=120;
      } else if(hourCheck) {
        group=(times[0]-2.5)/120+1;
        assert.ok(Number.isInteger(group) && group>=1 && group<=30);
        assert.equal(hashes.length,4);
        assert.equal(new Set(hashes).size,4);
        assert.deepEqual(times,Array.from({length:24},(_,i)=>(group-1)*120+2.5+5*i));
      } else {
        const offset=pages.indexOf(hashes[0]);
        assert.ok([0,4,8].includes(offset));
        assert.deepEqual(hashes,pages.slice(offset,offset+4),'each batch must send its actual preview JPEGs in order');
        group=offset/4+1;
      }
      analysisCalls.push(group);
      if(group===2 && analysisCalls.length===2) return route.fulfill({status:503,body:'unavailable'});
      sampleTimes.push(...times);
      text='分组观察-'+group;
    } else {
      const group=Number(body.input.match(/分组观察-(\d+)/)?.[1]);
      assert.ok(hourCheck ? group===120 || (group>=1 && group<=30) : exampleHash ? group===8 : [1,2,3].includes(group));
      generationCalls.push(group);
      if(group===2 && generationCalls.length===2) {
        generationStarted();
        await generationGate;
        return route.abort().catch(()=>{});
      }
      text=JSON.stringify({prompt:'创作段落-'+group});
    }
    return route.fulfill({json:{status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]}});
  });
  await tab.getByLabel('DeepSeek API Key',{exact:true}).fill('isolated-long-video-test');
  await tab.locator('#model').selectOption('deepseek-flash');
  await tab.locator('#api-analyze').click();
  await tab.locator('#error').filter({hasText:'503'}).waitFor();
  assert.deepEqual(analysisCalls,[1,2]);
  await tab.getByRole('button',{name:'继续分析',exact:true}).click();
  await Promise.race([secondGeneration,tab.locator('#error').filter({hasText:/./}).waitFor().then(()=>{throw Error('unexpected error on resume')})]);
  await tab.locator('#cancel').click();
  await tab.getByRole('button',{name:'继续生成提示词',exact:true}).waitFor();
  releaseGeneration();
  await tab.getByRole('button',{name:'继续生成提示词',exact:true}).click();
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor();
  assert.deepEqual(analysisCalls,[1,2,2,3]);
  assert.deepEqual(generationCalls,[1,2,2,3]);
  assert.equal(sampleTimes.length,60);
  assert.ok(sampleTimes[0]>=0 && sampleTimes[0]<=5);
  assert.ok(sampleTimes.at(-1)>=295 && sampleTimes.at(-1)<=300);
  assert.ok(sampleTimes.slice(1).every((t,i)=>t>sampleTimes[i] && t-sampleTimes[i]<=5.01));
  await tab.locator('#copy-result').click();
  const prompt=await tab.evaluate(()=>navigator.clipboard.readText());
  assert.deepEqual(prompt.match(/创作段落-\d/g),['创作段落-1','创作段落-2','创作段落-3']);
  await openClip(example,8);
  await selectPage(8);
  assert.match(await coverage.innerText(),/^1:\d\d–2:03.*2 次/);
  exampleHash=await preview();
  // Shot detection may move frames, so the expected times come from the page shown to the user.
  exampleTimes=Array.from((await tab.locator('#description').textContent()).matchAll(/(\d+(?:\.\d+)?)s\b/g),match=>Number(match[1]));
  assert.equal(exampleTimes.length,6);
  assert.ok(exampleTimes.every((t,i)=>t<123 && (!i || t>exampleTimes[i-1])));
  await tab.locator('#api-analyze').click();
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor();
  assert.equal(analysisCalls.at(-1),8);
  assert.equal(generationCalls.at(-1),8);
  const pageOnly=await tab.locator('#result').innerText();
  assert.match(pageOnly,/创作段落-8/);
  await selectPage('全部');
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  await selectPage(8);
  assert.equal(await tab.locator('#result').innerText(),pageOnly,'同一素材同一页保留自己的结果');
  await tab.getByRole('tab',{name:'火山',exact:true}).click();
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  await tab.getByRole('tab',{name:'DeepSeek',exact:true}).click();
  assert.equal(await tab.locator('#result').innerText(),pageOnly,'重新选中渠道后恢复该页的结果');
  exampleHash=null;

  const hour=join(dir,'一小时分镜测试.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-stream_loop','11','-i',clip,'-c','copy',hour]);
  hourCheck=true;
  await openClip(hour,120);
  assert.match(await coverage.innerText(),/0:00–1:00:00.*60 次/);
  await selectPage(120);
  assert.match(await coverage.innerText(),/59:30–1:00:00.*2 次/);
  await tab.locator('#api-analyze').click();
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor();
  assert.deepEqual(analysisCalls,[1,2,2,3,8,120]);
  assert.deepEqual(generationCalls,[1,2,2,3,8,120]);
  await tab.locator('#copy-result').click();
  assert.deepEqual((await tab.evaluate(()=>navigator.clipboard.readText())).match(/创作段落-\d+/g),['创作段落-120']);
  const beforeFull=analysisCalls.length;
  await selectPage('全部');
  await tab.locator('#api-analyze').click();
  const done=tab.getByRole('button',{name:'重新分析',exact:true});
  await done.or(tab.locator('#error:visible')).waitFor({timeout:60000});
  assert.equal(await tab.locator('#error').innerText(),'',(await tab.locator('#video-run-status').innerText())+' / '+analysisCalls.slice(beforeFull));
  assert.equal(await done.isVisible(),true);
  const allGroups=Array.from({length:30},(_,i)=>i+1);
  assert.deepEqual(analysisCalls.slice(beforeFull),allGroups);
  assert.deepEqual(generationCalls.slice(beforeFull),allGroups);
  await tab.locator('#copy-result').click();
  const hourPrompt=await tab.evaluate(()=>navigator.clipboard.readText());
  assert.deepEqual(hourPrompt.match(/创作段落-\d+/g),allGroups.map(i=>'创作段落-'+i));
  assert.deepEqual(errors,[]);
  console.log('真实 Chrome 核验默认全部及逐页选择，123 秒视频按 8 页取样且单选末页只提交该页；保留全片断点续跑、小时级 120 页和各渠道各页的结果隔离。');
} finally {
  releaseGeneration?.();
  await context?.close();
  await rm(dir,{recursive:true,force:true});
}
