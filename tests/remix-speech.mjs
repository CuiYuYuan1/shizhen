import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {transcribeSpeech} from '../extension/openai-client.js';
import {providers} from '../extension/remix-providers.js';
import {createRemixPrompt,transcriptNote} from '../extension/remix-run.js';

const key = 'fixture-openai-key';
const speechFile = () => new File(['m4a-bytes'],'private-name.m4a',{type:'audio/mp4'});

// Eight pages of 7.5 s each: two analysis batches of 0–30 s and 30–60 s.
function videoMaterial({duration = 60, seconds = duration} = {}) {
  const pageCount = 8, length = duration / pageCount;
  const speech = {duration,extracts:0,async extract(signal) {
    signal?.throwIfAborted();
    speech.extracts++;
    return {file:speechFile(),seconds};
  }};
  return {kind:'video',description:'整片',speech,videoPlan:{duration,pageCount,pagesPerBatch:4,
    async readPage(index) {
      return {file:'page-' + index,start:index * length,end:(index + 1) * length,description:'第 ' + (index + 1) + ' 页'};
    }}};
}

function recordingAdapter(transcribe) {
  const analyzed = [], generated = [];
  return {analyzed,generated,adapter:{
    ...(transcribe && {transcribe}),
    async analyze({material}) {
      analyzed.push(material.description);
      return {analysis:'观察 ' + analyzed.length,model:'vision'};
    },
    async generate({target}) {
      generated.push(target);
      return '提示词 ' + generated.length;
    }
  }};
}

async function run(material,adapter,fields = {}) {
  const stages = [], state = fields.run || {};
  const prompt = await createRemixPrompt({material,pageIndex:null,run:state,adapter,key,model:'vision',target:'sora',
    signal:fields.signal || new AbortController().signal,onStage:stage => stages.push(stage),onText() {},onSection() {},...fields});
  return {prompt,stages,run:state};
}

test('只有 ChatGPT API 渠道提供语音转录，请求使用 gpt-transcribe 并去掉私密文件名', async t => {
  const api = providers.filter(provider => provider.api);
  assert.equal(api.find(provider => provider.id === 'chatgpt').api.transcribe,transcribeSpeech);
  for (const provider of api.filter(provider => provider.id !== 'chatgpt')) assert.equal(provider.api.transcribe,undefined,provider.id);
  for (const provider of providers.filter(provider => provider.web)) assert.equal(provider.web.transcribe,undefined,provider.id);
  let calls = 0;
  const fetch = t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(url,'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(options.method,'POST');
    assert.equal(options.headers.Authorization,'Bearer ' + key);
    assert.equal(options.headers['Content-Type'],undefined,'FormData sets its own boundary');
    assert.equal(options.credentials,'omit');
    const form = options.body;
    assert.equal(form.get('model'),'gpt-transcribe');
    assert.equal(form.get('file').name,'speech.m4a');
    assert.equal(form.get('file').type,'audio/mp4');
    assert.deepEqual([...form.keys()].sort(),['file','model']);
    return calls++ === 0 ? Response.json({text:'  大家好，今天做番茄炒蛋。 ',languages:[{code:'zh'}]}) :
      Response.json({text:'开场 结尾',segments:[{start:1,end:4,text:' 开场 '},{start:'x',end:5,text:'坏数据'},{start:40,end:44,text:'结尾'}]});
  });
  assert.deepEqual(await transcribeSpeech({key,file:speechFile()}),{text:'大家好，今天做番茄炒蛋。'});
  assert.deepEqual(await transcribeSpeech({key,file:speechFile()}),
    {text:'开场 结尾',segments:[{start:1,end:4,text:'开场'},{start:40,end:44,text:'结尾'}]});
  await assert.rejects(transcribeSpeech({key,file:new File(['x'],'a.mkv',{type:'video/x-matroska'})}),/无法转录/);
  fetch.mock.mockImplementation(async () => Response.json({detail:'private'}));
  await assert.rejects(transcribeSpeech({key,file:speechFile()}),/转录格式无效/);
  assert.equal(fetch.mock.callCount(),3);
});

test('转录文字加入每批视频分析说明，选页复用同一份转录，目标传到生成步骤', async t => {
  const fetch = t.mock.method(globalThis,'fetch',async () => Response.json({text:'大家好，今天做番茄炒蛋。'}));
  const material = videoMaterial();
  const {adapter,analyzed,generated} = recordingAdapter(transcribeSpeech);
  const first = await run(material,adapter);
  assert.deepEqual(first.stages,['transcribe','analyze','analyze','generate','generate']);
  assert.equal(analyzed.length,2);
  for (const description of analyzed) {
    assert.match(description,/全片语音转录（自动识别，没有时间戳，可能有误）：\n大家好，今天做番茄炒蛋。$/);
  }
  assert.match(analyzed[0],/本段 0:00–0:30/);
  assert.match(analyzed[1],/本段 0:30–1:00/);
  assert.deepEqual(generated,['sora','sora']);
  assert.deepEqual(first.run.transcript,{status:'ok',text:'大家好，今天做番茄炒蛋。',segments:undefined,until:60,duration:60});
  // Selecting one page later reuses the transcript of the same material.
  await createRemixPrompt({material,pageIndex:7,run:{},adapter,key,model:'vision',signal:new AbortController().signal,
    onStage() {},onText() {},onSection() {}});
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(material.speech.extracts,1);
  assert.match(analyzed[2],/大家好/);
  assert.equal(generated[2],undefined,'an omitted target stays omitted');
});

test('带时间戳的转录按批次切分；截断的音轨只用于覆盖到的时段', async t => {
  t.mock.method(globalThis,'fetch',async () => Response.json({text:'开场 结尾',
    segments:[{start:1,end:4,text:'开场'},{start:40,end:44,text:'结尾'}]}));
  const sliced = recordingAdapter(transcribeSpeech);
  await run(videoMaterial(),sliced.adapter);
  assert.match(sliced.analyzed[0],/本段语音转录（自动识别，可能有误）：\n\[0:01–0:04\] 开场$/);
  assert.doesNotMatch(sliced.analyzed[0],/结尾/);
  assert.match(sliced.analyzed[1],/\[0:40–0:44\] 结尾$/);
  const trimmed = {status:'ok',text:'前半段口播',until:30,duration:60};
  assert.equal(transcriptNote(trimmed,30,60),'','batches after the covered audio get no transcript');
  assert.match(transcriptNote(trimmed,0,30),/只含 0:00–0:30/);
  assert.equal(transcriptNote({status:'failed',message:'x'},0,30),'');
  assert.equal(transcriptNote(undefined,0,30),'');
});

test('单页视频同样附转录；转录失败或没有语音时继续只分析画面，停止时不留下转录结果', async t => {
  const single = videoMaterial({duration:6});
  single.videoPlan.pageCount = 1;
  const fetch = t.mock.method(globalThis,'fetch',async () => Response.json({text:'一句话'}));
  const once = recordingAdapter(transcribeSpeech);
  await run(single,once.adapter);
  assert.equal(once.analyzed[0],'整片\n全片语音转录（自动识别，没有时间戳，可能有误）：\n一句话');

  fetch.mock.mockImplementation(async () => new Response('private',{status:500}));
  const failing = recordingAdapter(transcribeSpeech);
  const failed = await run(videoMaterial(),failing.adapter);
  assert.equal(failed.run.transcript.status,'failed');
  assert.match(failed.run.transcript.message,/500/);
  assert.doesNotMatch(failed.run.transcript.message,/private/);
  assert.ok(failing.analyzed.every(description => !description.includes('语音转录')));
  assert.equal(failed.prompt,'【0:00–0:30】\n提示词 1\n\n【0:30–1:00】\n提示词 2');

  fetch.mock.mockImplementation(async () => Response.json({text:'  '}));
  const silent = await run(videoMaterial(),recordingAdapter(transcribeSpeech).adapter);
  assert.deepEqual(silent.run.transcript,{status:'empty'});

  const stop = new AbortController();
  fetch.mock.mockImplementation(async (_url,{signal}) => {
    stop.abort();
    signal.throwIfAborted();
  });
  const state = {};
  await assert.rejects(run(videoMaterial(),recordingAdapter(transcribeSpeech).adapter,{run:state,signal:stop.signal}),{name:'AbortError'});
  assert.equal(state.transcript,undefined,'a stopped transcription is retried on resume');

  const callsBefore = fetch.mock.callCount();
  const framesOnly = recordingAdapter();
  const material = videoMaterial();
  await run(material,framesOnly.adapter);
  assert.equal(material.speech.extracts,0,'channels without transcription never read the voice track');
  assert.equal(fetch.mock.callCount(),callsBefore);
});

test('真实 Chrome 用 mediabunny 抽出单声道低码率音轨，经 OpenAI 适配器转录后写入分析请求', {timeout:120_000}, async t => {
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const dir = await mkdtemp(join(tmpdir(),'shizhen-remix-speech-'));
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,
    channel:process.env.CHROME_BIN ? undefined : 'chromium'});
  t.after(async () => { await browser.close(); await rm(dir,{recursive:true,force:true}); });
  const ff = (...args) => execFileSync('ffmpeg',['-nostdin','-v','error','-y',...args],{cwd:dir});
  ff('-f','lavfi','-i','testsrc2=s=160x90:r=10:d=6','-f','lavfi','-i','sine=frequency=440:duration=6',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2','-shortest','voice.mp4');
  ff('-f','lavfi','-i','testsrc2=s=160x90:r=10:d=6','-c:v','libx264','-pix_fmt','yuv420p','mute.mp4');
  // Longer than the 1,500-second transcription window.
  ff('-f','lavfi','-i','color=gray:s=16x16:r=1:d=1510','-f','lavfi','-i','sine=frequency=300:duration=1510:sample_rate=16000',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-b:a','24k','-shortest','lecture.mp4');
  const origin = 'http://localhost:3075';
  async function openPage(init) {
    const page = await browser.newPage();
    if (init) await page.addInitScript(init);
    await page.route(origin + '/**',async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8">'});
      if (path.startsWith('/extension/')) {
        return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('..' + path,import.meta.url))});
      }
      return route.fulfill({contentType:'video/mp4',body:await readFile(join(dir,path.slice(1)))});
    });
    await page.goto(origin);
    return page;
  }
  const extract = name => (async name => {
    const {prepareLocalRemix} = await import('/extension/remix-media.js');
    const mediabunny = await import('/extension/vendor/mediabunny.min.mjs');
    const material = await prepareLocalRemix(new File([await (await fetch('/' + name)).blob()],name,{type:'video/mp4'}));
    try {
      const audio = await material.speech.extract();
      const input = new mediabunny.Input({source:new mediabunny.BlobSource(audio.file),formats:mediabunny.ALL_FORMATS});
      const track = await input.getPrimaryAudioTrack();
      const result = {name:audio.file.name,type:audio.file.type,size:audio.file.size,seconds:audio.seconds,
        channels:track.numberOfChannels,codec:await track.getCodec(),duration:await track.computeDuration()};
      input.dispose();
      return result;
    } finally {
      material.dispose();
    }
  })(name);
  const page = await openPage();
  const supportsAAC = await page.evaluate(async () => {
    const {canEncodeAudio} = await import('/extension/vendor/mediabunny.min.mjs');
    return canEncodeAudio('aac',{numberOfChannels:1,sampleRate:48000,bitrate:32000});
  });
  const format = supportsAAC ? {name:'speech.m4a',type:'audio/mp4',codec:'aac'} :
    {name:'speech.ogg',type:'audio/ogg',codec:'opus'};
  const lecture = await page.evaluate(extract,'lecture.mp4');
  assert.deepEqual([lecture.name,lecture.type,lecture.codec,lecture.seconds,lecture.channels],
    [format.name,format.type,format.codec,1500,1]);
  assert.ok(Math.abs(lecture.duration - 1500) < 0.5 && lecture.size <= 12 * 1024 ** 2,JSON.stringify(lecture));
  // Chromium builds without an AAC encoder fall back to Opus in Ogg.
  const noAAC = await openPage(() => {
    const supported = AudioEncoder.isConfigSupported.bind(AudioEncoder);
    AudioEncoder.isConfigSupported = async config => config.codec.startsWith('mp4a') ? {supported:false,config} : supported(config);
  });
  const opus = await noAAC.evaluate(extract,'voice.mp4');
  assert.deepEqual([opus.name,opus.type,opus.codec,opus.channels],['speech.ogg','audio/ogg','opus',1]);
  assert.ok(Math.abs(opus.duration - 6) < 0.2);
  const result = await page.evaluate(async () => {
    const {prepareLocalRemix} = await import('/extension/remix-media.js');
    const {createRemixPrompt} = await import('/extension/remix-run.js');
    const {providers} = await import('/extension/remix-providers.js');
    const mediabunny = await import('/extension/vendor/mediabunny.min.mjs');
    const open = async name => new File([await (await fetch('/' + name)).blob()],name,{type:'video/mp4'});
    const mute = await prepareLocalRemix(await open('mute.mp4'));
    const muteSpeech = mute.speech;
    mute.dispose();
    const material = await prepareLocalRemix(await open('voice.mp4'));
    try {
      const audio = await material.speech.extract();
      const input = new mediabunny.Input({source:new mediabunny.BlobSource(audio.file),formats:mediabunny.ALL_FORMATS});
      const track = await input.getPrimaryAudioTrack();
      const extracted = {name:audio.file.name,type:audio.file.type,size:audio.file.size,seconds:audio.seconds,
        channels:track.numberOfChannels,codec:await track.getCodec(),duration:await track.computeDuration(),
        video:Boolean(await input.getPrimaryVideoTrack())};
      input.dispose();
      const stopped = await material.speech.extract(AbortSignal.abort()).then(() => 'completed',error => error.name);
      const requests = [];
      const nativeFetch = window.fetch;
      window.fetch = async (url,options) => {
        if (url.endsWith('/audio/transcriptions')) {
          const file = options.body.get('file');
          requests.push({url,model:options.body.get('model'),name:file.name,type:file.type,size:file.size});
          return Response.json({text:'欢迎来到厨房。'});
        }
        const body = JSON.parse(options.body);
        requests.push({url,instructions:body.instructions,content:body.input[0].content.filter(part => part.type === 'input_text').map(part => part.text)});
        const text = body.input[0].content.some(part => part.type === 'input_image') ? '镜头观察' : JSON.stringify({prompt:'Shot 1'});
        return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
      };
      const run = {}, stages = [];
      try {
        await createRemixPrompt({material,pageIndex:null,run,adapter:providers.find(p => p.id === 'chatgpt').api,key:'fixture-key',
          model:'fixture-vision',target:'sora',signal:new AbortController().signal,onStage:stage => stages.push(stage),onText() {},onSection() {}});
      } finally {
        window.fetch = nativeFetch;
      }
      const closing = material.speech.extract();
      material.dispose();
      const disposed = await closing.then(() => 'completed',error => error.name);
      return {muteSpeech,extracted,stopped,disposed,requests,stages,transcript:run.transcript};
    } finally {
      material.dispose();
    }
  });
  assert.equal(result.muteSpeech,null,'a clip without audio offers frames only');
  const {extracted} = result;
  assert.deepEqual([extracted.name,extracted.type,extracted.channels,extracted.codec,extracted.video,extracted.seconds],
    [format.name,format.type,1,format.codec,false,6]);
  assert.ok(extracted.size > 1000 && extracted.size <= 12 * 1024 ** 2);
  assert.ok(Math.abs(extracted.duration - 6) < 0.2,String(extracted.duration));
  assert.deepEqual([result.stopped,result.disposed],['AbortError','AbortError']);
  assert.deepEqual(result.stages,['transcribe','analyze','generate']);
  const [transcription,analysis,generation] = result.requests;
  assert.deepEqual(transcription,{url:'https://api.openai.com/v1/audio/transcriptions',model:'gpt-transcribe',
    name:format.name,type:format.type,size:extracted.size});
  assert.equal(analysis.url,'https://api.openai.com/v1/responses');
  assert.match(analysis.content[0],/^采样说明：视频时长 6\.00 秒[\s\S]*全片语音转录（自动识别，没有时间戳，可能有误）：\n欢迎来到厨房。$/);
  assert.match(generation.instructions,/Sora、Veo/);
  assert.equal(result.requests.length,3);
  assert.equal(result.transcript.status,'ok');
});
