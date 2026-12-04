import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import test from 'node:test';
import {DOUBAO_BASE_URL, analyze, generate, listModels, supportsMaterial} from '../extension/doubao-api.js';

const key = 'ark-example-only';
const model = 'fixture-vision-model';
const material = (kind,type,content = 'test') => ({kind,description:'测试样本',files:[new File([content],'private-name',{type})]});
const response = text => ({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});

test('火山从方舟动态加载可输出文本的模型，并区分错误与空目录', async t => {
  const replies = [
    Response.json({data:[{id:model,modalities:{output_modalities:['text']}},{id:'image-only',modalities:{output_modalities:['image']}},
      {id:'another-model'},{id:model}]}),Response.json({data:[]}),Response.json({data:[{id:''}]}),
    new Response(key,{status:401}),new Response(key,{status:429})
  ];
  const calls = t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(url,'https://ark.cn-beijing.volces.com/api/v3/models');
    assert.equal(options.method,'GET');
    assert.equal(options.headers.Authorization,'Bearer '+key);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    return replies.shift();
  });
  assert.deepEqual(await listModels(key),[model,'another-model']);
  assert.deepEqual(await listModels(key),[]);
  await assert.rejects(listModels(key),/列表格式/);
  for (const status of [401,429]) {
    await assert.rejects(listModels(key),error=>error.status===status && !error.message.includes(key));
  }
  await assert.rejects(listModels(key,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(calls.mock.callCount(),5);
});

test('不受支持的文档、音频及超大图片在发送前给出提示',async t => {
  const calls = t.mock.method(globalThis,'fetch',() => { throw Error('不应发送'); });
  for (const sample of [material('document','application/msword'),material('audio','audio/flac'),
    material('image','image/svg+xml'),{kind:'video',files:[{size:10_000_000,type:'image/jpeg'}]}]) {
    assert.equal(supportsMaterial(sample),false);
    await assert.rejects(analyze({key,model,material:sample}),/火山 API 支持/);
  }
  for (const type of ['audio/mp4','audio/wav','audio/mpeg','audio/aac']) assert.ok(supportsMaterial(material('audio',type)));
  assert.equal(calls.mock.callCount(),0);
});

test('Chrome 用选定的方舟模型编码各类附件，结果只返回提示词正文',async t => {
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN || undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const sources=Object.fromEntries(await Promise.all(['doubao-api.js','remix-instructions.js','responses-client.js'].map(async name =>
    ['/'+name,await readFile(new URL('../extension/'+name,import.meta.url),'utf8')])));
  await page.route('https://fixture.test/**',route=>{
    const path=new URL(route.request().url()).pathname;
    return route.fulfill(path==='/' ? {contentType:'text/html',body:'<title>isolated</title>'} :
      {contentType:'text/javascript',body:sources[path]});
  });
  const calls=[];
  await page.route(DOUBAO_BASE_URL+'/**',async route=>{
    const req=route.request();
    const payload=req.postDataJSON();
    assert.equal(req.method(),'POST');
    assert.equal(req.url(),DOUBAO_BASE_URL+'/responses');
    assert.equal(req.headers().authorization,'Bearer '+key);
    assert.equal(payload.model,model);
    assert.equal(payload.store,false);
    calls.push(payload.input[0].content);
    assert.doesNotMatch(JSON.stringify(payload),/private-title/);
    const final=calls.length===5;
    await route.fulfill({json:response(final ? JSON.stringify({prompt:'制作一张简洁的参考图。'}) : '素材观察')});
  });
  await page.goto('https://fixture.test/');
  const final=await page.evaluate(async ({key,model})=>{
    const {analyze,generate}=await import('/doubao-api.js');
    for (const [kind,type] of [['image','image/png'],['video','image/jpeg'],['document','application/pdf'],['audio','audio/mp4']]) {
      const material={kind,description:'测试样本',files:[new File(['test'],'private-title',{type})]};
      const result=await analyze({key,model,material});
      if (result.analysis!=='素材观察' || result.model!==model) throw Error('分析结果未返回');
    }
    return generate({key,model,kind:'image',analysis:'素材观察'});
  },{key,model});
  assert.deepEqual(calls.slice(0,4).map(c=>c[1]),[
    {type:'input_image',image_url:'data:image/png;base64,dGVzdA=='},
    {type:'input_image',image_url:'data:image/jpeg;base64,dGVzdA=='},
    {type:'input_file',filename:'reference.pdf',file_data:'data:application/pdf;base64,dGVzdA=='},
    {type:'input_audio',audio_url:'data:audio/x-m4a;base64,dGVzdA=='}
  ]);
  assert.deepEqual(calls[4],[{type:'input_text',text:'素材观察'}]);
  assert.equal(final,'制作一张简洁的参考图。');
});

test('火山不会把中途停止或拒绝的回复当成提示词',async t=>{
  const replies=[{...response('不完整正文'),status:'incomplete'},
    {status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'denied'}]}]}];
  t.mock.method(globalThis,'fetch',async()=>Response.json(replies.shift()));
  const input={key,model,kind:'image',analysis:'观察'};
  await assert.rejects(generate(input),/未完成/);
  await assert.rejects(generate(input),/没有为此素材/);
});
