import './link-formats.js';
import {biliSource} from './bili-read.js';

const {storeExcluded,mediaURL,resourceFromLink,resourceSuffixes,fileFormats,kindLabels,dispositionFilename,canRemix,safeFileExtension,webpageType,pixelDimension,mediaQualityLabel} = globalThis.shizhenLinks;
export {storeExcluded,mediaURL,resourceFromLink,resourceSuffixes,dispositionFilename,canRemix,webpageType,safeFileExtension,mediaQualityLabel};

export function normalizedItem(item) {
  if (typeof item?.kind !== 'string' || !Object.hasOwn(fileFormats, item.kind)) throw new Error('媒体类型无效。');
  const format = String(item.format || '').toLowerCase().slice(0, 18);
  if (['audio','document','archive'].includes(item.kind) && !Object.hasOwn(fileFormats[item.kind], format)) {
    throw new Error('不支持此附件格式。');
  }
  if (item.kind === 'file' && !(Object.hasOwn(fileFormats.file,format) ||
      (safeFileExtension(format) && typeof item.sourceName === 'string' && item.sourceName.toLowerCase().endsWith('.'+format)))) {
    throw new Error('附件未提供有效的文件名。');
  }
  const url = mediaURL(item.url);
  const xOriginal = url.origin === 'https://pbs.twimg.com' && url.pathname.startsWith('/media/') &&
    (url.searchParams.get('name') === 'orig' || url.pathname.endsWith(':orig'));
  let sourceQuality;
  if (item.kind === 'image') {
    if (xOriginal || item.sourceQuality === 'original') sourceQuality = 'original';
    else if (item.sourceQuality === 'candidate') sourceQuality = 'candidate';
  }
  const source = item.biliSource && biliSource(item.biliSource);
  if (item.biliSource && !(item.kind === 'video' && item.audioUrl && source)) throw new Error('B 站投稿来源无效，请重新扫描。');
  return {
    kind: item.kind, url: url.href,
    format, label: String(item.label || kindLabels[item.kind]).slice(0, 160),
    sourceName: typeof item.sourceName === 'string' ? item.sourceName.slice(0,1024) : undefined,
    width: pixelDimension(item.width), height: pixelDimension(item.height),
    ...(sourceQuality && {sourceQuality}),
    audioUrl: item.kind === 'video' && item.audioUrl ? mediaURL(item.audioUrl).href : undefined,
    ...(source && {biliSource:source}),
    thumbnail: item.thumbnail ? mediaURL(item.thumbnail).href : undefined
  };
}

// naming.folder puts the file in 拾帧/<site>/, naming.date (YYYY-MM-DD) prefixes the name.
export function resourceFilename(title, item, ext, naming = {}) {
  const explicitFile = item.kind === 'file' && item.format === ext && safeFileExtension(ext) &&
    item.sourceName?.toLowerCase().endsWith('.'+ext);
  if (!resourceSuffixes.includes(ext) && !explicitFile) throw new Error('输出格式无效。');
  const folder = Array.from(safePart(naming.folder).replace(/\s+/gu,' ')).slice(0,24).join('');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(naming.date || '') ? naming.date + ' ' : '';
  const place = {folder, date};
  if (item.sourceName) {
    let leaf = safePart(item.sourceName.split(/[\\/]/).pop());
    leaf = leaf.replace(/\.(?:exe|cmd|bat|scr|msi|command|app)$/i, '');
    const dot = leaf.lastIndexOf('.');
    if (dot >= 0 && (explicitFile || resourceSuffixes.includes(leaf.slice(dot + 1).toLowerCase()))) leaf = leaf.slice(0,dot);
    if (leaf) return outputPath(date + leaf, ext, 255 - ext.length - 1, place);
  }
  return filename(title, item.label, ext, place);
}

function safePart(s) {
  return String(s || '').normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .trim().replace(/^[. ]+|[. ]+$/g, '');
}

// Chrome rejects Windows device names in any download path, on every platform.
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function outputPath(stem, ext, budget, {folder = ''} = {}) {
  const encoder = new TextEncoder();
  let base = '', bytes = 0;
  for (const char of stem) {
    bytes += encoder.encode(char).length;
    if (bytes > budget) break;
    base += char;
  }
  base = base.replace(/[. ]+$/, '') || '帖子媒体';
  if (reserved.test(base)) base = '_' + base;
  const place = folder && !reserved.test(folder) ? folder + '/' : '';
  return '拾帧/' + place + base + '.' + ext;
}

export function filename(title, label, ext, {folder = '', date = ''} = {}) {
  if (!/^[a-z0-9]{2,5}$/.test(ext)) throw new Error('输出格式无效。');
  const short = s => Array.from(safePart(s).replace(/\s+/gu,' ')).slice(0,35).join('');
  const stem = [short(title), short(label)].filter(Boolean).join(' - ') || '帖子媒体';
  return outputPath(date + stem, ext, 195, {folder});
}

export function permissionPattern(url) {
  const parsed = mediaURL(url);
  return parsed.protocol + '//' + parsed.hostname + '/*';
}
