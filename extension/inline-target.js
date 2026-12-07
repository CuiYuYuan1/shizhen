// Runs in the extension's isolated world. Capture the clicked media before an SPA can recycle it.
function shizhenNotePlayerURL(video) {
  if (location.origin !== 'https://www.xiaohongshu.com') return '';
  const id = location.pathname.match(/^\/(?:explore|discovery\/item|search_result)\/([a-f0-9]{24})\/?$/i)?.[1];
  if (!id || !video.closest('#noteContainer .xgplayer,.note-container .xgplayer') || video.closest('.note-item')) return '';
  const owner = video.closest('[data-note-id]')?.getAttribute('data-note-id');
  return owner && owner !== id ? '' : location.origin + location.pathname;
}

globalThis.shizhenInlineTarget = function (video) {
  if ((video instanceof HTMLImageElement || video instanceof HTMLVideoElement) && globalThis.shizhenBaiduSearch?.isSearchPage()) {
    return globalThis.shizhenBaiduSearch.targetFor(video);
  }
  if (video instanceof HTMLImageElement && location.origin === 'https://www.xiaohongshu.com' &&
      /^\/(?:explore|discovery\/item|search_result)\/[a-f0-9]{24}\/?$/i.test(location.pathname)) {
    return globalThis.shizhenNoteImages?.target(video) || null;
  }
  if (video.matches('img,audio,a,embed,object,iframe')) {
    const target = video instanceof HTMLImageElement ? imageTarget(video) : attachmentTarget(video);
    // Responsive images report density-corrected CSS pixels, even when currentSrc is the download.
    if (target?.kind === 'image' && video instanceof HTMLImageElement && target.src === video.currentSrc &&
        !video.srcset && !video.closest('picture')?.querySelector('source[srcset]')) {
      target.width = video.naturalWidth;
      target.height = video.naturalHeight;
    }
    if (target && !target.postURL) target.postURL = inlineCardLink(video);
    if (target) target.title = tiebaCardTitle(video) || target.title;
    return target;
  }
  if (!(video instanceof HTMLVideoElement) || !video.isConnected || video.mediaKeys || (video.srcObject && !shizhenNotePlayerURL(video))) {
    throw new Error('这个播放器没有可导出的视频文件。');
  }
  const src = video.currentSrc || video.src || video.querySelector('source[src]')?.src || '';
  const target = {pageURL:location.href, src, title:document.title.slice(0, 200), label:video.title.slice(0, 100)};
  const host = location.hostname;
  if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(host)) {
    const {owner, ownerOf, cardURL, permalink} = xCardTools(video);
    const outer = owner?.parentElement?.closest('article');
    target.quoted = Boolean(owner && (!owner.matches('article') || outer));
    if (target.quoted) target.outerPostURL = cardURL(outer);
    const attachment = video.closest('a[href*="/video/"]');
    target.postURL = (attachment && (!owner || owner.contains(attachment)) && permalink(attachment.href)) || cardURL(owner);
    target.onlyVideo = Boolean(owner && Array.from(owner.querySelectorAll('video')).filter(v => ownerOf(v) === owner).length === 1);
    const dialog = video.closest('[role="dialog"]');
    if (dialog && /\/video\/\d+\/?$/.test(location.pathname) && (!owner || owner === ownerOf(dialog))) {
      target.postURL = location.href;
    }
    const player = video.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]');
    target.poster = video.poster || player?.querySelector('img')?.src || '';
    const poster = URL.canParse(target.poster) && new URL(target.poster);
    const key = poster?.pathname?.match(/^\/(ext_tw_video|amplify_video|tweet_video)_thumb\/([\w-]+)(?:\/|\.|$)/);
    if (key && poster.hostname === 'pbs.twimg.com' && !/^https?:/.test(src)) {
      const prefix = 'https://video.twimg.com/' + key[1] + '/' + key[2];
      const loaded = globalThis.shizhenResourceLog?.names() || performance.getEntriesByType('resource').map(e => e.name);
      const urls = loaded.filter(name => name.startsWith(prefix + '/') || name.startsWith(prefix + '.'));
      target.loadedURL = urls.find(name => /\/pl\/[^/?]+\.m3u8(?:\?|$)/i.test(name)) ||
        urls.find(name => /\/vid\/(?:avc1\/)?\d+x\d+\/[^/?]+\.mp4(?:\?|$)|\/tweet_video\/[^/?]+\.mp4(?:\?|$)/i.test(name)) || '';
    }
  } else if (host === 'bsky.app') {
    target.postURL = inlineCardLink(video);
    target.poster = video.poster;
  } else if (/(^|\.)reddit\.com$/.test(host)) {
    target.postURL = inlineCardLink(video);
    let player;
    for (let node = video; node && !player; node = node.getRootNode().host) {
      player = node.closest('shreddit-player,reddit-video-player');
    }
    target.redditURL = player?.getAttribute('playback-hls') || player?.getAttribute('src') || player?.getAttribute('source-url') || '';
  } else if (/(^|\.)bilibili\.com$/.test(host)) {
    target.biliMain = Boolean(video.closest('.bpx-player-video-wrap,.bilibili-player-video-wrap'));
  } else if (host === 'www.xiaohongshu.com') {
    target.postURL = shizhenNotePlayerURL(video);
  } else if (host === 'haokan.baidu.com') {
    target.postURL = video.closest('a[href*="/v?"]')?.href || (location.pathname === '/v' ? location.href : '');
  } else if (['www.douyin.com','jingxuan.douyin.com','douyin.com'].includes(host)) {
    for (let card = video.parentElement; card; card = card.parentElement) {
      const id = [...card.classList].map(c => /^video_(\d{12,22})$/.exec(c)?.[1]).find(Boolean);
      if (id) { target.postURL = 'https://www.douyin.com/video/' + id; break; }
    }
    if (!target.postURL && /^\/video\/\d{12,22}\/?$/.test(location.pathname)) target.postURL = location.origin + location.pathname;
  } else if ((!src || src.startsWith('blob:')) &&
      !/(^|\.)(?:youtube\.com|youtu\.be|pornhub\.com|zhihu\.com)$/.test(host)) {
    target.genericPlayer = true;
    const configured = shizhenConfiguredPlayerURL(video);
    if (configured) target.playerURL = configured;
  }
  if (!target.postURL && communityFeedCard(video)) {
    target.postURL = inlineCardLink(video);
    target.title = tiebaCardTitle(video) || target.title;
  }
  return target;
};

// A container advertising a source must own only the selected video. The page's network history
// can contain preloads or a previous work even when there is just one player on screen.
function shizhenConfiguredPlayerURL(video) {
  const holder = video.closest('[data-config],[data-video],[data-m3u8],[data-mp4],[data-url],[data-src]');
  if (!holder || (holder !== video && holder.querySelectorAll('video').length !== 1)) return '';
  const candidates = [];
  for (const name of ['data-config','data-video']) {
    const raw = holder.getAttribute(name);
    if (!raw || !raw.trimStart().startsWith('{') || raw.length > 250000) continue;
    try {
      const config = JSON.parse(raw);
      candidates.push(config?.video?.url,config?.url,config?.src);
    } catch { /* Other components can use these attributes for unrelated data. */ }
  }
  for (const name of ['data-m3u8','data-mp4','data-url','data-src']) candidates.push(holder.getAttribute(name));
  for (const value of candidates) {
    if (typeof value !== 'string' || !value || !URL.canParse(value,document.baseURI)) continue;
    const url = new URL(value,document.baseURI);
    if (['http:','https:'].includes(url.protocol) && !url.username && !url.password &&
        /\.(?:m3u8|mp4|webm|mov|m4v|mkv)$/i.test(url.pathname)) return url.href;
  }
  return '';
}

function xCardTools(element) {
  const explicitQuote = '[data-testid="quoteTweet"],[data-slot="embedded-tweet-frame"]';
  const cardSelector = explicitQuote + ',div[role="link"]';
  function ownerOf(node) {
    const article = node.closest('article');
    for (let card = node.closest(cardSelector); card; card = card.parentElement?.closest(cardSelector)) {
      if (card.matches(explicitQuote)) return card;
      // The timeline also renders quotes as a clickable card with its own author/date and no href.
      if (article?.contains(card) && card.querySelector('time,[data-testid="User-Name"]') && card.querySelector(element.localName)) return card;
    }
    return article;
  }
  function permalink(raw) {
    if (!raw || !URL.canParse(raw, location.href)) return '';
    const u = new URL(raw, location.href);
    if (u.protocol !== 'https:' || u.username || u.password || !/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(u.host) ||
        !/^\/(?:\w+|i\/web)\/status(?:es)?\/\d{1,22}(?:\/video\/[1-9]\d*)?\/?$/i.test(u.pathname)) return '';
    return u.origin + u.pathname;
  }
  function cardURL(card) {
    if (!card) return '';
    const frame = card.matches('article') ? card.parentElement : card;
    if (frame?.matches('[role="link"],' + explicitQuote)) {
      const direct = permalink(frame.getAttribute('data-href')) ||
        permalink(frame.querySelector(':scope > a[aria-hidden="true"][tabindex="-1"][href]')?.href);
      if (direct) return direct;
    }
    for (const date of card.querySelectorAll('time,a[data-base-ui-tooltip-trigger][href*="/status"]')) {
      if (ownerOf(date) !== card) continue;
      const link = permalink(date.closest('a[href]')?.href);
      if (link) return link;
    }
    return '';
  }
  return {owner:ownerOf(element), ownerOf, cardURL, permalink};
}

function tiebaCardTitle(element) {
  if (!['tieba.baidu.com','c.tieba.baidu.com'].includes(location.host)) return '';
  return element.closest('.thread-card')?.querySelector('.thread-title')?.textContent.trim().slice(0,200);
}

function communityFeedCard(element) {
  const {host,pathname} = location;
  if (['tieba.baidu.com','c.tieba.baidu.com'].includes(host) && !pathname.startsWith('/p/')) {
    return element.closest('.j_thread_list,.threadlist_li,#thread_list > li,.thread-item,.thread-card,.feed-item,article,[role="article"]');
  }
  if (host === 'www.zhihu.com' && !/^\/(?:question|answer|zvideo|pin)\//.test(pathname)) {
    return element.closest('.TopstoryItem,.List-item,.SearchResult-Card,.ExploreSpecialCard,article,[role="article"]') || element.closest('.ContentItem');
  }
  return null;
}

function inlineCardLink(element) {
  const host = location.hostname;
  const card = communityFeedCard(element);
  if (card) {
    const posts = new Set();
    for (const node of card.querySelectorAll('meta[itemprop="url"],.thread-content-link[href],.j_th_tit[href],.threadlist_title a[href],.ContentItem-title a[href],.ExploreSpecialCard-title[href],h2 a[href],h3 a[href]')) {
      if (communityFeedCard(node) !== card) continue;
      const raw = node.href || node.content;
      if (!raw || !URL.canParse(raw,document.baseURI)) continue;
      const link = new URL(raw,document.baseURI);
      if (link.username || link.password || link.protocol !== 'https:' || link.port) continue;
      const tieba = host !== 'www.zhihu.com' && link.origin === location.origin && /^\/p\/\d{1,22}\/?$/.test(link.pathname);
      const zhihu = host === 'www.zhihu.com' && (
        (link.origin === location.origin && /^\/(?:question\/\d+\/answer|answer|zvideo|pin|special)\/\d{1,22}\/?$/.test(link.pathname)) ||
        (link.origin === 'https://zhuanlan.zhihu.com' && /^\/p\/\d{1,22}\/?$/.test(link.pathname)));
      if (tieba || zhihu) posts.add(link.origin + link.pathname.replace(/\/$/,''));
    }
    if (posts.size === 1) return [...posts][0];
  }
  if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(host)) {
    const {owner, cardURL} = xCardTools(element);
    const quote = owner && (!owner.matches('article') || owner.parentElement?.closest('article'));
    return cardURL(owner) || (quote ? location.origin : '');
  }
  if (host === 'bsky.app') {
    const boundary = 'article,[data-testid^="feedItem-"],[data-testid^="postThreadItem-"],[data-testid*="quote" i]';
    const owner = element.closest(boundary);
    const links = owner ? [owner, ...owner.querySelectorAll('a[href*="/post/"]')] : [];
    const posts = new Set(links.filter(a => a.matches('a[href*="/post/"]') && a.closest(boundary) === owner)
      .map(a => a.href.split(/[?#]/)[0].replace(/\/$/, '')));
    const link = element.closest('a[href*="/post/"]')?.href || (posts.size === 1 ? [...posts][0] : '');
    return link || (owner?.matches('[data-testid*="quote" i]') ? location.origin : '');
  }
  if (/(^|\.)reddit\.com$/.test(host)) {
    for (let node = element; node; node = node.getRootNode().host) {
      const post = node.closest('shreddit-post,.thing.link');
      if (!post) continue;
      const id = [post.id, post.getAttribute('post-id'), post.dataset.fullname].map(s => s?.match(/^t3_([a-z0-9]+)$/i)?.[1]).find(Boolean);
      const link = post.getAttribute('permalink') || post.querySelector('a.comments')?.href;
      if (id) return location.origin + '/comments/' + id;
      if (link && URL.canParse(link,location.href)) return new URL(link,location.href).href;
      break;
    }
  }
  return '';
}

function attachmentTarget(el) {
  if (!el.isConnected || !globalThis.shizhenLinks) return null;
  const audio = el instanceof HTMLAudioElement;
  const anchor = el instanceof HTMLAnchorElement;
  let raw, mime = (el.getAttribute('type') || '').slice(0,180);
  const download = anchor && el.hasAttribute('download');
  const name = anchor ? (el.download || (download && el.title) || '').slice(0,1024) : '';
  let label = (el.getAttribute('aria-label') || (anchor ? el.textContent.trim() : '') || el.title || '').slice(0,160);
  if (audio) {
    if (el.mediaKeys || el.srcObject) return null;
    const sources = Array.from(el.querySelectorAll(':scope > source[src]'));
    raw = el.currentSrc || (el.getAttribute('src')?.trim() && el.src);
    const source = raw ? sources.find(s => s.src === raw) :
      sources.find(s => s.getAttribute('src')?.trim() && (!s.type || el.canPlayType(s.type)) &&
        (!s.media || matchMedia(s.media).matches));
    raw ||= source?.src;
    if (source?.type) mime = source.type.slice(0,180);
  } else if (anchor) {
    if (!el.getAttribute('href')?.trim().split('#')[0] || el.closest('audio,video')) return null;
    if (el.matches('.thread-content-link') && communityFeedCard(el)?.matches('.thread-card')) return null;
    raw = el.href;
    if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.hostname) &&
        URL.canParse(raw) && new URL(raw).hostname === 't.co' && /^https?:\/\//i.test(el.title)) {
      raw = el.title;
      if (label === raw) label = '';
    }
  } else {
    raw = el.getAttribute(el.localName === 'object' ? 'data' : 'src');
  }
  if (!raw?.trim() || !URL.canParse(raw, document.baseURI)) return null;
  let src;
  try { src = globalThis.shizhenLinks.mediaURL(new URL(raw, document.baseURI).href).href; }
  catch { return null; }
  const item = globalThis.shizhenLinks.resourceFromLink(src,{name,mime,label,download});
  if (item?.format === 'svg' && !download && (!label && el.querySelector('img,svg') ||
      el.closest('nav,footer,[role="navigation"],[class~="icon" i],[class~="logo" i],[aria-hidden=true]'))) return null;
  // The player can already be streaming from a URL whose type is only present in HTTP headers.
  const opaqueAudio = audio && !item && (!mime || /^(?:application|binary)\/octet-stream(?:\s*;|$)/i.test(mime));
  if (!opaqueAudio && (!item || (audio && item.kind !== 'audio'))) return null;
  if (item?.kind === 'image' || item?.kind === 'video') {
    if (el.closest('nav,footer,[role="navigation"],[class~="logo" i],[class~="icon" i],[class*="avatar" i]')) return null;
    if (anchor && item.kind === 'image' && [...el.querySelectorAll('img')].some(img=>imageTarget(img)?.src === src)) return null;
    if (anchor && item.kind === 'video' && [...el.querySelectorAll('video')].some(v=>(v.currentSrc || v.src) === src)) return null;
  }
  return {kind:item?.kind || 'audio', src, mime, name, download, attachment:true, label:item?.label || label || '音频',
    format:item?.format || '', sourceName:item?.sourceName || '', audioPlayer:audio, pageURL:location.href, title:document.title.slice(0,200)};
}

// Some X carousels place the photo link above the image in a sibling stacking layer.
globalThis.shizhenInlineImageLink = function (image) {
  const enclosing = image.closest('a[href]');
  if (enclosing || !/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.hostname)) return enclosing;
  for (let box = image.parentElement; box && !box.matches('article,[role="dialog"],body'); box = box.parentElement) {
    const links = box.querySelectorAll(':scope > a[href*="/photo/"]');
    if (links.length === 1 && box.querySelectorAll('img').length === 1) return links[0];
  }
  return null;
};

function imageTarget(image) {
  if (!image.isConnected || !image.complete || !image.naturalWidth) return null;
  if (image.closest('video,shreddit-player,reddit-video-player,[data-testid="videoPlayer"],[data-testid="videoComponent"],.bpx-player-container,.bilibili-player,aside,footer,[role="complementary"],[data-testid*="avatar" i],[class~="avatar" i],[class~="emoji" i],[class~="sidebar" i]')) return null;

  function url(raw) {
    if (!raw || !URL.canParse(raw, document.baseURI)) return null;
    const candidate = new URL(raw, document.baseURI);
    return /^https?:$/.test(candidate.protocol) && !candidate.username && !candidate.password ? candidate : null;
  }
  const shown = url(image.currentSrc || image.src) || url(image.dataset.src);
  if (!shown) return null;
  const link = globalThis.shizhenInlineImageLink(image);
  const navigation = image.closest('nav,[role="navigation"]');
  const xSite = /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.hostname);
  if (xSite) {
    if (shown.origin !== 'https://pbs.twimg.com' || !shown.pathname.startsWith('/media/')) return null;
    if (!image.closest('article,[role="dialog"],[data-testid="tweetPhoto"],a[href*="/photo/"]')) return null;
    shown.pathname = shown.pathname.replace(/:(?:small|medium|large|orig|thumb|\d+x\d+)$/i,'');
    shown.searchParams.set('name','orig');
    const photoLink = url(link?.href);
    const attachment = photoLink?.origin === location.origin && photoLink.pathname.match(/^\/(?:\w+|i\/web)\/status(?:es)?\/(\d{1,22})\/photo\/([1-9]\d*)\/?$/i);
    // X wraps post galleries in a navigation region for the previous/next controls.
    if (navigation && !(attachment && image.closest('article[data-testid="tweet"] :is(nav,[role="navigation"]) [data-testid="ScrollSnap-List"]'))) return null;
    return {kind:'image', pageURL:location.href, src:shown.href, sourceQuality:'original', postURL:attachment ? photoLink.href : '',
      title:attachment ? 'X 帖子 ' + attachment[1] : 'X 图片',
      label:attachment ? '附件 ' + attachment[2] + ' · 帖子图片' : shown.pathname.split('/').pop().split(/[.:]/)[0] || '帖子图片'};
  }
  if (navigation) return null;
  if (!image.closest('article,main,[role="main"],figure,picture,.cooked,shreddit-post,[slot="post-media-container"],[role="dialog"]') && !communityFeedCard(image) &&
      !document.contentType.startsWith('image/')) return null;
  if (/\/(?:avatars?|profile_images|emojis?|icons?|logos?)\//i.test(shown.pathname) ||
      /\.(?:svgz?|ico)$/i.test(shown.pathname) || image.closest('header,[class~="logo" i],[class~="recommendations" i]')) return null;
  if (Math.max(image.naturalWidth,image.width) < 120 || Math.max(image.naturalHeight,image.height) < 72) return null;
  const linked = url(link?.href);
  const imageExt = /\.(?:jpe?g|png|gif|webp|avif|bmp|tiff?|heic|heif)$/i;
  const original = url(image.dataset.original) || url(image.dataset.fullresSrc);
  let full = linked && imageExt.test(linked.pathname) ? linked : original || url(image.dataset.actualsrc);
  if (!full) {
    const sets = [...Array.from(image.closest('picture')?.querySelectorAll('source[srcset]') || [], s => s.srcset), image.srcset, image.getAttribute('data-srcset')];
    for (const set of sets) {
      if (!set) continue;
      const candidates = Array.from(set.matchAll(/(?:^|,\s*)(\S+?)\s+(\d+(?:\.\d+)?)(?:w|x)\s*(?=,|$)/g),
        m => ({url:url(m[1]), weight:Number(m[2])})).filter(c => c.url);
      // Preserve the displayed picture's art direction/format, even with multiple source sets.
      if (candidates.some(c => c.url.href === shown.href)) {
        full = candidates.sort((a,b) => b.weight - a.weight)[0].url;
        break;
      }
    }
  }
  let sourceQuality;
  if (full && full.href === original?.href) sourceQuality = 'original';
  else if (full && full.href !== shown.href) sourceQuality = 'candidate';
  full ||= url(image.dataset.src) || shown;
  return {kind:'image', pageURL:location.href, src:full.href, sourceQuality, title:document.title.slice(0,200),
    label:(image.alt || full.pathname.split('/').pop()?.replace(/\.[a-z0-9]+$/i,'') || '图片').slice(0,100)};
}
