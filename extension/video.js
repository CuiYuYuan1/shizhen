import {
  ALL_FORMATS, BlobSource, Conversion, CustomPathedSource, EncodedPacketSink, HLS, Input, MP4, Mp4OutputFormat,
  Output, StreamTarget, desc, prefer,
} from './vendor/mediabunny.min.mjs';
import { DISK_LIMIT, SPILL_AT, sizeText, tempAvailable } from './temp-store.js';

globalThis[Symbol.for('mediabunny:workerUrl')] = new URL('./vendor/mediabunny.worker.js', import.meta.url).href;

const MIB = 1024 * 1024;
// Without a temp scope the inputs and the output are held in memory.
const LIMIT = 256 * MIB;
const sizeError = limit => new Error('视频过大：本地转换支持总输入和输出各 ' + sizeText(limit) + ' 以内。');
const ENCRYPTED_ERROR = '此媒体使用加密或 DRM，不支持导出。';

async function isStandaloneFragment(blob) {
  let offset = 0;
  let hasFragment = false;
  let hasMedia = false;
  // Walk box headers only; an mdat payload may contain text that looks like a moov header.
  for (let boxes = 0; offset + 8 <= blob.size && boxes < 2048; boxes++) {
    const header = new DataView(await blob.slice(offset, offset + 16).arrayBuffer());
    const type = String.fromCharCode(...new Uint8Array(header.buffer, 4, 4));
    if (type === 'moov') return false;
    if (type === 'moof') hasFragment = true;
    if (type === 'mdat') hasMedia = true;
    const size32 = header.getUint32(0);
    if (size32 === 1 && header.byteLength < 16) return false;
    const size = size32 === 1 ? Number(header.getBigUint64(8)) : size32 || blob.size - offset;
    if (size < (size32 === 1 ? 16 : 8) || size > blob.size - offset) return false;
    offset += size;
  }
  return offset === blob.size && hasFragment && hasMedia;
}

// With a scope, the inputs share a memory budget of spillAt bytes. A resource that does not fit
// streams into its own temp file, because a snapshot of a file that keeps growing cannot be read.
function inputLoader(fetchMedia, signal, reportBytes, { limit, scope, spillAt }) {
  const resources = new Map();
  const temps = new Set();
  let totalBytes = 0;
  let memoryBytes = 0;

  async function load(url) {
    signal.throwIfAborted();
    const response = await fetchMedia(url, { credentials: 'omit', signal });
    if (!response.ok || !response.body) throw new Error(`无法读取视频资源（HTTP ${response.status}）。`);
    const reader = response.body.getReader();
    let chunks = [];
    let buffered = 0;
    let temp;
    let blob;
    const size=Number(response.headers.get('Content-Length'));
    let read=0;
    try {
      if (size > limit - totalBytes) throw sizeError(limit);
      while (true) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > limit) throw sizeError(limit);
        read+=value.byteLength;
        if (scope && !temp && memoryBytes - buffered + Math.max(read, size || 0) > spillAt) {
          temp = await scope.create(Math.max(read, size || 0));
          temps.add(temp);
          for (const chunk of chunks) await temp.write(chunk);
          memoryBytes -= buffered;
          chunks = [];
          buffered = 0;
        }
        if (temp) {
          await temp.write(value);
        } else {
          chunks.push(value);
          buffered += value.byteLength;
          memoryBytes += value.byteLength;
        }
        if(size>0)reportBytes(url,Math.min(1,read/size));
      }
      blob = temp ? await temp.close() : new Blob(chunks);
    } catch (error) {
      await reader.cancel().catch(() => {});
      memoryBytes -= buffered;
      await temp?.remove();
      throw error;
    } finally {
      reader.releaseLock();
    }
    const isPlaylist = (await blob.slice(0, 16).text()).startsWith('#EXTM3U');
    if (isPlaylist) {
      if (blob.size > 2 * MIB) throw new Error('视频播放列表过大。');
      const playlist = await blob.text();
      for (const line of playlist.split(/\r?\n/)) {
        if (/^#EXT-X-(?:SESSION-)?KEY:/.test(line) && !/^#EXT-X-KEY:METHOD=NONE\s*$/.test(line)) {
          throw new Error(ENCRYPTED_ERROR);
        }
      }
      if (!/^#EXT-X-(?:I-FRAME-)?STREAM-INF:/m.test(playlist) && !/^#EXT-X-ENDLIST\s*$/m.test(playlist)) {
        throw new Error('这是仍在更新的直播播放列表，请等视频归档后再试。');
      }
    }
    return { blob, isPlaylist, finalUrl: response.url || url };
  }

  function openInput(url) {
    const source = new CustomPathedSource(url, async ({ path, isRoot }) => {
      const parsed = new URL(path);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error('视频播放列表包含不支持的资源地址。');
      }
      if (!resources.has(path)) {
        if (resources.size >= 8192) throw new Error('视频分片数量超过本地导出上限。');
        resources.set(path, load(path));
      }
      const { blob, finalUrl, isPlaylist } = await resources.get(path);
      if (isRoot && !isPlaylist && await isStandaloneFragment(blob)) {
        throw new Error('这是缺少初始化信息的播放器分片，修改文件后缀无法修复。请重新选择帖子的完整视频或 .m3u8 播放列表。');
      }
      if (isRoot) source.rootPath = finalUrl;
      if (!isRoot && isPlaylist && new URL('.', finalUrl).href !== new URL('.', path).href) {
        throw new Error('子播放列表跳转到其他目录，无法安全定位视频分片。');
      }
      return new BlobSource(blob);
    });
    return new Input({
      formats: ALL_FORMATS, source,
      formatOptions: { isobmff: { resolveKeyId() { throw new Error(ENCRYPTED_ERROR); } } },
    });
  }

  return {
    openInput,
    bytes: () => totalBytes,
    // Call after the inputs are disposed. A transfer still running removes its own file when it sees the abort.
    release: () => Promise.all([...temps].map(temp => temp.remove())),
  };
}

// The MP4 writer patches headers at earlier offsets, so the output takes positional writes. With a
// scope they go to a temp file. Otherwise they fill 1 MiB pages, capped before each allocation.
function mp4Destination(limit, scope, inputBytes) {
  const pages = [];
  let length = 0;
  let temp;
  const stream = new WritableStream({
    async write({ position, data }) {
      const end = position + data.byteLength;
      if (end > limit) throw sizeError(limit);
      if (scope) {
        // Copied tracks make the output about as large as the inputs.
        temp ??= await scope.create(inputBytes());
        return temp.writeAt(position, data);
      }
      while (pages.length * MIB < end) pages.push(new Uint8Array(MIB));
      for (let from = 0; from < data.byteLength;) {
        const offset = (position + from) % MIB;
        const count = Math.min(MIB - offset, data.byteLength - from);
        pages[Math.floor((position + from) / MIB)].set(data.subarray(from, from + count), offset);
        from += count;
      }
      length = Math.max(length, end);
    },
  });
  const output = new Output({
    target: new StreamTarget(stream, { chunked: true, chunkSize: MIB }),
    format: new Mp4OutputFormat({ fastStart: false }),
  });
  return {
    output,
    async blob() {
      if (!temp) return new Blob(pages.map((page, i) => page.subarray(0, length - i * MIB)), { type: 'video/mp4' });
      const file = await temp.close();
      return new File([file], file.name, { type: 'video/mp4' });
    },
    discard: () => temp?.remove(),
  };
}

// options.scope (temp-store.js) lets inputs past options.spillAt and the whole output use temporary
// files, and raises the limit to options.diskLimit. The returned file stays valid until the scope is disposed.
export async function makeVideo(item, { signal, onProgress = () => {}, fetchMedia, scope, spillAt = SPILL_AT, diskLimit = DISK_LIMIT }) {
  const stop = new AbortController();
  const jobSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  jobSignal.throwIfAborted();
  const disk = scope && await tempAvailable() ? scope : null;
  const limit = disk ? diskLimit : LIMIT;
  const direct = item.format!=='hls' && !/\.m3u8(?:[?#]|$)/i.test(item.url);
  const reads = new Map([item.url,item.audioUrl].filter(Boolean).map(url=>[url,0]));
  const loader = inputLoader(fetchMedia,jobSignal,(url,fraction)=>{
    if(!direct || !reads.has(url))return;
    reads.set(url,fraction);
    onProgress(0.5 * [...reads.values()].reduce((a,b)=>a+b,0)/reads.size);
  },{ limit, scope: disk, spillAt });
  const videoInput = loader.openInput(item.url);
  const audioInput = item.audioUrl ? loader.openInput(item.audioUrl) : videoInput;
  const inputs = [...new Set([videoInput, audioInput])];
  const { output, blob, discard } = mp4Destination(limit, disk, loader.bytes);
  const conversions = [];
  let result;
  const cancel = () => {
    for (const conversion of conversions) {
      if (conversion.state === 'executing') void conversion.cancel();
    }
    for (const input of inputs) input.dispose();
  };
  jobSignal.addEventListener('abort', cancel, { once: true });
  try {
    const hls = (await videoInput.getFormat()) === HLS;
    const video = await videoInput.getPrimaryVideoTrack(hls ? {
      sortBy: async track => [prefer(!await track.hasOnlyKeyPackets()), desc(await track.getDisplayHeight()), desc(await track.getBitrate())],
    } : undefined);
    if (!video) throw new Error('资源中找不到视频轨。');
    const audio = audioInput !== videoInput
      ? await audioInput.getPrimaryAudioTrack() : await video.getPrimaryPairableAudioTrack();
    if (!audio && (item.audioUrl || (await audioInput.getAudioTracks()).length)) {
      throw new Error('找不到匹配的音轨，无法导出完整视频。');
    }
    const videoCodec = (await video.getCodec()) === 'hevc' ? 'hevc' : 'avc';
    const audioCodec = audio && (await audio.getCodec()) === 'alac' ? 'alac' : 'aac';
    for (const input of inputs) {
      const conversion = await Conversion.init({
        input, output, composable: true, tracks: 'all', showWarnings: false,
        video: track => track === video ? { codec: videoCodec } : { discard: true },
        audio: track => track === audio ? { codec: audioCodec } : { discard: true },
      });
      if (conversion.discardedTracks.some(({ reason }) => reason !== 'discarded_by_user')) {
        throw new Error('当前 Chrome 无法将此视频的全部必要轨道转换为系统可直接播放的 MP4。');
      }
      conversions.push(conversion);
    }
    jobSignal.throwIfAborted();
    const progresses = conversions.map(() => 0);
    for (const [i, conversion] of conversions.entries()) {
      conversion.onProgress = fraction => {
        progresses[i] = fraction;
        const converted=progresses.reduce((sum,n)=>sum+n,0)/progresses.length;
        onProgress(direct ? 0.5 + 0.5 * converted : converted);
      };
    }
    await output.start();
    await Promise.all(conversions.map(conversion => conversion.execute()));
    jobSignal.throwIfAborted();
    await output.finalize();
    const file = await blob();
    const verified = new Input({ source: new BlobSource(file), formats: [MP4] });
    try {
      const required = [await verified.getPrimaryVideoTrack()];
      if (audio) required.push(await verified.getPrimaryAudioTrack());
      for (const track of required) {
        if (!track || !await new EncodedPacketSink(track).getFirstPacket({ metadataOnly: true })) {
          throw new Error('导出的 MP4 缺少必要的视频或音频数据，已停止保存。');
        }
      }
      jobSignal.throwIfAborted();
      result = file;
      return file;
    } finally {
      verified.dispose();
    }
  } finally {
    jobSignal.removeEventListener('abort', cancel);
    stop.abort();
    cancel();
    if (output.state === 'started') await output.cancel();
    // The inputs are disposed, so their temp files can go before Chrome copies the output.
    await loader.release();
    if (!result) await discard();
  }
}
