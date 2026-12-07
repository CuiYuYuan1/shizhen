import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolveInlineMedia } from '../extension/inline-source.js';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN || undefined});
const png = execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=s=240x160','-frames:v','1','-f','image2pipe','-vcodec','png','-']);
const scripts = ['site-rules.js','inline-target.js','inline.js'].map(name=>fileURLToPath(new URL('../extension/'+name,import.meta.url)));
try {
  const page = await browser.newPage({viewport:{width:1024,height:720}});
  let body;
  await page.route('**/*',route => route.request().isNavigationRequest()
    ? route.fulfill({contentType:'text/html',body:'<!doctype html><style>figure{display:inline-block;margin:5px}img{width:180px;height:128px}</style>'+body})
    : route.fulfill({contentType:'image/png',body:png}));
  async function open(url, markup) {
    body = markup;
    await page.goto(url);
    await page.evaluate(()=>{
      window.sent = [];
      window.chrome.runtime = {
        id:'test-extension',
        onMessage:{addListener(callback){ window.finishDownload = callback; }},
        async sendMessage(message){ window.sent.push(message); return {ok:true,accepted:true}; }
      };
      window.chrome.storage={local:{get:async()=>({shizhenSettings:{inlineScope:'all',inlineDisplay:'always'}})},onChanged:{addListener(){}}};
    });
    for (const path of scripts) await page.addScriptTag({path});
  }
  const x = 'https://x.com/home';
  const pbs = 'https://pbs.twimg.com/media/';
  const img = (id,src) => '<img id="'+id+'" src="'+src+'">';
  const gallery = n => {
    const src = img('photo'+n,pbs+'sample'+n+'?format=jpg&amp;name=small');
    const href = '/source/status/23/photo/'+n;
    return n === 1 ? '<figure id="tile1"><a href="'+href+'"><div data-testid="tweetPhoto">'+src+'</div></a></figure>' :
      '<figure id="tile2" style="position:relative"><div style="isolation:isolate"><div>'+src+'</div></div>'+
      '<a style="position:absolute;inset:0;z-index:10" href="'+href+'"></a></figure>';
  };
  await open(x,'<main class="xl:[--x-sidebar-wide:1]"><article data-testid="tweet">'+img('avatar','https://pbs.twimg.com/profile_images/user/avatar.jpg')+
    '<nav role="navigation"><div data-testid="ScrollSnap-SwipeableList"><div role="tablist" data-testid="ScrollSnap-List">'+
    gallery(1)+gallery(2)+img('unlinked',pbs+'decoration.jpg')+'</div></div></nav>'+
    '<nav><a href="/source/status/23/photo/3">'+img('nav-photo',pbs+'nav.jpg')+'</a></nav>'+
    '<div data-testid="videoPlayer">'+img('poster',pbs+'poster.jpg')+'</div></article></main>');
  const buttons = page.getByRole('button',{name:'下载这张图片',exact:true});
  await buttons.nth(1).waitFor();
  assert.equal(await buttons.count(),2);
  const second = page.locator('#tile2').getByRole('button',{name:'下载这张图片'});
  const photo = await page.locator('#photo2').boundingBox(), button = await second.boundingBox();
  assert.ok(button.x >= photo.x && Math.abs(button.x + button.width - (photo.x + photo.width)) <= 8);
  assert.ok(button.y >= photo.y && button.y < photo.y+10);
  await second.evaluate(el=>el.click());
  assert.equal(await page.evaluate(()=>window.sent.length),0);
  await second.click();
  const [clicked] = await page.evaluate(()=>window.sent);
  const job = await resolveInlineMedia(clicked.target,x);
  assert.equal(job.item.kind,'image');
  assert.equal(job.item.url,pbs+'sample2?format=jpg&name=orig');
  assert.equal(job.title,'X 帖子 23');
  assert.equal(job.item.label,'附件 2 · 帖子图片');
  assert.equal(page.url(),x);
  await assert.rejects(resolveInlineMedia({...clicked.target,src:'https://pbs.twimg.com.example.com/media/nope.jpg'},x));
  await assert.rejects(resolveInlineMedia(clicked.target,'https://elsewhere.example/home'));
  // A responsive thumbnail upgrade should keep its pending job; recycling the slot for a new image should not.
  await page.locator('#photo2').evaluate((el,url)=>{el.src=url;return el.decode()},pbs+'sample2?format=jpg&name=large');
  await page.getByRole('button',{name:'保存中…'}).waitFor();
  await page.locator('#photo2').evaluate(el => {const replacement=el.cloneNode(true); el.replaceWith(replacement); return replacement.decode();});
  await page.locator('#tile2').getByRole('button',{name:'保存中…'}).waitFor();
  await page.locator('#photo2').evaluate((el,url)=>{el.src=url;return el.decode()},pbs+'replacement.png');
  await page.evaluate(()=>window.finishDownload({type:'inline-result',requestId:window.sent[0].requestId,ok:true},{id:'test-extension'}));
  assert.equal(await page.getByRole('button',{name:'已保存'}).count(),0);
  await second.waitFor();

  const forum = 'https://forum.example/post';
  await open(forum,'<article><figure id="full"><a href="/photos/orig.tiff"><picture>'+
    img('linked','/photos/thumb.png')+'</picture></a></figure>'+
    '<figure><img id="lazy" src="/photos/preview.png" data-original="/photos/orig.heic"></figure>'+
    '<figure><picture><source media="(min-width:3000px)" srcset="/unused.png 1x, /unused-big.png 2x">'+
    '<source srcset="/photos/small.png 1x, /photos/big.png 2x"><img id="responsive" src="/photos/default.png"></picture></figure>'+
    '<nav>'+ img('icon','/photos/nav.png')+'</nav><aside>'+img('ad','/photos/ad.png')+'</aside></article>');
  await buttons.nth(2).waitFor();
  assert.equal(await buttons.count(),3);
  const raw = await page.locator('#linked,#lazy,#responsive').evaluateAll(els=>els.map(el=>window.shizhenInlineTarget(el)));
  assert.deepEqual(raw.map(t=>new URL(t.src).pathname),['/photos/orig.tiff','/photos/orig.heic','/photos/big.png']);
  await page.locator('#full').getByRole('button',{name:'下载这张图片'}).press('Enter');
  assert.equal(page.url(),forum);
  assert.equal((await resolveInlineMedia((await page.evaluate(()=>window.sent[0])).target,forum)).item.url,'https://forum.example/photos/orig.tiff');
  scripts.unshift(fileURLToPath(new URL('../extension/link-formats.js',import.meta.url)));
  await open(forum,'<div id="lightbox"><a href="/photos/full.png"><img src="/photos/preview.png"></a></div>');
  const lightbox = page.locator('#lightbox');
  const actions = lightbox.getByRole('button',{name:'下载这张图片',exact:true});
  await lightbox.locator('img').evaluate(el=>el.decode());
  await lightbox.locator('[data-adjacent]').waitFor();
  for (let i=0;i<2;i++) {
    await lightbox.evaluate(el=>el.setAttribute('role','dialog'));
    await lightbox.locator(':scope > span:not([data-adjacent])').waitFor();
    assert.equal(await actions.count(),1,'the reused image has one visible download action');
    assert.equal(await lightbox.getByRole('button',{name:'做同款',exact:true}).count(),1);
    await lightbox.evaluate(el=>el.removeAttribute('role'));
    await lightbox.locator(':scope > span:not([data-adjacent])').waitFor({state:'hidden'});
    await lightbox.locator('[data-adjacent]').waitFor();
    assert.equal(await actions.count(),1);
  }
  console.log('Inline image: X gallery button positions and exact original, avatar/poster exclusion, trusted clicks, recycled image, linked original, data-original and art-directed srcset passed.');
} finally { await browser.close(); }
