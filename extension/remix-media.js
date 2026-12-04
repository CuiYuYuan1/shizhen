import {
  ALL_FORMATS, BlobSource, BufferTarget, CanvasSink, Conversion, Input, Mp4OutputFormat, OggOutputFormat, Output, canEncodeAudio
} from './vendor/mediabunny.min.mjs';
import {imageType} from './image.js';
import {mediaNetwork} from './network.js';
import {readBlob} from './read-blob.js';
import {exportMedia} from './resource.js';
import {normalizedItem, resourceFromLink} from './shared.js';
import {attachmentMiB as MAX_ATTACHMENT_MIB,imageMiB as MAX_IMAGE_MIB} from './remix-file-type.js';

const MIB = 1024 ** 2;

function prepared(kind, blob, filename, description) {
  if (!blob.size || blob.size > MAX_ATTACHMENT_MIB * MIB) throw new Error('分析附件需在 12 MiB 以内。');
  const file = new File([blob], filename, {type:blob.type});
  const previewURL = ['image','video'].includes(kind) ? URL.createObjectURL(file) : undefined;
  return {kind, files:[file], description, previewURL, dispose() {
    if (previewURL) URL.revokeObjectURL(previewURL);
  }};
}

async function waitForMedia(media, event, start, signal) {
  signal.throwIfAborted();
  const listeners = new AbortController();
  const until = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  try {
    await new Promise((resolve, reject) => {
      const once = {once:true, signal:listeners.signal};
      media.addEventListener(event, resolve, once);
      media.addEventListener('error', () => reject(new Error('Chrome 无法解码该素材，可选择可预览的 PNG、JPEG 或 MP4 文件。')), once);
      until.addEventListener('abort', () => reject(signal.aborted ? signal.reason : new Error('浏览器读取素材超时，请重试。')), once);
      start();
    });
    signal.throwIfAborted();
  } finally {
    listeners.abort();
  }
}

function fit(width, height, limit) {
  if (!width || !height || width * height > 64 * 1024 ** 2) throw new Error('素材尺寸无效或超过 64 兆像素。');
  const scale = Math.min(1, limit / Math.max(width,height));
  return [Math.max(1,Math.round(width * scale)), Math.max(1,Math.round(height * scale))];
}

async function prepareImage(input, signal) {
  if (input.size > MAX_IMAGE_MIB * MIB) throw new Error('待分析的源图需在 32 MiB 以内。');
  const {ext,mime,animated} = await imageType(input);
  const url = URL.createObjectURL(input.slice(0,input.size,mime));
  const image = new Image();
  try {
    await waitForMedia(image, 'load', () => { image.src = url; }, signal);
    const [w,h] = fit(image.naturalWidth, image.naturalHeight, 1600);
    const canvas = new OffscreenCanvas(w,h);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法创建图片取样画布。');
    context.drawImage(image,0,0,w,h);
    const type = ext === 'jpg' ? 'image/jpeg' : 'image/png';
    const blob = await canvas.convertToBlob({type,quality:0.92});
    signal.throwIfAborted();
    const description = '原图 ' + image.naturalWidth + ' × ' + image.naturalHeight + '，分析静态画面 ' + w + ' × ' + h + '。';
    return prepared('image',blob,'reference.' + (blob.type === 'image/png' ? 'png' : 'jpg'),
      description + (ext === 'gif' || animated ? '取样包含其中一帧。' : ''));
  } finally {
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

const framesPerPage = 6;
const pagesPerBatch = 4;
const denseInterval = 1.5; // seconds per frame in short clips
const sparseInterval = 5; // seconds per frame in long videos
const denseFrames = 48; // frame cap for short clips and shot-aware plans
const shotScanLimit = 180; // longer videos keep uniform sampling
const maxFrames = 200_000;

function uniformCount(duration) {
  return Math.max(2,Math.min(framesPerPage,Math.ceil(duration)),
    Math.min(denseFrames,Math.ceil(duration / denseInterval)),Math.ceil(duration / sparseInterval));
}

// Every shot gets one frame, then each further frame goes to the shot with the widest cells until
// no cell is wider than the uniform spacing. A frame sits mid-cell, so it never lands on a cut.
function shotFrames(duration,cuts,gap,limit) {
  const edges = [0,...cuts,duration];
  const lengths = edges.slice(1).map((edge,i) => edge - edges[i]), counts = lengths.map(() => 1);
  for (let total = counts.length; total < limit; total++) {
    let widest = 0;
    for (let i = 1; i < counts.length; i++) if (lengths[i] / counts[i] > lengths[widest] / counts[widest]) widest = i;
    if (lengths[widest] / counts[widest] <= gap + 1e-9) break;
    counts[widest]++;
  }
  return counts.flatMap((count,i) => Array.from({length:count},(_,j) =>
    ({time:edges[i] + lengths[i] * (j + 0.5) / count,start:edges[i] + lengths[i] * j / count})));
}

export function videoSamplingPlan(duration,detected) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取完整视频时长。');
  const uniform = uniformCount(duration);
  if (uniform > maxFrames) throw new Error('视频时长无效。');
  let cuts = (detected || []).filter(cut => Number.isFinite(cut?.time) && cut.time > 0 && cut.time < duration);
  // A fast edit can have more shots than frames. Keep the clearest cuts.
  if (cuts.length >= denseFrames) cuts = cuts.toSorted((a,b) => b.score - a.score).slice(0,denseFrames - 1);
  cuts = [...new Set(cuts.map(cut => cut.time))].sort((a,b) => a - b);
  // Without cuts this is uniform sampling. Cuts may add frames up to the short-video cap.
  const frames = shotFrames(duration,cuts,duration / uniform,cuts.length ? Math.max(uniform,denseFrames) : uniform);
  const frameCount = frames.length, pageCount = Math.ceil(frameCount / framesPerPage);
  function pageRange(index) {
    if (!Number.isInteger(index) || index < 0 || index >= pageCount) throw new RangeError('分镜页码无效。');
    const next = (index + 1) * framesPerPage;
    return {start:frames[index * framesPerPage].start,end:next < frameCount ? frames[next].start : duration};
  }
  return {duration,times:frames.map(frame => frame.time),cuts,frameCount,pageCount,pagesPerBatch,
    batchCount:Math.ceil(pageCount/pagesPerBatch),pageRange};
}

// A completed seek may still leave the previous frame on the element's rendering surface.
async function presentedFrame(video,time,signal) {
  if (video.currentTime === time && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return video;
  const until = AbortSignal.any([signal,AbortSignal.timeout(20_000)]);
  until.throwIfAborted();
  let callback, aborted;
  try {
    const presented = new Promise((resolve,reject) => {
      aborted = () => reject(until.reason);
      until.addEventListener('abort',aborted,{once:true});
      callback = video.requestVideoFrameCallback(resolve);
    });
    await Promise.all([presented,waitForMedia(video,'seeked',() => { video.currentTime = time; },until)]);
    return video;
  } finally {
    video.cancelVideoFrameCallback(callback);
    until.removeEventListener('abort',aborted);
  }
}

async function* framesAt(blob,video,times,width,height,signal) {
  signal.throwIfAborted();
  const input = new Input({source:new BlobSource(blob),formats:ALL_FORMATS});
  const dispose = () => input.dispose();
  signal.addEventListener('abort',dispose,{once:true});
  try {
    const track = await input.canRead() && await input.getPrimaryVideoTrack();
    if (track && await track.canDecode()) {
      const sink = new CanvasSink(track,{width,height,fit:'fill',poolSize:1});
      let index = 0;
      for await (const frame of sink.canvasesAtTimestamps(times)) {
        signal.throwIfAborted();
        const time = times[index++];
        yield frame?.canvas ?? await presentedFrame(video,time,signal);
      }
    } else {
      // Some codecs are playable through HTML media but unavailable through WebCodecs.
      for (const time of times) {
        signal.throwIfAborted();
        yield await presentedFrame(video,time,signal);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort',dispose);
    input.dispose();
  }
}

// Tiny luma probes find hard cuts cheaply. A cut has to stand out from the motion around it.
async function detectCuts(blob,video,signal,onProgress) {
  const duration = video.duration;
  const step = 1 / Math.min(4,Math.max(2,240 / duration));
  const count = Math.max(1,Math.floor(duration / step));
  if (!video.videoWidth || !video.videoHeight) throw new Error('视频画面尺寸无效。');
  const width = 64, height = Math.max(1,Math.round(64 * video.videoHeight / video.videoWidth));
  const context = new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true});
  if (!context) throw new Error('浏览器无法创建镜头检测画布。');
  // A slow decoder ends the scan early. The unscanned tail keeps uniform sampling.
  const deadline = performance.now() + 20_000, changes = [];
  let previous, reported = 0, k = 0;
  const times = Array.from({length:count},(_,index) => (index + 0.5) * step);
  for await (const frame of framesAt(blob,video,times,width,height,signal)) {
    if (performance.now() >= deadline) break;
    const time = times[k];
    context.drawImage(frame,0,0,width,height);
    const {data} = context.getImageData(0,0,width,height);
    const luma = new Uint8Array(width * height);
    let change = 0;
    for (let p = 0; p < luma.length; p++) {
      luma[p] = (data[p * 4] * 77 + data[p * 4 + 1] * 150 + data[p * 4 + 2] * 29) >> 8;
      if (previous) change += Math.abs(luma[p] - previous[p]);
    }
    if (previous) changes.push({time:time - step / 2,score:change / luma.length / 255});
    previous = luma;
    k++;
    if (k === count || k / count - reported >= 0.1) onProgress?.(reported = k / count);
  }
  const around = (i,reach) => changes.slice(Math.max(0,i - reach),i + reach + 1).filter((_,j) => j !== Math.min(i,reach))
    .map(other => other.score).sort((a,b) => b - a);
  return changes.filter(({score},i) => {
    const near = around(i,3), close = around(i,2);
    // Stand out from nearby motion, but not from a flicker that repeats every other probe.
    return score >= 0.07 && score >= 2.5 * (near[(near.length - 1) >> 1] ?? 0) + 0.02 && score >= 1.5 * (close[1] ?? 0);
  });
}

// The gpt-4o transcription models reject audio over 1,500 seconds. gpt-transcribe documents no duration limit, so stay within it.
const speechSeconds = 1500;
const speechBitrate = 32_000;
const speechFormats = [
  {codec:'aac',ext:'m4a',type:'audio/mp4',format:() => new Mp4OutputFormat({fastStart:'in-memory'})},
  // Chromium builds without an AAC encoder still encode Opus.
  {codec:'opus',ext:'ogg',type:'audio/ogg',format:() => new OggOutputFormat()}
];

async function hasSpeechTrack(blob) {
  const input = new Input({source:new BlobSource(blob),formats:ALL_FORMATS});
  try {
    const track = await input.getPrimaryAudioTrack();
    return Boolean(track && await track.canDecode());
  } catch {
    return false;
  } finally {
    input.dispose();
  }
}

// Mono, low-bitrate audio keeps long speech under the attachment limit.
async function extractSpeech(blob,duration,signal) {
  signal.throwIfAborted();
  let choice;
  for (const candidate of speechFormats) {
    if (await canEncodeAudio(candidate.codec,{numberOfChannels:1,sampleRate:48000,bitrate:speechBitrate})) {
      choice = candidate;
      break;
    }
  }
  if (!choice) throw new Error('当前浏览器无法编码用于转录的音频。');
  const seconds = Math.min(duration,speechSeconds,Math.floor(MAX_ATTACHMENT_MIB * MIB * 8 * 0.9 / speechBitrate));
  const input = new Input({source:new BlobSource(blob),formats:ALL_FORMATS});
  const output = new Output({format:choice.format(),target:new BufferTarget()});
  let conversion;
  const cancel = () => void conversion?.cancel();
  signal.addEventListener('abort',cancel,{once:true});
  try {
    conversion = await Conversion.init({input,output,tracks:'primary',tags:{},video:{discard:true},
      audio:{codec:choice.codec,bitrate:speechBitrate,numberOfChannels:1,sampleRate:48000},
      ...(seconds < duration && {trim:{end:seconds}})});
    signal.throwIfAborted();
    if (!conversion.isValid || !conversion.utilizedTracks.some(track => track.isAudioTrack())) {
      throw new Error('无法从视频中提取可转录的音轨。');
    }
    await conversion.execute();
    signal.throwIfAborted();
    const bytes = output.target.buffer;
    if (!bytes?.byteLength || bytes.byteLength > MAX_ATTACHMENT_MIB * MIB) throw new Error('提取的音轨需在 12 MiB 以内。');
    return {file:new File([bytes],'speech.' + choice.ext,{type:choice.type}),seconds};
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort',cancel);
    input.dispose();
  }
}

async function withVideo(source,signal,read) {
  signal.throwIfAborted();
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'metadata';
  try {
    await waitForMedia(video,'loadedmetadata',() => { video.src = source; },signal);
    return await read(video);
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

async function storyboardPage(source,video,plan,index,signal) {
  const {start,end} = plan.pageRange(index);
  const firstFrame = index * framesPerPage;
  const count = Math.min(framesPerPage,plan.frameCount - firstFrame);
  const [width,height] = fit(video.videoWidth,video.videoHeight,600);
  const columns = Math.min(3,count), labelHeight = 32, cellWidth = Math.max(width,110);
  const sheet = new OffscreenCanvas(columns * cellWidth,Math.ceil(count / columns) * (height + labelHeight));
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('浏览器无法创建视频取样画布。');
  ctx.fillStyle = '#101419';
  ctx.fillRect(0,0,sheet.width,sheet.height);
  ctx.font = '18px sans-serif';
  ctx.fillStyle = '#ffffff';
  const times = [];
  const frames = [];
  const frameCanvas = new OffscreenCanvas(width,height);
  const frameCtx = frameCanvas.getContext('2d');
  const pageTimes = plan.times.slice(firstFrame, firstFrame + count);
  let i = 0;
  for await (const frame of framesAt(source,video,pageTimes,width,height,signal)) {
    const time = pageTimes[i];
    const x = (i % columns) * cellWidth, y = Math.floor(i / columns) * (height + labelHeight);
    ctx.drawImage(frame,x + (cellWidth - width)/2,y,width,height);
    const timestamp = time.toFixed(2) + 's';
    ctx.fillText(timestamp,x + 6,y + height + 22);
    times.push(timestamp);
    if (frameCtx) {
      frameCtx.clearRect(0,0,width,height);
      frameCtx.drawImage(frame,0,0,width,height);
      frames.push({blob:await frameCanvas.convertToBlob({type:'image/jpeg',quality:0.9}),label:timestamp});
      signal.throwIfAborted();
    }
    i++;
  }
  const blob = await sheet.convertToBlob({type:'image/jpeg',quality:0.91});
  signal.throwIfAborted();
  if (!blob.size || blob.size > MAX_ATTACHMENT_MIB * MIB) throw new Error('视频分镜图需在 12 MiB 以内。');
  const name = plan.pageCount === 1 ? 'storyboard.jpg' : 'storyboard-' + (index + 1) + '.jpg';
  const file = new File([blob],name,{type:'image/jpeg'});
  const orientation = video.videoWidth === video.videoHeight ? '方形' : video.videoWidth > video.videoHeight ? '横屏' : '竖屏';
  // Cut times use "秒" so they cannot be mistaken for the "s" sample labels.
  const cuts = plan.cuts.filter(cut => cut >= start && cut < end).map(cut => cut.toFixed(2) + ' 秒');
  const description = '原片为' + orientation + ' ' + video.videoWidth + ' × ' + video.videoHeight + '。分镜图 ' + (index + 1) + '/' + plan.pageCount + '（' + start.toFixed(2) + '–' + end.toFixed(2) +
    ' 秒），按从左到右、从上到下排列的 ' + count + ' 个画面取样时间为 ' + times.join('、') + '。' +
    (cuts.length ? '自动检测到的镜头切换约在 ' + cuts.join('、') + '。' : '');
  return {file,frames,description,start,end};
}

async function prepareVideo(blob,signal,onStatus) {
  const source = URL.createObjectURL(blob);
  const lifetime = new AbortController();
  let plan, previewURL;
  function dispose() {
    lifetime.abort();
    URL.revokeObjectURL(source);
    if (previewURL) URL.revokeObjectURL(previewURL);
  }
  try {
    const first = await withVideo(source,signal,async video => {
      let cuts = [];
      if (video.duration <= shotScanLimit) {
        onStatus?.('正在检测镜头切换…');
        // Detection only refines sampling. Any failure keeps the uniform plan.
        cuts = await detectCuts(blob,video,signal,part => onStatus?.('正在检测镜头切换… ' + Math.round(part * 100) + '%'))
          .catch(() => { signal.throwIfAborted(); return []; });
      }
      plan = videoSamplingPlan(video.duration,cuts);
      return storyboardPage(blob,video,plan,0,signal);
    });
    signal.throwIfAborted();
    const speech = await hasSpeechTrack(blob) ? {duration:plan.duration,
      extract:active => extractSpeech(blob,plan.duration,active ? AbortSignal.any([active,lifetime.signal]) : lifetime.signal)} : null;
    signal.throwIfAborted();
    previewURL = URL.createObjectURL(first.file);
    if (plan.pageCount === 1) URL.revokeObjectURL(source);
    async function readPage(index,signal) {
      const active = signal ? AbortSignal.any([signal,lifetime.signal]) : lifetime.signal;
      active.throwIfAborted();
      plan.pageRange(index);
      if (index === 0) return first;
      // The preview and an analysis can seek independently into the same local Blob.
      return withVideo(source,active,video => storyboardPage(blob,video,plan,index,active));
    }
    const description = '视频时长 ' + plan.duration.toFixed(2) + ' 秒，共 ' + plan.frameCount + ' 个取样画面，' +
      plan.pageCount + ' 页。' + (plan.cuts.length ? '取样按自动检测到的 ' + plan.cuts.length + ' 处镜头切换分配。' : '') +
      first.description + '仅取样画面，声音和取样之间的动作需单独确认。';
    return {kind:'video',files:[first.file],frames:first.frames,description,previewURL,videoPlan:{...plan,readPage},speech,dispose};
  } catch (error) {
    dispose();
    throw error;
  }
}

async function prepareAttachment(item,options) {
  const {blob,ext} = await exportMedia(item,{...options,maxMiB:MAX_ATTACHMENT_MIB});
  options.signal.throwIfAborted();
  return prepared(item.kind,blob,'reference.' + ext,
    ext.toUpperCase() + (item.kind === 'audio' ? ' 音频' : ' 文档') + '原件，' + Math.ceil(blob.size / 1024) + ' KiB。');
}

export async function prepareRemix(raw,{signal = new AbortController().signal,onStatus} = {}) {
  signal.throwIfAborted();
  const item = normalizedItem(raw);
  const network = mediaNetwork(item,signal);
  const options = {signal,fetchMedia:network.fetchMedia};
  try {
    if (item.kind === 'image') return await prepareImage(await readBlob(item.url,options,'图片',MAX_IMAGE_MIB),signal);
    if (item.kind === 'video') return await prepareVideo((await exportMedia(item,options)).blob,signal,onStatus);
    return await prepareAttachment(item,options);
  } catch (error) {
    signal.throwIfAborted();
    if (network.missingOrigin) error.permissionOrigin = network.missingOrigin;
    throw error;
  }
}

export async function prepareLocalRemix(file,{signal = new AbortController().signal,onStatus} = {}) {
  signal.throwIfAborted();
  if (!(file instanceof File) || !file.size) throw new Error('请选择一个有效的本地素材文件。');
  // Only the shared name/MIME classifier uses this URL. Local files never go through mediaNetwork.
  const item = resourceFromLink('https://local.invalid/',{name:file.name,mime:file.type});
  if (!item) throw new Error('无法识别该文件，请选择支持的图片、视频、文档或音频。');
  if (item.kind === 'image') return prepareImage(file,signal);
  if (item.kind === 'video') {
    const header = new Uint8Array(await file.slice(0,12).arrayBuffer());
    const box = String.fromCharCode(...header.slice(4,8));
    const ebml = header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
    if (!ebml && !['ftyp','moov','mdat','wide','free'].includes(box)) throw new Error('请选择独立的 MP4、MOV 或 WebM 视频文件。');
    return prepareVideo(file.slice(0,file.size,ebml ? 'video/webm' : 'video/mp4'),signal,onStatus);
  }
  if (file.size > MAX_ATTACHMENT_MIB * MIB) throw new Error('分析附件需在 12 MiB 以内。');
  return prepareAttachment(item,{signal, fetchMedia:async () => new Response(file)});
}
