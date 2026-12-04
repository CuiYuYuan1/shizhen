import {DISK_LIMIT} from './temp-store.js';

const CHUNK = 1024 * 1024;
// The limit of an export that spills to disk. Without a temp scope, video.js still stops at 256 MiB.
const LIMIT = DISK_LIMIT;

export function biliSource(value) {
  if (!Number.isInteger(value?.tabId) || value.tabId < 0 ||
      typeof value.documentId !== 'string' || !/^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(value.documentId) ||
      typeof value.post !== 'string' || !/^https:\/\/(?:(?:www|m)\.)?bilibili\.com\/video\/(?:BV\w+|av\d+)\/?(?:\?p=[1-9]\d*)?$/i.test(value.post) ||
      typeof value.cid !== 'string' || !/^\d{1,22}$/.test(value.cid)) return;
  return {tabId:value.tabId,documentId:value.documentId,post:value.post,cid:value.cid};
}

// Runs in the source document's isolated world. Chrome supplies the ordinary page origin and CORS rules.
export async function readBiliRange(post, cid, raw, start, chunk, limit) {
  const page = new URL(location.href), expected = new URL(post), url = new URL(raw);
  const track = url.pathname.match(/\/(\d+)\/\1-\d+-(30[012]\d{2})\.m4s$/);
  const media = url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    /(^|\.)bilivideo\.(com|cn|net)$/.test(url.host) && track?.[1] === cid &&
    !['range','start','end'].some(key => url.searchParams.has(key));
  if (start === 0) {
    // The first range binds the transfer to the part on screen. Later ranges come from the same
    // document, so autoplay or switching parts while a long file is saving does not stop it.
    const video = document.querySelector('.bpx-player-video-wrap video,.bilibili-player-video-wrap video');
    const loaded = globalThis.shizhenResourceLog?.has(raw) || performance.getEntriesByName(raw,'resource').length > 0;
    if (!media || page.origin !== expected.origin || page.pathname.replace(/\/$/,'') !== expected.pathname.replace(/\/$/,'') ||
        (page.searchParams.get('p') || '1') !== (expected.searchParams.get('p') || '1') || !video ||
        video.mediaKeys || video.srcObject || !video.videoWidth || !Number.isFinite(video.duration) || !loaded) {
      return {error:'请保持原投稿及当前分 P 打开，重新播放后再下载。'};
    }
  } else if (!media || page.origin !== expected.origin) {
    return {error:'下载期间请保持 B 站标签页打开，然后重试。'};
  }
  const response = await fetch(raw,{mode:'cors',credentials:'omit',redirect:'error',
    headers:{Range:'bytes=' + start + '-' + (start + chunk - 1)},signal:AbortSignal.timeout(20000)});
  const range = response.headers.get('Content-Range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
  const total = Number(range?.[3]), length = Math.min(chunk,total-start);
  if (total > limit || response.status !== 206 || !range || !Number.isSafeInteger(total) || length <= 0 ||
      Number(range[1]) !== start || Number(range[2]) !== start + length - 1 ||
      Number(response.headers.get('Content-Length')) !== length || !response.body) {
    await response.body?.cancel();
    // This function runs in the page, so it formats the limit itself.
    const size = limit % 1073741824 ? limit / 1048576 + ' MiB' : limit / 1073741824 + ' GiB';
    return {error:total > limit ? '视频超过本地导出的 ' + size + ' 上限。' : 'B 站媒体未提供可验证的完整字节范围（HTTP ' + response.status + '）。'};
  }
  const bytes = new Uint8Array(length), reader = response.body.getReader();
  let count = 0;
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      if (count + value.length > length) { await reader.cancel(); return {error:'B 站媒体分块长度无效。'}; }
      bytes.set(value,count);
      count += value.length;
    }
  } finally { reader.releaseLock(); }
  if (count !== length) return {error:'B 站媒体分块不完整，请重新下载。'};
  const data = await new Promise((resolve,reject) => {
    const file = new FileReader();
    file.onload = () => resolve(file.result.split(',')[1]);
    file.onerror = () => reject(file.error);
    file.readAsDataURL(new Blob([bytes]));
  });
  return {data,total};
}

export async function handleBiliRead(message) {
  const source = biliSource(message.source), start = message.start;
  if (!source || !Number.isInteger(start) || start < 0 || start >= LIMIT || start % CHUNK ||
      typeof message.url !== 'string' || message.url.length > 16384 || !URL.canParse(message.url)) throw new Error('B 站媒体读取参数无效。');
  const target = {tabId:source.tabId,documentIds:[source.documentId]};
  const [{result} = {}] = await chrome.scripting.executeScript({target,func:readBiliRange,
    args:[source.post,source.cid,message.url,start,CHUNK,LIMIT]});
  if (!result || result.error) throw new Error(result?.error || '原投稿已关闭，或 B 站拒绝了媒体读取。');
  return {ok:true,...result};
}

export async function biliResponse(source,url,signal) {
  let offset = 0;
  async function next() {
    signal?.throwIfAborted();
    const reply = await chrome.runtime.sendMessage({type:'bili-read',source,url,start:offset});
    signal?.throwIfAborted();
    if (!reply?.ok) throw new Error(reply?.error || 'B 站媒体读取已中断，请重试。');
    return reply;
  }
  let buffered = await next();
  const total = buffered.total;
  const body = new ReadableStream({
    async pull(controller) {
      const part = buffered || await next();
      buffered = null;
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(part.data) : Uint8Array.from(atob(part.data), c => c.charCodeAt(0));
      if (part.total !== total || bytes.length !== Math.min(CHUNK,total-offset)) throw new Error('下载过程中 B 站媒体发生了变化。');
      offset += bytes.length;
      controller.enqueue(bytes);
      if (offset === total) controller.close();
    }
  });
  return new Response(body,{headers:{'Content-Length':String(total)}});
}
