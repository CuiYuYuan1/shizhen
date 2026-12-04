import { dispositionFilename, mediaURL, permissionPattern, resourceFromLink } from './shared.js';
import {biliResponse} from './bili-read.js';
import {githubFileURL,followWithinOrigin} from './media-redirect.js';

const BLUESKY_VIDEO = new Set(['https://video.bsky.app', 'https://video.cdn.bsky.app']);

function publicAudioHost(hostname) {
  const host = hostname.replace(/\.$/, '');
  // Extra audio origins come from page metadata. Restrict these to named public hosts.
  return host.includes('.') && !host.includes(':') && !/^\d+(?:\.\d+){3}$/.test(host) &&
    !/(?:^|\.)(?:localhost|local|localdomain|internal|intranet|home|lan|corp|test|invalid|onion)$/.test(host) &&
    !host.endsWith('.home.arpa');
}

const RESPONSE_TIMEOUT = 45_000, IDLE_TIMEOUT = 60_000;

// Pass the body through while a read is pending, so a server that stops sending fails the job.
function guardBody(response, stall, idleTimeout) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let timer;
  const body = new ReadableStream({
    async pull(controller) {
      timer = setTimeout(() => stall.abort(new Error('来源网站长时间没有传来数据，下载已停止，请重试。')), idleTimeout);
      try {
        const {done, value} = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(stall.signal.aborted ? stall.signal.reason : error);
      } finally { clearTimeout(timer); }
    },
    cancel(reason) {
      clearTimeout(timer);
      return reader.cancel(reason);
    }
  });
  const guarded = new Response(body, {status:response.status, statusText:response.statusText, headers:response.headers});
  // HLS segments resolve against the final playlist address.
  Object.defineProperties(guarded, {url:{value:response.url}, redirected:{value:response.redirected}, type:{value:response.type}});
  return guarded;
}

export function mediaNetwork(item, signal, {responseTimeout = RESPONSE_TIMEOUT, idleTimeout = IDLE_TIMEOUT} = {}) {
  const original = mediaURL(item.url);
  const root = githubFileURL(original);
  const files = new Map([[original.href,root]]);
  const selected = new Set([root.origin]);
  if (item.audioUrl) {
    const audio = mediaURL(item.audioUrl);
    if (audio.origin !== root.origin && !publicAudioHost(audio.hostname)) {
      throw new Error('已阻止跨站音轨访问内网地址。');
    }
    const source = githubFileURL(audio);
    files.set(audio.href,source);
    selected.add(source.origin);
  }
  let missingOrigin = null;

  async function fetchMedia(resource, init = {}) {
    const request = resource instanceof Request ? resource : null;
    const requested = mediaURL(request ? request.url : String(resource));
    const url = files.get(requested.href) || requested;
    const selectedOrigin = selected.has(url.origin);
    if (!selectedOrigin && !(BLUESKY_VIDEO.has(root.origin) && BLUESKY_VIDEO.has(url.origin))) {
      throw new Error('播放列表引用了其他站点的资源，无法从当前媒体源安全导出。');
    }
    const method = String(init.method || request?.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') throw new Error('仅支持读取媒体资源。');
    const signals = [signal, init.signal || request?.signal].filter(Boolean);
    const activeSignal = signals.length ? AbortSignal.any(signals) : undefined;
    activeSignal?.throwIfAborted();
    if (item.biliSource) {
      if (method !== 'GET' || ![item.url,item.audioUrl].includes(url.href)) throw new Error('仅支持读取当前 B 站投稿的已选音轨和画轨。');
      return biliResponse(item.biliSource,url.href,activeSignal);
    }
    const headers = new Headers();
    const range = new Headers(init.headers || request?.headers).get('Range');
    if (range && /^bytes=\d+-\d*$/.test(range)) headers.set('Range', range);

    const stall = new AbortController();
    const options = {method,headers,signal:AbortSignal.any([stall.signal,...signals]),mode:'cors',credentials:'omit',
      referrer:'',referrerPolicy:'no-referrer',redirect:'manual'};
    // Each hop waits for its response headers; the guarded body then watches for silence.
    const respond = async send => {
      const waiting = setTimeout(() => stall.abort(new Error('来源网站长时间没有响应，请稍后重试。')), responseTimeout);
      try { return await send(); } finally { clearTimeout(waiting); }
    };
    try {
      let current = url;
      for (let hop=0;hop<=5;hop++) {
        const response = await respond(() => fetch(current.href,options));
        if (response.redirected) throw new Error('媒体返回了无法核对的重定向。');
        const opaque = response.type === 'opaqueredirect';
        if (!opaque && !(response.status >= 300 && response.status < 400)) return guardBody(response,stall,idleTimeout);
        await response.body?.cancel();
        if (current.protocol !== 'https:' || !/^[a-z\d.-]+$/i.test(current.hostname) ||
            !publicAudioHost(current.hostname)) throw new Error('无法安全跟随该媒体地址的重定向。');
        if (opaque && globalThis.document?.body) {
          return guardBody(await respond(() => followWithinOrigin(current,options)),stall,idleTimeout);
        }
        const next = response.headers.get('Location');
        if (!next || !URL.canParse(next,current.href)) throw new Error('无法核对媒体重定向的目标，请选择最终资源链接。');
        const location = mediaURL(new URL(next,current.href).href);
        if (location.origin !== url.origin) throw new Error('媒体重定向超出所选站点，请选择最终资源链接。');
        current = location;
      }
      throw new Error('媒体重定向次数过多。');
    } catch (error) {
      activeSignal?.throwIfAborted();
      if (stall.signal.aborted) throw stall.signal.reason;
      if (!(error instanceof TypeError) && error?.name !== 'TypeError') throw error;
      const failure = new Error('无法读取资源，请检查网络或来源网站的访问限制。', {cause:error});
      if (selectedOrigin && !url.hostname.includes('*')) {
        // Offscreen documents can only use chrome.runtime. The worker checks the permission before offering it.
        const granted = await globalThis.chrome?.permissions?.contains?.({origins:[permissionPattern(url.href)]});
        if (!granted) {
          missingOrigin ??= url.origin;
          failure.permissionOrigin = url.origin;
        }
      }
      throw failure;
    }
  }

  return { fetchMedia, get missingOrigin() { return missingOrigin; } };
}

export async function probeResourceLink(url) {
  const signal = AbortSignal.timeout(6000);
  const network = mediaNetwork({url:url.href},signal);
  let response;
  try {
    response = await network.fetchMedia(url.href,{method:'HEAD'});
  } catch (error) {
    if (signal.aborted) throw new Error('读取附件信息超时，请稍后重试。');
    if (network.missingOrigin) error.permissionOrigin = network.missingOrigin;
    throw error;
  }
  if (!response.ok) throw new Error('无法读取附件信息（HTTP ' + response.status + '），可打开来源网页扫描。');
  const mime = response.headers.get('Content-Type');
  if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(mime || '')) {
    throw new Error('链接指向网页，请打开该页面并在工具栏扫描附件。');
  }
  const item = resourceFromLink(url.href,{mime, name:dispositionFilename(response.headers.get('Content-Disposition'))});
  if (!item) throw new Error('链接未提供可识别的文件名或类型，请使用文件下载地址。');
  return item;
}
