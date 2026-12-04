import assert from 'node:assert/strict';
import {test} from 'node:test';
import {analyzeWithPlan,generateWithPlan} from '../native/chatgpt-inference.mjs';
import {promptInstructions} from '../extension/remix-instructions.js';

const token = 'example-grant-used-only-in-tests';
const secretName = '选定的私人文件.pdf';
const sample = {name:secretName,type:'image/jpeg',data:'dGVzdA==',url:'https://private.invalid/raw'};
const source = {kind:'video',description:'两个时间点',files:[sample]};
const generation = {kind:'video',analysis:'镜头观察',model:'visible-vision'};
function stream(events,chunkSize = 13) {
  const raw = Buffer.from(events.map(e => `event: ${e.type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join(''));
  let pos = 0;
  return new Response(new ReadableStream({pull(controller) {
    if (pos >= raw.length) return controller.close();
    controller.enqueue(raw.subarray(pos,pos+chunkSize)); pos += chunkSize;
  }}),{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
}
const deltas = (text,model) => [{type:'response.output_text.delta',delta:text},{type:'response.completed',response:{status:'completed',model}}];

test('OAuth 套餐按官方可见性和模态选择模型，只向受选模型发送素材与分析结果',async t => {
  const posts = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(options.headers.Authorization,'Bearer '+token);
    assert.equal(options.redirect,'error');
    if (url.endsWith('/models')) {
      assert.equal(url,'https://api.openai.com/v1/models');
      return Response.json({models:[{slug:'hidden',visibility:'hide',input_modalities:['image']},
        {slug:'text-only',visibility:'list',input_modalities:['text']},
        {slug:'visible-vision',visibility:'list',input_modalities:['text','image']},
        {slug:'other-vision',visibility:'list',input_modalities:['image']}]});
    }
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body = JSON.parse(options.body);
    assert.equal(body.model,'visible-vision'); assert.equal(body.store,false); assert.equal(body.stream,true);
    assert.deepEqual(Object.keys(body).sort(),['input','instructions','model','store','stream']);
    assert.equal(options.body.includes(secretName),false); assert.equal(options.body.includes('private.invalid'),false);
    posts.push(body);
    // Break UTF-8 text and CRLF boundaries across single-byte chunks.
    return stream(deltas(posts.length === 1 ? '镜头观察' : JSON.stringify({prompt:'提示词'}),'reported-snapshot'),1);
  });
  const result = await analyzeWithPlan(token,source);
  assert.deepEqual(result,{analysis:'镜头观察',model:'visible-vision',reportedModel:'reported-snapshot'});
  assert.deepEqual(posts[0].input[0].content[1],{type:'input_image',detail:'high',image_url:'data:image/jpeg;base64,dGVzdA=='});
  assert.deepEqual(await generateWithPlan(token,{kind:'video',...result}),{prompt:'提示词'});
  assert.deepEqual(posts[1].input[0].content,[{type:'input_text',text:'镜头观察'}]);
  assert.match(posts[1].instructions,/分镜/);
});

test('套餐生成按扩展传来的提示词目标写指令，未知或不适用的目标不会用到授权',async t => {
  const instructions = [];
  const calls = t.mock.method(globalThis,'fetch',async (_url,options) => {
    instructions.push(JSON.parse(options.body).instructions);
    return stream(deltas(JSON.stringify({prompt:'Shot 1 (0:00–0:04)'})));
  });
  assert.deepEqual(await generateWithPlan(token,{...generation,target:'sora'}),{prompt:'Shot 1 (0:00–0:04)'});
  assert.deepEqual(await generateWithPlan(token,{...generation,target:'jimeng'}),{prompt:'Shot 1 (0:00–0:04)'});
  assert.deepEqual(await generateWithPlan(token,generation),{prompt:'Shot 1 (0:00–0:04)'});
  assert.deepEqual(instructions,[promptInstructions('video','sora'),promptInstructions('video','jimeng'),promptInstructions('video','zh')]);
  for (const target of ['midjourney','unknown','__proto__',42,null]) {
    await assert.rejects(generateWithPlan(token,{...generation,target}),/不适用/);
  }
  assert.equal(calls.mock.callCount(),3);
});

test('无模态元数据时保留目录顺序，文档使用中性名称和文件输入',async t => {
  t.mock.method(globalThis,'fetch',async (url,options) => {
    if (url.endsWith('/models')) return Response.json({models:[{slug:'server-default',visibility:'list'},{slug:'a',visibility:'list'}]});
    const body = JSON.parse(options.body); assert.equal(body.model,'server-default');
    assert.deepEqual(body.input[0].content[1],{type:'input_file',filename:'reference.pdf',file_data:'data:application/pdf;base64,dGVzdA=='});
    return stream([{type:'response.completed',response:{output:[{type:'message',content:[{type:'output_text',text:'文档'}]}]}}]);
  });
  const input = {...source,kind:'document',files:[{...sample,type:'application/pdf'}]};
  assert.deepEqual(await analyzeWithPlan(token,input),{analysis:'文档',model:'server-default'});
});

test('视频跳过明确仅支持文本的模型，JSON 回执只保留有效的服务端型号',async t => {
  let hasFallback = true, report = 'actual-vision-snapshot', posts = 0;
  t.mock.method(globalThis,'fetch',async (url, options)=>{
    if (url.endsWith('/models')) return Response.json({models:[{slug:'text',visibility:'list',input_modalities:['text']},
      ...(hasFallback ? [{slug:'legacy',visibility:'list'}] : [])]});
    posts++;
    assert.equal(JSON.parse(options.body).model,'legacy');
    return Response.json({object:'response',status:'completed',model:report,
      output:[{type:'message',content:[{type:'output_text',text:'镜头观察'}]}]});
  });
  assert.deepEqual(await analyzeWithPlan(token,source),{analysis:'镜头观察',model:'legacy',reportedModel:report});
  report = {};
  assert.deepEqual(await analyzeWithPlan(token,source),{analysis:'镜头观察',model:'legacy'});
  hasFallback = false;
  await assert.rejects(analyzeWithPlan(token,source),/视觉模型/);
  assert.equal(posts,2);
});

test('流式回复要求成功终止事件；失败、拒绝、截断或错误不能采用早先的文本',async t => {
  const replies = [stream([{type:'response.failed',response:{error:{code:'subscription_sharing_usage_limit_exceeded'}}}]),
    stream([{type:'error',code:'subscription_sharing_unsupported_capability'}]),
    stream([{type:'response.incomplete'}]),stream([{type:'response.refusal.done'}]),stream([{type:'response.output_text.delta',delta:'未完成的回复'}]),
    stream([{type:'response.completed',response:{output:[{type:'message',content:[{type:'refusal',refusal:'拒绝'}]}]}}]),
    stream([{type:'response.completed',response:{status:'completed'}}]),new Response('data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})];
  t.mock.method(globalThis,'fetch',async()=>replies.shift());
  for (const reason of [/额度/,/素材/,/未完成/,/拒绝/,/流已中断/,/拒绝/,/没有返回/,/完成确认/]) {
    await assert.rejects(generateWithPlan(token,generation),reason);
  }
});

test('无效附件、音频、总量超限、取消不会转发；目录与 HTTP 错误不会启动推理',async t => {
  const calls = t.mock.method(globalThis,'fetch',async()=>Response.json({models:[]}));
  for (const [change,error] of [[{kind:'audio'},/转写/],[{files:[{...sample,data:'!'}]},/编码/],
    [{files:[{...sample,data:'A'.repeat(4*1024*1024*4+1)}]},/12 MiB/],[{files:[{...sample,type:'text/html'}]},/格式/]]) {
    await assert.rejects(analyzeWithPlan(token,{...source,...change}),error);
  }
  await assert.rejects(analyzeWithPlan(token,source,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(calls.mock.callCount(),0);
  await assert.rejects(analyzeWithPlan(token,source),/没有可用/);
  calls.mock.mockImplementation(async()=>new Response('private-response',{status:401}));
  await assert.rejects(analyzeWithPlan(token,source),error=>error.status === 401 && /登录/.test(error.message) && !error.message.includes('private-response'));
  assert.equal(calls.mock.callCount(),2);
});

test('按实际正文读取 SSE 或完整 Responses JSON，错误的 MIME 不触发重复请求',async t => {
  const generated = JSON.stringify({prompt:'构图建议'});
  const result = {object:'response',status:'completed',output:[
    {type:'message',role:'assistant',content:[{type:'output_text',text:generated}]}
  ]};
  // Observed in the connected plan: HTTP 200, no Content-Type, "event:" frames ending in response.completed.
  const observed = new Response(stream(deltas(generated),1).body);
  assert.equal(observed.status,200);
  assert.equal(observed.headers.get('content-type'),null);
  const replies = [observed,
    new Response(stream(deltas(generated)).body,{headers:{'Content-Type':'application/json'}}),
    Response.json(result),new Response(JSON.stringify(result),{headers:{'Content-Type':'text/event-stream'}})];
  const count = replies.length;
  const calls = t.mock.method(globalThis,'fetch',async()=>replies.shift());
  for (let i=0;i<count;i++) assert.deepEqual(await generateWithPlan(token,generation),{prompt:'构图建议'});
  assert.equal(calls.mock.callCount(),count);
});

test('空正文、HTML、未知 JSON 和未完成的响应按实际原因报错，不回显服务端正文',async t => {
  const partial = {object:'response',output:[{type:'message',content:[{type:'output_text',text:'private-body'}]}]};
  const replies = [
    [new Response(null,{status:204}),/没有返回正文/],
    [new Response(stream([{type:'response.output_text.delta',delta:'private-body'}]).body),/未收到完成确认/],
    [new Response('<html>private-body<\/html>',{headers:{'Content-Type':'text/html'}}),/HTML/],
    [Response.json({detail:'private-body'}),/格式/],
    [Response.json({error:{code:'subscription_sharing_usage_limit_exceeded',message:'private-body'}}),/额度/],
    [Response.json({...partial,status:'failed',error:{code:'subscription_sharing_unsupported_capability'}}),/素材/],
    [Response.json({...partial,status:'incomplete'}),/未完成/],
    [Response.json({...partial,status:'in_progress'}),/未完成/],
    [Response.json({...partial,status:'completed',output:[{type:'message',content:[{type:'refusal'}]}]}),/拒绝/],
    [new Response('{"private-body":'),/格式/],
    [new Response('x'.repeat(8 * 1024 * 1024 + 1)),/过长/],
  ];
  let current;
  const calls = t.mock.method(globalThis,'fetch',async()=>current);
  for (const [reply,reason] of replies) {
    current=reply;
    await assert.rejects(generateWithPlan(token,generation),error=>reason.test(error.message) && !error.message.includes('private-body'));
  }
  assert.equal(calls.mock.callCount(),replies.length);
});
