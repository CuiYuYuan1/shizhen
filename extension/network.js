import { mediaURL, permissionPattern, resourceFromLink } from './shared.js';

const BLUESKY_VIDEO = new Set(['https://video.bsky.app', 'https://video.cdn.bsky.app']);

function publicAudioHost(hostname) {
  const host = hostname.replace(/\.$/, '');
  // Extra audio origins come from page metadata. Restrict these to named public hosts.
  return host.includes('.') && !host.includes(':') && !/^\d+(?:\.\d+){3}$/.test(host) &&
    !/(?:^|\.)(?:localhost|local|localdomain|internal|intranet|home|lan|corp|test|invalid|onion)$/.test(host) &&
    !host.endsWith('.home.arpa');
}

export function mediaNetwork(item, signal) {
  const root = mediaURL(item.url);
  const selected = new Set([root.origin]);
  if (item.audioUrl) {
    const audio = mediaURL(item.audioUrl);
    if (audio.origin !== root.origin && !publicAudioHost(audio.hostname)) {
      throw new Error('已阻止跨站音轨访问内网地址。');
    }
    selected.add(audio.origin);
  }
  let missingOrigin = null;

  async function fetchMedia(resource, init = {}) {
    const request = resource instanceof Request ? resource : null;
    const url = mediaURL(request ? request.url : String(resource));
    const selectedOrigin = selected.has(url.origin);
    if (!selectedOrigin && !(BLUESKY_VIDEO.has(root.origin) && BLUESKY_VIDEO.has(url.origin))) {
      throw new Error('播放列表引用了其他站点的资源，无法从当前媒体源安全导出。');
    }
    const method = String(init.method || request?.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') throw new Error('仅支持读取媒体资源。');
    const signals = [signal, init.signal || request?.signal].filter(Boolean);
    const activeSignal = signals.length ? AbortSignal.any(signals) : undefined;
    activeSignal?.throwIfAborted();
    const headers = new Headers();
    const range = new Headers(init.headers || request?.headers).get('Range');
    if (range && /^bytes=\d+-\d*$/.test(range)) headers.set('Range', range);

    let response;
    try {
      response = await fetch(url.href, {
        method, headers, signal: activeSignal, mode: 'cors', credentials: 'omit',
        referrer: '', referrerPolicy: 'no-referrer', redirect: 'manual',
      });
    } catch (error) {
      activeSignal?.throwIfAborted();
      if (!(error instanceof TypeError)) throw error;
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
    // Fetch does not expose Location for opaque redirects. Never follow one on the user's behalf.
    if (response.type === 'opaqueredirect' || response.redirected ||
        (response.status >= 300 && response.status < 400)) {
      throw new Error('媒体源返回了重定向，请重新从帖子选择最终的媒体地址。');
    }
    return response;
  }

  return { fetchMedia, get missingOrigin() { return missingOrigin; } };
}

function dispositionFilename(header) {
  let fallback = '';
  const params = /;\s*([^;\s=]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/g;
  for (const [, key, quoted, token] of (header || '').slice(0,16384).matchAll(params)) {
    const value = quoted === undefined ? token : quoted.replace(/\\(["\\])/g,'$1');
    if (key.toLowerCase() === 'filename') fallback = value;
    if (key.toLowerCase() === 'filename*') {
      const encoded = /^utf-8'[^']*'(.+)$/i.exec(value)?.[1];
      if (encoded) {
        try { return decodeURIComponent(encoded); } catch { /* Use the ASCII fallback for malformed encoding. */ }
      }
    }
  }
  return fallback;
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
