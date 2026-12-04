// GitHub's HTML file view and README /raw/ links identify the same public repository file.
export function githubFileURL(url) {
  if (url.origin !== 'https://github.com' || url.username || url.password) return url;
  for (const [key,value] of url.searchParams) {
    if (key !== 'raw' || !['1','true'].includes(value)) return url;
  }
  const path = /^\/([\w.-]+)\/([\w.-]+)\/(?:raw|blob)\/(.+\/.+)$/.exec(url.pathname);
  if (!path) return url;
  const output = new URL('https://raw.githubusercontent.com/');
  output.pathname = '/' + path[1] + '/' + path[2] + '/' + path[3];
  return output;
}

// A browser hides Location on a manual redirect. A separate same-origin extension document
// allows Chrome to enforce this one connect-src origin *before* each subsequent request.
export async function followWithinOrigin(url,init) {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  document.body.append(frame);
  const remove = () => { init.signal?.removeEventListener('abort',remove); frame.remove(); };
  let blocked = false;
  try {
    init.signal?.throwIfAborted();
    const doc = frame.contentDocument;
    doc.addEventListener('securitypolicyviolation',event=>{
      if (event.effectiveDirective === 'connect-src') blocked = true;
    });
    const policy = doc.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = 'connect-src ' + url.origin;
    doc.head.append(policy);
    init.signal?.addEventListener('abort',remove,{once:true});
    const res = await frame.contentWindow.fetch(url.href,{...init,redirect:'follow'});
    if (new URL(res.url).origin !== url.origin) throw new Error('媒体重定向超出所选站点。');
    if (!res.ok || !res.body) { remove(); return res; }

    // Detaching the frame before the caller finishes reading would truncate a large media file.
    const reader = res.body.getReader();
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          const {done,value} = await reader.read();
          if (done) { controller.close(); remove(); }
          else controller.enqueue(value);
        } catch (error) { controller.error(error); remove(); }
      },
      async cancel(reason) { try { await reader.cancel(reason); } finally { remove(); } }
    });
    const result = new Response(stream,{status:res.status,statusText:res.statusText,headers:res.headers});
    // HLS relative segments must resolve against the final playlist location.
    Object.defineProperties(result,{url:{value:res.url},redirected:{value:res.redirected},type:{value:res.type}});
    return result;
  } catch (error) {
    // Chrome queues the policy event separately from the rejected fetch promise.
    if (error?.name === 'TypeError') await new Promise(resolve=>setTimeout(resolve,0));
    remove();
    init.signal?.throwIfAborted();
    if (blocked) throw new Error('媒体重定向超出所选站点，请选择最终资源链接。');
    throw error;
  }
}
