import {mediaNetwork} from './network.js';
import {exportMedia} from './resource.js';
import {resourceFilename} from './shared.js';
import {sweepTemp,tempScope} from './temp-store.js';
import {makeThumbnail} from './thumbnail.js';

// One queue serves the toolbar and the on-page buttons. A file is fetched once even when both
// ask for it, and memory stays bounded when many buttons are clicked in a row.
const MAX_RUNNING=2, MAX_VIDEOS=1, FINISHED_TTL=60_000;
const waiting=[], jobs=new Map(), running=new Set(), finished=new Map();
const workerURL=chrome.runtime.getURL('inline-worker.js');
const identity=job=>(job.privateMode?'private:':'regular:')+job.key;
const sameRecipient=(a,b)=>a?.tabId===b?.tabId && a?.documentId===b?.documentId && a?.requestId===b?.requestId;
const idle=()=>!jobs.size;
function checkIdle(){
  if(idle()) void chrome.runtime.sendMessage({type:'inline-idle'}).catch(()=>{});
}
async function callWorker(message) {
  const result=await chrome.runtime.sendMessage(message);
  if(!result?.ok) throw Error(result?.error||'后台下载服务已断开，请重试。');
  return result;
}

// A page keeps asking whether its request is alive. Answer for a while after the result was sent.
function remember(recipient){
  const now=Date.now();
  for(const [id,at] of finished) if(now-at>FINISHED_TTL) finished.delete(id);
  finished.set(recipient.requestId,now);
}

// A document that closed mid-job leaves its temp files behind. Clear the ones that are clearly abandoned.
void sweepTemp();

async function download(job, signal, onProgress, onSave) {
  const net=mediaNetwork(job.item,signal);
  // Large files spill to temp files. They must outlive Chrome's read of the blob URL and the thumbnail.
  const scope=tempScope();
  try {
    const result=await exportMedia(job.item,{signal,fetchMedia:net.fetchMedia,onProgress,imageFormat:job.options?.imageFormat,scope});
    const output=job.variant==='original' ? result.original || result : result;
    signal.throwIfAborted();
    if(onSave)await onSave();
    signal.throwIfAborted();
    const url=URL.createObjectURL(output.blob);
    let id;
    try {
      ({id}=await callWorker({type:'inline-save',url,name:resourceFilename(job.title,job.item,output.ext,job.options?.naming)}));
      for(;;){
        signal.throwIfAborted();
        if((await callWorker({type:'inline-state',id})).complete)break;
        await new Promise(resolve=>setTimeout(resolve,450));
      }
      const thumbnail=job.privateMode ? undefined : await makeThumbnail(output.blob,job.item.kind,signal);
      return {id,original:!!result.original,thumbnail};
    }catch(error){
      if(signal.aborted && Number.isInteger(id)) {
        const saved=await callWorker({type:'cancel-file',id});
        if(saved.complete)return {id,original:!!result.original};
      }
      throw error;
    }finally{URL.revokeObjectURL(url)}
  }catch(error){
    if(net.missingOrigin)error.permissionOrigin=net.missingOrigin;
    throw error;
  }finally{await scope.dispose()}
}

function report(job,state){
  job.writes=job.writes.then(()=>callWorker({type:'toolbar-state',privateMode:job.privateMode,updates:{[job.key]:state}}));
  return job.writes;
}

async function notify(job,result,downloadId){
  // Requests that arrive from now on start a new job instead of waiting on this one.
  job.done=true;
  const recipients=job.recipients.splice(0);
  for(const recipient of recipients) remember(recipient);
  await Promise.all(recipients.map(recipient=>callWorker({type:'inline-finished',recipient,result,downloadId,
    key:job.historyKey,sourceURL:job.sourceURL,recorded:true}).catch(()=>{})));
}

async function runJob(job){
  const {controller}=job;
  let lastTime=0, lastPercent=-1;
  try{
    controller.signal.throwIfAborted();
    await report(job,{phase:'reading'});
    const {id,original,thumbnail}=await download(job,controller.signal,fraction=>{
      if(!Number.isFinite(fraction))return;
      const percent=Math.min(99,Math.max(0,Math.floor(fraction*100)));
      if(percent<=lastPercent || Date.now()-lastTime<220)return;
      lastTime=Date.now();lastPercent=percent;
      void report(job,{phase:'reading',percent}).catch(()=>{});
    },()=>report(job,{phase:'saving'}));
    let historyError=false;
    try {
      ({historyError}=await callWorker({type:'toolbar-saved',key:job.key,historyKey:job.historyKey,sourceURL:job.sourceURL,
        privateMode:job.privateMode,downloadId:id,original,variant:job.variant,title:job.title,kind:job.item.kind,thumbnail}));
    } catch { historyError=true; }
    await notify(job,historyError ? {ok:true,historyError:true} : {ok:true},id);
  }catch(error){
    await job.writes.catch(()=>{});
    const cancelled=controller.signal.aborted;
    const message=cancelled ? '下载已取消。' : error.message || '后台下载未完成。';
    await callWorker({type:'toolbar-state',privateMode:job.privateMode,updates:{[job.key]:{
      variant:job.variant,phase:cancelled?'cancelled':'failed',error:message,
      ...(!cancelled && error.permissionOrigin && {permissionOrigin:error.permissionOrigin})}}}).catch(()=>{});
    const result={ok:false,error:cancelled ? '已取消保存。' : message};
    if(!cancelled && error.permissionOrigin===new URL(job.item.url).origin) result.permissionOrigin=error.permissionOrigin;
    await notify(job,result);
  }
}

function pump(){
  for(let i=0;i<waiting.length && running.size<MAX_RUNNING;){
    const job=waiting[i];
    // Each video can hold a full input and output in memory, so videos convert one at a time.
    if(job.item.kind==='video' && [...running].filter(j=>j.item.kind==='video').length>=MAX_VIDEOS){i++;continue;}
    waiting.splice(i,1);running.add(job);
    void runJob(job).catch(error=>console.error('拾帧未能更新下载状态',error.message)).finally(()=>{
      running.delete(job);
      if(jobs.get(identity(job))===job) jobs.delete(identity(job));
      pump();checkIdle();
    });
  }
}

function createJob(fields,extra){
  return {...fields,controller:new AbortController(),recipients:[],toolbar:false,writes:Promise.resolve(),...extra};
}

async function queue(created){
  for(const job of created) jobs.set(identity(job),job);
  try{
    await callWorker({type:'toolbar-state',privateMode:created[0].privateMode,
      updates:Object.fromEntries(created.map(job=>[job.key,{phase:'queued'}]))});
  }catch(error){for(const job of created)jobs.delete(identity(job));checkIdle();throw error}
  waiting.push(...created);pump();
}

async function enqueueToolbar(items){
  const created=[];
  for(const item of items){
    const existing=jobs.get(identity(item));
    // A page button may already be saving this file. Its progress shows in the toolbar too.
    if(existing && !existing.done){existing.toolbar=true;continue;}
    created.push(createJob(item,{toolbar:true}));
  }
  if(created.length) await queue(created);
  return {ok:true,count:created.length};
}

async function enqueueInline(message){
  const {recipient}=message;
  const fields={item:message.item,title:message.title,sourceURL:message.sourceURL,privateMode:recipient.privateMode,
    key:message.jobKey,historyKey:message.key,variant:'default',options:message.options};
  if(typeof fields.key!=='string' || !fields.key) throw Error('后台下载任务无效。');
  const existing=jobs.get(identity(fields));
  if(existing && !existing.done){
    if(existing.variant!=='default') throw Error('这个文件正在保存原格式，完成后可再下载。');
    existing.recipients.push(recipient);
    return {ok:true};
  }
  await queue([createJob(fields,{recipients:[recipient]})]);
  return {ok:true};
}

// A queued job ends here. A running job ends in runJob once its transfer observes the abort.
async function cancel(job){
  job.controller.abort();
  const index=waiting.indexOf(job);
  if(index<0) return;
  waiting.splice(index,1);jobs.delete(identity(job));
  try{
    await callWorker({type:'toolbar-state',privateMode:job.privateMode,updates:{[job.key]:{phase:'cancelled',error:'下载已取消。'}}});
    await notify(job,{ok:false,error:'已取消保存。'});
  }finally{checkIdle()}
}

function stopInline(recipient){
  for(const job of jobs.values()){
    const index=job.recipients.findIndex(r=>sameRecipient(r,recipient));
    if(index<0) continue;
    job.recipients.splice(index,1);
    remember(recipient);
    // The toolbar or another page may still want this file.
    if(!job.recipients.length && !job.toolbar) void cancel(job).catch(()=>{});
    return {ok:true,cancelled:true};
  }
  return {ok:true,cancelled:false};
}

function alive(recipient){
  for(const job of jobs.values()) if(job.recipients.some(r=>sameRecipient(r,recipient))) return true;
  const at=finished.get(recipient?.requestId);
  return Number.isFinite(at) && Date.now()-at<=FINISHED_TTL;
}

chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(sender.id!==chrome.runtime.id || sender.tab || (sender.url&&sender.url!==workerURL))return;
  if(message?.type==='inline-check-idle')respond({idle:idle()});
  if(message?.type==='inline-start'){
    enqueueInline(message).then(respond,e=>respond({ok:false,error:e.message}));return true;
  }
  if(message?.type==='inline-stop')respond(stopInline(message.recipient));
  if(message?.type==='inline-alive')respond({ok:true,alive:alive(message.recipient)});
  if(message?.type==='toolbar-enqueue'){
    enqueueToolbar(message.items).then(respond,e=>respond({ok:false,error:e.message}));return true;
  }
  if(message?.type==='toolbar-live')respond({keys:[...jobs.values()].filter(j=>j.privateMode===message.privateMode).map(j=>j.key)});
  if(message?.type==='toolbar-stop'){
    const job=jobs.get(identity(message));
    if(!job){respond({ok:true});return;}
    cancel(job).then(()=>respond({ok:true}),e=>respond({ok:false,error:e.message}));
    return true;
  }
});
