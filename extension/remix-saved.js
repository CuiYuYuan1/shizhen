import {recentDownloadFile} from './history.js';
import {savedRemixType} from './remix-file-type.js';

export async function readSavedRemix(downloadId,signal) {
  signal.throwIfAborted();
  const entry=await recentDownloadFile(downloadId);
  if (typeof entry.filename!=='string' || !entry.filename) throw Error('保存文件的路径已失效，请选择本地文件。');
  const name=entry.filename.split(/[\\/]/).pop(),{mime,limitMiB}=savedRemixType(name);
  const limit=limitMiB*1024**2;
  if (entry.fileSize>limit) throw Error('此类参考素材不超过 '+limitMiB+' MiB，请另选较小文件。');
  signal.throwIfAborted();
  const port=chrome.runtime.connectNative('com.shizhen.publisher');
  let pending, disconnected, seq=0;
  const fail=message=>pending?.reject(Error(message));
  port.onMessage.addListener(reply=>{
    if (!pending || reply?.seq!==pending.seq) return;
    if (reply.ok) pending.resolve(reply.result);
    else if (/^ENOENT:|^ENOTDIR:/.test(reply.error||'')) fail('本地文件已被移动或删除，请重新选择。');
    else if (reply.error==='请选择有效的发布平台。') fail('请更新拾帧本机连接器，或选择本地文件。');
    else fail(reply.error || '读取保存文件失败。');
  });
  port.onDisconnect.addListener(()=>{
    const reason=chrome.runtime.lastError?.message || '';
    disconnected=/not found|forbidden/i.test(reason) ? '读取已保存的文件需要本机连接器。请在拾帧源码目录运行 node scripts/install-native.mjs，或选择本地文件。' : '本机连接器已断开，请重试或选择本地文件。';
    fail(disconnected);
  });
  const abort=()=>pending?.reject(signal.reason);
  signal.addEventListener('abort',abort,{once:true});
  function request(action,fields) {
    signal.throwIfAborted();
    if (disconnected) throw Error(disconnected);
    return new Promise((resolve,reject)=>{
      pending={seq:++seq,resolve,reject};
      port.postMessage({action,seq,...fields});
    });
  }
  try {
    const meta=await request('remix-open',{path:entry.filename,size:entry.fileSize});
    if (typeof meta?.id!=='string'||meta.name!==name||!Number.isSafeInteger(meta.size)||meta.size<1||meta.size>limit) throw Error('保存文件信息无效。');
    const parts=[];
    for (let offset=0;offset<meta.size;) {
      const result=await request('remix-next',{id:meta.id,offset});
      const length=Math.min(512*1024,meta.size-offset);
      if (result?.offset!==offset||typeof result.data!=='string'||result.data.length!==4*Math.ceil(length/3)) throw Error('保存文件传输不完整。');
      const bytes=Uint8Array.fromBase64 ? Uint8Array.fromBase64(result.data) : Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));
      if (bytes.length!==length) throw Error('保存文件传输不完整。');
      parts.push(bytes);
      offset+=length;
    }
    signal.throwIfAborted();
    return new File(parts,name,{type:mime});
  } finally {
    pending=null;
    signal.removeEventListener('abort',abort);
    port.disconnect();
  }
}
