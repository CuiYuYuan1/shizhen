(() => {
  if (globalThis.shizhenInlineInstalled) return;
  globalThis.shizhenInlineInstalled = true;

  const overlays = new Map();
  const adjacentAnchors = new WeakMap();
  const jobs = new Map();
  const roots = new WeakSet();
  const anchored = CSS.supports('top', 'anchor(top)');
  let nextAnchor = 0;
  const shadowPlayers = 'shreddit-player,reddit-video-player,media-player,media-provider';
  const fileElements = 'a,audio,object,embed,iframe';
  const mediaElements = 'video,img,a[href],audio,object[data],embed[src],iframe[src]';
  const actionLabels = {image:'下载这张图片', video:'下载这个视频', audio:'下载这个音频', document:'下载这个文档'};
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
    button[hidden] { display: none; }
    button { display: flex; align-items: center; gap: 5px; min-height: 32px; padding: 4px 10px;
      border: 1px solid #ffffff70; border-radius: 18px; background: #171b21ed; color: white;
      font: 600 12px/1.3 -apple-system, BlinkMacSystemFont, sans-serif; white-space: nowrap;
      cursor: pointer; pointer-events: auto; box-shadow: 0 1px 5px #0005; }
    button:hover { background: #303640; }
    button:focus-visible { outline: 2px solid white; outline-offset: 2px; }
    button[aria-disabled="true"] { cursor: default; }
    svg { width: 16px; height: 16px; flex: none; }
    [role=status] { display: block; position: absolute; right: 0; top: calc(100% + 4px);
      width: max-content; max-width: min(210px, 70vw); padding: 5px 8px; border-radius: 5px;
      background: #171b21f5; color: white; font: 12px/1.45 -apple-system, BlinkMacSystemFont, sans-serif;
      overflow-wrap: anywhere; }
    [role=status]:empty { display: none; }
  `);

  function state(record, label, detail = '') {
    record.label.textContent = label === record.actionLabel ? '下载' : label;
    record.button.setAttribute('aria-label', label);
    record.button.setAttribute('aria-disabled', String(label === '保存中…' || label === '已保存'));
    record.button.title = label === '显示文件' ? '在文件夹中显示已保存的文件' : (detail || label);
    record.again.hidden = !['显示文件','已保存'].includes(label);
    record.path.setAttribute('d', label === '显示文件' ? 'M3 6h6l2 3h10v11H3z' : 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4');
    record.detail.textContent = detail;
  }

  function reset(record) {
    jobs.delete(record.job);
    record.job = null;
    record.target = null;
    record.permissionOrigin = null;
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
          now.src !== before.src || now.poster !== before.poster || now.postURL !== before.postURL ||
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
    jobs.delete(record.job);
    record.job = null;
    if (result?.ok) {
      record.revealToken = result.revealToken || null;
      const feedback = result.historyError ? '已保存，可在 Chrome 下载记录中查看。' :
        (result.existing ? '已经保存过这个文件。' : '已保存');
      state(record, record.revealToken ? '显示文件' : '已保存', feedback);
      record.timer = setTimeout(() => { record.detail.textContent = ''; }, result.historyError ? 5000 : 2400);
    } else if (result?.permissionOrigin && ['audio','document'].includes(record.target.kind) &&
        new URL(record.target.src).origin === result.permissionOrigin) {
      record.permissionOrigin = result.permissionOrigin;
      state(record, '授权并重试', '点击允许拾帧读取 ' + new URL(record.target.src).host + ' 上的文件。');
    } else {
      state(record, '重试下载', String(result?.error || '下载未完成，请重试。'));
    }
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'inline-result') return;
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

  function mount(media, kind, adjacent) {
    const host = document.createElement('span');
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
    const detail = document.createElement('span');
    detail.setAttribute('role','status');
    const controls = document.createElement('span');
    controls.className = 'controls';
    const again = document.createElement('button');
    again.type = 'button';
    again.textContent = '再存';
    again.title = '再存一份';
    again.setAttribute('aria-label', '再存一份');
    button.append(icon,label);
    controls.append(button,again);
    root.append(controls,detail);
    const actionLabel = actionLabels[kind];
    const record = {media, host, button, again, path, label, detail, actionLabel};
    overlays.set(media, record);
    reset(record);

    for (const type of ['pointerdown','pointerup','mousedown','mouseup','dblclick','keydown','keyup']) {
      controls.addEventListener(type, event => event.stopPropagation());
    }
    controls.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      const clicked = event.target.closest('button');
      if (!event.isTrusted || !clicked || clicked.hidden || clicked.getAttribute('aria-disabled') === 'true' || record.job) return;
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
            record.detail.textContent = result?.ok ? '' : (result?.error || '无法定位文件，可点「再存」。');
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
        const reply = await chrome.runtime.sendMessage({type:'inline-download', requestId:id, target, grantOrigin, force});
        if (!(reply?.ok && reply.accepted)) finish(jobs.get(id), reply);
      } catch (error) {
        const updated = !globalThis.chrome?.runtime?.id || /extension context invalidated/i.test(error.message);
        const message = updated ? '拾帧已更新，请刷新当前网页以使用新版。' : (error.message || '请再试一次。');
        if (id) finish(jobs.get(id), {ok:false, error:message});
        else if (record.revealToken) record.detail.textContent = message;
        else state(record, '重试下载', message);
      }
    });

    if (anchored && !adjacent) {
      record.anchor = '--shizhen-media-' + ++nextAnchor;
      const existing = getComputedStyle(media).anchorName;
      record.oldAnchor = media.style.getPropertyValue('anchor-name');
      record.oldPriority = media.style.getPropertyPriority('anchor-name');
      record.assignedAnchor = (existing && existing !== 'none' ? existing + ', ' : '') + record.anchor;
      media.style.setProperty('anchor-name', record.assignedAnchor, 'important');
      host.style.cssText = 'position-anchor:' + record.anchor + ' !important; top:calc(anchor(top) + 6px) !important; right:calc(anchor(right) + 6px) !important;';
    }
    resize.observe(media);
    return record;
  }

  function place(media) {
    let record = overlays.get(media);
    if (!media.isConnected || !media.parentNode) return;
    const isImage = media instanceof HTMLImageElement;
    const isVideo = media instanceof HTMLVideoElement;
    const adjacent = !isImage && !isVideo;
    const target = !isVideo && globalThis.shizhenInlineTarget(media);
    const nested = adjacent && target && media.parentElement?.closest('audio,object,a[href]');
    // Embedded player fallback links and duplicate links around a player share a single action.
    const covered = nested && globalThis.shizhenInlineTarget(nested)?.src === target.src;
    if (isVideo ? media.error || media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || media.mediaKeys || media.srcObject :
        !target || covered) {
      if (record) {
        record.host.hidden = true;
        if (adjacent && record.target) reset(record);
      }
      return;
    }
    const kind = isVideo ? 'video' : target.kind;
    if (!record) {
      record = mount(media, kind, adjacent);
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
          break;
        }
      }
    } else if (record.actionLabel !== actionLabels[kind]) {
      record.actionLabel = actionLabels[kind];
      reset(record);
    }
    if (record.target && (!isVideo || media.currentSrc !== record.target.src || location.href !== record.target.pageURL) && !stillOnMedia(record, target)) {
      reset(record);
    }
    if (adjacent) {
      const anchor = media.closest('a[href],button') || media;
      adjacentAnchors.set(record.host, anchor);
      // Several different files can share one clickable card. Keep their buttons together in DOM order.
      let next = anchor.nextSibling;
      while (next && next !== record.host && adjacentAnchors.get(next) === anchor) next = next.nextSibling;
      if (next !== record.host) anchor.parentNode.insertBefore(record.host, next);
      const box = media.getBoundingClientRect();
      record.host.hidden = !box.width || !box.height || !media.checkVisibility({visibilityProperty:true, opacityProperty:true});
      return;
    }
    const container = isImage
      ? ((globalThis.shizhenInlineImageLink(media) || media.closest('button,[role="link"],picture'))?.parentElement || media.parentNode)
      : (media.closest('[data-testid="videoComponent"],[data-testid="videoPlayer"],.bpx-player-container,.bilibili-player,figure,article') || media.parentNode);
    if (record.host.parentNode !== container) container.append(record.host);
    record.host.hidden = media.clientWidth < (isImage ? 72 : 50) || media.clientHeight < (isImage ? 56 : 40);
    if (anchored || record.host.hidden) return;
    const box = media.getBoundingClientRect();
    const parent = record.host.offsetParent;
    const base = parent?.getBoundingClientRect();
    const bodyOrigin = parent === document.body && getComputedStyle(parent).position === 'static';
    const x = bodyOrigin ? scrollX : (parent?.scrollLeft || 0) - (base?.left || 0) - (parent?.clientLeft || 0);
    const y = bodyOrigin ? scrollY : (parent?.scrollTop || 0) - (base?.top || 0) - (parent?.clientTop || 0);
    record.host.style.cssText = 'transform:translateX(-100%) !important;left:' + (box.right + x - 6) + 'px !important;top:' + (box.top + y + 6) + 'px !important;';
  }

  const resize = new ResizeObserver(entries => { for (const {target} of entries) place(target); });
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
      resize.unobserve(media);
      record.host.remove();
      if (record.anchor && media.style.getPropertyValue('anchor-name') === record.assignedAnchor) {
        media.style.setProperty('anchor-name', record.oldAnchor, record.oldPriority);
      }
      overlays.delete(media);
    }
  }

  const isMedia = node => node instanceof Element && node.matches(mediaElements);

  function discover(node) {
    if (isMedia(node)) place(node);
    if (node.shadowRoot && node.matches(shadowPlayers)) observe(node.shadowRoot);
    for (const element of node.querySelectorAll(mediaElements + ',' + shadowPlayers)) {
      if (isMedia(element)) place(element);
      else if (element.shadowRoot) observe(element.shadowRoot);
    }
  }

  function observe(root) {
    if (roots.has(root)) return;
    roots.add(root);
    for (const type of ['load','loadeddata','canplay','loadstart','emptied','error','encrypted']) {
      root.addEventListener(type, event => {
        if (isMedia(event.target)) place(event.target);
      }, true);
    }
    root.addEventListener('pointerover', event => {
      for (const node of event.composedPath()) {
        if (node instanceof ShadowRoot && !roots.has(node)) observe(node);
      }
    }, {passive:true, capture:true});
    new MutationObserver(records => {
      if (records.some(change => change.removedNodes.length)) prune();
      const changedFiles = new Set();
      for (const change of records) {
        const el = change.target.nodeType === Node.ELEMENT_NODE ? change.target : change.target.parentElement;
        if (change.attributeName === 'style' || change.attributeName === 'class') {
          if (overlays.has(el) && el.matches(fileElements)) changedFiles.add(el);
          continue;
        }
        if (change.type === 'attributes' && el?.matches(fileElements)) {
          changedFiles.add(el);
          if (el.localName === 'a') for (const nested of el.querySelectorAll('audio,object,embed,iframe')) changedFiles.add(nested);
        }
        const owner = el?.closest('a,audio,object');
        if (owner) changedFiles.add(owner);
        if (overlays.has(change.previousSibling) && change.previousSibling.matches(fileElements)) changedFiles.add(change.previousSibling);
        for (const node of change.addedNodes) if (node.nodeType === Node.ELEMENT_NODE) discover(node);
      }
      for (const el of changedFiles) place(el);
    }).observe(root, {subtree:true,childList:true,characterData:true,attributes:true,
      attributeFilter:['href','download','src','type','data','title','aria-label','controls','hidden','style','class']});
    discover(root);
  }

  observe(document);
  if (!anchored) {
    let scheduled = false;
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => { scheduled = false; for (const media of overlays.keys()) place(media); });
    }
    document.addEventListener('scroll',schedule,{capture:true,passive:true});
    window.addEventListener('resize',schedule);
  }
})();
