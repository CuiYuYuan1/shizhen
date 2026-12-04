import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {analyzeMaterial, generatePrompt, listModels} from '../extension/openai-client.js';

const key = 'test-provider-key';
const model = 'ft:custom-model:demo';
const textResult = text => Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});

test('模型列表从固定端点重新加载，保留自定义模型，以空数组表示可用列表为空',async t => {
  const replies = [['gpt-b',model,'gpt-a',model],['gpt-b'],[]];
  const calls = t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(url,'https://api.openai.com/v1/models');
    assert.equal(options.method,'GET');
    assert.equal(options.body,undefined);
    assert.equal(options.headers.Authorization,'Bearer ' + key);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(options.referrerPolicy,'no-referrer');
    return Response.json({data:replies.shift().map(id=>({id}))});
  });
  assert.deepEqual(await listModels('  '+key+' '),[model,'gpt-a','gpt-b']);
  assert.deepEqual(await listModels(key),['gpt-b']);
  assert.deepEqual(await listModels(key),[]);
  await assert.rejects(listModels(key,AbortSignal.abort()),{name:'AbortError'});
  await assert.rejects(listModels('\nwrong\nkey'),/有效/);
  assert.equal(calls.mock.callCount(),3);
});

test('区分无效密钥、权限、限额和损坏的返回，错误信息排除私密的上游正文',async t => {
  const replies = [401,403,429,500].map(status=>new Response(key,{status}));
  replies.push(Response.json({data:[{id:''}]}),new Response('broken JSON'));
  t.mock.method(globalThis,'fetch',async()=>replies.shift());
  for (const pattern of [/401/,/403/,/429/,/500/,/列表格式/,/无法读取/]) {
    await assert.rejects(listModels(key), error => pattern.test(error.message) && !error.message.includes(key));
  }
});

test('音频使用单独的转录端点，用户所选模型用于分析和提示词，失败不会自动切换模型',async t => {
  const calls = [];
  const material = {kind:'audio',description:'参考录音',files:[new File(['audio'],'私人声音.ogg',{type:'audio/ogg'})]};
  t.mock.method(globalThis,'fetch',async (url,options) => {
    calls.push(url);
    if (url.endsWith('/audio/transcriptions')) {
      assert.equal(options.body.get('file').name,'reference.ogg');
      assert.equal(options.body.get('model'),'gpt-transcribe');
      return Response.json({text:'一段语音'});
    }
    assert.equal(url,'https://api.openai.com/v1/responses');
    const payload = JSON.parse(options.body);
    assert.equal(payload.model,model);
    assert.equal(payload.store,false);
    const parts = payload.input[0].content;
    if (calls.length===2) {
      assert.match(parts[1].text,/一段语音/);
      return textResult('观察');
    }
    assert.deepEqual(parts,[{type:'input_text',text:'观察'}]);
    return calls.length===3 ? textResult(JSON.stringify({prompt:'结果'})) : new Response(null,{status:400});
  });
  const analysis = await analyzeMaterial({key,model,material});
  assert.equal(analysis,'观察');
  const prompt = {key,model,kind:'audio',analysis};
  assert.equal(await generatePrompt(prompt),'结果');
  await assert.rejects(generatePrompt(prompt),/当前素材类型/);
  await assert.rejects(analyzeMaterial({key,model:'',material}),/选择模型/);
  assert.equal(calls.length,4);
});

test('实际浏览器将图像、视频拼图和文档作为文件内容发送到选中的模型',async t => {
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,headless:true});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  const sources = new Map(await Promise.all(['openai-client.js','remix-instructions.js','responses-client.js'].map(async name => [
    '/'+name,await readFile(new URL('../extension/'+name,import.meta.url),'utf8')
  ])));
  await page.route('https://fixture.test/**', route=>route.fulfill(route.request().url().endsWith('.js') ?
    {contentType:'text/javascript',body:sources.get(new URL(route.request().url()).pathname)} : {contentType:'text/html',body:'<title>test</title>'}));
  await page.goto('https://fixture.test/');
  const calls = await page.evaluate(async ({key,model}) => {
    const {analyzeMaterial} = await import('/openai-client.js');
    const sent = [];
    window.fetch = async (url,options) => {
      sent.push({url,payload:JSON.parse(options.body)});
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'观察'}]}]});
    };
    for (const [kind,type] of [['image','image/png'],['video','image/jpeg'],['document','application/pdf']]) {
      const material = {kind,description:'样本',files:[new File(['fixture'],'私人名称',{type})]};
      await analyzeMaterial({key,model,material});
    }
    return sent;
  },{key,model});
  assert.equal(calls.length,3);
  for (const {url,payload} of calls) {
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(payload.model,model);
    assert.doesNotMatch(JSON.stringify(payload),/私人名称/);
  }
  assert.equal(calls[0].payload.input[0].content[1].image_url,'data:image/png;base64,Zml4dHVyZQ==');
  assert.equal(calls[1].payload.input[0].content[1].image_url,'data:image/jpeg;base64,Zml4dHVyZQ==');
  assert.deepEqual(calls[2].payload.input[0].content[1],{type:'input_file',filename:'reference.pdf',file_data:'data:application/pdf;base64,Zml4dHVyZQ=='});
});
