import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {scanNoteMedia} from '../extension/note-media.js';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN || undefined});
const page = await browser.newPage();
const id = '65fa12345678901234567890', other = '65fa12345678901234567891';
const video = execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=128x96:r=4:d=2','-c:v','libx264',
  '-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']).toString('base64');
await page.route('**/*',route => route.fulfill({contentType:'text/html',
  body:'<!doctype html><title>示例</title><main id="noteContainer"><article class="ZVideo"><video controls width="128" height="96"></video></article></main>'}));
async function load(url) {
  await page.goto(url);
  await page.evaluate(async bytes => {
    const blob = new Blob([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],{type:'video/mp4'});
    const player = document.querySelector('video');
    await new Promise((resolve,reject) => {
      player.onloadeddata = resolve; player.onerror = reject; player.src = URL.createObjectURL(blob);
    });
  },video);
  return page.locator('video').evaluate(v=>({pageURL:location.href,src:v.currentSrc}));
}
try {
  const xhs = 'https://www.xiaohongshu.com/explore/' + id, clip = 'https://sns-video.example.xhscdn.com/this.mp4';
  const target = await load(xhs);
  await page.evaluate(({id,other,clip}) => {
    const record = (id,variants)=>({note:{noteId:id,type:'video',title:'当前笔记',video:{media:{stream:{h264:variants}}}}});
    window.__INITIAL_STATE__ = {note:{noteDetailMap:{
      [other]:record(other,[{masterUrl:'https://example.xhscdn.com/other.mp4'}]),
      [id]:record(id,[{masterUrl:'https://example.xhscdn.com/preview.m4s',format:'mp4',width:4096,height:2048},
        {masterUrl:'https://cdn.other.example/bad.mp4',width:4096,height:2048},
        {masterUrl:'https://example.xhscdn.com/different-runtime.mp4',width:4096,height:2048,duration:60000},
        {masterUrl:clip,width:1920,height:1080,duration:2000}])}}};
  },{id,other,clip});
  const {item} = await page.evaluate(scanNoteMedia,target);
  assert.equal(item.url,clip);
  assert.deepEqual([item.width,item.height],[1920,1080]);
  assert.equal((await page.evaluate(scanNoteMedia)).sourceURL,xhs);
  assert.equal(await page.evaluate(scanNoteMedia,{...target,pageURL:xhs.replace(id,other)}),null);
  assert.equal(await page.evaluate(scanNoteMedia,{...target,src:'blob:stale'}),null);
  await page.locator('main').evaluate((n,other)=>n.dataset.noteId=other,other);
  assert.equal(await page.evaluate(scanNoteMedia,target),null);
  await page.locator('main').evaluate(n=>delete n.dataset.noteId);
  await page.locator('article').evaluate(n=>n.classList.add('note-item'));
  assert.equal(await page.evaluate(scanNoteMedia,target),null);
  await page.locator('article').evaluate(n=>n.classList.remove('note-item'));
  await page.evaluate(async () => {
    const player = document.querySelector('video'), wrapper = player.parentElement;
    wrapper.classList.add('xgplayer');
    const clock = document.createElement('xg-time');
    for (const time of ['00:01','00:02']) {
      const span = document.createElement('span'); span.textContent = time; clock.append(span);
    }
    wrapper.append(clock);
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    player.removeAttribute('src'); player.muted = true;
    player.srcObject = canvas.captureStream(10);
    const draw = setInterval(()=>ctx.fillRect(0,0,20,20),50);
    try { await player.play(); } finally { clearInterval(draw); }
  });
  assert.equal(await page.locator('video').evaluate(v=>v.duration),Infinity);
  const opaqueTarget = {...target,src:'',postURL:xhs};
  assert.equal(await page.evaluate(scanNoteMedia,{...opaqueTarget,postURL:xhs.replace(id,other)}),null);
  assert.equal(await page.evaluate(scanNoteMedia,{...target,src:''}),null);
  assert.equal((await page.evaluate(scanNoteMedia,opaqueTarget)).item.url,clip);
  await page.evaluate(({id,clip})=>{
    window.__INITIAL_STATE__.note.noteDetailMap[id].note.video.media.stream = {
      EF4:[{masterUrl:clip.replace('https:','http:'),format:'mp4',videoCodec:'EF4',duration:2000}]
    };
  },{id,clip});
  assert.equal((await page.evaluate(scanNoteMedia,opaqueTarget)).item.url,clip);
  await page.locator('xg-time').evaluate(n=>n.remove());
  assert.equal(await page.evaluate(scanNoteMedia,opaqueTarget),null);
  await page.evaluate(id=>delete window.__INITIAL_STATE__.note.noteDetailMap[id],id);
  assert.equal(await page.evaluate(scanNoteMedia,target),null);
  await page.evaluate(()=>history.replaceState({},'','/website-login/error'));
  assert.equal(await page.evaluate(scanNoteMedia),null);

  const post = '1439270487738757121', source = 'https://vdn3.vzuu.com/HD/test.mp4';
  const pageTarget = await load('https://www.zhihu.com/zvideo/'+post);
  await page.evaluate(({post,source}) => {
    const tag = document.createElement('script');
    tag.id='js-initialData'; tag.type='application/json';
    tag.textContent = JSON.stringify({initialState:{entities:{zvideos:{[post]:{id:post,title:'短片',
      video:{playlist:{sd:{playUrl:'https://vdn3.vzuu.com/sd.mp4',height:64,width:96},
        hd:{playUrl:source,duration:2,height:96,width:128}}}}}}}});
    document.head.append(tag);
  },{post,source});
  const {item:hd} = await page.evaluate(scanNoteMedia,pageTarget);
  assert.equal(hd.url,source);
  assert.deepEqual([hd.width,hd.height],[128,96]);
  await page.locator('#js-initialData').evaluate((tag,post)=>{
    const data=JSON.parse(tag.textContent);
    data.initialState.entities.zvideos[post].video.playlist.hd.playUrl='https://vdn3.vzuu.com/master.m3u8';
    tag.textContent=JSON.stringify(data);
  },post);
  const {item:hls} = await page.evaluate(scanNoteMedia,pageTarget);
  assert.equal(hls.format,'hls');
  assert.equal(hls.width,undefined);
  await page.locator('main').evaluate(async n=>{
    const v=document.createElement('video'); n.append(v);
    await new Promise(resolve=>{v.onloadeddata=resolve; v.src=n.querySelector('article video').src;});
  });
  assert.equal(await page.evaluate(scanNoteMedia,pageTarget),null);
  console.log('Note player binding: current visible ID, CDN, complete format, runtime and ambiguous-player guards passed.');
} finally {await browser.close();}
