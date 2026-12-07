(() => {
  if (globalThis.shizhenLinks?.storeExcluded?.(location.href)) return;
  const runtime = chrome.runtime;
  const sites = globalThis.shizhenSites;
  if (!runtime.id || !sites || globalThis.shizhenInlineInstalled === runtime) return;
  globalThis.shizhenInlineInstalled = runtime;
  const lifetime = new AbortController();
  // The user's settings decide whether this site shows buttons and whether they wait for hover.
  let session = null, scope = lifetime.signal, display = 'hover', pointer = null, frame = 0;
  const generation = requestId();
  const ownHosts = new WeakSet();
  const retiredHosts = new WeakSet();

  const overlays = new Map();
  const visualOwners = new WeakMap();
  const adjacentAnchors = new WeakMap();
  const jobs = new Map();
  let roots = new WeakSet();
  const anchored = CSS.supports('top', 'anchor(top)');
  let nextAnchor = 0;
  const shadowPlayers = 'shreddit-player,reddit-video-player,media-player,media-provider';
  const fileElements = 'a,audio,object,embed,iframe';
  const mediaElements = 'video,img,a[href],audio,object[data],embed[src],iframe[src]';
  const actionLabels = {image:'下载这张图片', video:'下载这个视频', audio:'下载这个音频', document:'下载这个文档',archive:'下载这个压缩包',file:'下载这个附件'};
  const styles = new CSSStyleSheet();
  styles.replaceSync(`
    :host { all: initial; position: absolute !important; z-index: 2147483646 !important;
      display: block !important; margin: 0 !important; width: max-content !important; pointer-events: none !important;
      direction: ltr !important; color-scheme: dark; }
    :host([hidden]) { display: none !important; }
    :host([data-adjacent]) { position: relative !important; display: inline-flex !important; z-index: 1 !important;
      vertical-align: middle !important; margin-inline-start: 6px !important; }
    :host([data-adjacent][hidden]) { display: none !important; }
    :host([data-adjacent]) button { min-height: 26px; padding: 2px 8px; }
    .controls { display: flex; align-items: center; gap: 3px; }
    :host(:not([data-adjacent])) .controls { flex-direction: row-reverse; transition: opacity .14s ease; }
    /* Overlay buttons wait for the pointer or keyboard to reach their media. */
    :host(:not([data-adjacent]):not([data-shown])) .controls { opacity: 0; visibility: hidden;
      transition: opacity .14s ease, visibility 0s linear .14s; }
    :host(:not([data-adjacent]):not([data-shown])) [role=status] { display: none; }
    button[data-icon], :host(:not([data-adjacent])) .remix { width: 32px; min-width: 32px; padding: 0;
      justify-content: center; border-radius: 50%; }
    button[data-icon] .text, :host(:not([data-adjacent])) .remix .text { display: none; }
    :host([data-adjacent]) .remix svg { display: none; }
    button[hidden] { display: none; }
    button { display: flex; align-items: center; gap: 5px; min-height: 32px; padding: 4px 10px;
      border: 1px solid #ffffff70; border-radius: 18px; background: #171b21ed; color: white;
      font: 600 12px/1.3 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap;
      cursor: pointer; pointer-events: auto; box-shadow: 0 1px 5px #0005; }
    button:hover { background: #303640; }
    button:focus-visible { outline: 2px solid white; outline-offset: 2px; }
    button[aria-disabled="true"] { cursor: default; }
    svg { width: 16px; height: 16px; flex: none; }
    [role=status], button[aria-description]:is(:hover,:focus-visible)::after { display: block; position: absolute; right: 0; top: calc(100% + 4px);
      width: max-content; max-width: min(210px, 70vw); padding: 5px 8px; border-radius: 5px;
      background: #171b21f5; color: white; font: 12px/1.45 -apple-system, BlinkMacSystemFont, sans-serif;
      overflow-wrap: anywhere; white-space: normal; }
    button[aria-description]:is(:hover,:focus-visible)::after { content: attr(aria-description); pointer-events: none; }
    [role=status]:empty { display: none; }
  `);

  let language = 'zh-CN';
  const t = text => globalThis.shizhenText(language, text);
  const pinnedLabels = ['保存中…','正在取消…','重试下载','授权并重试','在下载页授权'];
  function describe(record) {
    const label = record.stateLabel;
    record.button.ariaDescription = label === record.actionLabel && record.quality || null;
    record.button.title = label === '显示文件' ? t('在文件夹中显示已保存的文件') :
      record.detail.textContent || (record.button.ariaDescription ? '' : t(label));
  }
  function paintLabels(record) {
    const label = record.stateLabel;
    record.label.textContent = t(label === record.actionLabel ? '下载' : label);
    record.button.setAttribute('aria-label', t(label));
    const saving = label === '保存中…';
    record.again.textContent = t(saving ? '取消' : '重新下载');
    record.again.title = t(saving ? '取消保存' : '重新下载');
    if (label === '授权并重试' && record.permissionOrigin) {
      const host = new URL(record.permissionOrigin).host;
      record.detail.textContent = language === 'en' ? 'Allow Shizhen to read files from ' + host + '.' :
        '点击允许拾帧读取 ' + host + ' 上的文件。';
    } else {
      record.detail.textContent = t(record.stateDetail || '');
    }
    record.remixText.textContent = t('做同款');
    record.remix.setAttribute('aria-label', t('做同款'));
    record.remix.title = t('做同款：分析这份素材，生成创作提示词');
    record.host.lang = language;
  }
  function feedback(record, text) {
    record.stateDetail = text;
    record.detail.textContent = t(text);
  }
  function state(record, label, detail = '') {
    const saving = label === '保存中…';
    record.stateLabel = label;
    record.stateDetail = detail;
    paintLabels(record);
    // At rest an overlay shows only icons. Progress, results and errors keep their words.
    record.button.toggleAttribute('data-icon', label === record.actionLabel && !record.host.hasAttribute('data-adjacent'));
    record.pinned = pinnedLabels.includes(label);
    if (['显示文件','已保存'].includes(label)) record.pinUntil = Date.now() + 4000;
    else if (label === record.actionLabel) record.pinUntil = 0;
    record.button.setAttribute('aria-disabled', String(saving || label === '正在取消…' || label === '已保存'));
    // While a file is saving, the second button stops it instead of saving another copy.
    record.again.hidden = !saving && !['显示文件','已保存'].includes(label);
    record.path.setAttribute('d', label === '显示文件' ? 'M3 6h6l2 3h10v11H3z' : 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4');
    describe(record);
    reveal(record);
  }

  function shown(record) {
    return display === 'always' || record.pinned || record.hover || record.focus || Date.now() < (record.pinUntil || 0);
  }

  // A short delay lets the pointer travel from the media to its buttons.
  function reveal(record) {
    if (!record?.host || record.host.hasAttribute('data-adjacent')) return;
    clearTimeout(record.hideTimer);
    if (shown(record)) {
      record.host.setAttribute('data-shown','');
      const left = (record.pinUntil || 0) - Date.now();
      if (left > 0 && !record.pinned) record.hideTimer = setTimeout(() => reveal(record), left + 20);
    } else if (record.host.hasAttribute('data-shown')) {
      record.hideTimer = setTimeout(() => { if (!shown(record)) record.host.removeAttribute('data-shown'); }, 700);
    }
  }

  const inside = (box, point) => box.width > 0 && box.height > 0 &&
    point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
  // Player overlays often sit above the video element, so hit-test the media boxes instead of event targets.
  function track() {
    frame = 0;
    if (display === 'always') return;
    for (const record of overlays.values()) {
      if (record.host.hasAttribute('data-adjacent') || !record.host.isConnected) continue;
      const over = Boolean(pointer && !record.host.hidden && (inside(record.visual.getBoundingClientRect(), pointer) ||
        inside(record.host.getBoundingClientRect(), pointer)));
      if (over !== Boolean(record.hover)) { record.hover = over; reveal(record); }
    }
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(track); }

  // Keyboard focus reveals the buttons. A mouse click leaves focus on a button without :focus-visible,
  // and that must not pin the buttons on screen after the pointer has left.
  function focusTarget(event, on) {
    const node = event.target;
    let visible = false;
    if (on && node instanceof Element) {
      const inner = node.shadowRoot?.activeElement || node;
      try { visible = inner.matches(':focus-visible'); } catch { visible = true; }
    }
    for (const record of overlays.values()) {
      if (record.host === node || record.media === node || (node instanceof Element && node.contains(record.media))) {
        record.focus = visible;
        reveal(record);
      }
    }
  }

  // The offscreen document can crash or close with the file unfinished. Ask the extension now and
  // then whether this request still exists, so the button never stays at「保存中…」forever.
  function watch(record) {
    clearInterval(record.watch);
    const id = record.job;
    if (!id) return;
    record.watch = setInterval(async () => {
      if (record.job !== id) { clearInterval(record.watch); return; }
      if (record.asking) return;
      record.asking = true;
      try {
        const reply = await chrome.runtime.sendMessage({type:'inline-alive', requestId:id});
        if (record.job === id && reply?.ok && reply.alive === false) {
          finish(jobs.get(id), {ok:false, error:'后台下载已中断，请重新下载。'});
        }
      } catch { /* An updated extension replaces this world; live() removes its buttons. */ }
      finally { record.asking = false; }
    }, 10000);
  }

  async function cancelSave(record) {
    const id = record.job;
    state(record, '正在取消…');
    try {
      const reply = await chrome.runtime.sendMessage({type:'inline-cancel', requestId:id});
      if (record.job !== id) return;
      if (reply?.ok && reply.cancelled) finish(jobs.get(id), {ok:false, error:'已取消保存。'});
      else state(record, '保存中…', reply?.ok ? '文件即将保存完成。' : (reply?.error || ''));
    } catch (error) {
      if (record.job === id) state(record, '保存中…', actionError(error));
    }
  }

  function reset(record) {
    clearInterval(record.watch);
    jobs.delete(record.job);
    record.job = null;
    record.target = null;
    record.permissionOrigin = null;
    record.openDownloadPage = false;
    record.revealToken = null;
    record.forceRetry = false;
    clearTimeout(record.timer);
    state(record, record.actionLabel);
  }

  function stillOnMedia(record, current) {
    const before = record.target;
    try {
      const now = current || globalThis.shizhenInlineTarget(record.media);
      if (!now) return false;
      if (now.kind !== before.kind || now.format !== before.format || now.sourceName !== before.sourceName ||
          now.playerURL !== before.playerURL || now.src !== before.src || now.poster !== before.poster || now.postURL !== before.postURL || now.noteImageIndex !== before.noteImageIndex ||
          now.quoted !== before.quoted || now.outerPostURL !== before.outerPostURL ||
          now.redditURL !== before.redditURL || now.biliMain !== before.biliMain) return false;
      if (now.biliMain && now.pageURL !== before.pageURL) {
        const a = new URL(before.pageURL), b = new URL(now.pageURL);
        if (a.pathname.replace(/\/$/, '') !== b.pathname.replace(/\/$/, '') ||
            (a.searchParams.get('p') || '1') !== (b.searchParams.get('p') || '1')) return false;
      }
      // The address bar may change even though this exact player and its media are still on screen.
      record.target = now;
      return true;
    } catch { return false; }
  }

  function finish(record, result) {
    if (!record?.job || jobs.get(record.job) !== record) return;
    if (!record.media) { jobs.delete(record.job); return; }
    if (!stillOnMedia(record)) { reset(record); return; }
    clearInterval(record.watch);
    jobs.delete(record.job);
    record.job = null;
    record.openDownloadPage = false;
    if (result?.ok && result.opened) {
      state(record,record.actionLabel,'已打开这张图片的下载页。');
    } else if (result?.ok) {
      record.revealToken = result.revealToken || null;
      const notice = result.historyError ? '已保存，可在 Chrome 下载记录中查看。' :
        (result.existing ? '已经保存过这个文件。' : '已保存');
      state(record, record.revealToken ? '显示文件' : '已保存', notice);
      record.timer = setTimeout(() => { feedback(record, ''); }, result.historyError ? 5000 : 2400);
    } else if (result?.permissionOrigin && /^https?:\/\//i.test(record.target.src) &&
        new URL(record.target.src).origin === result.permissionOrigin) {
      record.permissionOrigin = result.permissionOrigin;
      state(record, '授权并重试');
    } else if (result?.permissionOrigin && record.target.kind === 'image' && Number.isInteger(record.target.noteImageIndex)) {
      record.openDownloadPage = true;
      state(record,'在下载页授权','原图来自另一个站点，点击打开这张图片的下载页。');
    } else {
      state(record, '重试下载', String(result?.error || '下载未完成，请重试。'));
    }
  }

  runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== runtime.id) return;
    if (message?.type === 'inline-ready') {
      respond(true);
      return;
    }
    if (message?.type !== 'inline-result') return;
    const record = jobs.get(message.requestId);
    if (record) finish(record, message);
  });

  function requestId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
  }

  function mount(media, kind, adjacent, visual) {
    const host = document.createElement('span');
    ownHosts.add(host);
    host.dataset.shizhenInline = runtime.id;
    if (adjacent) host.setAttribute('data-adjacent','');
    const root = host.attachShadow({mode:'open'});
    root.adoptedStyleSheets = [styles];
    const button = document.createElement('button');
    button.type = 'button';
    const icon = document.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    const path = document.createElementNS(icon.namespaceURI,'path');
    for (const [key,value] of Object.entries({fill:'none',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round','stroke-linejoin':'round'})) path.setAttribute(key,value);
    icon.append(path);
    const label = document.createElement('span');
    label.className = 'text';
    const detail = document.createElement('span');
    detail.setAttribute('role','status');
    const controls = document.createElement('span');
    controls.className = 'controls';
    const again = document.createElement('button');
    again.type = 'button';

    const remix = document.createElement('button');
    remix.type = 'button';
    remix.className = 'remix';
    const sparkle = document.createElementNS(icon.namespaceURI,'svg');
    sparkle.setAttribute('viewBox','0 0 24 24');
    sparkle.setAttribute('aria-hidden','true');
    const star = document.createElementNS(icon.namespaceURI,'path');
    for (const [key,value] of Object.entries({fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linejoin':'round',
      d:'M11 3.5 12.9 9l5.6 1.9-5.6 1.9L11 18.5l-1.9-5.7-5.6-1.9L9.1 9zM18.5 3v3.6M16.7 4.8h3.6'})) star.setAttribute(key,value);
    sparkle.append(star);
    const remixText = document.createElement('span');
    remixText.className = 'text';
    remix.append(sparkle,remixText);
    button.append(icon,label);
    controls.append(button,again,remix);
    root.append(controls,detail);
    const actionLabel = actionLabels[kind];
    const record = {media, visual, host, button, again, remix, remixText, path, label, detail, actionLabel};
    overlays.set(media, record);
    reset(record);

    for (const type of ['pointerdown','pointerup','mousedown','mouseup','dblclick','keydown','keyup']) {
      controls.addEventListener(type, event => event.stopPropagation(), {signal:lifetime.signal});
    }
    controls.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      const clicked = event.target.closest('button');
      if (!event.isTrusted || !clicked || clicked.hidden || clicked.disabled || clicked.getAttribute('aria-disabled') === 'true') return;
      if (clicked === remix) {
        remix.disabled = true;
        clearTimeout(record.timer);
        try {
          const target = globalThis.shizhenInlineTarget(media);
          if (!target) throw new Error('资源已变更，请重新选择。');
          const result = await chrome.runtime.sendMessage({type:'inline-remix', requestId:requestId(), target});
          if (!result?.ok) throw new Error(result?.error || '未能打开做同款。');
        } catch (error) {
          feedback(record, actionError(error));
        } finally { remix.disabled = false; }
        return;
      }
      if (record.job) {
        if (clicked === again && record.stateLabel === '保存中…') await cancelSave(record);
        return;
      }
      let id;
      try {
        const target = globalThis.shizhenInlineTarget(media);
        if (!target) throw new Error('资源已变更，请重新选择。');
        const same = record.target && stillOnMedia(record, target);
        if (record.target && !same) {
          reset(record);
          return;
        }
        clearTimeout(record.timer);
        if (clicked === button && record.revealToken) {
          const token = record.revealToken;
          const result = await chrome.runtime.sendMessage({type:'inline-reveal', revealToken:token});
          if (record.revealToken === token) {
            feedback(record, result?.ok ? '' : (result?.error || '无法定位文件，可点「重新下载」。'));
          }
          return;
        }
        const grantOrigin = record.permissionOrigin || undefined;
        const force = clicked === again || record.forceRetry === true;
        record.permissionOrigin = null;
        record.revealToken = null;
        record.forceRetry = force;
        record.target = target;
        id = requestId();
        record.job = id;
        jobs.set(id, record);
        if (clicked === again) button.focus({preventScroll:true});
        state(record, '保存中…');
        const type = record.openDownloadPage ? 'inline-note-download-page' : 'inline-download';
        const reply = await chrome.runtime.sendMessage({type, requestId:id, target, grantOrigin, force});
        if (!(reply?.ok && reply.accepted)) finish(jobs.get(id), reply);
        else if (record.job === id) watch(record);
      } catch (error) {
        const message = actionError(error);
        if (id) finish(jobs.get(id), {ok:false, error:message});
        else if (record.revealToken) feedback(record, message);
        else state(record, '重试下载', message);
      }
    }, {signal:lifetime.signal});

    if (anchored && !adjacent) {
      record.anchor = '--shizhen-media-' + generation + '-' + ++nextAnchor;
      const existing = getComputedStyle(visual).anchorName;
      record.oldAnchor = visual.style.getPropertyValue('anchor-name');
      record.oldPriority = visual.style.getPropertyPriority('anchor-name');
      record.assignedAnchor = (existing && existing !== 'none' ? existing + ', ' : '') + record.anchor;
      visual.style.setProperty('anchor-name', record.assignedAnchor, 'important');
      host.style.cssText = 'position-anchor:' + record.anchor + ' !important; top:calc(anchor(top) + 6px) !important; right:calc(anchor(right) + 6px) !important;';
    }
    if (visual !== media) visualOwners.set(visual,media);
    resize.observe(visual);
    return record;
  }

  function place(media) {
    if (!live() || !session) return;
    let record = overlays.get(media);
    if (!media.isConnected || !media.parentNode) return;
    const isImage = media instanceof HTMLImageElement;
    const isVideo = media instanceof HTMLVideoElement;
    const adjacent = !isImage && !isVideo;
    const searchPage = globalThis.shizhenBaiduSearch?.isSearchPage();
    const target = (!isVideo || searchPage) && globalThis.shizhenInlineTarget(media);
    const nested = adjacent && target && media.parentElement?.closest('audio,object,a[href]');
    // Embedded player fallback links and duplicate links around a player share a single action.
    const covered = nested && globalThis.shizhenInlineTarget(nested)?.src === target.src;
    const awaitingVideo = isVideo && media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA;
    const configured = awaitingVideo && !media.mediaKeys && !media.srcObject && globalThis.shizhenInlineTarget(media)?.playerURL;
    if (isVideo ? (searchPage && !target) || media.error || (awaitingVideo && !configured) || media.mediaKeys || (media.srcObject && !shizhenNotePlayerURL(media)) :
        !target || covered) {
      if (record) {
        record.host.hidden = true;
        if (adjacent && record.target) reset(record);
      }
      return;
    }
    const kind = isVideo ? 'video' : target.kind;
    if (!record) {
      record = mount(media, kind, adjacent, (searchPage && globalThis.shizhenBaiduSearch.visualFor(media)) || media);
      // X may replace the server-rendered photo while its original is being saved.
      if (isImage && jobs.size) {
        for (const pending of jobs.values()) {
          const old = pending.target;
          if (pending.media || old.src !== target.src || old.pageURL !== target.pageURL ||
              old.title !== target.title || old.label !== target.label) continue;
          record.job = pending.job;
          record.target = target;
          jobs.set(record.job, record);
          state(record, '保存中…');
          watch(record);
          break;
        }
      }
    } else if (record.actionLabel !== actionLabels[kind]) {
      record.actionLabel = actionLabels[kind];
      reset(record);
    }
    record.remix.hidden = adjacent && !globalThis.shizhenLinks.canRemix(target);
    if (record.target && !stillOnMedia(record, target)) {
      reset(record);
    }
    const qualityLabel = globalThis.shizhenLinks?.mediaQualityLabel;
    if (qualityLabel) {
      let quality = qualityLabel(target || {kind}, language);
      if (isVideo && media.videoWidth && media.videoHeight && !target?.width) {
        // Platform adapters may pick a different rendition from the one playing in the page.
        const playback = qualityLabel({kind:'video',width:media.videoWidth,height:media.videoHeight}, language);
        quality = language === 'en' ? 'Playing: '+playback+'. Download: '+quality : '当前播放 ' + playback + '；下载' + quality;
      }
      if (quality !== record.quality) {
        record.quality = quality;
        describe(record);
      }
    }
    if (adjacent) {
      const anchor = media.closest('a[href],button') || media;
      adjacentAnchors.set(record.host, anchor);
      // Several different files can share one clickable card. Keep their buttons together in DOM order.
      let next = anchor.nextSibling;
      while (next && next !== record.host &&
          (adjacentAnchors.get(next) === anchor || retiredHosts.has(next))) next = next.nextSibling;
      if (next !== record.host) anchor.parentNode.insertBefore(record.host, next);
      const box = media.getBoundingClientRect();
      record.host.hidden = !box.width || !box.height || !media.checkVisibility({visibilityProperty:true, opacityProperty:true});
      return;
    }
    const visual = record.visual;
    const container = isImage
      ? ((globalThis.shizhenInlineImageLink(media) || media.closest('button,[role="link"],picture'))?.parentElement || visual.parentNode)
      : (media.closest('[data-testid="videoComponent"],[data-testid="videoPlayer"],.bpx-player-container,.bilibili-player,figure,article') || media.parentNode);
    if (record.host.parentNode !== container) container.append(record.host);
    record.host.hidden = visual.clientWidth < (isImage ? 72 : 50) || visual.clientHeight < (isImage ? 56 : 40);
    // Media that appears under a resting pointer should offer its buttons without another move.
    if (display !== 'always') schedule();
    if (anchored || record.host.hidden) return;
    const box = visual.getBoundingClientRect();
    const parent = record.host.offsetParent;
    const base = parent?.getBoundingClientRect();
    const bodyOrigin = parent === document.body && getComputedStyle(parent).position === 'static';
    const x = bodyOrigin ? scrollX : (parent?.scrollLeft || 0) - (base?.left || 0) - (parent?.clientLeft || 0);
    const y = bodyOrigin ? scrollY : (parent?.scrollTop || 0) - (base?.top || 0) - (parent?.clientTop || 0);
    record.host.style.cssText = 'transform:translateX(-100%) !important;left:' + (box.right + x - 6) + 'px !important;top:' + (box.top + y + 6) + 'px !important;';
  }

  function actionError(error) {
    return !runtime.id || /extension context invalidated/i.test(error?.message || '')
      ? '拾帧已更新，若按钮尚未恢复，可点一下工具栏的拾帧。' : error?.message || '请再试一次。';
  }

  function restoreAnchor(record) {
    if (record.anchor && record.visual.style.getPropertyValue('anchor-name') === record.assignedAnchor) {
      record.visual.style.setProperty('anchor-name', record.oldAnchor, record.oldPriority);
    }
  }

  function live() {
    if (lifetime.signal.aborted) return false;
    if (runtime.id) return true;
    lifetime.abort();
    resize.disconnect();
    detach();
    return false;
  }

  function detach() {
    for (const record of overlays.values()) {
      clearTimeout(record.timer);
      clearTimeout(record.hideTimer);
      clearInterval(record.watch);
      resize.unobserve(record.visual);
      record.host.remove();
      restoreAnchor(record);
    }
    jobs.clear();
    overlays.clear();
  }

  const resize = new ResizeObserver(entries => { for (const {target} of entries) place(visualOwners.get(target) || target); });
  function prune() {
    for (const [media, record] of overlays) {
      if (media.isConnected) {
        if (!record.host.isConnected) place(media);
        continue;
      }
      if (record.job && record.target?.kind === 'image') {
        jobs.set(record.job, {job:record.job,target:record.target});
        record.job = null;
      }
      reset(record);
      resize.unobserve(record.visual);
      visualOwners.delete(record.visual);
      record.host.remove();
      restoreAnchor(record);
      overlays.delete(media);
    }
  }

  const isMedia = node => node instanceof Element && node.matches(mediaElements);

  const retiredStyle = new CSSStyleSheet();
  retiredStyle.replaceSync(':host { display: none !important; }');
  function hasLabel(element, field, chinese) {
    const value = element[field];
    return value === chinese || value === globalThis.shizhenText('en', chinese);
  }
  function retireHost(host) {
    if (ownHosts.has(host) || host.localName !== 'span' || !host.shadowRoot) return;
    const owner = host.getAttribute('data-shizhen-inline');
    if (owner && owner !== runtime.id) return;
    const root = host.shadowRoot;
    if (host.dataset.shizhenRetired === runtime.id && !root.childElementCount) {
      retiredHosts.add(host);
      return;
    }
    const controls = root.firstElementChild;
    if (root.childElementCount !== 2 || !root.lastElementChild.matches('span[role="status"]') ||
        !controls.matches('span.controls') || controls.childElementCount !== 3) return;
    const [download,again,remix] = controls.children;
    const icon = download.querySelector('svg[aria-hidden="true"][viewBox="0 0 24 24"] > path[stroke="currentColor"][stroke-width="2"]');
    if (!download.matches('button[type="button"][aria-disabled]') ||
        !['M3 6h6l2 3h10v11H3z','M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'].includes(icon?.getAttribute('d')) ||
        again.localName !== 'button' || remix.localName !== 'button' ||
        !((hasLabel(again,'title','重新下载') && hasLabel(again,'textContent','重新下载')) ||
          (hasLabel(again,'title','取消保存') && hasLabel(again,'textContent','取消'))) ||
        !(hasLabel(remix,'title','做同款：分析这份素材，生成创作提示词') || remix.title === '分析这份素材，生成创作提示词') ||
        !hasLabel(remix,'textContent','做同款')) return;
    // Old releases put a removed host back beside its media. Leave an empty, layout-free placeholder.
    retiredHosts.add(host);
    host.dataset.shizhenRetired = runtime.id;
    root.replaceChildren();
    root.adoptedStyleSheets = [retiredStyle];
  }

  function discover(node) {
    if (node.localName === 'span') retireHost(node);
    if (isMedia(node)) place(node);
    if (node.shadowRoot && node.matches(shadowPlayers)) observe(node.shadowRoot);
    // An SPA can reconnect a whole card containing controls from before the upgrade.
    for (const element of node.querySelectorAll(mediaElements + ',' + shadowPlayers + ',span')) {
      if (element.localName === 'span') retireHost(element);
      else if (isMedia(element)) place(element);
      else if (element.shadowRoot) observe(element.shadowRoot);
    }
  }

  function observe(root) {
    if (roots.has(root) || !live()) return;
    roots.add(root);
    for (const type of ['load','loadeddata','canplay','resize','loadstart','emptied','error','encrypted']) {
      root.addEventListener(type, event => {
        if (isMedia(event.target)) place(event.target);
      }, {capture:true,signal:scope});
    }
    root.addEventListener('pointerover', event => {
      for (const node of event.composedPath()) {
        if (node instanceof ShadowRoot && !roots.has(node)) observe(node);
      }
    }, {passive:true,capture:true,signal:scope});
    // A lightbox can reuse a loaded image and only toggle its container's dialog role.
    const roles = new MutationObserver(records => {
      if (!live()) return;
      const containers = new Set(records.filter(change =>
        change.oldValue === 'dialog' || change.target.getAttribute('role') === 'dialog').map(change => change.target));
      for (const container of containers) {
        for (const img of container.querySelectorAll('img')) {
          place(img);
          const link = img.closest('a[href]');
          if (link) place(link);
        }
      }
    });
    roles.observe(root,{subtree:true,attributes:true,attributeFilter:['role'],attributeOldValue:true});
    const changes = new MutationObserver(records => {
      if (!live()) return;
      if (records.some(change => change.removedNodes.length)) prune();
      // A recycled slot can receive a new original URL without reloading its thumbnail.
      const changedMedia = new Set();
      for (const change of records) {
        const el = change.target.nodeType === Node.ELEMENT_NODE ? change.target : change.target.parentElement;
        if (change.attributeName === 'style' || change.attributeName === 'class') {
          if (change.attributeName === 'class' && location.origin === 'https://www.xiaohongshu.com' && el.matches('.note-slider .swiper-slide')) {
            for (const img of el.querySelectorAll('img')) changedMedia.add(img);
          }
          if (overlays.has(el) && el.matches(fileElements)) changedMedia.add(el);
          continue;
        }
        if (change.type === 'attributes' && el) {
          if (isMedia(el) || el.matches(fileElements)) changedMedia.add(el);
          if (el.localName === 'a') for (const nested of el.querySelectorAll(mediaElements)) changedMedia.add(nested);
          if (el.localName === 'source') {
            const media = el.parentElement?.matches('picture') ? el.parentElement.querySelector('img') : el.parentElement;
            if (isMedia(media)) changedMedia.add(media);
          }
        }
        const owner = el?.closest('a,audio,object');
        if (owner) changedMedia.add(owner);
        if (overlays.has(change.previousSibling) && change.previousSibling.matches(fileElements)) changedMedia.add(change.previousSibling);
        for (const node of change.addedNodes) if (node.nodeType === Node.ELEMENT_NODE) discover(node);
      }
      for (const el of changedMedia) place(el);
    });
    changes.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,
      attributeFilter:['href','download','src','srcset','sizes','media','poster','data-original','data-fullres-src','data-original-src','data-orig-file','data-large-file','data-zoom-image','data-actualsrc','data-src','data-srcset',
        'type','data','title','aria-label','controls','hidden','style','class']});
    scope.addEventListener('abort',() => { roles.disconnect(); changes.disconnect(); },{once:true});
    discover(root);
  }

  function begin() {
    session = new AbortController();
    scope = AbortSignal.any([lifetime.signal, session.signal]);
    observe(document);
    if (location.origin === 'https://www.xiaohongshu.com') {
      // The gallery or playing MediaStream can be mounted before its note URL is committed.
      navigation.addEventListener('currententrychange', () => requestAnimationFrame(() => {
        for (const media of document.querySelectorAll('.xgplayer video,.note-slider img')) place(media);
      }),{signal:scope});
    }
    if (!anchored) {
      let scheduled = false;
      const reposition = () => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => { scheduled = false; for (const media of overlays.keys()) place(media); });
      };
      document.addEventListener('scroll',reposition,{capture:true,passive:true,signal:scope});
      window.addEventListener('resize',reposition,{signal:scope});
    }
    const listen = {capture:true,passive:true,signal:scope};
    document.addEventListener('pointermove',event => { pointer = {x:event.clientX, y:event.clientY}; schedule(); },listen);
    // A tap has no hover, so it shows the buttons of the media under the finger for a few seconds.
    document.addEventListener('pointerdown',event => {
      pointer = {x:event.clientX, y:event.clientY};
      if (event.pointerType !== 'touch') return schedule();
      for (const record of overlays.values()) {
        if (!record.host.hidden && inside(record.visual.getBoundingClientRect(), pointer)) { record.pinUntil = Date.now() + 3000; reveal(record); }
      }
    },listen);
    document.addEventListener('scroll',schedule,listen);
    document.documentElement.addEventListener('pointerleave',() => { pointer = null; schedule(); },{passive:true,signal:scope});
    document.addEventListener('focusin',event => focusTarget(event,true),{capture:true,signal:scope});
    document.addEventListener('focusout',event => focusTarget(event,false),{capture:true,signal:scope});
  }

  function end() {
    session.abort();
    session = null;
    scope = lifetime.signal;
    roots = new WeakSet();
    detach();
  }

  function apply(raw) {
    if (!live()) return;
    const settings = sites.normalize(raw);
    const languageChanged = language !== settings.uiLanguage;
    language = settings.uiLanguage;
    display = settings.inlineDisplay;
    const on = sites.inlineEnabled(settings, location.href);
    if (on && !session) begin();
    else if (!on && session) end();
    for (const record of overlays.values()) {
      if (languageChanged) { paintLabels(record); place(record.media); describe(record); }
      reveal(record);
    }
  }

  // An invalidated world may still receive DOM events. Only that world may discard its own observers.
  document.dispatchEvent(new Event('shizhen-inline-reconnect'));
  document.addEventListener('shizhen-inline-reconnect',live,{signal:lifetime.signal});
  const storage = chrome.storage?.local;
  if (storage) storage.get(sites.storageKey).then(values => apply(values[sites.storageKey]), () => apply(undefined));
  else apply(undefined);
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, sites.storageKey)) apply(changes[sites.storageKey].newValue);
  });
})();
