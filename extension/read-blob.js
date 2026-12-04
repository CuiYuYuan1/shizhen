import {DISK_LIMIT, SPILL_AT, sizeText, tempAvailable} from './temp-store.js';

const MIB = 1024 ** 2;

// Read the selected file in full and bound memory even when its server omits Content-Length.
// With a temp scope and OPFS, a file larger than spillAt continues into a temporary file and may
// reach diskLimit. Otherwise it stays in memory under limitMiB.
export async function readBlob(url, {fetchMedia, signal, onProgress = () => {}, maxMiB = Infinity, scope,
  spillAt = SPILL_AT, diskLimit = DISK_LIMIT}, name, limitMiB) {
  signal?.throwIfAborted();
  const spill = Boolean(scope) && await tempAvailable();
  const limit = Math.min(spill ? diskLimit : limitMiB * MIB, maxMiB * MIB);
  const response = await fetchMedia(url, {credentials:'omit', signal});
  if (!response.ok || !response.body) throw new Error(name + '请求失败（HTTP ' + response.status + '）。');
  const reader = response.body.getReader();
  const total = Number(response.headers.get('content-length'));
  const sizeError = name + '超过 ' + sizeText(limit) + '，无法在浏览器内安全保存。';
  let parts = [], received = 0, temp, file;
  try {
    let rangeSize = 0;
    if (response.status === 206) {
      const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
      if (!range || Number(range[1]) + 1 !== Number(range[2])) throw new Error('服务器仅返回了部分文件。');
      rangeSize = Number(range[2]);
    }
    if (total > limit || rangeSize > limit) throw new Error(sizeError);
    const expected = Math.max(total || 0, rangeSize);
    while (true) {
      signal?.throwIfAborted();
      const {value, done} = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) throw new Error(sizeError);
      if (spill && !temp && Math.max(expected, received) > spillAt) {
        temp = await scope.create(Math.max(expected, received));
        for (const part of parts) await temp.write(part);
        parts = [];
      }
      if (temp) await temp.write(value);
      else parts.push(value);
      if (total > 0) onProgress(Math.min(0.8, 0.8 * received / total));
    }
    if (!received) throw new Error(name + '为空，无法保存。');
    if (rangeSize && !response.headers.get('content-encoding') && received !== rangeSize) throw new Error('服务器返回的文件不完整。');
    if (temp) file = await temp.close();
    signal?.throwIfAborted();
  } catch (error) {
    await reader.cancel().catch(() => {});
    await temp?.remove();
    throw error;
  } finally {
    reader.releaseLock();
  }
  const type = response.headers.get('content-type') || '';
  return file ? new File([file], file.name, {type}) : new Blob(parts, {type});
}
