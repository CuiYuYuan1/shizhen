// Injected in the page's main world to read the player data published for this specific post.
export function scanNoteMedia(target = null) {
  const xhs = /^(www\.)?xiaohongshu\.com$/.test(location.host);
  const route = xhs ? /^\/(?:explore|discovery\/item|search_result)\/([a-f0-9]{24})\/?$/i : /^\/zvideo\/(\d+)\/?$/;
  if (location.protocol !== 'https:' || (!xhs && location.host !== 'www.zhihu.com')) return null;
  const id = location.pathname.match(route)?.[1];
  if (!id) return null;
  if (target) {
    if (!URL.canParse(target.pageURL)) return null;
    const clicked = new URL(target.pageURL);
    if (clicked.origin !== location.origin || clicked.pathname.match(route)?.[1] !== id) return null;
  }
  const owner = video => video.closest('[data-note-id]')?.getAttribute('data-note-id');
  const notePlayer = video => xhs && video.closest('#noteContainer,.note-container') &&
    !video.closest('.note-item') && video.closest('.xgplayer');
  const players = Array.from(document.querySelectorAll('video')).filter(v =>
    v.readyState >= 1 && !v.mediaKeys && !v.error && v.clientWidth && v.clientHeight &&
    v.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
    ((Number.isFinite(v.duration) && v.duration > 0 && !v.srcObject) ||
      (notePlayer(v) && v.duration === Infinity && v.videoWidth && v.videoHeight)));
  const explicit = xhs ? players.filter(v => owner(v) === id) : [];
  const scoped = explicit.length ? explicit : players;
  if (scoped.length !== 1) return null;
  const player = scoped[0], src = player.currentSrc || player.src || '';
  const sourceURL = location.origin + location.pathname;
  if ((!src && (!notePlayer(player) || (target && target.postURL !== sourceURL))) ||
      (xhs && owner(player) && owner(player) !== id) ||
      (target && target.src !== src)) return null;

  const cdn = xhs ? /(^|\.)(xhscdn|rednotecdn)\.com$/ : /(^|\.)(vzuu|zhimg)\.com$/;
  function candidate(raw, format, width, height) {
    if (typeof raw !== 'string' || !URL.canParse(raw,location.href)) return null;
    const u = new URL(raw,location.href);
    // Notes advertise HTTP CDN links that the HTTPS website plays over TLS.
    if (xhs && u.protocol === 'http:' && cdn.test(u.hostname) && !u.port) u.protocol = 'https:';
    if (u.protocol !== 'https:' || !cdn.test(u.hostname) || u.username || u.password || u.port) return null;
    const suffix = u.pathname.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toLowerCase();
    const type = suffix || String(format || '').toLowerCase();
    if (!['mp4','m3u8','hls'].includes(type)) return null;
    const item = {kind:'video',url:u.href,format:type === 'mp4' ? 'mp4' : 'hls',label:xhs ? '笔记视频' : '知乎视频'};
    if (width === undefined && height === undefined && !player.srcObject && player.currentSrc === u.href) {
      width = player.videoWidth; height = player.videoHeight;
    }
    if (type === 'mp4' && Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0) {
      item.width = width; item.height = height;
    }
    return item;
  }
  const direct = candidate(src);
  if (direct) return {item:direct,title:document.title,sourceURL};
  // Route-level metadata belongs to the detail player, never to a recommendation tile.
  if (xhs ? owner(player) !== id && (!player.closest('#noteContainer,.note-container') || player.closest('.note-item')) :
    !player.closest('article')?.matches('.ZVideo')) return null;

  let variants, title;
  if (xhs) {
    const note = window.__INITIAL_STATE__?.note?.noteDetailMap?.[id]?.note;
    if (note?.noteId !== id || note.type !== 'video') return null;
    const streams = note.video?.media?.stream;
    if (!streams) return null;
    variants = Object.entries(streams).slice(0,24).flatMap(([codec,group]) =>
      (Array.isArray(group) ? group : []).slice(0,24).map(v => ({...v,codec})));
    title = note.title;
  } else {
    const text = document.getElementById('js-initialData')?.textContent;
    if (!text || text.length > 8 * 1024 * 1024) return null;
    let state;
    try { state = JSON.parse(text); } catch { return null; }
    const post = state?.initialState?.entities?.zvideos?.[id];
    if (post?.id !== id || post.isVisible === false || !post.video?.playlist) return null;
    variants = Object.values(post.video.playlist).slice(0,24);
    title = post.title;
  }

  let duration = player.duration;
  if (!Number.isFinite(duration)) {
    // This renderer exposes a MediaStream with infinite duration even for a prerecorded note.
    const clock = notePlayer(player)?.querySelector('xg-time,.xgplayer-time');
    const value = clock?.lastElementChild?.textContent?.trim();
    if (!/^(?:\d{1,3}:)?\d{1,2}:\d{2}$/.test(value || '')) return null;
    duration = value.split(':').reduce((seconds,part) => seconds * 60 + Number(part),0);
    if (!duration) return null;
  }
  const choices = [];
  for (const v of variants) {
    if (!v || typeof v !== 'object') continue;
    const seconds = Number(v.duration);
    if (seconds > 0 && ![seconds, ...(xhs ? [seconds / 1000] : [])]
      .some(n => Math.abs(n - duration) <= Math.max(1,duration * 0.01))) continue;
    const item = candidate(xhs ? v.masterUrl : v.playUrl || v.url,v.format,v.width,v.height);
    if (item) choices.push({item,codec:v.codec,pixels:(Number(v.width) || 0) * (Number(v.height) || 0)});
  }
  choices.sort((a,b) => Number(b.codec === 'h264') - Number(a.codec === 'h264') || b.pixels - a.pixels);
  return choices.length ? {item:choices[0].item,title:String(title || document.title).slice(0,200),sourceURL} : null;
}
