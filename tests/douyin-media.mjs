import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {scanDouyinMedia} from '../extension/douyin-media.js';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
test('抖音推荐卡只使用同一作品、同一播放器的完整 MP4', async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://www.douyin.com/**',route => route.fulfill({contentType:'text/html; charset=utf-8',body:
    '<div class="video_101" data-e2e="feed-video"><xg-video-container><video></video></xg-video-container></div>' +
    '<div class="foo video_202 bar" data-e2e="feed-active-video"><span data-e2e="video-desc">当前作品</span><xg-video-container><video></video></xg-video-container></div>'}));
  await page.goto('https://www.douyin.com/?recommend=1');
  const target = await page.evaluate(() => {
    const video = document.querySelector('[data-e2e="feed-active-video"] video');
    video.src = URL.createObjectURL(new Blob());
    const cdn = 'https://v26-web.douyinvod.com/';
    const track = (videoFormat,src,rate) => ({videoFormat,bitRate:rate,width:1920,height:1080,playAddr:[{src}]});
    window.player = {video,root:video.parentElement,dash:true,config:{videoUrl:[{src:cdn+'full?br=800'}]},videoList:[
      track('dash',cdn+'video-only',5000),track('mp4','https://unrelated.example/file.mp4',8000),
      {...track('mp4',cdn+'locked',9000),playerAccessKey:'private'},track('mp4',cdn+'lower',500),track('mp4',cdn+'full?br=800',800)
    ]};
    return {src:video.src,postURL:'https://www.douyin.com/video/202'};
  });
  const expected = {title:'当前作品',sourceURL:target.postURL,item:{kind:'video',format:'mp4',label:'作品视频',
    url:'https://v26-web.douyinvod.com/full?br=800',width:1920,height:1080}};
  assert.deepEqual(await page.evaluate(scanDouyinMedia,target),expected);
  assert.deepEqual(await page.evaluate(scanDouyinMedia),expected);
  assert.equal(await page.evaluate(scanDouyinMedia,{...target,postURL:'https://www.douyin.com/video/101'}),null);
  assert.equal(await page.evaluate(scanDouyinMedia,{...target,postURL:'https://other.example/video/202'}),null);
  await page.evaluate(() => {
    window.player.videoList[4].playAddr.unshift({src:'https://other.douyinvod.com/mirror'});
    window.player.videoList[3].bitRate=1500;
  });
  assert.deepEqual(await page.evaluate(scanDouyinMedia,target),expected);
  assert.equal(await page.evaluate(scanDouyinMedia,{...target,src:'blob:stale'}),null);
  await page.evaluate(() => { window.player.root=null; window.player.video=document.querySelector('video'); });
  assert.equal(await page.evaluate(scanDouyinMedia,target),null);
  await page.evaluate(() => { window.player.video=document.querySelector('[data-e2e="feed-active-video"] video'); window.player.videoList[4].dataSize=300*1024*1024; });
  assert.equal((await page.evaluate(scanDouyinMedia,target)).item.url,'https://v26-web.douyinvod.com/lower');
  await page.evaluate(() => { window.player.videoList=window.player.videoList.slice(0,3); });
  assert.equal(await page.evaluate(scanDouyinMedia,target),null);
  await page.evaluate(() => {
    window.player.dash=false;
    window.player.video.src='https://v26-web.douyinvod.com/locked';
  });
  assert.equal(await page.evaluate(scanDouyinMedia),null);
});
