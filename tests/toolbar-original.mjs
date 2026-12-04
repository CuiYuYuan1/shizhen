import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {until} from './support/toolbar.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const extension=fileURLToPath(new URL('../extension/',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'shizhen-original-'));
const downloads=join(dir,'downloads');
let webp;
const server=createServer((req,res)=>{
  if (new URL(req.url,'http://localhost').pathname!=='/photo.webp' || !webp) {res.writeHead(404).end();return;}
  res.writeHead(200,{'Content-Type':'image/webp','Content-Length':webp.length,'Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}).end(webp);
});

let context;
try {
  await mkdir(downloads);
  const profile=join(dir,'profile');
  await mkdir(join(profile,'Default'),{recursive:true});
  await writeFile(join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  context=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.CHROME_BIN||undefined,channel:process.env.CHROME_BIN?undefined:'chromium',
    headless:true,downloadsPath:downloads,acceptDownloads:true,
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extension});
  const popup=context.pages()[0];
  await popup.goto('chrome-extension://'+id+'/popup.html');
  // Chromium encodes the static WebP sample, so the test needs no image tools.
  webp=Buffer.from(await popup.evaluate(async()=>{
    const canvas=new OffscreenCanvas(96,64), ctx=canvas.getContext('2d');
    ctx.fillStyle='#2a7';ctx.fillRect(0,0,96,64);ctx.fillStyle='#fff';ctx.fillRect(20,16,40,24);
    const blob=await canvas.convertToBlob({type:'image/webp',quality:0.9});
    return [...new Uint8Array(await blob.arrayBuffer())];
  }));
  assert.equal(webp.subarray(8,12).toString(),'WEBP');
  const targets=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const tab=targets.targetInfos.find(t=>t.url===popup.url());
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:tab.browserContextId});
  const worker=await until(()=>context.serviceWorkers().find(w=>w.url().startsWith('chrome-extension://'+id+'/')),'service worker');
  const completed=()=>worker.evaluate(async()=>(await chrome.downloads.search({state:'complete',orderBy:['startTime']})).map(d=>({id:d.id,filename:d.filename})));

  await popup.locator('summary').click();
  await popup.locator('#post-link').fill('http://127.0.0.1:'+server.address().port+'/photo.webp');
  await popup.getByRole('button',{name:'识别',exact:true}).click();
  const caption=popup.locator('#items .download .button-caption');
  const original=popup.getByRole('button',{name:'保存原格式',exact:true});
  await until(async()=>await caption.textContent()==='下载','row ready');
  // By default a static WebP keeps its own format and needs no second copy.
  await popup.locator('#items .download').click();
  await until(async()=>await caption.textContent()==='重新下载' && (await completed()).length===1,'WebP saved as is');
  const [kept]=await completed();
  assert.ok(kept.filename.endsWith('.webp'));
  assert.deepEqual(await readFile(kept.filename),webp);
  assert.equal(await original.isVisible(),false);
  // With PNG chosen in the settings, the toolbar converts and offers the original as an extra copy.
  await worker.evaluate(()=>chrome.storage.local.set({shizhenSettings:{imageFormat:'png'}}));
  await popup.locator('#items .download').click();
  await until(async()=>(await completed()).length===2,'converted PNG saved');
  await original.waitFor();
  await original.click();
  await until(async()=>(await completed()).length===3,'original WebP saved');
  // The button also hides while the job runs. Check it only after the original job has settled.
  await until(()=>worker.evaluate(async()=>Object.values((await chrome.storage.session.get('toolbarDownloads-regular'))
    ['toolbarDownloads-regular']||{}).some(state=>state.phase==='done'&&state.variant==='original')),'original job settled');
  await until(async()=>await caption.textContent()==='重新下载' && await popup.locator('#items .row-progress').isHidden(),'row settled');
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(await original.isVisible(),false,'保存原格式完成后按钮应隐藏');
  const [,png,source]=await completed();
  assert.ok(png.filename.endsWith('.png'));
  assert.ok(source.filename.endsWith('.webp'));
  assert.deepEqual(await readFile(source.filename),webp);

  // 「显示文件」keeps pointing at the usual export, and 「重新下载」saves that export again.
  await popup.evaluate(()=>{window.shown=[];chrome.downloads.show=async id=>{window.shown.push(id);};});
  await popup.getByRole('button',{name:/^在文件夹中显示/}).click();
  assert.deepEqual(await popup.evaluate(()=>window.shown),[png.id]);
  await popup.locator('#items .download').click();
  await until(async()=>(await completed()).length===4,'second export saved');
  const fourth=(await completed())[3];
  assert.ok(fourth.filename.endsWith('.png'),'重新下载应保存常规导出，而不是再存一份原格式');
  await until(async()=>await caption.textContent()==='重新下载','row settles');
  assert.equal(await original.isVisible(),true,'新的常规导出完成后可再保存一次原格式');
  console.log('工具栏原格式通过：默认保留 WebP；设为 PNG 后，保存原格式后按钮隐藏，显示文件指向 PNG，重新下载保存 PNG 而不是 WebP。');
} finally {
  await context?.close();
  server.close();
  await rm(dir,{recursive:true,force:true});
}
