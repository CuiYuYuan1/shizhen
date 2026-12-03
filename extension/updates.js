const REPO = 'CuiYuYuan1/shizhen';
const CACHE_KEY = 'githubReleaseCheck';
const DAY = 24 * 60 * 60 * 1000;
const MAX_RESPONSE = 256 * 1024;

function versionParts(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.some(n => n > 0) && parts.every(n => n <= 65535) ? parts : null;
}

function releaseVersion(tag) {
  const version = typeof tag === 'string' ? tag.replace(/^v/,'') : '';
  return versionParts(version) ? version : '';
}

export function newerRelease(tag, installed) {
  const version = releaseVersion(tag);
  const current = versionParts(installed);
  if (!version || !current) return null;
  const next = versionParts(version);
  for (let i = 0; i < 4; i++) {
    const difference = (next[i] || 0) - (current[i] || 0);
    if (difference) return difference > 0 ? {version,url:'https://github.com/' + REPO + '/releases/tag/' + tag} : null;
  }
  return null;
}

async function latestTag() {
  const response = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
    credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', cache:'no-cache',
    signal:AbortSignal.timeout(5000)
  });
  if (response.status === 404) return '';
  if (!response.ok || !response.body) throw new Error('无法读取发行信息');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, json = '';
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) {
        await reader.cancel();
        throw new Error('发行信息过大');
      }
      json += decoder.decode(value,{stream:true});
    }
  } finally {
    reader.releaseLock();
  }
  const release = JSON.parse(json + decoder.decode());
  if (release?.draft !== false || release?.prerelease !== false || !releaseVersion(release.tag_name)) {
    throw new Error('没有可识别的稳定版本');
  }
  return release.tag_name;
}

async function check() {
  if (chrome.extension.inIncognitoContext || (await chrome.management.getSelf()).installType !== 'development') return null;
  const installed = chrome.runtime.getManifest().version;
  const { [CACHE_KEY]: cached } = await chrome.storage.local.get(CACHE_KEY);
  const now = Date.now();
  if (Number.isFinite(cached?.checkedAt) && cached.checkedAt <= now && now - cached.checkedAt < DAY) {
    return newerRelease(cached.tag,installed);
  }
  let tag = releaseVersion(cached?.tag) ? cached.tag : '';
  try {
    tag = await latestTag();
  } catch {
    // Keep the last verified release offline or when GitHub rate-limits this IP.
  }
  await chrome.storage.local.set({[CACHE_KEY]:{checkedAt:now,tag}});
  return newerRelease(tag,installed);
}

let inFlight;
export function checkRelease() {
  inFlight ??= check().finally(() => { inFlight = null; });
  return inFlight;
}

export function registerReleaseChecks() {
  chrome.runtime.onStartup.addListener(() => { void checkRelease().catch(console.warn); });
  const popupURL = chrome.runtime.getURL('popup.html');
  chrome.runtime.onMessage.addListener((message,sender,respond) => {
    if (message?.type !== 'check-release' || sender.id !== chrome.runtime.id || sender.url !== popupURL ||
        sender.tab?.incognito) return;
    checkRelease().then(respond, () => respond(null));
    return true;
  });
}
