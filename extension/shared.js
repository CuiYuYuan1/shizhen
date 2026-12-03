import './link-formats.js';

const {mediaURL, resourceFromLink, resourceSuffixes, fileFormats, kindLabels} = globalThis.shizhenLinks;
export {mediaURL, resourceFromLink, resourceSuffixes};

export function normalizedItem(item) {
  if (typeof item?.kind !== 'string' || !Object.hasOwn(fileFormats, item.kind)) throw new Error('媒体类型无效。');
  const format = String(item.format || '').toLowerCase().slice(0, 18);
  if (['audio','document'].includes(item.kind) && !Object.hasOwn(fileFormats[item.kind], format)) {
    throw new Error('不支持此附件格式。');
  }
  const dimension = n => Number.isInteger(n) && n > 0 && n <= 65536 ? n : undefined;
  return {
    kind: item.kind, url: mediaURL(item.url).href,
    format, label: String(item.label || kindLabels[item.kind]).slice(0, 160),
    sourceName: typeof item.sourceName === 'string' ? item.sourceName.slice(0,1024) : undefined,
    width: dimension(item.width), height: dimension(item.height),
    audioUrl: item.kind === 'video' && item.audioUrl ? mediaURL(item.audioUrl).href : undefined,
    thumbnail: item.thumbnail ? mediaURL(item.thumbnail).href : undefined
  };
}

export function resourceFilename(title, item, ext) {
  if (!resourceSuffixes.includes(ext)) throw new Error('输出格式无效。');
  if (item.sourceName) {
    let leaf = safePart(item.sourceName.split(/[\\/]/).pop());
    leaf = leaf.replace(/\.(?:exe|cmd|bat|scr|msi|command|app)$/i, '');
    const dot = leaf.lastIndexOf('.');
    if (dot >= 0 && resourceSuffixes.includes(leaf.slice(dot + 1).toLowerCase())) leaf = leaf.slice(0,dot);
    if (leaf) return outputPath(leaf, ext, 255 - ext.length - 1);
  }
  return filename(title, item.label, ext);
}

function safePart(s) {
  return String(s || '').normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .trim().replace(/^[. ]+|[. ]+$/g, '');
}

function outputPath(stem, ext, budget) {
  const encoder = new TextEncoder();
  let base = '', bytes = 0;
  for (const char of stem) {
    bytes += encoder.encode(char).length;
    if (bytes > budget) break;
    base += char;
  }
  return '拾帧/' + base + '.' + ext;
}

export function filename(title, label, ext) {
  if (!/^[a-z0-9]{2,5}$/.test(ext)) throw new Error('输出格式无效。');
  const short = s => Array.from(safePart(s).replace(/\s+/gu,' ')).slice(0,35).join('');
  const stem = [short(title), short(label)].filter(Boolean).join(' - ') || '帖子媒体';
  return outputPath(stem, ext, 195);
}

export function permissionPattern(url) {
  const parsed = mediaURL(url);
  return parsed.protocol + '//' + parsed.hostname + '/*';
}
