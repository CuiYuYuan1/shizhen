import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {resolveInlineMedia} from '../extension/inline-source.js';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined, headless:true});
const file = fileURLToPath(new URL('../extension/inline-target.js', import.meta.url));
const outer = '/author/status/122';
const quoted = '/source/status/311';
const poster = 'https://pbs.twimg.com/amplify_video_thumb/5432/img/thumb.jpg';
try {
  const page = await browser.newPage();
  await page.addInitScript({path:fileURLToPath(new URL('../extension/link-formats.js',import.meta.url))});
  let body;
  await page.route('**/*', r => r.request().isNavigationRequest()
    ? r.fulfill({contentType:'text/html; charset=utf-8', body}) : r.abort());
  async function load(markup) {
    body = markup;
    await page.goto('https://x.com/home');
    await page.addScriptTag({path:file});
  }
  const target = name => page.locator('#' + name).evaluate(v => globalThis.shizhenInlineTarget(v));
  await load('<article data-testid="tweet"><a href="' + outer + '"><time>Today</time></a><video id="parent"></video>' +
    '<div role="link" tabindex="0"><time>Yesterday</time><div data-testid="tweetText"><a href="/wrong/status/999">Link</a></div>' +
    '<div data-testid="tweetPhoto"><div data-testid="videoPlayer"><video id="quoted" poster="' + poster + '"></video></div></div></div></article>');
  let result = await target('quoted');
  assert.equal(result.quoted,true);
  assert.equal(result.postURL,'');
  assert.equal(result.outerPostURL,'https://x.com' + outer);
  assert.equal(result.onlyVideo,true);
  assert.equal(result.poster,poster);
  result = await target('parent');
  assert.equal(result.quoted,false);
  assert.equal(result.postURL,'https://x.com' + outer);
  assert.equal(result.onlyVideo,true);

  // Plain list items on these feeds have no article/main ancestor. Their title links own the media.
  await page.route('**/feed-test.svg.png',route=>route.fulfill({
    contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="red"/></svg>'
  }));
  for (const [feed,card,link] of [
    ['https://tieba.baidu.com/f?kw=test','j_thread_list','https://tieba.baidu.com/p/12345678'],
    ['https://www.zhihu.com/','TopstoryItem','https://www.zhihu.com/question/123/answer/456'],
    ['https://www.zhihu.com/follow','TopstoryItem','https://zhuanlan.zhihu.com/p/789']
  ]) {
    const image = '<img src="/feed-test.svg.png">';
    body = '<ul><li class="' + card + '"><h2 class="ContentItem-title"><a class="j_th_tit" href="' + link +
      '">当前帖子</a></h2>' + image + '<video src="https://cdn.example.test/clip.mp4"></video></li></ul><aside>' + image + '</aside>';
    await page.goto(feed);
    await page.addScriptTag({path:file});
    await page.locator('li img').evaluate(img=>img.decode());
    const picture = await page.locator('li img').evaluate(img=>shizhenInlineTarget(img));
    assert.ok(picture, 'recognize feed image on ' + feed);
    assert.equal(picture.postURL,link);
    const video = await page.locator('li video').evaluate(el=>shizhenInlineTarget(el));
    assert.equal(video.postURL,link);
    for (const item of [picture,video]) {
      assert.equal((await resolveInlineMedia(item,feed)).sourceURL,link);
      assert.equal((await resolveInlineMedia({...item,postURL:'https://example.test/p/999'},feed)).sourceURL,feed);
    }
    assert.equal(await page.locator('aside img').evaluate(img=>shizhenInlineTarget(img)),null);
  }

  body = '<div class="thread-card virtual-list-item"><div class="thread-card-wrapper"><a class="thread-content-link" href="/p/11256534842?fr=frs">'+
    '<div class="thread-title"><span class="tb-richtext">山间风景.pdf</span></div><div class="thread-image"><img width="220" height="222" '+
    'src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" data-src="/feed-test.svg.png"></div></a></div></div>';
  await page.goto('https://tieba.baidu.com/f?kw=test');
  await page.addScriptTag({path:file});
  await page.locator('img').evaluate(img=>img.decode());
  const threadImage=await page.locator('.thread-image img').evaluate(img=>shizhenInlineTarget(img));
  assert.equal(threadImage.src,'https://tieba.baidu.com/feed-test.svg.png');
  assert.equal(threadImage.postURL,'https://tieba.baidu.com/p/11256534842');
  assert.equal(threadImage.title,'山间风景.pdf');

  body = '<div class="ExploreSpecialCard"><a class="ExploreSpecialCard-banner" href="/special/42"><img src="/feed-test.svg.png"></a>'+
    '<a class="ExploreSpecialCard-title" href="/special/42">专题甲</a><a href="/question/99">相关问题</a></div>';
  await page.goto('https://www.zhihu.com/explore');
  await page.addScriptTag({path:file});
  await page.locator('img').evaluate(img=>img.decode());
  assert.equal(await page.locator('img').evaluate(img=>shizhenInlineTarget(img)?.postURL),'https://www.zhihu.com/special/42');

  const overlayLink = path => '<a aria-hidden="true" tabindex="-1" href="' + path + '"></a>';
  await load('<div role="link" data-href="' + outer + '">' + overlayLink(outer) + '<article><video id="parent"></video>' +
    '<div role="link" data-slot="embedded-tweet-frame" data-href="' + quoted + '">' + overlayLink(quoted) +
    '<article><a data-base-ui-tooltip-trigger href="' + quoted + '">Yesterday</a><video id="quoted"></video></article></div></article></div>');
  for (const source of ['data-href','overlay','date']) {
    if (source === 'overlay') await page.locator('[data-slot]').evaluate(el => el.removeAttribute('data-href'));
    if (source === 'date') await page.locator('[data-slot] > a').evaluate(el => el.remove());
    result = await target('quoted');
    assert.equal(result.postURL,'https://x.com' + quoted,source);
    assert.equal(result.outerPostURL,'https://x.com' + outer,source);
    assert.equal(result.quoted,true,source);
    assert.equal(result.onlyVideo,true,source);
  }
  assert.equal((await target('parent')).postURL,'https://x.com' + outer);
  const note = 'https://www.xiaohongshu.com/explore/1234567890abcdef12345678';
  body = '<div id="noteContainer"><div class="xgplayer"><video id="note"></video></div>' +
    '<div class="note-item"><div class="xgplayer"><video id="tile"></video></div></div></div>';
  await page.goto(note);
  await page.addScriptTag({path:file});
  await page.locator('video').evaluateAll(videos => {
    for (const video of videos) video.srcObject = document.createElement('canvas').captureStream();
  });
  const selected = await target('note');
  assert.equal(selected.src,'');
  assert.equal(selected.postURL,note);
  await assert.rejects(target('tile'),/没有可导出/);
  await page.evaluate(() => history.replaceState(null,'','/explore'));
  await assert.rejects(target('note'),/没有可导出/);
  await page.evaluate(async () => {
    window.chrome.runtime = {id:'test',onMessage:{addListener() {}}};
    window.chrome.storage={local:{get:async()=>({shizhenSettings:{inlineScope:'all',inlineDisplay:'always'}})},onChanged:{addListener(){}}};
    const video = document.getElementById('note');
    const canvas = document.createElement('canvas');
    video.muted = true;
    video.srcObject = canvas.captureStream(10);
    const ctx = canvas.getContext('2d');
    const draw = setInterval(() => ctx.fillRect(0,0,20,20),80);
    await video.play();
    window.stopDrawing = () => clearInterval(draw);
  });
  await page.addScriptTag({path:fileURLToPath(new URL('../extension/site-rules.js',import.meta.url))});
  await page.addScriptTag({path:fileURLToPath(new URL('../extension/ui-text.js',import.meta.url))});
  await page.addScriptTag({path:fileURLToPath(new URL('../extension/inline.js',import.meta.url))});
  const button = page.getByRole('button',{name:'下载这个视频',exact:true});
  assert.equal(await button.count(),0);
  await page.evaluate(url => history.pushState(null,'',url),note);
  await button.waitFor({state:'visible',timeout:4000});
  assert.equal(await button.count(),1);
  await page.evaluate(() => window.stopDrawing());
  console.log('Verified X quote targets and Xiaohongshu prerecorded-note stream ownership.');
} finally { await browser.close(); }
