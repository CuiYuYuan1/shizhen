import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { scanPage, getXMedia } from '../extension/detect.js';
import { resourceFromLink, resourceSuffixes } from '../extension/shared.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless:true, executablePath:process.env.CHROME_BIN || undefined });
const page = await browser.newPage();
await page.addInitScript({path:fileURLToPath(new URL('../extension/link-formats.js',import.meta.url))});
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
  // Scroll through a mounted list past the generic 80-item cap, then append and reuse a card.
  for (const [feed, card, href, photo] of [
    ['https://x.com/home', (i,body) => i === 83 ?
      '<article data-testid="tweet"><div data-testid="quoteTweet"><a href="/other/status/990"><time>Later</time></a></div>'+
      '<a data-base-ui-tooltip-trigger href="/author/status/83">Today</a>'+body+'</article>' : item(i,body),
      i => 'https://x.com/i/web/status/'+i, i => 'https://pbs.twimg.com/media/frame'+i+'.jpg'],
    ['https://tieba.baidu.com/f?kw=test', (i,body) => '<li class="j_thread_list"><a href="/p/999">引用</a><a class="j_th_tit" href="/p/'+i+'">帖子 '+i+'</a>'+body+'</li>',
      i => 'https://tieba.baidu.com/p/'+i, i => 'https://imgsrc.baidu.com/frame'+i+'.jpg'],
    ['https://www.zhihu.com/', (i,body) => '<div class="Card TopstoryItem"><div class="ContentItem AnswerItem"><meta itemprop="url" content="https://www.zhihu.com/question/42/answer/'+i+'"><h2 class="ContentItem-title"><a href="/question/42/answer/'+i+'">回答 '+i+'</a></h2>'+body+'</div></div>',
      i => 'https://www.zhihu.com/question/42/answer/'+i, i => 'https://pic.zhimg.com/frame'+i+'.jpg']
  ]) {
    const content = i => card(i,'<img width="220" height="180" '+
      (feed.includes('zhihu.com') ? 'src="/thumbnail.jpg" data-actualsrc="'+photo(i)+'"' : 'src="'+photo(i)+'"')+
      '><a href="/附件'+i+'.pdf">PDF</a>');
    await scan(feed,'<main>'+Array.from({length:81},(_,i)=>content(i+1)).join('')+'</main>');
    await page.evaluate(markup => {
      window.addEventListener('scroll', () => document.querySelector('main').insertAdjacentHTML('beforeend',markup),{once:true});
      window.scrollTo(0,document.documentElement.scrollHeight);
    },content(82));
    await page.waitForFunction(()=>document.querySelector('main').childElementCount===82);
    await page.addStyleTag({content:'main > :last-child { min-height:100vh }'});
    await page.locator('main > :last-child').evaluate(node=>node.scrollIntoView());
    for (const i of [82,83]) {
      if (i===83) await page.locator('main > :last-child').evaluate((node,markup)=>{
        const html=document.createElement('template'); html.innerHTML=markup; node.replaceChildren(...html.content.firstElementChild.childNodes);
      },content(i));
      const visible=await page.evaluate(scanPage,resourceSuffixes);
      assert.equal(visible.pageUrl,feed);
      assert.deepEqual(visible.items.map(item=>item.url),[photo(i)+(feed.includes('x.com')?'?name=orig':'')],feed+' current card');
      assert.deepEqual(visible.resources.map(r=>decodeURI(new URL(r.url).pathname)),['/附件'+i+'.pdf']);
      assert.equal(visible.sourceURL,href(i));
      if(feed.includes('x.com')) assert.equal(visible.xPostId,String(i));
      assert.equal(visible.isFeed,true);
    }
  }
  const modernTieba=await scan('https://tieba.baidu.com/f?kw=test','<div class="feed-list-container"><div class="virtual-list-item">'+
    '<div class="thread-card virtual-list-item"><div class="thread-card-wrapper"><a class="thread-content-link" href="/p/11256534842?fr=frs">'+
    '<div class="thread-link-zone"><div class="thread-title"><span class="tb-richtext">山间风景.pdf</span></div></div>'+
    '<img width="40" height="40" alt="用户" src="/profile.png"><img width="24" height="24" alt="等级" src="/level.png">'+
    '<div class="thread-image"><div class="image-list-item lazy-img-wrapper"><img width="220" height="222" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" data-src="https://imgsrc.baidu.com/mountain.png"></div></div></a></div></div></div></div>');
  assert.equal(modernTieba.title,'山间风景.pdf');
  assert.equal(modernTieba.sourceURL,'https://tieba.baidu.com/p/11256534842');
  assert.deepEqual(modernTieba.items.map(x=>x.url),['https://imgsrc.baidu.com/mountain.png']);
  assert.deepEqual(modernTieba.resources,[]);
  const special=await scan('https://www.zhihu.com/explore','<div class="ExploreSpecialCard">'+
    '<a href="/special/42" class="ExploreSpecialCard-banner"><img width="490" height="160" src="https://pic2.zhimg.com/cover.png"></a>'+
    '<a class="ExploreSpecialCard-title" href="/special/42">专题甲</a><a href="/question/99">相关问题</a></div>');
  assert.equal(special.title,'专题甲');
  assert.equal(special.sourceURL,'https://www.zhihu.com/special/42');
  assert.deepEqual(special.items.map(item=>item.url),['https://pic2.zhimg.com/cover.png']);
  const textOnly=await scan('https://tieba.baidu.com/f?kw=test','<main><li class="j_thread_list"><a class="j_th_tit" href="/p/42">纯文字</a></li></main>'+
    '<meta property="og:image" content="/forum-banner.jpg"><aside><li class="j_thread_list"><img width="300" height="200" src="/other.jpg"></li></aside>');
  assert.deepEqual(textOnly.items,[]);
  assert.equal(textOnly.sourceURL,'https://tieba.baidu.com/p/42');
  assert.equal(textOnly.title,'纯文字');
  const wrapped = await scan('https://x.com/home','<div role="link">'+item('61',
    '<img src="https://pbs.twimg.com/media/own.jpg"><div role="link"><a href="/other/status/62"><time>Earlier</time></a>'+
    '<img src="https://pbs.twimg.com/media/quote.jpg"><a href="/quote.pdf">引用附件</a></div><a href="/own.pdf">正文附件</a>')+'</div>');
  assert.equal(wrapped.xPostId,'61');
  assert.deepEqual(wrapped.items.map(it=>it.url),['https://pbs.twimg.com/media/own.jpg?name=orig']);
  assert.deepEqual(wrapped.resources.map(it=>new URL(it.url).pathname),['/own.pdf']);
  const onScreen = await scan('https://x.com/home','<div style="position:fixed;left:110vw;width:200px">'+
    item('70','<div style="height:100vh"></div>')+'</div>'+item('71','<img src="https://pbs.twimg.com/media/current.jpg">'));
  assert.equal(onScreen.xPostId,'71');
  for (const path of ['https://tieba.baidu.com/p/123','https://www.zhihu.com/question/42/answer/83']) {
    const detail=await scan(path,'<article><img src="/original.jpg" width="220" height="180"><a href="/manual.pdf">原帖文档</a></article>');
    assert.equal(detail.isFeed,false);
    assert.equal(detail.sourceURL,path);
    assert.deepEqual(detail.items.map(item=>new URL(item.url).pathname),['/original.jpg']);
  }
  const reddit = await scan('https://www.reddit.com/r/x/comments/ab123/text/', '<shreddit-post id="t3_x1" content-href="https://v.redd.it/unrelated"></shreddit-post><shreddit-post id="t3_ab123" content-href="https://v.redd.it/testvideo"><video><source src="https://v.redd.it/testvideo/DASH_480.mp4"></video></shreddit-post>');
  assert.deepEqual(reddit.items.map(x=>x.url),['https://v.redd.it/testvideo/HLSPlaylist.m3u8']);
  const generic = await scan('https://forum.test/posts/1','<article><img width="220" height="180" alt="cat" src="/small.jpg" srcset="/small.jpg 220w, /large.jpg 1200w"><video src="blob:https://forum.test/s"></video><video><source type="video/mp4" src="/demo.mp4"></video><aside><img width="500" height="400" src="/ad.jpg"></aside></article>');
  assert.deepEqual(generic.items.map(x=>x.url).sort(),['https://forum.test/demo.mp4','https://forum.test/large.jpg']);
  const png = await page.evaluate(() => {
    const canvas=document.createElement('canvas'); canvas.width=384; canvas.height=192;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.route('https://forum.test/quality/*.png',route=>route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')}));
  const quality=await scan('https://forum.test/gallery','<article>'+
    '<img src="/quality/pixels.png" width="800" height="500">'+
    '<img src="/quality/thumb.png" data-original="/quality/orig.png">'+
    '<a href="/quality/linked.png"><img src="/quality/preview.png"></a>'+
    '<img width="200" srcset="/quality/dense.png 2x">'+
    '<img src="/quality/thumb.png" data-actualsrc="/quality/cdn.png">'+
    '</article>');
  const byName=name=>quality.items.find(i=>i.url.endsWith('/'+name+'.png'));
  assert.deepEqual([byName('pixels').width,byName('pixels').height],[384,192]);
  assert.equal(byName('orig').sourceQuality,'original');
  assert.equal(byName('orig').width,undefined);
  for(const name of ['cdn','linked']){
    assert.equal(byName(name).sourceQuality,'candidate');
    assert.equal(byName(name).width,undefined);
  }
  assert.equal(byName('dense').width,undefined);
  const renditions = await scan('https://forum.test/selection','<article>'+
    '<img alt="merged" src="/quality/thumb.png" srcset="/quality/thumb.png 200w" data-srcset="/quality/thumb.png 200w, /quality/large.png?sig=a,b%2Fc 1600w">'+
    '<img alt="already large" src="/quality/full.png" data-srcset="/quality/tiny.png 96w, /quality/mid.png 160w">'+
    '<a href="/quality/linked-thumb.png"><img alt="linked thumb" src="/quality/linked-thumb.png" data-actualsrc="/quality/detail.png"></a>'+
    '<picture><source media="(max-width:1px)" srcset="/quality/other-crop.png 3x">'+
    '<source srcset="/quality/current.png, /quality/dense-large.png 2x"><img alt="crop" src="/quality/fallback.png"></picture>'+
    '<img alt="lower density" src="/quality/regular.png" srcset="/quality/half.png 0.5x">'+
    '</article>');
  const rendition = label => renditions.items.find(i=>i.label===label)?.url;
  assert.equal(rendition('merged'),'https://forum.test/quality/large.png?sig=a,b%2Fc');
  assert.equal(rendition('already large'),'https://forum.test/quality/full.png');
  assert.equal(rendition('linked thumb'),'https://forum.test/quality/detail.png');
  assert.equal(rendition('crop'),'https://forum.test/quality/dense-large.png');
  assert.equal(rendition('lower density'),'https://forum.test/quality/regular.png');
  assert.equal(post.items[0].sourceQuality,'original');
  assert.equal(post.items[0].width,undefined);
  assert.equal(post.items[1].width,undefined);
  await scan('https://forum.test/streams','<article><video>'+
    '<source src="/current.mp4" type="video/mp4"><source src="/other.mp4" type="video/mp4"></video></article>');
  await page.evaluate(()=>{
    const video=document.querySelector('video');
    Object.defineProperties(video,{currentSrc:{value:location.origin+'/current.mp4'},readyState:{value:1},
      videoWidth:{value:1280},videoHeight:{value:720}});
  });
  const tracks=(await page.evaluate(scanPage,resourceSuffixes)).items;
  assert.deepEqual(tracks.map(i=>[i.width,i.height]),[[1280,720],[undefined,undefined]]);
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
  const linkedPhotos = await scan('https://forum.test/topic','<main><article>'+
    '<a href="/medium.jpg"><img width="300" height="200" src="/small.jpg" data-original="/full.jpg"></a>'+
    '<a download href="/explicit.jpg"><img width="300" height="200" src="/other.jpg" data-original="/other-full.jpg"></a>'+
    '<a href="/independent.jpg">海报</a><a href="/manual.pdf"><img width="300" height="200" src="/manual-cover.jpg"></a></article></main>');
  assert.deepEqual(linkedPhotos.items.map(i=>new URL(i.url).pathname),['/full.jpg','/other-full.jpg','/manual-cover.jpg']);
  assert.deepEqual(hints(linkedPhotos).map(i=>new URL(i.url).pathname),['/explicit.jpg','/independent.jpg','/manual.pdf']);
  await page.evaluate(()=>delete globalThis.shizhenLinks);
  assert.deepEqual(await page.evaluate(scanPage,resourceSuffixes),{needsImageHelper:true});
  await page.evaluate(()=>document.querySelector('article').innerHTML='<video><source src="/embedded.mp4" type="video/mp4"></video>');
  await page.addScriptTag({content:'globalThis.testScanPage = '+scanPage.toString()});
  const frameOnly=await page.evaluate(suffixes=>globalThis.testScanPage(suffixes,[location.href]),resourceSuffixes);
  assert.deepEqual(frameOnly.items.map(i=>new URL(i.url).pathname),['/embedded.mp4']);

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
  const videoVariant=(await getXMedia('121',fetcher))[0];
  assert.deepEqual([videoVariant.width,videoVariant.height],[1920,1080]);
  const xPhoto=await getXMedia('121',async()=>Response.json({id_str:'121',mediaDetails:[{
    type:'photo',media_url_https:'https://pbs.twimg.com/media/pic.jpg',original_info:{width:2048,height:1536}}]}));
  assert.deepEqual([xPhoto[0].sourceQuality,xPhoto[0].width,xPhoto[0].height],['original',2048,1536]);
  assert.deepEqual(await getXMedia('122',fetcher),[]);
  console.log('Post-scoped X, Reddit, HTML5/srcset, Bilibili A/V, stale SPA and public metadata checks passed.');
} finally { await browser.close(); }
