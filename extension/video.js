import {
  ALL_FORMATS, BlobSource, Conversion, CustomPathedSource, EncodedPacketSink, HLS, Input, MP4, Mp4OutputFormat,
  Output, StreamTarget, desc, prefer,
} from './vendor/mediabunny.min.mjs';

globalThis[Symbol.for('mediabunny:workerUrl')] = new URL('./vendor/mediabunny.worker.js', import.meta.url).href;

const MIB = 1024 * 1024;
const LIMIT = 256 * MIB;
const SIZE_ERROR = '视频过大：本地转换支持总输入和输出各 256 MiB 以内。';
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

function inputLoader(fetchMedia, signal) {
  const resources = new Map();
  let totalBytes = 0;

  async function load(url) {
    signal.throwIfAborted();
    const response = await fetchMedia(url, { credentials: 'omit', signal });
    if (!response.ok || !response.body) throw new Error(`无法读取视频资源（HTTP ${response.status}）。`);
    const reader = response.body.getReader();
    const chunks = [];
    try {
      if (Number(response.headers.get('Content-Length')) > LIMIT - totalBytes) throw new Error(SIZE_ERROR);
      while (true) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > LIMIT) throw new Error(SIZE_ERROR);
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    const blob = new Blob(chunks);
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

  return function openInput(url) {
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
  };
}

// The MP4 writer patches headers at earlier offsets. Cap its storage before allocating each page.
function mp4Destination() {
  const pages = [];
  let length = 0;
  const stream = new WritableStream({
    write({ position, data }) {
      const end = position + data.byteLength;
      if (end > LIMIT) throw new Error(SIZE_ERROR);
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
  return { output, blob: () => new Blob(pages.map((page, i) => page.subarray(0, length - i * MIB)), { type: 'video/mp4' }) };
}

export async function makeVideo(item, { signal, onProgress = () => {}, fetchMedia }) {
  const stop = new AbortController();
  const jobSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  jobSignal.throwIfAborted();
  const openInput = inputLoader(fetchMedia, jobSignal);
  const videoInput = openInput(item.url);
  const audioInput = item.audioUrl ? openInput(item.audioUrl) : videoInput;
  const inputs = [...new Set([videoInput, audioInput])];
  const { output, blob } = mp4Destination();
  const conversions = [];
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
        throw new Error('当前 Chrome 无法将此视频的全部必要轨道转换为 Mac 可预览的 MP4。');
      }
      conversions.push(conversion);
    }
    jobSignal.throwIfAborted();
    const progresses = conversions.map(() => 0);
    for (const [i, conversion] of conversions.entries()) {
      conversion.onProgress = fraction => {
        progresses[i] = fraction;
        onProgress(progresses.reduce((sum, n) => sum + n, 0) / progresses.length);
      };
    }
    await output.start();
    await Promise.all(conversions.map(conversion => conversion.execute()));
    jobSignal.throwIfAborted();
    await output.finalize();
    const file = blob();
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
      return file;
    } finally {
      verified.dispose();
    }
  } finally {
    jobSignal.removeEventListener('abort', cancel);
    stop.abort();
    cancel();
    if (output.state === 'started') await output.cancel();
  }
}
