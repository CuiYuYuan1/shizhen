// Chrome keeps only the first 250 resource timing entries of a document. Players request their
// media much later on busy pages, so this content script records the media hosts the readers need.
(() => {
  if (globalThis.shizhenLinks?.storeExcluded?.(location.href) || globalThis.shizhenResourceLog?.version === 1) return;
  const media = /(^|\.)(?:bilivideo\.(?:com|cn|net)|video\.twimg\.com)$/i;
  const limit = 2000;
  const recorded = new Map();
  function add(entry) {
    const name = entry?.name;
    if (typeof name !== 'string' || name.length > 16384 || recorded.has(name)) return;
    let host;
    try { host = new URL(name).hostname; } catch { return; }
    if (!media.test(host)) return;
    recorded.set(name, entry.startTime);
    if (recorded.size > limit) recorded.delete(recorded.keys().next().value);
  }
  try {
    // An observer receives every entry, including those the full timeline buffer drops.
    new PerformanceObserver(list => { for (const entry of list.getEntries()) add(entry); })
      .observe({type:'resource', buffered:true});
  } catch { /* The page timeline remains available as the only source. */ }
  function entries() {
    const merged = new Map();
    for (const entry of performance.getEntriesByType('resource')) merged.set(entry.name, entry.startTime);
    for (const [name, startTime] of recorded) if (!merged.has(name)) merged.set(name, startTime);
    return [...merged].sort((a, b) => a[1] - b[1]).map(([name]) => name);
  }
  globalThis.shizhenResourceLog = Object.freeze({
    version:1,
    names:entries,
    has:name => recorded.has(name) || performance.getEntriesByName(name, 'resource').length > 0
  });
})();
