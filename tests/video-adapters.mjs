import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import test from 'node:test';
import {analyzeWithPlan,generateWithPlan} from '../native/chatgpt-inference.mjs';
import {generatePrompt} from '../extension/openai-client.js';
import {generate as generateWithArk} from '../extension/doubao-api.js';
import {generate as generateWithDeepSeek} from '../extension/deepseek-api.js';
import {supportsVideoBatch} from '../extension/responses-client.js';
import {analysisInstructions,promptInstructions} from '../extension/remix-instructions.js';

test('分镜批次上限为四页、合计 12 MiB', () => {
  const page = {type:'image/jpeg',size:3 * 1024 ** 2};
  const batch = Array(4).fill(page);
  assert.equal(supportsVideoBatch(batch),true);
  for (const invalid of [[],[...batch,page],[...batch.slice(1),{...page,size:page.size+1}],
    [page,{...page,size:0}], [page,{...page,type:'video/mp4'}]]) {
    assert.equal(supportsVideoBatch(invalid),false);
  }
});

test('四渠道的生成请求完整携带有人叙事和无人产品演示两种观察笔记',async t=>{
  const examples = [
    {notes:[
      '一人将钥匙交给另一人，叙事从等待发展到交接。',
      '0.50s：傍晚车站的远景，蓝夹克短发人物靠左，黄灯牌和站台边缘构成两条纵深线。',
      '3.50s：反打近景，灰帽人物摊开手，银钥匙位于两人手掌之间。两帧间的切点和对白均无从确认。'
    ].join('\n'), reply:'在傍晚车站以纵深远景拍等待者，再接收件人的近景，让交接成为结尾。'},
    {notes:[
      '无人的俯拍演示，折叠台灯从收起转为展开点亮。',
      '12.50s：正方形构图，磨砂银底座居中，灯臂横放；右上角浅灰色网格。',
      '17.50s：灯臂呈直角，桌面形成暖光光斑；“暖光”字样沿右下侧对齐。灯亮前的操作及提示音未采集。'
    ].join('\n'), reply:'用固定俯拍展示台灯收起、展开、点亮的状态变化，最后落在光斑与右下文字上。'}
  ];
  const request=t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const {instructions,input}=JSON.parse(init.body);
    assert.equal(instructions,promptInstructions('video'));
    const text=typeof input==='string'?input:input[0].content[0].text;
    const example=examples.find(item=>item.notes===text);
    assert.ok(example,'全部观察笔记应原样到达生成接口');
    return Response.json({object:'response',status:'completed',output:[{type:'message',content:[
      {type:'output_text',text:JSON.stringify({prompt:example.reply})}
    ]}]});
  });
  for (const example of examples) {
    const options={model:'fixture-vision',kind:'video',key:'fixture-key',analysis:example.notes};
    assert.equal((await generateWithPlan('fixture-token',options)).prompt,example.reply);
    for(const generate of [generatePrompt,generateWithArk,generateWithDeepSeek]) {
      assert.equal(await generate(options),example.reply);
    }
  }
  assert.equal(request.mock.callCount(),examples.length * 4);
});

test('提示词目标进入四个渠道的生成指令，不适用的目标在发送前拦截',async t=>{
  const sent=[];
  const request=t.mock.method(globalThis,'fetch',async (_url,init)=>{
    sent.push(JSON.parse(init.body).instructions);
    return Response.json({object:'response',status:'completed',output:[{type:'message',content:[
      {type:'output_text',text:JSON.stringify({prompt:'按目标生成'})}
    ]}]});
  });
  const adapters={
    native:async options=>(await generateWithPlan('fixture-token',options)).prompt,
    openai:generatePrompt,ark:generateWithArk,deepseek:generateWithDeepSeek
  };
  for (const [kind,target] of [['video','sora'],['video','jimeng'],['video','en'],['image','midjourney'],['document','en'],['video',undefined]]) {
    for (const [name,generate] of Object.entries(adapters)) {
      assert.equal(await generate({key:'fixture-key',model:'fixture-vision',kind,analysis:'观察笔记',target}),'按目标生成');
      assert.equal(sent.at(-1),promptInstructions(kind,target),name+' '+kind+'/'+target);
    }
  }
  const before=request.mock.callCount();
  for (const [name,generate] of Object.entries(adapters)) {
    for (const target of ['midjourney','unknown']) {
      await assert.rejects(generate({key:'fixture-key',model:'fixture-vision',kind:'video',analysis:'观察笔记',target}),/不适用/,name);
    }
  }
  assert.equal(request.mock.callCount(),before);
});

test('网页版连接把提示词目标随生成请求交给本机连接器，本机推理按该目标生成',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const scripts=new Map(await Promise.all(['chatgpt-account','responses-client'].map(async name=>
    ['/'+name+'.js',await readFile(new URL('../extension/'+name+'.js',import.meta.url),'utf8')])));
  await page.route('https://fixture.test/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if (path==='/') return route.fulfill({contentType:'text/html',body:'<title>目标测试</title>'});
    return route.fulfill({contentType:'text/javascript',body:scripts.get(path)});
  });
  await page.goto('https://fixture.test/');
  const relayed=await page.evaluate(async()=>{
    const {promptWithAccount}=await import('/chatgpt-account.js');
    const messages=[];
    window.chrome.runtime={connectNative:()=>{
      let callback;
      return {onMessage:{addListener(fn){callback=fn},removeListener(){}},onDisconnect:{addListener(){},removeListener(){}},disconnect(){},
        // Native messaging carries the message as JSON.
        postMessage(message){messages.push(JSON.parse(JSON.stringify(message)));queueMicrotask(()=>callback({ok:true,result:{prompt:'Shot 1'}}))}};
    }};
    const prompt=await promptWithAccount({kind:'video',analysis:'镜头观察',model:'fixture-vision',target:'sora'});
    await promptWithAccount({kind:'image',analysis:'画面观察',model:'fixture-vision'});
    return {prompt,messages};
  });
  assert.equal(relayed.prompt,'Shot 1');
  assert.deepEqual(relayed.messages,[{action:'prompt',kind:'video',analysis:'镜头观察',model:'fixture-vision',target:'sora'},
    {action:'prompt',kind:'image',analysis:'画面观察',model:'fixture-vision'}]);
  // native/bridge.mjs hands the message to generateWithPlan unchanged.
  const instructions=[];
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    instructions.push(JSON.parse(init.body).instructions);
    return Response.json({object:'response',status:'completed',output:[{type:'message',content:[
      {type:'output_text',text:JSON.stringify({prompt:'Shot 1'})}
    ]}]});
  });
  for (const message of relayed.messages) assert.deepEqual(await generateWithPlan('fixture-token',message),{prompt:'Shot 1'});
  assert.deepEqual(instructions,[promptInstructions('video','sora'),promptInstructions('image')]);
});

test('同一批四页 JPEG 及绝对时间说明按原顺序送到四个渠道',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const scripts=new Map(await Promise.all(['openai-client','deepseek-api','doubao-api','chatgpt-account','responses-client','remix-instructions'].map(async name=>
    ['/'+name+'.js',await readFile(new URL('../extension/'+name+'.js',import.meta.url),'utf8')])));
  await page.route('https://fixture.test/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if (path==='/') return route.fulfill({contentType:'text/html',body:'<title>分镜页测试</title>'});
    return route.fulfill({contentType:'text/javascript',body:scripts.get(path)});
  });
  await page.goto('https://fixture.test/');
  const {sources,calls,native,description}=await page.evaluate(async()=>{
    const {analyzeMaterial}=await import('/openai-client.js');
    const {analyze:ark}=await import('/doubao-api.js');
    const {analyze:deepseek}=await import('/deepseek-api.js');
    const {analyzeWithAccount}=await import('/chatgpt-account.js');
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=32;
    const ctx=canvas.getContext('2d');
    const sources=[],files=[],calls=[];
    for(const color of ['red','green','blue','gold']){
      ctx.fillStyle=color;ctx.fillRect(0,0,32,32);
      const bytes=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg'));
      files.push(new File([bytes],color+'.jpg',{type:'image/jpeg'}));
      sources.push('data:image/jpeg;base64,'+btoa(String.fromCharCode(...new Uint8Array(await bytes.arrayBuffer()))));
    }
    const description='第 2 批；120.00s、150.00s、180.00s、210.00s 起的四页分镜。';
    window.fetch=async (url,options)=>{
      const {input,instructions}=JSON.parse(options.body);
      calls.push({url,content:input[0].content,instructions});
      return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'该批观察'}]}]});
    };
    let native;
    window.chrome.runtime={connectNative:()=>{
      let callback;
      return {onMessage:{addListener(fn){callback=fn},removeListener(){}},onDisconnect:{addListener(){},removeListener(){}},disconnect(){},
        postMessage(message){native=message;queueMicrotask(()=>callback({ok:true,result:{analysis:'该批观察',model:'fixture'}}))}};
    }};
    for(const analyze of [analyzeMaterial,ark,deepseek,analyzeWithAccount]){
      await analyze({key:'fixture-key',model:'fixture',material:{kind:'video',files,description}});
    }
    return {sources,calls,native,description};
  });
  assert.deepEqual(calls.map(c=>new URL(c.url).hostname),['api.openai.com','ark.cn-beijing.volces.com','api.deepseek.com']);
  assert.equal(native.action,'analyze');
  assert.equal(native.description,description);
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url.endsWith('/models'))return Response.json({models:[{visibility:'list',slug:'vision',input_modalities:['image']}]});
    const {input,instructions}=JSON.parse(options.body);
    calls.push({url,content:input[0].content,instructions});
    return Response.json({object:'response',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'完成'}]}]});
  });
  await analyzeWithPlan('fixture-token',native);
  assert.equal(calls.length,4);
  assert.equal(new Set(sources).size,4);
  for(const {content,instructions} of calls){
    assert.equal(instructions,analysisInstructions('video'));
    assert.equal(content[0].type,'input_text');
    assert.ok(content[0].text.includes(description));
    assert.deepEqual(content.slice(1).map(part=>part.image_url),sources);
    assert.ok(content.slice(1).every(part=>part.type==='input_image'));
  }
});
