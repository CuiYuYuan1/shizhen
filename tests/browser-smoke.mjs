import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'post-media-chrome-'));
const downloads = join(dir, 'downloads');
const source = 'https://forum.example.test/posts/1';
const cdn = 'https://cdn.syndication.twimg.com/fixture/';
const biliPage = 'https://www.bilibili.com/video/BV000000fixture/';
const biliCDN = 'https://upos-test.bilivideo.com/';
const biliHTML = '<!doctype html><meta charset=utf-8><title>双轨投稿</title><script>window.__playinfo__=' +
  JSON.stringify({data:{dash:{
    video:[{baseUrl:biliCDN+'visual.m4s',width:160,height:96,codecs:'avc1'}],
    audio:[{baseUrl:biliCDN+'sound.m4s',codecs:'mp4a'}]
  }}}) + ';</script>';
const documents = {
  'manual.pdf':'application/pdf', 'notes.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'budget.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'legacy.doc':'application/msword', 'legacy.xls':'application/vnd.ms-excel'
};
const fileURL = name => cdn + (name === 'budget.xlsx' ? 'attachment?filename=budget.xlsx' : name);
const pageHTML = '<!doctype html><meta charset=utf-8><title>测试帖子</title><article>' +
  '<img width="180" height="120" alt="照片" src="' + cdn + 'photo.jpg">' +
  '<img width="180" height="120" alt="插画" src="' + cdn + 'art.png">' +
  '<video title="短片" controls src="' + cdn + 'clip.mp4"></video>' +
  '<audio controls title="song.mp3" src="' + cdn + 'song.mp3"></audio>' +
  [...Object.keys(documents),'blocked.pdf'].map(name => '<a href="' + fileURL(name) + '">' + name + '</a>').join('') + '</article>';
const files = { ...documents, 'blocked.pdf':'text/html', 'song.mp3':'audio/mpeg',
  'photo.jpg':'image/jpeg', 'art.png':'image/png', 'clip.mp4':'video/mp4', 'visual.m4s':'video/mp4', 'sound.m4s':'audio/mp4' };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function ff(...args) {
  execFileSync('ffmpeg', ['-nostdin','-loglevel','error','-y',...args], {cwd:dir});
}
async function until(check, description) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw Error('Timed out: ' + description);
}
// A toolbar action popup is a DevTools page target but not a browser tab exposed by Playwright.
function evalPopup(cdp, sessionId, expression) {
  return new Promise((resolve, reject) => {
    function remove() { clearTimeout(timer); cdp.off('Target.receivedMessageFromTarget', onResult); }
    function onResult(msg) {
      if (msg.sessionId !== sessionId) return;
      const data = JSON.parse(msg.message);
      if (data.id !== 1) return;
      remove();
      if (data.error || data.result.exceptionDetails) reject(Error(JSON.stringify(data.error || data.result.exceptionDetails)));
      else resolve(data.result.result.value);
    }
    const timer = setTimeout(() => { remove(); reject(Error('Popup did not respond')); }, 6000);
    cdp.on('Target.receivedMessageFromTarget', onResult);
    cdp.send('Target.sendMessageToTarget', {sessionId, message: JSON.stringify({
      id:1, method:'Runtime.evaluate', params:{expression,returnByValue:true,userGesture:true}
    })}).catch(error => { remove(); reject(error); });
  });
}

let context;
try {
  await mkdir(downloads);
  await mkdir(join(dir,'profile','Default'),{recursive:true});
  await writeFile(join(dir,'profile','Default','Preferences'),JSON.stringify({
    download:{default_directory:downloads,prompt_for_download:false,directory_upgrade:true},
    savefile:{default_directory:downloads}
  }));
  ff('-f','lavfi','-i','color=c=olive:s=180x120','-frames:v','1','photo.jpg');
  ff('-f','lavfi','-i','color=c=pink:s=180x120','-frames:v','1','art.png');
  ff('-f','lavfi','-i','testsrc2=s=160x96:r=10','-f','lavfi','-i','sine=frequency=440',
    '-t','1.2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','clip.mp4');
  ff('-i','clip.mp4','-map','0:v:0','-c','copy','-movflags','+empty_moov+frag_keyframe','-f','mp4','visual.m4s');
  ff('-i','clip.mp4','-map','0:a:0','-c','copy','-movflags','+empty_moov+frag_keyframe','-f','mp4','sound.m4s');
  ff('-i','clip.mp4','-map','0:a:0','-c:a','libmp3lame','song.mp3');
  for (const name of Object.keys(documents)) {
    await writeFile(join(dir,name),await readFile(new URL('./fixtures/' + name,import.meta.url)));
  }
  await writeFile(join(dir,'blocked.pdf'),'<!doctype html><title>Sign in</title><p>This is not a PDF.</p>');
  context = await chromium.launchPersistentContext(join(dir,'profile'), {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, acceptDownloads:true, ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging'], downloadsPath:downloads
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:extension});
  assert.ok(id);
  await context.route('**/*', async route => {
    const u = route.request().url();
    if (u === biliPage) return route.fulfill({contentType:'text/html',body:biliHTML});
    if (u === source) return route.fulfill({contentType:'text/html',body:pageHTML});
    if (!u.startsWith('http')) return route.continue();
    const mediaBase = [cdn,biliCDN].find(base => u.startsWith(base));
    const name = u === fileURL('budget.xlsx') ? 'budget.xlsx' : mediaBase && u.slice(mediaBase.length);
    if (!Object.hasOwn(files,name)) return route.abort();
    const bytes = await readFile(join(dir,name));
    const req = route.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
    const headers = {'Content-Type':files[name], 'Accept-Ranges':'bytes', 'Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'Content-Range,Accept-Ranges,Content-Length'};
    if (req) {
      const start = Number(req[1]), end = Math.min(bytes.length-1,req[2] ? Number(req[2]) : Infinity);
      if (start >= bytes.length) return route.fulfill({status:416,headers:{'Content-Range':'bytes */'+bytes.length}});
      headers['Content-Range']='bytes '+start+'-'+end+'/'+bytes.length;
      return route.fulfill({status:206,headers,body:bytes.subarray(start,end+1)});
    }
    return route.fulfill({headers,body:bytes});
  });
  const tab=context.pages()[0];
  await tab.goto(source);
  const tabs=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const target=tabs.targetInfos.find(t=>t.url===source);
  assert.ok(target);
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:target.browserContextId,eventsEnabled:true});
  const samples = [['photo.jpg','照片'],['art.png','插画'],['clip.mp4','短片'],
    ...['song.mp3',...Object.keys(documents),'blocked.pdf'].map(name=>[name,name]), ['split','投稿视频']];
  for (const [name,label] of [...samples,['viewer','manual.pdf']]) {
    if (name==='split') await tab.goto(biliPage);
    if (name==='viewer') await tab.goto(cdn+'manual.pdf',{waitUntil:'commit'});
    await tab.bringToFront();
    await cdp.send('Extensions.triggerAction',{id,targetId:target.targetId});
    const popup = await until(async () => (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url==='chrome-extension://'+id+'/popup.html'),'action popup');
    const {sessionId} = await cdp.send('Target.attachToTarget',{targetId:popup.targetId,flatten:false});
    const expectedCount = name==='viewer' || name==='split' ? 1 : samples.length-1;
    await until(()=>evalPopup(cdp,sessionId,`!document.querySelector("#refresh")?.disabled && document.querySelectorAll("#items .download").length===${expectedCount}`),'expected resource rows for '+name);
    if (name==='viewer') {
      assert.match(await evalPopup(cdp,sessionId,'document.querySelector("#items").innerText'),/PDF/i);
      console.log('The toolbar recognized the PDF in Chrome’s PDF viewer.');
      continue;
    }
    const [job] = await Promise.all([
      context.waitForEvent('page',{timeout:8000}),
      evalPopup(cdp,sessionId,`document.querySelector('button[aria-label="下载 ${label}"]').click();true`)
    ]);
    await job.waitForURL('chrome-extension://'+id+'/download.html#*',{timeout:8000});
    await job.waitForFunction(() => ['reveal','retry','grant'].some(id=>!document.getElementById(id).hidden),{},{timeout:35_000});
    if (name==='blocked.pdf') {
      assert.equal(await job.locator('#retry').isVisible(),true);
      assert.equal(await job.locator('#reveal').isVisible(),false);
      const saved = await job.evaluate(()=>chrome.downloads.search({filenameRegex:'blocked[.]pdf$'}));
      assert.equal(saved.length,0);
      await job.close();
      continue;
    }
    assert.equal(await job.locator('#reveal').isVisible(),true,await job.locator('#status').innerText()+' '+await job.locator('#detail').innerText());
    const records=await job.evaluate(()=>chrome.downloads.search({state:'complete',limit:20,orderBy:['-startTime']}));
    const completed=records.find(r=>basename(r.filename).includes(label) && r.state==='complete');
    assert.ok(completed,'download record for '+label+'; got '+JSON.stringify(records.map(r=>[r.filename,r.state,r.mime])));
    assert.ok(resolve(completed.filename).startsWith(resolve(downloads)+sep));
    if(name==='clip.mp4' || name==='split'){
      const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',completed.filename]));
      assert.deepEqual(info.streams.map(s=>s.codec_name).sort(),['aac','h264']);
      assert.ok(Number(info.format.duration)>1);
    }else{
      assert.deepEqual(await readFile(completed.filename),await readFile(join(dir,name)));
    }
    if (Object.hasOwn(documents,name) || name==='song.mp3') assert.equal(basename(completed.filename),name);
    if (process.platform === 'darwin' && name !== 'song.mp3') {
      const previews = join(dir,'quicklook');
      await mkdir(previews,{recursive:true});
      execFileSync('/usr/bin/qlmanage',['-t','-s','220','-o',previews,completed.filename],{timeout:15_000,stdio:'pipe'});
      const png = await readFile(join(previews,basename(completed.filename)+'.png'));
      assert.deepEqual([...png.subarray(0,8)],[137,80,78,71,13,10,26,10]);
      console.log('Finder Quick Look thumbnail:',basename(completed.filename),png.length,'bytes');
    }
    console.log('Toolbar → task → downloads.complete:',basename(completed.filename),completed.fileSize,'bytes');
    await job.close();
  }
} finally {
  if(context) await context.close();
  await rm(dir,{recursive:true,force:true});
}
