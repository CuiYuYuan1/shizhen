// Only recognized public post routes survive. Arbitrary paths can contain private share tokens.
export function sourceReference(value) {
  let url;
  try { url = new URL(value); } catch { return {sourceURL:'', sourceKind:''}; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return {sourceURL:'', sourceKind:''};
  let path;
  if (url.protocol === 'https:' && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.host)) {
    const id = url.pathname.match(/^\/(?:\w+|i\/web)\/status(?:es)?\/(\d{1,22})(?:\/(?:photo|video)\/\d+)?\/?$/i)?.[1];
    if (id) return {sourceURL:'https://x.com/i/web/status/' + id, sourceKind:'post'};
  } else if (url.origin === 'https://bsky.app') {
    path = url.pathname.match(/^\/profile\/(?:[a-z\d.-]+|did:(?:plc|web):[a-z\d.:-]+)\/post\/[a-z2-7]{13}\/?$/i)?.[0];
  } else if (/(^|\.)bilibili\.com$/.test(url.host)) {
    path = url.pathname.match(/^\/video\/(?:BV[a-z\d]{10}|av\d+)\/?$/i)?.[0];
  } else if (/(^|\.)reddit\.com$/.test(url.host)) {
    const id = url.pathname.match(/^\/(?:r\/\w+\/)?comments\/([a-z\d]+)(?:\/|$)/i)?.[1];
    if (id) path = '/comments/' + id;
  } else {
    const id = url.pathname.match(/^\/t\/(?:[^/]+\/)?(\d+)(?:\/\d+)?\/?$/)?.[1];
    path = id ? '/t/' + id : url.pathname.match(/^\/(?:posts?|articles?)\/\d+\/?$/)?.[0];
  }
  return path ? {sourceURL:url.origin + path.replace(/\/$/, ''), sourceKind:'post'} :
    {sourceURL:url.origin + '/', sourceKind:'site'};
}

export const recordStore = 'recentDownloads';
const grantStore = 'inlineRevealGrants';
const historyLimit = 40;

async function readRows(area, key) {
  const value = (await area.get(key))[key];
  return Array.isArray(value) ? value : [];
}

async function mutate(area, key, update) {
  return navigator.locks.request('shizhen-' + key, async () => {
    const rows = await readRows(area, key);
    await area.set({[key]:update(rows)});
  });
}

export async function privateWindow() {
  if (chrome.extension?.inIncognitoContext) return true;
  const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
  return Boolean(tab?.incognito);
}

function assetIdentity(rawURL) {
  if (!rawURL) return '';
  const url = new URL(rawURL);
  url.hash = '';
  // X's public embed and timeline spell the same original photo in two different ways.
  if (url.origin === 'https://pbs.twimg.com' && url.searchParams.get('name') === 'orig') {
    const photo = url.pathname.match(/^\/media\/([\w-]+)(?:\.(jpe?g|png|webp|gif|avif))?$/i);
    const format = (url.searchParams.get('format') || photo?.[2] || '').toLowerCase().replace(/^jpeg$/, 'jpg');
    if (photo && /^(?:jpg|png|webp|gif|avif)$/.test(format) &&
        [...url.searchParams.keys()].every(k => k === 'name' || k === 'format')) {
      return url.origin + '/media/' + photo[1] + '.' + format + '?name=orig';
    }
  }
  return url.href;
}

export async function assetKey(item, variant = 'default') {
  // Some servers select the actual file in the query string. Only its digest goes to disk.
  const identity = [item.kind, assetIdentity(item.url), assetIdentity(item.audioUrl), variant];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(identity)));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
}

async function completedFile(downloadId) {
  const [file] = await chrome.downloads.search({id:downloadId});
  return file?.state === 'complete' && (!file.byExtensionId || file.byExtensionId === chrome.runtime.id) ? file : null;
}

export async function savedDownloads(keys, privateMode) {
  const saved = new Map();
  if (privateMode || !keys.length) return saved;
  const records = await readRows(chrome.storage.local, recordStore);
  await Promise.all([...new Set(keys)].map(async key => {
    for (const record of records) {
      if (record.key !== key) continue;
      const file = await completedFile(record.downloadId);
      if (file && !file.incognito && file.exists) {
        saved.set(key, record.downloadId);
        break;
      }
    }
  }));
  return saved;
}

export async function findExisting(key, privateMode) {
  return (await savedDownloads([key], privateMode)).get(key) ?? null;
}

export async function rememberSaved(key, downloadId, sourceURL, privateMode) {
  if (privateMode) return;
  const file = await completedFile(downloadId);
  if (!file || file.incognito) return;
  const filename = file.filename.split(/[\\/]/).pop();
  const savedAt = Date.parse(file.endTime) || Date.now();
  const record = {key,downloadId,filename,savedAt,...sourceReference(sourceURL)};
  await mutate(chrome.storage.local, recordStore, rows => [record, ...rows.filter(r => r.downloadId !== downloadId)]
    .sort((a,b) => b.savedAt - a.savedAt || b.downloadId - a.downloadId).slice(0,historyLimit));
}

export async function listRecent() {
  if (await privateWindow()) return [];
  const records = await readRows(chrome.storage.local, recordStore);
  return Promise.all(records.map(async ({key, ...entry}) => {
    const file = await completedFile(entry.downloadId);
    return {...entry, available:Boolean(file && !file.incognito && file.exists)};
  }));
}

export async function clearRecent() {
  if (await privateWindow()) return;
  await mutate(chrome.storage.local, recordStore, () => []);
}

export async function revealRecent(downloadId) {
  if (await privateWindow()) throw new Error('无痕窗口不显示最近保存。');
  const records = await readRows(chrome.storage.local, recordStore);
  const file = records.some(r => r.downloadId === downloadId) && await completedFile(downloadId);
  if (!file || file.incognito || !file.exists) throw new Error('文件已移除，请重新保存。');
  await chrome.downloads.show(downloadId);
}

export async function createRevealGrant(downloadId, {tabId, documentId}) {
  const token = crypto.randomUUID();
  await mutate(chrome.storage.session, grantStore, rows => [{token, downloadId, tabId, documentId}, ...rows].slice(0,128));
  return token;
}

export async function revealInline(token, sender) {
  const grants = await readRows(chrome.storage.session, grantStore);
  const grant = grants.find(g => g.token === token && g.tabId === sender.tab.id && g.documentId === sender.documentId);
  if (!grant || sender.frameId !== 0 || !(await completedFile(grant.downloadId))?.exists) {
    throw new Error('无法定位这个文件，请在 Chrome 下载记录中查看。');
  }
  await chrome.downloads.show(grant.downloadId);
  return {ok:true};
}
