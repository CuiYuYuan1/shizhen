// Shared by ES modules and isolated-world content scripts, which Chrome loads as classic scripts.
(() => {
  function mediaURL(value) {
    if (typeof value !== 'string' || !value || value.length > 16384) throw new Error('媒体地址无效。');
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('仅支持网页提供的 HTTP 或 HTTPS 媒体。');
    }
    return url;
  }

  const fileFormats = {
    image: {jpeg:['image/jpeg'], png:['image/png'], gif:['image/gif'], webp:['image/webp'], avif:['image/avif'],
      bmp:['image/bmp','image/x-ms-bmp'], tiff:['image/tiff'], heic:['image/heic','image/heic-sequence'], heif:['image/heif','image/heif-sequence']},
    video: {mp4:['video/mp4'], mov:['video/quicktime'], m4v:['video/x-m4v'], webm:['video/webm'],
      mkv:['video/x-matroska','video/matroska'], hls:['application/vnd.apple.mpegurl','application/x-mpegurl']},
    audio: {mp3:['audio/mpeg','audio/mp3'], m4a:['audio/mp4','audio/x-m4a'], aac:['audio/aac','audio/aacp'],
      wav:['audio/wav','audio/x-wav','audio/vnd.wave'], ogg:['audio/ogg','application/ogg'], opus:['audio/opus'], flac:['audio/flac','audio/x-flac']},
    document: {pdf:['application/pdf'], doc:['application/msword'], xls:['application/vnd.ms-excel'],
      docx:['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      xlsx:['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']}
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
  const kindLabels = {image:'图片', video:'视频', audio:'音频', document:'文档'};

  function resourceFromLink(value, {name='', mime='', label='', kind=''} = {}) {
    let url;
    try { url = mediaURL(value); } catch { return null; }
    const base = s => typeof s === 'string' ? s.trim().split(/[\\/]/).pop().slice(0,1024) : '';
    let pathName = url.pathname.split('/').pop();
    try { pathName = decodeURIComponent(pathName); } catch { /* Preserve a literal percent in the filename. */ }
    const names = [name, ...['filename','file','name','download'].map(k => url.searchParams.get(k)), pathName, label]
      .map(base).filter(Boolean);
    const type = String(mime || '').split(';')[0].trim().toLowerCase();
    const declared = byMime.get(type);
    if (type && !declared && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return null;
    const suffixOf = n => bySuffix.get(n.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase());
    const file = names.find(n => suffixOf(n));
    const suffix = file && suffixOf(file);
    // Ogg Opus often shares the audio/ogg MIME type. Keep a more precise filename when the kind agrees.
    let spec = declared || suffix;
    if (declared?.format === 'ogg' && suffix?.format === 'opus') spec = suffix;
    if (!spec && url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/')) {
      const candidate = bySuffix.get(url.searchParams.get('format')?.toLowerCase());
      if (candidate?.kind === 'image') spec = candidate;
    }
    if (!spec || (kind && spec.kind !== kind)) return null;
    const sourceName = file || base(name);
    return {...spec, url:url.href, label:String(label || sourceName || kindLabels[spec.kind]).slice(0,160), sourceName};
  }

  globalThis.shizhenLinks = Object.freeze({mediaURL, resourceFromLink, resourceSuffixes, fileFormats, kindLabels});
})();
