import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'shizhen-popup-recent-'));
const downloads = join(dir, 'downloads');
let context;
try {
  await mkdir(downloads);
  await mkdir(join(dir,'profile','Default'), {recursive:true});
  await writeFile(join(dir,'profile','Default','Preferences'), JSON.stringify({download:{default_directory:downloads, prompt_for_download:false}}));
  context = await chromium.launchPersistentContext(join(dir,'profile'), {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, downloadsPath:downloads, acceptDownloads:true, viewport:{width:392, height:900}, locale:'zh-CN',
    ignoreDefaultArgs:['--disable-extensions'], args:['--enable-unsafe-extension-debugging']
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path:extension});
  const popup = context.pages()[0];
  const errors = [];
  popup.on('pageerror', error => errors.push(error.message));
  await popup.goto('chrome-extension://' + id + '/popup.html');
  const {targetInfos} = await cdp.send('Target.getTargets', {filter:[{type:'tab', exclude:false}, {exclude:true}]});
  await cdp.send('Browser.setDownloadBehavior', {behavior:'default', browserContextId:targetInfos.find(t => t.url === popup.url()).browserContextId});

  // Real files back the records, so the file actions have something to point at.
  const names = ['橘猫.jpg','街舞.mp4','播客.mp3','说明书.pdf','素材包.zip','小说.epub'];
  const ids = await popup.evaluate(names => Promise.all(names.map((filename, i) =>
    chrome.downloads.download({url:'data:application/octet-stream;base64,' + btoa('fixture ' + i), filename, saveAs:false}))), names);
  await popup.waitForFunction(async ids => (await Promise.all(ids.map(id => chrome.downloads.search({id}))))
    .every(([file]) => file?.state === 'complete' && file.exists), ids);
  // Previews as the save job makes them: small JPEG data URLs.
  const previews = await popup.evaluate(() => Promise.all(['#e67e22','#2980b9'].map(async color => {
    const canvas = new OffscreenCanvas(96, 64), context = canvas.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, 96, 64);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({type:'image/jpeg', quality:0.7})).arrayBuffer());
    return 'data:image/jpeg;base64,' + btoa(String.fromCharCode(...bytes));
  })));
  const now = Date.now();
  const records = [
    {downloadId:ids[0], filename:'橘猫.jpg', kind:'image', title:'橘猫晒太阳', thumbnail:previews[0],
      sourceURL:'https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b', sourceKind:'post'},
    {downloadId:ids[1], filename:'街舞.mp4', kind:'video', title:'街舞教学 第一课', thumbnail:previews[1],
      sourceURL:'https://www.douyin.com/video/7301234567890123456', sourceKind:'post'},
    {downloadId:ids[2], filename:'播客.mp3', kind:'audio', title:'周末播客', sourceURL:'https://podcast.example/', sourceKind:'site'},
    {downloadId:ids[3], filename:'说明书.pdf', kind:'document', title:'产品说明', sourceURL:'https://docs.example/', sourceKind:'site'},
    {downloadId:ids[4], filename:'素材包.zip', kind:'archive', sourceURL:'https://files.example/', sourceKind:'site'},
    // Older records have no kind. The extension decides.
    {downloadId:ids[5], filename:'小说.epub', sourceURL:'https://books.example/', sourceKind:'site'},
    {downloadId:2147483000, filename:'已移除.png', kind:'image', title:'旧图', thumbnail:'data:image/svg+xml;base64,PHN2Zy8+',
      sourceURL:'https://www.xiaohongshu.com/', sourceKind:'site'}
  ].map((record, i) => ({key:'fixture-' + i, savedAt:now - i * 60_000, ...record}));
  await popup.evaluate(rows => chrome.storage.local.set({recentDownloads:rows}), records);

  // Other tests open this view with a loose name match. Exactly one button must still match it.
  await popup.getByRole('button', {name:'最近保存'}).click();
  const rows = popup.locator('#recent-items > li');
  const row = name => rows.filter({has:popup.locator('.label', {hasText:name})});
  const visible = () => rows.evaluateAll(items => items.filter(li => !li.hidden).map(li => li.querySelector('.label').textContent));
  const countLine = popup.locator('#recent-count');
  await row('已移除.png').waitFor();
  assert.equal(await rows.count(), 7);
  assert.equal(await countLine.textContent(), '共 7 条，最多保留 200 条');
  assert.equal(await popup.getByText('仅保存在此浏览器', {exact:false}).count(), 0);

  // Thumbnails are data URLs. The extension page's CSP has to let them load.
  for (const name of ['橘猫.jpg','街舞.mp4']) {
    await popup.waitForFunction(name => {
      const li = [...document.querySelectorAll('#recent-items > li')].find(item => item.querySelector('.label').textContent === name);
      const img = li?.querySelector('.thumb img');
      return img?.complete && img.naturalWidth === 96 && img.naturalHeight === 64;
    }, name);
  }
  assert.equal(await row('街舞.mp4').locator('.thumb').getAttribute('class'), 'thumb video has-preview');
  // No preview: a type badge from the kind, or from the extension when the record has no kind.
  for (const [name, badge, kind] of [['播客.mp3','MP3','audio'],['说明书.pdf','PDF','document'],['素材包.zip','ZIP','archive'],
    ['小说.epub','EPUB','file'],['已移除.png','','image']]) {
    const thumb = row(name).locator('.thumb');
    assert.equal(await thumb.textContent(), badge, name);
    assert.equal(await thumb.getAttribute('class'), 'thumb ' + kind, name);
    assert.equal(await thumb.locator('img').count(), 0, name + ' shows no picture');
  }
  // Name, then time · host · title.
  const dance = row('街舞.mp4');
  assert.match(await dance.locator('.meta').innerText(), /^\d{1,2}\/\d{1,2} \d{2}:\d{2} · www\.douyin\.com · 街舞教学 第一课$/);
  assert.match(await row('素材包.zip').locator('.meta').innerText(), /^\d{1,2}\/\d{1,2} \d{2}:\d{2} · files\.example$/);
  assert.match(await row('已移除.png').locator('.meta').innerText(), /^文件不可用 · \d{1,2}\/\d{1,2} \d{2}:\d{2} · www\.xiaohongshu\.com · 旧图$/);

  // Saved images and videos still expose their file and remix actions.
  const cat = row('橘猫.jpg');
  await cat.getByRole('button', {name:'在文件夹中显示 橘猫.jpg', exact:true}).waitFor();
  await cat.getByRole('button', {name:'做同款', exact:true}).waitFor();
  assert.equal(await cat.getByRole('link').textContent(), '回到来源');
  assert.equal(await cat.getByRole('link').getAttribute('href'), records[0].sourceURL);
  assert.equal(await row('播客.mp3').getByRole('link').textContent(), '打开来源网站');
  await dance.getByRole('button', {name:'在文件夹中显示 街舞.mp4', exact:true}).waitFor();
  await dance.getByRole('button', {name:'做同款', exact:true}).waitFor();
  assert.equal(await rows.getByRole('button', {name:/发布/}).count(), 0);
  const gone = row('已移除.png');
  await gone.getByText('文件不可用', {exact:false}).waitFor();
  assert.equal(await gone.getByRole('button', {name:/在文件夹中显示/}).count(), 0);
  assert.equal(await row('橘猫.jpg').getByText('文件不可用', {exact:false}).isHidden(), true);
  for (const name of names) await row(name).getByRole('button', {name:'删除记录 ' + name, exact:true}).waitFor();
  assert.equal(await popup.getByRole('button', {name:'删除记录', exact:false}).count(), 7);

  // Search covers filename, title and host, ignores case, and needs every word.
  const search = popup.getByRole('searchbox', {name:'搜索保存记录'});
  for (const [query, expected] of [
    ['douyin', ['街舞.mp4']], ['橘猫', ['橘猫.jpg']], ['产品', ['说明书.pdf']], ['PDF', ['说明书.pdf']],
    ['XIAOHONGSHU', ['橘猫.jpg','已移除.png']], ['xiaohongshu 旧图', ['已移除.png']], ['  第一课   街舞 ', ['街舞.mp4']]
  ]) {
    await search.fill(query);
    assert.deepEqual(await visible(), expected, query);
    assert.equal(await countLine.textContent(), '找到 ' + expected.length + ' 条，共 7 条，最多保留 200 条');
    assert.equal(await popup.locator('#recent-status').isHidden(), true);
  }
  await search.fill('完全没有');
  assert.deepEqual(await visible(), []);
  await popup.getByText('没有符合条件的记录。', {exact:true}).waitFor();
  await search.fill('');
  assert.equal((await visible()).length, 7);
  assert.equal(await countLine.textContent(), '共 7 条，最多保留 200 条');

  // Type chips. 文档 also covers archives and other attachments.
  const chips = popup.getByRole('group', {name:'按类型筛选'});
  const chip = name => chips.getByRole('button', {name, exact:true});
  for (const [name, expected] of [
    ['图片', ['橘猫.jpg','已移除.png']], ['视频', ['街舞.mp4']], ['音频', ['播客.mp3']],
    ['文档', ['说明书.pdf','素材包.zip','小说.epub']], ['全部', [...names, '已移除.png']]
  ]) {
    await chip(name).click();
    assert.deepEqual(await visible(), expected, name);
    assert.deepEqual(await chips.getByRole('button').evaluateAll(buttons => buttons.filter(b => b.getAttribute('aria-pressed') === 'true')
      .map(b => b.textContent)), [name]);
  }
  await chip('图片').click();
  await search.fill('猫');
  assert.deepEqual(await visible(), ['橘猫.jpg']);
  await chip('文档').click();
  assert.deepEqual(await visible(), []);
  await search.fill('');
  await chip('全部').click();

  // 删除记录 removes that record only. The file stays, and focus moves to the next row.
  const stored = () => popup.evaluate(async () => (await chrome.storage.local.get('recentDownloads')).recentDownloads.map(r => r.downloadId));
  await row('播客.mp3').getByRole('button', {name:'删除记录 播客.mp3', exact:true}).click();
  await row('播客.mp3').waitFor({state:'detached'});
  assert.deepEqual(await stored(), records.map(r => r.downloadId).filter(id => id !== ids[2]));
  assert.equal(await countLine.textContent(), '共 6 条，最多保留 200 条');
  assert.equal(await popup.evaluate(() => document.activeElement.getAttribute('aria-label')), '删除记录 说明书.pdf');
  assert.equal(await popup.locator('#announcement').textContent(), '已删除「播客.mp3」的记录，文件仍保留。');
  assert.deepEqual(await popup.evaluate(async id => (await chrome.downloads.search({id}))[0]?.exists, ids[2]), true);
  // Deleting inside a filtered view keeps the filter.
  await chip('文档').click();
  await row('素材包.zip').getByRole('button', {name:'删除记录 素材包.zip', exact:true}).click();
  await row('素材包.zip').waitFor({state:'detached'});
  assert.deepEqual(await visible(), ['说明书.pdf','小说.epub']);
  assert.equal(await countLine.textContent(), '找到 2 条，共 5 条，最多保留 200 条');
  assert.equal(await popup.evaluate(() => document.activeElement.getAttribute('aria-label')), '删除记录 小说.epub');
  await chip('全部').click();

  // The limit follows the settings page.
  await popup.evaluate(() => chrome.storage.local.set({shizhenSettings:{historyLimit:100}}));
  await popup.waitForFunction(() => document.querySelector('#recent-count').textContent === '共 5 条，最多保留 100 条');
  await row('橘猫.jpg').waitFor();

  // A file removed outside the popup updates its row in place.
  await popup.evaluate(id => chrome.downloads.erase({id}), ids[1]);
  await row('街舞.mp4').getByText('文件不可用', {exact:false}).waitFor();
  await dance.getByRole('button', {name:'在文件夹中显示 街舞.mp4'}).waitFor({state:'hidden'});

  // The popup stays within its width with long names and titles.
  await popup.evaluate(async () => {
    const {recentDownloads:rows} = await chrome.storage.local.get('recentDownloads');
    rows[0] = {...rows[0], filename:'非常长的文件名'.repeat(12) + '.jpg', title:'很长的帖子标题'.repeat(20)};
    await chrome.storage.local.set({recentDownloads:rows});
  });
  await popup.getByRole('button', {name:'本页资源', exact:true}).click();
  await popup.getByRole('button', {name:'最近保存'}).click();
  await row('非常长的文件名').waitFor();
  assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scrolling');
  if (process.env.SHIZHEN_RECENT_SCREENSHOT) await popup.screenshot({path:process.env.SHIZHEN_RECENT_SCREENSHOT, fullPage:true});

  // Clearing still asks first and keeps the files.
  await popup.getByRole('button', {name:'清空记录', exact:true}).click();
  await popup.getByRole('button', {name:'取消', exact:true}).click();
  assert.equal(await rows.count(), 5);
  await popup.getByRole('button', {name:'清空记录', exact:true}).click();
  await popup.getByRole('button', {name:'确认清空', exact:true}).click();
  await popup.getByText('还没有保存记录。', {exact:false}).waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await popup.locator('#recent-tools').isHidden(), true);
  assert.equal(await countLine.textContent(), '共 0 条，最多保留 100 条');
  assert.deepEqual(errors, []);
  console.log('Recent saves: data-URL thumbnails and type badges, time · host · title, search, type chips, single-record delete with focus, live limit, availability and clear flow passed.');
} finally {
  await context?.close();
  await rm(dir, {recursive:true, force:true});
}
