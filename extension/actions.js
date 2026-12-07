import {scanPage, getXMedia} from './detect.js';
import {blueskyMedia} from './bluesky.js';
import {storeExcluded, mediaURL, normalizedItem, resourceFromLink, resourceSuffixes} from './shared.js';
import {assetKey, findExisting, sourceReference} from './history.js';
import {probeResourceLink} from './network.js';
import {normalizeBaiduVideoURL,scanHaokanMedia} from './baidu-media.js';
import {communityVideo,noteImages,notePage} from './community-video.js';
import {currentBiliVideo} from './bili-current.js';
import {watchResources} from './watch-page.js';
import {findLink, platformPage, resolveShortLink} from './share-links.js';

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
      if (item.kind === 'video') item.url = normalizeBaiduVideoURL(item.url,result.pageUrl);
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

// value may be a bare link or whole share text. A platform page comes back as {platformPage:{name, url}}
// for the toolbar to open, because only the page itself can find its media.
export async function scanPostLink(value) {
  const link = findLink(value);
  if (!link) throw new Error('没有找到链接。请粘贴帖子链接、分享口令或文件直链。');
  if (storeExcluded(link)) throw new Error('商店版不支持这个分享站点。');
  const shared = platformPage(link) || await resolveShortLink(link);
  if (shared) {
    if (storeExcluded(shared.url)) throw new Error('商店版不支持这个分享站点。');
    return {platformPage:shared};
  }
  let url;
  try { url = mediaURL(link); } catch { throw new Error('请输入完整的帖子链接或资源直链。'); }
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

export async function scanActiveTab(previousFeed) {
  const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
  if (previousFeed && previousFeed.tabId !== tab?.id) return {inactive:true};
  if (!tab?.id) throw new Error('找不到当前标签页。');
  if (storeExcluded(tab.url)) throw new Error('商店版不在这个站点读取或保存资源。');
  let injection;
  try {
    const inspect = target => chrome.scripting.executeScript({target,func:scanPage,args:[resourceSuffixes]});
    [injection] = await inspect({tabId:tab.id});
    if (injection?.result?.needsImageHelper) {
      const target = {tabId:tab.id,documentIds:[injection.documentId]};
      await chrome.scripting.executeScript({target,files:['link-formats.js']});
      [injection] = await inspect(target);
    }
  } catch {
    const direct = resourceFromLink(tab.url);
    if (direct) return clean({title:direct.label, items:[direct], sourceURL:new URL(tab.url).origin});
    throw new Error('无法读取这个页面。请打开普通网页，或粘贴公开帖子链接。');
  }
  const result = injection?.result;
  if (!result || !Array.isArray(result.items)) throw new Error('页面尚未加载完成，请重新扫描。');
  if (storeExcluded(result.pageUrl)) throw new Error('商店版不在这个站点读取或保存资源。');
  const page = {url:result.pageUrl, tabId:tab.id, documentId:injection.documentId};
  if (result.isFeed) {
    // Compare the visible post and its local media before doing any remote post lookup.
    page.feedSignature = JSON.stringify([result.pageUrl,result.sourceURL,result.xPostId,result.title,result.items,result.resources]);
    if (previousFeed && previousFeed.documentId === page.documentId && previousFeed.feedSignature === page.feedSignature) return null;
  }
  if (result.pageUrl) {
    const url = new URL(result.pageUrl);
    const documentTarget = {tabId:page.tabId,documentIds:[page.documentId]};
    const watch = await watchResources(url,documentTarget);
    if (watch) return {...clean({...result,...watch},[]),page};
    if (url.origin === 'https://www.baidu.com' && url.pathname === '/s') {
      await chrome.scripting.executeScript({target:documentTarget,files:['baidu-search.js']});
      const [{result:cards} = {}] = await chrome.scripting.executeScript({target:documentTarget,func:() => globalThis.shizhenBaiduSearch.scan()});
      return {...clean({...result,items:cards || [],hint:cards?.length ? '' : '当前搜索结果尚未显示可保存的配图或视频。'},[]),page};
    }
    if (notePage(url)) {
      const gallery = await noteImages(url,documentTarget);
      if (gallery) return {...clean({...result,...gallery,hint:''},[]),page};
      const note = await communityVideo(url,documentTarget);
      return {...clean({...result,title:note?.title || result.title,sourceURL:note?.sourceURL || result.pageUrl,
        items:note ? [note.item] : [],hint:note ? '' : '正在等待当前笔记的图片或视频。加载后可重新识别。'},[]),page};
    }
    const matched = await communityVideo(url,documentTarget);
    if (matched) return {...clean({...result,title:matched.title,sourceURL:matched.sourceURL,
      items:[matched.item,...result.items.filter(item => item.kind !== 'video')]}),page};
    if (['www.bilibili.com','m.bilibili.com','bilibili.com'].includes(url.host) && url.pathname.startsWith('/video/')) {
      const current = await currentBiliVideo({tabId:page.tabId,documentIds:[page.documentId]});
      if (current) return {...clean({...result,items:[current.item,...result.items.filter(item => item.kind !== 'video')]}),page};
    }
    if (url.origin === 'https://haokan.baidu.com') {
      const [{result:full} = {}] = await chrome.scripting.executeScript({target:{tabId:page.tabId,documentIds:[page.documentId]},func:scanHaokanMedia});
      if (full?.length) return {...clean({...result,items:[...full,...result.items.filter(item => item.kind !== 'video')]}),page};
    }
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
    const frameURLs = result.frameURLs?.filter(url => !storeExcluded(url));
    if (frameURLs?.length && !result.items.some(item => item.kind === 'video')) {
      let frames = [];
      try {
        frames = await chrome.scripting.executeScript({
          target:{tabId:tab.id,allFrames:true}, func:scanPage, args:[resourceSuffixes,frameURLs]
        });
      } catch { /* An embedded frame may have navigated or its origin may be restricted. */ }
      if (frames.some(frame => frame.frameId === 0 && frame.documentId === page.documentId)) {
        const videos = frames.filter(frame => frame.frameId !== 0 && frameURLs.includes(frame.result?.pageUrl))
          .flatMap(frame => frame.result.items.filter(item => item.kind === 'video'));
        if (videos.length) return {...clean({...result, items:[...videos,...result.items],hint:''}),page};
      }
    }
  }
  return {...clean(result), page};
}

export async function startDownload(raw, title, sourceURL, force = false, sourceTab) {
  const item = normalizedItem(raw);
  const tab = sourceTab || (await chrome.tabs.query({active:true,currentWindow:true}))[0];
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
