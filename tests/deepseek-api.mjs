import assert from 'node:assert/strict';
import test from 'node:test';
import {analyze,generate,listModels,supportsMaterial} from '../extension/deepseek-api.js';

const key = 'fixture-deepseek-key';
const model = 'fixture-vision';
const response = text => ({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]});
const input = {key,model,kind:'video',analysis:'片头出现两个逐渐靠拢的圆。'};

test('按 Key 的最新目录筛选视觉模型，显式能力优先于旧名', async t => {
  const replies = [
    {data:[{id:model,input_modalities:['text','image'],output_modalities:['text']},{id:model,input_modalities:['image']},
      {id:'deepseek-v4-pro',input_modalities:['text']},{id:'deepseek-flash'},{id:'deepseek-v4-flash',input_modalities:['text']},
      {id:'image-generator',input_modalities:['image'],output_modalities:['image']},{id:'unknown'}]},
    {data:[{id:'unknown'}]}, {data:[{id:model,input_modalities:'image'}]}
  ];
  const fetch = t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(url,'https://api.deepseek.com/models');
    assert.equal(options.method,'GET');
    assert.equal(options.headers.Authorization,'Bearer ' + key);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.body,undefined);
    return replies.length ? Response.json(replies.shift()) : new Response(key,{status:401});
  });
  assert.deepEqual(await listModels(key),[model,'deepseek-flash']);
  assert.deepEqual(await listModels(key),[]);
  await assert.rejects(listModels(key),/列表格式无效/);
  await assert.rejects(listModels(key),err => err.status===401 && !err.message.includes(key));
  await assert.rejects(listModels(key,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(fetch.mock.callCount(),4);
});

test('只接收工作台准备的参考图或视频分镜，其他素材在发送前拦截', async t => {
  const fetch = t.mock.method(globalThis,'fetch',() => assert.fail('unexpected request'));
  for (const [kind,type] of [['image','image/png'],['video','image/jpeg']]) {
    assert.ok(supportsMaterial({kind,files:[new File(['fixture'],'reference',{type})]}));
  }
  for (const [kind,type] of [['video','video/mp4'],['document','application/pdf'],['audio','audio/mpeg']]) {
    await assert.rejects(analyze({key,model,material:{kind,files:[new File(['fixture'],'reference',{type})]}}),/参考图片和视频分镜图/);
  }
  assert.equal(fetch.mock.callCount(),0);
});

test('用选定模型生成提示词，只将公开正文交给打字与复制控件', async t => {
  const prompt = '绘制两枚圆。\n镜头从远景推近。';
  const raw = JSON.stringify({prompt});
  const events = [
    {type:'response.reasoning_summary_text.delta',delta:'未公开的推理'},
    {type:'response.output_text.delta',delta:raw.slice(0,-3)},
    {type:'response.output_text.delta',delta:raw.slice(-3)},
    {type:'response.completed',response:response(raw)}
  ];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(url,'https://api.deepseek.com/responses');
    const body = JSON.parse(options.body);
    assert.equal(body.model,model);
    assert.equal(body.input,input.analysis);
    assert.equal(body.store,false);
    assert.equal(body.stream,true);
    assert.deepEqual(body.text,{format:{type:'json_object'}});
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
      {headers:{'Content-Type':'text/event-stream'}});
  });
  const shown=[];
  assert.equal(await generate({...input,onDelta:text=>shown.push(text)}),prompt);
  assert.ok(shown.length && shown.every(text=>prompt.startsWith(text)));
  assert.equal(shown.at(-1),prompt);
});

test('截断、拒绝、无效提示词和余额不足均提供失败结果', async t => {
  const replies = [Response.json({...response('partial'),status:'incomplete'}),
    Response.json({status:'completed',output:[{type:'message',content:[{type:'refusal'}]}]}),
    Response.json(response('这是观察')),new Response(key,{status:402})];
  t.mock.method(globalThis,'fetch',async ()=>replies.shift());
  await assert.rejects(generate(input),/未完成/);
  await assert.rejects(generate(input),/没有为此素材/);
  await assert.rejects(generate(input),/未返回完整提示词/);
  await assert.rejects(generate(input),error=>error.status===402 && !error.message.includes(key));
});
