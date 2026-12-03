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
