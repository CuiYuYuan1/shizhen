// Read the selected file in full and bound memory even when its server omits Content-Length.
export async function readBlob(url, {fetchMedia, signal, onProgress = () => {}}, name, limitMiB) {
  signal?.throwIfAborted();
  const response = await fetchMedia(url, {credentials:'omit', signal});
  if (!response.ok || !response.body) throw new Error(name + '请求失败（HTTP ' + response.status + '）。');
  const reader = response.body.getReader();
  const total = Number(response.headers.get('content-length'));
  const limit = limitMiB * 1024 ** 2;
  const sizeError = name + '超过 ' + limitMiB + ' MiB，无法在浏览器内安全保存。';
  const parts = [];
  let received = 0;
  try {
    let rangeSize = 0;
    if (response.status === 206) {
      const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
      if (!range || Number(range[1]) + 1 !== Number(range[2])) throw new Error('服务器仅返回了部分文件。');
      rangeSize = Number(range[2]);
    }
    if (total > limit || rangeSize > limit) throw new Error(sizeError);
    while (true) {
      signal?.throwIfAborted();
      const {value, done} = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) throw new Error(sizeError);
      parts.push(value);
      if (total > 0) onProgress(Math.min(0.8, 0.8 * received / total));
    }
    if (!received) throw new Error(name + '为空，无法保存。');
    if (rangeSize && !response.headers.get('content-encoding') && received !== rangeSize) throw new Error('服务器返回的文件不完整。');
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  return new Blob(parts);
}
