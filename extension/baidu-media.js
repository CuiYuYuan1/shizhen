export function normalizeBaiduVideoURL(raw, pageURL) {
  // Tieba's secure page uses an HTTP src that Chrome automatically upgrades during playback.
  if (typeof raw !== 'string' || !raw.startsWith('http://tb-video.bdstatic.com/') ||
      typeof pageURL !== 'string' || !/^https:\/\/(?:c\.)?tieba\.baidu\.com\//.test(pageURL)) return raw;
  return 'https:' + raw.slice(5);
}

// Injected into the selected document. The homepage has separate full-playback and preview fields.
export function scanHaokanMedia(postURL = '') {
  if (location.origin !== 'https://haokan.baidu.com') return [];
  function videoID(raw) {
    if (!raw || !URL.canParse(raw,location.href)) return '';
    const url = new URL(raw,location.href);
    const id = url.searchParams.get('vid');
    return url.origin === location.origin && !url.username && !url.password &&
      url.pathname === '/v' && /^\d{1,20}$/.test(id || '') ? id : '';
  }
  const selected = videoID(postURL);
  if (postURL && !selected) return [];
  const detail = videoID(location.href);
  if (detail && selected && detail !== selected) return [];
  const ids = new Set();
  if (detail) ids.add(detail);
  else {
    for (const player of document.querySelectorAll('a[href] video')) {
      const id = videoID(player.closest('a[href]').href);
      if (id && (!selected || selected === id)) ids.add(id);
    }
  }
  if (!ids.size) return [];
  const json = document.querySelector('script#__NEXT_DATA__[type="application/json"]')?.textContent;
  if (!json || json.length > 4 * 1024 * 1024) return [];
  let feed;
  try { feed = JSON.parse(json)?.props?.pageProps?.pageSSRData?.top_video_list; } catch { return []; }
  if (!Array.isArray(feed)) return [];
  const items = [];
  for (const row of feed.slice(0,120)) {
    if (!ids.has(row?.id) || videoID(row.url) !== row.id ||
        String(row.vip ?? 0) !== '0' || String(row.is_pay_column ?? 0) !== '0' ||
        !URL.canParse(row.play_url)) continue;
    const source = new URL(row.play_url);
    if (source.protocol !== 'https:' || source.username || source.password ||
        !/^vd(?:\d+|se)\.bdstatic\.com$/.test(source.host) || !/\.mp4$/i.test(source.pathname)) continue;
    items.push({kind:'video',format:'mp4',url:source.href,label:String(row.title || '好看视频').slice(0,100)});
    ids.delete(row.id);
  }
  return items;
}
