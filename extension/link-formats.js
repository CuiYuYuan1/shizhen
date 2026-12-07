// Shared by ES modules and isolated-world content scripts, which Chrome loads as classic scripts.
(() => {
  // The store package declares these exclusions in its manifest. Apply them to pasted URLs and downloads too.
  const exclusions = globalThis.chrome?.runtime?.getManifest?.()?.content_scripts?.[0]?.exclude_matches || [];
  const excludedHosts = exclusions.map(pattern => pattern.match(/^\*:\/\/\*\.([a-z0-9.-]+)\/\*$/)?.[1]).filter(Boolean);
  function storeExcluded(value) {
    if (!excludedHosts.length || !value) return false;
    let host;
    try { host = new URL(value).hostname.toLowerCase().replace(/\.$/, ''); } catch { return false; }
    return excludedHosts.some(base => host === base || host.endsWith('.' + base)) ||
      /(^|\.)(?:51cg\d*|chigua\w*|cg\d+|heiliao\w*|zztt\d*|hlbdy\w*)\.[a-z]{2,10}$/i.test(host);
  }

  function mediaURL(value) {
    if (typeof value !== 'string' || !value || value.length > 16384) throw new Error('媒体地址无效。');
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('仅支持网页提供的 HTTP 或 HTTPS 媒体。');
    }
    if (storeExcluded(url)) throw new Error('商店版不支持从这个站点或其媒体服务保存资源。');
    return url;
  }

  const fileFormats = {
    image: {jpeg:['image/jpeg','image/jpg','image/pjpeg'], png:['image/png','image/x-png'], gif:['image/gif'], webp:['image/webp'], avif:['image/avif'],
      bmp:['image/bmp','image/x-ms-bmp'], tiff:['image/tiff'], heic:['image/heic','image/heic-sequence'], heif:['image/heif','image/heif-sequence']},
    video: {mp4:['video/mp4'], mov:['video/quicktime'], m4v:['video/x-m4v'], webm:['video/webm'],
      mkv:['video/x-matroska','video/matroska'], hls:['application/vnd.apple.mpegurl','application/x-mpegurl']},
    audio: {mp3:['audio/mpeg','audio/mp3'], m4a:['audio/mp4','audio/x-m4a'], aac:['audio/aac','audio/aacp'],
      wav:['audio/wav','audio/x-wav','audio/vnd.wave'], ogg:['audio/ogg','application/ogg'], opus:['audio/opus'], flac:['audio/flac','audio/x-flac']},
    document: {pdf:['application/pdf'], doc:['application/msword'], xls:['application/vnd.ms-excel'],
      docx:['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      xlsx:['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ppt:['application/vnd.ms-powerpoint'],
      pptx:['application/vnd.openxmlformats-officedocument.presentationml.presentation'],csv:['text/csv','application/csv','text/x-csv'],txt:['text/plain']},
    archive: {zip:['application/zip','application/x-zip-compressed']},
    file: {epub:['application/epub+zip'],'7z':['application/x-7z-compressed'],psd:['image/vnd.adobe.photoshop','image/x-photoshop','application/vnd.adobe.photoshop'],
      svg:['image/svg+xml'],rar:['application/vnd.rar','application/x-rar-compressed'],json:['application/json'],md:['text/markdown','text/x-markdown']}
  };
  const aliases = {jpg:'jpeg', jpe:'jpeg', tif:'tiff', oga:'ogg'};
  const bySuffix = new Map(), byMime = new Map();
  for (const [kind, formats] of Object.entries(fileFormats)) {
    for (const [format, types] of Object.entries(formats)) {
      const spec = {kind, format};
      bySuffix.set(format === 'hls' ? 'm3u8' : format, spec);
      for (const type of types) byMime.set(type, spec);
    }
  }
  for (const [alias, format] of Object.entries(aliases)) {
    bySuffix.set(alias, bySuffix.get(format));
  }
  const resourceSuffixes = [...bySuffix.keys()];
  const kindLabels = {image:'图片', video:'视频', audio:'音频', document:'文档',archive:'压缩包',file:'附件'};

  function safeFileExtension(ext) {
    return typeof ext === 'string' && /^[a-z0-9]{1,16}$/.test(ext) &&
      !/^(?:html?|xhtml|php\d*|aspx?|jsp|cgi|css|scss|less|[cm]?js|jsx|tsx?|wasm|svgz|ico|exe|com|msi|scr|bat|cmd|command|ps1|vbs|sh|app|pkg|dmg|apk|jar|lnk|reg|dll|dylib|so|desktop)$/i.test(ext);
  }
  function webpageType(type) {
    return /^(?:text\/(?:html|css|javascript)|application\/(?:xhtml\+xml|(?:x-)?javascript|wasm|(?:x-)?msdownload)|image\/(?:(?:x-)?icon|vnd\.microsoft\.icon))$/i.test(type.trim());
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

  function resourceFromLink(value, {name='', mime='', label='', kind='', download=false} = {}) {
    let url;
    try { url = mediaURL(value); } catch { return null; }
    const base = s => typeof s === 'string' ? s.trim().split(/[\\/]/).pop().slice(0,1024) : '';
    let pathName = url.pathname.split('/').pop();
    try { pathName = decodeURIComponent(pathName); } catch { /* Preserve a literal percent in the filename. */ }
    const queryNames = [];
    let requestedFormat, namedDisposition = '';
    for (const [key,text] of url.searchParams) {
      if (/^(filename|file|name|download|attachment)$/i.test(key) && !/[\\/]/.test(text)) queryNames.push(text);
      if (key.toLowerCase() === 'response-content-disposition') namedDisposition = dispositionFilename(text);
      if (/^(format|ext)$/i.test(key)) requestedFormat = bySuffix.get(text.toLowerCase());
    }
    const downloadPath = /\/(?:downloads?|attachments?|exports?|files?|assets?|get)(?:[./_-]|$)/i.test(url.pathname);
    const scriptedDownload = /^(?:downloads?|attachments?|exports?|getfile)\.(?:php|aspx?|jsp)$/i.test(pathName);
    const pagePath = /\.(?:html?|xhtml|php|aspx?|jsp)\/?$/i.test(pathName);
    const weakLabel = (download || downloadPath) && (!pagePath || download) ? label : '';
    const names = [name,namedDisposition,pathName,...(!pagePath || scriptedDownload || download ? queryNames : []),weakLabel].map(base).filter(Boolean);
    const type = String(mime || '').split(';')[0].trim().toLowerCase();
    const declared = byMime.get(type);
    const explicit = Boolean(download || name || namedDisposition);
    if (webpageType(type) || (type && !declared && !explicit && type !== 'application/octet-stream' && type !== 'binary/octet-stream')) return null;
    const suffixOf = n => bySuffix.get(n.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase());
    let file = names.find(n => suffixOf(n));
    let suffix = file && suffixOf(file);
    const hardName = base(name || namedDisposition);
    if (explicit && (!file || (hardName && !suffixOf(hardName)))) {
      const extension = n=>n.match(/\.([a-z0-9]{1,16})$/i)?.[1].toLowerCase();
      const generic = (hardName ? [hardName] : names).find(n=>safeFileExtension(extension(n)));
      if (generic) { file=generic; suffix={kind:'file',format:extension(file)}; }
    }
    const requestedExt = base(name || namedDisposition || pathName).match(/\.([a-z0-9]{1,16})$/i)?.[1].toLowerCase();
    if (!suffix && requestedExt && !safeFileExtension(requestedExt) && (!declared || declared.format === 'txt')) return null;
    // Ogg Opus often shares the audio/ogg MIME type. Keep a more precise filename when the kind agrees.
    let spec = declared || suffix || ((download || downloadPath) && !pagePath && requestedFormat);
    if (declared?.format === 'ogg' && suffix?.format === 'opus') spec = suffix;
    if (declared?.format === 'zip' && ['docx','xlsx','pptx','epub'].includes(suffix?.format)) spec = suffix;
    if (['txt','xls'].includes(declared?.format) && suffix?.format === 'csv') spec = suffix;
    if (declared?.format === 'txt' && suffix) spec = suffix;
    if (!spec && url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/')) {
      const candidate = bySuffix.get(url.searchParams.get('format')?.toLowerCase());
      if (candidate?.kind === 'image') spec = candidate;
    }
    if (!spec || (kind && spec.kind !== kind)) return null;
    const sourceName = file || base(name);
    return {...spec, url:url.href, label:String(label || sourceName || kindLabels[spec.kind]).slice(0,160), sourceName};
  }

  function imageAddress(raw, base) {
    if (!raw?.trim() || raw.length > 16384 || !URL.canParse(raw,base)) return null;
    const url = new URL(raw,base);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  }

  function imageCandidates(set, base) {
    const choices = [];
    // A comma inside a URL is valid (including CDN signatures); descriptors end at a comma.
    const tokens = /[^,\s]\S*/g;
    let match;
    while ((match = tokens.exec(set))) {
      let raw = match[0], descriptor = '';
      if (raw.endsWith(',')) raw = raw.replace(/,+$/, '');
      else {
        const comma = set.indexOf(',',tokens.lastIndex);
        const end = comma < 0 ? set.length : comma;
        descriptor = set.slice(tokens.lastIndex,end).trim();
        tokens.lastIndex = end + 1;
      }
      const size = /^(?:(\d+)w|((?:\d+(?:\.\d+)?|\.\d+)(?:[Ee][+-]?\d+)?)x)$/.exec(descriptor || '1x');
      if (!size) continue;
      const weight = Number(size[1] || size[2]);
      const url = imageAddress(raw,base);
      if (url && Number.isFinite(weight) && weight > 0) choices.push({url,weight,unit:size[1] ? 'w' : 'x'});
    }
    return choices;
  }

  function elementCandidates(el) {
    const live = imageCandidates(el.srcset,el.baseURI);
    const lazy = imageCandidates(el.dataset.srcset || '',el.baseURI);
    if (!live.length) return lazy;
    // Overlapping candidates identify two descriptions of the same rendition set.
    if (lazy.some(l => live.some(c => c.url.href === l.url.href && c.unit === l.unit && c.weight === l.weight))) {
      return live.concat(lazy);
    }
    return live;
  }

  function responsiveImages(img, shown) {
    // Different picture sources may be different crops. Only rank variants of the selected source.
    const picture = img.parentElement?.localName === 'picture' && img.parentElement;
    if (picture) {
      for (const source of picture.querySelectorAll(':scope > source')) {
        if (source.media && !matchMedia(source.media).matches) continue;
        const choices = elementCandidates(source);
        if (choices.some(c => c.url.href === shown?.href)) return choices;
      }
    }
    const choices = elementCandidates(img);
    const fallback = imageAddress(img.getAttribute('src'),img.baseURI);
    if (picture && shown && fallback?.href !== shown.href && !choices.some(c => c.url.href === shown.href)) return [];
    if (fallback && choices.length && choices.every(c => c.unit === 'x') && !choices.some(c => c.weight === 1)) {
      choices.push({url:fallback,unit:'x',weight:1});
    }
    return choices;
  }

  function preferredImage(img) {
    const address = raw => imageAddress(raw,img.baseURI);
    const shown = address(img.currentSrc || img.getAttribute('src'));
    const declared = address(img.dataset.fullresSrc) || address(img.dataset.origFile) ||
      address(img.dataset.originalSrc) || address(img.dataset.original);
    const enlarged = address(img.dataset.zoomImage) || address(img.dataset.largeFile);
    const anchor = img.closest('a[href]');
    let linked = null;
    const reddit = /(^|\.)reddit\.com$/.test(location.hostname);
    if (anchor && anchor.querySelectorAll('img').length === 1) {
      const href = address(anchor.getAttribute('href'));
      if (href && resourceFromLink(href.href,{mime:anchor.type})?.kind === 'image') linked = href;
      if (reddit && href && /(^|\.)reddit\.com$/.test(href.hostname) && href.pathname === '/media') {
        const full = address(href.searchParams.get('url'));
        if (full?.origin === 'https://i.redd.it') linked = full;
      }
    }
    const choices = responsiveImages(img,shown);
    let best = choices.length && choices.every(c => c.unit === choices[0].unit)
      ? choices.reduce((a,b) => a.weight >= b.weight ? a : b) : null;
    if (best?.unit === 'w' && shown && img.complete && img.currentSrc === shown.href &&
        !img.srcset && !img.closest('picture') && img.naturalWidth > best.weight) {
      best = {url:shown,unit:'w',weight:img.naturalWidth};
    }
    const lazy = address(img.dataset.src);
    const linkedEnlargement = linked && linked.href !== shown?.href && linked.href !== lazy?.href ? linked : null;
    const candidates = [declared, enlarged, linkedEnlargement, address(img.dataset.actualsrc), best?.url, lazy, shown, linked];
    let url = candidates.find(candidate => {
      if (!candidate) return false;
      if (!best || candidate.href === best.url.href) return true;
      const entry = choices.find(c => c.url.href === candidate.href);
      if (entry) return entry.weight >= best.weight;
      return candidate.href !== shown?.href;
    });
    if (!url) return null;
    if (reddit && url.hostname === 'preview.redd.it') {
      const name = url.pathname.match(/(?:^\/|-v0-)([a-z\d]{10,15}\.(?:jpe?g|png|gif|webp))$/i)?.[1];
      if (name) url = new URL('/'+name,'https://i.redd.it');
    }
    const sourceQuality = url.href === declared?.href ? 'original' :
      url.href !== shown?.href && url.href !== lazy?.href ? 'candidate' : undefined;
    return {url,sourceQuality};
  }

  const videoSizes = new Map([
    ['640x360','360p'], ['854x480','480p'], ['1280x720','720p'], ['1920x1080','1080p'],
    ['2560x1440','1440p'], ['3840x2160','4K'], ['7680x4320','8K']
  ]);

  function pixelDimension(n) {
    return Number.isInteger(n) && n > 0 && n <= 65536 ? n : undefined;
  }

  function mediaQualityLabel({kind, width, height, sourceQuality}, language = 'zh-CN') {
    if (kind !== 'image' && kind !== 'video') return '';
    const parts = [];
    if (kind === 'image' && sourceQuality === 'original') parts.push(language === 'en' ? 'Original image' : '原图');
    if (kind === 'image' && sourceQuality === 'candidate') parts.push(language === 'en' ? 'Page version' : '网页版本');
    if (pixelDimension(width) && pixelDimension(height)) {
      if (kind === 'video') {
        const tier = videoSizes.get(Math.max(width,height) + 'x' + Math.min(width,height));
        if (tier) parts.push(tier);
      }
      parts.push(width + ' × ' + height + (language === 'en' ? ' px' : ' 像素'));
    } else {
      parts.push(language === 'en' ? (kind === 'image' ? 'Dimensions unknown' : 'Resolution unknown') : (kind === 'image' ? '尺寸未知' : '分辨率未知'));
    }
    return parts.join(' · ');
  }

  function canRemix(item) {
    return ['image','video','audio'].includes(item?.kind) ||
      (item?.kind === 'document' && ['pdf','doc','docx','xls','xlsx'].includes(item.format));
  }
  globalThis.shizhenLinks = Object.freeze({storeExcluded,mediaURL,resourceFromLink,resourceSuffixes,fileFormats,kindLabels,dispositionFilename,canRemix,safeFileExtension,webpageType,pixelDimension,mediaQualityLabel,preferredImage});
})();
