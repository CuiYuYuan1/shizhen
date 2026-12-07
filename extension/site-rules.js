// Shared by content scripts and extension modules, which Chrome loads as classic scripts and ES modules.
// It decides where on-page buttons appear and normalizes the user's settings.
(() => {
  const builtin = [
    /(^|\.)(?:x|twitter)\.com$/, /^bsky\.app$/, /(^|\.)reddit\.com$/, /(^|\.)douyin\.com$/, /(^|\.)xiaohongshu\.com$/,
    /(^|\.)bilibili\.com$/, /(^|\.)zhihu\.com$/, /^(?:c\.)?tieba\.baidu\.com$/, /^haokan\.baidu\.com$/, /^baike\.baidu\.com$/,
    /^www\.baidu\.com$/, /(^|\.)youtube\.com$/, /(^|\.)pornhub\.com$/,
    /(^|\.)(?:51cg\d*|chigua\w*|cg\d+|heiliao\w*|zztt\d*|hlbdy\w*)\.[a-z]{2,10}$/i
  ];
  const historyLimits = [40, 100, 200, 500];
  const defaults = Object.freeze({
    uiLanguage:'zh-CN', inlineDisplay:'hover', inlineScope:'builtin', inlineSites:Object.freeze({}),
    imageFormat:'original', fileSubfolder:false, fileDate:false, historyLimit:200,
    spiderEffect:true
  });
  const storageKey = 'shizhenSettings';

  function siteKey(value) {
    try {
      if (globalThis.shizhenLinks?.storeExcluded?.(value)) return '';
      const url = new URL(value);
      return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url.origin : '';
    } catch { return ''; }
  }

  function normalize(raw) {
    const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const sites = {};
    if (value.inlineSites && typeof value.inlineSites === 'object') {
      for (const [origin, on] of Object.entries(value.inlineSites).slice(0, 500)) {
        if (siteKey(origin) === origin && typeof on === 'boolean') sites[origin] = on;
      }
    }
    return {
      uiLanguage:value.uiLanguage === 'en' ? 'en' : 'zh-CN',
      inlineDisplay:value.inlineDisplay === 'always' ? 'always' : 'hover',
      inlineScope:value.inlineScope === 'all' ? 'all' : 'builtin',
      inlineSites:sites,
      imageFormat:value.imageFormat === 'png' ? 'png' : 'original',
      fileSubfolder:value.fileSubfolder === true,
      fileDate:value.fileDate === true,
      historyLimit:historyLimits.includes(value.historyLimit) ? value.historyLimit : defaults.historyLimit,
      spiderEffect:value.spiderEffect !== false
    };
  }

  function builtinSite(value) {
    let host;
    try { host = new URL(value).hostname.toLowerCase(); } catch { return false; }
    return builtin.some(rule => rule.test(host));
  }

  // A site the user switched on or off keeps that choice; others follow the chosen scope.
  function inlineEnabled(settings, value) {
    const key = siteKey(value);
    if (!key) return false;
    const current = normalize(settings);
    if (Object.hasOwn(current.inlineSites, key)) return current.inlineSites[key];
    return current.inlineScope === 'all' || builtinSite(value);
  }

  globalThis.shizhenSites = Object.freeze({defaults, historyLimits, storageKey, siteKey, normalize, builtinSite, inlineEnabled});
})();
