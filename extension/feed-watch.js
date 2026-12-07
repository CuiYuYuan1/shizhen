// Installed only in the feed document that an open toolbar is displaying.
function installFeedListener() {
  const runtime = chrome.runtime;
  if (globalThis.shizhenFeedRuntime === runtime) return;
  globalThis.shizhenFeedRuntime = runtime;
  runtime.onConnect.addListener(port => {
    if (port.name !== 'toolbar-feed' || port.sender.id !== runtime.id ||
        port.sender.url?.split(/[?#]/)[0] !== runtime.getURL('popup.html')) return;
    const scope = new AbortController();
    const events = {capture:true,passive:true,signal:scope.signal};
    let timer;
    const changed = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; port.postMessage('changed'); },200);
    };
    const media = 'article,a[href],img,source,video,meta[itemprop="url"]';
    const xFeed = /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.hostname);
    const watch = new MutationObserver(records => {
      for (const record of records) {
        const target = record.target;
        if (target.closest?.('aside,footer,[role="complementary"]')) continue;
        if (target.closest?.('nav,[role="navigation"]') &&
            !(xFeed && target.closest('article[data-testid="tweet"] :is(nav,[role="navigation"]) [data-testid="ScrollSnap-List"]'))) continue;
        if ((record.type === 'attributes' && record.target.matches(media)) ||
            [...record.addedNodes,...record.removedNodes].some(node => node.nodeType === 1 &&
              (node.matches(media) || node.querySelector(media)))) {
          changed();
          break;
        }
      }
    });
    watch.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:[
      'href','src','srcset','poster','content','data-src','data-srcset','data-original','data-fullres-src','data-original-src','data-orig-file','data-large-file','data-zoom-image','data-actualsrc'
    ]});
    document.addEventListener('scrollend',changed,events);
    document.addEventListener('load',e => { if (e.target.localName === 'img') changed(); },events);
    document.addEventListener('loadeddata',changed,events);
    window.addEventListener('resize',changed,events);
    port.onDisconnect.addListener(() => { watch.disconnect(); clearTimeout(timer); scope.abort(); });
    changed(); // Changes during the initial asynchronous scan need one final comparison.
  });
}

export async function followFeed(page,changed) {
  await chrome.scripting.executeScript({target:{tabId:page.tabId,documentIds:[page.documentId]},func:installFeedListener});
  const port = chrome.tabs.connect(page.tabId,{name:'toolbar-feed',documentId:page.documentId});
  port.onMessage.addListener(changed);
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; });
  return port;
}
