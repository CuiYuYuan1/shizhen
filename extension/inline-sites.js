import {mediaURL, permissionPattern} from './shared.js';

export const inlineSiteID = origin => 'inline-' + encodeURIComponent(origin);

function isSite(id, origin) {
  if (typeof origin !== 'string') return false;
  try { return origin === permissionPattern(origin) && !mediaURL(origin).hostname.includes('*') && id === inlineSiteID(origin); }
  catch { return false; }
}

async function register(origin, current) {
  const id = inlineSiteID(origin);
  const {js} = chrome.runtime.getManifest().content_scripts[0];
  if (!current) {
    try {
      await chrome.scripting.registerContentScripts([{id,matches:[origin],js,runAt:'document_idle'}]);
      return;
    } catch (error) {
      [current] = await chrome.scripting.getRegisteredContentScripts({ids:[id]});
      if (!current) throw error;
    }
  }
  if (current.js?.length !== js.length || js.some((file,i) => file !== current.js[i])) {
    await chrome.scripting.updateContentScripts([{id,js}]);
  }
}

export async function enableInlineSite(origin) {
  const id = inlineSiteID(origin);
  if (!isSite(id,origin)) throw new Error('站点地址无效。');
  const [current] = await chrome.scripting.getRegisteredContentScripts({ids:[id]});
  await register(origin,current);
  await chrome.storage.local.set({[id]:origin});
  if (!await chrome.permissions.contains({origins:[origin]})) {
    await syncInlineSites({removed:[origin]});
    throw new Error('该网站的访问权限已撤销。');
  }
}

// Unpacked extension updates can clear Chrome's script registrations. Store only explicit inline choices.
export async function syncInlineSites({restore=false, removed=[]}={}) {
  const all = await chrome.scripting.getRegisteredContentScripts();
  const live = new Map(all.filter(s => s.matches?.length === 1 && isSite(s.id,s.matches[0])).map(s => [s.id,s]));
  const saved = await chrome.storage.local.get(restore || removed.length ? null : [...live.keys()]);
  const choices = new Map([...live].map(([id,s]) => [id,s.matches[0]]));
  for (const [id,origin] of Object.entries(saved)) {
    if (isSite(id,origin)) choices.set(id,origin);
  }
  await Promise.all([...choices].map(async ([id,origin]) => {
    const current = live.get(id);
    if (!restore && !removed.length && saved[id] === origin) return;
    if (removed.includes(origin) || !await chrome.permissions.contains({origins:[origin]})) {
      if (saved[id]) await chrome.storage.local.remove(id);
      if (current) await chrome.scripting.unregisterContentScripts({ids:[id]});
      return;
    }
    if (restore) await register(origin,current);
    if (saved[id] !== origin) await chrome.storage.local.set({[id]:origin});
  }));
}
