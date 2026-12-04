import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {showButtonsEverywhere,until} from './support/toolbar.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const source=fileURLToPath(new URL('../extension/',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'shizhen-ext-reload-'));
const ext=join(dir,'extension'), profile=join(dir,'profile'), downloads=join(dir,'downloads');
const post='https://x.com/example/status/8181', videoURL='https://video.twimg.com/ext_tw_video/81/vid/clip.mp4';
let context,server;
try {
  await mkdir(ext); await mkdir(downloads);
  // Optional released ZIP exercises migration from an actual earlier build. The default exercises unpacked reloads.
  const previous=process.env.SHIZHEN_PREVIOUS_ZIP;
  if(previous) execFileSync('unzip',['-q',previous,'-d',ext]);
  else await cp(source,ext,{recursive:true});
  await mkdir(join(profile,'Default'),{recursive:true});
  await writeFile(join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}));
  const clipPath=join(dir,'reference.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=s=224x128:r=10:d=2',
    '-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',clipPath]);
  const clip=await readFile(clipPath);
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
  const cert=await readFile(join(dir,'cert.pem'));
  const spki=createHash('sha256').update(new X509Certificate(cert).publicKey.export({type:'spki',format:'der'})).digest('base64');
  const player='<video muted controls width="224" height="128" src="'+videoURL+'"></video>';
  const html='<meta charset="utf-8"><title>测试帖子</title><article><a href="/example/status/8181"><time>12:00</time></a>'+
    '<figure id="selected">'+player+'</figure></article><textarea aria-label="草稿"></textarea>';
  let navigations=0;
  server=createServer({key:await readFile(join(dir,'key.pem')),cert},(req,res)=>{
    const url=new URL(req.url,'https://'+req.headers.host);
    const headers={'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'};
    if(url.href===post){navigations++;res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'}).end(html);return;}
    if(url.pathname==='/tweet-result'){
      res.writeHead(200,{...headers,'Content-Type':'application/json'}).end(JSON.stringify({id_str:'8181',mediaDetails:[
        {type:'video',media_url_https:'https://pbs.twimg.com/ext_tw_video_thumb/81/poster.jpg',video_info:{
          variants:[{content_type:'video/mp4',bitrate:1000,url:videoURL}]}}]}));return;
    }
    if(url.href===videoURL){
      const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      const start=range?Number(range[1]):0, end=range?.[2]?Math.min(Number(range[2]),clip.length-1):clip.length-1;
      if(start>end){res.writeHead(416).end();return;}
      if(range)headers['Content-Range']='bytes '+start+'-'+end+'/'+clip.length;
      res.writeHead(range?206:200,{...headers,'Accept-Ranges':'bytes','Content-Type':'video/mp4','Content-Length':end-start+1})
        .end(clip.subarray(start,end+1));return;
    }
    res.writeHead(404).end();
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const hosts=['x.com','cdn.syndication.twimg.com','video.twimg.com','pbs.twimg.com']
    .map(host=>'MAP '+host+' 127.0.0.1:'+server.address().port).join(',');
  context=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.CHROME_BIN || undefined,channel:process.env.CHROME_BIN?undefined:'chromium',
    headless:true,ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:downloads,
    args:['--enable-unsafe-extension-debugging','--no-proxy-server','--host-resolver-rules='+hosts,'--ignore-certificate-errors-spki-list='+spki]
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:ext});
  await showButtonsEverywhere(context,id);
  const site=context.pages()[0];
  await site.goto(post);
  const postRemix=site.getByRole('button',{name:'做同款',exact:true});
  await postRemix.waitFor();
  await site.getByRole('textbox',{name:'草稿'}).fill('保留我的草稿');
  await site.evaluate(()=>{ window.originalVideo=document.querySelector('video'); });
  const target=(await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]})).targetInfos.find(t=>t.url===post);
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:target.browserContextId});
  const manager=await context.newPage();
  await manager.goto('chrome://extensions/?id='+id);
  const dev=manager.locator('extensions-toolbar #devMode');
  if(!await dev.evaluate(el=>el.checked)) await dev.click();
  async function reloadExtension() {
    const worker=context.waitForEvent('serviceworker',w=>w.url()==='chrome-extension://'+id+'/inline-worker.js');
    await manager.locator('extensions-detail-view #dev-reload-button:visible').click();
    return await worker;
  }
  const invalidated=/Extension context invalidated|Cannot read properties of undefined \(reading 'sendMessage'\)/i;
  if(previous) {
    await reloadExtension();
    await postRemix.click();
    const error=site.getByRole('status').filter({hasText:invalidated});
    await error.waitFor();
    console.log('已复现旧版原帖按钮失效：' + await error.textContent());
    await cp(source,ext,{recursive:true});
  }
  async function reconnected() {
    const worker=await reloadExtension();
    // Wait for installation to finish without granting activeTab or injecting anything via the popup.
    await until(()=>worker.evaluate(async url=>{
      const [tab]=await chrome.tabs.query({url});
      return tab && chrome.tabs.sendMessage(tab.id,{type:'inline-ready'},{frameId:0}).catch(()=>false);
    },post),'the new context responds inside the existing post');
    return worker;
  }
  const worker=await reconnected();
  await site.bringToFront();
  // The original document and player, including playback state and a draft, must survive updating.
  await postRemix.waitFor();
  assert.equal(await site.getByRole('textbox',{name:'草稿'}).inputValue(),'保留我的草稿');
  assert.equal(await site.evaluate(()=>window.originalVideo===document.querySelector('video')),true);
  if(previous) await site.getByRole('status').filter({hasText:invalidated}).waitFor({state:'hidden'});
  assert.equal(await postRemix.count(),1);
  async function openWorkbench(button) {
    await button.click();
    const prefix='chrome-extension://'+id+'/remix.html#remix-';
    return until(async()=>{
      const error=await site.locator('[role=status]:visible').allTextContents();
      assert.ok(!error.some(message=>message.trim()),'inline error: '+error.join(' '));
      return context.pages().find(page=>page.url().startsWith(prefix));
    },'one click opens the workbench');
  }
  const remix=await openWorkbench(postRemix);
  await remix.waitForURL('chrome-extension://'+id+'/remix.html#remix-*');
  await remix.locator('#description').filter({hasText:'视频时长 2.00 秒'}).waitFor();
  const expectedTabs=context.pages().filter(p=>p.url().includes('/remix.html'));
  assert.deepEqual(expectedTabs,[remix],'one real click must open exactly one workbench');
  await remix.close();
  await site.getByRole('button',{name:'下载这个视频',exact:true}).click();
  await site.getByRole('button',{name:'显示文件',exact:true}).waitFor();
  const files=await worker.evaluate(()=>chrome.downloads.search({state:'complete'}));
  assert.equal(files.length,1);
  assert.equal(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=p=0',files[0].filename],{encoding:'utf8'}).trim(),'224,128');
  await site.evaluate(html=>document.querySelector('article').insertAdjacentHTML('beforeend','<figure id="next">'+html+'</figure>'),player);
  await until(async()=>await postRemix.count()===2,'second dynamic player with exactly one fresh control');
  await reconnected();
  assert.equal(await postRemix.count(),2);
  await site.bringToFront();
  const nextWorkbench=await openWorkbench(site.locator('#next').getByRole('button',{name:'做同款',exact:true}));
  await nextWorkbench.locator('#description').filter({hasText:'视频时长 2.00 秒'}).waitFor();
  assert.equal(context.pages().filter(p=>p.url().includes('/remix.html')).length,1);
  await nextWorkbench.close();
  assert.equal(await site.evaluate(()=>window.originalVideo===document.querySelector('video')),true);
  assert.equal(navigations,1);
  assert.equal(await site.getByRole('textbox',{name:'草稿'}).inputValue(),'保留我的草稿');
  console.log('真实 Chrome 在未刷新 X 原帖时重载扩展；一次点击正确打开 2 秒视频工作台，下载成功，动态播放器各只有一组按钮。');
} finally {
  await context?.close();
  if(server){server.closeAllConnections();await new Promise(done=>server.close(done));}
  await rm(dir,{recursive:true,force:true});
}
