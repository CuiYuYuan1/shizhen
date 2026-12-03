import { scanActiveTab, scanPostLink, startDownload } from './actions.js';
import { permissionPattern } from './shared.js';
import { enableInlineSite, inlineSiteID, syncInlineSites } from './inline-sites.js';
import { assetKey, savedDownloads, recordStore, listRecent, clearRecent, revealRecent, privateWindow } from './history.js';

const refresh = document.querySelector('#refresh');
const linkForm = document.querySelector('#link-form');
const linkInput = document.querySelector('#post-link');
const lookup = document.querySelector('#lookup');
const media = document.querySelector('#media');
const source = document.querySelector('#source');
const sourceLabel = document.querySelector('#source-label');
const pageTitle = document.querySelector('#page-title');
const items = document.querySelector('#items');
const count = document.querySelector('#count');
const hint = document.querySelector('#hint');
const message = document.querySelector('#message');
const announcement = document.querySelector('#announcement');
const enableInline = document.querySelector('#enable-inline');
const siteStatus = document.querySelector('#inline-site-status');
const currentView = document.querySelector('#current-view');
const recentView = document.querySelector('#recent-view');
const currentPanel = document.querySelector('#current-panel');
const recentPanel = document.querySelector('#recent-panel');
const recentItems = document.querySelector('#recent-items');
const recentStatus = document.querySelector('#recent-status');
const clearButton = document.querySelector('#clear-recent');
const clearPrompt = document.querySelector('#clear-prompt');
const confirmClear = document.querySelector('#confirm-clear');
const cancelClear = document.querySelector('#cancel-clear');
const inlineScript = chrome.runtime.getManifest().content_scripts[0];
const kinds = {image:'图片', video:'视频', audio:'音频', document:'文档'};
let inlineSite;

async function configureSiteButton(page) {
  const url = publicURL(page?.url);
  if (!url || !page.documentId) return;
  const origin = permissionPattern(url.href);
  if (inlineScript.matches.includes(origin)) return;
  const id = inlineSiteID(origin);
  const [registered] = await chrome.scripting.getRegisteredContentScripts({ids:[id]});
  if (registered && await chrome.permissions.contains({origins:[origin]})) return;
  if (inlineSite?.documentId === page.documentId) return;
  inlineSite = {origin, tabId:page.tabId, documentId:page.documentId};
  enableInline.hidden = false;
  // The toolbar gesture grants access to the current document; remembering the site is optional.
  try {
    await chrome.scripting.executeScript({target:{tabId:page.tabId, documentIds:[page.documentId]}, files:inlineScript.js});
    siteStatus.textContent = '本页快捷下载已开启。关闭弹窗，即可点媒体或附件旁的「↓ 下载」。';
    siteStatus.hidden = false;
  } catch {
    siteStatus.textContent = '当前页面未能显示快捷按钮，可从下方选择文件。';
    siteStatus.hidden = false;
  }
}

enableInline.addEventListener('click', async () => {
  if (!inlineSite || enableInline.disabled) return;
  const {origin, tabId, documentId} = inlineSite;
  enableInline.disabled = true;
  siteStatus.hidden = false;
  try {
    const granted = await chrome.permissions.request({origins:[origin]});
    if (!granted) {
      siteStatus.textContent = '允许访问该网站后，即可在网页里的媒体和附件旁显示下载按钮。';
      return;
    }
    await enableInlineSite(origin);
    enableInline.hidden = true;
    siteStatus.textContent = '已为此网站启用快捷下载。';
    try {
      await chrome.scripting.executeScript({target:{tabId, documentIds:[documentId]}, files:inlineScript.js});
    } catch {
      siteStatus.textContent = '已为此网站启用，刷新网页后生效。';
    }
  } catch (error) {
    siteStatus.textContent = '无法在此网站启用按钮：' + error.message;
  } finally {
    enableInline.disabled = false;
  }
});

function publicURL(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function paragraph(className, text) {
  const element = document.createElement('p');
  element.className = className;
  element.textContent = text;
  return element;
}

function details(item) {
  const parts = [kinds[item.kind]];
  const url = publicURL(item.url);
  if (url?.hostname === 'pbs.twimg.com' && (url.searchParams.get('name') === 'orig' || url.pathname.endsWith(':orig'))) {
    parts.push('原图');
  }
  const format = String(item.format || '').toUpperCase();
  if (format) parts.push(format === 'HLS' ? 'HLS → MP4' : format);
  if (Number.isFinite(item.width) && item.width > 0 && Number.isFinite(item.height) && item.height > 0) {
    parts.push(item.width + ' × ' + item.height);
  }
  return parts.join(' · ');
}

function itemRow(item, title, index, sourceURL, key) {
  const row = document.createElement('li');
  row.className = 'media-row';
  const thumb = document.createElement('div');
  thumb.className = 'thumb ' + item.kind;
  thumb.setAttribute('aria-hidden', 'true');
  if (item.kind === 'audio' || item.kind === 'document') thumb.textContent = item.format.toUpperCase();
  const preview = publicURL(item.thumbnail);
  if (preview) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove(), { once: true });
    img.src = preview.href;
    thumb.append(img);
  }
  const info = document.createElement('div');
  const label = item.label || kinds[item.kind] + ' ' + index;
  const name = paragraph('label', label);
  name.title = label;
  const error = paragraph('row-error', '');
  error.hidden = true;
  error.setAttribute('role', 'alert');
  info.append(name, paragraph('meta', details(item)), error);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'download';
  const actions = document.createElement('div');
  actions.className = 'save-actions';
  const again = document.createElement('button');
  again.type = 'button';
  again.className = 'text-action';
  again.textContent = '重新下载';
  let existingID = null;
  let state = '正在检查';
  function render() {
    const busy = state === '正在打开' || state === '正在检查' || state === '已建任务';
    const reveal = !busy && existingID !== null;
    button.textContent = reveal ? '显示文件' : state;
    button.setAttribute('aria-label', (reveal ? '在文件夹中显示' : button.textContent) + ' ' + label);
    button.classList.toggle('reveal', reveal);
    button.disabled = busy;
    again.hidden = existingID === null;
    again.disabled = busy;
  }
  function setSaved(id = existingID) {
    const moveFocus = id === null && document.activeElement === again;
    if ((id !== existingID || state === '正在检查') && state !== '正在打开') state = '下载';
    existingID = id;
    render();
    if (moveFocus) button.focus();
  }
  async function download(force) {
    if (button.disabled) return;
    const previousID = existingID;
    try {
      state = '正在打开';
      render();
      error.hidden = true;
      if (existingID !== null && !force) {
        await revealRecent(existingID);
        state = '下载';
        return;
      }
      const result = await startDownload(item, title, sourceURL, force);
      if (result?.existing) {
        state = '下载';
        setSaved(result.downloadId);
        announcement.textContent = '「' + label + '」已保存，可在文件夹中查看。';
        return;
      }
      state = existingID === previousID ? '已建任务' : '下载';
      announcement.textContent = '已为「' + label + '」打开下载任务。';
    } catch (reason) {
      state = '重试';
      error.textContent = reason?.message || '下载任务未能启动，请重试。';
      error.hidden = false;
      if (existingID !== null) void syncSavedRows();
    } finally {
      render();
    }
  }
  button.addEventListener('click', () => download(false));
  again.addEventListener('click', () => download(true));
  actions.append(button, again);
  row.append(thumb, info, actions);
  render();
  return {row, key, setSaved};
}

let latestScan = 0;
let currentRows = [];
let savedLoad = 0;
async function syncSavedRows() {
  const request = ++savedLoad;
  if (!currentRows.length) return;
  const rows = currentRows;
  try {
    const saved = await savedDownloads(rows.map(entry => entry.key), await privateWindow());
    if (request !== savedLoad || rows !== currentRows) return;
    for (const entry of rows) entry.setSaved(saved.get(entry.key) ?? null);
    message.hidden = true;
  } catch {
    if (request !== savedLoad || rows !== currentRows) return;
    for (const entry of rows) entry.setSaved();
    message.textContent = '暂时无法读取已保存状态，请重新扫描。';
    message.hidden = false;
  }
}

async function scan(url = '') {
  const request = ++latestScan;
  refresh.disabled = true;
  lookup.disabled = Boolean(url);
  media.setAttribute('aria-busy', 'true');
  source.hidden = count.hidden = hint.hidden = true;
  items.replaceChildren();
  currentRows = [];
  message.hidden = false;
  message.textContent = url ? '正在识别链接…' : '正在扫描页面…';
  announcement.textContent = '';
  try {
    const result = url ? await scanPostLink(url) : await scanActiveTab();
    if (request !== latestScan) return;
    if (result.page) await configureSiteButton(result.page);
    if (request !== latestScan) return;
    sourceLabel.textContent = url ? '链接来源' : '当前页面';
    const title = result.title || (url ? '文件来源' : '当前页面');
    pageTitle.textContent = title;
    pageTitle.title = title;
    source.hidden = false;
    const found = result.items.filter(item => item && Object.hasOwn(kinds, item.kind) && publicURL(item.url));
    if (found.length) {
      const keys = await Promise.all(found.map(item => assetKey(item)));
      if (request !== latestScan) return;
      currentRows = found.map((item, index) => itemRow(item, title, index + 1, result.sourceURL, keys[index]));
      items.append(...currentRows.map(entry => entry.row));
      count.textContent = found.length + ' 项';
      count.hidden = false;
      message.hidden = true;
      announcement.textContent = '找到 ' + found.length + ' 项可下载资源。';
      await syncSavedRows();
      if (request !== latestScan) return;
    } else {
      message.textContent = '页面中暂未发现可下载的资源。';
    }
    const emptyHint = url ? '可粘贴公开帖子或文件本身的链接。' : '展开正文或附件，或播放音视频后再扫描。';
    hint.textContent = result.hint || (found.length ? '' : emptyHint);
    hint.hidden = !hint.textContent;
  } catch (reason) {
    if (request !== latestScan) return;
    message.textContent = reason?.message || (url ? '无法识别该链接。' : '无法扫描当前页面，请在普通网页中重新打开拾帧。');
  } finally {
    if (request === latestScan) {
      media.setAttribute('aria-busy', 'false');
      refresh.disabled = lookup.disabled = false;
    }
  }
}

const savedTime = new Intl.DateTimeFormat(undefined, {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'});

function recentRow(entry) {
  const row = document.createElement('li');
  row.className = 'recent-row';
  row.dataset.downloadId = String(entry.downloadId);
  const name = paragraph('label', entry.filename);
  name.title = entry.filename;
  const source = publicURL(entry.sourceURL);
  const metadata = [savedTime.format(entry.savedAt), source?.host];
  const meta = paragraph('meta', metadata.filter(Boolean).join(' · '));
  const unavailable = document.createElement('span');
  unavailable.textContent = ' · 文件不可用';
  unavailable.hidden = entry.available;
  meta.append(unavailable);
  const actions = document.createElement('div');
  actions.className = 'recent-actions';
  const show = document.createElement('button');
  show.className = 'text-action';
  show.type = 'button';
  show.hidden = !entry.available;
  show.textContent = '显示文件';
  show.setAttribute('aria-label', '在文件夹中显示 ' + entry.filename);
  show.addEventListener('click', async () => {
    try {
      await revealRecent(entry.downloadId);
    } catch (error) {
      recentStatus.hidden = false;
      recentStatus.textContent = error.message || '无法定位这个文件。';
    }
  });
  actions.append(show);
  if (source) {
    const link = document.createElement('a');
    link.href = source.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'text-action';
    link.textContent = entry.sourceKind === 'site' ? '打开来源网站' : '回到来源';
    actions.append(link);
  }
  row.append(name, meta, actions);
  return row;
}

function updateAvailability(downloadId, available) {
  void syncSavedRows();
  if (recentPanel.hidden) return;
  const row = recentItems.querySelector('[data-download-id="' + downloadId + '"]');
  if (!row) return;
  const button = row.querySelector('button');
  if (!available && document.activeElement === button) (row.querySelector('a') || recentView).focus();
  button.hidden = !available;
  row.querySelector('.meta span').hidden = available;
}
chrome.downloads.onErased.addListener(id => updateAvailability(id, false));
chrome.downloads.onChanged.addListener(change => {
  if (change.exists) updateAvailability(change.id, change.exists.current);
});
chrome.storage.local.onChanged.addListener(changes => {
  if (Object.hasOwn(changes, recordStore)) void syncSavedRows();
});

let recentLoad = 0;
async function loadRecent() {
  const request = ++recentLoad;
  recentItems.replaceChildren();
  clearButton.hidden = clearPrompt.hidden = true;
  recentStatus.hidden = false;
  recentStatus.textContent = '正在读取保存记录…';
  try {
    const entries = await listRecent();
    const emptyPrivate = !entries.length && await privateWindow();
    if (recentLoad !== request) return;
    recentItems.replaceChildren(...entries.map(recentRow));
    clearButton.hidden = entries.length === 0;
    recentStatus.hidden = entries.length > 0;
    recentStatus.textContent = emptyPrivate ? '无痕窗口的下载仅在本次保存后提供定位。' :
      (entries.length ? '' : '还没有保存记录。下载完成后，文件会出现在这里。');
  } catch (error) {
    if (recentLoad === request) recentStatus.textContent = error.message || '读取保存记录失败。';
  }
}

function chooseView(recent) {
  currentPanel.hidden = refresh.hidden = recent;
  recentPanel.hidden = !recent;
  currentView.setAttribute('aria-pressed', String(!recent));
  recentView.setAttribute('aria-pressed', String(recent));
  if (recent) loadRecent();
}

currentView.addEventListener('click', () => chooseView(false));
recentView.addEventListener('click', () => chooseView(true));
clearButton.addEventListener('click', () => {
  clearButton.hidden = true;
  clearPrompt.hidden = false;
  cancelClear.focus();
});
cancelClear.addEventListener('click', () => {
  clearPrompt.hidden = true;
  clearButton.hidden = false;
  clearButton.focus();
});
confirmClear.addEventListener('click', async () => {
  confirmClear.disabled = cancelClear.disabled = true;
  try {
    await clearRecent();
    await loadRecent();
    recentView.focus();
  } catch (error) {
    recentStatus.textContent = error.message || '清空记录失败，请重试。';
    recentStatus.hidden = false;
  } finally {
    confirmClear.disabled = cancelClear.disabled = false;
  }
});
refresh.addEventListener('click', () => scan());
linkForm.addEventListener('submit', event => {
  event.preventDefault();
  scan(linkInput.value.trim());
});
scan();
syncInlineSites().catch(error => console.warn('无法同步已启用的快捷下载网站', error.message));
