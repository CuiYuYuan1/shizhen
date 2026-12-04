import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(join(tmpdir(),'shizhen-remix-media-'));
const origin = 'http://localhost:3072';
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,
  channel:process.env.CHROME_BIN ? undefined : 'chromium'});
try {
  const ff = (...args) => execFileSync('ffmpeg',['-nostdin','-v','error','-y',...args],{cwd:dir});
  // FFmpeg's SD color source uses BT.601. Label it so HTML media and WebCodecs decode the same RGB.
  const sdColor = ['-colorspace','smpte170m','-color_primaries','smpte170m','-color_trc','smpte170m','-color_range','tv'];
  ff('-f','lavfi','-i','color=red:s=1920x1080','-frames:v','1','visual.jpg');
  ff('-f','lavfi','-i','color=red:s=160x100:r=10:d=2','-vf',"drawbox=color=blue:t=fill:enable='gte(n,10)'",
    '-c:v','libx264','-pix_fmt','yuv420p',...sdColor,'clip.mp4');
  const expectedColors = [0.5,1.5].map(time => [...ff('-ss',String(time),'-i','clip.mp4','-frames:v','1',
    '-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-')]);
  assert.ok(expectedColors[0][0] > 200 && expectedColors[0][2] < 30 && expectedColors[1][2] > 200 && expectedColors[1][0] < 30,
    'FFmpeg must decode red at 0.50s and blue at 1.50s: ' + JSON.stringify(expectedColors));
  const scenes = [['red',300],['lime',4],['yellow',290],['blue',6]];
  ff(...scenes.flatMap(([color,duration]) => ['-f','lavfi','-i',`color=${color}:s=160x100:r=1:d=${duration}`]),
    '-filter_complex','[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0','-c:v','libx264','-g','5','-pix_fmt','yuv420p',...sdColor,'long.mp4');
  ff('-f','lavfi','-i','sine=duration=0.25','clip.mp3');
  ff('-f','lavfi','-i','testsrc=size=128x72:rate=2:duration=1','sample.gif');
  const pdf = await readFile(new URL('fixtures/manual.pdf',import.meta.url));
  const page = await browser.newPage();
  const requests = [];
  await page.route(origin + '/**',async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8">'});
    if (path.startsWith('/extension/')) {
      return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('..' + path,import.meta.url))});
    }
    requests.push(path);
    if (path === '/manual.pdf') return route.fulfill({contentType:'application/pdf',body:pdf});
    if (['/notes.docx','/budget.xlsx'].includes(path)) {
      return route.fulfill({body:await readFile(new URL('fixtures' + path,import.meta.url))});
    }
    if (path === '/bad.pdf') return route.fulfill({contentType:'text/html',body:'<p>Sign in</p>'});
    if (path === '/huge.pdf') return route.fulfill({headers:{'Content-Length':String(13 * 1024 ** 2)},body:'x'});
    if (['/visual.jpg','/clip.mp4','/long.mp4','/clip.mp3','/sample.gif'].includes(path)) return route.fulfill({body:await readFile(join(dir,path.slice(1)))});
    return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(async () => { window.remix = await import('/extension/remix-media.js'); });
  const picture = await page.evaluate(async () => {
    const prepared = await remix.prepareRemix({kind:'image',url:location.origin + '/visual.jpg'});
    const image = await createImageBitmap(prepared.files[0]);
    const result = [prepared.kind,prepared.files[0].name, image.width,image.height,prepared.description];
    image.close();
    await (await fetch(prepared.previewURL)).blob();
    prepared.dispose();
    try { await fetch(prepared.previewURL); result.push('leaked'); }
    catch { result.push('released'); }
    return result;
  });
  assert.deepEqual(picture.slice(0,4),['image','reference.jpg',1600,900]);
  assert.match(picture[4],/1920 × 1080/);
  assert.equal(picture[5],'released');
  const staticGIF = await page.evaluate(async () => {
    const prepared = await remix.prepareRemix({kind:'image',url:location.origin + '/sample.gif'});
    try { return [prepared.description,prepared.files[0].type]; }
    finally { prepared.dispose(); }
  });
  assert.match(staticGIF[0],/静态画面/);
  assert.equal(staticGIF[1],'image/png');
  const board = await page.evaluate(async () => {
    const media = {kind:'video',url:location.origin + '/clip.mp4'};
    const local = new File([await (await fetch(media.url)).blob()],'clip.mp4',{type:'video/mp4'});
    const results = [];
    for (const make of [() => remix.prepareRemix(media), () => remix.prepareLocalRemix(local)]) {
      const prepared = await make();
      try {
        const sample = await createImageBitmap(prepared.files[0]);
        const canvas = new OffscreenCanvas(sample.width,sample.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(sample,0,0);
        const first = Array.from(ctx.getImageData(25,25,1,1).data);
        const last = Array.from(ctx.getImageData(185,25,1,1).data);
        results.push({name:prepared.files[0].name,desc:prepared.description,first,last});
        sample.close();
      } finally { prepared.dispose(); }
    }
    return results;
  });
  for (const {name,desc,first,last} of board) {
    assert.equal(name,'storyboard.jpg');
    assert.match(desc,/原片为横屏 160 × 100/);
    assert.match(desc,/0.50s、1.50s/);
    assert.ok(first[0] > 200 && first[2] < 30 && last[2] > 200 && last[0] < 30,
      'Storyboard colors must match the source. ' + JSON.stringify({expectedColors,remote:board[0],local:board[1]}));
  }
  const long = await page.evaluate(async () => {
    const {videoSamplingPlan,prepareLocalRemix} = remix;
    const plans = [0.5,2,30,123,600,7200,86400].map(duration => {
      const {frameCount,pageCount,batchCount,pageRange} = videoSamplingPlan(duration);
      return [duration,frameCount,pageCount,batchCount,pageRange(0).start,pageRange(pageCount-1).end];
    });
    const clip = new File([await (await fetch('/long.mp4')).blob()],'long.mp4',{type:'video/mp4'});
    const {CanvasSink} = await import('/extension/vendor/mediabunny.min.mjs');
    const sample = CanvasSink.prototype.canvasesAtTimestamps;
    const times = [];
    CanvasSink.prototype.canvasesAtTimestamps = function(timestamps,options) {
      const requested = [...timestamps];
      times.push(...requested);
      return sample.call(this,requested,options);
    };
    let prepared;
    try {
      prepared = await prepareLocalRemix(clip);
      const before = [...times], plan = prepared.videoPlan;
      const first = await plan.readPage(0);
      const [middle,last] = await Promise.all([plan.readPage(10),plan.readPage(19)]);
      async function colors(file) {
        const bitmap = await createImageBitmap(file);
        try {
          const canvas = new OffscreenCanvas(bitmap.width,bitmap.height);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(bitmap,0,0);
          return [[20,20],[180,20],[340,152]].map(([x,y]) => Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3));
        } finally { bitmap.close(); }
      }
      const result = {
        plans,before,firstIsPreview:first.file === prepared.files[0],after:times.slice().sort((a,b) => a-b),
        middle:[middle.start,middle.end,middle.description],last:[last.start,last.end,last.description],
        firstColor:(await colors(first.file))[0],midColors:(await colors(middle.file)).slice(0,2),lastColor:(await colors(last.file))[2]
      };
      const stop = new AbortController();
      const cancelled = plan.readPage(6,stop.signal);
      stop.abort();
      result.stop = await cancelled.then(()=>'completed',err=>err.name);
      const closing = plan.readPage(11);
      prepared.dispose();
      result.closed = await closing.then(()=>'completed',err=>err.name);
      result.released = await plan.readPage(0).then(()=>'available',err=>err.name);
      return result;
    } finally {
      CanvasSink.prototype.canvasesAtTimestamps = sample;
      prepared?.dispose();
    }
  });
  // Up to 72 seconds a frame every 1.5 s, then at most 48 frames until five-second spacing takes over at 240 seconds.
  assert.deepEqual(long.plans.map(p=>p.slice(1,4)),[[2,1,1],[2,1,1],[20,4,1],[48,8,2],[120,20,5],[1440,240,60],[17280,2880,720]]);
  for (const [duration,frames,,,start,end] of long.plans) {
    assert.ok(duration/frames <= 5);
    assert.deepEqual([start,end],[0,duration]);
  }
  assert.deepEqual(long.before,[2.5,7.5,12.5,17.5,22.5,27.5],'Only the first sheet is decoded for preview');
  assert.equal(long.firstIsPreview,true);
  assert.deepEqual(long.after,[...long.before,302.5,307.5,312.5,317.5,322.5,327.5,572.5,577.5,582.5,587.5,592.5,597.5],
    'Only the two requested pages are decoded after the preview');
  assert.deepEqual(long.middle.slice(0,2),[300,330]);
  assert.deepEqual(long.last.slice(0,2),[570,600]);
  assert.match(long.middle[2],/302\.50s、307\.50s/);
  assert.match(long.last[2],/597\.50s/);
  const [red,green,yellow,blue] = [long.firstColor,...long.midColors,long.lastColor];
  assert.ok(red[0]>220 && red[1]<30 && red[2]<30);
  assert.ok(green[0]<30 && green[1]>220 && green[2]<30,'Four-second green cutaway at five minutes: ' + JSON.stringify(green));
  assert.ok(yellow[0]>220 && yellow[1]>220 && yellow[2]<30,'Next yellow scene: ' + JSON.stringify(yellow));
  assert.ok(blue[0]<30 && blue[1]<30 && blue[2]>220,'Final blue scene: ' + JSON.stringify(blue));
  assert.deepEqual([long.stop,long.closed,long.released],['AbortError','AbortError','AbortError']);
  const native = await page.evaluate(async () => {
    const {InputVideoTrack} = await import('/extension/vendor/mediabunny.min.mjs');
    const canDecode = InputVideoTrack.prototype.canDecode;
    const seek = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'currentTime');
    const times = [];
    let prepared;
    try {
      InputVideoTrack.prototype.canDecode = async () => false;
      Object.defineProperty(HTMLMediaElement.prototype,'currentTime',{...seek,set(time){ times.push(time); seek.set.call(this,time); }});
      const clip = new File([await (await fetch('/clip.mp4')).blob()],'clip.mp4',{type:'video/mp4'});
      prepared = await remix.prepareLocalRemix(clip);
      const ctx = new OffscreenCanvas(1,1).getContext('2d');
      const colors = [];
      for (const frame of prepared.frames) {
        const bitmap = await createImageBitmap(frame.blob);
        try {
          ctx.drawImage(bitmap,0,0,1,1);
          colors.push(Array.from(ctx.getImageData(0,0,1,1).data));
        } finally { bitmap.close(); }
      }
      return {times,colors};
    } finally {
      InputVideoTrack.prototype.canDecode = canDecode;
      Object.defineProperty(HTMLMediaElement.prototype,'currentTime',seek);
      prepared?.dispose();
    }
  });
  assert.deepEqual(native.times.slice(-2),[0.5,1.5],'A browser-playable track without a WebCodecs decoder uses native seeks');
  assert.equal(native.colors.length,2);
  assert.ok(native.colors[0][0]>200 && native.colors[0][2]<30 && native.colors[1][2]>200 && native.colors[1][0]<30,
    'Native fallback must also decode the red and blue frames: ' + JSON.stringify(native.colors));
  console.log('10-minute MP4: 120 samples over 20 pages; verified 4-second middle cutaway and final scene, concurrent previews, cancellation, release and 24-hour time coverage.');
  const document = await page.evaluate(async () => {
    const media = {kind:'document',format:'pdf',url:location.origin + '/manual.pdf'};
    const remote = await remix.prepareRemix(media);
    const local = await remix.prepareLocalRemix(new File([remote.files[0]],'personal.pdf',{type:'application/pdf'}));
    const audio = await remix.prepareRemix({kind:'audio',format:'mp3',url:location.origin + '/clip.mp3'});
    return {pdf:Array.from(new Uint8Array(await local.files[0].arrayBuffer())),name:local.files[0].name,
      audio:[audio.files[0].name,audio.files[0].type],noPreview:!remote.previewURL};
  });
  assert.deepEqual(Buffer.from(document.pdf),pdf);
  assert.equal(document.name,'reference.pdf');
  assert.equal(document.noPreview,true);
  assert.deepEqual(document.audio,['reference.mp3','audio/mpeg']);
  for (const leaf of ['notes.docx','budget.xlsx']) {
    const result = await page.evaluate(async name => {
      const file = new File([await (await fetch('/' + name)).blob()],name);
      const prepared = await remix.prepareLocalRemix(file);
      return [prepared.files[0].name, prepared.files[0].size, prepared.files[0].type];
    },leaf);
    assert.equal(result[0],'reference.' + leaf.split('.')[1]);
    assert.equal(result[1],(await readFile(new URL('fixtures/' + leaf,import.meta.url))).length);
    assert.match(result[2],/^application\/vnd\.openxmlformats-officedocument\./);
  }
  const errors = await page.evaluate(async () => {
    const doc = name => ({kind:'document',format:'pdf',url:location.origin + '/' + name});
    const calls = [() => remix.prepareRemix(doc('bad.pdf')), () => remix.prepareRemix(doc('huge.pdf')),
      () => remix.prepareLocalRemix(new File(['#EXTM3U\nhttps://other.test/x.ts'],'video.mp4',{type:'video/mp4'})),
      () => remix.prepareRemix(doc('cancelled.pdf'),{signal:AbortSignal.abort()})];
    const result = [];
    for (const call of calls) {
      try { await call(); result.push('unexpected success'); }
      catch (error) { result.push(error.name + ' ' + error.message); }
    }
    return result;
  });
  assert.match(errors[0],/文档不符/);
  assert.match(errors[1],/12 MiB/);
  assert.match(errors[2],/独立的/);
  assert.match(errors[3],/AbortError/);
  assert.equal(requests.includes('/cancelled.pdf'),false);
  console.log('Verified scaled, metadata-free image file, timestamped two-scene video sheet, validated audio and PDF, local file selection, size limits, cancellation and preview URL disposal.');
} finally {
  await browser.close();
  await rm(dir,{recursive:true,force:true});
}
