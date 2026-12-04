import {readBlob} from './read-blob.js';

const MAX_PIXELS = 64 * 1024 ** 2;
const TYPE_ERROR = '响应内容不是支持的图片，或图片数据不完整。';

function checkDimensions(width, height) {
  if (!width || !height) throw new Error(TYPE_ERROR);
  if (width * height > MAX_PIXELS) throw new Error('图片超过 64 兆像素，无法在浏览器内安全导出。');
}

export async function imageType(blob) {
  const head = new Uint8Array(await blob.slice(0, 4096).arrayBuffer());
  const word = (offset, length = 4) => String.fromCharCode(...head.subarray(offset, offset + length));
  const view = new DataView(head.buffer);
  if (head.length > 24 && word(0, 8) === '\x89PNG\r\n\x1a\n' && word(12) === 'IHDR') {
    checkDimensions(view.getUint32(16), view.getUint32(20));
    return { ext: 'png', mime: 'image/png' };
  }
  if (head.length >= 13 && ['GIF87a', 'GIF89a'].includes(word(0, 6))) {
    checkDimensions(view.getUint16(6, true), view.getUint16(8, true));
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (head.length >= 4 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (head.length >= 26 && word(0, 2) === 'BM' && view.getUint32(10, true) < blob.size &&
      view.getUint32(14, true) >= 12 && view.getUint32(2, true) <= blob.size) {
    return {ext:'bmp', mime:'image/bmp'};
  }
  if (head.length >= 8 && ['II','MM'].includes(word(0,2))) {
    const little = word(0,2) === 'II';
    const version = view.getUint16(2, little);
    const firstIFD = version === 42 ? view.getUint32(4,little) :
      version === 43 && head.length >= 16 && view.getUint16(4,little) === 8 ? Number(view.getBigUint64(8,little)) : 0;
    if (firstIFD >= 8 && firstIFD + 2 <= blob.size) return {ext:'tiff', mime:'image/tiff', originalOnly:true};
  }
  if (head.length >= 21 && word(0) === 'RIFF' && word(8) === 'WEBP') {
    if (view.getUint32(4, true) + 8 > blob.size || !['VP8 ', 'VP8L', 'VP8X'].includes(word(12))) {
      throw new Error(TYPE_ERROR);
    }
    // A conforming animated WebP has a VP8X header with the animation flag.
    return { ext: 'webp', mime: 'image/webp', animated: word(12) === 'VP8X' && Boolean(head[20] & 2) };
  }
  if (head.length >= 16 && word(4) === 'ftyp') {
    const end = view.getUint32(0);
    if (end < 16 || end > head.length || end % 4) throw new Error(TYPE_ERROR);
    const brands = [word(8)];
    for (let i = 16; i < end; i += 4) brands.push(word(i));
    if (brands.includes('avif') || brands.includes('avis')) {
      return { ext: 'avif', mime: 'image/avif', animated: brands.includes('avis') || brands.includes('msf1') };
    }
    if (end + 8 <= blob.size) {
      if (brands.some(brand => ['heic','heix','hevc','hevx','heim','heis','hevm','hevs'].includes(brand))) {
        return {ext:'heic', mime:'image/heic', originalOnly:true};
      }
      if (brands.includes('mif1') || brands.includes('msf1')) return {ext:'heif', mime:'image/heif', originalOnly:true};
    }
  }
  throw new Error(TYPE_ERROR);
}

// imageFormat 'png' converts static WebP and AVIF; the default keeps the source format, which current
// macOS and Windows preview directly and which is usually several times smaller than a PNG.
export async function makeImage(item, { fetchMedia, signal, onProgress = () => {}, imageFormat = 'original' }) {
  const raw = await readBlob(item.url, {fetchMedia, signal, onProgress}, '图片', 96);
  const type = await imageType(raw);
  const blob = raw.slice(0, raw.size, type.mime);
  const file = { blob, ext: type.ext };
  signal?.throwIfAborted();
  // The system viewer can decode these formats even when Chrome's Image decoder cannot.
  if (type.originalOnly) { onProgress(1); return file; }
  const convert = imageFormat === 'png' && !type.animated && ['webp', 'avif'].includes(type.ext);
  if (typeof Image === 'undefined') {
    if (convert) throw new Error('图片转换需要在 Chrome 扩展下载页中运行。');
    onProgress(1);
    return file;
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    const loaded = new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('Chrome 无法解码图片，文件可能不完整。'));
    });
    image.decoding = 'async';
    image.src = url;
    await loaded;
    signal?.throwIfAborted();
    checkDimensions(image.naturalWidth, image.naturalHeight);
    if (!convert) {
      onProgress(1);
      return file;
    }
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器未能创建图片转换画布。');
    context.drawImage(image, 0, 0);
    onProgress(0.9);
    const png = await canvas.convertToBlob({ type: 'image/png' });
    signal?.throwIfAborted();
    if (!png.size || png.type !== 'image/png') throw new Error('未能生成 PNG 预览文件。');
    onProgress(1);
    return { blob: png, ext: 'png', original: file };
  } finally {
    URL.revokeObjectURL(url);
  }
}
