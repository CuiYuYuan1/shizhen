// A small local preview stored with 最近保存, so the list never loads images from the source again.
const SIZE = 120, MAX_BYTES = 24 * 1024;

async function dataURL(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return 'data:' + blob.type + ';base64,' + btoa(binary);
}

async function draw(source, width, height) {
  const scale = Math.min(1, SIZE / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext('2d');
  if (!context) return undefined;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.72, 0.5, 0.32]) {
    const blob = await canvas.convertToBlob({type:'image/jpeg', quality});
    if (blob.size <= MAX_BYTES) return dataURL(blob);
  }
  return undefined;
}

function videoFrame(blob, signal) {
  if (typeof document === 'undefined') return undefined;
  const video = document.createElement('video');
  const url = URL.createObjectURL(blob);
  video.muted = true;
  video.preload = 'auto';
  return new Promise(resolve => {
    const done = value => { clearTimeout(timer); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); resolve(value); };
    const timer = setTimeout(() => done(undefined), 6000);
    signal?.addEventListener('abort', () => done(undefined), {once:true});
    video.addEventListener('error', () => done(undefined), {once:true});
    video.addEventListener('loadedmetadata', () => {
      video.currentTime = Number.isFinite(video.duration) ? Math.min(1, video.duration / 3) : 0;
    }, {once:true});
    video.addEventListener('seeked', () => {
      draw(video, video.videoWidth, video.videoHeight).then(done, () => done(undefined));
    }, {once:true});
    video.src = url;
  });
}

// Returns a JPEG data URL or undefined. A missing preview never fails the save.
export async function makeThumbnail(blob, kind, signal) {
  try {
    if (!(blob instanceof Blob) || !blob.size) return undefined;
    if (kind === 'image') {
      const bitmap = await createImageBitmap(blob);
      try { return await draw(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
    }
    if (kind === 'video') return await videoFrame(blob, signal);
  } catch { /* Formats Chrome cannot decode, such as HEIC, keep the type badge. */ }
  return undefined;
}
