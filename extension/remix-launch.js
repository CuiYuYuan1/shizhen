import {normalizedItem} from './shared.js';

export async function openRemix({item, filename, title, downloadId}, windowId) {
  const source = item ? {item:normalizedItem(item)} : {filename:String(filename || '').slice(0,255)};
  if (!item && downloadId!==undefined) {
    if (!Number.isSafeInteger(downloadId)||downloadId<0) throw new Error('保存记录无效。');
    source.downloadId=downloadId;
  }
  if (!source.item && !source.filename && source.downloadId===undefined) throw new Error('请选择要分析的资源。');
  const key = 'remix-' + crypto.randomUUID();
  await chrome.storage.session.set({[key]:{...source,title:String(title || '').slice(0,200)}});
  try {
    await chrome.tabs.create({url:chrome.runtime.getURL('remix.html#' + key),
      ...(Number.isInteger(windowId) && {windowId})});
  } catch (error) {
    await chrome.storage.session.remove(key);
    throw error;
  }
}
