import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:https';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {evalPopup, until} from './support/toolbar.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'shizhen-popup-site-'));
const photo = execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=c=teal:s=320x200','-frames:v','1','-f','image2pipe','-c:v','mjpeg','-']);
const post = '<!doctype html><meta charset="utf-8"><title>晒图帖子</title><main><article><h1>晒图</h1>' +
  '<figure id="shot"><img src="/photo.jpg" width="320" height="200" alt="海边照片"></figure></article></main>';
const supported = 'https://tieba.baidu.com', other = 'https://plain.example.test';
let context, server;
try {
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')], {stdio:'ignore'});
  server = createServer({key:await readFile(join(dir,'key.pem')), cert:await readFile(join(dir,'cert.pem'))}, (req, res) => {
    const path = new URL(req.url, 'https://localhost').pathname;
    if (path === '/photo.jpg') res.writeHead(200, {'Content-Type':'image/jpeg'}).end(photo);
    else if (path === '/p/8123456789') res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(post);
    else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const maps = [supported, other].map(origin => 'MAP ' + new URL(origin).host + ' 127.0.0.1:' + server.address().port).join(',');
  await mkdir(join(dir,'profile','Default'), {recursive:true});
  context = await chromium.launchPersistentContext(join(dir,'profile'), {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, ignoreDefaultArgs:['--disable-extensions'], viewport:{width:900, height:700},
    args:['--enable-unsafe-extension-debugging','--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules=' + maps]
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path:extension});
  const worker = await until(() => context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://' + id + '/')), 'service worker');
  const settings = () => worker.evaluate(async () => (await chrome.storage.local.get('shizhenSettings')).shizhenSettings);
  const tab = context.pages()[0];
  const hosts = () => tab.locator('span[data-shizhen-inline]').count();
  const download = tab.locator('#shot').getByRole('button', {name:'下载这张图片', exact:true});
  const hover = async () => {
    await tab.mouse.move(5, 5);
    await tab.locator('#shot img').hover();
  };

  // The toolbar popup belongs to the active tab, so it is a separate DevTools target.
  let popup, sessionId;
  const read = expression => evalPopup(cdp, sessionId, expression);
  const state = () => read(`(() => {
    const bar = document.querySelector('#site-bar'), toggle = document.querySelector('#site-toggle'), hint = document.querySelector('#site-hint');
    // The popup target exists before its document has parsed; keep polling until it has.
    if (!bar || !toggle || !hint) return null;
    return {bar:!bar.hidden, checked:toggle.checked, role:toggle.getAttribute('role'), label:toggle.labels[0].textContent.trim(),
      host:document.querySelector('#site-host').textContent, hint:hint.hidden ? '' : hint.textContent,
      top:document.querySelector('#current-panel').firstElementChild === bar};
  })()`);
  async function openPopup() {
    await tab.bringToFront();
    const {targetInfos} = await cdp.send('Target.getTargets', {filter:[{type:'tab', exclude:false}, {exclude:true}]});
    const target = targetInfos.find(t => t.url === tab.url());
    await cdp.send('Extensions.triggerAction', {id, targetId:target.targetId});
    popup = await until(async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url === 'chrome-extension://' + id + '/popup.html'), 'toolbar popup');
    ({sessionId} = await cdp.send('Target.attachToTarget', {targetId:popup.targetId, flatten:false}));
    return until(async () => { const s = await state(); return s?.bar && s; }, 'site switch');
  }
  const popupOpen = async () => (await cdp.send('Target.getTargets')).targetInfos.some(t => t.targetId === popup.targetId);
  async function closePopup() {
    // Opening a tab may already have closed the popup.
    if (await popupOpen()) await cdp.send('Target.closeTarget', {targetId:popup.targetId}).catch(() => {});
    await until(async () => !await popupOpen(), 'popup closed');
  }
  const toggle = () => read(`document.querySelector('#site-toggle').click(); true`);

  // A supported site shows its buttons on hover by default, and the popup says so.
  await tab.goto(supported + '/p/8123456789');
  await until(async () => await hosts() > 0, 'buttons mounted on the supported site');
  assert.equal(await download.count(), 0, 'hover mode keeps the buttons out of sight until the pointer arrives');
  await hover();
  await download.waitFor();
  let shown = await openPopup();
  assert.deepEqual(shown, {bar:true, checked:true, role:'switch', label:'在此网站显示按钮', host:'tieba.baidu.com',
    hint:'鼠标移到图片或视频上会出现下载按钮。', top:true});

  // Switching off removes the buttons from the open page at once.
  await toggle();
  await until(async () => await hosts() === 0, 'buttons removed after switching off');
  assert.deepEqual((await settings()).inlineSites, {[supported]:false});
  assert.equal((await state()).hint, '', 'no hover hint while the site is off');
  await closePopup();
  await hover();
  assert.equal(await download.count(), 0);

  // The choice persists across popups and page loads.
  shown = await openPopup();
  assert.equal(shown.checked, false);
  assert.equal(shown.hint, '');
  await closePopup();
  await tab.reload();
  await tab.locator('#shot img').evaluate(img => img.decode());
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(await hosts(), 0, 'a reloaded page stays without buttons');

  // Switching on brings the buttons back. A supported site needs no stored exception for that.
  shown = await openPopup();
  assert.equal(shown.checked, false);
  await toggle();
  await until(async () => await hosts() > 0, 'buttons restored after switching on');
  assert.deepEqual((await settings()).inlineSites, {});
  assert.equal((await state()).hint, '鼠标移到图片或视频上会出现下载按钮。');
  await closePopup();
  await hover();
  await download.waitFor();

  // With always-visible buttons there is nothing to hover for, so the hint goes away.
  await worker.evaluate(async () => {
    const {shizhenSettings} = await chrome.storage.local.get('shizhenSettings');
    await chrome.storage.local.set({shizhenSettings:{...shizhenSettings, inlineDisplay:'always'}});
  });
  shown = await openPopup();
  assert.equal(shown.checked, true);
  assert.equal(shown.hint, '');
  // 「设置」 loads settings inline inside the current popup window without opening a separate tab.
  const pageCountBefore = context.pages().length;
  await read(`document.querySelector('#open-options').click(); true`);
  await until(() => read(`!document.querySelector('#options-panel').hidden &&
    document.querySelector('#current-panel').hidden &&
    document.querySelector('#options-panel input[name="inlineDisplay"][value="always"]')?.checked === true`), 'inline options panel opened');
  assert.equal(context.pages().length, pageCountBefore, 'clicking 设置 must stay in current popup window');
  assert.equal(await popupOpen(), true, 'popup stays open when viewing inline settings');
  await read(`document.querySelector('#open-options').click(); true`);
  assert.equal(await read(`document.querySelector('#options-panel').hidden && !document.querySelector('#current-panel').hidden`), true);
  await closePopup();

  // Other sites start without buttons. Switching one on stores only that exception.
  await tab.goto(other + '/p/8123456789');
  await tab.locator('#shot img').evaluate(img => img.decode());
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(await hosts(), 0);
  shown = await openPopup();
  assert.deepEqual([shown.checked, shown.host, shown.hint], [false, 'plain.example.test', '']);
  await toggle();
  await until(async () => await hosts() > 0, 'buttons on a site switched on by hand');
  assert.deepEqual((await settings()).inlineSites, {[other]:true});
  await closePopup();
  // Always-visible mode shows the button without hovering.
  await tab.mouse.move(5, 5);
  await download.waitFor();

  // Extension pages and other non-web tabs have no site to switch.
  const page = await context.newPage();
  await page.goto('chrome-extension://' + id + '/popup.html');
  await page.locator('#site-bar').waitFor({state:'attached'});
  await page.waitForFunction(() => document.querySelector('#message').textContent !== '正在扫描页面…');
  assert.equal(await page.getByRole('switch').count(), 0);
  assert.equal(await page.locator('#site-bar').isHidden(), true);
  assert.equal(await page.locator('#site-hint').isHidden(), true);
  await page.getByRole('button', {name:'设置', exact:true}).waitFor();
  console.log('Popup site switch: reflects the site, removes and restores page buttons live, persists across popups and reloads, hint follows the display mode, 设置 opens the options page.');
} finally {
  await context?.close();
  server?.closeAllConnections();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await rm(dir, {recursive:true, force:true});
}
