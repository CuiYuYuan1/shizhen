import {storeExcluded, mediaURL, permissionPattern} from './shared.js';

const inlineSiteID = origin => 'inline-' + encodeURIComponent(origin);

function isSite(id, origin) {
  if (typeof origin !== 'string') return false;
  try { return origin === permissionPattern(origin) && !mediaURL(origin).hostname.includes('*') && id === inlineSiteID(origin); }
  catch { return false; }
}

// Before 1.12.1 each site had a separate registration and local preference.
export async function removeLegacyInlineSites() {
  const [registered, saved] = await Promise.all([
    chrome.scripting.getRegisteredContentScripts(),
    chrome.storage.local.get(null)
  ]);
  const ids = registered.filter(script => script.matches?.length === 1 && isSite(script.id,script.matches[0])).map(script => script.id);
  if (ids.length) await chrome.scripting.unregisterContentScripts({ids});
  const keys = Object.keys(saved).filter(id => id.startsWith('inline-') && isSite(id,saved[id]));
  if (keys.length) await chrome.storage.local.remove(keys);
}

// A live listener belongs to the current extension context. A leftover DOM button does not.
export async function ensureInlineButtons(tabId, documentId) {
  const address = documentId ? {documentId} : {frameId:0};
  const alive = await chrome.tabs.sendMessage(tabId,{type:'inline-ready'},address).catch(() => false);
  if (alive === true) return;
  const target = documentId ? {tabId,documentIds:[documentId]} : {tabId,frameIds:[0]};
  await chrome.scripting.executeScript({target,files:chrome.runtime.getManifest().content_scripts[0].js});
}

export async function restoreOpenPageButtons() {
  const tabs = await chrome.tabs.query({url:['http://*/*','https://*/*'],discarded:false});
  const results = await Promise.allSettled(tabs.filter(tab => !storeExcluded(tab.url)).map(tab=>ensureInlineButtons(tab.id)));
  for (const result of results) {
    if (result.status !== 'rejected') continue;
    // Tabs may close, navigate, or withhold access while Chrome is applying an extension update.
    const message = String(result.reason?.message || result.reason);
    if (!/cannot access|cannot be scripted|missing host permission|extensions gallery|no tab|frame.*removed|tab.*closed/i.test(message)) {
      console.warn('拾帧未能连接已打开的网页按钮。',message);
    }
  }
}
