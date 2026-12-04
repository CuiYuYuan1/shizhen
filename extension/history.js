// Only recognized public post routes survive. Arbitrary paths can contain private share tokens.
export function sourceReference(value) {
  let url;
  try { url = new URL(value); } catch { return {sourceURL:'', sourceKind:''}; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return {sourceURL:'', sourceKind:''};
  let path;
  if (url.protocol === 'https:' && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.host)) {
    const id = url.pathname.match(/^\/(?:\w+|i\/web)\/status(?:es)?\/(\d{1,22})(?:\/(?:photo|video)\/\d+)?\/?$/i)?.[1];
    if (id) return {sourceURL:'https://x.com/i/web/status/' + id, sourceKind:'post'};
  } else if (url.origin === 'https://bsky.app') {
    path = url.pathname.match(/^\/profile\/(?:[a-z\d.-]+|did:(?:plc|web):[a-z\d.:-]+)\/post\/[a-z2-7]{13}\/?$/i)?.[0];
  } else if (url.protocol === 'https:' && ['www.douyin.com','douyin.com','jingxuan.douyin.com'].includes(url.host)) {
    // Feed and search pages open a work in a modal that only names it in the query.
    const work = url.pathname.match(/^\/(video|note)\/(\d{12,22})\/?$/) ||
      (/^\d{12,22}$/.test(url.searchParams.get('modal_id') || '') && ['video',url.searchParams.get('modal_id')]);
    if (work) return {sourceURL:'https://www.douyin.com/' + work.slice(-2).join('/'), sourceKind:'post'};
  } else if (url.origin === 'https://www.zhihu.com') {
    path = url.pathname.match(/^\/(?:zvideo\/\d{1,22}|question\/\d{1,22}\/answer\/\d{1,22}|answer\/\d{1,22}|pin\/\d{1,22})\/?$/)?.[0];
  } else if (url.origin === 'https://zhuanlan.zhihu.com') {
    path = url.pathname.match(/^\/p\/\d{1,22}\/?$/)?.[0];
  } else if (url.origin === 'https://tieba.baidu.com' || url.origin === 'https://c.tieba.baidu.com') {
    path = url.pathname.match(/^\/p\/\d{1,22}\/?$/)?.[0];
  } else if (url.origin === 'https://haokan.baidu.com' && url.pathname === '/v') {
    const id = url.searchParams.get('vid');
    if (/^\d{1,20}$/.test(id || '')) path = '/v?vid=' + id;
  } else if (/(^|\.)bilibili\.com$/.test(url.host)) {
    path = url.pathname.match(/^\/video\/(?:BV[a-z\d]{10}|av\d+)\/?$/i)?.[0];
    const part = url.searchParams.get('p');
    if (path && /^[1-9]\d{0,3}$/.test(part || '') && part !== '1') path = path.replace(/\/$/, '') + '?p=' + part;
  } else if (url.protocol === 'https:' && ['www.xiaohongshu.com','xiaohongshu.com'].includes(url.host)) {
    const note = url.pathname.match(/^\/(?:explore|discovery\/item|search_result)\/([a-f\d]{24})\/?$/i)?.[1];
    if (note) {
      // The web app refuses a bare note ID. Keep only the access token it needs to reopen the note.
      const reopen = new URL('https://www.xiaohongshu.com/explore/' + note.toLowerCase());
      const token = url.searchParams.get('xsec_token');
      if (token && /^[\w+/=-]{8,256}$/.test(token)) {
        reopen.searchParams.set('xsec_token',token);
        const from = url.searchParams.get('xsec_source');
        if (/^[a-z_]{1,32}$/.test(from || '')) reopen.searchParams.set('xsec_source',from);
      }
      return {sourceURL:reopen.href, sourceKind:'post'};
    }
  } else if (url.protocol === 'https:' && ['www.youtube.com','m.youtube.com','youtube.com','youtu.be'].includes(url.host)) {
    const id = url.host === 'youtu.be' ? url.pathname.match(/^\/([\w-]{11})\/?$/)?.[1] :
      url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/shorts\/([\w-]{11})\/?$/)?.[1];
    if (/^[\w-]{11}$/.test(id || '')) {
      return {sourceURL:'https://www.youtube.com/' + (url.pathname.startsWith('/shorts/') ? 'shorts/' + id : 'watch?v=' + id), sourceKind:'post'};
    }
  } else if (url.protocol === 'https:' && ['weibo.com','www.weibo.com'].includes(url.host)) {
    const post = url.pathname.match(/^\/(\d{1,20})\/([a-z\d]{9}|\d{12,20})\/?$/i);
    if (post) return {sourceURL:'https://weibo.com/' + post[1] + '/' + post[2], sourceKind:'post'};
  } else if (url.origin === 'https://m.weibo.cn') {
    path = url.pathname.match(/^\/(?:detail|status)\/[a-z\d]{9,20}\/?$/i)?.[0];
  } else if (url.origin === 'https://www.kuaishou.com') {
    path = url.pathname.match(/^\/short-video\/[\w-]{6,40}\/?$/)?.[0];
  } else if (/(^|\.)reddit\.com$/.test(url.host)) {
    const id = url.pathname.match(/^\/(?:r\/\w+\/)?comments\/([a-z\d]+)(?:\/|$)/i)?.[1];
    if (id) path = '/comments/' + id;
  } else {
    const id = url.pathname.match(/^\/t\/(?:[^/]+\/)?(\d+)(?:\/\d+)?\/?$/)?.[1];
    path = id ? '/t/' + id : url.pathname.match(/^\/(?:posts?|articles?)\/\d+\/?$/)?.[0];
  }
  return path ? {sourceURL:url.origin + path.replace(/\/$/, ''), sourceKind:'post'} :
    {sourceURL:url.origin + '/', sourceKind:'site'};
}

import {readSettings} from './settings.js';

export const recordStore = 'recentDownloads';
const grantStore = 'inlineRevealGrants';
const recordKinds = ['image','video','audio','document','archive','file'];

async function readRows(area, key) {
  const value = (await area.get(key))[key];
  return Array.isArray(value) ? value : [];
}

async function mutate(area, key, update) {
  return navigator.locks.request('shizhen-' + key, async () => {
    const rows = await readRows(area, key);
    await area.set({[key]:update(rows)});
  });
}

export async function privateWindow() {
  if (chrome.extension?.inIncognitoContext) return true;
  const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
  return Boolean(tab?.incognito);
}

function assetIdentity(rawURL) {
  if (!rawURL) return '';
  const url = new URL(rawURL);
  url.hash = '';
  // X's public embed and timeline spell the same original photo in two different ways.
  if (url.origin === 'https://pbs.twimg.com' && url.searchParams.get('name') === 'orig') {
    const photo = url.pathname.match(/^\/media\/([\w-]+)(?:\.(jpe?g|png|webp|gif|avif))?$/i);
    const format = (url.searchParams.get('format') || photo?.[2] || '').toLowerCase().replace(/^jpeg$/, 'jpg');
    if (photo && /^(?:jpg|png|webp|gif|avif)$/.test(format) &&
        [...url.searchParams.keys()].every(k => k === 'name' || k === 'format')) {
      return url.origin + '/media/' + photo[1] + '.' + format + '?name=orig';
    }
  }
  // These CDNs sign every address with an expiring query or path prefix and rotate mirror hosts.
  // The remaining path names the same file, so a later visit still finds the earlier save.
  const host = url.hostname.toLowerCase();
  if (/(^|\.)bilivideo\.(?:com|cn|net)$/.test(host) && /\.(?:m4s|mp4|flv)$/i.test(url.pathname)) return 'bilivideo:' + url.pathname;
  if (/(^|\.)douyinvod\.com$/.test(host)) {
    return 'douyinvod:' + (url.pathname.match(/^\/[\da-f]{16,64}\/[\da-f]{6,16}(\/.+)$/i)?.[1] || url.pathname);
  }
  if (/(^|\.)(?:xhscdn|rednotecdn)\.com$/.test(host)) {
    // Photo renditions share the file key before "!" in the last path segment.
    const photo = url.pathname.split('/').pop().match(/^([\w-]{20,160})(?:!|$)/)?.[1];
    return 'xhscdn:' + (photo || url.pathname);
  }
  if (/(^|\.)vzuu\.com$/.test(host) || (/(^|\.)bdstatic\.com$/.test(host) && /\.mp4$/i.test(url.pathname))) {
    return host.split('.').slice(-2).join('.') + ':' + url.pathname;
  }
  return url.href;
}

export async function assetKey(item, variant = 'default') {
  // Some servers select the actual file in the query string. Only its digest goes to disk.
  const identity = [item.kind, assetIdentity(item.url), assetIdentity(item.audioUrl), variant];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(identity)));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
}

async function completedFile(downloadId) {
  const [file] = await chrome.downloads.search({id:downloadId});
  return file?.state === 'complete' && (!file.byExtensionId || file.byExtensionId === chrome.runtime.id) ? file : null;
}

export async function savedDownloads(keys, privateMode) {
  const saved = new Map();
  if (privateMode || !keys.length) return saved;
  const records = await readRows(chrome.storage.local, recordStore);
  await Promise.all([...new Set(keys)].map(async key => {
    for (const record of records) {
      if (record.key !== key) continue;
      const file = await completedFile(record.downloadId);
      if (file && !file.incognito && file.exists) {
        saved.set(key, record.downloadId);
        break;
      }
    }
  }));
  return saved;
}

export async function findExisting(key, privateMode) {
  return (await savedDownloads([key], privateMode)).get(key) ?? null;
}

// details: the post title for search, the resource kind for filtering, and a small local JPEG preview.
export async function rememberSaved(key, downloadId, sourceURL, privateMode, details = {}) {
  if (privateMode) return;
  const file = await completedFile(downloadId);
  if (!file || file.incognito) return;
  const filename = file.filename.split(/[\\/]/).pop();
  const savedAt = Date.parse(file.endTime) || Date.now();
  const record = {key,downloadId,filename,savedAt,...sourceReference(sourceURL)};
  const title = typeof details.title === 'string' ? details.title.replace(/\s+/g,' ').trim().slice(0,120) : '';
  if (title) record.title = title;
  if (recordKinds.includes(details.kind)) record.kind = details.kind;
  if (typeof details.thumbnail === 'string' && details.thumbnail.length <= 40000 &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(details.thumbnail)) record.thumbnail = details.thumbnail;
  const {historyLimit} = await readSettings();
  await mutate(chrome.storage.local, recordStore, rows => [record, ...rows.filter(r => r.downloadId !== downloadId)]
    .sort((a,b) => b.savedAt - a.savedAt || b.downloadId - a.downloadId).slice(0,historyLimit));
}

export async function listRecent() {
  if (await privateWindow()) return [];
  const [records, {historyLimit}] = await Promise.all([readRows(chrome.storage.local, recordStore), readSettings()]);
  // A lowered limit trims storage at the next save. The list follows it right away.
  return Promise.all(records.slice(0,historyLimit).map(async ({key, ...entry}) => {
    const file = await completedFile(entry.downloadId);
    return {...entry, available:Boolean(file && !file.incognito && file.exists)};
  }));
}

export async function clearRecent() {
  if (await privateWindow()) return;
  await mutate(chrome.storage.local, recordStore, () => []);
}

// Removes one record. The file itself stays where it was saved.
export async function forgetRecent(downloadId) {
  if (await privateWindow()) return;
  if (!Number.isSafeInteger(downloadId) || downloadId < 0) throw new Error('保存记录无效。');
  await mutate(chrome.storage.local, recordStore, rows => rows.filter(r => r?.downloadId !== downloadId));
}

export async function recentDownloadFile(downloadId) {
  if (await privateWindow()) throw new Error('无痕窗口不显示最近保存。');
  if (!Number.isSafeInteger(downloadId) || downloadId < 0) throw new Error('保存记录无效。');
  const records = await readRows(chrome.storage.local, recordStore);
  const file = records.some(r => r?.downloadId === downloadId) && await completedFile(downloadId);
  if (!file || file.incognito || !file.exists) throw new Error('文件已移除，请重新保存。');
  return file;
}

export async function revealRecent(downloadId) {
  await recentDownloadFile(downloadId);
  await chrome.downloads.show(downloadId);
}

export async function createRevealGrant(downloadId, {tabId, documentId}) {
  const token = crypto.randomUUID();
  await mutate(chrome.storage.session, grantStore, rows => [{token, downloadId, tabId, documentId}, ...rows].slice(0,128));
  return token;
}

export async function revealInline(token, sender) {
  const grants = await readRows(chrome.storage.session, grantStore);
  const grant = grants.find(g => g.token === token && g.tabId === sender.tab.id && g.documentId === sender.documentId);
  if (!grant || sender.frameId !== 0 || !(await completedFile(grant.downloadId))?.exists) {
    throw new Error('无法定位这个文件，请在 Chrome 下载记录中查看。');
  }
  await chrome.downloads.show(grant.downloadId);
  return {ok:true};
}
