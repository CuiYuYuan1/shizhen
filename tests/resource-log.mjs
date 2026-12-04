import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {loadedBiliMedia} from '../extension/bili-current.js';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const script=fileURLToPath(new URL('../extension/resource-log.js',import.meta.url));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
const server=createServer((req,res)=>{
  if (req.url==='/') {res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>log</title>');return;}
  res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}).end(png);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=server.address().port;
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,
  args:['--host-resolver-rules=MAP *.bilivideo.com 127.0.0.1,MAP video.twimg.com 127.0.0.1,MAP cdn.example.test 127.0.0.1']});
try {
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:'+port+'/');
  await page.addScriptTag({path:script});
  // Fill the page's 250-entry timeline with ordinary images before the player requests its media.
  const late=await page.evaluate(async port=>{
    const load=src=>new Promise(resolve=>{const img=new Image();img.onload=img.onerror=resolve;img.src=src;});
    for (let i=0;i<300;i++) await load('http://cdn.example.test:'+port+'/thumb/'+i+'.png');
    const media=['http://up.bilivideo.com:'+port+'/upgcxcode/1/2/36537698583/36537698583-1-30080.m4s',
      'http://up.bilivideo.com:'+port+'/upgcxcode/1/2/36537698583/36537698583-1-30280.m4s',
      'http://video.twimg.com:'+port+'/ext_tw_video/1/pl/playlist.m3u8'];
    for (const src of media) await load(src);
    await new Promise(resolve=>setTimeout(resolve,200));
    return media;
  },port);
  const view=await page.evaluate(late=>({
    timeline:late.map(name=>performance.getEntriesByName(name,'resource').length>0),
    logged:late.map(name=>globalThis.shizhenResourceLog.has(name)),
    names:globalThis.shizhenResourceLog.names(),
    timelineSize:performance.getEntriesByType('resource').length
  }),late);
  assert.equal(view.timelineSize,250,'Chromium 默认只保留 250 条资源计时');
  assert.deepEqual(view.timeline,[false,false,false]);
  assert.deepEqual(view.logged,[true,true,true]);
  assert.deepEqual(view.names.slice(-3),late,'记录按加载顺序排在页面计时之后');
  // A second injection keeps the first recorder and its history.
  await page.addScriptTag({path:script});
  assert.equal(await page.evaluate(late=>globalThis.shizhenResourceLog.has(late[0]),late),true);
  console.log('资源记录通过：页面计时满 250 条后，B 站分块和 X 播放列表仍被记录，按时间排序，重复注入保留原记录。');
} finally {
  await browser.close();
  server.close();
}

// The isolated-world reader hands only HTTPS Bilibili media to the page-world scanner, or null without a log.
assert.equal(loadedBiliMedia(),null);
const m4s='https://cn-gd-ct-01-01.bilivideo.com/upgcxcode/1/2/36537698583/36537698583-1-30080.m4s?deadline=1';
globalThis.shizhenResourceLog={names:()=>['https://i0.hdslb.com/cover.jpg',m4s,'https://evil.example/bilivideo.com/x.m4s',
  'http://up.bilivideo.com/upgcxcode/x.m4s','https://video.twimg.com/ext_tw_video/1/pl/a.m3u8']};
assert.deepEqual(loadedBiliMedia(),[m4s]);
delete globalThis.shizhenResourceLog;
