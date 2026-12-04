// These pages can show recommendations and silent previews alongside the selected work.
export function watchSite(page) {
  if (page.protocol !== 'https:') return '';
  if (['www.youtube.com','m.youtube.com','youtube.com'].includes(page.host) &&
      ((page.pathname === '/watch' && /^[\w-]{11}$/.test(page.searchParams.get('v') || '')) || /^\/shorts\/[\w-]{11}\/?$/.test(page.pathname))) return 'youtube';
  if (/^(?:[a-z]{2,3}\.)?pornhub\.com$/.test(page.host) && page.pathname === '/view_video.php' && page.searchParams.has('viewkey')) return 'pornhub';
  return '';
}

export function scanWatchPage(site, expectedURL) {
  const page = new URL(location.href), expected = new URL(expectedURL);
  const youtube = site === 'youtube', param = youtube ? 'v' : 'viewkey';
  const id = page.searchParams.get(param) || page.pathname.split('/')[2];
  const title = document.title, items = [], seen = new Set();
  if (page.origin !== expected.origin || page.pathname !== expected.pathname || page.searchParams.get(param) !== expected.searchParams.get(param)) {
    return {items,hint:'播放页面已切换，请重新扫描。'};
  }
  if (youtube) {
    const raw = document.querySelector('meta[property="og:image"]')?.content;
    if (URL.canParse(raw)) {
      const img = new URL(raw), parts = img.pathname.split('/');
      if (img.protocol === 'https:' && !img.username && !img.password && !img.port && /^(?:i|i\d)\.ytimg\.com$/.test(img.hostname) &&
          ['vi','vi_webp'].includes(parts[1]) && parts[2] === id) {
        items.push({kind:'image',format:'image',url:img.href,thumbnail:img.href,label:'当前视频封面'});
      }
    }
  }
  const watch = youtube && document.querySelector('ytd-watch-flexy[video-id="' + CSS.escape(id) + '"]');
  const anchors = youtube ? watch?.querySelectorAll('#description-inline-expander a[href],#description a[href]') :
    document.querySelectorAll('#player a[download][href],.video-actions a[download][href]');
  for (const anchor of anchors || []) {
    if (!URL.canParse(anchor.href)) continue;
    let file = new URL(anchor.href);
    if (youtube && file.origin === page.origin && file.pathname === '/redirect') {
      const dest = file.searchParams.get('q');
      if (!dest || !URL.canParse(dest)) continue;
      file = new URL(dest);
    }
    const format = file.pathname.match(/\.(mp4|mov|webm|m4v)$/i)?.[1]?.toLowerCase();
    if (!format || file.protocol !== 'https:' || file.username || file.password || file.port ||
        !/\.[a-z]{2,}\.?$/i.test(file.hostname) || /\.(?:local|internal|localhost)\.?$/i.test(file.hostname) || seen.has(file.href)) continue;
    seen.add(file.href);
    items.push({kind:'video',format,url:file.href,label:youtube ? '作品说明中的视频文件' : '页面提供的下载文件'});
    if (items.length >= 20) break;
  }
  return {title,items,hint:items.some(i => i.kind === 'video') ? '' : youtube ?
    '当前作品没有可导出的视频文件。自己的投稿可在 YouTube Studio 的「内容」中下载；Premium 离线视频在 YouTube 内播放。' :
    '此页面没有提供视频下载文件。Pornhub 帮助中心说明，站内目前不提供视频下载。'};
}

// Accept only a complete, already-addressable representation of the currently playing work.
export function youtubePlayback(selection = null) {
  const page = new URL(location.href);
  const id = page.pathname === '/watch' ? page.searchParams.get('v') : page.pathname.match(/^\/shorts\/([\w-]{11})/)?.[1];
  const response = window.ytInitialPlayerResponse, info = response?.videoDetails;
  const player = document.querySelector('#movie_player:not(.ad-showing)'), video = player?.querySelector('video');
  const duration = Number(info?.lengthSeconds);
  if (!id || info?.videoId !== id || info.isLiveContent || response.playabilityStatus?.status !== 'OK' ||
      !video || !video.videoWidth || video.mediaKeys || video.srcObject || !Number.isFinite(video.duration) ||
      !Number.isFinite(duration) || duration <= 0 || Math.abs(video.duration - duration) > 2 || (selection && selection.src !== video.currentSrc)) return null;
  const formats = response.streamingData?.formats;
  if (!Array.isArray(formats)) return null;
  for (const f of formats.slice(0,48).sort((a,b) => (b?.height || 0) - (a?.height || 0))) {
    if (!f || !f.audioQuality || !f.width || !f.height || f.drmFamilies?.length || f.signatureCipher || f.cipher ||
        !/^video\/mp4\s*;.*mp4a/i.test(f.mimeType) || !URL.canParse(f.url) || Number(f.contentLength) > 268435456) continue;
    const url = new URL(f.url);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /\.googlevideo\.com$/.test(url.hostname) && url.pathname === '/videoplayback' && !url.searchParams.has('range')) {
      return {id,url:url.href,width:f.width,height:f.height};
    }
  }
  return null;
}

export async function watchResources(page,documentTarget,selection = null) {
  const site = watchSite(page);
  if (!site) return null;
  const [{result} = {}] = await chrome.scripting.executeScript({target:documentTarget,func:scanWatchPage,args:[site,page.href]});
  if (!result || !Array.isArray(result.items)) throw new Error('未能识别当前播放页面。');
  if (site === 'youtube') {
    const [{result:playback} = {}] = await chrome.scripting.executeScript({target:documentTarget,world:'MAIN',func:youtubePlayback,args:[selection]});
    const id = page.searchParams.get('v') || page.pathname.split('/')[2];
    if (playback?.id === id && URL.canParse(playback.url)) {
      const url = new URL(playback.url);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port && /\.googlevideo\.com$/.test(url.hostname) &&
          url.pathname === '/videoplayback' && !url.searchParams.has('range')) {
        result.selection = {kind:'video',url:url.href,format:'mp4',label:'当前视频',width:playback.width,height:playback.height};
        result.items.unshift(result.selection);
        result.hint = '';
      }
    }
  }
  return result;
}
