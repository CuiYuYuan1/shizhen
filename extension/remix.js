import {normalizedItem, permissionPattern} from './shared.js';
import {prepareLocalRemix, prepareRemix} from './remix-media.js';
import {readSavedRemix} from './remix-saved.js';
import {providersFor, apiSettingsKey} from './remix-providers.js';
import {createRemixPrompt, readyToGenerate, videoTime, videoPageRange,
  historyKey, historyEntries, readHistory, saveHistory, removeHistory, clearHistory} from './remix-run.js';
import {defaultTarget, promptTargets, targetsFor} from './remix-instructions.js';
import {createPinyinTypewriter} from './pinyin-typewriter.js';
import {readSettings, updateSettings, storageKey} from './settings.js';
import './spider-engine.js';

const el = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id,node]));
const kindName = {image:'图片',video:'视频',audio:'音频',document:'文档'};
const selected = {web:providersFor('web')[0],api:providersFor('api')[0]};
const runs = new Map();
const webConnected = new Set();
const typewriter = createPinyinTypewriter(el.result);
let spiderEnabled = true, spiderRunning = false;

function getSpiderTargets() {
  const prev = el.preview.getBoundingClientRect();
  const rel = node => {
    const r = node?.getBoundingClientRect();
    if (!r || r.width < 12 || r.height < 12) return null;
    return {x: r.left - prev.left, y: r.top - prev.top, w: r.width, h: r.height};
  };
  if (!el['deck-gallery'].hidden) {
    const topInset = 46;
    const botInset = Math.max(topInset + 40, prev.height - 6);
    const tiles = [...el['deck-grid'].querySelectorAll('.deck-tile')]
      .map(node => {
        const b = rel(node);
        if (!b) return null;
        const y0 = Math.max(topInset, b.y);
        const y1 = Math.min(botInset, b.y + b.h);
        if (y1 - y0 < 28) return null;
        return {x: b.x, y: y0, w: b.w, h: y1 - y0};
      })
      .filter(Boolean);
    if (tiles.length) return {tiles, scrollTop: el.preview.scrollTop};
  }
  if (!el['frame-deck'].hidden && !el['deck-collapsed'].hidden) {
    const card = rel(el['photo-stack'].querySelector('[data-layer="0"]'));
    if (card) return {subject: card};
  }
  if (!el.picture.hidden && !el.picture.classList.contains('visually-hidden')) {
    if (!el.picture.complete || !el.picture.naturalWidth) return {loading: true};
    const img = rel(el.picture);
    if (img) return {subject: img};
  }
  if (!el.format.hidden) {
    const chip = rel(el.format);
    if (chip) return {subject: chip};
  }
  return null;
}

const spiderStage = globalThis.shizhenSpider?.createPreviewStage(el['spider-canvas'], getSpiderTargets);

function syncSpiderToggle() {
  const btn = el['spider-toggle'];
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(spiderEnabled));
  btn.title = spiderEnabled ? '光丝蜘蛛巡检动效：已开启（点击关闭）' : '光丝蜘蛛巡检动效：已关闭（点击开启）';
  btn.setAttribute('aria-label', btn.title);
}

function syncSpiderRun() {
  const shouldRun = !el.workspace.hidden && Boolean(analyzingStage) && spiderEnabled;
  if (shouldRun === spiderRunning) return;
  spiderRunning = shouldRun;
  if (shouldRun) spiderStage?.start();
  else spiderStage?.stop();
}

readSettings().then(s => {
  spiderEnabled = s.spiderEffect !== false;
  syncSpiderToggle();
  syncSpiderRun();
}).catch(() => {});

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && Object.hasOwn(changes, storageKey)) {
    readSettings().then(s => {
      spiderEnabled = s.spiderEffect !== false;
      syncSpiderToggle();
      syncSpiderRun();
    }).catch(() => {});
  }
});

el['spider-toggle']?.addEventListener('click', () => {
  spiderEnabled = !spiderEnabled;
  syncSpiderToggle();
  syncSpiderRun();
  updateSettings({spiderEffect: spiderEnabled}).catch(() => {});
});
let item, downloadId, localFile, material, permissionOrigin, controller, analyzingStage = '';
let channel = 'web';
let selectedPage = null, previewRead, extraPreviewURL;
let deckFrames = [], deckTotalCount = 0, deckURLs = [], deckExpandAbort = null, deckTransitioning = false;
let accountConnected = false, checkingAccount = false, authController;
let verifiedKey = '', rememberedKey = '', preferredModel = '', modelRequest, modelTimer;
let settingsLoad = 0, settingsProvider, accountEpoch = 0;
let target = defaultTarget, historyRows = [];
const openHistory = new Set();

function runFor(mode) {
  const adapter = selected[mode][mode];
  if (!runs.has(adapter)) runs.set(adapter,new Map());
  const timelines = runs.get(adapter);
  const id = selectedPage;
  if (!timelines.has(id)) timelines.set(id,{});
  return timelines.get(id);
}

function steps(done, active = 0) {
  const labels = ['准备参考素材','分析资源','生成创作提示词','分析完成'];
  el.steps.replaceChildren(...labels.map((label,index) => {
    const node = document.createElement('li');
    node.textContent = label;
    node.toggleAttribute('data-done', index < done);
    if (index + 1 === active) node.setAttribute('aria-current','step');
    return node;
  }));
  el.progress.value = done;
  const pct = done >= 4 ? 100 : active ? Math.round(((active - 1) + 0.55) / 4 * 100) : Math.round((done / 4) * 100);
  if (el['progress-fill']) el['progress-fill'].style.width = pct + '%';
  if (el['progress-block']) el['progress-block'].dataset.state = done >= 4 ? 'done' : active ? 'active' : 'idle';
  el.counter.textContent = active ? `第 ${active} 步，共 4 步 · ${labels[active-1]}` : `已完成 ${done} / 4 步`;
}

function showError(message = '') {
  el.error.textContent = message;
  el.error.hidden = !message;
}

function syncWebProviderChips() {
  for (const chip of el['web-provider'].querySelectorAll('.provider-chip')) {
    const tab = chip.querySelector('[role=tab]');
    const disc = chip.querySelector('.provider-disconnect');
    const isActive = tab.value === selected.web.id;
    const isConn = webConnected.has(tab.value);
    chip.dataset.active = String(isActive);
    chip.dataset.connected = String(isConn);
    if (disc) {
      disc.hidden = !isConn;
      disc.disabled = Boolean(controller || authController || checkingAccount);
    }
  }
}

function syncButtons() {
  const webRun = runFor('web');
  const apiRun = runFor('api');
  const modelNames = new Set((webRun.notes || []).map(note => note.reportedModel || (note.model && note.model + '（请求值）')).filter(Boolean));
  const modelInfo = el['web-analysis-model'];
  modelInfo.hidden = !modelNames.size;
  modelInfo.textContent = modelNames.size ? '本次分析模型 · ' + [...modelNames].join('、') : '';

  const stageText = analyzingStage === 'generate' ? '正在生成提示词' : analyzingStage === 'transcribe' ? '正在转录语音' : '分析资源中';
  // Web unified single-button state machine: 连接账号 -> 开始分析 -> 分析资源中 -> 正在生成提示词 -> 重新分析
  if (checkingAccount === 'check') {
    el['web-analyze'].textContent = '检测账号…';
    el['web-analyze'].dataset.phase = 'busy';
  } else if (checkingAccount === 'connect' || authController) {
    el['web-analyze'].textContent = '连接中…';
    el['web-analyze'].dataset.phase = 'busy';
  } else if (checkingAccount === 'disconnect') {
    el['web-analyze'].textContent = '断开中…';
    el['web-analyze'].dataset.phase = 'busy';
  } else if (!material && controller) {
    el['web-analyze'].textContent = '准备素材中…';
    el['web-analyze'].dataset.phase = 'busy';
  } else if (material && !acceptsMaterial(selected.web.web)) {
    el['web-analyze'].textContent = '当前渠道不支持此素材';
    el['web-analyze'].dataset.phase = 'disabled';
  } else if (!accountConnected) {
    el['web-analyze'].textContent = '连接账号';
    el['web-analyze'].dataset.phase = 'connect';
  } else if (analyzingStage && channel === 'web') {
    el['web-analyze'].textContent = stageText;
    el['web-analyze'].dataset.phase = 'analyzing';
  } else if (webRun.prompt) {
    el['web-analyze'].textContent = '重新分析';
    el['web-analyze'].dataset.phase = 'done';
  } else if (readyToGenerate(webRun)) {
    el['web-analyze'].textContent = '继续生成提示词';
    el['web-analyze'].dataset.phase = 'ready';
  } else {
    el['web-analyze'].textContent = webRun.notes?.length ? '继续分析' : '开始分析';
    el['web-analyze'].dataset.phase = 'ready';
  }

  // API button states
  if (analyzingStage && channel === 'api') {
    el['api-analyze'].textContent = stageText;
    el['api-analyze'].dataset.phase = 'analyzing';
  } else if (apiRun.prompt) {
    el['api-analyze'].textContent = '重新分析';
    el['api-analyze'].dataset.phase = 'done';
  } else if (readyToGenerate(apiRun)) {
    el['api-analyze'].textContent = '继续生成提示词';
    el['api-analyze'].dataset.phase = 'ready';
  } else {
    el['api-analyze'].textContent = apiRun.notes?.length ? '继续分析' : '开始分析';
    el['api-analyze'].dataset.phase = 'ready';
  }
}

function renderResult() {
  typewriter.reset();
  const run = runFor(channel);
  el['thinking-panel'].hidden = true;
  el['working-wave'].hidden = true;
  const text = run.prompt || run.sections?.join('\n\n') || '';
  el['result-panel'].hidden = !text;
  el.result.textContent = text;
  el.result.scrollTop = 0;
  typewriter.syncScroll(false);
  el['video-run-status'].textContent = material?.videoPlan?.pageCount > 1 && run.total
    ? '已分析 ' + run.notes.length + ' / ' + run.total + ' 段，已生成提示词 ' + run.sections.length + ' / ' + run.total + ' 段。'
    : '';
  el['copy-result'].textContent = '复制提示词';
  el['copy-result'].removeAttribute('data-copied');
  syncButtons();
  steps(run.prompt ? 4 : readyToGenerate(run) ? 2 : material ? 1 : 0);
  showSpeech();
}

// Tell the user plainly whether the voice track takes part, for the channel shown now.
function showSpeech() {
  if (!material?.videoPlan) {
    el['video-speech'].textContent = '';
    return;
  }
  const adapter = selected[channel][channel], transcript = runFor(channel).transcript;
  // Another page of the same material may already have a transcript, which is reused without uploading again.
  const reused = material.speech?.transcript;
  const partial = transcript?.until < transcript?.duration ? '，只含前 ' + videoTime(transcript.until) : '';
  el['video-speech'].textContent = !material.speech ? '未检测到可转录的音轨，仅分析画面。' :
    typeof adapter.transcribe !== 'function' ? '当前渠道只分析画面，不包含声音和口播。需要口播文字时，请选择 API 中的 ChatGPT。' :
    analyzingStage === 'transcribe' ? '正在提取音轨并转录口播…' :
    transcript?.status === 'ok' ? '本次分析已附语音转录（' + transcript.text.length + ' 字' + partial + '）。' :
    transcript?.status === 'empty' ? '音轨中没有识别到语音，本次仅分析画面。' :
    transcript?.status === 'failed' ? '语音转录未完成，本次仅分析画面：' + transcript.message :
    reused?.status === 'ok' ? '分析时会附上已转录的口播（' + reused.text.length + ' 字），不再上传音轨。' :
    reused?.status === 'empty' ? '音轨中没有识别到语音，分析时仅使用画面。' :
    '分析前会把音轨发送至 OpenAI 转录口播，再与画面一起分析。';
}

function showTargets() {
  const options = material ? targetsFor(material.kind) :
    promptTargets.filter(option => Object.keys(kindName).every(kind => option.kinds.includes(kind)));
  if (!options.some(option => option.id === target)) target = defaultTarget;
  el['prompt-target'].replaceChildren(...options.map(option => new Option(option.label,option.id)));
  el['prompt-target'].value = target;
}

el['prompt-target'].addEventListener('change',() => {
  target = el['prompt-target'].value;
  // Notes do not depend on the target, so only the prompts are generated again.
  for (const timelines of runs.values()) {
    for (const run of timelines.values()) {
      run.sections = [];
      run.prompt = '';
    }
  }
  showError();
  el.status.textContent = '';
  renderResult();
  controls();
});

function discard(channelName) {
  runs.delete(selected[channelName][channelName]);
  if (channel === channelName) {
    renderResult();
    showError();
    el.status.textContent = '';
  }
}

function acceptsMaterial(adapter) {
  return Boolean(material && adapter.kinds.includes(material.kind) &&
    (!adapter.supportsMaterial || adapter.supportsMaterial(material)));
}

function controls() {
  const busy = Boolean(controller || authController || checkingAccount === 'disconnect');
  el.preview.classList.toggle('scanning', Boolean(controller));
  syncSpiderRun();
  for (const tab of el.workspace.querySelectorAll('.channel-card [role=tab]')) tab.disabled = busy;
  el['storyboard-tabs'].inert = busy;
  el['local-file'].disabled = busy;
  el['deck-expand'].disabled = el['deck-collapse'].disabled = busy;
  el['photo-stack'].style.pointerEvents = busy ? 'none' : '';
  el.cancel.hidden = (!controller || (Boolean(analyzingStage) && channel === 'web')) && !authController;
  const missingPreview = material?.videoPlan && el.picture.hidden;
  el.cancel.textContent = authController ? '停止连接' : '停止';
  el['web-analyze'].disabled = busy || missingPreview || Boolean(checkingAccount) || !acceptsMaterial(selected.web.web);
  el['api-analyze'].disabled = busy || missingPreview || !acceptsMaterial(selected.api.api) || !verifiedKey || !el.model.value || Boolean(modelRequest);
  el['api-key'].disabled = el['clear-key'].disabled = busy;
  el['clear-key'].hidden = !el['api-key'].value;
  el['refresh-models'].disabled = busy || !el['api-key'].value.trim() || Boolean(modelRequest);
  el.model.disabled = busy || Boolean(modelRequest) || !verifiedKey || el.model.options.length <= 1;
  el['prompt-target'].disabled = busy;
  syncWebProviderChips();
  syncButtons();
}

function buildPageTabs(plan) {
  const list = el['storyboard-tabs'];
  const tabs = document.createDocumentFragment();
  for (let number = 0; number <= plan.pageCount; number++) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = 'storyboard-tab-' + number;
    tab.value = String(number);
    tab.textContent = number ? String(number) : '全部';
    tab.setAttribute('role','tab');
    tab.setAttribute('aria-controls','preview');
    tab.setAttribute('aria-selected',String(number === 0));
    tab.tabIndex = number ? -1 : 0;
    tabs.append(tab);
  }
  list.replaceChildren(tabs);
  el.preview.setAttribute('role','tabpanel');
  el.preview.tabIndex = 0;
  el.picture.alt = '全片分镜预览（首页）';
  el.preview.setAttribute('aria-labelledby',list.firstElementChild.id);
}

function showCoverage() {
  const plan = material.videoPlan;
  const {firstPage,endPage,batchCount} = videoPageRange(plan,selectedPage);
  const start = plan.pageRange(firstPage).start, end = plan.pageRange(endPage - 1).end;
  el['video-coverage'].textContent = videoTime(start) + '–' + videoTime(end) +
    ' · 预计调用模型 ' + (2 * batchCount) + ' 次';
}

el['storyboard-tabs'].addEventListener('click',async event => {
  const tab = event.target.closest('[role=tab]');
  if (!tab || el['storyboard-tabs'].inert || !material?.videoPlan) return;
  const page = tab.value === '0' ? null : Number(tab.value)-1;
  if (page === selectedPage && (previewRead || !el.picture.hidden)) return;
  previewRead?.abort();
  const current = new AbortController();
  previewRead = current;
  selectedPage = page;
  const active = tab.parentElement.querySelector('[aria-selected=true]');
  active.setAttribute('aria-selected','false');
  active.tabIndex = -1;
  tab.setAttribute('aria-selected','true');
  tab.tabIndex = 0;
  el.preview.setAttribute('aria-labelledby',tab.id);
  el.preview.setAttribute('aria-busy','true');
  el.picture.hidden = true;
  showCoverage();
  renderResult();
  showError();
  controls();
  try {
    const image = page === null ? null : await material.videoPlan.readPage(page,current.signal);
    current.signal.throwIfAborted();
    const nextURL = page > 0 ? URL.createObjectURL(image.file) : null;
    el.picture.src = nextURL || material.previewURL;
    el.picture.alt = page === null ? '全片分镜预览（首页）' : '第 ' + (page+1) + ' 页分镜';
    el.description.textContent = image?.description || material.description;
    if (extraPreviewURL) URL.revokeObjectURL(extraPreviewURL);
    extraPreviewURL = nextURL;
    el.picture.hidden = false;
    const frames = page === null ? material.frames : image.frames;
    const total = page === null ? material.videoPlan.frameCount : frames?.length || 0;
    renderFrameDeck(frames, total);
  } catch (error) {
    if (!current.signal.aborted) showError(error.message || '读取分镜失败，请再点一次该页。');
  } finally {
    if (previewRead === current) {
      previewRead = null;
      el.preview.removeAttribute('aria-busy');
      controls();
    }
  }
});

let deckBlobURLs = new Map();

function deckReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function clearFrameDeck() {
  deckExpandAbort?.abort();
  deckExpandAbort = null;
  deckTransitioning = false;
  for (const anim of el.preview.getAnimations()) anim.cancel();
  const bar = el['deck-gallery'].querySelector('.deck-gallery-bar');
  if (bar) for (const anim of bar.getAnimations()) anim.cancel();
  el.preview.style.height = '';
  el.preview.style.overflow = '';
  for (const u of deckURLs) URL.revokeObjectURL(u);
  deckURLs = [];
  deckBlobURLs = new Map();
  deckFrames = [];
  deckTotalCount = 0;
  el.preview.classList.remove('deck-open');
  el['frame-deck'].hidden = true;
  el['deck-collapsed'].hidden = false;
  el['deck-gallery'].hidden = true;
  el['photo-stack'].replaceChildren();
  el['deck-grid'].replaceChildren();
  el['deck-grid'].style.removeProperty('--tile-ratio');
  el.picture.classList.remove('visually-hidden');
}

function makeDeckURL(blob) {
  let url = deckBlobURLs.get(blob);
  if (!url) {
    url = URL.createObjectURL(blob);
    deckBlobURLs.set(blob, url);
    deckURLs.push(url);
  }
  return url;
}

function syncTileAspectRatio(img) {
  if (!img || !img.naturalWidth || !img.naturalHeight) return;
  const ratio = Math.min(2, Math.max(0.5, img.naturalWidth / img.naturalHeight));
  el['deck-grid'].style.setProperty('--tile-ratio', ratio.toFixed(4));
}

function appendTile(frame, index, eager = false) {
  const fig = document.createElement('figure');
  fig.className = 'deck-tile';
  const img = document.createElement('img');
  img.src = makeDeckURL(frame.blob);
  img.alt = '取样画面 ' + (index + 1) + (frame.label ? ' (' + frame.label + ')' : '');
  img.loading = eager ? 'eager' : 'lazy';
  if (eager) img.decoding = 'sync';
  fig.append(img);
  if (frame.label) {
    const tag = document.createElement('span');
    tag.textContent = frame.label;
    fig.append(tag);
  }
  el['deck-grid'].append(fig);
  return fig;
}

function renderFrameDeck(frames, totalCount = frames?.length || 0) {
  clearFrameDeck();
  if (!Array.isArray(frames) || frames.length <= 1) return;
  deckFrames = frames;
  deckTotalCount = totalCount;
  el.picture.classList.add('visually-hidden');
  el['frame-deck'].hidden = false;
  el['deck-count'].textContent = String(totalCount);

  const layers = frames.slice(0, 3);
  layers.forEach((frame, idx) => {
    const img = document.createElement('img');
    img.className = 'stack-card';
    img.dataset.layer = String(idx);
    img.src = makeDeckURL(frame.blob);
    img.alt = idx === 0 ? '取样画面叠卡预览（共 ' + totalCount + ' 张）' : '';
    if (idx === 0) {
      img.addEventListener('load', () => syncTileAspectRatio(img), {once: true});
    } else {
      img.setAttribute('aria-hidden', 'true');
    }
    el['photo-stack'].append(img);
  });
}

async function expandDeck() {
  if (!deckFrames.length || el.preview.classList.contains('deck-open') || deckTransitioning) return;
  deckExpandAbort?.abort();
  const current = new AbortController();
  deckExpandAbort = current;
  deckTransitioning = true;

  const animate = !deckReducedMotion();
  const bar = el['deck-gallery'].querySelector('.deck-gallery-bar');
  try {
    const startHeight = el.preview.getBoundingClientRect().height;
    const stackCards = [...el['photo-stack'].querySelectorAll('.stack-card')];
    const frontCard = stackCards[0];
    syncTileAspectRatio(frontCard);
    const layerRects = stackCards.map(c => c.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
    const stackRect = layerRects[0];

    if (bar) for (const a of bar.getAnimations()) a.cancel();
    el.preview.classList.add('deck-open');
    el.preview.scrollTop = 0;
    el['deck-collapsed'].hidden = true;
    el['deck-gallery'].hidden = false;
    el['deck-grid'].replaceChildren();
    const initialTiles = deckFrames.map((f, idx) => appendTile(f, idx, idx < 6));
    el['deck-gallery-title'].textContent = '共 ' + deckTotalCount + ' 张取样画面';

    if (animate && stackRect) {
      // Wait briefly (max 45ms) for the first 6 blob images to decode so cards fly cleanly with zero blank frames
      await Promise.race([
        Promise.allSettled(initialTiles.slice(0, 6).map(t => t.querySelector('img')?.decode?.().catch(() => {}))),
        new Promise(r => setTimeout(r, 45))
      ]);
      if (current.signal.aborted) return;

      const maxH = parseFloat(getComputedStyle(el.preview).maxHeight) || Infinity;
      const endHeight = Math.min(el.preview.scrollHeight, maxH);
      el.preview.style.overflow = 'hidden';
      const boxAnim = el.preview.animate(
        [{height: startHeight + 'px'}, {height: endHeight + 'px'}],
        {duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'}
      );
      const barAnim = bar?.animate(
        [{opacity: 0, transform: 'translateY(-8px)'}, {opacity: 1, transform: 'translateY(0)'}],
        {duration: 280, delay: 70, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards'}
      );
      const tileAnims = initialTiles.slice(0, 12).map((tile, idx) => {
        const r = tile.getBoundingClientRect();
        if (!r.width || !r.height) return null;
        const originRect = layerRects[Math.min(idx, layerRects.length - 1)] || stackRect;
        const dx = (originRect.left + originRect.width / 2) - (r.left + r.width / 2);
        const dy = (originRect.top + originRect.height / 2) - (r.top + r.height / 2);
        const sx = originRect.width / r.width;
        const sy = originRect.height / r.height;
        return tile.animate([
          {transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: idx < 3 ? 0.96 : 0.22},
          {transform: 'translate(0, 0) scale(1, 1)', opacity: 1}
        ], {
          duration: 420,
          delay: Math.min(idx * 28, 180),
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'backwards'
        });
      }).filter(Boolean);
      await Promise.allSettled([boxAnim.finished, barAnim?.finished, ...tileAnims.map(a => a.finished)]);
    }
  } finally {
    el.preview.style.overflow = '';
    el.preview.style.height = '';
    if (bar) for (const a of bar.getAnimations()) a.cancel();
    deckTransitioning = false;
  }
  if (current.signal.aborted) return;

  // If viewing "全部" on a multi-page video, lazily append remaining pages' frames
  if (selectedPage === null && material?.videoPlan?.pageCount > 1 && deckFrames.length < deckTotalCount) {
    let loaded = deckFrames.length;
    el['deck-gallery-title'].textContent = '已加载 ' + loaded + ' / ' + deckTotalCount + ' 张画面…';
    try {
      for (let p = 1; p < material.videoPlan.pageCount; p++) {
        const pageData = await material.videoPlan.readPage(p, current.signal);
        current.signal.throwIfAborted();
        for (const frame of pageData.frames || []) {
          const tile = appendTile(frame, loaded++);
          if (animate) {
            tile.animate(
              [{opacity: 0, transform: 'scale(0.92)'}, {opacity: 1, transform: 'scale(1)'}],
              {duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'}
            );
          }
        }
        el['deck-gallery-title'].textContent = loaded < deckTotalCount
          ? '已加载 ' + loaded + ' / ' + deckTotalCount + ' 张画面…'
          : '共 ' + deckTotalCount + ' 张取样画面';
      }
    } catch {
      if (!current.signal.aborted) {
        el['deck-gallery-title'].textContent = '已展示 ' + loaded + ' 张取样画面';
      }
    }
  }
}

async function collapseDeck() {
  if (!el.preview.classList.contains('deck-open') || deckTransitioning) return;
  deckExpandAbort?.abort();
  deckExpandAbort = null;

  if (deckReducedMotion()) {
    el.preview.classList.remove('deck-open');
    el['deck-gallery'].hidden = true;
    el['deck-collapsed'].hidden = false;
    return;
  }

  deckTransitioning = true;
  const bar = el['deck-gallery'].querySelector('.deck-gallery-bar');
  let boxAnim, barAnim, tileAnims = [];
  try {
    const savedScroll = el.preview.scrollTop;
    const startHeight = el.preview.getBoundingClientRect().height;
    const tiles = [...el['deck-grid'].querySelectorAll('.deck-tile')];
    const tileRects = tiles.map(t => t.getBoundingClientRect());

    // Measure target collapsed preview height and stacked card rects within the same tick (no paint flicker)
    el.preview.classList.remove('deck-open');
    el['deck-gallery'].hidden = true;
    el['deck-collapsed'].hidden = false;
    const endHeight = el.preview.getBoundingClientRect().height;
    const targetRects = [...el['photo-stack'].querySelectorAll('.stack-card')]
      .map(c => c.getBoundingClientRect())
      .filter(r => r.width > 0 && r.height > 0);
    const targetRect = targetRects[0];

    // Restore gallery & scroll position for smooth FLIP-back flight into the stacked cards
    el.preview.classList.add('deck-open');
    el['deck-collapsed'].hidden = true;
    el['deck-gallery'].hidden = false;
    el.preview.scrollTop = savedScroll;

    if (targetRect && tiles.length) {
      el.preview.style.overflow = 'hidden';
      boxAnim = el.preview.animate(
        [{height: startHeight + 'px'}, {height: endHeight + 'px'}],
        {duration: 340, easing: 'cubic-bezier(0.32, 0, 0.2, 1)', fill: 'forwards'}
      );
      barAnim = bar?.animate(
        [{opacity: 1, transform: 'translateY(0)'}, {opacity: 0, transform: 'translateY(-6px)'}],
        {duration: 180, easing: 'ease-out', fill: 'forwards'}
      );
      tileAnims = tiles.slice(0, 12).map((tile, idx) => {
        const r = tileRects[idx];
        if (!r || !r.width || !r.height) return null;
        const destRect = targetRects[Math.min(idx, targetRects.length - 1)] || targetRect;
        const dx = (destRect.left + destRect.width / 2) - (r.left + r.width / 2);
        const dy = (destRect.top + destRect.height / 2) - (r.top + r.height / 2);
        const sx = destRect.width / r.width;
        const sy = destRect.height / r.height;
        return tile.animate([
          {transform: 'translate(0, 0) scale(1, 1)', opacity: 1},
          {transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: idx < 3 ? 0.95 : 0}
        ], {
          duration: 320,
          delay: Math.min(idx * 14, 70),
          easing: 'cubic-bezier(0.32, 0, 0.2, 1)',
          fill: 'forwards'
        });
      }).filter(Boolean);
      await Promise.allSettled([boxAnim.finished, barAnim?.finished, ...tileAnims.map(a => a.finished)]);
    }
  } finally {
    boxAnim?.cancel();
    barAnim?.cancel();
    for (const a of tileAnims) a.cancel();
    if (bar) for (const a of bar.getAnimations()) a.cancel();
    el.preview.style.overflow = '';
    el.preview.style.height = '';
    deckTransitioning = false;
  }

  if (!deckFrames.length) return;

  el.preview.classList.remove('deck-open');
  el['deck-gallery'].hidden = true;
  el['deck-collapsed'].hidden = false;

  // Subtle fan settle on the stacked layers and expand button
  const l1 = el['photo-stack'].querySelector('[data-layer="1"]');
  const l2 = el['photo-stack'].querySelector('[data-layer="2"]');
  l1?.animate(
    [{transform: 'translateX(6px) scale(0.96)'}, {transform: 'translateX(16px) scale(0.93)'}],
    {duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'}
  );
  l2?.animate(
    [{transform: 'translateX(10px) scale(0.92)'}, {transform: 'translateX(30px) scale(0.86)'}],
    {duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'}
  );
  el['deck-expand'].animate(
    [{opacity: 0, transform: 'translateX(-8px)'}, {opacity: 1, transform: 'translateX(0)'}],
    {duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'}
  );
}

el['deck-expand'].addEventListener('click', expandDeck);
el['photo-stack'].addEventListener('click', expandDeck);
el['photo-stack'].addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    void expandDeck();
  }
});
el['deck-collapse'].addEventListener('click', collapseDeck);

function releaseMaterial() {
  clearFrameDeck();
  previewRead?.abort();
  if (extraPreviewURL) URL.revokeObjectURL(extraPreviewURL);
  extraPreviewURL = null;
  previewRead = null;
  selectedPage = null;
  el['storyboard-tabs'].replaceChildren();
  el.preview.removeAttribute('aria-busy');
  el.preview.removeAttribute('aria-labelledby');
  el.preview.removeAttribute('role');
  el.preview.removeAttribute('tabindex');
  el.picture.alt = '准备发送的参考图';
  el['video-tools'].hidden = true;
  el['video-run-status'].textContent = '';
  el['video-speech'].textContent = '';
  material?.dispose();
  material = null;
  el.picture.removeAttribute('src');
  el.picture.hidden = true;
  el.format.hidden = false;
  el['api-scope'].textContent = '';
}

function showMaterial() {
  const {kind,description,previewURL,files} = material;
  el.kind.textContent = kindName[kind];
  el.format.textContent = files[0].name.split('.').pop().toUpperCase();
  if (previewURL) {
    el.picture.src = previewURL;
    el.picture.hidden = false;
    el.format.hidden = true;
  }
  el.description.textContent = description;
  if (material.frames?.length > 1) {
    renderFrameDeck(material.frames, material.videoPlan?.frameCount || material.frames.length);
  }
  if (material.videoPlan) {
    el['video-tools'].hidden = false;
    buildPageTabs(material.videoPlan);
    showCoverage();
  }
  showScope('api');
  showTargets();
  showSpeech();
}

function showScope(mode) {
  if (!material || mode !== 'api') return;
  const provider = selected.api;
  const subjects = {video:'带时间标记的分镜图',image:'参考图',audio:'音频原件',document:'文档原件'};
  const adapter = provider.api;
  const supported = acceptsMaterial(adapter);
  el['api-scope'].classList.toggle('visually-hidden', supported);
  const speech = material.speech && typeof adapter.transcribe === 'function' ? '和视频音轨' : '';
  el['api-scope'].textContent = supported ?
    '开始分析会将' + subjects[material.kind] + speech + '发送至 ' + (provider.recipient || provider.name) + '，并使用你的 API 额度。' :
    adapter.unsupportedHint || provider.name + ' 的此接入方式暂不支持' + kindName[material.kind] + '分析。';
}

async function prepare() {
  if (controller || (!item && !localFile && downloadId===undefined)) return;
  const current = new AbortController();
  controller = current;
  permissionOrigin = null;
  el.grant.hidden = el['retry-prepare'].hidden = true;
  releaseMaterial();
  runs.clear();
  discard('api');
  discard('web');
  steps(0,1);
  el.status.textContent = '正在本机准备参考素材…';
  controls();
  try {
    // Shot detection can take several seconds on a long-GOP video, so it reports its progress.
    const options = {signal:current.signal,onStatus(text) {
      if (controller === current) el['video-run-status'].textContent = text;
    }};
    const file=localFile || (downloadId!==undefined && await readSavedRemix(downloadId,current.signal));
    const prepared = file ? await prepareLocalRemix(file,options) : await prepareRemix(item,options);
    if (current.signal.aborted) { prepared.dispose(); current.signal.throwIfAborted(); }
    material = prepared;
    if(file) el.filename.textContent=file.name;
    if(downloadId!==undefined && !localFile) el['local-picker'].hidden=true;
    showMaterial();
    steps(1);
    el.status.textContent = '素材已就绪。';
  } catch (error) {
    releaseMaterial();
    if (!current.signal.aborted) el['local-picker'].hidden = false;
    permissionOrigin = !current.signal.aborted && error.permissionOrigin;
    el.grant.hidden = !permissionOrigin;
    el['retry-prepare'].hidden = Boolean(permissionOrigin);
    if (permissionOrigin) el.grant.textContent = '允许读取 ' + new URL(permissionOrigin).host + ' 并重试';
    el.status.textContent = current.signal.aborted ? '素材准备已停止。' : '';
    if (!current.signal.aborted) showError(error.message || '素材准备失败。');
    steps(0);
  } finally {
    el['video-run-status'].textContent = '';
    controller = null;
    controls();
  }
}

function modelStatus(text, error = false) {
  el['models-status'].textContent = text;
  el['models-status'].toggleAttribute('data-error', error);
}

function stopList() {
  clearTimeout(modelTimer);
  if (modelRequest) {
    modelRequest.abort();
    modelStatus(verifiedKey ? '刷新已停止。可重新加载模型列表。' : '等待加载模型。');
  }
  modelRequest = null;
}

function replaceOptions(text, models = []) {
  el.model.replaceChildren(new Option(text,''),
    ...models.map(model => new Option(model,model)));
}

async function rememberModel() {
  if (!verifiedKey) return;
  const provider = selected.api;
  try {
    rememberedKey = verifiedKey;
    await chrome.storage.session.set({[apiSettingsKey(provider)]:{key:verifiedKey,model:el.model.value}});
  }
  catch { if (provider === selected.api) modelStatus('模型已加载，本次设置未能记入浏览器会话。',true); }
}

async function loadModels() {
  stopList();
  const key = el['api-key'].value.trim();
  if (!key || channel !== 'api') return;
  const provider = selected.api;
  const current = new AbortController();
  modelRequest = current;
  modelStatus('正在向 ' + provider.name + ' 加载模型…');
  controls();
  try {
    const models = await provider.api.listModels(key,current.signal);
    if (current !== modelRequest) return;
    replaceOptions(models.length ? '选择模型' : '没有可选模型',models);
    el.model.value = models.includes(preferredModel) ? preferredModel : '';
    if (preferredModel !== el.model.value) discard('api');
    preferredModel = el.model.value;
    verifiedKey = key;
    modelStatus(models.length ? '已加载 ' + models.length + ' 个模型。分析时需选择支持当前素材的模型。' : (provider.api.emptyModelsHint || '此 Key 没有返回可选模型。'),!models.length);
    await rememberModel();
  } catch (error) {
    if (current !== modelRequest || current.signal.aborted) return;
    verifiedKey = '';
    if (error.status === 401 && rememberedKey === key) await forgetKey();
    if (current !== modelRequest) return;
    replaceOptions('无法加载模型');
    modelStatus(error.message || '模型列表加载失败，请重试。',true);
  } finally {
    if (current === modelRequest) {
      modelRequest = null;
      controls();
    }
  }
}

async function forgetKey() {
  rememberedKey = '';
  await chrome.storage.session.remove(apiSettingsKey(selected.api));
}

function changeKey() {
  settingsLoad++;
  settingsProvider = selected.api;
  stopList();
  const key = el['api-key'].value.trim();
  verifiedKey = preferredModel = '';
  if (rememberedKey && rememberedKey !== key) void forgetKey().catch(() => modelStatus('未能清除旧的会话设置，请点击清除 Key 重试。',true));
  discard('api');
  replaceOptions(key ? '等待加载模型' : '请先输入 API Key');
  modelStatus('');
  controls();
  if (key) modelTimer = setTimeout(loadModels,650);
}

el['api-key'].addEventListener('input',changeKey);
el['clear-key'].addEventListener('click',async () => {
  el['api-key'].value = '';
  rememberedKey = '';
  changeKey();
  const epoch = settingsLoad;
  try {
    await forgetKey();
    if (epoch !== settingsLoad) return;
    modelStatus('已清除本次会话的 Key。');
  } catch {
    if (epoch !== settingsLoad) return;
    modelStatus('未能清除会话设置，请重试。',true);
  }
  el['api-key'].focus();
});
chrome.storage.session.onChanged.addListener(changes => {
  for (const provider of providersFor('api')) {
    if (provider !== selected.api && Object.hasOwn(changes,apiSettingsKey(provider))) runs.delete(provider.api);
  }
  const change = changes[apiSettingsKey(selected.api)];
  if (channel !== 'api') {
    if (change) {
      runs.delete(selected.api.api);
      settingsProvider = null;
    }
    return;
  }
  if (!change?.oldValue?.key || change.oldValue.key === change.newValue?.key ||
      change.oldValue.key !== rememberedKey || change.oldValue.key !== el['api-key'].value.trim()) return;
  if (channel === 'api') controller?.abort();
  el['api-key'].value = rememberedKey = '';
  changeKey();
});
el['refresh-models'].addEventListener('click',loadModels);
el.model.addEventListener('change',() => {
  preferredModel = el.model.value;
  discard('api');
  controls();
  void rememberModel();
});

function discardAccountResults(provider) {
  const timelines = runs.get(provider.web);
  if (timelines && [...timelines.values()].some(run=>run.notes?.length)) discard('web');
}

async function account(action) {
  if (checkingAccount || authController || channel !== 'web') return;
  const epoch = ++accountEpoch;
  const provider = selected.web;
  const adapter = provider.web;
  const current = action === 'connect' ? new AbortController() : null;
  authController = current;
  checkingAccount = action;
  if (action !== 'check') showError();
  el['account-status'].textContent = action === 'check' ? '正在检测账号…' : action === 'connect' ? '等待网页授权…' : '正在断开…';
  controls();
  try {
    const state = action === 'check' ? await adapter.status() :
      action === 'connect' ? await adapter.connect({signal:current.signal}) : await adapter.disconnect();
    if (epoch !== accountEpoch) return;
    current?.signal.throwIfAborted();
    accountConnected = state.connected === true;
    if (accountConnected) webConnected.add(provider.id);
    else webConnected.delete(provider.id);
    if (!accountConnected) discardAccountResults(provider);
    el['account-status'].textContent = state.warning || (accountConnected ? '账号已连接' : '账号未连接');
  } catch (error) {
    if (epoch !== accountEpoch) return;
    accountConnected = false;
    webConnected.delete(provider.id);
    discardAccountResults(provider);
    const msg = current?.signal.aborted ? '已停止连接' : (error.message || '暂时无法连接账号，请重试。');
    el['account-status'].textContent = msg;
    if (action !== 'check' && !current?.signal.aborted) showError(msg);
  } finally {
    if (epoch === accountEpoch) {
      checkingAccount = false;
      authController = null;
      controls();
    }
  }
}

async function runAnalysis() {
  if (controller || authController || el[channel + '-analyze'].disabled) return;
  if (channel === 'web' && !accountConnected) {
    await account('connect');
    return;
  }
  const adapter = selected[channel][channel];
  if (runFor(channel).prompt) runs.get(adapter).delete(selectedPage);
  const run = runFor(channel);
  const current = new AbortController(), signal = current.signal;
  const key = channel === 'api' ? verifiedKey : undefined;
  const model = channel === 'api' ? el.model.value : undefined;
  controller = current;
  analyzingStage = readyToGenerate(run) ? 'generate' : 'analyze';
  typewriter.reset();
  showError();
  el['result-panel'].hidden = true;
  el['working-wave'].hidden = true;
  el['thinking-panel'].hidden = false;
  el['copy-result'].textContent = '复制提示词';
  el['copy-result'].removeAttribute('data-copied');
  controls();
  const provider = selected[channel], mode = channel, source = el.filename.textContent;
  try {
    const pageIndex = selectedPage;
    const prompt = await createRemixPrompt({material,pageIndex,run,adapter,key,model,target,signal,
      onStage(stage,index,count) {
        analyzingStage = stage;
        const reading = stage !== 'generate';
        steps(reading ? 1 : 2, reading ? 2 : 3);
        controls();
        showSpeech();
        el.status.textContent = stage === 'transcribe' ? '正在转录视频语音…' : reading ? '正在分析资源…' : '正在根据分析结果生成创作提示词…';
        if (material.videoPlan?.pageCount > 1 && stage !== 'transcribe') {
          const plan = material.videoPlan;
          const {firstPage,endPage} = videoPageRange(plan,pageIndex,index);
          const start = plan.pageRange(firstPage).start, end = plan.pageRange(endPage - 1).end;
          el['video-run-status'].textContent = (reading ? '正在分析' : '正在生成提示词') + ' · 第 ' + (index+1) +
            ' / ' + count + ' 段（' + videoTime(start) + '–' + videoTime(end) + '）';
        }
      },
      onText(partial) {
        if (signal.aborted || !partial) return;
        el['thinking-panel'].hidden = true;
        el['working-wave'].hidden = false;
        el['result-panel'].hidden = false;
        typewriter.push(partial);
      },
      onSection() {
        el['thinking-panel'].hidden = true;
        el['working-wave'].hidden = false;
        el['result-panel'].hidden = false;
        el.result.textContent = run.sections.join('\n\n');
        typewriter.syncScroll(true);
      }
    });
    signal.throwIfAborted();
    run.prompt = prompt;
    const models = [...new Set(run.notes.map(note => note.reportedModel || note.model).filter(Boolean))].join('、');
    void recordPrompt({prompt,source,kind:material.kind,provider:provider.name,channel:mode,model:models || model || '',target});
    el['thinking-panel'].hidden = true;
    el['result-panel'].hidden = false;
    if (run.total > 1) {
      el['working-wave'].hidden = true;
      el.result.textContent = prompt;
      typewriter.syncScroll(true);
    } else {
      el['working-wave'].hidden = false;
      typewriter.push(prompt);
      const abortListener = () => typewriter.reset();
      signal.addEventListener('abort', abortListener, {once:true});
      try { await typewriter.finish(prompt); }
      finally { signal.removeEventListener('abort', abortListener); }
      el['working-wave'].hidden = true;
    }
    signal.throwIfAborted();
    if (material.videoPlan?.pageCount > 1) el['video-run-status'].textContent = '所选 ' + run.total + ' 段已完成。';
    steps(4);
    el.status.textContent = '';
  } catch (error) {
    if (signal.aborted) run.prompt = '';
    renderResult();
    el.status.textContent = signal.aborted ? '分析已停止。' : '';
    if (!signal.aborted) showError(error.message || '分析失败。');
  } finally {
    analyzingStage = '';
    controller = null;
    controls();
    showSpeech();
  }
}
el['web-analyze'].addEventListener('click',runAnalysis);
el['api-analyze'].addEventListener('click',runAnalysis);

const channelNames = {web:'网页版',api:'API'};
const targetNames = Object.fromEntries(promptTargets.map(option => [option.id,option.label]));

function historyStatus(text) {
  el['history-status'].textContent = text;
}

async function recordPrompt(fields) {
  try { renderHistory(await saveHistory(fields)); }
  catch (error) { historyStatus('提示词未能写入记录：' + (error.message || '浏览器存储不可用。')); }
}

function renderHistory(entries) {
  historyRows = entries;
  el['history-list'].replaceChildren(...entries.map((entry,index) => {
    const row = document.createElement('li');
    row.className = 'history-item';
    row.dataset.id = entry.id;
    row.toggleAttribute('data-open',openHistory.has(entry.id));
    const head = document.createElement('div');
    head.className = 'history-head';
    const meta = document.createElement('div');
    meta.className = 'history-meta';
    const source = document.createElement('strong');
    source.className = 'history-source';
    source.id = 'history-source-' + index;
    source.textContent = entry.source || '未命名素材';
    const info = document.createElement('span');
    info.className = 'history-info';
    const time = new Date(entry.time).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
    info.textContent = [time,kindName[entry.kind] || entry.kind,[channelNames[entry.channel] || entry.channel,entry.provider].filter(Boolean).join(' · '),
      entry.model,targetNames[entry.target] || entry.target].filter(Boolean).join(' · ');
    meta.append(source,info);
    const actions = document.createElement('div');
    actions.className = 'history-actions';
    for (const [action,label] of [['toggle',openHistory.has(entry.id) ? '收起' : '展开'],['copy','复制'],['delete','删除']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'quiet';
      button.dataset.action = action;
      button.textContent = label;
      // Each row repeats the same three labels, so the source name tells them apart.
      button.setAttribute('aria-describedby',source.id);
      if (action === 'toggle') button.setAttribute('aria-expanded',String(openHistory.has(entry.id)));
      actions.append(button);
    }
    head.append(meta,actions);
    const prompt = document.createElement('p');
    prompt.className = 'history-prompt';
    prompt.textContent = entry.prompt + (entry.truncated ? '\n…（记录只保留前 20000 字）' : '');
    row.append(head,prompt);
    return row;
  }));
  el['history-empty'].hidden = entries.length > 0;
  el['history-clear'].hidden = !entries.length;
  el['history-count'].hidden = !entries.length;
  el['history-count'].textContent = entries.length + ' 条';
}

async function loadHistory() {
  try { renderHistory(await readHistory()); }
  catch { historyStatus('无法读取提示词记录。'); }
}

el['history-list'].addEventListener('click',async event => {
  const button = event.target.closest('button[data-action]');
  const row = button?.closest('.history-item');
  const entry = historyRows.find(candidate => candidate.id === row?.dataset.id);
  if (!entry) return;
  if (button.dataset.action === 'toggle') {
    const open = row.toggleAttribute('data-open');
    if (open) openHistory.add(entry.id);
    else openHistory.delete(entry.id);
    button.textContent = open ? '收起' : '展开';
    button.setAttribute('aria-expanded',String(open));
  } else if (button.dataset.action === 'copy') {
    try {
      await navigator.clipboard.writeText(entry.prompt);
      button.textContent = '已复制';
      historyStatus('已复制提示词。');
      setTimeout(() => { button.textContent = '复制'; },1600);
    } catch {
      historyStatus('复制失败，可展开记录后手动选择文字。');
    }
  } else {
    try {
      openHistory.delete(entry.id);
      renderHistory(await removeHistory(entry.id));
      historyStatus('已删除一条记录。');
    } catch {
      historyStatus('删除记录失败，请重试。');
    }
  }
});
el['history-clear'].addEventListener('click',async () => {
  if (!confirm('清空全部 ' + historyRows.length + ' 条提示词记录？清空后无法恢复。')) return;
  try {
    await clearHistory();
    openHistory.clear();
    renderHistory([]);
    historyStatus('已清空提示词记录。');
  } catch {
    historyStatus('清空记录失败，请重试。');
  }
});
// Other workbench tabs save to the same list.
chrome.storage.onChanged.addListener((changes,area) => {
  if (area === 'local' && Object.hasOwn(changes,historyKey)) renderHistory(historyEntries(changes[historyKey].newValue));
});

function showProvider(mode) {
  const provider = selected[mode], adapter = provider[mode];
  for (const tab of el[mode + '-provider'].querySelectorAll('[role=tab]')) {
    const active = tab.value === provider.id;
    tab.setAttribute('aria-selected',String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active) el[mode + '-settings'].setAttribute('aria-labelledby',tab.id);
  }
  if (mode === 'api') {
    el['api-url'].textContent = adapter.baseURL;
    el['key-label'].textContent = adapter.keyLabel || provider.name + ' API Key';
  }
  syncWebProviderChips();
  showScope(mode);
}

async function activateAPI() {
  const provider = selected.api;
  if (settingsProvider === provider) {
    if (el['api-key'].value.trim() && !verifiedKey) void loadModels();
    return;
  }
  const epoch = ++settingsLoad;
  settingsProvider = null;
  verifiedKey = rememberedKey = preferredModel = el['api-key'].value = '';
  replaceOptions('请先输入 API Key');
  modelStatus('');
  controls();
  try {
    const key = apiSettingsKey(provider);
    const saved = (await chrome.storage.session.get(key))[key];
    if (epoch !== settingsLoad || channel !== 'api') return;
    settingsProvider = provider;
    if (typeof saved?.key === 'string' && saved.key) {
      rememberedKey = el['api-key'].value = saved.key;
      preferredModel = typeof saved.model === 'string' ? saved.model : '';
      await loadModels();
    }
  } catch {
    if (epoch === settingsLoad) modelStatus('无法读取当前渠道的会话设置，请重新输入 Key。',true);
  }
}

for (const mode of ['web','api']) {
  const chooser = el[mode + '-provider'];
  const available = providersFor(mode);
  chooser.replaceChildren(...available.map(provider => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = mode + '-tab-' + provider.id;
    tab.value = provider.id;
    tab.textContent = provider.name;
    tab.setAttribute('role','tab');
    tab.setAttribute('aria-controls',mode + '-settings');
    if (mode !== 'web') return tab;

    const chip = document.createElement('div');
    chip.className = 'provider-chip';
    chip.dataset.active = 'false';
    chip.dataset.connected = 'false';
    const disc = document.createElement('button');
    disc.type = 'button';
    disc.className = 'provider-disconnect';
    disc.title = '断开连接';
    disc.setAttribute('aria-label', '断开 ' + provider.name + ' 连接');
    disc.hidden = true;
    disc.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    disc.addEventListener('click', event => {
      event.stopPropagation();
      if (selected.web !== provider) {
        selected.web = provider;
        showProvider('web');
      }
      void account('disconnect');
    });
    chip.append(tab, disc);
    return chip;
  }));
  showProvider(mode);
  chooser.addEventListener('click', event => {
    const tab = event.target.closest('[role=tab]');
    const next = available.find(p => p.id === tab?.value);
    if (!next || next === selected[mode] || mode !== channel || tab.disabled) return;
    stopList();
    selected[mode] = next;
    showProvider(mode);
    el.status.textContent = '';
    showError();
    renderResult();
    if (mode === 'api') void activateAPI();
    else {
      accountEpoch++;
      checkingAccount = false;
      accountConnected = webConnected.has(next.id);
      void account('check');
    }
    controls();
  });
}

function selectChannel(next) {
  if (next === channel || controller || authController || checkingAccount === 'disconnect') return;
  stopList();
  settingsLoad++;
  accountEpoch++;
  checkingAccount = false;
  channel = next;
  for (const tab of el.channels.children) {
    const selected = tab.id === channel + '-tab';
    tab.setAttribute('aria-selected',String(selected));
    tab.tabIndex = selected ? 0 : -1;
    el[tab.getAttribute('aria-controls')].hidden = !selected;
  }
  el.status.textContent = '';
  showError();
  renderResult();
  controls();
  if (channel === 'api') void activateAPI();
  else void account('check');
}

for (const tab of el.channels.children) {
  tab.addEventListener('click',() => selectChannel(tab.id === 'web-tab' ? 'web' : 'api'));
}

for (const list of [el.channels,el['web-provider'],el['api-provider'],el['storyboard-tabs']]) {
  list.addEventListener('keydown',event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    const tabs = [...list.querySelectorAll('[role=tab]')], index = tabs.indexOf(event.target);
    if (index < 0 || event.target.disabled) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    tabs[next].click();
  });
}

el['copy-result'].addEventListener('click',async () => {
  const fullPrompt = runFor(channel).prompt || el.result.textContent;
  try {
    await navigator.clipboard.writeText(fullPrompt);
    el['copy-result'].textContent = '已复制';
    el['copy-result'].setAttribute('data-copied','');
  } catch {
    el.result.focus();
    window.getSelection().selectAllChildren(el.result);
    el.status.textContent = '已选中提示词，可按系统复制快捷键。';
  }
});
el.grant.addEventListener('click',async () => {
  if (!permissionOrigin) return;
  try {
    if (await chrome.permissions.request({origins:[permissionPattern(permissionOrigin)]})) await prepare();
    else showError('未获得素材来源的读取权限，可再次授权。');
  } catch (error) { showError(error.message); }
});
el.cancel.addEventListener('click',() => (authController || controller)?.abort());
el['retry-prepare'].addEventListener('click',prepare);
el['local-file'].addEventListener('change',() => {
  localFile = el['local-file'].files[0];
  if (!localFile) return;
  el.filename.textContent = localFile.name;
  void prepare();
});
window.addEventListener('pagehide',() => { spiderStage?.stop(true); typewriter.reset(); stopList(); authController?.abort(); controller?.abort(); releaseMaterial(); });

async function init() {
  const key = location.hash.slice(1);
  if (!/^remix-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(key)) throw new Error('请从拾帧中选择资源，再点「做同款」。');
  const values = await chrome.storage.session.get(key);
  if (!values[key]) throw new Error('此分析任务已打开或过期。请从所选资源重新进入「做同款」。');
  await chrome.storage.session.remove([key,'remixPairing']);
  const job = values[key];
  if (job.item) item = normalizedItem(job.item);
  else if (Number.isSafeInteger(job.downloadId) && job.downloadId>=0) downloadId=job.downloadId;
  else if (typeof job.filename !== 'string' || !job.filename.trim()) throw new Error('无效素材，请重新选择。');
  const automatic=Boolean(item)||downloadId!==undefined;
  el.filename.textContent = item?.sourceName || item?.label || job.filename || '保存文件';
  el.format.textContent = item ? kindName[item.kind] : '选择文件';
  el.kind.textContent = item ? kindName[item.kind] : '本地文件';
  el.description.textContent = automatic ? '正在读取素材…' : '请选择要分析的本地文件。';
  el['local-picker'].hidden = automatic;
  el.workspace.hidden = false;
  el.initial.hidden = true;
  steps(0);
  showTargets();
  controls();
  void loadHistory();
  void account('check');
  if (automatic) await prepare();
}
init().catch(error => { el.initial.hidden = false; el.initial.textContent = error.message; });
