import { assetKey, createRevealGrant, findExisting, rememberSaved, revealInline, sourceReference } from './history.js';
import { resolveInlineMedia } from './inline-source.js';
import { mediaURL, permissionPattern } from './shared.js';
import { syncInlineSites } from './inline-sites.js';
import { registerReleaseChecks } from './updates.js';

registerReleaseChecks();

const offscreenURL = chrome.runtime.getURL('offscreen.html');
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Starting a job and closing the shared document must never overlap.
let documentOperation = Promise.resolve();
function withDocument(operation) {
  const result = documentOperation.then(operation);
  documentOperation = result.catch(() => {});
  return result;
}

chrome.runtime.onInstalled.addListener(async ({reason}) => {
  if (reason === 'update') await syncInlineSites({restore:true});
});
chrome.permissions.onRemoved.addListener(async ({origins}) => {
  if (origins?.length) await syncInlineSites({removed:origins});
});

async function start(message, sender) {
  if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || !sender.documentId ||
      typeof message.requestId !== 'string' || !uuid.test(message.requestId)) {
    throw new Error('请从网页上对应资源的下载按钮重试。');
  }
  const page = mediaURL(sender.url);
  if (sender.origin !== page.origin) throw new Error('页面来源已变化，请刷新后重试。');
  if (message.grantOrigin !== undefined) {
    const target = message.target;
    const source = mediaURL(target?.src);
    if (!['audio','document'].includes(target?.kind) || source.hostname.includes('*') ||
        source.origin !== message.grantOrigin || mediaURL(target.pageURL).origin !== sender.origin) {
      throw new Error('文件来源已变化，请重新选择。');
    }
    // Ask synchronously from the forwarded click, before resolving the file or losing the user gesture.
    const granted = await chrome.permissions.request({origins:[permissionPattern(source.href)]});
    if (!granted) return {ok:false, permissionOrigin:source.origin, error:'未获得读取该文件站点的权限。'};
  }
  const { item, title, sourceURL } = await resolveInlineMedia(message.target, page.href, {
    tabId: sender.tab.id, documentIds: [sender.documentId]
  });
  const recipient = {tabId:sender.tab.id, documentId:sender.documentId, requestId:message.requestId,
    privateMode:Boolean(sender.tab.incognito || chrome.extension?.inIncognitoContext)};
  const key = recipient.privateMode ? null : await assetKey(item);
  if (!recipient.privateMode && message.force !== true) {
    const id = await findExisting(key, false);
    if (id !== null) return {ok:true, existing:true, revealToken:await createRevealGrant(id, recipient)};
  }
  const reference = sourceReference(sourceURL || message.target.pageURL);
  await withDocument(async () => {
    const contexts = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[offscreenURL]});
    if (!contexts.length) {
      await chrome.offscreen.createDocument({url:'offscreen.html', reasons:['BLOBS', 'WORKERS'],
        justification:'后台处理所选文件，让用户在 Chrome 完成保存时继续浏览原页。'});
    }
    const reply = await chrome.runtime.sendMessage({type:'inline-start', item, title,
      recipient, key, sourceURL:reference.sourceURL});
    if (!reply?.ok) throw new Error(reply?.error || '后台导出未启动，请重试。');
  });
  return {ok:true, accepted:true};
}

async function handleOffscreen(message) {
  if (message.type === 'inline-save') {
    const prefix = 'blob:' + chrome.runtime.getURL('');
    if (typeof message.url !== 'string' || !message.url.startsWith(prefix) || !uuid.test(message.url.slice(prefix.length))) {
      throw new Error('后台文件无效。');
    }
    const id = await chrome.downloads.download({url:message.url, filename:message.name, conflictAction:'uniquify', saveAs:false});
    return {ok:true, id};
  }
  if (message.type === 'inline-state') {
    const [download] = await chrome.downloads.search({id:message.id});
    if (!download) throw new Error('下载记录已移除。');
    if (download.state === 'interrupted') {
      throw new Error(download.error === 'USER_CANCELED' ? '已取消保存。' : '下载中断：' + (download.error || '请重试。'));
    }
    return {ok:true, complete:download.state === 'complete'};
  }
  if (message.type === 'inline-finished') {
    const {tabId, documentId, requestId} = message.recipient;
    const result = {...message.result};
    if (result.ok && Number.isInteger(message.downloadId)) {
      try {
        await rememberSaved(message.key, message.downloadId, message.sourceURL, message.recipient.privateMode);
        result.revealToken = await createRevealGrant(message.downloadId, message.recipient);
      } catch { result.historyError = true; }
    }
    if (result.permissionOrigin && await chrome.permissions.contains({origins:[permissionPattern(result.permissionOrigin)]})) {
      delete result.permissionOrigin;
    }
    try {
      await chrome.tabs.sendMessage(tabId, {type:'inline-result', requestId, ...result}, {documentId});
    } catch { /* The source document can close while the file is being saved. */ }
    return {ok:true};
  }
  // The offscreen document sends this only after releasing the final job's Blob.
  await withDocument(async () => {
    const reply = await chrome.runtime.sendMessage({type:'inline-check-idle'});
    if (reply?.idle) await chrome.offscreen.closeDocument();
  });
  return {ok:true};
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  let operation;
  if (message?.type === 'inline-download' && sender.tab) {
    operation = start(message, sender);
  } else if (message?.type === 'inline-reveal' && sender.tab && sender.frameId === 0 && sender.documentId) {
    operation = revealInline(message.revealToken, sender);
  } else if (!sender.tab && sender.url === offscreenURL &&
      ['inline-save','inline-state','inline-finished','inline-idle'].includes(message?.type)) {
    operation = handleOffscreen(message);
  } else return;
  operation.then(respond, error => respond({ok:false, error:error.message || '后台下载失败，请重试。',
    ...(error.permissionOrigin && {permissionOrigin:error.permissionOrigin})}));
  return true;
});
