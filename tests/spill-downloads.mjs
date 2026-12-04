import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {until} from './support/toolbar.mjs';

// Files above the default 64 MiB threshold go through the real offscreen queue and download page.
// Each held transfer pauses halfway so the test can see the temp file before Chrome saves the result.
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const MIB = 1024 ** 2;
const dir = await mkdtemp(join(tmpdir(), 'shizhen-spill-'));
const downloads = join(dir, 'downloads');
const files = new Map([
  ['big.txt', Buffer.alloc(72 * MIB, '拾帧大文件测试 0123456789 abcdefghij\n')],
  ['held.txt', Buffer.alloc(80 * MIB, '取消测试 0123456789\n')],
  // A PDF header without the trailer: the response is read to the end, then rejected.
  ['bad.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(72 * MIB, 'not a pdf ')])],
]);
const types = {txt:'text/plain; charset=utf-8', pdf:'application/pdf', mp4:'video/mp4', webp:'image/webp'};
const held = new Map();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const server = createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice(1));
  const bytes = files.get(name);
  if (!bytes) { res.writeHead(404).end(); return; }
  res.writeHead(200, {'Content-Type':types[name.split('.').pop()], 'Content-Length':bytes.length,
    'Access-Control-Allow-Origin':'*', 'Cache-Control':'no-store'});
  if (!held.has(name)) { res.end(bytes); return; }
  res.write(bytes.subarray(0, bytes.length >> 1));
  held.set(name, () => res.end(bytes.subarray(bytes.length >> 1)));
});

let context;
try {
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'nullsrc=s=640x360:r=10:d=36,geq=random(1)*255:128:128',
    '-f', 'lavfi', '-i', 'sine=duration=36', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-g', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', join(dir, 'noise.mp4')]);
  files.set('noise.mp4', await readFile(join(dir, 'noise.mp4')));
  assert.ok(files.get('noise.mp4').length > 66 * MIB, 'the video must exceed the 64 MiB spill threshold');
  await mkdir(downloads);
  const profile = join(dir, 'profile');
  await mkdir(join(profile, 'Default'), {recursive:true});
  await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify({download:{default_directory:downloads, prompt_for_download:false}}));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  context = await chromium.launchPersistentContext(profile, {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, downloadsPath:downloads, acceptDownloads:true,
    ignoreDefaultArgs:['--disable-extensions'], args:['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path:extension});
  const origin = 'chrome-extension://' + id + '/';
  // An idle download page lists the shared OPFS folder. The popup page may enqueue toolbar jobs.
  const harness = context.pages()[0];
  await harness.goto(origin + 'download.html');
  const popup = await context.newPage();
  await popup.goto(origin + 'popup.html');
  const targets = await cdp.send('Target.getTargets', {filter:[{type:'tab', exclude:false}, {exclude:true}]});
  await cdp.send('Browser.setDownloadBehavior', {behavior:'default',
    browserContextId:targets.targetInfos.find(t => t.url === harness.url()).browserContextId});
  const temp = () => harness.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('shizhen-temp', {create:true});
    const names = [];
    for await (const name of folder.keys()) names.push(name);
    return names.sort();
  });
  const saved = downloadId => harness.evaluate(async id => (await chrome.downloads.search({id}))[0], downloadId);
  const savedNamed = stem => harness.evaluate(async stem => (await chrome.downloads.search({}))
    .filter(d => d.filename.includes(stem)).map(d => d.filename), stem);
  const item = name => harness.evaluate(async url => (await import('./shared.js')).resourceFromLink(url), base + name);
  const keyOf = raw => harness.evaluate(async raw => (await import('./history.js')).assetKey(raw), raw);
  const state = key => harness.evaluate(async key =>
    (await chrome.storage.session.get('toolbarDownloads-regular'))['toolbarDownloads-regular']?.[key], key);
  async function enqueue(name) {
    const raw = await item(name);
    const reply = await popup.evaluate(raw => chrome.runtime.sendMessage({type:'popup-download', items:[raw],
      title:'大文件', sourceURL:location.origin, force:true}), raw);
    assert.equal(reply?.ok, true, JSON.stringify(reply));
    return keyOf(raw);
  }
  const settled = key => until(async () => {
    const current = await state(key);
    return current && !['queued', 'reading', 'saving'].includes(current.phase) && current;
  }, 'job settles');
  async function spilled(name, before) {
    await until(async () => (await temp()).some(entry => !before.includes(entry)), name + ' spills to OPFS');
  }

  // A recent file of another page must survive the sweep that runs when the offscreen document starts.
  const leftover = await harness.evaluate(async () => {
    const file = await (await import('./temp-store.js')).createTempFile();
    await file.write(new Uint8Array(16));
    await file.close();
    return file.name;
  });
  const idle = [leftover];

  held.set('big.txt', null);
  const bigKey = await enqueue('big.txt');
  await spilled('big.txt', idle);
  held.get('big.txt')();
  held.delete('big.txt');
  const big = await settled(bigKey);
  assert.equal(big.phase, 'done');
  assert.deepEqual(await temp(), idle, 'the offscreen job removes its temp file after Chrome saved it');
  const savedBig = await saved(big.downloadId);
  assert.equal(savedBig.state, 'complete');
  assert.equal(sha256(await readFile(savedBig.filename)), sha256(files.get('big.txt')));

  held.set('held.txt', null);
  const heldKey = await enqueue('held.txt');
  await spilled('held.txt', idle);
  assert.equal((await popup.evaluate(key => chrome.runtime.sendMessage({type:'popup-cancel', key}), heldKey))?.ok, true);
  assert.equal((await settled(heldKey)).phase, 'cancelled');
  held.delete('held.txt');
  assert.deepEqual(await temp(), idle, 'cancelling removes the partial temp file');
  assert.deepEqual(await savedNamed('held'), []);

  const badKey = await enqueue('bad.pdf');
  const bad = await settled(badKey);
  assert.equal(bad.phase, 'failed');
  assert.match(bad.error, /文档不符/);
  assert.deepEqual(await temp(), idle, 'a rejected document leaves no temp file');
  assert.deepEqual(await savedNamed('bad'), []);

  held.set('noise.mp4', null);
  const videoKey = await enqueue('noise.mp4');
  await spilled('noise.mp4', idle);
  held.get('noise.mp4')();
  held.delete('noise.mp4');
  const video = await settled(videoKey);
  assert.equal(video.phase, 'done', video.error);
  assert.deepEqual(await temp(), idle, 'video inputs and output are removed after the save');
  const savedVideo = (await saved(video.downloadId)).filename;
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', savedVideo]));
  assert.deepEqual(info.streams.map(s => s.codec_name).sort(), ['aac', 'h264']);
  assert.equal(info.streams.find(s => s.codec_type === 'video').width, 640);
  assert.ok(Number(info.format.duration) > 30);

  // The download page (download.js) keeps its own scope per run.
  const record = 'job-' + crypto.randomUUID();
  await harness.evaluate(async ({record, raw}) => chrome.storage.session.set({[record]:{item:raw, sourceURL:location.origin,
    privateMode:false, title:'大文件'}}), {record, raw:await item('big.txt')});
  held.set('big.txt', null);
  const page = await context.newPage();
  await page.goto(origin + 'download.html#' + record);
  await spilled('download page', idle);
  held.get('big.txt')();
  held.delete('big.txt');
  await page.locator('#status').filter({hasText:'下载完成'}).waitFor({timeout:30_000});
  await until(async () => JSON.stringify(await temp()) === JSON.stringify(idle), 'download page releases its temp file');
  const [pageSave] = await harness.evaluate(() => chrome.downloads.search({state:'complete', orderBy:['-startTime'], limit:1}));
  assert.notEqual(pageSave.id, big.downloadId);
  assert.equal(sha256(await readFile(pageSave.filename)), sha256(files.get('big.txt')));
  await page.close();

  // With PNG chosen, the download page keeps its scope until 另存原始图片 has saved the WebP.
  files.set('photo.webp', Buffer.from(await harness.evaluate(async () => {
    const canvas = new OffscreenCanvas(96, 64), ctx = canvas.getContext('2d');
    ctx.fillStyle = '#2a7'; ctx.fillRect(0, 0, 96, 64);
    return [...new Uint8Array(await (await canvas.convertToBlob({type:'image/webp', quality:0.9})).arrayBuffer())];
  })));
  const imageRecord = 'job-' + crypto.randomUUID();
  await harness.evaluate(async ({record, raw}) => {
    await chrome.storage.local.set({shizhenSettings:{imageFormat:'png'}});
    await chrome.storage.session.set({[record]:{item:raw, sourceURL:location.origin, privateMode:false, title:'原图'}});
  }, {record:imageRecord, raw:await item('photo.webp')});
  const imagePage = await context.newPage();
  await imagePage.goto(origin + 'download.html#' + imageRecord);
  await imagePage.locator('#status').filter({hasText:'下载完成'}).waitFor({timeout:30_000});
  await imagePage.locator('#original').click();
  await imagePage.locator('#status').filter({hasText:'原件已保存'}).waitFor({timeout:30_000});
  const [webp, png] = await harness.evaluate(() => chrome.downloads.search({state:'complete', orderBy:['-startTime'], limit:2}));
  assert.ok(png.filename.endsWith('.png') && webp.filename.endsWith('.webp'), png.filename + ' ' + webp.filename);
  assert.deepEqual(await readFile(webp.filename), files.get('photo.webp'));
  assert.deepEqual(await temp(), idle);

  assert.deepEqual(await temp(), idle, 'the startup sweep kept the recent file');
  await harness.evaluate(async name => (await (await navigator.storage.getDirectory()).getDirectoryHandle('shizhen-temp')).removeEntry(name), leftover);
  console.log('OPFS 落盘下载通过：72 MiB 文档和约 85 MB 视频经后台队列写入临时文件后保存，取消和校验失败都清理临时文件，下载页保存后同样清理且另存原始图片照常可用，启动清理保留其他页面的新文件。');
} finally {
  await context?.close();
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(dir, {recursive:true, force:true});
}
