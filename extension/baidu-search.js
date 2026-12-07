// Loaded in the extension's isolated world for both the toolbar and the on-page buttons.
(() => {
  const cards = '#content_left > .c-container';
  const picture = '.cos-image > img.cos-image-body';
  const videoCover = '.cos-image[class*="ala-container-video_"]';
  const isSearchPage = () => location.origin === 'https://www.baidu.com' && location.pathname === '/s';

  function source(raw) {
    if (!raw || !URL.canParse(raw)) return null;
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  }

  function visualFor(el) {
    // In news clusters the image is hidden, and its sibling paints the same thumbnail.
    return isSearchPage() && el.matches(picture) && !el.clientWidth
      ? el.parentElement : el;
  }

  function targetFor(el) {
    if (!isSearchPage() || !el.isConnected) return null;
    const card = el.closest(cards);
    if (!card) return null;
    const isImage = el.matches(picture);
    if (!isImage && !el.matches('video')) return null;
    const heading = card.querySelector('h3')?.textContent.trim() ||
      new URL(location.href).searchParams.get('wd') || '百度搜索';
    const common = {pageURL:location.href, title:'百度搜索'};
    const cover = isImage && el.closest(videoCover);
    if (!isImage || cover) {
      let video = el;
      if (cover) {
        // A Baike result displays a clickable image before its own hidden player starts.
        if (card.getAttribute('tpl') !== 'sg_kg_entity_san' ||
            card.querySelectorAll(videoCover).length !== 1 || card.querySelectorAll('video').length !== 1) return null;
        video = card.querySelector('video');
      }
      if (video.mediaKeys || video.srcObject) return null;
      const url = source(video.currentSrc || video.src || video.querySelector('source[src]')?.src);
      const ext = url?.pathname.match(/\.(mp4|webm|m3u8)$/i)?.[1]?.toLowerCase();
      if (!ext) return null;
      return {...common,kind:'video',src:url.href,format:ext === 'm3u8' ? 'hls' : ext,
        label:(heading + ' · 视频').slice(0,160),thumbnail:source(isImage ? el.currentSrc || el.src : video.poster)?.href};
    }
    if (!el.complete || !el.naturalWidth) return null;
    const shown = source(el.currentSrc || el.src);
    const preferred = globalThis.shizhenLinks.preferredImage(el);
    const url = source(preferred?.url?.href) || shown;
    const box = visualFor(el).getBoundingClientRect();
    if (!url || box.width < 72 || box.height < 56) return null;
    const sameFile = shown?.href === url.href;
    if (sameFile && (el.naturalWidth < 72 || el.naturalHeight < 56)) return null;
    return {...common,kind:'image',src:url.href,format:'image',label:(heading + ' · 配图').slice(0,160),
      thumbnail:shown?.href,sourceQuality:preferred?.url.href === url.href ? preferred.sourceQuality : undefined,
      ...(sameFile && !el.srcset && !el.closest('picture')?.querySelector('source[srcset]') && {width:el.naturalWidth,height:el.naturalHeight})};
  }

  function scan() {
    const items = new Map();
    if (!isSearchPage()) return [];
    for (const el of document.querySelectorAll(cards + ' ' + picture + ',' + cards + ' video')) {
      const target = targetFor(el);
      if (!target || (items.has(target.src) && !target.thumbnail)) continue;
      const {kind,src,format,label,thumbnail,width,height,sourceQuality} = target;
      items.set(src,{kind,url:src,format,label,thumbnail,width,height,sourceQuality});
      if (items.size >= 80) break;
    }
    return [...items.values()];
  }

  globalThis.shizhenBaiduSearch = {isSearchPage,targetFor,visualFor,scan};
})();
