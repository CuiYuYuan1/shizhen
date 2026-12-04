import { assetKey, createRevealGrant, findExisting, rememberSaved, revealInline, sourceReference } from './history.js';
import { resolveInlineMedia } from './inline-source.js';
import { startDownload } from './actions.js';
import { mediaURL, permissionPattern, canRemix } from './shared.js';
import { removeLegacyInlineSites, restoreOpenPageButtons } from './inline-sites.js';
import { registerReleaseChecks } from './updates.js';
import { openRemix } from './remix-launch.js';
import { handleBiliRead } from './bili-read.js';
import {buildJobs,inspectJobs,updateJobs} from './toolbar-jobs.js';
import {readSettings,saveOptions} from './settings.js';

registerReleaseChecks();

const offscreenURL = chrome.runtime.getURL('offscreen.html');
const biliReaders = new Set([offscreenURL,chrome.runtime.getURL('download.html'),chrome.runtime.getURL('remix.html')]);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Starting a job and closing the shared document must never overlap.
let documentOperation = Promise.resolve();
function withDocument(operation) {
  const result = documentOperation.then(operation);
  documentOperation = result.catch(() => {});
  return result;
}
async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[offscreenURL]});
  if (!contexts.length) await chrome.offscreen.createDocument({url:'offscreen.html', reasons:['BLOBS','WORKERS'],
    justification:'在后台处理并保存所选媒体和附件。'});
}

async function toolbar(message,sender) {
  const privateMode=Boolean(chrome.extension?.inIncognitoContext || sender.tab?.incognito || message.privateMode);
  return withDocument(async()=>{
    if(message.type==='popup-inspect'){
      if(!Array.isArray(message.keys)||message.keys.length>160)throw Error('无效的资源列表。');
      return {ok:true,states:await inspectJobs(privateMode,message.keys)};
    }
    if(message.type==='popup-cancel'){
      if(!/^[\da-f]{64}$/.test(message.key))throw Error('无效下载任务。');
      return chrome.runtime.sendMessage({type:'toolbar-stop',privateMode,key:message.key});
    }
    const items=await buildJobs(message,privateMode);
    if(!items.length)return {ok:true,count:0};
    await ensureOffscreen();
    return chrome.runtime.sendMessage({type:'toolbar-enqueue',items});
  });
}

chrome.runtime.onInstalled.addListener(async ({reason}) => {
  if (reason === 'update') await Promise.all([removeLegacyInlineSites(),restoreOpenPageButtons()]);
  else if (reason === 'install') await restoreOpenPageButtons();
});

async function start(message, sender) {
  if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || !sender.documentId ||
      typeof message.requestId !== 'string' || !uuid.test(message.requestId)) {
    throw new Error('请从网页上对应资源的下载按钮重试。');
  }
  const page = mediaURL(sender.url);
  if (sender.origin !== page.origin) throw new Error('页面来源已变化，请刷新后重试。');
  const openPage = message.type === 'inline-note-download-page';
  if (openPage && (sender.origin !== 'https://www.xiaohongshu.com' || message.target?.kind !== 'image' ||
      !Number.isInteger(message.target.noteImageIndex) || message.grantOrigin !== undefined)) {
    throw new Error('请从当前笔记的图片上打开下载页。');
  }
  if (message.grantOrigin !== undefined) {
    const target = message.target;
    const source = mediaURL(target?.src);
    if (!['audio','document','image','video','archive','file'].includes(target?.kind ?? 'video') || source.hostname.includes('*') ||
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
  if (message.type === 'inline-remix') {
    if (!canRemix(item)) throw Error('此附件当前仅支持保存原件。');
    await openRemix({item, title}, sender.tab.windowId);
    return {ok:true};
  }
  const recipient = {tabId:sender.tab.id, documentId:sender.documentId, requestId:message.requestId,
    privateMode:Boolean(sender.tab.incognito || chrome.extension?.inIncognitoContext)};
  if (openPage) {
    // resolveInlineMedia has bound this slide to its original image. Only the extension's
    // download page may request permission for the resulting host.
    const job = await startDownload(item,title,sourceURL,message.force === true,sender.tab);
    if (!job.existing) return {ok:true,opened:true};
    return {ok:true,existing:true,revealToken:await createRevealGrant(job.downloadId,recipient)};
  }
  // jobKey lets the page and the toolbar share one transfer. Private windows keep no history key.
  const jobKey = await assetKey(item);
  const key = recipient.privateMode ? null : jobKey;
  if (!recipient.privateMode && message.force !== true) {
    const id = await findExisting(key, false);
    if (id !== null) return {ok:true, existing:true, revealToken:await createRevealGrant(id, recipient)};
  }
  const reference = sourceReference(sourceURL || message.target.pageURL);
  const options = saveOptions(await readSettings(), reference.sourceURL || item.url);
  await withDocument(async () => {
    await ensureOffscreen();
    const reply = await chrome.runtime.sendMessage({type:'inline-start', item, title,
      recipient, key, jobKey, sourceURL:reference.sourceURL, options});
    if (!reply?.ok) throw new Error(reply?.error || '后台导出未启动，请重试。');
  });
  return {ok:true, accepted:true};
}

// A page asks to stop its save or checks that the save still exists after the offscreen document
// may have crashed. Only the document that started the request can address it.
async function inlineControl(message, sender) {
  if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || !sender.documentId ||
      typeof message.requestId !== 'string' || !uuid.test(message.requestId)) throw new Error('请从网页上对应资源的按钮重试。');
  const recipient = {tabId:sender.tab.id, documentId:sender.documentId, requestId:message.requestId};
  const stop = message.type === 'inline-cancel';
  const absent = stop ? {ok:true, cancelled:true} : {ok:true, alive:false};
  const contexts = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[offscreenURL]});
  if (!contexts.length) return absent;
  try {
    const reply = await chrome.runtime.sendMessage({type:stop ? 'inline-stop' : 'inline-alive', recipient});
    return reply?.ok ? reply : absent;
  } catch { return absent; }
}

async function handleOffscreen(message) {
  if(message.type==='toolbar-state'){
    for (const state of Object.values(message.updates)) {
      if (state.permissionOrigin && await chrome.permissions.contains({origins:[permissionPattern(state.permissionOrigin)]})) delete state.permissionOrigin;
    }
    await updateJobs(message.privateMode,message.updates);
    return {ok:true};
  }
  if(message.type==='toolbar-saved'){
    const {key,historyKey,downloadId,sourceURL,privateMode,original}=message;
    const variant=message.variant==='original' ? 'original' : 'default';
    let historyError=false;
    try{if(historyKey)await rememberSaved(historyKey,downloadId,sourceURL,privateMode,
      {title:message.title,kind:message.kind,thumbnail:message.thumbnail})}
    catch{historyError=true}
    await updateJobs(privateMode,{[key]:{phase:'done',downloadId,original,variant,historyError}});
    return {ok:true,historyError};
  }
  if(message.type==='cancel-file'){
    try {
      await chrome.downloads.cancel(message.id);
    } catch (error) {
      const [file]=await chrome.downloads.search({id:message.id});
      if(file?.state==='complete')return {ok:true,complete:true};
      if(file?.state!=='interrupted')throw error;
    }
    const [file]=await chrome.downloads.search({id:message.id});
    return {ok:true,complete:file?.state==='complete'};
  }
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
        // The shared queue records the save once, before it tells every page that asked for the file.
        if (message.recorded !== true) {
          await rememberSaved(message.key, message.downloadId, message.sourceURL, message.recipient.privateMode);
        }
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
    const contexts = await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[offscreenURL]});
    if (!contexts.length) return;
    const reply = await chrome.runtime.sendMessage({type:'inline-check-idle'});
    if (reply?.idle) await chrome.offscreen.closeDocument();
  });
  return {ok:true};
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  let operation;
  if (message?.type === 'bili-read' && biliReaders.has(sender.url?.split('#')[0])) {
    operation = handleBiliRead(message);
  } else if (sender.url===chrome.runtime.getURL('popup.html') && ['popup-download','popup-inspect','popup-cancel'].includes(message?.type)) {
    operation=toolbar(message,sender);
  } else if (['inline-download','inline-remix','inline-note-download-page'].includes(message?.type) && sender.tab) {
    operation = start(message, sender);
  } else if (message?.type === 'inline-reveal' && sender.tab && sender.frameId === 0 && sender.documentId) {
    operation = revealInline(message.revealToken, sender);
  } else if (['inline-cancel','inline-alive'].includes(message?.type) && sender.tab) {
    operation = inlineControl(message, sender);
  } else if (!sender.tab && sender.url === offscreenURL &&
      ['inline-save','inline-state','inline-finished','inline-idle','cancel-file','toolbar-state','toolbar-saved'].includes(message?.type)) {
    operation = handleOffscreen(message);
  } else return;
  operation.then(respond, error => respond({ok:false, error:error.message || '后台下载失败，请重试。',
    ...(error.permissionOrigin && {permissionOrigin:error.permissionOrigin})}));
  return true;
});
