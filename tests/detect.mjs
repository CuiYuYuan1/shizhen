import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { scanPage, getXMedia } from '../extension/detect.js';
import { resourceFromLink, resourceSuffixes } from '../extension/shared.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless:true, executablePath:process.env.CHROME_BIN || undefined });
const page = await browser.newPage();
let html;
await page.route('**/*', route => route.request().isNavigationRequest()
  ? route.fulfill({contentType:'text/html; charset=utf-8', body:route.request().frame() === page.mainFrame() ? html : '<html></html>'})
  : route.abort());
async function scan(path, body, resources = []) {
  html = '<!doctype html><html><head><title>Test post</title></head><body>' + body + '</body></html>';
  await page.goto(path);
  if (resources.length) await page.evaluate(names => {
    const original = performance.getEntriesByType.bind(performance);
    performance.getEntriesByType = type => type === 'resource' ? names.map(name => ({name})) : original(type);
  },resources);
  return page.evaluate(scanPage,resourceSuffixes);
}
try {
  const item = (id,media) => '<article data-testid="tweet"><a href="/author/status/'+id+'"><time>Now</time></a>'+media+'</article>';
  const base = 'https://video.twimg.com/ext_tw_video/111/pu/';
  const post = await scan('https://x.com/name/status/101',item('100','<img src="https://pbs.twimg.com/media/wrong.jpg">')+
    item('101','<img src="https://pbs.twimg.com/media/test.jpg:small"><img src="https://pbs.twimg.com/profile_images/avatar.jpg"><video src="blob:https://x.com/token" poster="https://pbs.twimg.com/ext_tw_video_thumb/111/pu/img/p.jpg"></video>'),[
    base+'pl/main.m3u8',base+'pl/avc1/320x200/video-only.m3u8',base+'vid/avc1/0/clip.m4s',base+'vid/640x360/f.mp4',base.replace('111','222')+'pl/main.m3u8'
  ]);
  assert.equal(post.xPostId,'101');
  assert.deepEqual(post.items.map(x=>x.url),['https://pbs.twimg.com/media/test.jpg?name=orig',base+'pl/main.m3u8']);
  const reddit = await scan('https://www.reddit.com/r/x/comments/ab123/text/', '<shreddit-post id="t3_x1" content-href="https://v.redd.it/unrelated"></shreddit-post><shreddit-post id="t3_ab123" content-href="https://v.redd.it/testvideo"><video><source src="https://v.redd.it/testvideo/DASH_480.mp4"></video></shreddit-post>');
  assert.deepEqual(reddit.items.map(x=>x.url),['https://v.redd.it/testvideo/HLSPlaylist.m3u8']);
  const generic = await scan('https://forum.test/posts/1','<article><img width="220" height="180" alt="cat" src="/small.jpg" srcset="/small.jpg 220w, /large.jpg 1200w"><video src="blob:https://forum.test/s"></video><video><source type="video/mp4" src="/demo.mp4"></video><aside><img width="500" height="400" src="/ad.jpg"></aside></article>');
  assert.deepEqual(generic.items.map(x=>x.url).sort(),['https://forum.test/demo.mp4','https://forum.test/large.jpg']);
  const embedded = await scan('https://forum.test/posts/9', '<article>' +
    '<div data-config="malformed" data-url="javascript:invalid"></div>' +
    `<div data-config='{"video":{"url":"media/main.m3u8","pic":"/cover.jpg"}}'><video></video></div>` +
    '<iframe src="https://player.example/embed/?src=../movie.mp4"></iframe>' +
    '<iframe hidden src="https://hidden.example/frame"></iframe>' +
    '<iframe src="https://www.youtube.com/embed/sample?src=https://wrong.test/clip.mp4"></iframe>' +
    '<aside><iframe src="https://ads.example/embed?src=/ad.mp4"></iframe></aside>' +
    '<article><div data-mp4="/other-post.mp4"></div></article>' +
    '<script type="application/json">{"recommendations":["https://ad.test/preload.mp4"]}</script></article>');
  assert.deepEqual(embedded.items.map(i=>i.url),['https://forum.test/posts/media/main.m3u8','https://player.example/movie.mp4']);
  assert.equal(embedded.items[0].thumbnail,'https://forum.test/cover.jpg');
  assert.deepEqual(embedded.frameURLs,['https://player.example/embed/?src=../movie.mp4']);
  const playlist = '<div class="player"><video></video><script type="text/plain">var player_aaaa = ' +
    '{"url":"/show/main.m3u8","encrypt":"0","poster":{"type":"jpeg"}};</script></div>';
  const sidebar = '<aside><script type="text/plain">var player_aaaa = {"url":"/wrong.mp4"};</script></aside>';
  const mac = await scan('https://forum.test/posts/9','<article>' + playlist + sidebar + '</article>');
  assert.deepEqual(mac.items.map(i=>i.url),['https://forum.test/show/main.m3u8']);
  assert.deepEqual((await scan('https://forum.test/posts/9',playlist+'<aside><video></video></aside>')).items,[]);
  assert.deepEqual((await scan('https://forum.test/posts/9',playlist.replace('"0"','"2"'))).items,[]);
  const hints = result => result.resources.map(r=>resourceFromLink(r.url,r)).filter(Boolean);
  const mkv = await scan('https://forum.test/t/3','<article><video><source src="/clip" type="video/x-matroska"></video><a href="/other.mkv">附件</a></article>');
  assert.equal(mkv.items[0].format,'mkv');
  assert.equal(hints(mkv)[0].format,'mkv');
  const attachments = await scan('https://forum.test/t/2','<article>' +
    '<a href="/api/id" download="月报.docx">月报</a><a href="/api/get?filename=table.XLSX">季度表</a>' +
    '<audio title="采访"><source type="audio/mpeg" src="/audio/120"></audio>' +
    '<a href="/picture.HEIC">照片</a><a href="/download">说明书.pdf</a>' +
    '<embed src="/view/9" type="application/pdf"><a href="javascript:void(0)" download="fake.doc">bad</a>' +
    '<a href="#" download="fake.xls">bad</a><a href="/faq">帮助</a>' +
    '<aside><a href="/advert.pdf">广告</a></aside><article><a href="/other.pdf">其他帖子</a></article></article>');
  assert.deepEqual(hints(attachments).map(i=>[i.kind,i.format]),
    [['document','docx'],['document','xlsx'],['audio','mp3'],['image','heic'],['document','pdf'],['document','pdf']]);
  const extra = await scan('https://forum.test/posts/9','<article>' +
    '<img width="92" height="92" alt="图例" src="/legend.PNG"><img class="icon" width="92" height="92" src="/tool.jpg">'+
    '<div role="img" aria-label="海报" style="width:200px;height:125px;background-image:url(/poster.GIF)"></div>'+
    '<a href="/data%2EXLSX">表格</a><a href="/asset/92?FileName=plot.JPEG">照片</a>'+
    '<a download href="/opaque">原图.png</a><a href="/export/12?format=csv">导出</a>'+
    '<a href="/opaque?response-content-disposition=attachment%3Bfilename%2A%3DUTF-8%27%27deck.PPTX">演示</a>'+
    '<embed type="image/jpg" src="/render-image/99"><object type="image/png" data="/render/chart"></object>'+
    '<a href="/data.ZIP">压缩包</a><a href="/article">海报.png</a><a href="/files/viewer.html?filename=fake.jpg">浏览文件</a>'+
    '<a href="/go?url=https%3A%2F%2Fexample.org%2Fwrong.png">浏览</a><a href="/file.png.exe">伪装</a>'+
    '<article><img width="400" height="400" src="/other.png"><a href="/other.pptx">其他作品</a></article></article>');
  assert.deepEqual(extra.items.map(i=>i.url),['https://forum.test/legend.PNG','https://forum.test/poster.GIF']);
  assert.deepEqual(hints(extra).map(i=>[i.format,i.sourceName]),[
    ['xlsx','data.XLSX'],['jpeg','plot.JPEG'],['png','原图.png'],['csv',''],['pptx','deck.PPTX'],
    ['jpeg',''],['png',''],['zip','data.ZIP']
  ]);
  const fileLinks=await scan('https://forum.test/posts/10','<article>'+
    '<a href="/drawing.SVG">矢量图原件</a><a href="/book.epub">阅读</a><a href="/layout.psd">设计稿</a>'+
    '<a href="/bundle.7z">7z</a><a href="/bundle.RAR">RAR</a><a href="/config.JSON">JSON</a><a href="/readme.MD">说明</a>'+
    '<a download="demo.projectdata" href="/opaque">下载原件</a><a download href="/opaque-two">另一份.customdata</a>'+
    '<a href="/unknown.projectdata">普通导航</a><a download="app.sh" href="/script">脚本</a>'+
    '<a aria-hidden="true" href="/logo.svg"><svg></svg></a><script src="/app.js"></script>'+
    '<a download="invalid.data" type="text/html" href="/login">登录</a></article>');
  assert.deepEqual(hints(fileLinks).map(i=>[i.kind,i.format]),['svg','epub','psd','7z','rar','json','md','projectdata','customdata'].map(f=>['file',f]));
  const scopedX = await scan('https://x.com/d/status/43','<main class="[--x-sidebar-wide:20rem]">'+item('42','<a href="/wrong.xls">wrong</a>')+
    item('43','<a href="https://t.co/short" title="https://cdn.example/table.xlsx">cdn.example/table.xlsx</a>'+
      '<div role="link"><time>yesterday</time><a href="/quote.pdf">wrong</a></div>')+'</main>');
  assert.deepEqual(hints(scopedX).map(i=>i.url),['https://cdn.example/table.xlsx']);
  const cdn = 'https://upos-test.bilivideo.com/';
  const dash = {video:[{baseUrl:cdn+'low.m4s',codecs:'avc1',width:720,height:480},{base_url:cdn+'hevc.m4s',codecs:'hev1',width:1920,height:1080,bandwidth:3000},{baseUrl:cdn+'high.m4s',codecs:'avc1',width:1920,height:1080,bandwidth:1500}],audio:[{baseUrl:cdn+'low-audio.m4s',codecs:'mp4a',bandwidth:128000},{baseUrl:cdn+'sound.m4s',codecs:'mp4a',bandwidth:320000}]};
  const biliUrl = 'https://www.bilibili.com/video/BVtest1/?p=2';
  const player = tracks => '<script>window.__playinfo__='+JSON.stringify({data:{dash:tracks}})+';</script><video src="blob:https://www.bilibili.com/a"></video>';
  const bili = await scan(biliUrl,player(dash));
  assert.equal(bili.items[0].url,cdn+'high.m4s');
  assert.equal(bili.items[0].audioUrl,cdn+'sound.m4s');
  assert.equal((await scan(biliUrl,player({...dash,audio:[]}))).items.length,0);
  await scan(biliUrl,player(dash));
  await page.evaluate(()=>history.pushState({},'',location.pathname+'?p=3'));
  assert.equal((await page.evaluate(scanPage)).items.length,0);
  const payload = {id_str:'121',mediaDetails:[{type:'video',media_url_https:'https://pbs.twimg.com/thumb.jpg',video_info:{variants:[
    {content_type:'video/mp4',url:'https://video.twimg.com/vid/300x200/low.mp4',bitrate:100},
    {content_type:'video/mp4',url:'https://evil.test/video.mp4',bitrate:100000},
    {content_type:'video/mp4',url:'https://video.twimg.com/vid/1920x1080/best.mp4',bitrate:3000} ]}}]};
  const fetcher=async(req,options)=>{assert.equal(new URL(req).hostname,'cdn.syndication.twimg.com');assert.equal(options.credentials,'omit');return Response.json(payload);};
  assert.equal((await getXMedia('121',fetcher))[0].url,'https://video.twimg.com/vid/1920x1080/best.mp4');
  assert.deepEqual(await getXMedia('122',fetcher),[]);
  console.log('Post-scoped X, Reddit, HTML5/srcset, Bilibili A/V, stale SPA and public metadata checks passed.');
} finally { await browser.close(); }
