// Executed in the page's main world so the source list and the clicked HTMLVideoElement can be matched.
export function scanDouyinMedia(target) {
  if (!['www.douyin.com','douyin.com','jingxuan.douyin.com'].includes(location.host) ||
      location.protocol !== 'https:') return null;
  const active = document.querySelector('[data-e2e="feed-active-video"]');
  const container = active || document.querySelector('[data-e2e="video-detail"] [data-e2e="player-container"]');
  const videos = container?.querySelectorAll('xg-video-container video,video[data-xgplayerid]');
  if (videos?.length !== 1) return null;
  const video = videos[0];
  if (video.mediaKeys || video.srcObject) return null;
  const id = video.closest('[class*="video_"]')?.className?.match(/(?:^|\s)video_(\d{1,22})(?:\s|$)/)?.[1] ||
    (!active && location.pathname.match(/^\/(?:m\/)?video\/(\d{1,22})\/?$/)?.[1]);
  if (!id) return null;
  const sourceURL = 'https://www.douyin.com/video/' + id;
  if (target) {
    const src = video.currentSrc || video.src || video.querySelector('source[src]')?.src;
    if (target.src !== src || (target.postURL && target.postURL !== sourceURL &&
        target.postURL !== location.origin + '/video/' + id && target.postURL !== location.origin + '/video/' + id + '/')) return null;
  }
  function cdn(raw) {
    if (typeof raw !== 'string' || !URL.canParse(raw)) return null;
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !/(^|\.)douyinvod\.com$/.test(url.hostname) ||
        url.username || url.password || url.port || /\.(?:m4s|ts|cmfv|cmfa)$/i.test(url.pathname)) return null;
    return url.href;
  }
  const player = window.player;
  const owned = player && (player.video === video || player.media === video ||
    (player.root instanceof Element && player.root.querySelectorAll('video').length === 1 && player.root.contains(video)));
  const title = (container.querySelector('[data-e2e="video-desc"]')?.textContent ||
    (!active && document.title.split(' - 抖音')[0]) || '抖音作品 ' + id).trim().slice(0,160);
  const result = (url, width, height) => ({sourceURL,title,item:{kind:'video',format:'mp4',label:'作品视频',url,width,height}});
  if (owned && Array.isArray(player.videoList) && player.videoList.length) {
    // A DASH representation's video URL has no audio. Douyin also offers progressive MP4s in the same player.
    const selected = Array.isArray(player.config?.videoUrl) ? player.config.videoUrl.map(v => cdn(v?.src)).filter(Boolean) : [];
    const tracks = player.videoList.filter(t => t?.videoFormat === 'mp4' && !t.playerAccessKey && !t.audioFileId &&
      !(t.dataSize > 256 * 1024 * 1024) && Array.isArray(t.playAddr))
      .map(t => ({track:t,urls:t.playAddr.map(v => cdn(v?.src)).filter(Boolean)})).filter(t => t.urls.length);
    for (const url of selected) {
      const selectedTrack = tracks.find(t => t.urls.includes(url));
      if (selectedTrack) return result(url,selectedTrack.track.width,selectedTrack.track.height);
    }
    const [best] = tracks.sort((a,b) => b.track.bitRate - a.track.bitRate);
    return best ? result(best.urls[0],best.track.width,best.track.height) : null;
  }
  const direct = cdn(video.currentSrc || video.src);
  if (!direct || (owned && player.dash)) return null;
  return result(direct,video.videoWidth,video.videoHeight);
}
