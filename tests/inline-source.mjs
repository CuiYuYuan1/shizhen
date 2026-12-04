import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolveInlineMedia, resolveInlineVideo } from '../extension/inline-source.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_BIN || undefined});
const page = await browser.newPage();
let html;
await page.route('**/*', route => route.request().isNavigationRequest() ?
  route.fulfill({contentType:'text/html',body:html}) : route.abort());
async function target(url, body) {
  html = '<!doctype html><title>Test</title>' + body;
  await page.goto(url);
  await page.addScriptTag({path:fileURLToPath(new URL('../extension/inline-target.js', import.meta.url))});
  return page.locator('video').last().evaluate(v => globalThis.shizhenInlineTarget(v));
}
const x = 'https://x.com/home';
const poster = id => 'https://pbs.twimg.com/ext_tw_video_thumb/' + id + '/pu/img/thumb.jpg';
const src = id => 'https://video.twimg.com/ext_tw_video/' + id + '/pu/vid/640x480/source.mp4';
const photo = {type:'photo',media_url_https:'https://pbs.twimg.com/media/still.jpg'};
const xt = id => ({type:'video', media_url_https:poster(id),
  video_info:{variants:[{content_type:'video/mp4',url:src(id),bitrate:500}]}});
const mockPost = (id, details) => {
  globalThis.fetch = async value => {
    assert.equal(new URL(value).searchParams.get('id'), id);
    return Response.json({id_str:id, mediaDetails:details});
  };
};
try {
  const row = id => '<a href="/demo/status/' + id + '"><time>Today</time></a>';
  let clicked = await target(x, '<article>' + row('1') + '</article><article>' + row('22') +
    '<video poster="' + poster('333') + '"></video><video poster="' + poster('444') + '"></video></article>');
  mockPost('22', [photo, xt('333'), xt('444')]);
  let job = await resolveInlineVideo(clicked, x);
  assert.equal(job.item.url, src('444'));
  assert.equal(job.item.label, '附件 3 · 帖子视频');
  await assert.rejects(resolveInlineVideo({...clicked, poster:''}, x), /确定/);
  await assert.rejects(resolveInlineVideo({...clicked, poster:poster('555')}, x), /确定/);
  await assert.rejects(resolveInlineVideo({...clicked, postURL:'https://x.com/demo/status/22/video/2'},x), /确定/);
  assert.equal((await resolveInlineVideo(clicked, 'https://x.com/elsewhere')).item.url, src('444'));
  await assert.rejects(resolveInlineVideo(clicked, 'https://other.example/home'), /切换/);

  mockPost('22',[photo, xt('333')]);
  await assert.rejects(resolveInlineVideo({...clicked,poster:''},x), /确定/);
  mockPost('22',[photo,xt('333'),xt('444')]);
  const mediaPage = 'https://x.com/demo/status/22/video/2';
  clicked = await target(mediaPage, '<div role="dialog"><video></video></div>');
  assert.equal((await resolveInlineVideo(clicked,mediaPage)).item.url, src('333'));
  clicked = await target(x, '<article>' + row('1') + '<div data-testid="quoteTweet">' + row('22') +
    '<video poster="' + poster('444') + '"></video></div></article>');
  assert.equal((await resolveInlineVideo(clicked,x)).item.url, src('444'));
  assert.equal((await resolveInlineVideo({...clicked, postURL:'https://wrong.example/status/22', src:src('444')}, x)).item.url,src('444'));
  await assert.rejects(resolveInlineVideo({...clicked, postURL:'https://wrong.example/status/22', src:src('111')},x), /确定/);

  // The quoted card on a timeline can have an unlinked <time> and no status URL of its own.
  const quoteTarget = {pageURL:x, postURL:'', outerPostURL:'https://x.com/demo/status/11', quoted:true,
    poster:poster('444'), onlyVideo:true, src:'blob:https://x.com/player'};
  const calls = [];
  const parent = {id_str:'11', quoted_tweet:{id_str:'22',mediaDetails:[photo, xt('444')]}};
  const fullQuote = {id_str:'22',mediaDetails:[photo, xt('444')]};
  globalThis.fetch = async value => {
    const id = new URL(value).searchParams.get('id');
    calls.push(id);
    return Response.json(id === '11' ? parent : fullQuote);
  };
  job = await resolveInlineVideo(quoteTarget,x);
  assert.equal(job.title,'X 帖子 22');
  assert.equal(job.sourceURL,'https://x.com/i/web/status/22');
  assert.equal(job.item.label,'附件 2 · 帖子视频');
  assert.equal(job.item.url,src('444'));
  assert.deepEqual(calls,['11']);
  parent.mediaDetails = [xt('111')];
  assert.equal((await resolveInlineVideo({...quoteTarget,poster:''},x)).item.url, src('444'));
  await assert.rejects(resolveInlineVideo({...quoteTarget,poster:poster('111')},x), /确定/);
  await assert.rejects(resolveInlineVideo({...quoteTarget,poster:'',onlyVideo:false},x), /确定/);
  parent.quoted_tweet.mediaDetails.push({type:'video'});
  fullQuote.mediaDetails.push({type:'video'});
  await assert.rejects(resolveInlineVideo({...quoteTarget,poster:''},x), /确定/);
  fullQuote.mediaDetails[2] = xt('555');
  assert.equal((await resolveInlineVideo({...quoteTarget,poster:poster('555')},x)).item.url, src('555'));
  parent.quoted_tweet.mediaDetails.pop();
  // If markup misses a quote boundary, require a matching media key before using quote metadata.
  assert.equal((await resolveInlineVideo({...quoteTarget,quoted:false,postURL:quoteTarget.outerPostURL},x)).item.url,src('444'));
  await assert.rejects(resolveInlineVideo({...quoteTarget,quoted:false,postURL:quoteTarget.outerPostURL,poster:''},x), /确定/);
  delete parent.quoted_tweet.mediaDetails;
  calls.length=0;
  assert.equal((await resolveInlineVideo(quoteTarget,x)).item.url,src('444'));
  assert.deepEqual(calls,['11','22']);
  parent.quoted_tweet.id_str = '22/bad';
  calls.length=0;
  await assert.rejects(resolveInlineVideo(quoteTarget,x), /确定/);
  assert.deepEqual(calls,['11']);

  const reddit = 'https://www.reddit.com/r/test';
  clicked = await target(reddit, '<shreddit-player playback-hls="https://v.redd.it/ab222/HLSPlaylist.m3u8"><video></video></shreddit-player>');
  assert.equal((await resolveInlineVideo(clicked,reddit)).item.url,'https://v.redd.it/ab222/HLSPlaylist.m3u8');
  clicked = await target(reddit, '<shreddit-post id="t3_ab222"><shreddit-player playback-hls="https://v.redd.it/ab222/HLSPlaylist.m3u8"><video></video></shreddit-player></shreddit-post>');
  assert.equal((await resolveInlineVideo(clicked,reddit)).sourceURL,'https://www.reddit.com/comments/ab222');
  const bili = 'https://www.bilibili.com/video/BV123';
  clicked = await target(bili, '<div class="bpx-player-video-wrap"><video src="blob:https://www.bilibili.com/mse"></video></div>');
  const injection = {tabId:1, documentIds:['one']};
  const item = {kind:'video',url:'https://cdn.bilivideo.com/v.m4s',audioUrl:'https://cdn.bilivideo.com/a.m4s'};
  let currentBili = bili + '/?spm_id_from=tracking&p=1#reply';
  globalThis.chrome = {scripting:{executeScript:async({target}) => {
    assert.deepEqual(target,injection);
    return [{result:{pageUrl:currentBili,items:[item]}}];
  }}};
  assert.equal((await resolveInlineVideo(clicked,bili,injection)).item.audioUrl,item.audioUrl);
  await assert.rejects(resolveInlineVideo({...clicked,biliMain:false},bili,injection), /完整视频/);
  for (currentBili of [bili+'?p=2', bili+'other','https://unrelated.example/video/BV123']) {
    await assert.rejects(resolveInlineVideo(clicked,bili,injection), /分 P/);
  }
  const bluesky = 'https://bsky.app';
  const blueskyPath = '/profile/demo.example/post/3n2opitysuc2j';
  const thumb = 'https://video.bsky.app/watch/did%3Aplc%3Ademo/abc/thumbnail.jpg';
  clicked = await target(bluesky + '/', '<article><a href="' + blueskyPath + '">Today</a><video poster="' + thumb + '"></video></article>');
  const playlist = 'https://video.bsky.app/watch/did%3Aplc%3Ademo/abc/playlist.m3u8';
  globalThis.fetch = async () => Response.json({thread:{post:{
    uri:'at://did:plc:demo/app.bsky.feed.post/3n2opitysuc2j', author:{did:'did:plc:demo',handle:'demo.example'},
    embed:{$type:'app.bsky.embed.video#view',playlist,thumbnail:thumb}
  }}});
  assert.equal((await resolveInlineVideo(clicked, bluesky + '/')).item.url, playlist);
  await assert.rejects(resolveInlineVideo({...clicked,poster:thumb.replace('abc','def')},bluesky + '/'), /确定/);
  const generic = 'https://forum.example.test/thread';
  clicked = await target(generic, '<video src="/one.mp4"></video><video title="第二段" src="/two.mp4"></video>');
  assert.equal((await resolveInlineVideo(clicked,generic)).item.url,'https://forum.example.test/two.mp4');
  await assert.rejects(resolveInlineVideo({...clicked,src:'file:///not-allowed.mp4'},generic), /完整视频/);
  clicked = await target(generic, '<base href="/clips/"><div data-mp4="first.mp4"><video></video></div>' +
    '<div data-m3u8="second.m3u8"><div class="dplayer"><video></video></div></div>');
  job = await resolveInlineVideo(clicked,generic);
  assert.equal(job.item.url,'https://forum.example.test/clips/second.m3u8');
  assert.equal(job.item.format,'hls');
  clicked = await target(generic,'<div data-mp4="/wrong.mp4"><video></video><video></video></div>');
  assert.equal(clicked.playerURL,undefined);
  await page.evaluate(() => {
    const [first,other] = document.querySelectorAll('video');
    first.src = 'blob:' + location.origin + '/first';
    other.src = 'blob:' + location.origin + '/other';
    window.dp = {video:first,options:{video:{url:'/first.mp4'}}};
    window.shizhenResourceLog = {names:() => ['https://forum.example.test/earlier.mp4']};
  });
  const capture = () => page.locator('video').last().evaluate(v => globalThis.shizhenInlineTarget(v));
  globalThis.chrome.scripting.executeScript = async ({func,args,target}) => {
    assert.deepEqual(target,injection);
    return [{result:await page.evaluate(func,args[0])}];
  };
  clicked = await capture();
  assert.equal(clicked.playerURL,undefined);
  await assert.rejects(resolveInlineVideo(clicked,generic,injection),/完整视频/);
  await page.evaluate(() => {
    window.art = {video:document.querySelectorAll('video')[1],option:{url:'/other.mp4'}};
  });
  assert.equal((await resolveInlineVideo(clicked,generic,injection)).item.url,'https://forum.example.test/other.mp4');
  await page.evaluate(() => { document.querySelectorAll('video')[1].src = 'blob:' + location.origin + '/replacement'; });
  await assert.rejects(resolveInlineVideo(clicked,generic,injection),/完整视频/);
  const fallbackFeed = 'https://www.youtube.com/';
  clicked = await target(fallbackFeed,'<div data-mp4="/unrelated.mp4"><video></video></div>');
  assert.equal(clicked.playerURL,undefined);
  await assert.rejects(resolveInlineVideo({...clicked,src:'https://cdn.example/preview.mp4'},fallbackFeed,injection),/作品播放页/);
  html = '<meta charset="utf-8"><audio controls preload="none"><source src="/talk" type="audio/mpeg"></audio>' +
    '<audio controls preload="none" src="/stream-id"></audio>' +
    '<a href="https://t.co/abcd" title="https://cdn.example/notes.docx">notes</a>' +
    '<a href="/v5" download="预算.xlsx">获取附件</a>' +
    '<object data="/view" type="application/pdf"></object>' +
    '<a href="/home">首页</a><a href="#details.pdf">目录.pdf</a>' +
    '<audio src="blob:https://x.com/buffer"></audio><iframe src="/index.html"></iframe>';
  await page.goto(x);
  for (const f of ['link-formats.js','inline-target.js']) {
    await page.addScriptTag({path:fileURLToPath(new URL('../extension/'+f,import.meta.url))});
  }
  const captures = await page.locator('audio,a,object,iframe').evaluateAll(elements => elements.map(el => globalThis.shizhenInlineTarget(el)));
  assert.deepEqual(captures.map(t=>t?.format), ['mp3','','docx','xlsx','pdf',undefined,undefined,undefined,undefined]);
  assert.equal(captures[2].src,'https://cdn.example/notes.docx');
  globalThis.fetch=async()=>assert.fail('Known types are local classifications');
  assert.equal((await resolveInlineMedia(captures[3],x)).item.sourceName,'预算.xlsx');
  await assert.rejects(resolveInlineMedia({...captures[3],format:'docx'},x),/不符|匹配/);
  await assert.rejects(resolveInlineMedia(captures[3],'https://evil.example/'),/来源/);
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'https://x.com/stream-id');
    assert.equal(options.method,'HEAD');
    return new Response(null,{headers:{'Content-Type':'audio/flac','Content-Disposition':'inline; filename=live.flac'}});
  };
  assert.equal((await resolveInlineMedia(captures[1],x)).item.sourceName,'live.flac');
  globalThis.fetch=async()=>new Response(null,{headers:{'Content-Type':'application/pdf'}});
  await assert.rejects(resolveInlineMedia(captures[1],x),/匹配/);
  globalThis.fetch=async()=>{throw new TypeError('network error')};
  globalThis.chrome.permissions={contains:async()=>false};
  await assert.rejects(resolveInlineMedia(captures[1],x),err=>err.permissionOrigin==='https://x.com');
  console.log('Inline source: exact player, X attachments/quotes/dialogs, stale SPA, Reddit and paired Bilibili tracks passed.');
} finally { await browser.close(); }
