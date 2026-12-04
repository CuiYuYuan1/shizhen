import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:https';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {evalPopup, until} from './support/toolbar.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'shizhen-popup-share-'));
const video = 'https://www.bilibili.com/video/BV1xx411c7mD?p=2', note = 'https://tieba.baidu.com/p/8123456789';
const requests = [];
let context, server;
try {
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')], {stdio:'ignore'});
  // Stand-ins for the short-link service and the pages it redirects to.
  server = createServer({key:await readFile(join(dir,'key.pem')), cert:await readFile(join(dir,'cert.pem'))}, (req, res) => {
    const url = new URL(req.url, 'https://' + req.headers.host);
    requests.push({host:url.host, path:url.pathname, cookie:req.headers.cookie, referer:req.headers.referer});
    if (url.host === 'b23.tv' && url.pathname === '/AbCdEfG') {
      res.writeHead(302, {Location:'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&share_source=COPY&share_medium=android'}).end();
    } else if (url.host === 'b23.tv') {
      res.writeHead(302, {Location:'https://www.bilibili.com/'}).end();
    } else {
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end('<!doctype html><meta charset="utf-8"><title>页面</title><main>' + 'x'.repeat(200000) + '</main>');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const maps = ['b23.tv','www.bilibili.com','tieba.baidu.com'].map(host => 'MAP ' + host + ' 127.0.0.1:' + server.address().port).join(',');
  await mkdir(join(dir,'profile','Default'), {recursive:true});
  context = await chromium.launchPersistentContext(join(dir,'profile'), {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules=' + maps]
  });
  // A signed-in short-link service must never see its cookie on these requests.
  await context.addCookies([{name:'SESSDATA', value:'secret', domain:'b23.tv', path:'/', secure:true, sameSite:'None'}]);
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path:extension});
  const popup = context.pages()[0];
  await popup.goto('chrome-extension://' + id + '/popup.html');
  const tabs = () => popup.evaluate(async () => (await chrome.tabs.query({currentWindow:true})).map(t => ({url:t.pendingUrl || t.url, active:t.active, index:t.index})));
  await popup.locator('summary').click();
  const box = popup.getByLabel('帖子链接、分享口令或文件直链', {exact:true});
  assert.deepEqual(await box.evaluate(input => [input.id, input.type, input.inputMode, input.required]), ['post-link', 'text', 'url', true]);
  const message = popup.locator('#message'), hint = popup.locator('#hint');
  const paste = async text => {
    await box.fill(text);
    await popup.getByRole('button', {name:'识别', exact:true}).click();
  };

  // Share text with a short link: resolved without cookies or referrer, then opened beside the popup.
  const [opened] = await Promise.all([context.waitForEvent('page'), paste('【晒图-哔哩哔哩】 https://b23.tv/AbCdEfG')]);
  await opened.waitForURL(video);
  await message.filter({hasText:'已在新标签页打开 B 站页面。'}).waitFor();
  assert.equal(await hint.textContent(), '到那个页面后，把鼠标移到图片或视频上点下载按钮，或在那里打开拾帧，从「本页资源」下载。');
  assert.equal(await popup.locator('#page-title').textContent(), video);
  // The redirect target keeps its trailing slash; the tab then loads the canonical page without it.
  const hops = requests.filter(r => r.host === 'b23.tv' || r.path === '/video/BV1xx411c7mD/');
  assert.deepEqual(hops.map(r => [r.host, r.cookie, r.referer]), [['b23.tv', undefined, undefined], ['www.bilibili.com', undefined, undefined]]);
  assert.equal(requests.filter(r => r.path === '/video/BV1xx411c7mD').length, 1);
  // The new tab waits in the background, right after the popup's tab, so the explanation stays readable.
  let list = await tabs();
  assert.deepEqual(list.map(t => [t.url, t.active]), [[popup.url(), true], [video, false]]);
  await popup.getByRole('button', {name:'前往页面', exact:true}).click();
  await popup.waitForFunction(async url => (await chrome.tabs.query({active:true, currentWindow:true}))[0]?.url === url, video);
  await popup.bringToFront();

  // A short link that lands anywhere else on its platform is refused, and nothing opens.
  const before = (await tabs()).length;
  await paste('https://b23.tv/expired');
  await message.filter({hasText:'这个 B 站分享链接没有指向作品页面，可能已失效。请在 B 站里重新复制分享链接。'}).waitFor();
  assert.equal(await popup.locator('#open-page').isHidden(), true);
  assert.equal((await tabs()).length, before);

  // A full platform link needs no request. The hint follows the site's button setting.
  await popup.evaluate(origin => chrome.storage.local.set({shizhenSettings:{inlineSites:{[origin]:false}}}), new URL(note).origin);
  const fetched = requests.length;
  const [post] = await Promise.all([context.waitForEvent('page'),
    paste('【晒图】 https://tieba.baidu.com/p/8123456789?share=9105&fr=sharewise 复制这条信息，打开贴吧查看')]);
  await post.waitForURL(note);
  await message.filter({hasText:'已在新标签页打开贴吧页面。'}).waitFor();
  assert.equal(await hint.textContent(), '这个网站没有开启页面按钮。到那个页面后打开拾帧，可从「本页资源」下载，也可打开「在此网站显示按钮」。');
  assert.equal(requests.slice(fetched).filter(r => r.host === 'tieba.baidu.com' && r.path === '/p/8123456789').length, 1, 'only the opened tab loads the page');
  await post.close();

  // Text without a link, and spaces alone, open nothing.
  await paste('9.99 复制打开抖音，看看作品');
  await message.filter({hasText:'没有找到链接。请粘贴帖子链接、分享口令或文件直链。'}).waitFor();
  const count = (await tabs()).length;
  await box.fill('   ');
  await popup.getByRole('button', {name:'识别', exact:true}).click();
  assert.equal(await box.evaluate(input => input.validity.valueMissing), true);
  assert.equal(await message.textContent(), '没有找到链接。请粘贴帖子链接、分享口令或文件直链。');
  assert.equal((await tabs()).length, count);

  // From the real toolbar popup: the page opens behind it and the popup stays open to explain.
  const popupURL = popup.url();
  await popup.close();
  const page = await context.newPage();
  await page.goto(note);
  const {targetInfos} = await cdp.send('Target.getTargets', {filter:[{type:'tab', exclude:false}, {exclude:true}]});
  await cdp.send('Extensions.triggerAction', {id, targetId:targetInfos.find(t => t.url === page.url()).targetId});
  const toolbar = await until(async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url === popupURL), 'toolbar popup');
  const {sessionId} = await cdp.send('Target.attachToTarget', {targetId:toolbar.targetId, flatten:false});
  // The popup target exists before its module has bound the form and finished the initial scan.
  await until(() => evalPopup(cdp, sessionId, `document.querySelector('#media')?.getAttribute('aria-busy') === 'false'`), 'initial toolbar scan');
  await evalPopup(cdp, sessionId, `document.querySelector('.link-lookup summary').click()`);
  const shortRequests = requests.filter(r => r.host === 'b23.tv' && r.path === '/AbCdEfG').length;
  const [behind] = await Promise.all([context.waitForEvent('page'), evalPopup(cdp, sessionId, `(() => {
    document.querySelector('#post-link').value = '【晒图-哔哩哔哩】 https://b23.tv/AbCdEfG';
    document.querySelector('#lookup').click();
    return true;
  })()`)]);
  await behind.waitForURL(video);
  assert.equal(requests.filter(r => r.host === 'b23.tv' && r.path === '/AbCdEfG').length, shortRequests + 1);
  await until(() => evalPopup(cdp, sessionId, `document.querySelector('#message').textContent === '已在新标签页打开 B 站页面。'`), 'explanation in the toolbar popup');
  assert.ok((await cdp.send('Target.getTargets')).targetInfos.some(t => t.targetId === toolbar.targetId), 'the toolbar popup stays open');
  assert.equal(await page.evaluate(() => document.visibilityState), 'visible', 'the current page stays in front');
  console.log('Popup paste box: share text with a b23.tv short link resolved through a real redirect without cookies or referrer, opened in a background tab with guidance; wrong landings, links without a post and blank input open nothing.');
} finally {
  await context?.close();
  server?.closeAllConnections();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await rm(dir, {recursive:true, force:true});
}
