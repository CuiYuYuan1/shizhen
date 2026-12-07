// Inject scan in the page world for the note's published image list. The content
// script uses the same gallery rules to capture the exact slide that was clicked.
function readNoteImages(selection = null) {
  if (location.origin !== 'https://www.xiaohongshu.com') return null;
  const id = location.pathname.match(/^\/(?:explore|discovery\/item|search_result)\/([a-f0-9]{24})\/?$/i)?.[1];
  if (!id) return null;
  const sourceURL = location.origin + location.pathname;
  const photoSelector = 'img.note-slider-img,.note-slider-img img';
  if (selection instanceof HTMLImageElement && !selection.matches(photoSelector)) return null;
  const galleries = [...document.querySelectorAll('#noteContainer .note-slider,.note-container .note-slider')]
    .filter(el=>el.checkVisibility({visibilityProperty:true,opacityProperty:true}) && el.clientWidth);
  if (galleries.length !== 1) return null;
  const [gallery] = galleries;
  const owner = gallery.closest('[data-note-id]')?.getAttribute('data-note-id');
  if (owner && owner !== id) return null;
  const slides = [...gallery.querySelectorAll('.swiper-slide')].filter(s=>s.closest('.note-slider') === gallery);
  if (!slides.length && gallery.querySelectorAll(photoSelector).length === 1) slides.push(gallery);
  const onlySlide = slides.length === 1 ? slides[0] : null;

  function imageURL(raw) {
    if (typeof raw !== 'string' || !raw.trim() || !URL.canParse(raw,location.href)) return null;
    const url = new URL(raw,location.href);
    if (!/(^|\.)(xhscdn|rednotecdn)\.com$/i.test(url.hostname) || url.username || url.password || url.port ||
        !['http:','https:'].includes(url.protocol)) return null;
    url.protocol = 'https:';
    return url.href;
  }
  function slideIndex(slide) {
    const n = slide?.getAttribute('data-swiper-slide-index');
    if (n == null && slide === onlySlide) return 0;
    return n && /^\d{1,2}$/.test(n) ? Number(n) : -1;
  }
  function urlsMatch(a,b) {
    if (!a || !b) return false;
    if (a === b) return true;
    // CDN hosts, expiring prefixes and size suffixes may vary for the same photo.
    const key = s => new URL(s).pathname.split('/').pop().match(/^([a-zA-Z0-9_-]{20,160})(?:!|$)/)?.[1];
    const ka = key(a);
    return Boolean(ka && ka === key(b));
  }
  const title = (document.querySelector('#noteContainer #detail-title,.note-container #detail-title')?.textContent?.trim() ||
    document.title).slice(0,200);
  const label = i => '笔记图片 ' + (i + 1);
  if (selection instanceof HTMLImageElement) {
    const image = selection;
    const slide = image.closest('.swiper-slide') || gallery;
    if (slide.closest('.note-slider') !== gallery || (slide !== onlySlide && !slide.matches('.swiper-slide-active')) ||
        !image.isConnected || !image.complete || !image.naturalWidth) return null;
    const i = slideIndex(slide), src = imageURL(image.currentSrc || image.src);
    if (i < 0 || !src) return null;
    return {kind:'image',pageURL:location.href,postURL:sourceURL,src,noteImageIndex:i,title,label:label(i)};
  }
  if (selection && (selection.postURL !== sourceURL || !Number.isInteger(selection.noteImageIndex) ||
      selection.noteImageIndex < 0 || selection.noteImageIndex > 99 || !imageURL(selection.src))) return null;

  const shown = new Map();
  for (const slide of slides) {
    const i = slideIndex(slide);
    if (i < 0 || (shown.has(i) && !slide.matches('.swiper-slide-active'))) continue;
    const image = slide.querySelector(photoSelector);
    const bg = slide.style.backgroundImage.match(/^url\(["']?(.+?)["']?\)$/i)?.[1];
    const url = imageURL(image?.currentSrc || image?.src) || imageURL(bg);
    if (url) shown.set(i,{url,image});
  }
  const note = globalThis.__INITIAL_STATE__?.note?.noteDetailMap?.[id]?.note;
  if (note && (note.noteId !== id || note.type !== 'normal')) return null;
  if (!note && owner !== id) {
    const raw = document.querySelector('meta[property="og:url"],meta[name="og:url"]')?.content;
    const published = raw && URL.canParse(raw) && new URL(raw);
    if (!published || published.origin !== location.origin || published.pathname.split('/').filter(Boolean).pop() !== id) return null;
  }
  const list = Array.isArray(note?.imageList) ? note.imageList : null;
  const indices = selection ? [selection.noteImageIndex] :
    (list ? Array.from({length:Math.min(list.length,100)},(_,i)=>i) : [...shown.keys()].sort((a,b)=>a-b));
  const items = [];
  for (const i of indices) {
    const image = list?.[i], rendered = shown.get(i);
    if (list && (!image || typeof image !== 'object')) continue;
    const variants = Array.isArray(image?.infoList) ? image.infoList.slice(0,16) : [];
    const declared = [image?.url,image?.urlDefault,variants.find(v=>v?.imageScene === 'WB_DFT')?.url]
      .map(imageURL).filter(Boolean);
    const url = declared[0] || rendered?.url;
    if (!url) continue;
    if (selection) {
      const seen = imageURL(selection.src);
      const known = [...declared,imageURL(image?.urlPre),...variants.map(v=>imageURL(v?.url))];
      if (declared.length ? !known.some(v=>urlsMatch(v,seen)) : !urlsMatch(rendered?.url,seen)) continue;
    }
    const item = {kind:'image',url,format:'image',label:label(i)};
    // The note also reports the original upload dimensions. Its web rendition can be smaller.
    const img = rendered?.image;
    if (rendered && rendered.url !== url) item.sourceQuality = 'candidate';
    if (img?.complete && img.currentSrc === url && img.naturalWidth > 0 && img.naturalHeight > 0 &&
        !img.srcset && !img.closest('picture')?.querySelector('source[srcset]')) {
      item.width = img.naturalWidth; item.height = img.naturalHeight;
    }
    items.push(item);
  }
  return items.length ? {sourceURL,title,items} : null;
}

globalThis.shizhenNoteImages = {scan:readNoteImages,target:readNoteImages};
