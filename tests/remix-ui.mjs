import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {appendFile,cp,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(join(tmpdir(),'shizhen-remix-ui-'));
const fixture = fileURLToPath(new URL('./fixtures/manual.pdf',import.meta.url));
const extension = join(dir,'extension');
const longPrompt = Array.from({length:16},(_,i) => '第 ' + (i+1) + ' 镜：画面从河岸移向群山，保持晨光的柔和色调。').join('\n');
let context;
try {
  // Keep the browser UI real and the account connector independent of the developer's local sign-in.
  await cp(fileURLToPath(new URL('../extension',import.meta.url)),extension,{recursive:true});
  await writeFile(join(extension,'chatgpt-account.js'),`
    let connected = false;
    export const accountStatus = async () => ({connected});
    export const connectAccount = async () => ({connected:connected=true});
    export const disconnectAccount = async () => ({connected:connected=false});
    export const analyzeWithAccount = async ({material}) => {
      if (!connected || material.kind !== 'document') throw Error('Invalid account or material');
      return {analysis:'网页账号观察',model:'web-sample',reportedModel:'web-sample-snapshot'};
    };
    export const promptWithAccount = async ({analysis,model}) => {
      if (!connected || analysis !== '网页账号观察' || model !== 'web-sample') throw Error('Incorrect stage two');
      return ${JSON.stringify(longPrompt)};
    };
  `);
  // An additional provider exercises both modes with a separate origin and wire format.
  await appendFile(join(extension,'remix-providers.js'),`
    const fixtureBase = 'https://adapter.example.test';
    async function fixtureCall(path, auth, fields, signal) {
      const response = await fetch(fixtureBase + '/' + path,{
        method:'POST',headers:{'X-Fixture-Auth':auth,'Content-Type':'application/json'},
        body:JSON.stringify(fields),signal
      });
      return response.json();
    }
    let fixtureConnected = false;
    providers.push({id:'fixture',name:'示例服务',recipient:'测试供应商',web:{
      kinds:['document'],description:'使用示例账号分析文档。',loginLabel:'连接示例账号',usageURL:fixtureBase,
      status:async () => ({connected:fixtureConnected}),
      connect:async () => ({connected:fixtureConnected=true}),
      disconnect:async () => ({connected:fixtureConnected=false}),
      analyze:async ({material,signal}) => fixtureCall('inspect','web-session',{kind:material.kind},signal),
      generate:async ({model,analysis,signal}) => (await fixtureCall('compose','web-session',{model,analysis},signal)).prompt
    },api:{
      kinds:['document'],baseURL:fixtureBase,keyLabel:'示例 API Key',
      listModels:async (key,signal) => (await fixtureCall('catalog',key,{},signal)).choices,
      analyze:async ({key,model,material,signal}) => fixtureCall('inspect',key,{kind:material.kind,model},signal),
      generate:async ({key,model,analysis,signal}) => (await fixtureCall('compose',key,{model,analysis},signal)).prompt
    }});
  `);
  context = await chromium.launchPersistentContext(join(dir,'profile'),{
    executablePath:process.env.CHROME_BIN || undefined,channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:extension});
  const origin = 'chrome-extension://' + id;
  const tab = context.pages()[0];
  const errors = [];
  tab.on('pageerror',e=>errors.push(e.message));
  await tab.goto(origin + '/remix.html');
  await tab.getByText('请从拾帧中选择资源，再点「做同款」。').waitFor();
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  async function openTask(fields) {
    const key = 'remix-' + randomUUID();
    await tab.evaluate(async ([key,fields]) => chrome.storage.session.set({[key]:fields}),[key,fields]);
    await tab.goto(origin + '/remix.html?test=' + key + '#' + key);
    await tab.locator('#workspace').waitFor();
  }
  const requests = [];
  const catalogRequests = [];
  const fixtureCalls = [];
  let holdFixtureRefresh = false, fixtureRefreshStarted, finishFixtureRefresh, fixtureFulfilled;
  const fixtureRefresh = new Promise(done=>{fixtureRefreshStarted=done;});
  const fixtureGate = new Promise(done=>{finishFixtureRefresh=done;});
  const fixtureDelivered = new Promise(done=>{fixtureFulfilled=done;});
  await context.route('https://adapter.example.test/**',async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const auth = request.headers()['x-fixture-auth'];
    const fields = request.postDataJSON();
    assert.ok(['other-key','web-session'].includes(auth),'the fixture must never receive the ChatGPT key');
    fixtureCalls.push({path,auth,fields});
    if (path === '/catalog' && holdFixtureRefresh) {
      holdFixtureRefresh = false;
      fixtureRefreshStarted();
      await fixtureGate;
      await route.fulfill({json:{choices:['late-fixture-model']}});
      fixtureFulfilled();
      return;
    }
    const result = path === '/catalog' ? {choices:['fixture-1']} :
      path === '/inspect' ? {analysis:'示例观察',model:fields.model || 'fixture-web'} : {prompt:'示例原创提示词 '+fields.model};
    await route.fulfill({json:result});
  });
  let catalog = ['chat-a','chat-b','ft:private-tuned'], modelStatus = 200, promptAttempts = 0;
  let releaseAnalysis, observedOld, releaseOld;
  const oldEntered = new Promise(done=>{observedOld=done;});
  const oldGate = new Promise(done=>{releaseOld=done;});
  const analyzeGate = new Promise(done=>{releaseAnalysis=done;});
  await context.route('https://api.openai.com/v1/**',async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const key = request.headers().authorization?.replace(/^Bearer /,'');
    if (path === '/v1/models') {
      catalogRequests.push(key);
      let models = catalog;
      if (key === 'old-slow') { observedOld(); await oldGate; models=['stale-id']; }
      await route.fulfill({status:modelStatus,json:{data:models.map(id=>({id}))}});
      return;
    }
    assert.equal(path,'/v1/responses');
    assert.equal(key,'new-session-fixture');
    const body = request.postDataJSON();
    const first = body.input[0].content.some(part=>part.type==='input_file');
    requests.push([first ? 'analyze' : 'prompt',body.model]);
    if (first) {
      const file = body.input[0].content.find(part=>part.type==='input_file');
      assert.match(file.file_data,/^data:application\/pdf;base64,JVBER/);
      await analyzeGate;
    } else if (++promptAttempts === 1) {
      await route.fulfill({status:503,json:{error:{message:'fixture'}}});
      return;
    }
    await route.fulfill({json:{status:'completed',output:[{type:'message',content:[{type:'output_text',text:first ? '文档按章节组织。':JSON.stringify({prompt:'以章节和目录组织一份原创手册。'})}]}]}});
  });
  const arkCalls = [];
  await context.route('https://ark.cn-beijing.volces.com/api/v3/**',async route => {
    const request = route.request();
    assert.equal(request.headers().authorization,'Bearer ark-fixture-only');
    if (request.method() === 'GET') {
      assert.equal(new URL(request.url()).pathname,'/api/v3/models');
      arkCalls.push('models');
      return route.fulfill({json:{data:[{id:'doubao-test'}]}});
    }
    assert.equal(new URL(request.url()).pathname,'/api/v3/responses');
    const body = request.postDataJSON();
    const file = body.input[0].content.find(part => part.type === 'input_file');
    assert.equal(body.model,'doubao-test');
    arkCalls.push(file ? 'analyze' : 'generate');
    const text = file ? '测试附件由章节组成。' : JSON.stringify({prompt:'生成一份分章节的简明手册。'});
    return route.fulfill({json:{status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]}});
  });

  await openTask({filename:'manual.pdf'});
  await tab.locator('#local-file').setInputFiles(fixture);
  await tab.getByText('素材已就绪。').waitFor();
  const web = tab.getByRole('tab',{name:'网页版',exact:true});
  const api = tab.getByRole('tab',{name:'API',exact:true});
  assert.equal(await web.getAttribute('aria-selected'),'true');
  const chatWebTab = tab.getByRole('tablist',{name:'网页版供应商'}).getByRole('tab',{name:'ChatGPT'});
  assert.equal(await chatWebTab.getAttribute('aria-selected'),'true');
  for (const name of ['火山','DeepSeek']) assert.equal(await tab.getByRole('tab',{name,exact:true}).count(),0);
  assert.equal(await tab.getByText(/VISION STUDIO|MULTIMODAL PROMPT ENGINE/).count(),0);
  await tab.getByRole('button',{name:'连接账号',exact:true}).waitFor();
  assert.equal(await chatWebTab.locator('..').getAttribute('data-connected'),'false');
  await tab.locator('#web-analyze').click();
  await tab.getByRole('button',{name:'开始分析',exact:true}).waitFor();
  assert.equal(await chatWebTab.locator('..').getAttribute('data-connected'),'true');
  await chatWebTab.locator('..').hover();
  const disconnectChat = tab.getByRole('button',{name:'断开 ChatGPT 连接'});
  await disconnectChat.click();
  await tab.getByRole('button',{name:'连接账号',exact:true}).waitFor();
  assert.equal(await chatWebTab.locator('..').getAttribute('data-connected'),'false');
  await tab.locator('#web-analyze').click();
  await tab.getByRole('button',{name:'开始分析',exact:true}).waitFor();
  await tab.locator('#web-analyze').click();
  await tab.locator('#result-panel').waitFor();
  await tab.waitForFunction(() => {
    const py = document.querySelector('#result .typed-pinyin');
    return py && /^[a-z']+$/.test(py.textContent);
  });
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor({timeout:60_000});
  assert.equal(await tab.locator('#result').textContent(),longPrompt);
  assert.equal(await tab.locator('#web-analysis-model').innerText(),'本次分析模型 · web-sample-snapshot');
  assert.equal(await tab.locator('#thinking-panel').isVisible(),false);
  const cards = await tab.evaluate(() => ({
    source:document.querySelector('.source-card').getBoundingClientRect().height,
    channel:document.querySelector('.channel-card').getBoundingClientRect().height,
    preview:document.getElementById('preview').getBoundingClientRect().height,
    resultH:document.getElementById('result').getBoundingClientRect().height
  }));
  assert.ok(cards.resultH >= 260 && cards.resultH <= 350,'#result stays within its fixed teleprompter height');
  assert.ok(cards.preview <= 280,'the preview keeps its own height');
  const boxStyle = await tab.locator('#result').evaluate(n => {
    const cs = getComputedStyle(n);
    return {bg:cs.backgroundColor, border:cs.borderTopColor, scrollbar:cs.scrollbarWidth};
  });
  assert.equal(boxStyle.bg,'rgba(0, 0, 0, 0)');
  assert.equal(boxStyle.border,'rgba(0, 0, 0, 0)');
  assert.equal(boxStyle.scrollbar,'none');
  assert.equal(catalogRequests.length,0);
  for (const viewport of [{width:1280,height:720},{width:320,height:700}]) {
    await tab.setViewportSize(viewport);
    const rect = await tab.evaluate(() => {
      const bounds = id => document.getElementById(id).getBoundingClientRect();
      const result = document.getElementById('result');
      const maxScroll = Math.max(0, result.scrollHeight - result.clientHeight);
      return {below:bounds('result-panel').top >= bounds('web-analyze').bottom,
        beside:bounds('result-panel').left >= document.querySelector('.source-card').getBoundingClientRect().right,
        overflowsY:result.scrollHeight > result.clientHeight,
        atBottom:viewport.width === 1280 ? Math.abs(maxScroll - result.scrollTop) <= 4 : true,
        noOverflowX:result.scrollWidth <= result.clientWidth + 1,
        wraps:document.documentElement.scrollWidth <= innerWidth};
    });
    assert.equal(rect.below,true);
    if (viewport.width === 1280) assert.equal(rect.beside,true);
    assert.equal(rect.overflowsY,true);
    assert.equal(rect.noOverflowX,true);
    assert.equal(rect.wraps,true);
  }
  await tab.setViewportSize({width:1280,height:720});
  await tab.locator('#copy-result').click();
  assert.equal(await tab.evaluate(()=>navigator.clipboard.readText()),longPrompt);

  await web.focus();
  await web.press('ArrowRight');
  assert.equal(await api.getAttribute('aria-selected'),'true');
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  const input = tab.getByLabel('OpenAI API Key',{exact:true});
  const model = tab.getByLabel('模型',{exact:true});
  const refresh = tab.getByRole('button',{name:'刷新模型列表'});
  const apiStart = tab.locator('#api-analyze');
  const providerTab = (mode,name) => tab.getByRole('tablist',{name:mode === 'API' ? 'API 供应商' : '网页版供应商',exact:true}).getByRole('tab',{name,exact:true});
  assert.equal(await providerTab('API','ChatGPT').getAttribute('aria-selected'),'true');
  // 旧工作台在 doubao 名下保存了已验证的 Key 和所选模型。
  await tab.evaluate(()=>chrome.storage.session.set({'remix:api:doubao':{key:'ark-fixture-only',model:'doubao-test'}}));
  await providerTab('API','ChatGPT').press('ArrowRight');
  assert.equal(await providerTab('API','火山').getAttribute('aria-selected'),'true');
  const arkKey = tab.getByLabel('火山方舟 API Key',{exact:true});
  await tab.waitForFunction(()=>document.getElementById('model').value==='doubao-test');
  assert.equal(await arkKey.inputValue(),'ark-fixture-only');
  await apiStart.click();
  await tab.locator('#api-analyze').filter({hasText:'重新分析'}).waitFor();
  assert.equal(await tab.locator('#result').textContent(),'生成一份分章节的简明手册。');
  await tab.locator('#copy-result').click();
  assert.equal(await tab.evaluate(()=>navigator.clipboard.readText()),'生成一份分章节的简明手册。');
  assert.deepEqual(arkCalls,['models','analyze','generate']);
  assert.equal(catalogRequests.length,0,'Doubao Key must not be sent to OpenAI');
  await providerTab('API','火山').press('ArrowRight');
  assert.equal(await providerTab('API','DeepSeek').getAttribute('aria-selected'),'true');
  assert.equal(await tab.locator('#api-key').inputValue(),'');
  await providerTab('API','DeepSeek').press('Home');
  assert.equal(await input.inputValue(),'');
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  await providerTab('API','ChatGPT').press('End');
  assert.equal(await providerTab('API','示例服务').getAttribute('aria-selected'),'true');
  await providerTab('API','示例服务').press('Home');
  assert.equal(await providerTab('API','ChatGPT').getAttribute('aria-selected'),'true');
  assert.equal(await input.getAttribute('type'),'password');
  await input.fill('old-slow');
  await oldEntered;
  await input.fill('new-session-fixture');
  await tab.waitForFunction(()=>document.getElementById('model').options.length===4);
  releaseOld();
  assert.deepEqual(catalogRequests,['old-slow','new-session-fixture']);
  assert.equal(await apiStart.isDisabled(),true,'the user chooses a returned model before starting');
  assert.deepEqual(await model.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value)),['','chat-a','chat-b','ft:private-tuned']);
  await model.selectOption('ft:private-tuned');
  const session = () => tab.evaluate(async ()=>(await chrome.storage.session.get('remixOpenAI')).remixOpenAI);
  assert.deepEqual(await session(),{key:'new-session-fixture',model:'ft:private-tuned'});

  await refresh.click();
  await tab.waitForFunction(()=>!document.getElementById('model').disabled);
  assert.equal(await model.inputValue(),'ft:private-tuned');
  catalog = ['chat-a','chat-b'];
  await refresh.click();
  await tab.waitForFunction(()=>document.getElementById('model').options.length===3);
  assert.equal(await model.inputValue(),'');
  await model.selectOption('chat-b');
  await tab.setViewportSize({width:1280,height:720});
  await apiStart.click();
  await tab.locator('li[aria-current=step]').filter({hasText:'分析资源'}).waitFor();
  assert.equal(await tab.locator('#preview').evaluate(n=>n.classList.contains('scanning')),true);
  assert.ok(await tab.locator('#steps [aria-current=step]').evaluate(n=>n.getBoundingClientRect().bottom<=innerHeight));
  await tab.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await tab.locator('#preview').evaluate(n=>getComputedStyle(n,'::after').animationName),'none');
  releaseAnalysis();
  await tab.getByRole('alert').filter({hasText:'503'}).waitFor();
  assert.equal(await tab.locator('#steps [data-done]').count(),2);
  await tab.getByRole('button',{name:'继续生成提示词'}).click();
  await tab.locator('#result-panel').waitFor();
  assert.equal(await tab.locator('#result').textContent(),'以章节和目录组织一份原创手册。');
  assert.deepEqual(requests,[['analyze','chat-b'],['prompt','chat-b'],['prompt','chat-b']]);
  await model.selectOption('chat-a');
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  await apiStart.click();
  await tab.locator('#result-panel').waitFor();
  assert.deepEqual(requests.slice(-2),[['analyze','chat-a'],['prompt','chat-a']]);
  const previousRequests = requests.length;
  await providerTab('API','示例服务').click();
  const otherKey = tab.getByLabel('示例 API Key',{exact:true});
  await otherKey.waitFor();
  assert.equal(await otherKey.inputValue(),'');
  assert.equal(await apiStart.isDisabled(),true);
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  assert.equal(fixtureCalls.length,0,'selecting a new provider must not send a previous provider credential');
  await otherKey.fill('other-key');
  await model.selectOption('fixture-1');
  await apiStart.click();
  await tab.locator('#result-panel').waitFor();
  assert.equal(await tab.locator('#result').textContent(),'示例原创提示词 fixture-1');
  assert.deepEqual(fixtureCalls,[
    {path:'/catalog',auth:'other-key',fields:{}},
    {path:'/inspect',auth:'other-key',fields:{kind:'document',model:'fixture-1'}},
    {path:'/compose',auth:'other-key',fields:{model:'fixture-1',analysis:'示例观察'}}
  ]);
  assert.equal(requests.length,previousRequests);
  assert.equal(catalogRequests.includes('other-key'),false);
  assert.deepEqual(await session(),{key:'new-session-fixture',model:'chat-a'});

  await web.click();
  await providerTab('网页版','示例服务').click();
  await tab.getByRole('button',{name:'连接账号',exact:true}).waitFor();
  assert.equal(await providerTab('网页版','示例服务').locator('..').getAttribute('data-connected'),'false','each web provider needs its own authorization');
  assert.equal(await tab.locator('#result-panel').isVisible(),false);
  await tab.locator('#web-analyze').click();
  await tab.getByRole('button',{name:'开始分析',exact:true}).waitFor();
  await tab.locator('#web-analyze').click();
  await tab.getByRole('button',{name:'重新分析',exact:true}).waitFor();
  assert.equal(await tab.locator('#result').textContent(),'示例原创提示词 fixture-web');
  assert.equal(await tab.locator('#web-analysis-model').innerText(),'本次分析模型 · fixture-web（请求值）');
  assert.deepEqual(fixtureCalls.slice(-2),[
    {path:'/inspect',auth:'web-session',fields:{kind:'document'}},
    {path:'/compose',auth:'web-session',fields:{model:'fixture-web',analysis:'示例观察'}}
  ]);
  await providerTab('网页版','ChatGPT').click();
  await api.click();
  await tab.waitForFunction(()=>document.getElementById('model').value==='fixture-1');
  holdFixtureRefresh = true;
  await refresh.click();
  await fixtureRefresh;
  await providerTab('API','ChatGPT').click();
  await tab.waitForFunction(()=>document.getElementById('model').value==='chat-a');
  finishFixtureRefresh();
  await fixtureDelivered;
  await model.locator('option[value="chat-a"]').waitFor({state:'attached'});
  assert.equal(await model.locator('option[value="late-fixture-model"]').count(),0);
  assert.equal(await input.inputValue(),'new-session-fixture');
  await tab.setViewportSize({width:320,height:700});
  assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await tab.evaluate(async()=>JSON.stringify(await chrome.storage.local.get(null)).includes('new-session-fixture')),false);
  const callsBeforeOpen = catalogRequests.length;
  await openTask({filename:'manual.pdf'});
  assert.equal(catalogRequests.length,callsBeforeOpen);
  await api.click();
  await tab.waitForFunction(()=>document.getElementById('model').value==='chat-a');
  assert.equal(await input.inputValue(),'new-session-fixture');
  modelStatus=429;
  await refresh.click();
  await tab.locator('#models-status').filter({hasText:'429'}).waitFor();
  assert.equal(await model.isDisabled(),true);
  modelStatus=200;catalog=[];
  await refresh.click();
  await tab.locator('#models-status').filter({hasText:'没有返回可选模型'}).waitFor();
  assert.equal(await apiStart.isDisabled(),true);
  modelStatus=401;
  await input.fill('rejected-key');
  await tab.locator('#models-status').filter({hasText:'401'}).waitFor();
  assert.equal(await session(),undefined);
  await tab.getByRole('button',{name:'清除 Key'}).click();
  assert.equal(await input.inputValue(),'');
  assert.equal(await refresh.isDisabled(),true);
  await providerTab('API','示例服务').click();
  await tab.waitForFunction(()=>document.getElementById('model').value==='fixture-1');
  assert.equal(await otherKey.inputValue(),'other-key','clearing ChatGPT must preserve the other provider');

  // A profile moving from 1.5.1 already has settings at this key.
  await tab.evaluate(()=>chrome.storage.session.set({remixOpenAI:{key:'legacy-test-key',model:'chat-a'}}));
  modelStatus=200;catalog=['chat-a','chat-b'];
  await openTask({filename:'manual.pdf'});
  await api.click();
  await providerTab('API','ChatGPT').click();
  await tab.waitForFunction(()=>document.getElementById('model').value==='chat-a');
  assert.equal(await input.inputValue(),'legacy-test-key');
  assert.equal(fixtureCalls.some(call=>call.auth==='legacy-test-key'),false);

  const deepseekCalls = [];
  await context.route('https://api.deepseek.com/**',async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    assert.equal(req.headers().authorization,'Bearer deepseek-fixture');
    if (req.method() === 'GET') {
      assert.equal(path,'/models');
      deepseekCalls.push('models');
      return route.fulfill({json:{data:[
        {id:'deepseek-flash',input_modalities:['text','image'],output_modalities:['text']},
        {id:'text-only',input_modalities:['text'],output_modalities:['text']}
      ]}});
    }
    assert.equal(path,'/responses');
    const body = req.postDataJSON();
    assert.equal(body.model,'deepseek-flash');
    const parts = Array.isArray(body.input) && body.input[0].content;
    const frame = Array.isArray(parts) && parts.find(part=>part.type==='input_image');
    if (frame) {
      assert.match(frame.image_url,/^data:image\/jpeg;base64,\/9j/);
    } else {
      assert.equal(body.input,'两个不同颜色的镜头。');
      assert.equal(body.text.format.type,'json_object');
    }
    deepseekCalls.push(frame ? 'analyze' : 'generate');
    const text=frame ? '两个不同颜色的镜头。' : JSON.stringify({prompt:'以两个固定镜头呈现冷暖色转换。'});
    return route.fulfill({json:{status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]}});
  });
  await providerTab('API','DeepSeek').click();
  const deepseekKey=tab.getByLabel('DeepSeek API Key',{exact:true});
  await deepseekKey.fill('deepseek-fixture');
  await model.selectOption('deepseek-flash');
  assert.equal(await model.locator('option[value="text-only"]').count(),0);
  await refresh.click();
  await tab.waitForFunction(()=>!document.getElementById('model').disabled && document.getElementById('model').value==='deepseek-flash');
  await tab.locator('#local-file').setInputFiles(fixture);
  await tab.getByText('素材已就绪。').waitFor();
  assert.equal(await apiStart.isDisabled(),true,'DeepSeek cannot receive the original PDF');
  assert.equal(await tab.locator('#api-scope').isVisible(),true);
  const clip=join(dir,'两色分镜.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-y','-f','lavfi','-i','color=teal:s=160x100:r=10:d=1',
    '-f','lavfi','-i','color=orange:s=160x100:r=10:d=1','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-c:v','libx264','-pix_fmt','yuv420p',clip]);
  await tab.locator('#local-file').setInputFiles(clip);
  await tab.getByText('素材已就绪。').waitFor();
  await apiStart.click();
  await tab.locator('#result-panel').waitFor();
  await tab.locator('#copy-result').click();
  assert.equal(await tab.evaluate(()=>navigator.clipboard.readText()),'以两个固定镜头呈现冷暖色转换。');
  assert.deepEqual(deepseekCalls,['models','models','analyze','generate']);
  assert.deepEqual(await session(),{key:'legacy-test-key',model:'chat-a'});
  assert.equal(catalogRequests.includes('deepseek-fixture'),false);

  let releaseRead;
  const heldRead = new Promise(resolve=>{releaseRead=resolve;});
  await context.route('https://cdn.syndication.twimg.com/delayed.jpg',async route=>{await heldRead; await route.abort();});
  await openTask({item:{kind:'image',format:'jpg',url:'https://cdn.syndication.twimg.com/delayed.jpg'}});
  await tab.getByRole('button',{name:'停止',exact:true}).click();
  await tab.getByText('素材准备已停止。').waitFor();
  assert.equal(await tab.locator('#steps [data-done]').count(),0);
  assert.equal(await tab.locator('#web-analyze').isDisabled(),true);
  releaseRead();
  await tab.reload();
  await tab.getByText('此分析任务已打开或过期。请从所选资源重新进入「做同款」。').waitFor();
  assert.deepEqual(errors,[]);
  console.log('Real Chrome workspace verified provider selection in both modes, isolated credentials and results, legacy settings, model loading, retry and clipboard.');
} finally {
  if (context) await context.close();
  await rm(dir,{recursive:true,force:true});
}
