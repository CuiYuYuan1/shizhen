import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {cp,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');

test('真实扩展：镜头检测状态、提示词目标、语音转录提示和提示词记录面板', {timeout:180_000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'shizhen-remix-workbench-'));
  const extension = join(dir,'extension');
  let context;
  t.after(async () => { await context?.close(); await rm(dir,{recursive:true,force:true}); });
  await cp(fileURLToPath(new URL('../extension',import.meta.url)),extension,{recursive:true});
  // The web connector is replaced so the test never touches a real ChatGPT sign-in.
  await writeFile(join(extension,'chatgpt-account.js'),`
    let connected = false;
    export const accountStatus = async () => ({connected});
    export const connectAccount = async () => ({connected:connected=true});
    export const disconnectAccount = async () => ({connected:connected=false});
    export const analyzeWithAccount = async ({material}) => {
      if (!connected || material.kind !== 'video' || material.description.includes('语音转录')) throw Error('Unexpected web material');
      return {analysis:'网页观察',model:'web-model'};
    };
    export const promptWithAccount = async ({target}) => {
      globalThis.webTargets = [...(globalThis.webTargets || []),target];
      return 'Web prompt for ' + target;
    };
  `);
  const clip = join(dir,'口播.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-y','-f','lavfi','-i','color=teal:s=180x320:r=25:d=5',
    '-f','lavfi','-i','color=orange:s=180x320:r=25:d=7','-f','lavfi','-i','sine=frequency=440:duration=12',
    '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-map','2:a',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',clip]);
  context = await chromium.launchPersistentContext(join(dir,'profile'),{
    executablePath:process.env.CHROME_BIN || undefined,channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true,viewport:{width:1280,height:900},ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  });
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:extension});
  const origin = 'chrome-extension://' + id;
  const tab = context.pages()[0], errors = [];
  tab.setDefaultTimeout(20_000);
  tab.on('pageerror',error => errors.push(error.message));
  await tab.goto(origin + '/remix.html');
  // A full list of older records: one more save must drop the oldest.
  const seeded = Array.from({length:50},(_,i) => ({id:'old-' + i,time:Date.now() - (i + 1) * 60_000,source:'旧素材 ' + i,
    kind:'image',provider:'ChatGPT',channel:'web',model:'old-model',target:'midjourney',prompt:'旧提示词 ' + i}));
  await tab.evaluate(entries => chrome.storage.local.set({remixHistory:entries}),seeded);
  const key = 'remix-' + randomUUID();
  await tab.evaluate(key => chrome.storage.session.set({[key]:{filename:'口播.mp4'}}),key);
  await tab.goto(origin + '/remix.html?workbench#' + key);
  await tab.locator('#workspace').waitFor();
  const items = tab.locator('#history-list > li');
  await tab.waitForFunction(() => document.querySelectorAll('#history-list > li').length === 50);
  assert.equal(await tab.locator('#history-count').innerText(),'50 条');
  assert.match(await items.first().locator('.history-info').innerText(),/图片 · 网页版 · ChatGPT · old-model · Midjourney（英文图片，附参数）$/);

  await tab.evaluate(() => {
    window.detection = [];
    new MutationObserver(() => window.detection.push(document.getElementById('video-run-status').textContent))
      .observe(document.getElementById('video-run-status'),{childList:true,characterData:true,subtree:true});
  });
  await tab.locator('#local-file').setInputFiles(clip);
  await tab.getByText('素材已就绪。').waitFor();
  const detection = await tab.evaluate(() => window.detection);
  assert.equal(detection[0],'正在检测镜头切换…');
  assert.ok(detection.includes('正在检测镜头切换… 100%'));
  assert.equal(await tab.locator('#video-run-status').textContent(),'','the detection status clears once the material is ready');
  assert.match(await tab.locator('#description').textContent(),/取样按自动检测到的 1 处镜头切换分配/);

  const target = tab.getByLabel('提示词目标',{exact:true});
  assert.deepEqual(await target.locator('option').allTextContents(),['通用中文','通用英文','即梦/可灵（中文视频）','Sora/Veo（英文视频分镜）']);
  assert.equal(await target.inputValue(),'zh');
  const speech = tab.locator('#video-speech');
  assert.equal(await speech.innerText(),'当前渠道只分析画面，不包含声音和口播。需要口播文字时，请选择 API 中的 ChatGPT。');

  const transcript = '大家好，今天教大家做番茄炒蛋。';
  const calls = [];
  await context.route('https://api.openai.com/v1/**',async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    assert.equal(request.headers().authorization,'Bearer workbench-key');
    if (path === '/v1/models') return route.fulfill({json:{data:[{id:'vision-a'}]}});
    if (path === '/v1/audio/transcriptions') {
      const form = await new Response(request.postDataBuffer(),{headers:request.headers()}).formData();
      assert.equal(form.get('model'),'gpt-transcribe');
      const file = form.get('file');
      assert.ok(file instanceof File && file.size > 0);
      const header = Buffer.from(await file.slice(0,64).arrayBuffer());
      if (header.toString('ascii',0,4) === 'OggS') {
        assert.ok(header.includes('OpusHead'));
        assert.deepEqual([file.name,file.type],['speech.ogg','audio/ogg']);
      } else {
        assert.equal(header.toString('ascii',4,8),'ftyp');
        assert.deepEqual([file.name,file.type],['speech.m4a','audio/mp4']);
      }
      calls.push('transcribe');
      return route.fulfill({json:{text:transcript}});
    }
    assert.equal(path,'/v1/responses');
    const body = request.postDataJSON(), parts = body.input[0].content;
    if (parts.some(part => part.type === 'input_image')) {
      calls.push('analyze');
      assert.ok(parts[0].text.endsWith('全片语音转录（自动识别，没有时间戳，可能有误）：\n' + transcript),parts[0].text);
      return route.fulfill({json:{status:'completed',output:[{type:'message',content:[{type:'output_text',text:'镜头观察'}]}]}});
    }
    calls.push(/Sora、Veo/.test(body.instructions) ? 'generate:sora' : /^你为创作模型撰写可直接执行的中文指令/.test(body.instructions) ? 'generate:zh' : 'generate:?');
    const prompt = calls.at(-1) === 'generate:sora' ? 'Shot 1 (0:00–0:05): teal wall.' : '0–5 秒，青色墙面前开场。';
    return route.fulfill({json:{status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({prompt})}]}]}});
  });
  await tab.getByRole('tab',{name:'API',exact:true}).click();
  assert.equal(await speech.innerText(),'分析前会把音轨发送至 OpenAI 转录口播，再与画面一起分析。');
  assert.match(await tab.locator('#api-scope').textContent(),/带时间标记的分镜图和视频音轨发送至 OpenAI/);
  await tab.getByLabel('OpenAI API Key',{exact:true}).fill('workbench-key');
  await tab.locator('#model').selectOption('vision-a');
  await tab.locator('#api-analyze').click();
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor();
  assert.deepEqual(calls,['transcribe','analyze','generate:zh']);
  assert.equal(await speech.innerText(),'本次分析已附语音转录（' + transcript.length + ' 字）。');
  assert.equal(await tab.locator('#result').innerText(),'0–5 秒，青色墙面前开场。');
  await tab.waitForFunction(() => document.querySelector('#history-list > li .history-source')?.textContent === '口播.mp4');
  assert.equal(await items.count(),50);
  assert.match(await items.first().locator('.history-info').innerText(),/视频 · API · ChatGPT · vision-a · 通用中文$/);
  assert.equal(await tab.locator('#history-list').getByText('旧提示词 49').count(),0,'the oldest record is dropped');

  // A new target reuses the notes and only asks for the prompt again.
  await target.selectOption({label:'Sora/Veo（英文视频分镜）'});
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  await tab.getByRole('button',{name:'继续生成提示词',exact:true}).click();
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor();
  assert.deepEqual(calls,['transcribe','analyze','generate:zh','generate:sora']);
  assert.equal(await tab.locator('#result').innerText(),'Shot 1 (0:00–0:05): teal wall.');
  await tab.waitForFunction(() => document.querySelector('#history-list > li .history-info')?.textContent.endsWith('Sora/Veo（英文视频分镜）'));
  const stored = await tab.evaluate(async () => (await chrome.storage.local.get('remixHistory')).remixHistory);
  assert.equal(stored.length,50);
  assert.deepEqual({...stored[0],id:undefined,time:undefined},{id:undefined,time:undefined,source:'口播.mp4',kind:'video',
    provider:'ChatGPT',channel:'api',model:'vision-a',target:'sora',prompt:'Shot 1 (0:00–0:05): teal wall.'});
  assert.equal(stored[1].target,'zh');

  const newest = items.first();
  await newest.getByRole('button',{name:'复制',exact:true}).click();
  assert.equal(await tab.evaluate(() => navigator.clipboard.readText()),'Shot 1 (0:00–0:05): teal wall.');
  await newest.getByRole('button',{name:'展开',exact:true}).click();
  assert.equal(await newest.getByRole('button',{name:'收起',exact:true}).getAttribute('aria-expanded'),'true');
  await newest.getByRole('button',{name:'删除',exact:true}).click();
  await tab.waitForFunction(() => document.querySelectorAll('#history-list > li').length === 49);
  assert.equal((await tab.evaluate(async () => (await chrome.storage.local.get('remixHistory')).remixHistory)).length,49);
  tab.once('dialog',dialog => dialog.accept());
  await tab.getByRole('button',{name:'清空全部',exact:true}).click();
  await tab.locator('#history-empty').waitFor();
  assert.equal(await items.count(),0);
  assert.equal(await tab.locator('#history-clear').isVisible(),false);
  assert.deepEqual(await tab.evaluate(() => chrome.storage.local.get('remixHistory')),{});

  await tab.getByRole('tab',{name:'DeepSeek',exact:true}).click();
  assert.equal(await speech.innerText(),'当前渠道只分析画面，不包含声音和口播。需要口播文字时，请选择 API 中的 ChatGPT。');
  await tab.getByRole('tab',{name:'网页版',exact:true}).click();
  await tab.locator('#web-analyze').click();
  await tab.getByRole('button',{name:'开始分析',exact:true}).waitFor();
  await tab.locator('#web-analyze').click();
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor({timeout:60_000});
  assert.deepEqual(await tab.evaluate(() => globalThis.webTargets),['sora']);
  await tab.waitForFunction(() => document.querySelectorAll('#history-list > li').length === 1);
  assert.match(await items.first().locator('.history-info').innerText(),/视频 · 网页版 · ChatGPT · web-model · Sora\/Veo（英文视频分镜）$/);
  assert.equal(calls.length,4,'the web channel never calls the API');
  assert.deepEqual(errors,[]);
});
