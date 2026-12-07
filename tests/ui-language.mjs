import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {until} from './support/toolbar.mjs';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = await mkdtemp(join(tmpdir(), 'shizhen-language-'));
const filename = '会议 notes.pdf';
const fixture = await readFile(new URL('fixtures/manual.pdf', import.meta.url));
let requests = 0;
const server = createServer((req, res) => {
  if (req.url === '/' || req.url === '/favicon.ico') {
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(
      '<title>文档实验室</title><main><a download href="/' + encodeURIComponent(filename) + '">' + filename + '</a></main>');
    return;
  }
  if (decodeURIComponent(req.url.slice(1)) !== filename) { res.writeHead(404).end(); return; }
  requests++;
  if (requests === 1) { res.writeHead(503).end(); return; }
  res.writeHead(200, {'Content-Type':'application/pdf', 'Content-Length':fixture.length}).end(fixture);
});
let context;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await mkdir(join(root,'profile','Default'),{recursive:true});
  await mkdir(join(root,'downloads'),{recursive:true});
  await writeFile(join(root,'profile','Default','Preferences'), JSON.stringify({
    download:{default_directory:join(root,'downloads'),prompt_for_download:false}
  }));
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, acceptDownloads:true, downloadsPath:join(root,'downloads'),
    ignoreDefaultArgs:['--disable-extensions'], args:['--enable-unsafe-extension-debugging']
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const extensionPath = process.env.SHIZHEN_EXTENSION_DIR || fileURLToPath(new URL('../extension/', import.meta.url));
  const {id} = await cdp.send('Extensions.loadUnpacked', {path:extensionPath});
  const base = 'http://127.0.0.1:' + server.address().port;
  const source = context.pages()[0];
  await source.goto(base);
  const targets = await cdp.send('Target.getTargets', {filter:[{type:'tab',exclude:false},{exclude:true}]});
  const tab = targets.targetInfos.find(target=>target.url===source.url());
  await cdp.send('Browser.setDownloadBehavior', {behavior:'default',browserContextId:tab.browserContextId});
  const popup = await context.newPage();
  await popup.setViewportSize({width:392, height:600});
  await popup.goto('chrome-extension://' + id + '/popup.html');
  await popup.getByRole('button', {name:'本页资源',exact:true}).waitFor();
  await popup.locator('#ui-language').click();
  await popup.getByRole('button', {name:'On this page',exact:true}).waitFor();
  await popup.getByRole('button', {name:'Settings',exact:true}).click();
  const siteGroup = popup.getByRole('group', {name:'Where to show buttons',exact:true});
  assert.equal(await siteGroup.getByRole('radio', {name:/Supported sites only.*Tieba/}).isChecked(), true);
  await siteGroup.getByRole('radio', {name:'All sites',exact:true}).check();
  await popup.getByRole('radio', {name:'Always show',exact:true}).check();
  await popup.getByRole('button', {name:'← Back',exact:true}).click();
  await source.getByRole('button', {name:'Download this document',exact:true}).waitFor();
  await popup.locator('.link-lookup summary').click();
  const input = popup.getByLabel('Post URL, share text, or direct file link', {exact:true});
  await input.fill('no URL here');
  await popup.getByRole('button', {name:'Find',exact:true}).click();
  await popup.getByText('No URL found. Paste a post link, share text or direct file URL.').waitFor();
  await input.fill(base + '/' + encodeURIComponent(filename));
  await popup.getByRole('button', {name:'Find',exact:true}).click();
  const row = popup.locator('#items li');
  await row.getByRole('button', {name:'Download '+filename,exact:true}).click();
  await row.getByText('File request failed (HTTP 503).', {exact:true}).waitFor();
  await row.getByRole('button', {name:'Retry download '+filename,exact:true}).click();
  await row.getByRole('button', {name:'Download again '+filename,exact:true}).waitFor();
  assert.equal(await row.locator('.label').innerText(), filename);
  const clipped = await popup.locator('.masthead button:visible, #items button:visible').evaluateAll(buttons =>
    buttons.filter(button => button.getBoundingClientRect().right > innerWidth || button.scrollWidth > button.clientWidth + 1)
      .map(button => button.textContent.trim()));
  assert.deepEqual(clipped, [], 'English controls must fit the 392px toolbar');
  await popup.getByRole('button', {name:'Recent saves',exact:true}).click();
  await popup.locator('#recent-items li').first().waitFor();
  await popup.getByRole('button', {name:'Show in folder: '+filename,exact:true}).waitFor();
  const entry = await popup.evaluate(async () => (await chrome.downloads.search({state:'complete'})).find(d => d.filename.endsWith('.pdf')));
  assert.deepEqual(await readFile(entry.filename),fixture);
  assert.equal(requests, 2);
  await popup.reload();
  await popup.getByRole('button', {name:'Recent saves',exact:true}).waitFor();
  await popup.locator('#ui-language').click();
  await popup.getByRole('button', {name:'最近保存',exact:true}).click();
  await popup.getByRole('button', {name:'在文件夹中显示 ' + filename,exact:true}).waitFor();
  await source.getByRole('button', {name:'下载这个文档',exact:true}).waitFor();
  await popup.getByRole('button', {name:'设置',exact:true}).click();
  const chineseSiteGroup = popup.getByRole('group', {name:'在哪些网站显示',exact:true});
  assert.equal(await chineseSiteGroup.getByRole('radio', {name:'所有网站',exact:true}).isChecked(), true);
  await chineseSiteGroup.getByRole('radio', {name:'只在支持的网站（抖音、小红书、B 站、X、知乎、贴吧等）',exact:true}).waitFor();
  await until(async () => (await popup.locator('html').getAttribute('lang'))==='zh-CN', 'Chinese restored');
  console.log('English and Chinese PDF lookup, failed download, retry, exact saved bytes, history, persisted preference and live inline labels passed.');
} finally {
  await context?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(root,{recursive:true,force:true});
}
