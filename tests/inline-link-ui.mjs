import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_BIN || undefined});
try {
  const page = await browser.newPage();
  const body = '<main><div id="doc"><a href="https://cdn.example.test/one.xlsx">表</a></div>' +
    '<div id="audio"><audio controls preload="none" src="/one.mp3"><a href="/one.mp3">MP3</a></audio></div>' +
    '<div id="wrap"><a href="/two.mp3"><audio controls preload="none" src="/two.mp3"></audio></a></div>' +
    '<div id="mix"><a href="/score.xlsx"><audio controls preload="none" src="/song.mp3"></audio></a></div>' +
    '<div id="card"><button><audio controls preload="none" src="/a.mp3"></audio><audio controls preload="none" src="/b.mp3"></audio></button></div>' +
    '<div id="other"><a href="/about">说明</a></div><div id="new"></div>'+
    '<div id="file"><a download="工程.projectdata" href="/opaque">附件</a></div><div id="zip"><a href="/all.zip">下载压缩包</a></div>'+
    '<div id="photo"><a href="/photo.PNG">照片原件</a></div><div id="clip"><a href="/video.mp4">视频原件</a></div></main>';
  await page.route('**/*', r => r.request().isNavigationRequest() ? r.fulfill({contentType:'text/html; charset=utf-8',body}) : r.abort());
  await page.goto('https://forum.example.test/post');
  await page.evaluate(() => {
    window.requests = [];
    window.chrome.runtime = {
      id:'test', onMessage:{addListener(fn){window.sendResult = fn}},
      async sendMessage(request) {
        window.requests.push(request);
        if (request.type === 'inline-reveal') return {ok:true};
        return window.reply || {ok:true,accepted:true};
      }
    };
    window.chrome.storage={local:{get:async()=>({shizhenSettings:{inlineScope:'all',inlineDisplay:'always'}})},onChanged:{addListener(){}}};
  });
  for (const file of ['link-formats.js','site-rules.js','ui-text.js','inline-target.js','inline.js']) {
    await page.addScriptTag({path:fileURLToPath(new URL('../extension/' + file,import.meta.url))});
  }
  const action = (row,name) => page.locator(row).getByRole('button',{name,exact:true});
  const doc = action('#doc','下载这个文档');
  const grant = action('#doc','授权并重试');
  const finish = (result,index=-1) => page.evaluate(({result,index}) => window.sendResult({
    type:'inline-result',requestId:window.requests.at(index).requestId,...result
  },{id:'test'}), {result,index});
  await doc.waitFor();
  assert.equal(await action('#audio','下载这个音频').count(),1);
  assert.equal(await action('#wrap','下载这个音频').count(),1);
  assert.equal(await action('#mix','下载这个音频').count(),1);
  assert.equal(await action('#mix','下载这个文档').count(),1);
  assert.equal(await action('#card','下载这个音频').count(),2);
  assert.equal(await action('#file','下载这个附件').count(),1);
  assert.equal(await action('#zip','下载这个压缩包').count(),1);
  assert.equal(await action('#file','做同款').count(),0);
  assert.equal(await action('#zip','做同款').count(),0);
  assert.equal(await action('#photo','下载这张图片').count(),1);
  assert.equal(await action('#clip','下载这个视频').count(),1);
  const moves = await page.evaluate(() => {
    const obs = new MutationObserver(()=>{});
    for (const row of document.querySelectorAll('#mix,#card')) obs.observe(row,{childList:true});
    for (let i=0; i<3; i++) {
      for (const audio of document.querySelectorAll('#mix audio,#card audio')) audio.dispatchEvent(new Event('canplay'));
    }
    const count = obs.takeRecords().length;
    obs.disconnect();
    return count;
  });
  assert.equal(moves,0,'several buttons on the same wrapper must not reorder each other');
  assert.equal(await page.locator('#other button').count(),0);
  const anchor = page.locator('#doc a');
  const anchorBox = await anchor.boundingBox(), box = await doc.boundingBox();
  assert.ok(box.x >= anchorBox.x + anchorBox.width, 'short link should remain clickable');
  await doc.evaluate(b=>b.click());
  assert.equal(await page.evaluate(()=>window.requests.length),0);
  await doc.press('Enter');
  assert.equal((await page.evaluate(()=>window.requests[0])).grantOrigin,undefined);
  const cdn = 'https://cdn.example.test';
  await finish({ok:false,error:'network',permissionOrigin:cdn});
  await grant.waitFor();
  assert.match(await grant.getAttribute('title'),/cdn\.example\.test/);
  await grant.click();
  assert.equal((await page.evaluate(()=>window.requests[1])).grantOrigin,cdn);
  await finish({ok:false,error:'denied',permissionOrigin:cdn});
  await grant.waitFor();
  await anchor.evaluate(a=>{a.href='https://new.example.test/new.mp3'});
  const replaced = action('#doc','下载这个音频');
  await replaced.click();
  const later = await page.evaluate(()=>window.requests.at(-1));
  assert.equal(later.target.src,'https://new.example.test/new.mp3');
  assert.equal(later.grantOrigin,undefined);
  await finish({ok:false,error:'错误来源',permissionOrigin:cdn});
  await action('#doc','重试下载').waitFor();
  assert.equal(await grant.count(),0);
  await anchor.evaluate(a=>{a.href='/ordinary';a.textContent='阅读'});
  await action('#doc','重试下载').waitFor({state:'hidden'});

  await page.locator('#new').evaluate(el => {el.innerHTML='<a href="/id/8" download="draft.docx">文档</a>';});
  const dynamic = action('#new','下载这个文档');
  await dynamic.click();
  await page.locator('#new a').evaluate(a=>{a.download='next.xlsx'});
  await dynamic.waitFor();
  await finish({ok:true});
  assert.equal(await action('#new','已保存').count(),0);
  await page.evaluate(() => { window.reply = {ok:true,existing:true,revealToken:'fixture-token'}; });
  await dynamic.click();
  const show = action('#new','显示文件');
  const again = action('#new','重新下载');
  await show.waitFor();
  await show.press('Enter');
  assert.deepEqual(await page.evaluate(()=>window.requests.at(-1)),{type:'inline-reveal',revealToken:'fixture-token'});
  await page.evaluate(() => { window.reply = null; });
  await again.click();
  assert.equal((await page.evaluate(()=>window.requests.at(-1))).force,true);
  await finish({ok:true,revealToken:'second-fixture-token'});
  await show.waitFor();
  const status = page.locator('#new').getByRole('status');
  await status.waitFor({state:'hidden'});
  assert.ok(await show.isVisible(),'the reveal action should remain after its transient feedback');
  await page.locator('#new a').evaluate(a=>{a.download='later.pdf'});
  await dynamic.click();
  assert.equal((await page.evaluate(()=>window.requests.at(-1))).force,false);
  assert.equal(page.url(),'https://forum.example.test/post');
  const inline = fileURLToPath(new URL('../extension/inline.js',import.meta.url));
  const beforeReload = await page.evaluate(() => window.requests.length);
  await page.evaluate(() => {
    const doc = document.getElementById('clip');
    const current = doc.querySelector('span[data-shizhen-inline]');
    const old = document.createElement('span');
    old.id = 'legacy-controls';
    old.dataset.adjacent = '';
    const shadow = old.attachShadow({mode:'open'});
    for (const child of current.shadowRoot.children) shadow.append(child.cloneNode(true));
    shadow.adoptedStyleSheets = current.shadowRoot.adoptedStyleSheets;
    // This is how the pre-marker release restores its host on every attachment change.
    new MutationObserver(() => {
      if (!old.isConnected) doc.append(old);
    }).observe(doc,{childList:true});
    const lookalike = document.createElement('span');
    lookalike.id = 'page-controls';
    const other = lookalike.attachShadow({mode:'open'});
    for (const child of shadow.children) other.append(child.cloneNode(true));
    other.querySelector('path').setAttribute('d','M1 1h10');
    document.body.append(lookalike);
    const previous = chrome.runtime;
    previous.id = undefined;
    chrome.runtime = {...previous,id:'test'};
    doc.append(old);
  });
  await page.addScriptTag({path:inline});
  await page.addScriptTag({path:inline});
  const docRow = page.locator('#clip');
  assert.equal(await docRow.getByRole('button',{name:'做同款'}).count(),1);
  assert.deepEqual(await page.evaluate(()=>[
    document.getElementById('legacy-controls').shadowRoot.childElementCount,
    document.getElementById('page-controls').shadowRoot.childElementCount
  ]),[0,2]);
  await docRow.getByRole('button',{name:'做同款'}).click();
  assert.equal((await page.evaluate(()=>window.requests)).length,beforeReload+1);
  assert.equal((await page.evaluate(()=>window.requests.at(-1))).type,'inline-remix');
  const ping = await page.evaluate(()=>{
    const replies=[];
    for (const id of ['page','test']) window.sendResult({type:'inline-ready'},{id},value=>replies.push(value));
    return replies;
  });
  assert.deepEqual(ping,[true]);
  console.log('Inline buttons: short links, nested audio, keyboard input, scoped permission retry, stale results and dynamic attachments passed.');
} finally { await browser.close(); }
