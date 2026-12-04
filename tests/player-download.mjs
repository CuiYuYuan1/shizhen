import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {evalPopup,showButtonsEverywhere,until} from './support/toolbar.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'shizhen-configured-player-'));
const profile=join(dir,'profile'), downloads=join(dir,'downloads');
const clips=[{id:'first',width:160,seconds:1},{id:'second',width:240,seconds:2}];
const files=new Map();
const html='<meta charset="utf-8"><title>播放列表</title><main>'+
  clips.map(({id})=>`<div class="dplayer" title="${id}" data-config='{"video":{"url":"/media/${id}.mp4"}}'>
    <video width="320" height="160" muted preload="auto" title="${id}" data-preview="/display/${id}"></video></div>`).join('')+
  '</main><script>for(const video of document.querySelectorAll("video")) fetch(video.dataset.preview)'+
  '.then(r=>r.blob()).then(blob=>{video.src=URL.createObjectURL(blob)});</script>';
const server=createServer((req,res)=>{
  if(req.url==='/') { res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html); return; }
  const bytes=files.get(req.url);
  if(bytes) res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':bytes.length}).end(bytes);
  else res.writeHead(404).end();
});
let context;
try {
  for(const {id,width,seconds} of clips){
    const file=join(dir,id+'.mp4');
    execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',`testsrc2=s=${width}x96:r=12:d=${seconds}`,
      '-f','lavfi','-i',`sine=frequency=440:duration=${seconds}`,'-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file]);
    const bytes=await readFile(file);
    files.set('/display/'+id,bytes);
    files.set('/media/'+id+'.mp4',bytes);
  }
  await Promise.all([mkdir(join(profile,'Default'),{recursive:true}),mkdir(downloads)]);
  await writeFile(join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  context=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.CHROME_BIN || undefined,channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true,acceptDownloads:true,downloadsPath:downloads,ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:fileURLToPath(new URL('../extension/',import.meta.url))});
  const worker=await showButtonsEverywhere(context,id,{inlineDisplay:'hover'});
  const tab=context.pages()[0];
  await tab.goto('http://127.0.0.1:'+server.address().port+'/');
  await tab.waitForFunction(()=>[...document.querySelectorAll('video')].every(v=>v.currentSrc.startsWith('blob:') && v.readyState>=2));
  const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const source=targetInfos.find(t=>t.url===tab.url());
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:source.browserContextId});

  async function checkFile(clip,previousId) {
    const saved=await until(()=>worker.evaluate(async previousId=>(await chrome.downloads.search({state:'complete'}))
      .find(d=>d.id!==previousId && d.byExtensionId===chrome.runtime.id),previousId),'completed '+clip.id+' download');
    const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',saved.filename]));
    assert.deepEqual(probe.streams.map(s=>s.codec_name).sort(),['aac','h264']);
    assert.equal(probe.streams.find(s=>s.codec_type==='video').width,clip.width);
    assert.ok(Math.abs(Number(probe.format.duration)-clip.seconds)<0.2,'full duration of '+clip.id);
    return saved.id;
  }

  await cdp.send('Extensions.triggerAction',{id,targetId:source.targetId});
  const popup=await until(async()=>(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url==='chrome-extension://'+id+'/popup.html'),'toolbar popup');
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:popup.targetId,flatten:false});
  const read=expression=>evalPopup(cdp,sessionId,expression);
  await until(()=>read('document.querySelectorAll("#items .media-row .download:not([disabled])").length===2'),'two configured players');
  await read('document.querySelector("#items .media-row .download").click();true');
  const firstId=await checkFile(clips[0],null);
  await cdp.send('Target.closeTarget',{targetId:popup.targetId});
  await tab.locator('video[title=second]').hover();
  await tab.getByRole('button',{name:'下载这个视频',exact:true}).click();
  await checkFile(clips[1],firstId);
  assert.equal(context.pages().length,1,'both downloads stay on the original page');
  console.log('播放器配置识别通过：真实工具栏和第二个播放器的悬停下载分别保存了正确的独立音画文件。');
} finally {
  await context?.close();
  server.closeAllConnections();
  if(server.listening) await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
