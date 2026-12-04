export async function until(check, description) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve,100));
  }
  throw Error('Timed out: ' + description);
}
// A toolbar action popup is a DevTools page target but not a browser tab exposed by Playwright.
export function evalPopup(cdp, sessionId, expression) {
  return new Promise((resolve, reject) => {
    function remove() { clearTimeout(timer); cdp.off('Target.receivedMessageFromTarget', onResult); }
    function onResult(msg) {
      if (msg.sessionId !== sessionId) return;
      const data = JSON.parse(msg.message);
      if (data.id !== 1) return;
      remove();
      if (data.error || data.result.exceptionDetails) reject(Error(JSON.stringify(data.error || data.result.exceptionDetails)));
      else resolve(data.result.result.value);
    }
    const timer = setTimeout(() => { remove(); reject(Error('Popup did not respond')); }, 6000);
    cdp.on('Target.receivedMessageFromTarget', onResult);
    cdp.send('Target.sendMessageToTarget', {sessionId, message: JSON.stringify({
      id:1, method:'Runtime.evaluate', params:{expression,returnByValue:true,userGesture:true}
    })}).catch(error => { remove(); reject(error); });
  });
}

// By default overlay buttons appear only on supported sites, and only on hover. Tests that drive
// generic pages and click buttons directly opt into the always-visible, every-site behavior.
export async function showButtonsEverywhere(context, id, settings = {}) {
  const worker = await until(() => context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://' + id + '/')), 'service worker');
  await worker.evaluate(value => chrome.storage.local.set({shizhenSettings:value}), {inlineScope:'all', inlineDisplay:'always', ...settings});
  return worker;
}
