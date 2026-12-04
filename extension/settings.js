import './site-rules.js';

const {defaults,historyLimits,storageKey,siteKey,normalize,builtinSite,inlineEnabled} = globalThis.shizhenSites;
export {defaults,historyLimits,storageKey,siteKey,normalize,builtinSite,inlineEnabled};

export async function readSettings() {
  return normalize((await chrome.storage.local.get(storageKey))[storageKey]);
}

// Concurrent pages may change different settings at once. Each change starts from the latest copy.
export function updateSettings(change) {
  return navigator.locks.request('shizhen-settings', async () => {
    const current = await readSettings();
    const next = normalize({...current, ...(typeof change === 'function' ? change(current) : change)});
    await chrome.storage.local.set({[storageKey]:next});
    return next;
  });
}

// Store only choices that differ from the scope, so changing the scope later still applies to other sites.
export function setInlineSite(origin, on) {
  return updateSettings(current => {
    const inlineSites = {...current.inlineSites};
    const fallback = current.inlineScope === 'all' || builtinSite(origin);
    if (on === fallback) delete inlineSites[origin]; else inlineSites[origin] = on;
    return {inlineSites};
  });
}

const siteNames = [
  [/(^|\.)(?:x|twitter)\.com$/, 'X'], [/^bsky\.app$/, 'Bluesky'], [/(^|\.)reddit\.com$/, 'Reddit'],
  [/(^|\.)douyin\.com$/, '抖音'], [/(^|\.)xiaohongshu\.com$/, '小红书'], [/(^|\.)bilibili\.com$/, 'B站'],
  [/(^|\.)zhihu\.com$/, '知乎'], [/^(?:c\.)?tieba\.baidu\.com$/, '贴吧'], [/^haokan\.baidu\.com$/, '好看视频'],
  [/(^|\.)baidu\.com$/, '百度'], [/(^|\.)youtube\.com$|^youtu\.be$/, 'YouTube'], [/(^|\.)weibo\.(?:com|cn)$/, '微博'],
  [/(^|\.)kuaishou\.com$/, '快手'], [/(^|\.)github\.com$|^raw\.githubusercontent\.com$/, 'GitHub']
];

// Folder name for「按来源网站分文件夹」.
export function siteName(value) {
  let host;
  try { host = new URL(value).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
  return siteNames.find(([rule]) => rule.test(host) || rule.test('www.' + host))?.[1] || host;
}

// What a save job needs from the settings; the offscreen document cannot read storage itself.
export function saveOptions(settings, sourceURL, now = new Date()) {
  const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  return {imageFormat:settings.imageFormat,
    naming:{folder:settings.fileSubfolder ? siteName(sourceURL) : '', date:settings.fileDate ? date : ''}};
}
