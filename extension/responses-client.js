export function createJSONRequester(baseURL, provider, hints) {
  return async function request(endpoint, key, body, signal, onText) {
    const secret = typeof key === 'string' && key.trim();
    if (!secret || /[^\x21-\x7e]/.test(secret)) throw new Error('请输入有效的 ' + provider + ' API Key。');
    const timeout = AbortSignal.timeout(body === undefined ? 20000 : 180000);
    const active = signal ? AbortSignal.any([signal,timeout]) : timeout;
    active.throwIfAborted();
    const headers = {Authorization:'Bearer ' + secret};
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      if (onText) headers.Accept = 'text/event-stream, application/json';
      body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(baseURL + endpoint, {method:body === undefined ? 'GET' : 'POST', headers, body,
        credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', cache:'no-store', signal:active});
    } catch {
      signal?.throwIfAborted();
      if (timeout.aborted) throw new Error(provider + ' 请求超时，请重试。');
      throw new Error('无法连接 ' + provider + ' 官方接口，请检查网络和网站访问权限。');
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const error = new Error(`${provider} 返回 ${response.status}。${hints[response.status] || '请稍后重试。'}`);
      error.status = response.status;
      throw error;
    }
    if (onText && response.body) {
      return readStreamOrJSON(response, provider, signal, timeout, onText);
    }
    try { return await response.json(); }
    catch {
      signal?.throwIfAborted();
      if (timeout.aborted) throw new Error(provider + ' 请求超时，请重试。');
      throw new Error(provider + ' 返回的数据无法读取，请重试。');
    }
  };
}

async function readStreamOrJSON(response, provider, signal, timeout, onText) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const fields = ['data:', 'event:', ':', 'id:', 'retry:'];
  let format = '', pending = '', text = '', lastCR = false, size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      signal?.throwIfAborted();
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) throw new Error(provider + ' 回复过长。');
      let chunk = decoder.decode(value, {stream:true});
      if (!chunk) continue;
      if (lastCR && chunk.startsWith('\n')) chunk = chunk.slice(1);
      lastCR = chunk.endsWith('\r');
      pending += chunk.replace(/\r\n?/g, '\n');
      if (!format) {
        pending = pending.trimStart();
        if (!pending) continue;
        if (pending.startsWith('{')) format = 'json';
        else if (fields.some(f => pending.startsWith(f))) format = 'sse';
        else if (fields.some(f => f.startsWith(pending))) continue;
        else throw new Error(provider + ' 返回的数据无法读取，请重试。');
      }
      if (format === 'json') continue;
      let boundary;
      while ((boundary = pending.indexOf('\n\n')) !== -1) {
        const frame = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        if (!data || data === '[DONE]') continue;
        let event;
        try { event = JSON.parse(data); } catch { throw new Error(provider + ' 返回的数据无法读取，请重试。'); }
        if (event?.type === 'error' || event?.type === 'response.failed') {
          throw new Error(provider + ' 未完成请求，请稍后重试。');
        }
        if (event?.type === 'response.incomplete') {
          throw new Error('模型输出未完成，请重试或缩短素材。');
        }
        if (typeof event?.type === 'string' && event.type.startsWith('response.refusal.')) {
          throw new Error('模型没有为此素材生成内容，可更换素材再试。');
        }
        if (event?.type === 'response.output_text.delta' && typeof event.delta === 'string') {
          text += event.delta;
          if (text.length > 32000) throw new Error('模型没有返回可用的文本结果。');
          onText(text);
        }
        if (event?.type === 'response.completed') {
          const resp = event.response || {};
          if (Array.isArray(resp.output) && resp.output.length) return resp;
          return {status:'completed', output:[{type:'message', content:[{type:'output_text', text}]}]};
        }
      }
    }
  } catch (err) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new Error(provider + ' 请求超时，请重试。');
    throw err;
  } finally {
    reader.releaseLock();
  }
  if (format === 'json') {
    try { return JSON.parse(pending + decoder.decode()); }
    catch { throw new Error(provider + ' 返回的数据无法读取，请重试。'); }
  }
  throw new Error('模型输出未完成，请重试或缩短素材。');
}

export const videoBatchHint = '每批视频分镜图需为 1～4 张 JPEG 或 PNG，合计最多 12 MiB。';
export function supportsVideoBatch(files) {
  if (!Array.isArray(files) || !files.length || files.length > 4) return false;
  let total = 0;
  for (const file of files) {
    if (!['image/jpeg','image/png'].includes(file?.type) || !Number.isSafeInteger(file.size) || file.size < 1) return false;
    total += file.size;
  }
  return total <= 12 * 1024 ** 2;
}

export function readDataURL(file, signal) {
  return new Promise((resolve,reject) => {
    signal?.throwIfAborted();
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal?.addEventListener('abort',abort,{once:true});
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(signal.reason);
    reader.onloadend = () => signal?.removeEventListener('abort',abort);
    reader.readAsDataURL(file);
  });
}

export function completedOutputText(result) {
  if (result?.status !== 'completed') throw new Error('模型输出未完成，请重试或缩短素材。');
  const parts = (Array.isArray(result.output) ? result.output : []).filter(item => item?.type === 'message')
    .flatMap(item => Array.isArray(item.content) ? item.content : []);
  if (parts.some(part => part?.type === 'refusal')) throw new Error('模型没有为此素材生成内容，可更换素材再试。');
  const text = parts.filter(part => part?.type === 'output_text' && typeof part.text === 'string').map(part => part.text).join('\n').trim();
  if (!text || text.length > 32000) throw new Error('模型没有返回可用的文本结果。');
  return text;
}
