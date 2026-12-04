import {openCreator,creatorHomes} from './publish-browser.mjs';

async function provider(key) {
  if (key==='douyin') return (await import('./publish-douyin.mjs')).douyin;
  if (key==='kuaishou') return (await import('./publish-kuaishou.mjs')).kuaishou;
  throw Error('请选择有效的发布平台。');
}

export function publishSession(assets,{launch=openCreator,adapterFor=provider}={}) {
  let browser=null,disposed=false;
  const outcomes=new Map();
  async function close() {
    const previous=browser;browser=null;
    await previous?.context.close().catch(()=>{});
  }
  async function open(channel,headless) {
    if (disposed) throw Error('发布工作台已关闭。');
    if (browser?.channel===channel && browser.headless===headless && !browser.page.isClosed()) return browser.page;
    await close();
    const opened=await launch(channel,headless);
    if(disposed){await opened.context.close();throw Error('发布工作台已关闭。')}
    browser={...opened,channel,headless};
    return opened.page;
  }
  function draft(m) {
    if (typeof m.title!=='string'||typeof m.description!=='string'||!m.title.trim()||m.title.length>512||m.description.length>20000) throw Error('请填写有效的标题和描述。');
    const ids=m.materialIds;
    if (!Array.isArray(ids)||!ids.length||ids.length>35||new Set(ids).size!==ids.length) throw Error('请检查素材数量及重复项。');
    const media=ids.map(id=>assets.get(id)),kind=media[0].kind;
    if (media.some(a=>a.kind!==kind)||(kind==='video'&&media.length!==1)||(m.channel==='kuaishou'&&media.length>31)) throw Error('每次可发布一条视频或同一组图片。');
    const cover=m.coverId==null?null:assets.get(m.coverId);
    if (cover&&cover.kind!=='image') throw Error('封面必须是图片。');
    return {kind,files:media.map(a=>a.path),title:m.title,description:m.description,coverPath:cover?.path||null};
  }
  async function run(m) {
    if (!Object.hasOwn(creatorHomes,m.channel)) throw Error('请选择有效的发布平台。');
    const channel=m.channel, adapter=await adapterFor(channel);
    const phase=outcomes.get(channel);
    if (phase==='published'||phase==='unknown') return {status:phase};
    if(m.action==='cancel'){
      if (browser?.channel===channel) await close();
      outcomes.delete(channel);return {status:'cancelled'};
    }
    if(m.action==='status'){
      if(phase==='ready'&&browser?.channel===channel&&!browser.page.isClosed()) return {status:'ready'};
      if(browser?.channel===channel&&!browser.headless&&!browser.page.isClosed()){
        if(channel==='kuaishou' && new URL(browser.page.url()).hostname==='www.kuaishou.com'){
          if(await browser.page.getByRole('button',{name:/^立即\s*登录$/}).first().isVisible() ||
              await browser.page.getByText('手机号登录',{exact:true}).first().isVisible()) return {status:'login_pending'};
          await browser.page.goto(creatorHomes[channel],{waitUntil:'domcontentloaded'});
        }
        if(!await adapter.signedIn(browser.page)) return {status:'login_pending'};
        await close();return {status:'connected'};
      }
      const page=await open(channel,true);
      try{return {status:await adapter.signedIn(page)?'connected':'login_required'}}
      finally {await close()}
    }
    if(m.action==='login'){
      outcomes.delete(channel);
      const page=await open(channel,false);
      try {
        if(await adapter.signedIn(page)){await close();return {status:'connected'};}
        return {status:'login_pending'};
      } catch(error) {await close();throw error}
    }
    if(m.action==='prepare'){
      const data=draft(m);
      outcomes.delete(channel);
      await close();
      const page=await open(channel,true);
      try{
        if(!await adapter.signedIn(page)){await close();return {status:'login_required'};}
        const result=await adapter.prepare(page,data);
        if(result?.ready!==true) throw Error('平台未确认当前作品已准备好。');
        outcomes.set(channel,'ready');return {status:'ready'};
      }catch(error){await close();throw error}
    }
    if(m.action==='submit'){
      if(phase!=='ready'||browser?.channel!==channel||browser.page.isClosed()) throw Error('当前草稿已失效，请重新准备。');
      outcomes.set(channel,'unknown');
      try{
        const result=await adapter.submit(browser.page);
        if(result?.success===true) outcomes.set(channel,'published');
        return {status:outcomes.get(channel)};
      }catch(error){
        // A check that failed before the click leaves nothing on the platform to verify.
        if(error?.submitted===false){
          outcomes.delete(channel);
          return {status:'not_submitted',message:String(error.message||'提交前核对未通过。').split('\n')[0].slice(0,280)};
        }
        return {status:'unknown'};
      }
      finally {await close()}
    }
    throw Error('未知发布操作。');
  }
  return {run,dispose:async()=>{disposed=true;await close()}};
}
