import { resourceFilename, normalizedItem, permissionPattern, canRemix } from './shared.js';
import { mediaNetwork } from './network.js';
import { assetKey, rememberSaved } from './history.js';
import { exportMedia } from './resource.js';
import {openRemix} from './remix-launch.js';
import {readSettings,saveOptions} from './settings.js';
import {tempScope} from './temp-store.js';
import {makeThumbnail} from './thumbnail.js';

const el = Object.fromEntries(['title','subtitle','status','progress','cancel','retry','grant','reveal','remix','original','detail']
  .map(id => [id, document.getElementById(id)]));
let job;
let controller;
let missingOrigin;
let completedId;
let original;
// Temp files of the current export. Large files live there until Chrome has saved them.
let scope;

function release() {
  const current = scope;
  scope = null;
  return current?.dispose();
}

function update(status, detail = '') {
  el.status.textContent = status;
  el.detail.textContent = detail;
}

function awaitSaved(id, signal) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      chrome.downloads.onChanged.removeListener(changed);
      chrome.downloads.onErased.removeListener(erased);
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(id);
    }
    function inspect(state, error) {
      if (state === 'complete') finish();
      if (state === 'interrupted') finish(new Error(error === 'USER_CANCELED' ? '已取消保存。' : 'Chrome 未完成保存：' + (error || '下载中断')));
    }
    function changed(change) { if (change.id === id) inspect(change.state?.current, change.error?.current); }
    function erased(removed) { if (removed === id) finish(new Error('下载记录已移除。')); }
    function abort() {
      chrome.downloads.cancel(id).catch(() => {});
      finish(new DOMException('已取消', 'AbortError'));
    }
    chrome.downloads.onChanged.addListener(changed);
    chrome.downloads.onErased.addListener(erased);
    signal.addEventListener('abort', abort, {once:true});
    if (signal.aborted) return abort();
    // Small files may finish before the listener is attached.
    (async () => {
      try {
        const [current] = await chrome.downloads.search({id});
        if (current) inspect(current.state, current.error);
        else erased(id);
      } catch (error) { finish(error); }
    })();
  });
}

async function save(blob, ext, signal, variant = 'default') {
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  try {
    const id = await chrome.downloads.download({
      url, filename: resourceFilename(job.title, job.item, ext, job.options.naming), conflictAction: 'uniquify', saveAs: false
    });
    await awaitSaved(id, signal);
    if (!job.privateMode) {
      try {
        await rememberSaved(await assetKey(job.item, variant), id, job.sourceURL, false,
          {title:job.title, kind:job.item.kind, thumbnail:await makeThumbnail(blob, job.item.kind, signal)});
      } catch { job.historyError = true; }
    }
    return id;
  } finally { URL.revokeObjectURL(url); }
}

async function run() {
  if (!job || controller) return;
  const current = new AbortController();
  controller = current;
  let net;
  void release();
  scope = tempScope();
  el.retry.hidden = el.grant.hidden = el.reveal.hidden = el.remix.hidden = el.original.hidden = true;
  el.cancel.hidden = el.progress.hidden = false;
  el.progress.removeAttribute('value');
  const reading = {video:'正在读取并合成视频', image:'正在读取原图', audio:'正在读取音频', document:'正在读取文档',archive:'正在读取压缩包',file:'正在读取附件'};
  update(reading[job.item.kind], '保存完成前请保留此标签页。');
  try {
    net = mediaNetwork(job.item, current.signal);
    const options = {signal: current.signal, fetchMedia: net.fetchMedia, imageFormat: job.options.imageFormat, scope, onProgress: fraction => {
      if (Number.isFinite(fraction)) el.progress.value = Math.min(0.98, Math.max(0, fraction));
    }};
    const result = await exportMedia(job.item,options);
    original = result.original;
    update('正在保存文件');
    completedId = await save(result.blob, result.ext, current.signal);
    el.progress.value = 1;
    el.reveal.hidden = false;
    el.remix.hidden = !canRemix(job.item);
    el.original.hidden = !original;
    update('下载完成', job.historyError ? '最近保存记录未能更新。' : '');
  } catch (error) {
    missingOrigin = net?.missingOrigin;
    el.progress.hidden = true;
    if (current.signal.aborted) {
      update('下载已取消');
    } else if (missingOrigin) {
      el.grant.hidden = false;
      update('需要媒体站点访问权限', 'Chrome 未能直接读取 ' + missingOrigin + '。允许读取该站点后可以重试。');
    } else {
      update('下载未完成', error.message || '请打开原帖刷新后重试。');
    }
    el.retry.hidden = false;
  } finally {
    el.cancel.hidden = true;
    controller = null;
    // 另存原始图片 may still need the export's files. Otherwise Chrome has finished with them.
    if (el.original.hidden) void release();
  }
}

el.cancel.addEventListener('click', () => controller?.abort());
el.retry.addEventListener('click', run);
el.remix.addEventListener('click', async () => {
  el.remix.disabled = true;
  try { await openRemix(job, (await chrome.tabs.getCurrent())?.windowId); }
  catch (error) { el.detail.textContent = error.message || '未能打开做同款。'; }
  finally { el.remix.disabled = false; }
});
el.grant.addEventListener('click', async () => {
  if (!missingOrigin || controller) return;
  try {
    const allowed = await chrome.permissions.request({origins:[permissionPattern(missingOrigin)]});
    if (allowed) await run(); else update('站点权限未授予', '你可以保留当前设置，或重新允许所选媒体站点。');
  } catch (error) { update('无法申请站点权限', error.message); }
});
el.reveal.addEventListener('click', async () => {
  try { await chrome.downloads.show(completedId); } catch { update('文件已下载', '请在 Chrome 下载记录中查看保存的位置。'); }
});
el.original.addEventListener('click', async () => {
  if (!original || controller) return;
  const current = new AbortController();
  controller = current;
  el.original.disabled = true;
  el.cancel.hidden = false;
  try {
    completedId = await save(original.blob, original.ext, current.signal, 'original');
    el.original.hidden = true;
    update('原件已保存', job.historyError ? '最近保存记录未能更新。' : '预览版与原格式文件均已保存。');
  } catch (error) { update('原件未保存', error.message); }
  finally {
    controller = null; el.cancel.hidden = true; el.original.disabled = false;
    if (el.original.hidden) void release();
  }
});

async function init() {
  try {
    const key = location.hash.slice(1);
    if (!/^job-[\da-f-]{36}$/.test(key)) throw new Error('请在帖子页面点击拾帧，再选择要下载的媒体。');
    const record = (await chrome.storage.session.get(key))[key];
    if (!record) throw new Error('本任务已打开或已过期，请从原帖子重新选择媒体。');
    await chrome.storage.session.remove(key);
    const item = normalizedItem(record.item);
    const tab = await chrome.tabs.getCurrent();
    job = {item, title:String(record.title || '帖子媒体'), sourceURL:record.sourceURL,
      privateMode:Boolean(record.privateMode || tab?.incognito || chrome.extension?.inIncognitoContext),
      options:saveOptions(await readSettings(), record.sourceURL || item.url)};
    el.title.textContent = job.title;
    el.subtitle.textContent = [item.label, new URL(item.url).hostname].join(' · ');
    await run();
  } catch (error) {
    el.progress.hidden = el.cancel.hidden = true;
    update('任务无法打开', error.message);
  }
}
init();
