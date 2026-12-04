import {publishKind} from './publish-kinds.js';
import {recordStore} from './history.js';
export {publishKind};
const host='com.shizhen.publisher';
let port, sequence=0;
const pending=new Map();

function native(action, fields={}) {
  if (!port) {
    port=chrome.runtime.connectNative(host);
    port.onMessage.addListener(reply=>{
      const waiter=pending.get(reply?.seq);
      if (!waiter) return;
      pending.delete(reply.seq);
      if(reply.ok) waiter.resolve(reply.result); else waiter.reject(Error(reply.error||'本机连接器未完成操作。'));
    });
    port.onDisconnect.addListener(()=>{
      const reason=chrome.runtime.lastError?.message || '';
      const msg=/not found|forbidden/i.test(reason)?'未找到本机发布连接器。请在拾帧源码目录运行 node scripts/install-native.mjs，并核对扩展 ID。':'本机连接器已断开，未确认的发布请到官方作品管理中核对。';
      port=null;
      for(const waiter of pending.values()) waiter.reject(Error(msg));
      pending.clear();
    });
  }
  const seq=++sequence;
  return new Promise((resolve,reject)=>{
    pending.set(seq,{resolve,reject});
    try {port.postMessage({...fields,action,seq})}
    catch(e){pending.delete(seq);reject(e)}
  });
}

async function recentFile(id) {
  const records=(await chrome.storage.local.get(recordStore))[recordStore];
  if(!Number.isSafeInteger(id)||id<0||!Array.isArray(records)||!records.some(r=>r.downloadId===id)) throw Error('该条保存记录已移除，请选择本地素材。');
  const [file]=await chrome.downloads.search({id});
  if(!file?.exists||file.incognito||file.state!=='complete'||(file.byExtensionId&&file.byExtensionId!==chrome.runtime.id)||!publishKind(file.filename)) throw Error('原文件不可用，请选择本地图片或视频。');
  return file;
}
export async function openPublisher(downloadId,windowId) {
  if(chrome.extension?.inIncognitoContext) throw Error('无痕窗口无法打开保存记录。');
  await recentFile(downloadId);
  const key='publish-'+crypto.randomUUID();
  await chrome.storage.session.set({[key]:{downloadId,outcomes:{}}});
  try{return await chrome.tabs.create({url:chrome.runtime.getURL('publish.html#'+key),...(Number.isInteger(windowId)&&{windowId})})}
  catch(e){await chrome.storage.session.remove(key);throw e}
}
function jobKey(){
  const key=location.hash.slice(1);
  if(!/^publish-[a-f\d-]{36}$/.test(key)) throw Error('请从「最近保存」打开一个发布工作台。');
  return key;
}
async function job(){
  const key=jobKey(), value=(await chrome.storage.session.get(key))[key];
  if(!value)throw Error('发布工作台已过期，请从「最近保存」重新打开。');
  return value;
}
export async function loadPublisher() {
  const entry=await job();
  try {
    const file=await recentFile(entry.downloadId);
    return {asset:await native('saved',{path:file.filename})};
  }catch(e){return {asset:null,warning:e.message}}
}
export async function pickAssets(files) {
  const list=Array.from(files);
  if(!list.length||list.length>35||list.some(f=>!publishKind(f.name))) throw Error('请选择支持的图片或视频文件。');
  const added=[],ids=[];
  try {
    for (const file of list){
      const a=await native('begin',{name:file.name,size:file.size});ids.push(a.id);
      for(let start=0;start<file.size;start+=512*1024){
        const data=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(reader.error);
          reader.readAsDataURL(file.slice(start,start+512*1024));
        });
        await native('append',{id:a.id,offset:start,data});
      }
      added.push({...await native('finish',{id:a.id}),url:URL.createObjectURL(file)});
    }
    return added;
  }catch(e){
    for(const id of ids) await native('discard',{id}).catch(()=>{});
    for(const a of added)URL.revokeObjectURL(a.url);
    throw e;
  }
}
export async function releaseAsset(id) {
  if (typeof id==='string') await native('discard',{id});
}
const previewTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',
  mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm'};
// Windows has no built-in thumbnail tool for the connector, so read the staged copy for a preview.
export async function readAssetPreview(asset) {
  const type=previewTypes[String(asset?.name||'').split('.').pop().toLowerCase()];
  if(typeof asset?.id!=='string'||!type) return null;
  const limit=(asset.kind==='video'?200:32)*1024**2, parts=[];
  for(let offset=0,size=1;offset<size;){
    const chunk=await native('asset-read',{id:asset.id,offset});
    if(chunk?.offset!==offset||!Number.isSafeInteger(chunk.size)||chunk.size<1||typeof chunk.data!=='string') throw Error('素材预览读取不完整。');
    if(chunk.size>limit) return null;
    size=chunk.size;
    const bytes=Uint8Array.fromBase64 ? Uint8Array.fromBase64(chunk.data) : Uint8Array.from(atob(chunk.data),c=>c.charCodeAt(0));
    if(!bytes.length) throw Error('素材预览读取不完整。');
    parts.push(bytes);offset+=bytes.length;
  }
  return URL.createObjectURL(new Blob(parts,{type}));
}
export async function publisherRequest(action,fields) {
  if(!['status','login','prepare','submit','cancel'].includes(action)||!['douyin','kuaishou'].includes(fields?.channel)) throw Error('发布请求无效。');
  const channel=fields.channel,key=jobKey();
  // Persist intent before clicking. Reloads, duplicate tabs and lost replies must not repeat a real post.
  return navigator.locks.request(key,async()=>{
    const j=await job(), outcome=j.outcomes[channel];
    if(outcome) return {status:outcome};
    if(action!=='submit')return native(action,fields);
    j.outcomes[channel]='unknown';await chrome.storage.session.set({[key]:j});
    const result=await native(action,fields);
    if(result?.status==='published'){
      j.outcomes[channel]='published';
      await chrome.storage.session.set({[key]:j});
    } else if(result?.status==='not_submitted'){
      // The connector stopped before clicking publish, so preparing again cannot post twice.
      delete j.outcomes[channel];
      await chrome.storage.session.set({[key]:j});
    }
    return result;
  });
}
