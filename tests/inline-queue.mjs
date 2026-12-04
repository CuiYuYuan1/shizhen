import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {showButtonsEverywhere,until} from './support/toolbar.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const extension=fileURLToPath(new URL('../extension/',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'shizhen-inline-queue-'));
const downloads=join(dir,'downloads');
const pdf=await readFile(new URL('./fixtures/manual.pdf',import.meta.url));
const names=['a.pdf','b.pdf','c.pdf'];
const requests=new Map(), held=new Map();
let serveInFull=new Set();
const page='<!doctype html><meta charset="utf-8"><title>排队测试</title><main><article>'+
  names.map(name=>'<p id="'+name[0]+'"><a href="/'+name+'">文件'+name[0].toUpperCase()+'</a></p>').join('')+'</article></main>';
const server=createServer((req,res)=>{
  const name=new URL(req.url,'http://localhost').pathname.slice(1);
  if (!name) {res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page);return;}
  if (!names.includes(name)) {res.writeHead(404).end();return;}
  requests.set(name,(requests.get(name)||0)+1);
  res.writeHead(200,{'Access-Control-Allow-Origin':'*','Content-Type':'application/pdf','Content-Length':pdf.length,'Cache-Control':'no-store'});
  if (serveInFull.has(name)) {res.end(pdf);return;}
  // Hold the transfer halfway, as a slow CDN would.
  res.write(pdf.subarray(0,pdf.length>>1));
  const entry={res,closed:false};
  held.set(name,entry);
  res.once('close',()=>{entry.closed=true;});
});

let context;
try {
  await mkdir(downloads);
  const profile=join(dir,'profile');
  await mkdir(join(profile,'Default'),{recursive:true});
  await writeFile(join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  context=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.CHROME_BIN||undefined,channel:process.env.CHROME_BIN?undefined:'chromium',
    headless:true,downloadsPath:downloads,acceptDownloads:true,
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extension});
  await showButtonsEverywhere(context,id);
  const tab=context.pages()[0];
  await tab.goto(origin+'/');
  const targets=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const source=targets.targetInfos.find(t=>t.url===tab.url());
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:source.browserContextId});
  const worker=await until(()=>context.serviceWorkers().find(w=>w.url().startsWith('chrome-extension://'+id+'/')),'service worker');
  const button=(row,name)=>tab.locator('#'+row).getByRole('button',{name,exact:true});
  const main=row=>tab.locator('#'+row+' button[aria-label]:not(.remix)');
  const label=row=>main(row).getAttribute('aria-label');
  const detail=row=>main(row).getAttribute('title');

  for (const row of ['a','b','c']) {
    await button(row,'下载这个文档').click();
    await button(row,'保存中…').waitFor();
  }
  await until(()=>held.has('a.pdf') && held.has('b.pdf'),'two transfers start');
  await new Promise(resolve=>setTimeout(resolve,800));
  assert.equal(requests.has('c.pdf'),false,'第三个网页下载应在队列中等待');

  // A queued save stops before it ever reaches the server.
  await button('c','取消').click();
  await button('c','重试下载').waitFor();
  assert.equal(await detail('c'),'已取消保存。');
  assert.equal(requests.has('c.pdf'),false);

  // The toolbar shows the page's transfer instead of starting a second one.
  const popup=await context.newPage();
  await popup.goto('chrome-extension://'+id+'/popup.html');
  await popup.locator('summary').click();
  await popup.locator('#post-link').fill(origin+'/a.pdf');
  await popup.getByRole('button',{name:'识别',exact:true}).click();
  const caption=()=>popup.locator('#items .download .button-caption').textContent();
  await until(async()=>/^(?:下载 \d+%|正在下载|排队中)$/.test(await caption()),'toolbar row shows the inline transfer');
  assert.equal(await popup.locator('#items .download').isDisabled(),true);
  assert.equal(requests.get('a.pdf'),1);
  await popup.close();
  await tab.bringToFront();

  // A running save is aborted, and the server sees the connection close.
  await button('b','取消').click();
  await button('b','重试下载').waitFor();
  await until(()=>held.get('b.pdf')?.closed,'server observes the cancelled transfer');
  assert.equal(await label('a'),'保存中…');

  // If the background document disappears, the page notices within one check interval.
  await worker.evaluate(()=>chrome.offscreen.closeDocument());
  await button('a','重试下载').waitFor({timeout:25000});
  assert.match(await detail('a'),/后台下载已中断/);

  serveInFull=new Set(names);
  await button('a','重试下载').click();
  await button('a','显示文件').waitFor();
  const saved=await worker.evaluate(async()=>(await chrome.downloads.search({state:'complete'})).map(d=>d.filename));
  assert.equal(saved.length,1);
  assert.ok(saved[0].endsWith('a.pdf'));
  assert.deepEqual(await readFile(saved[0]),pdf);
  assert.equal(requests.get('a.pdf'),2);
  console.log('网页按钮排队通过：同时最多两项，排队中和传输中都可取消，工具栏复用同一任务，后台文档消失后按钮在一次检查内恢复，重试保存完整文件。');
} finally {
  await context?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
