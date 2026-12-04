import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {videoSamplingPlan} from '../extension/remix-media.js';

function assertTiled(plan) {
  let end = 0;
  for (let page = 0; page < plan.pageCount; page++) {
    const range = plan.pageRange(page);
    assert.equal(range.start,end,'pages leave no gap');
    for (const time of plan.times.slice(page * 6,page * 6 + 6)) assert.ok(time >= range.start && time < range.end);
    end = range.end;
  }
  assert.equal(end,plan.duration);
}

test('短视频约每 1.5 秒一帧且最多 48 帧，四分钟以上保持每 5 秒一帧', () => {
  for (const [duration,frames] of [[1,2],[5,5],[15,10],[30,20],[45,30],[60,40],[72,48],[90,48],[180,48],[240,48],[300,60],[600,120]]) {
    const plan = videoSamplingPlan(duration);
    assert.equal(plan.frameCount,frames,duration + ' 秒');
    assert.equal(plan.times.length,frames);
    assert.deepEqual(plan.cuts,[]);
    assert.equal(plan.pageCount,Math.ceil(frames / 6));
    assert.equal(plan.batchCount,Math.ceil(plan.pageCount / 4));
    const spacing = duration / frames;
    assert.ok(spacing <= (duration <= 72 ? 1.5 : duration <= 90 ? 1.875 : 5) + 1e-9);
    plan.times.forEach((time,i) => assert.ok(Math.abs(time - spacing * (i + 0.5)) < 1e-9));
    assertTiled(plan);
  }
  assert.throws(() => videoSamplingPlan(1e12),/视频时长无效/);
  assert.throws(() => videoSamplingPlan(Infinity),/无法读取完整视频时长/);
});

test('镜头切换让每个镜头至少有一帧，帧不压在切点上，间隔不超过均匀取样', () => {
  const shots = [[0,4],[4,4.6],[4.6,9.4],[9.4,10.12],[10.12,20]];
  const uniform = videoSamplingPlan(20);
  // Uniform spacing alone misses both short shots.
  assert.equal(uniform.times.some(t => (t >= 4 && t < 4.6) || (t >= 9.4 && t < 10.12)),false);
  const plan = videoSamplingPlan(20,shots.slice(1).map(([time],i) => ({time,score:0.3 + i / 10})));
  assert.deepEqual(plan.cuts,[4,4.6,9.4,10.12]);
  for (const [start,end] of shots) assert.ok(plan.times.some(t => t > start && t < end),start + '–' + end);
  assert.ok(plan.times.every(t => plan.cuts.every(cut => Math.abs(t - cut) >= 0.25)));
  const spacing = 20 / uniform.frameCount;
  assert.ok(plan.times[0] <= spacing / 2 && 20 - plan.times.at(-1) <= spacing / 2);
  assert.ok(plan.times.slice(1).every((t,i) => t > plan.times[i] && t - plan.times[i] <= spacing + 1e-9));
  assert.ok(plan.frameCount > uniform.frameCount && plan.frameCount <= 48);
  assertTiled(plan);
  // Out-of-range or repeated cuts are ignored.
  const cleaned = videoSamplingPlan(20,[{time:-1},{time:0},{time:20},{time:NaN},{time:5,score:1},{time:5,score:1},null]);
  assert.deepEqual(cleaned.cuts,[5]);
});

test('快剪超过 48 个镜头时保留最明显的切点，总帧数仍为 48', () => {
  const cuts = Array.from({length:80},(_,i) => ({time:(i + 1) * 0.7,score:i % 2 ? 0.2 : 0.9}));
  const plan = videoSamplingPlan(60,cuts);
  assert.equal(plan.cuts.length,47);
  assert.equal(plan.frameCount,48);
  for (const cut of cuts.filter(cut => cut.score === 0.9)) assert.ok(plan.cuts.includes(cut.time));
  assertTiled(plan);
});

test('真实 Chrome 用亮度探测找到短镜头，出错或超过 3 分钟时回到均匀取样', {timeout:120_000}, async t => {
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const dir = await mkdtemp(join(tmpdir(),'shizhen-remix-sampling-'));
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,
    channel:process.env.CHROME_BIN ? undefined : 'chromium'});
  t.after(async () => { await browser.close(); await rm(dir,{recursive:true,force:true}); });
  const ff = (...args) => execFileSync('ffmpeg',['-nostdin','-v','error','-y',...args],{cwd:dir});
  // A vertical clip with two short flashes. A moving white square gives every shot some motion.
  const shots = [['red',4],['lime',0.6],['blue',4.8],['yellow',0.72],['magenta',9.88]];
  ff(...shots.flatMap(([color,duration]) => ['-f','lavfi','-i',`color=${color}:s=180x320:r=25:d=${duration}`]),
    '-f','lavfi','-i','color=white:s=24x24:r=25',
    '-filter_complex',shots.map((_,i) => `[${i}:v]`).join('') + `concat=n=${shots.length}:v=1:a=0[bg];` +
      `[bg][${shots.length}:v]overlay=x='mod(t*50,156)':y=40:shortest=1`,
    '-c:v','libx264','-g','50','-pix_fmt','yuv420p','cuts.mp4');
  ff('-f','lavfi','-i','color=gray:s=32x32:r=1:d=181','-c:v','libx264','-pix_fmt','yuv420p','long.mp4');
  const page = await browser.newPage();
  const origin = 'http://localhost:3074';
  await page.route(origin + '/**',async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8">'});
    if (path.startsWith('/extension/')) {
      return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('..' + path,import.meta.url))});
    }
    return route.fulfill({contentType:'video/mp4',body:await readFile(join(dir,path.slice(1)))});
  });
  await page.goto(origin);
  const result = await page.evaluate(async () => {
    const {prepareLocalRemix} = await import('/extension/remix-media.js');
    const open = async name => new File([await (await fetch('/' + name)).blob()],name,{type:'video/mp4'});
    async function prepare(name) {
      const statuses = [];
      const prepared = await prepareLocalRemix(await open(name),{onStatus:text => statuses.push(text)});
      try {
        const plan = prepared.videoPlan, frames = [];
        for (let index = 0; index < plan.pageCount; index++) {
          for (const frame of (await plan.readPage(index)).frames) {
            const bitmap = await createImageBitmap(frame.blob);
            const context = new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d');
            context.drawImage(bitmap,0,0);
            // Below the moving square.
            frames.push([parseFloat(frame.label),Array.from(context.getImageData(bitmap.width >> 1,Math.round(bitmap.height * 0.8),1,1).data).slice(0,3)]);
            bitmap.close();
          }
        }
        return {statuses,cuts:plan.cuts,frameCount:plan.frameCount,frames,description:prepared.description,speech:prepared.speech};
      } finally {
        prepared.dispose();
      }
    }
    const detected = await prepare('cuts.mp4');
    const long = await prepare('long.mp4');
    const probe = OffscreenCanvasRenderingContext2D.prototype.getImageData;
    OffscreenCanvasRenderingContext2D.prototype.getImageData = () => { throw new Error('probe failure'); };
    let failed;
    try {
      const prepared = await prepareLocalRemix(await open('cuts.mp4'));
      failed = {cuts:prepared.videoPlan.cuts,frameCount:prepared.videoPlan.frameCount};
      prepared.dispose();
    } finally {
      OffscreenCanvasRenderingContext2D.prototype.getImageData = probe;
    }
    return {detected,long,failed};
  });
  const {detected,long,failed} = result;
  assert.equal(detected.statuses[0],'正在检测镜头切换…');
  assert.equal(detected.statuses.at(-1),'正在检测镜头切换… 100%');
  assert.equal(detected.cuts.length,4,JSON.stringify(detected.cuts));
  // Probes run at 4 fps, so a cut is located to within half a probe step.
  [4,4.6,9.4,10.12].forEach((cut,i) => assert.ok(Math.abs(detected.cuts[i] - cut) <= 0.13,detected.cuts[i] + ' vs ' + cut));
  assert.match(detected.description,/取样按自动检测到的 4 处镜头切换分配/);
  assert.equal(detected.speech,null,'the clip has no audio track');
  assert.ok(detected.frameCount > 14 && detected.frameCount <= 48);
  const colorOf = ([r,g,b]) => [r > 180,g > 180,b > 180].map(Number).join('');
  const expected = {red:'100',lime:'010',blue:'001',yellow:'110',magenta:'101'};
  let start = 0;
  const bounds = shots.map(([color,duration]) => [color,start,start += duration]);
  for (const [time,pixel] of detected.frames) {
    const [color] = bounds.find(([,from,to]) => time >= from && time < to);
    assert.equal(colorOf(pixel),expected[color],time + 's should show ' + color);
  }
  for (const [color] of shots) assert.ok(detected.frames.some(([,pixel]) => colorOf(pixel) === expected[color]),color + ' shot sampled');
  assert.deepEqual(long.statuses,[],'videos over three minutes skip detection');
  assert.deepEqual([long.cuts,long.frameCount],[[],48]);
  assert.deepEqual(failed,{cuts:[],frameCount:14},'a detection error keeps uniform sampling');
});
