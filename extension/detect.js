// Chrome serializes this function for execution in the active tab's isolated world.
export function scanPage(suffixes = [], allowedFrames) {
  const pageUrl = location.href;
  const site = location.hostname.toLowerCase();
  const isX = /^(?:[\w-]+\.)?(?:x|twitter)\.com$/.test(site);
  const tiebaFeed = /^(?:c\.)?tieba\.baidu\.com$/.test(site) && /^\/(?:$|index\.html$|(?:f|index|home|hottopic)(?:\/|$))/.test(location.pathname);
  const isReddit = /^(?:[\w-]+\.)?reddit\.com$/.test(site);
  const supportsGenericPlayers = hostname => !/(^|\.)(?:x\.com|twitter\.com|reddit\.com|bsky\.app|bilibili\.com|douyin\.com|xiaohongshu\.com|zhihu\.com|baidu\.com|youtube\.com|youtube-nocookie\.com|youtu\.be|pornhub\.com)$/.test(hostname);
  const genericPlayerSite = supportsGenericPlayers(site);
  if (allowedFrames && (!genericPlayerSite || !allowedFrames.includes(pageUrl))) return null;
  const frameURLs = [];
  const items = new Map();
  const resources = [];
  const seenResources = new Set();
  const postId = path => path?.match(/\/status(?:es)?\/(\d+)(?:[/?#]|$)/)?.[1];
  const xPageId = isX ? postId(location.pathname) : null;
  function decodePath(raw) {
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  function url(value, base = document.baseURI) {
    if (!value || typeof value !== 'string') return null;
    try {
      const u = new URL(value, base);
      return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u : null;
    } catch { return null; }
  }
  function format(u, mime = '') {
    if (!u) return '';
    if (/mpegurl/i.test(mime)) return 'hls';
    const value = ((mime || '').split('/')[1] || u.searchParams.get('format') || decodePath(u.pathname).match(/\.([a-z\d]+)(?::\w+)?$/i)?.[1] || '').toLowerCase().split(';')[0];
    return ({ jpg: 'jpeg', jpe:'jpeg', tif:'tiff', m3u8: 'hls', quicktime: 'mov',
      'x-matroska':'mkv', matroska:'mkv', 'x-m4v':'m4v' })[value] || value;
  }
  const imageFormats = new Set(['jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'tiff','heic','heif']);
  const videoFormats = new Set(['mp4', 'hls', 'mov', 'webm', 'm4v','mkv']);
  const excluded = 'aside,nav,footer,[role="navigation"],[role="complementary"],.sidebar,.sidebar-container,.recommendations,.recommend-list';
  // The extension classifies these hints after injection. Never request a linked page merely to inspect it.
  function collectLinks(container, belongs = () => true) {
    if (!container) return;
    const knownSuffix = raw => {
      const ext = raw?.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      return ext && (!suffixes.length || suffixes.includes(ext));
    };
    const nodes = container.querySelectorAll('a[href],audio[src],audio source[src],object[data],embed[src],iframe[src]');
    for (const el of nodes) {
      if (resources.length >= 160) break;
      if (el.closest(excluded) || !belongs(el)) continue;
      if (tiebaFeed && el.matches('a.thread-content-link')) continue;
      const audio = el.closest('audio');
      const anchor = el.localName === 'a';
      if (anchor && !el.getAttribute('href')?.trim().split('#')[0]) continue;
      let u = url(anchor ? el.href : el.getAttribute('src') || el.getAttribute('data'));
      if (!u || u.href.length > 16384) continue;
      const hint = el.getAttribute('title') || '';
      if (isX && anchor && u.hostname === 't.co' && /^https?:\/\//i.test(hint)) u = url(hint) || u;
      const mime = (el.getAttribute('type') || '').slice(0,180);
      const download = anchor && el.hasAttribute('download');
      const name = (el.getAttribute('download') || (download && knownSuffix(hint) ? hint : '')).slice(0,1024);
      const label = (audio?.title || (anchor ? el.textContent?.trim() : '') || (isX && u.href === hint ? '' : hint) || '').slice(0,160);
      if (!download && /\.svg$/i.test(u.pathname) && (!label && el.querySelector('img,svg') ||
          el.closest('[class~="icon" i],[class~="logo" i],[aria-hidden=true]'))) continue;
      // The final classifier validates filename parameters and rejects navigation pages.
      const queryFile = [...u.searchParams].some(([key,value]) =>
        key.toLowerCase() === 'response-content-disposition' ||
        (/^(filename|file|name|download|attachment)$/i.test(key) && knownSuffix(value)) ||
        (/^(format|ext)$/i.test(key) && suffixes.includes(value.toLowerCase())));
      if (!mime && !queryFile && !download && ![name,label,decodePath(u.pathname)].some(knownSuffix)) continue;
      const kind = audio ? 'audio' : '';
      const key = JSON.stringify([u.href,name,mime,kind,download]);
      if (seenResources.has(key)) continue;
      seenResources.add(key);
      resources.push({url:u.href, mime, name, label, kind,download});
    }
  }
  function add(kind, source, options = {}) {
    const u = url(source);
    if (!u || items.size >= 80 || items.has(u.href)) return;
    const type = options.format || format(u);
    if (!(kind === 'image' && type === 'image') && !(kind === 'image' ? imageFormats : videoFormats).has(type)) return;
    const item = { kind, url: u.href, format: type, label: String(options.label || (kind === 'video' ? '视频' : '图片')).slice(0, 100) };
    if (options.sourceQuality) item.sourceQuality = options.sourceQuality;
    if (options.audioUrl) item.audioUrl = options.audioUrl;
    if (url(options.thumbnail)) item.thumbnail = url(options.thumbnail).href;
    if (options.width > 0 && options.height > 0) {
      item.width = options.width;
      item.height = options.height;
    }
    items.set(u.href, item);
  }
  function visiblePost(els, feedSelector) {
    let best, maxHeight = 0;
    for (const el of els) {
      if (el.closest(excluded) || (feedSelector && el.parentElement?.closest(feedSelector))) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.right <= 0 || r.left >= innerWidth) continue;
      const height = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      if (height > maxHeight) { best = el; maxHeight = height; }
    }
    return best;
  }
  function ownsXNode(node, root) {
    if (root.matches('article') && node.closest('article') !== root) return false;
    const explicit = '[data-testid="quoteTweet"],[data-slot="embedded-tweet-frame"]';
    const selector = explicit + ',div[role="link"]';
    for (let card = node.closest(selector); card && card !== root && root.contains(card); card = card.parentElement?.closest(selector)) {
      if (card.matches(explicit) || card.querySelector('time,[data-testid="User-Name"]')) return false;
    }
    return true;
  }
  function articleId(el) {
    for (const marker of el.querySelectorAll('time,a[data-base-ui-tooltip-trigger][href*="/status"]')) {
      if (!ownsXNode(marker,el)) continue;
      const link = url(marker.closest('a[href]')?.href);
      const id = link && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(link.host) && postId(link.pathname);
      if (id) return id;
    }
  }
  function decodedImageSize(img, href) {
    // Responsive images can report density-corrected CSS pixels even for the same URL.
    if (img.complete && img.currentSrc === href && !img.srcset && !img.closest('picture')?.querySelector('source[srcset]')) {
      return {width:img.naturalWidth,height:img.naturalHeight};
    }
  }
  function xPhoto(img) {
    const u = url(img.currentSrc || img.src);
    if (!u || u.hostname !== 'pbs.twimg.com' || !u.pathname.startsWith('/media/')) return;
    if (img.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"], video')) return;
    const preview = u.href;
    u.pathname = u.pathname.replace(/:(?:small|medium|large|orig|thumb|\d+x\d+)$/i, '');
    u.searchParams.set('name', 'orig');
    add('image', u.href, { format: format(u) || 'jpeg', label: img.alt === 'Image' ? '图片' : img.alt, thumbnail: preview,
      sourceQuality:'original', ...decodedImageSize(img,u.href) });
  }
  function xKey(u) {
    const m = u?.pathname.match(/^\/(ext_tw_video|amplify_video|tweet_video)(?:_thumb)?\/([\w-]+)(?:\/|\.|$)/);
    return m ? m[1] + '/' + m[2] : '';
  }
  function xVideo(el, resources) {
    const poster = url(el.poster || el.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]')?.querySelector('img')?.src);
    const key = xKey(poster);
    const choices = [];
    for (const src of [el.currentSrc, el.getAttribute('src'), ...Array.from(el.querySelectorAll('source[src]'), s => s.src)]) {
      const u = url(src);
      if (u && u.hostname === 'video.twimg.com' && videoFormats.has(format(u))) choices.push([u, 1]);
    }
    for (const u of resources) {
      if (!key || xKey(u) !== key) continue;
      // X's per-resolution playlists may omit audio; prefer its master playlist.
      if (/\/pl\/[^/]+\.m3u8$/i.test(u.pathname)) choices.push([u, 3]);
      else if (/\/vid\/(?:avc1\/)?\d+x\d+\/[\w-]+\.mp4$|^\/tweet_video\/[\w-]+\.mp4$/i.test(u.pathname))
        choices.push([u, 2]);
    }
    const pixels = u => Number(u.pathname.match(/\/(\d+)x\d+\//)?.[1] || 0);
    choices.sort((a,b) => b[1] - a[1] || pixels(b[0]) - pixels(a[0]));
    const best = choices[0]?.[0];
    if (best) {
      const dimensions = format(best) === 'mp4' && best.pathname.match(/\/(\d+)x(\d+)\//);
      add('video', best.href, {label:'帖子视频',thumbnail:poster?.href,width:Number(dimensions?.[1]),height:Number(dimensions?.[2])});
    }
  }
  if (isX) {
    const articles = document.querySelectorAll('article[data-testid="tweet"], article[role="article"], article');
    const article = xPageId ? Array.from(articles).find(el => articleId(el) === xPageId) : visiblePost(articles);
    const xPostId = xPageId || (article && articleId(article));
    let root = article;
    if (xPageId && /\/(photo|video)\/\d+/.test(location.pathname)) root = document.querySelector('[role="dialog"]') || root;
    if (root) {
      const own = node => ownsXNode(node,root);
      // The content script's log outlives the 250-entry timeline buffer on a long timeline.
      const loaded = globalThis.shizhenResourceLog?.names() || performance.getEntriesByType('resource').map(e => e.name);
      const resources = loaded.map(name => url(name)).filter(u => u?.hostname === 'video.twimg.com');
      for (const img of root.querySelectorAll('img')) {
        const attachment = img.closest('a[href*="/photo/"]');
        if (own(img) && (!attachment || !xPostId || postId(url(attachment.href)?.pathname) === xPostId)) xPhoto(img);
      }
      for (const v of root.querySelectorAll('video')) if (own(v)) xVideo(v, resources);
      collectLinks(root,own);
    }
    return { pageUrl, sourceURL:xPostId ? 'https://x.com/i/web/status/' + xPostId : pageUrl, isFeed:!xPageId,
      title: (article?.querySelector('[data-testid="tweetText"]')?.textContent || document.title).trim(), items: [...items.values()], resources, xPostId,
      hint: items.size && !root?.querySelector('video[src^="blob:"]') ? '' : '打开单条帖子；视频可先播放几秒，再重新识别。' };
  }

  if (/(^|\.)bilibili\.com$/.test(site) && /^\/video\/(BV\w+|av\d+)(?:\/|$)/i.test(location.pathname)) {
    const current = new URL(pageUrl);
    const initial = url(performance.getEntriesByType('navigation')[0]?.name);
    const videoPage = u => u.pathname.replace(/\/$/, '') + '?p=' + (u.searchParams.get('p') || '1');
    const cover = url(document.querySelector('meta[property="og:image"]')?.content);
    if (!initial || videoPage(initial) === videoPage(current)) {
      for (const script of document.querySelectorAll('script:not([src])')) {
        const raw = script.textContent.trim();
        if (!/^(?:window\.)?__playinfo__\s*=/.test(raw)) continue;
        let data;
        try { data = JSON.parse(raw.substring(raw.indexOf('=') + 1).trim().replace(/;$/, '')).data; }
        catch { continue; }
        if (!data || data.is_drm || !Array.isArray(data.dash?.video) || !Array.isArray(data.dash?.audio)) continue;
        function tracks(list, kind) {
          return list.flatMap(t => {
            const u = url(t?.baseUrl || t?.base_url);
            if (!u || u.protocol !== 'https:' || !/(^|\.)(bilivideo\.(com|cn|net)|bilibili\.com)$/.test(u.hostname) || t.drm || t.is_drm) return [];
            const mime = t.mimeType || t.mime_type || '';
            if (mime && mime !== kind + '/mp4') return [];
            return [{t, url:u.href}];
          });
        }
        const compatible = (t, kind) => Number(kind === 'video' ? /^avc/i.test(t.codecs) || t.codecid === 7 : /^mp4a/i.test(t.codecs));
        const area = t => (Number(t.width) || 0) * (Number(t.height) || 0);
        const video = tracks(data.dash.video,'video').sort((a,b) => area(b.t) - area(a.t) || compatible(b.t,'video') - compatible(a.t,'video') || (b.t.bandwidth || 0) - (a.t.bandwidth || 0))[0];
        const audio = tracks(data.dash.audio,'audio').sort((a,b) => compatible(b.t,'audio') - compatible(a.t,'audio') || (b.t.bandwidth || 0) - (a.t.bandwidth || 0))[0];
        if (video && audio) add('video',video.url,{format:'mp4',audioUrl:audio.url,label:'投稿视频',thumbnail:cover?.href,width:Number(video.t.width),height:Number(video.t.height)});
        if (items.size) break;
      }
    }
    if (cover && /(^|\.)hdslb\.com$/.test(cover.hostname)) add('image',cover.href,{label:'投稿封面',thumbnail:cover.href});
    collectLinks(document.querySelector('#v_desc,.video-desc-container'));
    return { pageUrl, title:document.title.trim(), items:[...items.values()], resources, hint:[...items.values()].some(item=>item.kind==='video') ? '' : '请刷新当前分 P 后再识别；页面需同时提供可用的音轨和画面。' };
  }

  const redditId = location.pathname.match(/\/(?:comments|gallery)\/([a-z0-9]+)(?:\/|$)/i)?.[1]?.toLowerCase();
  function redditRoot() {
    const posts = document.querySelectorAll('shreddit-post, .thing.link');
    if (!redditId) return visiblePost(posts);
    return Array.from(posts).find(el => [el.id, el.getAttribute('post-id'), el.dataset.fullname].some(id => id?.replace(/^t3_/, '').toLowerCase() === redditId)) ||
      Array.from(posts).find(el => el.getAttribute('permalink')?.split('/comments/')[1]?.split('/')[0] === redditId);
  }
  const main = document.querySelector('main,[role="main"]') || document.body;
  const zhihuFeed = site === 'www.zhihu.com' && /^\/(?:$|(?:follow|hot|search|explore|topic|collection|people|org)(?:\/|$))/.test(location.pathname);
  let feedSelector = tiebaFeed ? '.j_thread_list,.threadlist_li,#thread_list > li,.thread-item,.thread-card,.feed-item' :
    zhihuFeed ? '.TopstoryItem,.List-item,.SearchResult-Card,.ExploreSpecialCard' : '';
  if (feedSelector && !main.querySelector(feedSelector)) feedSelector = zhihuFeed ? '.ContentItem,article,[role="article"]' : 'article,[role="article"]';
  const article = feedSelector ? visiblePost(main.querySelectorAll(feedSelector),feedSelector) : isReddit ? redditRoot() :
    (document.querySelector('#post_1 .cooked') || visiblePost(main.querySelectorAll('article')) || main.querySelector('article'));
  const root = article || (isReddit || feedSelector ? null : main);
  const mediaRoots = root ? [root] : [];
  if (isReddit && root) {
    for (const el of root.querySelectorAll('shreddit-player, shreddit-gallery-carousel, faceplate-carousel, reddit-video-player')) {
      if (el.shadowRoot) mediaRoots.push(el.shadowRoot);
    }
  }
  const imgSrc = x => x?.currentSrc || x?.getAttribute('src');
  function belongs(node) {
    if (feedSelector) return node.closest(feedSelector) === article;
    if (site === 'bsky.app' && /^\/profile\/[^/]+\/post\//.test(location.pathname)) {
      const selector = 'article,[data-testid^="postThreadItem-"],[data-testid^="feedItem-"],[data-testid*="quote" i]';
      const owner = node.closest(selector);
      return !!owner && Array.from(owner.querySelectorAll('a[href*="/post/"]')).some(a =>
        a.closest(selector) === owner && url(a.href)?.pathname === location.pathname);
    }
    if (isReddit && node.closest('shreddit-post,.thing.link') && node.closest('shreddit-post,.thing.link') !== article) return false;
    const owner = node.closest('article');
    return !article?.matches('article') || !owner || owner === article;
  }
  function redditVideo(value, thumbnail) {
    const u = url(value);
    if (u?.hostname !== 'v.redd.it') return false;
    const id = u.pathname.match(/^\/([a-z0-9]+)(?:\/|$)/i)?.[1];
    if (!id) return false;
    const hls = format(u) === 'hls' ? u : new URL('/' + id + '/HLSPlaylist.m3u8', u.origin);
    add('video', hls.href, { format:'hls', label:'帖子视频', thumbnail });
    return true;
  }
  if (isReddit && root) redditVideo(root.getAttribute('content-href') || root.dataset.url, imgSrc(root.querySelector('[slot="full-post-link"] img, [slot="post-media-container"] img')));

  function bestSrcset(img) {
    const picture = img.closest('picture');
    const source = picture && Array.from(picture.querySelectorAll('source[srcset]')).find(s => !s.media || matchMedia(s.media).matches);
    const set = source?.srcset || img.srcset || img.getAttribute('data-srcset') || '';
    const choices = Array.from(set.matchAll(/(?:^|,\s*)(\S+?)\s+(\d+(?:\.\d+)?)(w|x)\s*(?=,|$)/g),
      m => [m[1], Number(m[2])]);
    return choices.sort((a, b) => b[1] - a[1])[0]?.[0];
  }
  function genericImage(img) {
    if (img.closest(excluded + ',[class*="avatar" i],[class*="emoji" i],[class~="icon" i],[class~="logo" i],shreddit-player,reddit-video-player,video')) return;
    if (tiebaFeed && article?.matches('.thread-card') && !img.closest('.thread-image')) return;
    const shown = url(imgSrc(img));
    const hasMediaSlot = !!img.closest('[slot="post-media-container"],shreddit-gallery-carousel,figure,picture,.lightbox-wrapper');
    const original = url(img.closest('a[href]')?.href);
    let full = imageFormats.has(format(original)) ? original : null;
    if (isReddit && original?.hostname.endsWith('reddit.com') && original.pathname === '/media') {
      const decoded = url(original.searchParams.get('url'));
      if (decoded?.hostname === 'i.redd.it') full = decoded;
    }
    const declared = url(img.dataset.original) || url(img.dataset.fullresSrc);
    full ||= declared || url(img.dataset.actualsrc) || url(bestSrcset(img));
    let sourceQuality;
    if (full && full.href === declared?.href) sourceQuality = 'original';
    else if (full && full.href !== shown?.href) sourceQuality = 'candidate';
    full ||= url(img.dataset.src) || shown;
    if (!full || /\/(?:avatars?|profile_images|emojis?|icons?|logos?)\//i.test(full.pathname)) return;
    if (isReddit && full.hostname === 'preview.redd.it') {
      const name = full.pathname.match(/(?:^\/|-v0-)([a-z\d]{10,15}\.(?:jpe?g|png|gif|webp))$/i)?.[1];
      if (name) {
        full = new URL('https://i.redd.it/' + name);
        sourceQuality = 'candidate';
      }
    }
    const width = Math.max(img.naturalWidth, img.width, Number(img.getAttribute('width')) || 0);
    const height = Math.max(img.naturalHeight, img.height, Number(img.getAttribute('height')) || 0);
    const encoded = format(full);
    if (['svg','ico'].includes(encoded)) return;
    const explicit = imageFormats.has(encoded) && !img.closest('button,[role="button"],[role="banner"]') &&
      (Math.min(width,height) >= 48 || (Math.min(width,height) >= 16 && Boolean(img.alt.trim())));
    if (!hasMediaSlot && !explicit && width && height && (width < 80 || height < 64)) return;
    if (!article && !hasMediaSlot && !explicit && (!width || !height || width < 180 || height < 100)) return;
    add('image', full.href, { format: imageFormats.has(encoded) ? encoded : 'image', label:img.alt, thumbnail:shown?.href || full.href,
      sourceQuality, ...decodedImageSize(img,full.href) });
  }
  function backgroundImage(el) {
    if (!belongs(el) || el.closest(excluded + ',button,[role="button"],[class~="logo" i],[class~="icon" i]') ||
        el.querySelector('img,video') || !el.checkVisibility({visibilityProperty:true,opacityProperty:true})) return;
    const box = el.getBoundingClientRect();
    if (box.width < 72 || box.height < 56) return;
    const bg = getComputedStyle(el).backgroundImage;
    const match = /^url\(["']?(.+?)["']?\)$/.exec(bg);
    const src = url(match?.[1]);
    if (!src) return;
    const type = format(src);
    if (!imageFormats.has(type) && !(el.matches('[role="img"]') && !type)) return;
    add('image',src.href,{format:type || 'image',thumbnail:src.href,label:el.getAttribute('aria-label') || el.title});
  }
  for (const container of mediaRoots) {
    if (isReddit) {
      for (const el of container.querySelectorAll('shreddit-player,reddit-video-player')) {
        for (const field of ['playback-hls', 'src', 'source-url']) {
          if (redditVideo(el.getAttribute(field), el.getAttribute('poster'))) break;
        }
      }
    }
    for (const el of container.querySelectorAll('video')) {
      if (el.closest(excluded) || !belongs(el) || el.mediaKeys || el.srcObject) continue;
      const sources = [...el.querySelectorAll('source[src]')].map(s => [s.src, s.type]);
      sources.push([el.currentSrc,el.getAttribute('type')], [el.getAttribute('src'),el.getAttribute('type')]);
      for (const [src, mime] of sources) {
        const u = url(src);
        if (!u || (isReddit && redditVideo(u.href, el.poster))) continue;
        const type = format(u, mime);
        const playing = type !== 'hls' && el.readyState >= HTMLMediaElement.HAVE_METADATA && u.href === el.currentSrc;
        add('video', u.href, {format:type,label:el.title,thumbnail:el.poster,
          ...(playing && {width:el.videoWidth,height:el.videoHeight})});
      }
    }
    if (genericPlayerSite) {
      for (const node of container.querySelectorAll('[data-config],[data-video],[data-m3u8],[data-mp4],[data-url],[data-src]')) {
        if (node.closest(excluded) || !belongs(node)) continue;
        const players = node.matches('video') ? [node] : node.querySelectorAll('video');
        if (players.length > 1 || players[0]?.mediaKeys || players[0]?.srcObject) continue;
        const candidates = [];
        let poster = players[0]?.poster;
        for (const attr of ['data-config','data-video']) {
          const raw = node.getAttribute(attr);
          if (!raw || raw.length > 65536) continue;
          try {
            const cfg = JSON.parse(raw);
            candidates.push(cfg?.video?.url,cfg?.url,cfg?.src);
            poster ||= cfg?.video?.pic || cfg?.video?.poster || cfg?.pic || cfg?.poster;
          } catch { /* Other components can use these attributes for unrelated data. */ }
        }
        for (const attr of ['data-m3u8','data-mp4','data-url','data-src']) candidates.push(node.getAttribute(attr));
        for (const candidate of candidates) {
          const stream = url(candidate);
          if (stream && videoFormats.has(format(stream))) {
            add('video', stream.href, {label:node.title,thumbnail:poster});
            break;
          }
        }
      }
      // MacCMS pages can put a JSON assignment next to the one video it configures.
      const videos = document.querySelectorAll('video');
      const onlyVideo = videos.length === 1 && videos[0];
      if (onlyVideo && container.contains(onlyVideo) && belongs(onlyVideo) && !onlyVideo.closest(excluded) &&
          !onlyVideo.mediaKeys && !onlyVideo.srcObject) {
        const configs = new Set();
        const holder = onlyVideo.closest('#player,.player,.dplayer,.artplayer-app,.video-js,[data-player]') || onlyVideo.parentElement;
        for (const script of holder.querySelectorAll('script:not([src])')) {
          if (script.closest(excluded) || !belongs(script) || !container.contains(script)) continue;
          const raw = script.textContent;
          if (raw.length > 65536) continue;
          const assignment = raw.match(/^\s*(?:(?:var|let|const)\s+|window\.)?player_aaaa\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
          if (!assignment) continue;
          try {
            const cfg = JSON.parse(assignment[1]);
            const stream = url(cfg.url);
            if ((cfg.encrypt == null || cfg.encrypt === 0 || cfg.encrypt === '0') && stream && videoFormats.has(format(stream))) configs.add(stream.href);
          } catch { /* Only plain JSON assignments describe a static source. */ }
        }
        if (configs.size === 1) add('video',configs.values().next().value,{label:onlyVideo.title,thumbnail:onlyVideo.poster});
      }
      for (const frame of container.querySelectorAll('iframe[src]')) {
        if (frame.closest(excluded) || !belongs(frame) || !frame.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
        const src = url(frame.getAttribute('src'));
        if (!src || !supportsGenericPlayers(src.hostname)) continue;
        if (frameURLs.length < 80 && !frameURLs.includes(src.href)) frameURLs.push(src.href);
        for (const [key,value] of src.searchParams) {
          if (!/^(?:url|v|src|video|m3u8|mp4|playurl)$/i.test(key)) continue;
          const stream = url(value,src.href);
          if (stream && videoFormats.has(format(stream))) add('video', stream.href, {label:frame.title});
        }
      }
    }
    for (const img of container.querySelectorAll('img')) if (belongs(img)) genericImage(img);
    for (const el of container.querySelectorAll('[role="img"],figure,[style*="background" i]')) backgroundImage(el);
    collectLinks(container, belongs);
  }
  if (!items.size && !feedSelector && (!isReddit || redditId)) {
    for (const key of ['og:video:secure_url','og:video:url','og:video','og:image:secure_url','og:image']) {
      const u = url(document.querySelector('meta[property="' + key + '"]')?.content);
      if (!u) continue;
      if (isReddit && redditVideo(u.href)) continue;
      const video = key.startsWith('og:video');
      const mime = document.querySelector('meta[property="og:' + (video ? 'video' : 'image') + ':type"]')?.content;
      add(video ? 'video' : 'image', u.href, { format:format(u,mime), thumbnail:video ? undefined : u.href });
    }
  }
  const redditPostId = isReddit && [article?.id,article?.getAttribute('post-id'),article?.dataset.fullname]
    .map(value => value?.match(/^t3_([a-z0-9]+)$/i)?.[1]).find(Boolean);
  let sourceURL = redditPostId ? location.origin + '/comments/' + redditPostId : pageUrl;
  let title = article?.getAttribute('post-title') || document.title;
  if (feedSelector && article) {
    const heading = article.querySelector(tiebaFeed ? '.thread-title,.j_th_tit,.threadlist_title a,h2 a,h3 a' : '.ContentItem-title,.ExploreSpecialCard-title,h2,h3');
    if (heading && belongs(heading)) title = heading.textContent.trim() || title;
    const candidates = article.querySelectorAll(tiebaFeed ? '.thread-content-link[href],.j_th_tit[href],.threadlist_title a[href],h2 a[href],h3 a[href]' :
      'meta[itemprop="url"][content],.ContentItem-title a[href],.ExploreSpecialCard-title[href],h2 a[href],h3 a[href],a[itemprop="url"][href]');
    for (const el of candidates) {
      if (!belongs(el) || el.closest(excluded)) continue;
      const link = url(el.href || el.content);
      if (link && (tiebaFeed ? link.origin === location.origin && /^\/p\/\d+\/?$/.test(link.pathname) :
          (link.origin === 'https://www.zhihu.com' && /^\/(?:question\/\d+\/answer|answer|pin|zvideo|special)\/\d+\/?$/.test(link.pathname)) ||
          (link.origin === 'https://zhuanlan.zhihu.com' && /^\/p\/\d+\/?$/.test(link.pathname)))) {
        sourceURL = link.origin + link.pathname;
        break;
      }
    }
  }
  return { pageUrl, sourceURL, isFeed:Boolean(feedSelector), contentType:document.contentType, title:title.trim(), items:[...items.values()], resources,
    frameURLs,
    hint:items.size ? '' : '打开帖子详情并展开图片或播放视频，然后重新识别。' };
}

function xMediaRecord(data) {
  const details = Array.isArray(data.mediaDetails) ? data.mediaDetails : [];
  function cdn(raw, host) {
    if (typeof raw !== 'string') return null;
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' && u.host === host && !u.username && !u.password ? u : null;
    } catch { return null; }
  }
  const items = [];
  let videoCount = 0;
  for (const [index, media] of details.slice(0, 12).entries()) {
    const photo = cdn(media?.media_url_https, 'pbs.twimg.com');
    if (media?.type === 'photo' && photo?.pathname.startsWith('/media/')) {
      const thumbnail = photo.href;
      photo.pathname = photo.pathname.replace(/:(?:small|medium|large|orig|thumb|\d+x\d+)$/i, '');
      photo.searchParams.set('name', 'orig');
      const ext = (photo.searchParams.get('format') || photo.pathname.split('.').pop() || '').toLowerCase();
      items.push({ mediaIndex:index+1, kind:'image', url:photo.href, format:['png','webp','gif','avif'].includes(ext) ? ext : 'jpeg',
        label:String(media.ext_alt_text || '帖子图片').slice(0,100), thumbnail, sourceQuality:'original',
        width:Number(media.original_info?.width) || undefined, height:Number(media.original_info?.height) || undefined });
    }
    if (!['animated_gif','video'].includes(media?.type)) continue;
    videoCount++;
    if (!Array.isArray(media.video_info?.variants)) continue;
    const variants = media.video_info.variants.flatMap(v => {
      const u = cdn(v?.url,'video.twimg.com');
      if (!u) return [];
      if (v.content_type === 'video/mp4' && u.pathname.endsWith('.mp4')) return [{u, type:'mp4', bitrate:Number(v.bitrate) || 0}];
      if (/mpegurl/i.test(v.content_type) && u.pathname.endsWith('.m3u8')) return [{u,type:'hls',bitrate:0}];
      return [];
    });
    const best = variants.sort((a,b) => Number(b.type === 'mp4') - Number(a.type === 'mp4') || b.bitrate - a.bitrate)[0];
    if (!best) continue;
    const dimensions = best.type === 'mp4' && best.u.pathname.match(/\/(\d+)x(\d+)\//);
    items.push({mediaIndex:index+1,kind:'video',url:best.u.href,format:best.type,label:media.type === 'animated_gif' ? '动态图片' : '帖子视频',thumbnail:photo?.href,
      width:dimensions ? Number(dimensions[1]) : undefined, height:dimensions ? Number(dimensions[2]) : undefined });
  }
  return {id:data.id_str, items, videoCount};
}

// This unauthenticated endpoint powers X's public embedded posts; it can decline to return a post.
export async function getXPostMedia(postId, fetchImpl = fetch) {
  if (typeof postId !== 'string' || !/^\d{1,22}$/.test(postId)) return null;
  const query = new URL('https://cdn.syndication.twimg.com/tweet-result');
  query.searchParams.set('id', postId);
  query.searchParams.set('lang', 'en');
  // Public embed cache token used by X's widget (also documented in vercel/react-tweet).
  query.searchParams.set('token', ((Number(postId) / 1e15) * Math.PI).toString(36).replace(/[0.]/g, ''));
  try {
    const response = await fetchImpl(query.href, { credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.id_str !== postId) return null;
    const quote = data.quoted_tweet;
    const quoteId = quote?.id_str;
    return {
      ...xMediaRecord(data),
      quote:typeof quoteId === 'string' && /^\d{1,22}$/.test(quoteId) && quoteId !== postId
        ? xMediaRecord(quote) : null
    };
  } catch { return null; }
}

export async function getXMedia(postId, fetchImpl) {
  const post = await getXPostMedia(postId, fetchImpl);
  return post?.items || [];
}
