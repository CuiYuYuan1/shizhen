// Runs in the extension's isolated world, where the content script keeps media requests beyond
// the page's 250-entry timeline. Returns null when this document has no such log.
export function loadedBiliMedia() {
  const names = globalThis.shizhenResourceLog?.names();
  if (!Array.isArray(names)) return null;
  return names.filter(name => /^https:\/\/[^/?#]*bilivideo\.(?:com|cn|net)\//i.test(name)).slice(-600);
}

// Newer Bilibili players expose the active part ID separately from the two loaded DASH tracks.
export function scanBiliCurrent(selection = null, loaded = null) {
  const page = new URL(location.href), post = page.pathname.match(/^\/video\/(BV\w+|av\d+)\/?$/i)?.[1];
  if (!post || !['www.bilibili.com','m.bilibili.com','bilibili.com'].includes(page.host) || page.protocol !== 'https:') return null;
  const player = window.player, manifest = player?.getManifest?.();
  const video = document.querySelector('.bpx-player-video-wrap video,.bilibili-player-video-wrap video');
  if (!video || video.mediaKeys || video.srcObject || !video.videoWidth || !Number.isFinite(video.duration) ||
      !manifest || !/^\d+$/.test(String(manifest.cid)) || manifest.episodeId ||
      ![manifest.bvid,'av' + manifest.aid].includes(post) ||
      String(manifest.p) !== (page.searchParams.get('p') || '1')) return null;
  if (selection && (selection.src !== (video.currentSrc || video.src) || !selection.biliMain)) return null;

  const tracks = {};
  const names = Array.isArray(loaded) ? loaded.filter(name => typeof name === 'string') :
    performance.getEntriesByType('resource').map(entry => entry.name);
  for (const name of names.reverse()) {
    if (!URL.canParse(name)) continue;
    const u = new URL(name);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !/(^|\.)bilivideo\.(?:com|cn|net)$/.test(u.host) ||
        ['range','start','end'].some(k => u.searchParams.has(k))) continue;
    const m = u.pathname.match(/\/(\d+)\/\1-\d+-(30\d{3})\.m4s$/);
    if (!m || m[1] !== String(manifest.cid)) continue;
    // These IDs identify full MP4 representations, including the initialization box.
    if (/^302/.test(m[2])) tracks.audio ??= u.href;
    else if (/^30[01]/.test(m[2])) tracks.video ??= u.href;
    if (tracks.audio && tracks.video) return {item:{kind:'video',format:'mp4',label:'投稿视频',
      url:tracks.video,audioUrl:tracks.audio,width:video.videoWidth,height:video.videoHeight},
      title:document.title,sourceURL:page.origin + page.pathname + (manifest.p > 1 ? '?p=' + manifest.p : '')};
  }
  return null;
}

export async function currentBiliVideo(documentTarget,selection) {
  const [{result:loaded = null} = {}] = await chrome.scripting.executeScript({target:documentTarget,func:loadedBiliMedia});
  const [{result} = {}] = await chrome.scripting.executeScript({target:documentTarget,world:'MAIN',
    func:scanBiliCurrent,args:[selection || null,loaded]});
  if (!result?.item || ![result.item.url,result.item.audioUrl].every(raw => {
    if (typeof raw !== 'string' || !URL.canParse(raw)) return false;
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && /(^|\.)bilivideo\.(com|cn|net)$/.test(u.host);
  })) return null;
  const cid = new URL(result.item.url).pathname.match(/\/(\d+)\/\1-\d+-30[01]\d{2}\.m4s$/)?.[1];
  if (!cid || new URL(result.item.audioUrl).pathname.match(/\/(\d+)\/\1-\d+-302\d{2}\.m4s$/)?.[1] !== cid) return null;
  result.item.biliSource = {tabId:documentTarget.tabId,documentId:documentTarget.documentIds[0],post:result.sourceURL,cid};
  return result;
}
