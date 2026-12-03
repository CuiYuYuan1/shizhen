import { mediaNetwork } from './network.js';
import { exportMedia } from './resource.js';
import { resourceFilename } from './shared.js';

let active = 0;
const workerURL = chrome.runtime.getURL('inline-worker.js');

async function callWorker(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || '后台下载服务已断开，请重试。');
  return result;
}

async function download({item, title}) {
  const signal = new AbortController().signal;
  const { fetchMedia } = mediaNetwork(item, signal);
  const {blob, ext} = await exportMedia(item, {signal, fetchMedia});
  const name = resourceFilename(title, item, ext);
  const url = URL.createObjectURL(blob);
  try {
    const {id} = await callWorker({type:'inline-save', url, name});
    // Each query wakes the worker independently, including after a long Chrome save prompt.
    while (!(await callWorker({type:'inline-state', id})).complete) {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return id;
  } finally { URL.revokeObjectURL(url); }
}

async function run(message) {
  active++;
  let result, downloadId;
  try {
    downloadId = await download(message);
    result = {ok:true};
  } catch (error) {
    result = {ok:false, error:error.message || '后台下载未完成。'};
    if (['document','audio'].includes(message.item.kind) &&
        error.permissionOrigin === new URL(message.item.url).origin) result.permissionOrigin = error.permissionOrigin;
  }
  try {
    await callWorker({type:'inline-finished', recipient:message.recipient, result, downloadId,
      key:message.key, sourceURL:message.sourceURL});
  } finally {
    if (--active === 0) void chrome.runtime.sendMessage({type:'inline-idle'}).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.tab || (sender.url && sender.url !== workerURL)) return;
  if (message?.type === 'inline-check-idle') respond({idle:active === 0});
  if (message?.type === 'inline-start') {
    void run(message).catch(error => console.error('拾帧无法返回下载结果', error.message));
    respond({ok:true});
  }
});
