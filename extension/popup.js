import './ui-text.js';
import {ensureInlineButtons} from './inline-sites.js';
import { scanActiveTab, scanPostLink } from './actions.js';
import {followFeed} from './feed-watch.js';
import { canRemix, mediaQualityLabel, permissionPattern, resourceFromLink } from './shared.js';
import { assetKey, savedDownloads, recordStore, listRecent, clearRecent, forgetRecent, revealRecent, privateWindow } from './history.js';
import {openRemix} from './remix-launch.js';
import {publishingEnabled, publishKind} from './publish-kinds.js';
import {jobStore,inProgress,forgetFinished} from './toolbar-jobs.js';
import {readSettings, updateSettings, historyLimits, inlineEnabled, setInlineSite, siteKey, storageKey} from './settings.js';
import {spaced} from './share-links.js';

let language = (await readSettings()).uiLanguage;
const t = text => globalThis.shizhenText(language, text);
const english = () => language === 'en';
const languageButton = document.querySelector('#ui-language');
function renderLanguage() {
  document.documentElement.lang = language;
  for (const node of document.querySelectorAll('[data-ui]')) node.textContent = t(node.dataset.ui);
  for (const node of document.querySelectorAll('[data-ui-aria]')) node.setAttribute('aria-label', t(node.dataset.uiAria));
  for (const node of document.querySelectorAll('[data-ui-placeholder]')) node.placeholder = t(node.dataset.uiPlaceholder);
  languageButton.lang = english() ? 'zh-CN' : 'en';
  languageButton.textContent = english() ? '中文' : 'English';
  languageButton.setAttribute('aria-label', english() ? '切换到中文' : 'Switch to English');
}
renderLanguage();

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
const downloadAll = document.querySelector('#download-all');
const hint = document.querySelector('#hint');
const message = document.querySelector('#message');
const announcement = document.querySelector('#announcement');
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
const siteBar = document.querySelector('#site-bar');
const siteToggle = document.querySelector('#site-toggle');
const siteHost = document.querySelector('#site-host');
const siteHint = document.querySelector('#site-hint');
const openPage = document.querySelector('#open-page');
const recentCount = document.querySelector('#recent-count');
const recentTools = document.querySelector('#recent-tools');
const recentSearch = document.querySelector('#recent-search');
const kindButtons = [...document.querySelectorAll('#kind-filters button')];
const kinds = {image:'图片', video:'视频', audio:'音频', document:'文档', archive:'压缩包', file:'附件'};
// An already-open document may predate installation, or Chrome may grant access only on click.
async function ensurePageButtons(page) {
  if (!page.documentId || !publicURL(page.url)) return;
  try {
    await ensureInlineButtons(page.tabId,page.documentId);
  } catch {
    siteStatus.textContent = t('此页无法显示快捷按钮，可从下方的资源列表下载。');
    siteStatus.hidden = false;
  }
}

async function triggerPageSpider(page) {
  if (!page?.tabId || !page?.documentId || !publicURL(page.url)) return;
  try {
    const settings = await readSettings();
    if (settings.spiderEffect === false) return;
    const target = {tabId: page.tabId, documentIds: [page.documentId]};
    await chrome.scripting.executeScript({target, files: ['spider-engine.js']});
    await chrome.scripting.executeScript({
      target,
      func: () => globalThis.shizhenSpider?.runPageCrawl({maxTargets: 24})
    });
  } catch { /* Ignore pages where script injection is unavailable. */ }
}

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
  const parts = [t(kinds[item.kind])];
  const format = String(item.format || '').toUpperCase();
  if (format && format !== 'IMAGE') parts.push(format === 'HLS' ? 'HLS → MP4' : format);
  const quality = mediaQualityLabel(item, language);
  if (quality) parts.push(quality);
  return parts.join(' · ');
}

function remixButton(source, onError) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = t('做同款');
  btn.className = 'text-action';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
      await openRemix(source, tab?.windowId);
    } catch (error) {
      onError(error.message || '未能打开做同款。');
    } finally { btn.disabled = false; }
  });
  return btn;
}

function itemRow(item, title, index, sourceURL, key) {
  const row = document.createElement('li');
  row.className = 'media-row';
  const thumb = document.createElement('div');
  thumb.className = 'thumb ' + item.kind;
  thumb.setAttribute('aria-hidden', 'true');
  if (['audio','document','archive','file'].includes(item.kind)) thumb.textContent = item.format.toUpperCase();
  const meta = paragraph('meta', details(item));
  const preview = publicURL(item.thumbnail);
  if (preview) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove(), { once: true });
    if (item.kind === 'image' && preview.href === item.url && !(item.width && item.height)) {
      img.addEventListener('load', () => {
        meta.textContent = details({...item, width:img.naturalWidth, height:img.naturalHeight});
      }, {once:true});
    }
    img.src = preview.href;
    thumb.append(img);
  }
  const info = document.createElement('div');
  const label = item.label || t(kinds[item.kind]) + ' ' + index;
  const name = paragraph('label', label);
  name.title = label;
  const error = paragraph('row-error', '');
  error.hidden = true;
  error.setAttribute('role', 'alert');
  info.append(name, meta, error);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'download';
  const actions = document.createElement('div');
  actions.className = 'save-actions';
  const extra = (text,handler) => {
    const control=document.createElement('button');
    control.type='button';control.className='text-action';control.textContent=text;
    control.addEventListener('click',()=>handler().catch(e=>showError(e.message)));
    return control;
  };
  const reveal=extra(t('显示文件'),async()=>{await chrome.downloads.show(entry.savedId())});
  const cancel=extra(t('取消下载'),()=>workerRequest('popup-cancel',{key}));
  const original=extra(t('保存原格式'),()=>startRows([entry],true,true));
  const meter=document.createElement('progress');
  meter.className='row-progress';meter.max=100;
  meter.setAttribute('aria-label',english() ? 'Download progress: '+label : label+' 下载进度');
  const caption=document.createElement('span');
  caption.className='button-caption';
  button.append(meter,caption);
  let historyId=null,job=null,checking=true,starting=false,feedback='';
  function showError(text){feedback=text;render()}
  const entry={row,key,item,title,sourceURL,
    // 「显示文件」keeps pointing at the usual export after an extra original-format copy.
    savedId:()=>job?.phase==='done'&&(job.variant!=='original'||historyId===null)?job.downloadId:historyId,
    available:()=>!checking && !starting && !inProgress(job) && !job?.permissionOrigin && entry.savedId()===null,
    setJob(value){
      if(job?.updated===value?.updated && job?.phase===value?.phase && job?.percent===value?.percent)return;
      job=value;feedback='';render();
    },
    setSaved(id){historyId=id;checking=false;render()},
    setStarting(value){starting=value;if(value)feedback='';render()},
    showError};
  function render(){
    const working=inProgress(job),saved=entry.savedId()!==null;
    const percent=job?.percent;
    let text=t(saved?'重新下载':'下载');
    if(working)text=job.phase==='queued'?t('排队中'):job.phase==='saving'?t('正在保存'):Number.isFinite(percent)?t('下载')+' '+percent+'%':t('正在下载');
    else if(starting)text=t('正在排队');
    else if(checking)text=t('正在检查');
    else if(job?.permissionOrigin)text=t('授权并重试');
    else if(job?.phase==='failed'||job?.phase==='cancelled')text=t('重试下载');
    caption.textContent=text;
    button.setAttribute('aria-label',text+' '+label);
    button.classList.toggle('is-running',working);
    button.classList.toggle('saved',saved&&!working);
    button.disabled=working||starting||checking;
    meter.hidden=!working;
    if(job?.phase==='saving')meter.value=99;
    else if(Number.isFinite(percent))meter.value=percent;
    else meter.removeAttribute('value');
    reveal.hidden=!saved||working||starting;
    reveal.setAttribute('aria-label',english() ? 'Show in folder: '+label : '在文件夹中显示 '+label);
    original.hidden=working||starting||!job?.original||(job.phase==='done'&&job.variant==='original');
    cancel.hidden=!working;
    error.textContent=t(feedback||job?.error||(job?.historyError?'文件已保存，最近记录写入失败。':''));
    error.hidden=!error.textContent;
  }
  button.addEventListener('click',async()=>{
    if(button.disabled)return;
    try{
      if(job?.permissionOrigin){
        const granted=await chrome.permissions.request({origins:[permissionPattern(job.permissionOrigin)]});
        if(!granted){showError('未获得该文件来源的读取权限。');return;}
      }
      const retry=job?.phase==='failed' || job?.phase==='cancelled';
      // Retrying a failed original-format save repeats it. After any success the button saves the usual file again.
      await startRows([entry],entry.savedId()!==null || retry,retry && job?.variant==='original');
    } catch(e){showError(e.message||'下载未启动，请重试。')}
  });
  actions.append(button,cancel,reveal,original);
  if(canRemix(item)) actions.append(remixButton({item,title},showError));
  row.append(thumb,info,actions);
  render();return entry;
}

let latestScan=0,currentRows=[],savedLoad=0,privateMode=false,events=0,batchPending=false;
async function workerRequest(type,data) {
  const reply=await chrome.runtime.sendMessage({type,privateMode,...data});
  if(!reply?.ok)throw Error(reply?.error||'后台下载服务未能响应，请重试。');
  return reply;
}
function renderBatch() {
  downloadAll.hidden=!currentRows.length;
  downloadAll.disabled=batchPending||!currentRows.some(r=>r.available());
  downloadAll.textContent=currentRows.length && currentRows.every(r=>r.savedId()!==null) ? t('已全部下载'):t('一键下载');
}
async function startRows(rows,force=false,original=false) {
  if(!rows.length)return;
  for(const r of rows)r.setStarting(true);
  renderBatch();
  try{
    const result=await workerRequest('popup-download',{items:rows.map(r=>r.item),title:rows[0].title,sourceURL:rows[0].sourceURL,force,original});
    announcement.textContent=result.count ? (english() ? 'Queued '+result.count+' for download.' : '已加入后台下载，共 '+result.count+' 项。') : t('这些资源已保存或正在下载。');
    await syncSavedRows();
  }finally{for(const r of rows)r.setStarting(false);renderBatch()}
}
downloadAll.addEventListener('click',async()=>{
  if(downloadAll.disabled)return;
  batchPending=true;
  try{await startRows(currentRows.filter(r=>r.available()))}
  catch(e){message.textContent=t(e.message);message.hidden=false}
  finally{batchPending=false;renderBatch()}
});

async function syncSavedRows() {
  const request=++savedLoad,rows=currentRows;
  if(!rows.length)return;
  const keys=rows.map(r=>r.key),before=events;
  try{
    const [saved,snapshot]=await Promise.all([savedDownloads(keys,privateMode),workerRequest('popup-inspect',{keys})]);
    if(request!==savedLoad||rows!==currentRows)return;
    for(const r of rows){
      if(before===events)r.setJob(snapshot.states[r.key]||null);
      r.setSaved(saved.get(r.key)??null);
    }
  }catch(e){
    if(request!==savedLoad||rows!==currentRows)return;
    for(const r of rows)r.setSaved(null);
    message.textContent=t(e.message||'暂时无法读取下载状态。');message.hidden=false;
  }
  renderBatch();
}
chrome.storage.session.onChanged.addListener(changes=>{
  const change=changes[jobStore(privateMode)];
  if(!change)return;
  events++;
  for(const r of currentRows) r.setJob(change.newValue?.[r.key]||null);
  renderBatch();
});

let feedPage = null, feedWatch = null;
function syncFeedWatch() {
  const page = currentPanel.hidden ? null : feedPage;
  if (feedWatch?.page === page) return;
  if (feedWatch && page && feedWatch.page.documentId === page.documentId) {
    feedWatch.page = page;
    return;
  }
  feedWatch?.port?.disconnect();
  feedWatch = null;
  if (!page) return;
  const watch = feedWatch = {page};
  let busy = false, pending = false;
  async function update() {
    pending = true;
    if (busy) return;
    busy = true;
    try {
      let previous = watch.page, newest = null;
      while (pending && feedWatch === watch) {
        pending = false;
        const result = await scanActiveTab(previous);
        if (feedWatch !== watch) return;
        if (result?.inactive) { feedPage = null; syncFeedWatch(); return; }
        if (result) {
          newest = result;
          previous = result.page;
          // A public post lookup can outlast the card it was for. Check the local
          // signature again before rendering; an unchanged card makes no request.
          pending = Boolean(previous?.feedSignature);
        }
        if (!pending && newest) {
          await scan('',{feedResult:newest});
          newest = null;
        }
      }
    } catch (error) {
      if (feedWatch === watch) announcement.textContent = t(error.message || '暂时无法更新本页资源。');
    } finally { busy = false; }
  }
  followFeed(page,update).then(port => {
    if (feedWatch === watch) watch.port = port;
    else port.disconnect();
  }, () => { if (feedWatch === watch) feedWatch = null; });
}

let lastScan = null, lastScanError = '';
async function scan(url = '', {animateSpider = false, feedResult = null} = {}) {
  if (!feedResult) { feedPage = null; syncFeedWatch(); }
  const request = ++latestScan;
  lastScan = null;
  lastScanError = '';
  refresh.disabled = true;
  lookup.disabled = Boolean(url);
  media.setAttribute('aria-busy', 'true');
  siteStatus.hidden = source.hidden = count.hidden = hint.hidden = openPage.hidden = true;
  items.replaceChildren();
  currentRows = [];
  renderBatch();
  message.hidden = false;
  message.textContent = t(url ? '正在识别链接…' : '正在扫描页面…');
  announcement.textContent = '';
  try {
    const result = feedResult || (url ? await scanPostLink(url) : await scanActiveTab());
    if (request !== latestScan) return;
    lastScan = {url, result};
    if (result.platformPage) {
      await showPlatformPage(result.platformPage, request);
      return;
    }
    if (animateSpider && result.page) void triggerPageSpider(result.page);
    if (result.page) await ensurePageButtons(result.page);
    if (request !== latestScan) return;
    feedPage = result.page?.feedSignature ? result.page : null;
    syncFeedWatch();
    sourceLabel.textContent = t(url ? '链接来源' : '当前页面');
    const title = result.title || (url ? '文件来源' : '当前页面');
    pageTitle.textContent = result.title || t(title);
    pageTitle.title = pageTitle.textContent;
    source.hidden = false;
    const found = result.items.filter(item => item && Object.hasOwn(kinds, item.kind) && publicURL(item.url));
    if (found.length) {
      const [keys,priv] = await Promise.all([Promise.all(found.map(item => assetKey(item))),privateWindow()]);
      if (request !== latestScan) return;
      privateMode=priv;
      currentRows = found.map((item, index) => itemRow(item, title, index + 1, result.sourceURL, keys[index]));
      items.append(...currentRows.map(entry => entry.row));
      count.textContent = english() ? found.length + (found.length === 1 ? ' item' : ' items') : found.length + ' 项';
      count.hidden = false;
      message.hidden = true;
      announcement.textContent = english() ? 'Found ' + count.textContent + ' to download.' : '找到 ' + found.length + ' 项可下载资源。';
      await syncSavedRows();
      if (request !== latestScan) return;
    } else {
      message.textContent = t('页面中暂未发现可下载的资源。');
    }
    const emptyHint = url ? '可粘贴公开帖子或文件本身的链接。' : '展开正文或附件，或播放音视频后再扫描。';
    hint.textContent = t(result.hint || (found.length ? '' : emptyHint));
    hint.hidden = !hint.textContent;
  } catch (reason) {
    if (request !== latestScan) return;
    lastScanError = reason?.message || (url ? '无法识别该链接。' : '无法扫描当前页面，请在普通网页中重新打开拾帧。');
    message.textContent = t(lastScanError);
  } finally {
    if (request === latestScan) {
      media.setAttribute('aria-busy', 'false');
      refresh.disabled = lookup.disabled = false;
    }
  }
}

// Video and note platforms only expose their media on the page itself. A background tab keeps
// the toolbar open, so the explanation stays readable.
let openedTab = null;
async function showPlatformPage({name, url}, request) {
  const [current] = await chrome.tabs.query({active:true, currentWindow:true});
  const tab = await chrome.tabs.create({url, active:false, ...(current && {windowId:current.windowId, index:current.index + 1})});
  const settings = await readSettings();
  if (request !== latestScan) return;
  openedTab = tab;
  describePlatformPage(name, url, settings);
}
function describePlatformPage(name, url, settings) {
  sourceLabel.textContent = t('链接来源');
  pageTitle.textContent = pageTitle.title = url;
  source.hidden = false;
  message.textContent = english() ? 'Opened the post in a new tab.' : '已在新标签页打开' + spaced(name) + '页面。';
  const how = settings.inlineDisplay === 'hover' ? '把鼠标移到图片或视频上点下载按钮' : '点图片或视频上的下载按钮';
  // Some platforms are off by default, so the wording does not claim the user turned them off.
  hint.textContent = inlineEnabled(settings, url) ? '到那个页面后，' + how + '，或在那里打开拾帧，从「本页资源」下载。' :
    '这个网站没有开启页面按钮。到那个页面后打开拾帧，可从「本页资源」下载，也可打开「在此网站显示按钮」。';
  if (english()) hint.textContent = inlineEnabled(settings, url)
    ? 'On that tab, use the download button or open Shizhen and select On this page.'
    : 'Open Shizhen on that tab to browse the files or enable inline buttons for the site.';
  hint.hidden = openPage.hidden = false;
}
openPage.addEventListener('click', async () => {
  try {
    const tab = await chrome.tabs.update(openedTab.id, {active:true});
    await chrome.windows.update(tab.windowId, {focused:true});
  } catch {
    openPage.hidden = true;
    message.textContent = t('那个标签页已关闭，请重新识别链接。');
  }
});

// The switch shows the choice that applies to the active tab's site, whether it comes from the scope or the site itself.
let siteURL = '', siteChanges = 0;
function renderSite(settings) {
  const origin = siteKey(siteURL);
  siteBar.hidden = !origin;
  siteHint.classList.remove('is-error');
  siteHint.hidden = true;
  if (!origin) return;
  siteHost.textContent = new URL(origin).host;
  siteToggle.checked = inlineEnabled(settings, siteURL);
  siteHint.textContent = t('鼠标移到图片或视频上会出现下载按钮。');
  siteHint.hidden = !siteToggle.checked || settings.inlineDisplay !== 'hover';
}
async function loadSite() {
  try {
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    siteURL = tab?.url || '';
    renderSite(await readSettings());
  } catch {
    siteBar.hidden = siteHint.hidden = true;
  }
}
siteToggle.addEventListener('change', async () => {
  const origin = siteKey(siteURL);
  if (!origin) return;
  // Settings changes queue behind one lock. Only the latest click repaints, so quick toggles do not flicker.
  const change = ++siteChanges;
  try {
    const settings = await setInlineSite(origin, siteToggle.checked);
    if (change === siteChanges) renderSite(settings);
  } catch (error) {
    if (change !== siteChanges) return;
    renderSite(await readSettings());
    announcement.textContent = siteHint.textContent = english() ? 'Could not save this site preference. '+(error.message || 'Please try again.') : '未能保存这个网站的设置：' + (error.message || '请重试。');
    siteHint.classList.add('is-error');
    siteHint.hidden = false;
  } finally {
    if (change === siteChanges) siteChanges = 0;
  }
});
const openOptions = document.querySelector('#open-options');
const optionsPanel = document.querySelector('#options-panel');
const optionsSites = document.querySelector('#options-sites');
const optionsSitesEmpty = document.querySelector('#options-sites-empty');
const optionsStatus = document.querySelector('#options-status');
const optionsHistoryLimit = document.querySelector('#opt-history-limit');
optionsHistoryLimit.replaceChildren(...historyLimits.map(v => new Option(String(v), String(v))));
let optionsStatusTimer = 0;

function renderOptionsPanel(settings) {
  for (const input of optionsPanel.querySelectorAll('input[type=radio]')) {
    input.checked = settings[input.name] === input.value;
  }
  for (const input of optionsPanel.querySelectorAll('input[type=checkbox]')) {
    input.checked = input.name === 'spiderEffect'
      ? settings.spiderEffect !== false
      : settings[input.name] === true;
  }
  optionsHistoryLimit.value = String(settings.historyLimit);
  const entries = Object.entries(settings.inlineSites || {}).sort(([a], [b]) => a.localeCompare(b));
  optionsSitesEmpty.hidden = entries.length > 0;
  optionsSites.replaceChildren(...entries.map(([origin, on]) => {
    const row = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'origin';
    name.textContent = origin;
    const state = document.createElement('span');
    state.className = 'state';
    state.textContent = t(on ? '显示按钮' : '不显示按钮');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = t('恢复默认');
    remove.setAttribute('aria-label', english() ? 'Restore defaults for '+origin : '恢复 ' + origin + ' 的默认设置');
    remove.addEventListener('click', () => void saveOption(cur => {
      const next = {...cur.inlineSites};
      delete next[origin];
      return {inlineSites: next};
    }));
    row.append(name, state, remove);
    return row;
  }));
}

async function saveOption(change) {
  try {
    const next = await updateSettings(change);
    renderOptionsPanel(next);
    if (!siteChanges) renderSite(next);
    optionsStatus.textContent = t('✓ 已保存');
    optionsStatus.hidden = false;
  } catch (error) {
    optionsStatus.textContent = english() ? 'Save failed. '+(error.message || 'Please try again.') : '保存失败：' + (error.message || '请重试');
    optionsStatus.hidden = false;
  }
  clearTimeout(optionsStatusTimer);
  optionsStatusTimer = setTimeout(() => { optionsStatus.hidden = true; }, 2000);
}

optionsPanel.addEventListener('change', event => {
  const input = event.target;
  if (!input.name) return;
  if (input.type === 'radio') void saveOption({[input.name]: input.value});
  else if (input.type === 'checkbox') void saveOption({[input.name]: input.checked});
  else if (input === optionsHistoryLimit) void saveOption({historyLimit: Number(optionsHistoryLimit.value)});
});

const timeFormat = lang => new Intl.DateTimeFormat(lang, {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'});
let savedTime = timeFormat(language);

// 文档 also covers archives and other attachments.
const kindFilters = {image:['image'], video:['video'], audio:['audio'], document:['document','archive','file']};
let recentRows = [], recentKind = '', recentLimit = 0, recentPrivate = false;

// A direct link's title is its filename again, and Chrome adds " (1)" to a repeated name.
function recentTitle(entry) {
  const title = typeof entry.title === 'string' ? entry.title.trim() : '';
  const stem = name => String(name || '').toLowerCase().replace(/\.[a-z\d]{1,16}$/, '').replace(/ \(\d+\)$/, '').trim();
  return title && stem(title) !== stem(entry.filename) ? title : '';
}

function recentThumb(entry, kind) {
  const thumb = document.createElement('div');
  thumb.className = 'thumb ' + kind;
  thumb.setAttribute('aria-hidden', 'true');
  // Images and videos draw their own icon. Other files show their extension.
  const badge = () => {
    if (!['image','video'].includes(kind)) thumb.textContent = (String(entry.filename || '').match(/\.([a-z\d]{1,5})$/i)?.[1] || t(kinds[kind])).toUpperCase();
  };
  // The preview is a small JPEG stored with the record, so the list never asks the source site again.
  if (typeof entry.thumbnail === 'string' && /^data:image\/jpeg;base64,[A-Za-z\d+/]+=*$/.test(entry.thumbnail)) {
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    img.addEventListener('error', () => { img.remove(); thumb.classList.remove('has-preview'); badge(); }, {once:true});
    img.src = entry.thumbnail;
    thumb.classList.add('has-preview');
    thumb.append(img);
  } else badge();
  return thumb;
}

function recentRow(entry) {
  const row = document.createElement('li');
  row.className = 'recent-row';
  row.dataset.downloadId = String(entry.downloadId);
  const type = resourceFromLink('https://local.invalid/',{name:entry.filename});
  const kind = Object.hasOwn(kinds, entry.kind) ? entry.kind : type?.kind || 'file';
  const name = paragraph('label', entry.filename);
  name.title = entry.filename;
  const source = publicURL(entry.sourceURL);
  const details = [Number.isFinite(entry.savedAt) ? savedTime.format(entry.savedAt) : '', source?.host, recentTitle(entry)]
    .filter(Boolean).join(' · ');
  const meta = paragraph('meta recent-meta', '');
  meta.title = details;
  const unavailable = document.createElement('span');
  unavailable.className = 'unavailable';
  // It leads the line, so a long title cut short never hides it.
  unavailable.textContent = t('文件不可用') + (details ? ' · ' : '');
  unavailable.hidden = entry.available;
  meta.append(unavailable, details);
  const info = document.createElement('div');
  info.className = 'recent-info';
  info.append(name, meta);
  const actions = document.createElement('div');
  actions.className = 'recent-actions';
  const show = document.createElement('button');
  show.className = 'text-action';
  show.type = 'button';
  show.dataset.needsFile = '';
  show.hidden = !entry.available;
  show.textContent = t('显示文件');
  show.setAttribute('aria-label', english() ? 'Show in folder: ' + entry.filename : '在文件夹中显示 ' + entry.filename);
  show.addEventListener('click', async () => {
    try {
      await revealRecent(entry.downloadId);
    } catch (error) {
      recentStatus.hidden = false;
      recentStatus.textContent = t(error.message || '无法定位这个文件。');
    }
  });
  actions.append(show);
  if (canRemix(type)) {
    actions.append(remixButton({downloadId:entry.downloadId,filename:entry.filename,title:entry.filename}, message => {
      recentStatus.hidden = false;
      recentStatus.textContent = t(message);
    }));
  }
  if (publishingEnabled && publishKind(entry.filename)) {
    const publish = document.createElement('button');
    publish.type = 'button';
    publish.className = 'text-action';
    publish.dataset.needsFile = '';
    publish.hidden = !entry.available;
    publish.textContent = '去发布';
    publish.setAttribute('aria-label','去发布 '+entry.filename);
    publish.addEventListener('click',async()=>{
      if (publish.disabled) return;
      publish.disabled = true;
      try {
        const {openPublisher} = await import('./publish-client.js');
        const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
        await openPublisher(entry.downloadId,tab?.windowId);
      } catch (error) {
        recentStatus.hidden = false;
        recentStatus.textContent = error.message || '未能打开发布工作台。';
      } finally { publish.disabled = false; }
    });
    actions.append(publish);
  }
  if (source) {
    const link = document.createElement('a');
    link.href = source.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'text-action';
    link.textContent = t(entry.sourceKind === 'site' ? '打开来源网站' : '回到来源');
    actions.append(link);
  }
  const forget = document.createElement('button');
  forget.type = 'button';
  forget.className = 'text-action forget';
  forget.textContent = t('删除记录');
  forget.setAttribute('aria-label', english() ? 'Remove entry: ' + entry.filename : '删除记录 ' + entry.filename);
  actions.append(forget);
  row.append(recentThumb(entry, kind), info, actions);
  const record = {row, entry, kind,
    text:[entry.filename, entry.title, source?.host].filter(value => typeof value === 'string').join('\n').toLowerCase()};
  forget.addEventListener('click', () => forgetRow(record, forget));
  return record;
}

async function forgetRow(record, button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await forgetRecent(record.entry.downloadId);
  } catch (error) {
    button.disabled = false;
    button.focus();
    recentStatus.hidden = false;
    recentStatus.textContent = t(error.message || '删除记录失败，请重试。');
    return;
  }
  const index = recentRows.indexOf(record);
  if (index >= 0) recentRows.splice(index, 1);
  record.row.remove();
  // Keep keyboard focus in the list: on the row that moved up, else on the one above.
  const visible = recentRows.filter(r => !r.row.hidden);
  const next = visible.find(r => recentRows.indexOf(r) >= index) || visible.at(-1);
  renderRecent();
  (next?.row.querySelector('.forget') || (recentRows.length ? recentSearch : recentView)).focus();
  announcement.textContent = english() ? 'Removed the entry for '+record.entry.filename+'. The file is still on disk.' : '已删除「' + record.entry.filename + '」的记录，文件仍保留。';
}

// Search and type chips only hide rows, so each change keeps the rows and their thumbnails.
function renderRecent() {
  const terms = recentSearch.value.toLowerCase().split(/\s+/).filter(Boolean);
  const allowed = kindFilters[recentKind];
  let shown = 0;
  for (const record of recentRows) {
    record.row.hidden = Boolean(allowed && !allowed.includes(record.kind)) || !terms.every(term => record.text.includes(term));
    if (!record.row.hidden) shown++;
  }
  for (const button of kindButtons) button.setAttribute('aria-pressed', String(button.dataset.kind === recentKind));
  const total = recentRows.length;
  if (!total) clearPrompt.hidden = true;
  clearButton.hidden = !total || !clearPrompt.hidden;
  recentTools.hidden = !total;
  recentCount.hidden = recentPrivate;
  recentCount.textContent = english() ? (shown < total ? shown + ' of ' : '') + total + (total === 1 ? ' save' : ' saves') + ' (limit ' + recentLimit + ')' : (shown < total ? '找到 ' + shown + ' 条，' : '') + '共 ' + total + ' 条，最多保留 ' + recentLimit + ' 条';
  recentStatus.hidden = shown > 0;
  recentStatus.textContent = t(total ? (shown ? '' : '没有符合条件的记录。') :
    recentPrivate ? '无痕窗口的下载仅在本次保存后提供定位。' : '还没有保存记录。下载完成后，文件会出现在这里。');
}

function updateAvailability(downloadId, available) {
  void syncSavedRows();
  const record = recentRows.find(r => r.entry.downloadId === downloadId);
  if (!record) return;
  record.entry.available = available;
  for (const button of record.row.querySelectorAll('[data-needs-file]')) {
    if (!available && document.activeElement === button) (record.row.querySelector('a') || recentView).focus();
    button.hidden = !available;
  }
  record.row.querySelector('.unavailable').hidden = available;
}
chrome.downloads.onErased.addListener(id => updateAvailability(id, false));
chrome.downloads.onChanged.addListener(change => {
  if (change.exists) updateAvailability(change.id, change.exists.current);
});
chrome.storage.local.onChanged.addListener(changes => {
  if (Object.hasOwn(changes, recordStore)) void syncSavedRows();
  if (Object.hasOwn(changes, storageKey)) {
    void readSettings().then(settings => {
      void changeLanguage(settings);
      if (!siteChanges) renderSite(settings);
      if (!optionsPanel.hidden) renderOptionsPanel(settings);
      if (!recentPanel.hidden && recentLimit && settings.historyLimit !== recentLimit) loadRecent();
    });
  }
});

let recentLoad = 0;
async function loadRecent() {
  const request = ++recentLoad;
  recentItems.replaceChildren();
  recentRows = [];
  clearButton.hidden = clearPrompt.hidden = recentTools.hidden = recentCount.hidden = true;
  recentStatus.hidden = false;
  recentStatus.textContent = t('正在读取保存记录…');
  try {
    const [entries, settings] = await Promise.all([listRecent(), readSettings()]);
    const emptyPrivate = !entries.length && await privateWindow();
    if (recentLoad !== request) return;
    recentLimit = settings.historyLimit;
    recentPrivate = emptyPrivate;
    recentRows = entries.map(recentRow);
    recentItems.replaceChildren(...recentRows.map(record => record.row));
    renderRecent();
  } catch (error) {
    if (recentLoad === request) recentStatus.textContent = t(error.message || '读取保存记录失败。');
  }
}
recentSearch.addEventListener('input', event => { if (!event.isComposing) renderRecent(); });
recentSearch.addEventListener('compositionend', renderRecent);
for (const button of kindButtons) {
  button.addEventListener('click', () => {
    recentKind = button.dataset.kind;
    renderRecent();
  });
}

let lastRecent = false;
function chooseView(recent) {
  lastRecent = recent;
  optionsPanel.hidden = true;
  openOptions.setAttribute('aria-pressed', 'false');
  openOptions.textContent = t('设置');
  currentPanel.hidden = refresh.hidden = recent;
  recentPanel.hidden = !recent;
  currentView.setAttribute('aria-pressed', String(!recent));
  recentView.setAttribute('aria-pressed', String(recent));
  syncFeedWatch();
  if (recent) loadRecent();
}

function toggleOptions(show = optionsPanel.hidden) {
  if (!show) {
    chooseView(lastRecent);
    return;
  }
  currentPanel.hidden = recentPanel.hidden = refresh.hidden = true;
  optionsPanel.hidden = false;
  syncFeedWatch();
  openOptions.setAttribute('aria-pressed', 'true');
  openOptions.textContent = t('← 返回');
  currentView.setAttribute('aria-pressed', 'false');
  recentView.setAttribute('aria-pressed', 'false');
  void readSettings().then(renderOptionsPanel);
  window.scrollTo({top: 0, behavior: 'instant'});
}

openOptions.addEventListener('click', () => toggleOptions());
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !optionsPanel.hidden) {
    event.preventDefault();
    toggleOptions(false);
    openOptions.focus();
  }
});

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
    await forgetFinished(privateMode);
    await loadRecent();
    recentView.focus();
  } catch (error) {
    recentStatus.textContent = t(error.message || '清空记录失败，请重试。');
    recentStatus.hidden = false;
  } finally {
    confirmClear.disabled = cancelClear.disabled = false;
  }
});
refresh.addEventListener('click', () => scan('', {animateSpider: true}));
linkForm.addEventListener('submit', event => {
  event.preventDefault();
  // The box takes whole share text, so spaces alone pass "required". Treat them as empty.
  const text = linkInput.value.trim();
  if (!text) {
    linkInput.value = '';
    linkInput.reportValidity();
    return;
  }
  scan(text);
});
async function changeLanguage(settings) {
  if (language === settings.uiLanguage) return;
  language = settings.uiLanguage;
  savedTime = timeFormat(language);
  renderLanguage();
  renderSite(settings);
  if (!optionsPanel.hidden) {
    openOptions.textContent = t('← 返回');
    renderOptionsPanel(settings);
  }
  const scanToRender = lastScan;
  if (scanToRender?.result.platformPage) {
    const {name, url} = scanToRender.result.platformPage;
    describePlatformPage(name, url, settings);
  } else if (scanToRender) {
    await scan(scanToRender.url, {feedResult:scanToRender.result});
  } else if (lastScanError) {
    message.textContent = t(lastScanError);
  }
  if (!recentPanel.hidden) await loadRecent();
}
languageButton.addEventListener('click', async () => {
  languageButton.disabled = true;
  try {
    await changeLanguage(await updateSettings({uiLanguage:english() ? 'zh-CN' : 'en'}));
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  } finally {
    languageButton.disabled = false;
  }
});
if (location.hash === '#recent') chooseView(true);
scan();
refresh.addEventListener('click', () => loadSite());
loadSite();
