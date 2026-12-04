import assert from 'node:assert/strict';
import test from 'node:test';
import {publishSession} from '../native/publish-session.mjs';

const assets=new Map([
  ['a',{kind:'image',path:'/staged/first.png'}],['b',{kind:'image',path:'/staged/second.jpg'}],
  ['cover',{kind:'image',path:'/staged/cover.webp'}],['movie',{kind:'video',path:'/staged/movie.mp4'}]
]);
const material={get(id){if(!assets.has(id)) throw Error('素材已失效');return assets.get(id);}};
const photo={title:'标题',description:'说明',materialIds:['b','a'],coverId:'cover'};

function workbench(t,overrides={},sourceAssets=material) {
  const contexts=[],preparations=[],submissions=[];
  const provider={
    signedIn:async()=>true,
    prepare:async(page,data)=>{preparations.push([page.channel,data]);return {ready:true};},
    submit:async page=>{submissions.push(page.channel);return {success:true};},
    ...overrides
  };
  async function launch(channel,headless) {
    const browser={channel,headless,closed:false,closeCalls:0};
    const page={channel,isClosed:()=>browser.closed,url:()=>'https://creator.douyin.com/creator-micro/home'};
    contexts.push(browser);
    return {page,context:{close:async()=>{browser.closed=true;browser.closeCalls++;}}};
  }
  const session=publishSession(sourceAssets,{launch,adapterFor:async()=>provider});
  t.after(()=>session.dispose());
  const run=(action,channel='douyin',data={})=>session.run({action,channel,...data});
  return {contexts,preparations,submissions,provider,run,session};
}

test('准备保持图集顺序与独立封面，两个并发提交最多执行一次',async t=>{
  const w=workbench(t);
  assert.deepEqual(await w.run('prepare','douyin',photo),{status:'ready'});
  assert.deepEqual(w.preparations,[['douyin',{kind:'image',files:['/staged/second.jpg','/staged/first.png'],
    title:'标题',description:'说明',coverPath:'/staged/cover.webp'}]]);
  assert.deepEqual(w.submissions,[]);
  assert.equal((await w.run('status')).status,'ready');
  assert.equal(w.contexts.length,1);
  await Promise.all([w.run('submit'),w.run('submit')]);
  assert.deepEqual(w.submissions,['douyin']);
  assert.equal(w.contexts[0].closed,true);
  for(const action of ['submit','prepare','status']) assert.equal((await w.run(action,'douyin',photo)).status,'published');
  assert.deepEqual(w.submissions,['douyin']);
  assert.equal((await w.run('prepare','kuaishou',{...photo,materialIds:['movie'],coverId:null})).status,'ready');
  assert.deepEqual(w.preparations.at(-1)[1].files,['/staged/movie.mp4']);
  assert.equal(w.preparations.at(-1)[1].coverPath,null);
});

test('平台确认不明会关闭发布页，同一工作台不重复提交或重新上传',async t=>{
  for(const mode of ['timeout','no-receipt']) {
    const w=workbench(t);
    let attempts=0;
    w.provider.submit=async()=>{attempts++;if(mode==='timeout')throw Error('回执连接中断');return {success:false};};
    await w.run('prepare','douyin',photo);
    assert.equal((await w.run('submit')).status,'unknown');
    assert.equal(w.contexts[0].closed,true);
    for(const action of ['cancel','status','prepare','submit']) assert.equal((await w.run(action,'douyin',photo)).status,'unknown');
    assert.equal(attempts,1);
    assert.equal(w.preparations.length,1);
  }
});

test('提交前核对未通过时作品没有发出，同一工作台可重新准备后发布',async t=>{
  const w=workbench(t);
  let attempts=0;
  w.provider.submit=async()=>{attempts++;throw Object.assign(Error('请检查抖音编辑页的标题、描述和素材状态。\n调用栈'),{submitted:false});};
  await w.run('prepare','douyin',photo);
  assert.deepEqual(await w.run('submit'),{status:'not_submitted',message:'请检查抖音编辑页的标题、描述和素材状态。'});
  assert.equal(w.contexts[0].closed,true);
  await assert.rejects(w.run('submit'),/失效/);
  assert.equal((await w.run('prepare','douyin',photo)).status,'ready');
  w.provider.submit=async()=>{attempts++;return {success:true};};
  assert.equal((await w.run('submit')).status,'published');
  assert.equal(attempts,2);
  assert.equal(w.preparations.length,2);
});

test('切换平台、取消和关闭工作台释放各自的页面，失效草稿不能发布',async t=>{
  const w=workbench(t);
  await w.run('prepare','douyin',photo);
  await w.run('prepare','kuaishou',photo);
  assert.deepEqual(w.contexts.map(s=>[s.channel,s.closed]),[['douyin',true],['kuaishou',false]]);
  await assert.rejects(w.run('submit','douyin'),/失效/);
  assert.equal((await w.run('cancel','douyin')).status,'cancelled');
  assert.equal(w.contexts[1].closed,false);
  assert.equal((await w.run('cancel','kuaishou')).status,'cancelled');
  assert.equal(w.contexts[1].closed,true);
  await assert.rejects(w.run('submit','kuaishou'),/失效/);
  await w.run('prepare','douyin',photo);
  await w.session.dispose();
  assert.deepEqual(w.contexts.map(x=>x.closeCalls),[1,1,1]);
  await assert.rejects(w.run('prepare','douyin',photo),/关闭/);
  assert.deepEqual(w.submissions,[]);
});

test('无效素材不打开浏览器；需登录、准备失败或缺少就绪信号都不允许提交',async t=>{
  const w=workbench(t);
  for(const bad of [{materialIds:[]},{materialIds:['a','a']},{materialIds:['a','movie']},
    {materialIds:['expired']},{coverId:'movie'},{title:'   '}]) {
    await assert.rejects(w.run('prepare','douyin',{...photo,...bad}));
  }
  assert.equal(w.contexts.length,0);
  w.provider.signedIn=async()=>false;
  assert.equal((await w.run('prepare','douyin',photo)).status,'login_required');
  assert.equal(w.preparations.length,0);
  assert.equal(w.contexts[0].closed,true);
  assert.equal((await w.run('login')).status,'login_pending');
  assert.equal(w.contexts[1].headless,false);
  assert.equal((await w.run('status')).status,'login_pending');
  w.provider.signedIn=async()=>true;
  assert.equal((await w.run('status')).status,'connected');
  assert.equal(w.contexts[1].closed,true);
  for(const answer of [null,Error('上传失败')]) {
    w.provider.prepare=async()=>{if(answer instanceof Error)throw answer;return answer;};
    await assert.rejects(w.run('prepare','douyin',photo),/未确认|上传失败/);
    assert.equal(w.contexts.at(-1).closed,true);
    await assert.rejects(w.run('submit'),/失效/);
  }
  assert.deepEqual(w.submissions,[]);
});

test('登录窗口无法检查状态时释放专用浏览器锁，下次可重新登录',async t=>{
  const w=workbench(t,{signedIn:async()=>{throw Error('页面已关闭');}});
  await assert.rejects(w.run('login'),/关闭/);
  assert.deepEqual(w.contexts.map(c=>[c.headless,c.closeCalls]),[[false,1]]);
  w.provider.signedIn=async()=>true;
  assert.equal((await w.run('login')).status,'connected');
  assert.deepEqual(w.contexts.map(c=>c.closeCalls),[1,1]);
});

test('真实渠道执行各自图集数量上限与单视频规则',async t=>{
  const w=workbench(t,{},{
    get:id=>({kind:id.startsWith('video')?'video':'image',path:'/staged/'+id})
  });
  const images=Array.from({length:35},(_,i)=>'photo'+i+'.png');
  for(const [channel,ids] of [['douyin',[...images,'extra.png']],['kuaishou',images.slice(0,32)],['douyin',['video1.mp4','video2.mp4']]]) {
    await assert.rejects(w.run('prepare',channel,{...photo,materialIds:ids}));
  }
  assert.equal(w.preparations.length,0);
  for(const [channel,ids] of [['douyin',images],['kuaishou',images.slice(0,31)]]) {
    assert.equal((await w.run('prepare',channel,{...photo,materialIds:ids})).status,'ready');
    assert.deepEqual(w.preparations.at(-1)[1].files,ids.map(id=>'/staged/'+id));
  }
});

test('工作台在浏览器启动途中关闭时回收迟到的上下文',async()=>{
  const launched=Promise.withResolvers(), release=Promise.withResolvers();
  let closed=0, prepared=0;
  const session=publishSession(material,{
    launch:async()=>{launched.resolve();await release.promise;return {context:{close:async()=>{closed++;}},page:{}};},
    adapterFor:async()=>({signedIn:async()=>true,prepare:async()=>{prepared++;return {ready:true};}})
  });
  const pending=session.run({action:'prepare',channel:'douyin',...photo});
  await launched.promise;
  await session.dispose();
  release.resolve();
  await assert.rejects(pending,/关闭/);
  assert.equal(closed,1);
  assert.equal(prepared,0);
});
