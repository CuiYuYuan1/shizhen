import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {normalizeBaiduVideoURL,scanHaokanMedia} from '../extension/baidu-media.js';

test('贴吧播放和保存使用同一 HTTPS 地址，保留原路径与查询参数', () => {
  const src = 'http://tb-video.bdstatic.com/example.mp4?opaque=ab%2Bcd#v';
  for (const page of ['https://tieba.baidu.com/', 'https://c.tieba.baidu.com/p/123']) {
    assert.equal(normalizeBaiduVideoURL(src,page),src.replace('http:','https:'));
  }
  for (const page of ['https://not-tieba.baidu.com/', 'https://tieba.baidu.com.evil.example/']) {
    assert.equal(normalizeBaiduVideoURL(src,page),src);
  }
  const other = 'http://tb-video.bdstatic.com.evil.example/file.mp4';
  assert.equal(normalizeBaiduVideoURL(other,'https://tieba.baidu.com/'),other);
});

test('好看视频通过页面实际播放器所属卡片和作品 ID 确认完整的媒体', async t => {
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const row = id => ({id,title:'作品 '+id,url:'/v?vid='+id,
    play_url:'https://vd2.bdstatic.com/full/'+id+'.mp4?sig=a%2Bb',
    previewUrlHttp:'https://vd2.bdstatic.com/preview/'+id+'.mp4',vip:0,is_pay_column:0});
  const rows = [row('101'), row('102'), row('103'), {...row('104'),vip:1},
    {...row('105'),is_pay_column:1}, {...row('106'),play_url:''},
    {...row('107'),play_url:'https://vd2.bdstatic.com.invalid/107.mp4'}, {...row('108'),url:'/v?vid=101'}];
  const data = JSON.stringify({props:{pageProps:{pageSSRData:{top_video_list:rows}}}});
  const markup = '<script id="__NEXT_DATA__" type="application/json">'+data+'</script>'+
    rows.filter(v=>v.id!=='103').map(v=>'<a href="/v?vid='+v.id+'"><video></video></a>').join('');
  await page.route('https://haokan.baidu.com/**',route=>route.fulfill({contentType:'text/html',body:markup}));
  await page.goto('https://haokan.baidu.com/');
  const feed = await page.evaluate(scanHaokanMedia);
  assert.deepEqual(feed.map(i=>i.url),rows.slice(0,2).map(i=>i.play_url));
  assert.deepEqual(await page.evaluate(scanHaokanMedia,'https://haokan.baidu.com/v?vid=102'),[feed[1]]);
  for (const target of ['/v?vid=103','/v?vid=108','https://evil.example/v?vid=101']) {
    assert.deepEqual(await page.evaluate(scanHaokanMedia,target),[]);
  }
  await page.goto('https://haokan.baidu.com/v?vid=102');
  assert.deepEqual(await page.evaluate(scanHaokanMedia),[feed[1]]);
  assert.deepEqual(await page.evaluate(scanHaokanMedia,'/v?vid=101'),[]);
});
