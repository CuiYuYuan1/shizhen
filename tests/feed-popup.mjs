import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:https';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {evalPopup,until} from './support/toolbar.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension/',import.meta.url));
const profile = await mkdtemp(join(tmpdir(),'shizhen-feed-popup-'));
let ctx, server, releaseDelayed;
try {
  const calls = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm3sAAAAASUVORK5CYII=','base64');
  const html = `<!doctype html>
    <style>*{box-sizing:border-box}html{overflow-anchor:none}body{margin:0}article,#tail{height:100vh}img{width:320px;height:200px}</style>
    <main><div id="tail"></div></main><script>
    let count=0;
    function appendPost(){
      const id=String(++count);
      const article=document.createElement('article');
      article.dataset.testid='tweet';
      article.innerHTML='<a href="/demo/status/'+id+'"><time>time</time></a><p data-testid="tweetText">Card '+id+'</p><nav role="navigation"><div role="tablist" data-testid="ScrollSnap-List"><a href="/demo/status/'+id+'/photo/1"><img src="https://pbs.twimg.com/media/photo'+id+'.png"></a></div></nav>';
      tail.before(article);
    }
    appendPost();
    addEventListener('scroll',()=>{if(scrollY>=(count-0.5)*innerHeight)appendPost()});
    </script>`;
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-keyout',join(profile,'key.pem'),'-out',join(profile,'cert.pem')],{stdio:'ignore'});
  let delayId, removedPhoto;
  server=createServer({key:await readFile(join(profile,'key.pem')),cert:await readFile(join(profile,'cert.pem'))},(req,res)=>{
    const url=new URL(req.url,'https://'+req.headers.host);
    if(url.hostname==='cdn.syndication.twimg.com'){
      const id=url.searchParams.get('id');
      calls.push(id);
      const answer=()=>res.writeHead(200,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*'}).end(
        JSON.stringify({id_str:id,mediaDetails:id===removedPhoto ? [] : [{type:'photo',media_url_https:'https://pbs.twimg.com/media/photo'+id+'.png',
          ...(id==='2' && {original_info:{width:2048,height:1365}})}]}));
      if(id===delayId)releaseDelayed=answer; else answer();
    }else if(url.hostname==='pbs.twimg.com')res.writeHead(200,{'Content-Type':'image/png'}).end(png);
    else res.writeHead(200,{'Content-Type':'text/html'}).end(html);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const maps=['x.com','pbs.twimg.com','cdn.syndication.twimg.com'].map(h=>'MAP '+h+' 127.0.0.1:'+server.address().port);
  ctx = await chromium.launchPersistentContext(join(profile,'chrome'),{
    executablePath:process.env.CHROME_BIN || undefined,channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true,viewport:{width:900,height:600},ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules='+maps.join(',')]
  });
  const cdp = await ctx.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:extension});
  const tab=ctx.pages()[0]; await tab.goto('https://x.com/home');
  const source=(await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]})).targetInfos.find(t=>t.url===tab.url());
  let target,sessionId;
  const read=expression=>evalPopup(cdp,sessionId,expression);
  const card=async n=>until(()=>read(`document.querySelector('#media')?.getAttribute('aria-busy')==='false' && document.querySelector('#page-title')?.textContent==='Card ${n}' && !!document.querySelector('#items img[src*="/photo${n}.png"]')`),'toolbar shows only current card '+n);
  async function open(){
    await cdp.send('Extensions.triggerAction',{id,targetId:source.targetId});
    target=await until(async()=>(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url==='chrome-extension://'+id+'/popup.html'),'action popup');
    ({sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:false}));
  }
  async function next(n) {
    await tab.evaluate(n=>scrollTo(0,(n-1)*innerHeight),n);
    await tab.waitForFunction(n=>document.querySelectorAll('article').length===n,n);
  }
  await open(); await card(1);
  const metadata = () => read("document.querySelector('#items .meta').textContent");
  assert.match(await metadata(), /原图 · 尺寸未知/, 'a 1px preview does not measure the selected original');
  await next(2); await card(2);
  assert.match(await metadata(), /原图 · 2048 × 1365 像素/, 'use the size reported for the selected photo');
  await tab.evaluate(()=>{
    const unrelated=document.createElement('a');
    unrelated.href='/help';
    document.body.append(unrelated);
  });
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.deepEqual(calls,['1','2'],'unrelated changes do not repeat a lookup');
  await read("document.querySelector('#recent-view').click();true");
  await next(3);
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.deepEqual(calls,['1','2'],'recent saves do not scan the background feed');
  await read("document.querySelector('#current-view').click();true"); await card(3);
  const displayed = 'window.displayedCards';
  await read(`${displayed}=[];new MutationObserver(()=>${displayed}.push(document.querySelector('#page-title').textContent)).observe(document.querySelector('#page-title'),{childList:true});true`);
  delayId='4';
  await next(4); await until(()=>releaseDelayed,'pending API call for card 4');
  await next(5); releaseDelayed();
  await card(5);
  assert.ok(!(await read(displayed)).includes('Card 4'),'a slow request cannot replace the visible post');
  await cdp.send('Target.closeTarget',{targetId:target.targetId});
  await next(6);
  await new Promise(resolve=>setTimeout(resolve,450));
  assert.deepEqual(calls,['1','2','3','4','5']);
  await open(); await card(6);
  assert.deepEqual(calls,['1','2','3','4','5','6']);
  // Removal inside the carousel has no scroll or image-load event.
  await new Promise(resolve=>setTimeout(resolve,450));
  removedPhoto='6';
  await tab.locator('article').last().locator('nav a').evaluate(link=>link.remove());
  await until(()=>read("document.querySelector('#page-title').textContent==='Card 6' && document.querySelector('#media').getAttribute('aria-busy')==='false' && !document.querySelector('#items img')"),'removed photo disappears from the open toolbar');
  console.log('The open action follows dynamically loaded feed posts. Reopening after scrolling scans the current post once.');
} finally {
  await ctx?.close();
  server?.closeAllConnections();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await rm(profile,{recursive:true,force:true});
}
