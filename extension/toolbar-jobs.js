import {assetKey,savedDownloads,sourceReference} from './history.js';
import {normalizedItem} from './shared.js';
import {readSettings,saveOptions} from './settings.js';

export const jobStore = privateMode => 'toolbarDownloads-' + (privateMode ? 'private' : 'regular');
export const inProgress = job => ['queued','reading','saving'].includes(job?.phase);

// Only progress and hashed resource identities survive closing the popup. The offscreen
// document owns the queue and signed source URLs for the lifetime of each download.
export function updateJobs(privateMode,updates,expected) {
  const store = jobStore(privateMode);
  return navigator.locks.request(store,async()=>{
    const states = (await chrome.storage.session.get(store))[store] || {};
    for (const [key,value] of Object.entries(updates)) {
      if(expected && (states[key]?.updated!==expected[key]?.updated || states[key]?.phase!==expected[key]?.phase))continue;
      if (value) states[key]={...value,updated:Date.now()};
      else delete states[key];
    }
    const finished=Object.keys(states).filter(k=>!inProgress(states[k])).sort((a,b)=>states[b].updated-states[a].updated);
    for(const key of finished.slice(240)) delete states[key];
    await chrome.storage.session.set({[store]:states});
    return states;
  });
}

export async function forgetFinished(privateMode) {
  const store=jobStore(privateMode);
  const states=(await chrome.storage.session.get(store))[store]||{};
  const done=Object.keys(states).filter(key=>!inProgress(states[key]));
  if(done.length) await updateJobs(privateMode,Object.fromEntries(done.map(key=>[key,null])),states);
}

export async function inspectJobs(privateMode,keys) {
  const store=jobStore(privateMode);
  const states=(await chrome.storage.session.get(store))[store] || {};
  const found={},invalid={};
  const selected=keys.filter(k=>states[k]);
  let live;
  if(selected.some(k=>inProgress(states[k]))){
    const contexts=await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[chrome.runtime.getURL('offscreen.html')]});
    const reply=contexts.length ? await chrome.runtime.sendMessage({type:'toolbar-live',privateMode}) : null;
    live=new Set(reply?.keys || []);
  }
  await Promise.all(selected.map(async key=>{
    const state=states[key];
    if(inProgress(state) && !live.has(key)) {
      invalid[key]={phase:'failed',error:'上次下载已中断，可以重新下载。'};
    }else if(state.phase==='done'){
      const [file]=await chrome.downloads.search({id:state.downloadId});
      if(!file?.exists || file.state!=='complete')invalid[key]=null;
      else found[key]=state;
    }else found[key]=state;
  }));
  if(Object.keys(invalid).length){
    const current=await updateJobs(privateMode,invalid,states);
    for(const k of Object.keys(invalid))if(current[k])found[k]=current[k];
  }
  return found;
}

export async function buildJobs(message,privateMode) {
  if(!Array.isArray(message.items)||!message.items.length||message.items.length>160)throw Error('本次下载的资源数量无效。');
  const title=String(message.title||'网页资源').slice(0,200);
  const variant=message.original===true ? 'original' : 'default';
  const sourceURL=sourceReference(message.sourceURL).sourceURL;
  const options=saveOptions(await readSettings(),sourceURL||message.items[0]?.url);
  const unique=new Map();
  for(const raw of message.items){
    const item=normalizedItem(raw),key=await assetKey(item);
    if(variant==='original' && item.kind!=='image')throw Error('该资源没有图片原件。');
    if(!unique.has(key))unique.set(key,{item,key,title,sourceURL,privateMode,variant,options,
      historyKey:variant==='default'?key:await assetKey(item,variant)});
  }
  if(message.force!==true){
    const keys=[...unique.keys()];
    const saved=await savedDownloads(keys,privateMode);
    const known=await inspectJobs(privateMode,keys);
    for(const k of keys)if(saved.has(k)||known[k]?.phase==='done'||inProgress(known[k]))unique.delete(k);
  }
  return [...unique.values()];
}
