import assert from 'node:assert/strict';
import { evalPopup, showButtonsEverywhere, until } from './support/toolbar.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(join(tmpdir(), 'shizhen-inline-'));
const downloads = join(dir, 'downloads');
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const media = [1, 2, 3].map(n => ({
  type:'video', media_url_https:'https://pbs.twimg.com/ext_tw_video_thumb/' + n + '/poster.jpg',
  video_info:{variants:[{content_type:'video/mp4', bitrate:1000, url:'https://video.twimg.com/ext_tw_video/' + n + '/vid/clip.mp4'}]}
}));
const player = (n, withSrc) => '<video controls muted loop width="256" height="144" title="视频 ' + n +
  '" poster="' + media[n-1].media_url_https + '"' + (withSrc ? ' src="' + media[n-1].video_info.variants[0].url + '"' : '') + '></video>';
const article = '<!doctype html><meta charset="utf-8"><title>两段视频</title><article><a href="/demo/status/123"><time>12:00</time></a>' +
  player(1, true) + player(2, false) + '</article>';
const photoPost = 'https://x.com/example/status/4321';
const photoBase = 'https://pbs.twimg.com/media/sample';
const photos = [1,2].map(n=>({type:'photo',media_url_https:photoBase+n+'.jpg'}));
const gallery = '<article><a href="/example/status/4321"><time>Today</time></a>' + photos.map((_,i)=>
  '<figure><a href="/example/status/4321/photo/'+(i+1)+'"><div data-testid="tweetPhoto">'+
  '<img width="180" height="120" src="'+photoBase+(i+1)+'?format=jpg&amp;name=small"></div></a></figure>').join('')+'</article>';
let context, server, httpServer, metadataReads = 0;
let rejectSecondDownload = false;
let duringMediaRead;
try {
  await mkdir(downloads);
  await mkdir(join(dir,'profile','Default'),{recursive:true});
  await writeFile(join(dir,'profile','Default','Preferences'), JSON.stringify({
    download:{default_directory:downloads,prompt_for_download:false}, savefile:{default_directory:downloads}
  }));
  for (const [n, size] of [[1, '160x96'], [2, '224x128']]) {
    execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','testsrc2=s=' + size + ':r=10','-f','lavfi','-i','sine',
      '-t','1.4','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',join(dir, n + '.mp4')]);
  }
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')], {stdio:'ignore'});
  const clips = await Promise.all([1,2].map(n => readFile(join(dir,n + '.mp4'))));
  const photo = execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=s=180x120','-frames:v','1','-f','image2pipe','-c:v','mjpeg','-']);
  const chart = execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','smptehdbars=s=640x360',
    '-frames:v','1','-f','image2pipe','-c:v','mjpeg','-']);
  const topic = `<!doctype html><meta charset="utf-8"><title>显示器色彩校准</title>
    <style>body{font:16px system-ui;margin:36px;color:#22303b}figure{width:max-content;margin:0}#later{margin-top:105vh}</style>
    <main><article><h1>显示器色彩校准</h1><figure id="first"><img src="/media/sample1.jpg" alt="灰阶参考图"></figure>
    <section id="later"><h2>标准色条</h2></section></article></main>
    <script>const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting)){
        document.querySelector('#later').insertAdjacentHTML('beforeend','<figure id="chart"><img src="/chart.jpg" alt="高清标准色条"></figure>');
        observer.disconnect();
      }
    });observer.observe(document.querySelector('#later'));</script>`;
  let originalPhotoReads = 0;
  const workbook = await readFile(new URL('./fixtures/budget.xlsx',import.meta.url));
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','sine=frequency=440:duration=2',join(dir,'lecture.wav')]);
  const wave = await readFile(join(dir,'lecture.wav'));
  const files = new Map([
    ['/lecture.wav',wave], ['/soundtrack.wav',wave], ['/episode-8',wave], ['/attached-budget',workbook],
    ['/manual.pdf',await readFile(new URL('./fixtures/manual.pdf',import.meta.url))],
    ['/notes.docx',await readFile(new URL('./fixtures/notes.docx',import.meta.url))],
    ['/blocked.pdf',Buffer.from('<!doctype html><title>Sign in</title>')]
  ]);
  const fileOrigin = 'https://files.example.test';
  const filePage = 'https://cdn.syndication.twimg.com/resources';
  const fileHTML = '<!doctype html><meta charset="utf-8"><title>附件测试</title><main><article>' +
    '<div id="player"><audio controls muted loop preload="metadata"><source src="' + fileOrigin + '/lecture.wav" type="audio/wav"></audio></div>' +
    '<div id="opaque-player"><audio controls preload="none" src="' + fileOrigin + '/episode-8"></audio></div>' +
    '<p id="sound"><a href="' + fileOrigin + '/soundtrack.wav">节目原声</a></p>' +
    '<p id="pdf"><a href="' + fileOrigin + '/manual.pdf">产品手册</a></p>' +
    '<p id="word"><a href="' + fileOrigin + '/notes.docx">会议记录</a></p>' +
    '<p id="excel"><a href="' + fileOrigin + '/attached-budget" download="年度预算.xlsx">项目附件</a></p>' +
    '<p id="ordinary"><a href="/guide">浏览指南</a></p></article></main>';
  const fileReads = [];
  const opaqueLink = 'https://files.example.test/asset-7';
  const attachmentRequests = [];
  function serve(req,res) {
    const path = new URL(req.url, 'https://localhost').pathname;
    res.setHeader('Access-Control-Allow-Origin','*');
    res.setHeader('Cache-Control','no-store');
    if (path === '/topic') {
      res.setHeader('Content-Type','text/html; charset=utf-8'); res.end(topic);
    } else if (path === '/chart.jpg') {
      res.setHeader('Content-Type','image/jpeg'); res.end(chart);
    } else if (path === '/resources') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(fileHTML);
    } else if (path === '/private.pdf') {
      res.removeHeader('Access-Control-Allow-Origin');
      res.setHeader('Content-Type','application/pdf');
      res.end(files.get('/manual.pdf'));
    } else if (files.has(path)) {
      fileReads.push([req.method,path]);
      res.setHeader('Content-Type',path.endsWith('.wav') ? 'audio/wav' : 'application/octet-stream');
      if (path === '/episode-8') {
        res.setHeader('Access-Control-Expose-Headers','Content-Disposition');
        res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''" + encodeURIComponent('节目原声.wav'));
      }
      res.end(req.method==='HEAD' ? undefined : files.get(path));
    } else if (path === '/asset-7') {
      attachmentRequests.push(req.method);
      res.setHeader('Content-Type','application/octet-stream');
      res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''" + encodeURIComponent('项目预算.xlsx'));
      res.setHeader('Access-Control-Expose-Headers','Content-Disposition');
      res.end(req.method === 'HEAD' ? undefined : workbook);
    } else if (path === '/example/status/4321') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(gallery);
    } else if (path.startsWith('/media/sample')) {
      if (new URL(req.url,'https://localhost').searchParams.get('name') === 'orig') originalPhotoReads++;
      res.setHeader('Content-Type','image/jpeg');
      res.end(photo);
    } else if (path === '/home') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end(article);
    } else if (path === '/tweet-result') {
      res.setHeader('Content-Type','application/json');
      const postId = new URL(req.url,'https://localhost').searchParams.get('id');
      if (postId === '4321') return res.end(JSON.stringify({id_str:postId,mediaDetails:photos}));
      metadataReads++;
      const post = postId === '456' ? {id_str:'456',mediaDetails:[media[0]],quoted_tweet:{id_str:'789',mediaDetails:[media[2]]}} :
        {id_str:'123',mediaDetails:media.slice(0,2)};
      res.end(JSON.stringify(post));
    } else if (path === '/timeline-preview') {
      res.setHeader('Content-Type','video/mp4');
      res.end(clips[1]);
    } else if (/^\/ext_tw_video\/[123]\/vid\/clip.mp4$/.test(path)) {
      // Chromium's video element sends Range; the extension reads the independent source in full.
      if (rejectSecondDownload && path.includes('/2/') && !req.headers.range) {
        res.writeHead(503).end();
        return;
      }
      const clip = clips[path.split('/')[2] === '1' ? 0 : 1];
      res.setHeader('Content-Type','video/mp4');
      if (!req.headers.range && duringMediaRead) {
        const changeRoute = duringMediaRead;
        duringMediaRead = null;
        changeRoute().then(() => res.end(clip), () => res.writeHead(500).end());
        return;
      }
      res.setHeader('Accept-Ranges','bytes');
      const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      if (range) {
        const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]),clip.length-1) : clip.length-1;
        if (start > end) return res.writeHead(416).end();
        res.writeHead(206, {'Content-Range':'bytes ' + start + '-' + end + '/' + clip.length});
        res.end(clip.subarray(start,end+1));
      } else res.end(clip);
    } else res.writeHead(404).end();
  }
  server = createServer({key:await readFile(join(dir,'key.pem')),cert:await readFile(join(dir,'cert.pem'))},serve);
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  httpServer = createHttpServer(serve);
  await new Promise(resolve=>httpServer.listen(0,'127.0.0.1',resolve));
  const hosts = ['forum.example.test','x.com','video.twimg.com','pbs.twimg.com','cdn.syndication.twimg.com','files.example.test'];
  const maps = ['MAP plain.example.test 127.0.0.1',...hosts.map(h => 'MAP ' + h + ' 127.0.0.1:' + server.address().port)].join(',');
  context = await chromium.launchPersistentContext(join(dir,'profile'), {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, ignoreDefaultArgs:['--disable-extensions'], downloadsPath:downloads,
    args:['--enable-unsafe-extension-debugging','--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules=' + maps]
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:extension});
  await showButtonsEverywhere(context,id);
  const tab = context.pages()[0];
  const imageActions = (page,selector) => page.locator(selector).getByRole('button',{name:/^(下载这张图片|做同款)$/});
  // Visit both generic origins before any toolbar invocation or site permission request.
  await tab.goto('http://plain.example.test:'+httpServer.address().port+'/topic');
  assert.equal(await tab.evaluate(()=>isSecureContext),false);
  await imageActions(tab,'#first').nth(1).waitFor();
  assert.equal(await imageActions(tab,'#first').count(),2);
  const [httpWorkbench] = await Promise.all([context.waitForEvent('page'),
    tab.locator('#first').getByRole('button',{name:'做同款',exact:true}).click()]);
  await httpWorkbench.waitForURL('chrome-extension://'+id+'/remix.html#remix-*');
  await httpWorkbench.locator('#picture').waitFor();
  assert.match(await httpWorkbench.locator('#description').textContent(),/原图 180 × 120/);
  await httpWorkbench.close();
  const forum = await context.newPage();
  await forum.goto('https://forum.example.test/topic');
  await imageActions(forum,'#first').nth(1).waitFor();
  await forum.reload();
  await imageActions(forum,'#first').nth(1).waitFor();
  assert.equal(await imageActions(forum,'#first').count(),2);
  assert.equal(await forum.locator('#chart').count(),0);
  await forum.locator('#later').scrollIntoViewIfNeeded();
  await imageActions(forum,'#chart').nth(1).waitFor();
  assert.equal(await imageActions(forum,'#chart').count(),2);
  if (process.env.SHIZHEN_INLINE_SCREENSHOT) await forum.locator('#later').screenshot({path:process.env.SHIZHEN_INLINE_SCREENSHOT});
  const [workbench] = await Promise.all([context.waitForEvent('page'),
    forum.locator('#chart').getByRole('button',{name:'做同款',exact:true}).click()]);
  await workbench.waitForURL('chrome-extension://'+id+'/remix.html#remix-*');
  await workbench.locator('#picture').waitFor();
  assert.match(await workbench.locator('#description').textContent(),/原图 640 × 360/);
  await workbench.close();
  await forum.bringToFront();
  const {targetInfos} = await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const target = targetInfos.find(t => t.url === tab.url());
  await cdp.send('Browser.setDownloadBehavior',{browserContextId:target.browserContextId,behavior:'default'});
  await forum.locator('#chart').getByRole('button',{name:'下载这张图片',exact:true}).click();
  await forum.locator('#chart').getByRole('button',{name:'显示文件',exact:true}).waitFor();
  const worker = context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://' + id + '/'));
  const [firstSave] = await worker.evaluate(()=>chrome.downloads.search({state:'complete'}));
  assert.deepEqual(await readFile(firstSave.filename),chart);
  assert.equal(forum.url(),'https://forum.example.test/topic');
  assert.equal((await worker.evaluate(()=>chrome.tabs.query({}))).length,2);
  await forum.close();
  await tab.goto(photoPost);
  console.log('First visit: unknown HTTP and HTTPS sites showed inline controls without opening the toolbar. After a reload, the lazy-loaded image had one pair of controls; remix and download resolved its exact source.');
  const popupURL = 'chrome-extension://' + id + '/popup.html';
  await tab.locator('figure').first().getByRole('button',{name:'下载这张图片',exact:true}).click();
  await tab.locator('figure').first().getByRole('button',{name:'显示文件',exact:true}).waitFor();
  await cdp.send('Extensions.triggerAction',{id,targetId:target.targetId});
  const photoPopup = await until(async () => (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url===popupURL),'X photo popup');
  const photoSession = await cdp.send('Target.attachToTarget',{targetId:photoPopup.targetId,flatten:false});
  const rowButtons = () => evalPopup(cdp,photoSession.sessionId,
    `Array.from(document.querySelectorAll('#items li'), row => Array.from(row.querySelectorAll('button:not([hidden])'), b => b.textContent))`);
  await until(async () => (await rowButtons()).length===2,'both X attachments');
  await until(async () => (await rowButtons())[0][0]==='重新下载','saved X photo already shows its file before any toolbar click');
  assert.deepEqual(await rowButtons(),[['重新下载','显示文件','做同款'],['下载','做同款']]);
  assert.equal(originalPhotoReads,1,'recognizing both photos must not re-download the original');
  await worker.evaluate(async () => {
    const [file] = await chrome.downloads.search({state:'complete'});
    await chrome.downloads.erase({id:file.id});
  });
  await until(async () => (await rowButtons())[0][0]==='下载','erased X photo is offered for download again');
  assert.deepEqual(await rowButtons(),[['下载','做同款'],['下载','做同款']]);
  await cdp.send('Target.closeTarget',{targetId:photoPopup.targetId});
  const [photoWorkbench] = await Promise.all([context.waitForEvent('page'),
    tab.locator('figure').nth(1).getByRole('button',{name:'做同款',exact:true}).click()]);
  await photoWorkbench.waitForURL('chrome-extension://' + id + '/remix.html#remix-*');
  await photoWorkbench.locator('#picture').waitFor();
  assert.match(await photoWorkbench.locator('#filename').innerText(),/附件 2/);
  await photoWorkbench.close();
  await tab.bringToFront();
  console.log('X gallery: saved and unsaved attachments showed the correct actions on opening the toolbar, then updated on removal.');
  await tab.goto('https://x.com/home');
  const button = tab.getByRole('button',{name:'下载这个视频',exact:true});
  await button.first().waitFor();
  assert.equal(await button.count(),1);
  assert.equal(metadataReads,0);
  await tab.locator('video').nth(1).evaluate((v, url) => { v.src = url; return v.play(); },media[1].video_info.variants[0].url);
  await button.nth(1).waitFor();
  // A scripted page click cannot trigger a browser download.
  await button.nth(1).evaluate(b => b.click());
  assert.equal(metadataReads,0);
  await tab.evaluate(() => history.pushState({}, '', '/demo/status/123'));
  rejectSecondDownload = true;
  await button.nth(1).click();
  const retry = tab.getByRole('button',{name:'重试下载',exact:true});
  await retry.waitFor();
  assert.match(await retry.getAttribute('title'),/503/);
  rejectSecondDownload = false;
  duringMediaRead = () => tab.evaluate(() => history.replaceState({}, '', '/demo/status/123?ref=timeline#video'));
  await retry.click();
  await tab.getByRole('button',{name:'显示文件',exact:true}).waitFor();
  assert.equal(await tab.locator('video').nth(1).evaluate(v => v.paused), false);
  assert.equal(tab.url(),'https://x.com/demo/status/123?ref=timeline#video');
  const {tabs, records} = await worker.evaluate(async () => ({
    tabs:await chrome.tabs.query({}), records:await chrome.downloads.search({state:'complete',filenameRegex:'\\.mp4$'})
  }));
  assert.equal(tabs.length,1);
  assert.equal(records.length,1);
  const file = records[0].filename;
  assert.match(basename(file),/附件 2.*\.mp4$/);
  const info = JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',file]));
  assert.deepEqual(info.streams.map(s=>s.codec_name).sort(),['aac','h264']);
  assert.equal(info.streams.find(s=>s.codec_type==='video').width,224);
  if (process.platform==='darwin') {
    execFileSync('qlmanage',['-t','-s','128','-o',dir,file],{timeout:15000});
    assert.ok((await readFile(join(dir,basename(file) + '.png'))).length > 100);
  }
  assert.equal(metadataReads,2);
  console.log('Same-document navigation, HTTP 503 retry, tracking/hash changes while saving, and second attachment passed.');
  const backHome = tab.waitForURL('https://x.com/home');
  await tab.evaluate(() => history.back());
  await backHome;
  const quoteMarkup = '<article id="quoted-post"><a href="/user/status/456"><time>Today</time></a><span>引用</span>' +
    '<div role="link" tabindex="0"><time>Yesterday</time><div data-testid="videoPlayer">' + player(3,false) + '</div></div></article>';
  await tab.evaluate(async markup => {
    document.querySelector('article').remove();
    document.body.insertAdjacentHTML('beforeend',markup);
    const v = document.querySelector('video');
    v.src = URL.createObjectURL(await (await fetch('/timeline-preview')).blob());
    await v.play();
  },quoteMarkup);
  const quoteButton = tab.locator('#quoted-post').getByRole('button',{name:'下载这个视频',exact:true});
  await quoteButton.click();
  await tab.getByRole('button',{name:'显示文件',exact:true}).waitFor();
  const saved = await worker.evaluate(() => chrome.downloads.search({state:'complete',filenameRegex:'\\.mp4$',orderBy:['-startTime']}));
  assert.equal(saved.length,2);
  assert.match(basename(saved[0].filename),/X 帖子 789 - 附件 1/);
  const width = execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width','-of','csv=p=0',saved[0].filename]).toString().trim();
  assert.equal(width,'224');
  assert.equal(tab.url(),'https://x.com/home');
  assert.equal(await worker.evaluate(async () => (await chrome.tabs.query({})).length),1);
  // Feed virtualization can leave the same video element on screen under a different parent post.
  duringMediaRead = () => tab.locator('#quoted-post > a').evaluate(a => { a.href = '/someone/status/900'; });
  await tab.locator('#quoted-post').getByRole('button',{name:'重新下载',exact:true}).click();
  await quoteButton.waitFor();
  assert.equal(await tab.getByRole('button',{name:'显示文件',exact:true}).count(),0);
  assert.equal(await worker.evaluate(async () => (await chrome.downloads.search({state:'complete',filenameRegex:'\\.mp4$'})).length),3);
  console.log('Back to the timeline: a blob video in an anonymous quote saved the quoted attachment, and a recycled card discarded the old result.');
  await tab.goto(filePage);
  const audioButtonName = '下载这个音频', documentButtonName = '下载这个文档';
  const quickButton = (row,name) => tab.locator(row).getByRole('button',{name,exact:true});
  await quickButton('#player',audioButtonName).waitFor();
  await quickButton('#excel',documentButtonName).waitFor();
  assert.equal(await tab.locator('#ordinary').getByRole('button').count(),0);
  assert.deepEqual(fileReads.filter(([,path]) => path !== '/lecture.wav'),[]);
  const playing = tab.locator('#player audio');
  await playing.evaluate(audio => audio.play());
  const completed = () => worker.evaluate(() => chrome.downloads.search({state:'complete',orderBy:['-startTime']}));
  const beforeFiles = (await completed()).length;
  for (const [row,role,name,path] of [
    ['#player',audioButtonName,'lecture.wav','/lecture.wav'], ['#sound',audioButtonName,'soundtrack.wav','/soundtrack.wav'],
    ['#opaque-player',audioButtonName,'节目原声.wav','/episode-8'],
    ['#pdf',documentButtonName,'manual.pdf','/manual.pdf'], ['#word',documentButtonName,'notes.docx','/notes.docx'],
    ['#excel',documentButtonName,'年度预算.xlsx','/attached-budget']
  ]) {
    const original = await tab.locator(row + ' > :first-child').boundingBox();
    const button = quickButton(row,role);
    const badge = await button.boundingBox();
    assert.ok(original && badge && (badge.x >= original.x + original.width - 1 || badge.y >= original.y + original.height - 1),
      'Button overlaps the player or link in ' + row);
    await button.click();
    await quickButton(row,'显示文件').waitFor();
    const [record] = await completed();
    assert.equal(basename(record.filename),name);
    assert.deepEqual(await readFile(record.filename),files.get(path));
    assert.equal(tab.url(),filePage);
    assert.equal(await worker.evaluate(async () => (await chrome.tabs.query({})).length),1);
    assert.equal(await playing.evaluate(audio => audio.paused),false);
  }
  assert.deepEqual(fileReads.filter(([,path])=>path==='/episode-8').map(([method])=>method),['HEAD','GET']);
  const ordinary = tab.locator('#ordinary a');
  await ordinary.evaluate((a,url) => { a.href=url; },fileOrigin+'/blocked.pdf');
  await quickButton('#ordinary',documentButtonName).click();
  await quickButton('#ordinary','重试下载').waitFor();
  assert.equal((await completed()).length,beforeFiles+6);
  await ordinary.evaluate(a => { a.href='/guide'; });
  await quickButton('#ordinary','重试下载').waitFor({state:'hidden'});
  await ordinary.evaluate((a,url) => { a.href=url; },fileOrigin+'/private.pdf');
  await quickButton('#ordinary',documentButtonName).click();
  await quickButton('#ordinary','显示文件').waitFor();
  const [crossSiteFile] = await completed();
  assert.deepEqual(await readFile(crossSiteFile.filename),files.get('/manual.pdf'));
  assert.equal((await completed()).length,beforeFiles+7);
  assert.equal(tab.url(),filePage);
  console.log('Audio player and audio/PDF/Word/Excel links saved original files inline; ordinary links stayed untouched, playback continued, mislabeled HTML failed in place.');
  await tab.reload();
  await quickButton('#pdf',documentButtonName).click();
  await quickButton('#pdf','显示文件').waitFor();
  assert.equal((await completed()).length,beforeFiles+7,'a repeat click should find the original file');
  assert.equal(fileReads.filter(([method,path])=>path==='/manual.pdf' && method === 'GET').length,1);
  const pastePage = await context.newPage();
  await pastePage.goto(popupURL);
  await pastePage.locator('summary').click();
  await pastePage.locator('#post-link').fill(opaqueLink);
  await pastePage.getByRole('button',{name:'识别',exact:true}).click();
  const fileButton = pastePage.getByRole('button',{name:'下载 项目预算.xlsx',exact:true});
  await fileButton.waitFor();
  assert.deepEqual(attachmentRequests,['HEAD']);
  const beforeTabs = context.pages().length;
  await fileButton.click();
  const redownload = pastePage.getByRole('button',{name:'重新下载 项目预算.xlsx',exact:true});
  await redownload.waitFor();
  assert.equal(context.pages().length,beforeTabs);
  assert.deepEqual(attachmentRequests,['HEAD','GET']);
  const savedFile = await worker.evaluate(async () => (await chrome.downloads.search({state:'complete',orderBy:['-startTime'],limit:1}))[0].filename);
  assert.equal(basename(savedFile),'项目预算.xlsx');
  assert.deepEqual(await readFile(savedFile),workbook);
  console.log('A pasted extensionless link preserved its UTF-8 Excel filename and original bytes.');
  const showWorkbook = pastePage.getByRole('button',{name:'在文件夹中显示 项目预算.xlsx',exact:true});
  await showWorkbook.waitFor();
  assert.equal(await fileButton.count(),0,'an open resource list updates when the task finishes');
  await pastePage.getByRole('button',{name:'识别',exact:true}).click();
  await showWorkbook.waitFor();
  assert.deepEqual(attachmentRequests,['HEAD','GET','HEAD']);
  assert.equal((await completed()).length,beforeFiles+8);
  await redownload.click();
  await until(async()=>(await completed()).length===beforeFiles+9,'redownload completed');
  await redownload.waitFor();
  assert.equal(context.pages().length,beforeTabs);
  assert.deepEqual(attachmentRequests,['HEAD','GET','HEAD','GET']);
  const [copy] = await completed();
  assert.notEqual(copy.filename,savedFile);
  assert.deepEqual(await readFile(copy.filename),workbook);
  await pastePage.getByRole('button',{name:'最近保存'}).click();
  const rows = pastePage.locator('#recent-items li');
  await rows.filter({hasText:'项目预算.xlsx'}).waitFor();
  const pdfRow = rows.filter({hasText:'manual.pdf'});
  await pdfRow.getByRole('button',{name:'在文件夹中显示 manual.pdf'}).waitFor();
  assert.match(await pdfRow.getByRole('link').getAttribute('href'), /^https:\/\/cdn\.syndication\.twimg\.com\//);
  const countBefore = await rows.count();
  assert.ok(countBefore >= beforeFiles+7);
  const [localWorkbench] = await Promise.all([context.waitForEvent('page'),
    pdfRow.getByRole('button',{name:'做同款',exact:true}).click()]);
  await localWorkbench.waitForURL('chrome-extension://' + id + '/remix.html#remix-*');
  await localWorkbench.locator('#local-file').waitFor();
  assert.equal(await localWorkbench.locator('#filename').innerText(),'manual.pdf');
  await localWorkbench.close();
  await worker.evaluate(id=>chrome.downloads.erase({id}),copy.id);
  const unavailable = rows.filter({hasText:basename(copy.filename)});
  await unavailable.getByText('文件不可用',{exact:false}).last().waitFor();
  assert.equal(await unavailable.getByRole('button',{name:/在文件夹中显示/}).count(),0);
  await unavailable.getByRole('button',{name:'做同款',exact:true}).waitFor();
  assert.deepEqual(await readFile(copy.filename),workbook);
  await pastePage.getByRole('button',{name:'清空记录',exact:true}).click();
  await pastePage.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(await rows.count(),countBefore);
  await pastePage.getByRole('button',{name:'清空记录',exact:true}).click();
  await pastePage.getByRole('button',{name:'确认清空',exact:true}).click();
  await pastePage.getByText('还没有保存记录。',{exact:false}).waitFor();
  assert.equal(await rows.count(),0);
  await pastePage.getByRole('button',{name:'本页资源',exact:true}).click();
  await fileButton.waitFor();
  assert.equal(await pastePage.getByRole('button',{name:'重新下载',exact:true}).count(),0);
  assert.deepEqual(await readFile(savedFile),workbook);
  assert.equal((await completed()).length,beforeFiles+8);
  console.log('A repeated inline save reused the local PDF; recent saves showed files from both entry points, safe source links and a cancellable clear that preserved the files.');
} finally {
  try { await context?.close(); }
  finally {
    httpServer?.closeAllConnections();
    if (httpServer?.listening) await new Promise(resolve=>httpServer.close(resolve));
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  }
}
