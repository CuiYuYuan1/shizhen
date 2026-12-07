import { getXPostMedia, scanPage } from './detect.js';
import { blueskyMedia } from './bluesky.js';
import { mediaURL, normalizedItem, resourceFromLink } from './shared.js';
import { probeResourceLink } from './network.js';
import {normalizeBaiduVideoURL, scanHaokanMedia} from './baidu-media.js';
import {communityVideo,noteImages} from './community-video.js';
import {currentBiliVideo} from './bili-current.js';
import {watchResources} from './watch-page.js';

function optionalURL(value) {
  try { return mediaURL(value); } catch { return null; }
}

function cardSource(page, post) {
  if (post?.origin === page.origin) return post.href;
  if (page.origin === 'https://www.zhihu.com' && post?.origin === 'https://zhuanlan.zhihu.com' && /^\/p\/\d{1,22}\/?$/.test(post.pathname)) {
    return post.origin + post.pathname;
  }
  return page.href;
}

function xKey(url) {
  if (!url || !['pbs.twimg.com', 'video.twimg.com'].includes(url.host)) return '';
  const match = url.pathname.match(/^\/(ext_tw_video|amplify_video|tweet_video)(?:_thumb)?\/([\w-]+)(?:\/|\.|$)/);
  return match ? match[1] + '/' + match[2] : '';
}

const xSite = u => u?.protocol === 'https:' && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(u.host);
const xPost = u => xSite(u) && u.pathname.match(/^\/(?:\w+|i\/web)\/status(?:es)?\/(\d{1,22})(?:\/video\/([1-9]\d*))?\/?$/i);
const ambiguous = '无法确定这个播放器对应哪一段视频，请播放几秒后在这里重试。';

function selectedXVideo(record, mediaKey, index, onlyVideo) {
  if (!record || !(mediaKey || index || (onlyVideo && record.videoCount === 1))) return null;
  const matches = record.items.filter(item =>
    item.kind === 'video' && (!index || item.mediaIndex === Number(index)) &&
    (!mediaKey || [item.thumbnail, item.url].some(s => xKey(optionalURL(s)) === mediaKey)));
  if (matches.length !== 1) return null;
  const item = matches[0];
  return {item:normalizedItem({...item, label:'附件 ' + item.mediaIndex + ' · ' + item.label}), sourceURL:'https://x.com/i/web/status/' + record.id, title:'X 帖子 ' + record.id};
}

export async function resolveInlineMedia(target, senderURL, documentTarget) {
  if (target?.kind === undefined || (target.kind === 'video' && !target.attachment)) return resolveInlineVideo(target, senderURL, documentTarget);
  const page = mediaURL(target.pageURL);
  if (page.origin !== mediaURL(senderURL).origin) throw new Error('页面来源已切换，请再点一次当前资源。');
  const source = mediaURL(target.src);
  const post = optionalURL(target.postURL);
  const sourceURL = cardSource(page,post);
  if (target.attachment || ['document','audio','archive','file'].includes(target.kind)) {
    let item = resourceFromLink(source.href,{name:target.name, mime:target.mime, label:target.label, download:target.download === true});
    if (!item && target.kind === 'audio' && target.audioPlayer === true && target.format === '') {
      item = await probeResourceLink(source);
    }
    if (!item || item.kind !== target.kind || (target.format && item.format !== target.format)) {
      throw new Error('未找到与这个附件匹配的文件类型。');
    }
    return {item:normalizedItem(item), sourceURL, title:typeof target.title === 'string' ? target.title.slice(0,200) : '网页附件'};
  }
  if (target.kind !== 'image') throw new Error('不支持此资源类型。');
  if (target.noteImageIndex !== undefined) {
    const gallery = await noteImages(page,documentTarget,target);
    if (gallery?.items.length !== 1) throw new Error('笔记图片已切换，请在当前图片上重新下载。');
    return {title:gallery.title,sourceURL:gallery.sourceURL,item:gallery.items[0]};
  }
  if (xSite(page)) {
    if (source.origin !== 'https://pbs.twimg.com' || !source.pathname.startsWith('/media/') || source.searchParams.get('name') !== 'orig') {
      throw new Error('未找到这张帖子图片的原图地址。');
    }
  }
  return {sourceURL,
    item:normalizedItem({kind:'image',url:source.href,format:'image',label:target.label || '图片'}),
    title:typeof target.title === 'string' ? target.title.slice(0,200) : '帖子图片'};
}

export async function resolveInlineVideo(target, senderURL, documentTarget) {
  const page = optionalURL(target?.pageURL);
  // Chrome can report the document's original URL after an in-page navigation.
  if (!page || page.origin !== mediaURL(senderURL).origin) throw new Error('页面来源已切换，请再点一次当前视频。');
  const direct = optionalURL(normalizeBaiduVideoURL(target.src,page.href));
  const title = typeof target.title === 'string' ? target.title.slice(0, 200) : '';
  const linked = optionalURL(target.postURL);
  const result = (item, name, sourceURL = cardSource(page,linked)) => ({item:normalizedItem(item), title:name || title || '帖子媒体', sourceURL});
  const watch = await watchResources(page,documentTarget,target);
  if (watch) {
    if (watch.selection) return result(watch.selection,watch.title);
    throw new Error(watch.hint || '请在工具栏选择该页提供的视频文件。');
  }

  if (/(^|\.)(?:youtube\.com|youtu\.be|pornhub\.com)$/.test(page.hostname)) {
    throw new Error('请在作品播放页选择对应的视频文件。');
  }

  const matched = await communityVideo(page,documentTarget,target);
  if (matched) return matched;
  if (page.origin === 'https://haokan.baidu.com' && linked?.origin === page.origin) {
    const [{result:items} = {}] = await chrome.scripting.executeScript({target:documentTarget,func:scanHaokanMedia,args:[linked.href]});
    if (items?.length === 1) return result(items[0],items[0].label,linked.href);
  }

  if (xSite(page)) {
    const mediaKey = xKey(optionalURL(target.poster)) || xKey(direct);
    const link = xPost(optionalURL(target.postURL));
    const outer = xPost(optionalURL(target.outerPostURL));
    const quoted = target.quoted === true;
    const anonymousQuote = quoted && (!link || link[1] === outer?.[1]);
    const post = (anonymousQuote ? outer : link) || (mediaKey && xPost(page));
    let ownerId = anonymousQuote ? null : link?.[1];
    if (post) {
      const record = await getXPostMedia(post[1]);
      if (!anonymousQuote) {
        const found = selectedXVideo(record, mediaKey, post[2], target.onlyVideo === true && !record?.quote);
        if (found) return found;
      }
      // Some quote cards expose only the outer permalink. Its public embed identifies the quoted post.
      if (record?.quote && (anonymousQuote || (!quoted && mediaKey && !post[2]))) {
        let quote = record.quote;
        ownerId = anonymousQuote ? quote.id : null;
        const playableCount = quote.items.filter(item => item.kind === 'video').length;
        if (!playableCount || playableCount < quote.videoCount) quote = await getXPostMedia(quote.id) || quote;
        const found = selectedXVideo(quote, mediaKey, null, anonymousQuote && target.onlyVideo === true);
        if (found) return found;
      }
    }
    const fallback = direct || (mediaKey && optionalURL(target.loadedURL));
    if (fallback?.origin === 'https://video.twimg.com' && (!mediaKey || xKey(fallback) === mediaKey) &&
        /\.(?:mp4|m3u8)$/i.test(fallback.pathname) && !/\/pl\/[^/]+\/|\/\d+(?:x\d+)?\/\d+\.mp4$/i.test(fallback.pathname)) {
      return result({kind:'video', url:fallback.href, label:'帖子视频'}, ownerId ? 'X 帖子 ' + ownerId : '',
        ownerId ? 'https://x.com/i/web/status/' + ownerId : page.origin);
    }
    throw new Error(ambiguous);
  }
  if (/(^|\.)bilibili\.com$/.test(page.hostname) && /^\/video\/(?:BV\w+|av\d+)(?:\/|$)/i.test(page.pathname) && target.biliMain === true) {
    const [{result:post} = {}] = await chrome.scripting.executeScript({target:documentTarget, func:scanPage});
    const current = optionalURL(post?.pageUrl);
    if (current?.origin !== page.origin || current.pathname.replace(/\/$/, '') !== page.pathname.replace(/\/$/, '') ||
        (current.searchParams.get('p') || '1') !== (page.searchParams.get('p') || '1')) {
      throw new Error('分 P 已切换，请在新的视频上重试。');
    }
    const live = await currentBiliVideo(documentTarget,target);
    if (live) return result(live.item, live.title);
    const item = post.items.find(it => it.kind === 'video' && it.audioUrl);
    if (item) return result(item, post.title);
    if (!direct || /\.m4s$/i.test(direct.pathname)) throw new Error('请刷新当前分 P，待播放器加载完整的画面和音轨后重试。');
  }
  if (/(^|\.)reddit\.com$/.test(page.hostname)) {
    const reddit = [direct, optionalURL(target.redditURL)].find(u => u?.origin === 'https://v.redd.it');
    const id = reddit?.pathname.match(/^\/([a-z\d]+)(?:\/|$)/i)?.[1];
    if (id) return result({kind:'video', url:new URL('/' + id + '/HLSPlaylist.m3u8', reddit).href, format:'hls', label:'帖子视频'});
  }
  if (page.origin === 'https://bsky.app' && !direct) {
    const url = linked?.origin === page.origin ? linked : page;
    const post = await blueskyMedia(url.href);
    const item = post?.items.find(it => it.kind === 'video');
    const poster = optionalURL(target.poster);
    const thumb = optionalURL(item?.thumbnail);
    const samePoster = poster && thumb && poster.origin === thumb.origin && poster.pathname === thumb.pathname;
    if (item && (samePoster || (!poster && linked?.origin === page.origin))) return result(item, post.title, url.href);
    throw new Error(ambiguous);
  }
  if (direct && !/\.(?:m4s|cmfv|cmfa)$/i.test(direct.pathname)) {
    return result({kind:'video', url:direct.href, label:typeof target.label === 'string' && target.label || '视频'});
  }
  if (target.genericPlayer && (!target.src || target.src.startsWith('blob:'))) {
    let stream = optionalURL(target.playerURL);
    if (!stream && target.src && documentTarget) {
      const [{result:source} = {}] = await chrome.scripting.executeScript({
        target:documentTarget, world:'MAIN', args:[{pageURL:page.href,src:target.src}],
        func:({pageURL,src}) => {
          if (location.href !== pageURL) return '';
          const matches = [...document.querySelectorAll('video')].filter(v => (v.currentSrc || v.src) === src);
          if (matches.length !== 1) return '';
          const [video] = matches;
          if (video.mediaKeys || video.srcObject) return '';
          const local = video.closest('.dplayer')?.dp;
          const dp = local?.video === video ? local : window.dp?.video === video ? window.dp : null;
          const raw = dp?.options?.video?.url || (window.art?.video === video && window.art.option?.url);
          return typeof raw === 'string' && raw && URL.canParse(raw,document.baseURI) ? new URL(raw,document.baseURI).href : '';
        }
      });
      stream = optionalURL(source);
    }
    const item = stream && resourceFromLink(stream.href,{label:target.label || '视频'});
    if (item?.kind === 'video') return result(item);
  }
  throw new Error('这个播放器没有提供可识别的完整视频地址。');
}
