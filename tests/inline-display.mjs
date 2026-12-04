import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {until} from './support/toolbar.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const extension=fileURLToPath(new URL('../extension/',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'shizhen-inline-display-'));
const downloads=join(dir,'downloads');
const photo=execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc=s=480x300','-frames:v','1','-f','image2pipe','-c:v','mjpeg','-']);
const page='<!doctype html><meta charset="utf-8"><title>商品页</title><style>body{margin:0;font:14px sans-serif}main{padding:40px}'+
  'img{display:block;width:360px;height:225px;margin:0 0 40px}</style><main><article><h1>商品</h1>'+
  '<img id="first" src="/one.jpg" alt="商品图"><a id="link" href="/detail"><img id="second" src="/two.jpg" alt="细节图"></a>'+
  '</article></main>';
const server=createServer((req,res)=>{
  if (req.url==='/') {res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page);return;}
  res.writeHead(200,{'Content-Type':'image/jpeg','Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}).end(photo);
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
    headless:true,downloadsPath:downloads,acceptDownloads:true,viewport:{width:900,height:900},
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extension});
  const worker=await until(()=>context.serviceWorkers().find(w=>w.url().startsWith('chrome-extension://'+id+'/')),'service worker');
  const settings=value=>worker.evaluate(v=>chrome.storage.local.set({shizhenSettings:v}),value);
  const tab=context.pages()[0];
  await tab.goto(origin+'/');
  const targets=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const source=targets.targetInfos.find(t=>t.url===tab.url());
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:source.browserContextId});
  const hosts=()=>tab.evaluate(()=>document.querySelectorAll('span[data-shizhen-inline]').length);
  // Both hosts sit in the same article, so pair each image with its host through the CSS anchor name.
  const view=selector=>tab.evaluate(selector=>{
    const image=document.querySelector(selector);
    const anchor=image.style.getPropertyValue('anchor-name').split(',').map(n=>n.trim()).find(n=>n.startsWith('--shizhen-media-'));
    const host=anchor && [...document.querySelectorAll('span[data-shizhen-inline]')].find(h=>h.style.getPropertyValue('position-anchor')===anchor);
    if (!host || host.hidden) return null;
    host.dataset.testFor=image.id;
    const controls=host.shadowRoot.querySelector('.controls');
    const main=host.shadowRoot.querySelector('button[aria-label]:not(.remix)');
    return {shown:host.hasAttribute('data-shown'),visibility:getComputedStyle(controls).visibility,
      icon:main.hasAttribute('data-icon'),label:main.getAttribute('aria-label'),
      text:getComputedStyle(main.querySelector('.text')).display};
  },selector);
  const center=async selector=>{const box=await tab.locator(selector).boundingBox();return [box.x+box.width/2,box.y+box.height/2];};

  // A site outside the supported list shows no buttons until the user turns it on.
  await new Promise(resolve=>setTimeout(resolve,1200));
  assert.equal(await hosts(),0,'未开启的普通网站不应插入按钮');
  await settings({inlineSites:{[origin]:true}});
  await until(()=>view('#first'),'buttons after enabling the site');
  assert.deepEqual(await view('#first'),{shown:false,visibility:'hidden',icon:true,label:'下载这张图片',text:'none'});

  // Hovering the media reveals compact controls; leaving hides them after a short delay.
  await tab.mouse.move(...await center('#first'));
  await until(async()=>(await view('#first')).shown,'hover reveals the first image buttons');
  assert.equal((await view('#first')).visibility,'visible');
  assert.equal((await view('#second')).shown,false,'只显示指针所在图片的按钮');
  await tab.mouse.move(890,890);
  await until(async()=>!(await view('#first')).shown,'buttons hide after the pointer leaves');

  // Keyboard users reach the buttons by focusing the link around an image.
  await tab.keyboard.press('Tab');
  assert.equal(await tab.evaluate(()=>document.activeElement.id),'link','隐藏的按钮不应拦截键盘焦点');
  await until(async()=>(await view('#second')).shown,'focus reveals the linked image buttons');
  await tab.locator('#link').evaluate(a=>a.blur());
  await until(async()=>!(await view('#second')).shown,'blur hides them again');

  // A finished save stays on screen for a moment even after the pointer leaves.
  await tab.mouse.move(...await center('#first'));
  await view('#first');
  const download=tab.locator('span[data-test-for="first"]').getByRole('button',{name:'下载这张图片',exact:true});
  await download.click();
  const reveal=tab.getByRole('button',{name:'显示文件',exact:true});
  await reveal.waitFor();
  await tab.mouse.move(890,890);
  await new Promise(resolve=>setTimeout(resolve,1200));
  assert.equal((await view('#first')).shown,true,'刚保存的结果应短暂保留');
  assert.equal((await view('#first')).icon,false,'结果状态显示文字');
  await until(async()=>!(await view('#first')).shown,'result hides after a few seconds');
  const saved=await worker.evaluate(async()=>(await chrome.downloads.search({state:'complete'})).length);
  assert.equal(saved,1);

  // 「一直显示」 shows every button without hover, and turning the site off removes them.
  await settings({inlineDisplay:'always',inlineSites:{[origin]:true}});
  await until(async()=>(await view('#second'))?.shown,'always mode shows buttons');
  await settings({inlineSites:{[origin]:false},inlineScope:'all'});
  await until(async()=>await hosts()===0,'buttons removed when the site is turned off');
  await settings({inlineScope:'all'});
  await until(()=>view('#first'),'all-sites scope brings the buttons back');
  console.log('网页按钮通过：普通网站默认不插入；开启后悬停或聚焦才显示图标按钮，离开后隐藏；保存结果短暂保留；「一直显示」和站点开关即时生效。');
} finally {
  await context?.close();
  server.close();
  await rm(dir,{recursive:true,force:true});
}
