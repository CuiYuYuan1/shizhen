import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {evalPopup,until} from './support/toolbar.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(join(tmpdir(),'shizhen-feed-inline-'));
const downloads = join(dir,'downloads');
const pages = ['https://tieba.baidu.com/f?kw=sample','https://www.zhihu.com/','https://x.com/home'];
const images = ['red','lime','blue','yellow'].map((color,i) => execFileSync('ffmpeg',['-nostdin','-v','error',
  '-f','lavfi','-i','color='+color+':s='+(180+i*40)+'x120','-frames:v','1','-f','image2pipe','-c:v','png','-']));
const pngFiles={'/a.png':images[1],'/b.png':images[2],'/medium.png':images[1],'/full.png':images[2],'/second.png':images[3]};
async function checkFile(filename,expected) {
  const bytes=await readFile(filename);
  const size=png=>[png.readUInt32BE(16),png.readUInt32BE(20)];
  assert.deepEqual(size(bytes),size(expected),'saved PNG dimensions');
  assert.ok(bytes.equals(expected),'saved PNG bytes must match the selected rendition');
}
function feed(host) {
  const x = host === 'x.com';
  const card = x ? '<article id="card" data-testid="tweet"><a href="/test/status/201"><time>Today</time></a><nav role="navigation"><div data-testid="ScrollSnap-SwipeableList"><div data-testid="ScrollSnap-List" role="tablist"><figure><a role="link" href="/test/status/201/photo/1"><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/a.png?name=small"></div></a></figure></div></div></nav></article>' :
    host==='www.zhihu.com' ? '<div id="card" class="TopstoryItem"><img src="/thumb.png" data-actualsrc="/a.png"></div>' :
    '<div class="feed-list-container"><div class="virtual-list-item"><div id="card" class="thread-card virtual-list-item"><div class="thread-card-wrapper">'+
    '<a class="thread-content-link" href="/p/201?fr=frs"><div class="thread-link-zone"><div class="thread-title"><span class="tb-richtext">风景.pdf</span></div></div>'+
    '<div class="image-card-with-fallback thread-image"><div class="image-list-item lazy-img-wrapper"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" data-src="/a.png"></div></div></a></div></div></div></div>';
  return '<!doctype html><meta charset="utf-8"><title>社区信息流</title><style>main{margin:auto;width:400px} #card{height:220px}img{width:200px;height:120px}section{height:130vh}</style>'+
    '<main><section>第一页</section><div id="next">加载更多</div><section></section></main><script>'+
    'const next=document.getElementById("next");const observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){'+
    'next.insertAdjacentHTML("beforebegin",'+JSON.stringify(card)+');observer.disconnect()}});observer.observe(next);</script>';
}
const qualityPage = '<meta charset="utf-8"><title>多档图片</title><main><article>'+
  '<figure id="first"><a href="/medium.png"><img src="/thumb.png" data-original="/full.png" alt="日出"></a></figure>'+
  '<figure><img src="/thumb.png" srcset="/thumb.png 180w, /second.png 300w" sizes="150px" alt="日落"></figure></article></main>';
let context,server;
try {
  await mkdir(downloads);
  await mkdir(join(dir,'profile','Default'),{recursive:true});
  await writeFile(join(dir,'profile','Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
  server = createServer({key:await readFile(join(dir,'key.pem')),cert:await readFile(join(dir,'cert.pem'))},(req,res)=>{
    const path = new URL(req.url,'https://'+req.headers.host).pathname;
    if (path.endsWith('.png')) {
      const image = pngFiles[path.replace('/media/','/')] || images[0];
      res.writeHead(200,{'Content-Type':'image/png','Access-Control-Allow-Origin':'*'}).end(image);
    } else if (path === '/quality') res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(qualityPage);
    else if (['/','/f','/home'].includes(path)) res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(feed(req.headers.host));
    else res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const hosts=[...pages.map(u=>new URL(u).hostname),'pbs.twimg.com'];
  const maps=hosts.map(host=>'MAP '+host+' 127.0.0.1:'+server.address().port).join(',');
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    executablePath:process.env.CHROME_BIN || undefined,channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true,ignoreDefaultArgs:['--disable-extensions'],acceptDownloads:true,downloadsPath:downloads,
    viewport:{width:900,height:700},args:['--enable-unsafe-extension-debugging','--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules='+maps]
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:fileURLToPath(new URL('../extension/',import.meta.url))});
  const worker = await until(()=>context.serviceWorkers().find(w=>w.url().startsWith('chrome-extension://'+id+'/')),'extension ready');
  const page=context.pages()[0];
  await page.goto(pages[0]);
  const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const tab=targetInfos.find(t=>t.url===page.url());
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:tab.browserContextId});
  let count=0;
  async function checkSave(card,expected) {
    await card.locator('img').hover();
    await card.getByRole('button',{name:'下载这张图片',exact:true}).click({timeout:4500});
    await card.getByRole('button',{name:'显示文件',exact:true}).waitFor();
    ++count;
    const entries=await worker.evaluate(()=>chrome.downloads.search({state:'complete',orderBy:['-startTime']}));
    assert.equal(entries.length,count);
    await checkFile(entries[0].filename,expected);
  }
  for (const url of pages) {
    if (page.url()!==url) await page.goto(url);
    const card=page.locator('#card');
    assert.equal(await card.count(),0);
    await page.mouse.wheel(0,900);
    await card.waitFor();
    await checkSave(card,images[1]);
    const x = new URL(url).host==='x.com';
    await card.evaluate((el,isX)=>{
      if(isX){
        el.querySelector('time').parentElement.href='/test/status/202';
        el.querySelector('figure a').href='/test/status/202/photo/1';
        el.querySelector('img').src='https://pbs.twimg.com/media/b.png?name=small';
      } else {
        const img=el.querySelector('img');
        if (el.matches('.thread-card')) {
          el.querySelector('a.thread-content-link').href='/p/202?fr=frs';
          img.dataset.src='/b.png';
        } else img.setAttribute('data-actualsrc','/b.png');
      }
    },x);
    await checkSave(card,images[2]);
    const [workbench]=await Promise.all([context.waitForEvent('page'),card.getByRole('button',{name:'做同款',exact:true}).click()]);
    await workbench.locator('#description').filter({hasText:/260 × 120/}).waitFor();
    await workbench.close();
    assert.equal(page.url(),url);
  }
  // The displayed thumbnail, linked intermediate rendition and declared original differ.
  await page.goto('https://www.zhihu.com/quality');
  await page.locator('#first img').evaluate(img=>img.decode());
  assert.equal(await page.locator('figure').nth(1).locator('img').evaluate(img=>new URL(img.currentSrc).pathname),'/thumb.png');
  await checkSave(page.locator('#first'),images[2]);

  await cdp.send('Extensions.triggerAction',{id,targetId:tab.targetId});
  const popup=await until(async()=>(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url==='chrome-extension://'+id+'/popup.html'),'toolbar');
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:popup.targetId,flatten:false});
  const read=expression=>evalPopup(cdp,sessionId,expression);
  await until(()=>read("document.querySelector('#items .download .button-caption')?.textContent==='重新下载'"),'toolbar recognizes the inline original');
  assert.deepEqual(await read("[...document.querySelectorAll('#items .label')].map(el=>el.textContent)"),['日出','日落']);
  async function checkToolbarSave(action,expected) {
    await read(action+'.click();true');
    ++count;
    const saved=await until(async()=>{
      const items=await worker.evaluate(()=>chrome.downloads.search({state:'complete',orderBy:['-startTime']}));
      return items.length===count && items[0];
    },'toolbar download complete');
    await checkFile(saved.filename,expected);
  }
  await checkToolbarSave("document.querySelector('#items .download')",images[2]);
  await checkToolbarSave("document.querySelector('#download-all')",images[3]);
  console.log('Original bytes verified from inline, toolbar and batch downloads of multi-rendition images.');
  console.log('Rolling feeds: appended cards appeared without a reload on Tieba, Zhihu and X. Recycled image slots saved the current original and opened the matching remix preview.');
} finally {
  await context?.close();server?.closeAllConnections();
  if (server?.listening) await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
