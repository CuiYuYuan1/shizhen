import {scanPage, getXMedia} from './detect.js';
import {blueskyMedia} from './bluesky.js';
import {mediaURL, normalizedItem, resourceFromLink, resourceSuffixes} from './shared.js';
import {assetKey, findExisting, sourceReference} from './history.js';
import {probeResourceLink} from './network.js';

function xHost(url) {
  return /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/i.test(url.hostname) &&
    url.protocol === 'https:' && !url.port;
}

function clean(result, resources = result.resources) {
  const items = new Map();
  const links = Array.isArray(resources) ? resources.slice(0,160).filter(r => r && typeof r === 'object')
    .map(r => resourceFromLink(r.url,r)).filter(Boolean) : [];
  for (const raw of [...result.items,...links]) {
    if (items.size >= 120) break;
    try {
      const item = normalizedItem(raw);
      if (!items.has(item.url)) items.set(item.url,item);
    } catch { /* Ignore malformed markup from the page. */ }
  }
  return {...sourceReference(result.sourceURL || result.pageUrl), title: result.title || '当前帖子', items:[...items.values()], hint:links.length ? '' : result.hint || ''};
}

async function xMedia(url, postId, title) {
  const official = await getXMedia(postId);
  if (!official.length) return null;
  const requested = url.pathname.match(/\/(photo|video)\/(\d+)\/?$/);
  const matches = requested ? official.filter(i => i.mediaIndex === Number(requested[2]) &&
    i.kind === (requested[1] === 'photo' ? 'image' : 'video')) : official;
  return {
    sourceURL:'https://x.com/i/web/status/' + postId,
    items: matches.map(i => ({...i, label:'附件 ' + i.mediaIndex + ' · ' + i.label})),
    title: title && !/^[Xx]$/.test(title.trim()) ? title : 'X 帖子 ' + postId,
    hint: requested && !matches.length ? '链接指定的附件没有可下载源，请打开帖子主页查看其他附件。' : ''
  };
}

export async function scanPostLink(value) {
  let url;
  try { url = mediaURL(String(value).trim()); } catch { throw new Error('请输入完整的帖子链接或资源直链。'); }
  const match = xHost(url) && url.pathname.match(/^\/(?:[a-z0-9_]+|i\/web)\/status(?:es)?\/(\d{1,22})(?:\/(?:photo|video)\/[1-9]\d*)?\/?$/i);
  if (match) {
    const post = await xMedia(url, match[1]);
    if (post) return clean(post);
    throw new Error('X 未返回该帖子的公开媒体。请打开原帖，展开图片或播放视频后扫描。');
  }
  if (url.origin === 'https://bsky.app' && /^\/profile\/[^/]+\/post\/[^/]+\/?$/.test(url.pathname)) {
    const post = await blueskyMedia(url.href);
    if (post) return clean({...post,sourceURL:url.href});
    throw new Error('Bluesky 未返回该帖子的公开图片或视频。');
  }
  const direct = resourceFromLink(url.href);
  if (direct) return clean({title:direct.label, items:[direct], sourceURL:url.origin});
  if (xHost(url)) throw new Error('请粘贴含 /status/ 的 X 帖子链接。');
  if (url.origin === 'https://bsky.app') throw new Error('请粘贴含 /post/ 的 Bluesky 帖子链接。');
  const item = await probeResourceLink(url);
  return clean({title:item.label, items:[item], sourceURL:url.origin});
}

export async function scanActiveTab() {
  const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
  if (!tab?.id) throw new Error('找不到当前标签页。');
  let injection;
  try {
    [injection] = await chrome.scripting.executeScript({target:{tabId:tab.id}, func:scanPage, args:[resourceSuffixes]});
  } catch {
    const direct = resourceFromLink(tab.url);
    if (direct) return clean({title:direct.label, items:[direct], sourceURL:new URL(tab.url).origin});
    throw new Error('无法读取这个页面。请打开普通网页，或粘贴公开帖子链接。');
  }
  const result = injection?.result;
  if (!result || !Array.isArray(result.items)) throw new Error('页面尚未加载完成，请重新扫描。');
  const page = {url:result.pageUrl, tabId:tab.id, documentId:injection.documentId};
  if (result.pageUrl) {
    const url = new URL(result.pageUrl);
    const direct = result.contentType && resourceFromLink(url.href,{mime:result.contentType});
    if (direct) return {...clean({title:direct.label, items:[direct],sourceURL:url.origin}),page};
    if (xHost(url) && /^\d{1,22}$/.test(result.xPostId || '')) {
      const post = await xMedia(url, result.xPostId, result.title);
      if (post) return {...clean(post,/\/(?:photo|video)\/\d+\/?$/.test(url.pathname) ? [] : result.resources), page};
      return {...clean({...result, sourceURL:'https://x.com/i/web/status/' + result.xPostId}), page};
    }
    if (url.origin === 'https://bsky.app') {
      const post = await blueskyMedia(url.href);
      if (post) return {...clean({...post,sourceURL:url.href},result.resources), page};
    }
  }
  return {...clean(result), page};
}

export async function startDownload(raw, title, sourceURL, force = false) {
  const item = normalizedItem(raw);
  const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
  const privateMode = Boolean(chrome.extension?.inIncognitoContext || tab?.incognito);
  if (!force && !privateMode) {
    const downloadId = await findExisting(await assetKey(item), privateMode);
    if (downloadId !== null) return {existing:true, downloadId};
  }
  const key = 'job-' + crypto.randomUUID();
  await chrome.storage.session.set({[key]: {item, ...sourceReference(sourceURL), privateMode, title:String(title || '').slice(0, 200)}});
  try { await chrome.tabs.create({url:chrome.runtime.getURL('download.html#' + key), ...(tab && {windowId:tab.windowId})}); }
  catch (error) { await chrome.storage.session.remove(key); throw error; }
  return {existing:false};
}
