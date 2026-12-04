import {
  ADTS, BlobSource, EncodedPacketSink, FLAC, Input, MP3, MP4, OGG, WAVE
} from './vendor/mediabunny.min.mjs';
import {makeImage} from './image.js';
import {readBlob} from './read-blob.js';
import {makeVideo} from './video.js';
import {safeFileExtension,webpageType} from './shared.js';

const audioTypes = {
  mp3:[MP3,'audio/mpeg'], m4a:[MP4,'audio/mp4'], aac:[ADTS,'audio/aac'],
  wav:[WAVE,'audio/wav'], flac:[FLAC,'audio/flac'], ogg:[OGG,'audio/ogg'], opus:[OGG,'audio/ogg']
};
const documentTypes = {
  pdf:'application/pdf', doc:'application/msword', xls:'application/vnd.ms-excel',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt:'application/vnd.ms-powerpoint', pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt:'text/plain',csv:'text/csv'
};
const officeParts = {docx:'word/document.xml',xlsx:'xl/workbook.xml',pptx:'ppt/presentation.xml'};
// Without a temp scope a document, audio file or attachment has to fit in memory.
const MEMORY_MIB = 256;

async function hasOggAudioHeader(blob) {
  // Mediabunny handles Ogg/Opus; Vorbis and FLAC each define a fixed-size BOS packet.
  const bytes = new Uint8Array(await blob.slice(0,106).arrayBuffer());
  if (bytes.length < 85) return false;
  const view = new DataView(bytes.buffer);
  const tag = (offset,size) => String.fromCharCode(...bytes.subarray(offset,offset+size));
  if (tag(0,4) !== 'OggS' || bytes[4] !== 0 || bytes[5] !== 2 || bytes[26] !== 1 ||
      tag(28 + bytes[27],4) !== 'OggS') return false;
  if (bytes[27] === 51) return bytes[28] === 0x7f && tag(29,4) === 'FLAC' && bytes[33] === 1 && tag(37,4) === 'fLaC';
  return bytes[27] === 30 && bytes[28] === 1 && tag(29,6) === 'vorbis' && view.getUint32(35,true) === 0 &&
    bytes[39] > 0 && view.getUint32(40,true) > 0 && bytes[57] === 1;
}

async function validateAudio(blob, ext, signal) {
  if (ext === 'ogg' && await hasOggAudioHeader(blob)) return;
  const input = new Input({source:new BlobSource(blob), formats:[audioTypes[ext][0]]});
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || (ext === 'opus' && await track.getCodec() !== 'opus') ||
        !await new EncodedPacketSink(track).getFirstPacket({metadataOnly:true})) throw new Error('缺少音频数据');
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error('文件内容与所选音频格式不符，或音轨数据不完整。', {cause:error});
  } finally {
    input.dispose();
  }
}

async function hasZipDirectory(blob, ext, signal) {
  // Inspect ZIP records without extracting entries. A plain ZIP may also be empty.
  if (blob.size < 22) return false;
  const first = new DataView(await blob.slice(0,4).arrayBuffer()).getUint32(0);
  if (first !== 0x504b0304 && (ext !== 'zip' || first !== 0x504b0506)) return false;
  const footer = new DataView(await blob.slice(-65557).arrayBuffer());
  let end = footer.byteLength - 22;
  while (end >= 0 && (footer.getUint32(end, true) !== 0x06054b50 ||
         end + 22 + footer.getUint16(end + 20, true) !== footer.byteLength)) end--;
  if (end < 0 || footer.getUint32(end + 4, true) !== 0) return false;
  const entries = footer.getUint16(end + 10,true);
  const length = footer.getUint32(end + 12,true);
  const offset = footer.getUint32(end + 16,true);
  const endOffset = blob.size - footer.byteLength + end;
  if (footer.getUint16(end + 8,true) !== entries || offset + length > endOffset) return false;
  if (!entries) return ext === 'zip' && first === 0x504b0506 && !offset && !length && !endOffset;
  const directory = new DataView(await blob.slice(offset, offset + length).arrayBuffer());
  const decoder = new TextDecoder();
  const needed = new Set(ext === 'zip' ? [] : ext === 'epub' ? ['mimetype','META-INF/container.xml'] :
    ['[Content_Types].xml',officeParts[ext]]);
  let pos = 0;
  for (let i=0; i<entries; i++) {
    signal?.throwIfAborted();
    if (pos + 46 > directory.byteLength || directory.getUint32(pos,true) !== 0x02014b50) return false;
    const nameLength = directory.getUint16(pos + 28,true);
    const next = pos + 46 + nameLength + directory.getUint16(pos + 30,true) + directory.getUint16(pos + 32,true);
    if (next > directory.byteLength) return false;
    const local = directory.getUint32(pos + 42,true), compressed = directory.getUint32(pos + 20,true);
    if (local + 30 + compressed > offset) return false;
    if (directory.getUint32(pos + 24,true) > 0) {
      needed.delete(decoder.decode(new Uint8Array(directory.buffer,pos + 46,nameLength)));
    }
    pos = next;
  }
  return needed.size === 0;
}

async function hasLegacyOfficeStream(blob, ext, signal) {
  const header = new DataView(await blob.slice(0,512).arrayBuffer());
  if (header.byteLength < 512 || header.getBigUint64(0) !== 0xd0cf11e0a1b11ae1n ||
      header.getUint16(28,true) !== 0xfffe) return false;
  const shift = header.getUint16(30,true);
  if (shift !== 9 && shift !== 12) return false;
  const bytes = 2 ** shift;
  const sectors = Math.floor(blob.size / bytes) - 1;
  const entriesPerFAT = bytes / 4;
  const declaredFAT = header.getUint32(44,true);
  if (!declaredFAT || declaredFAT > sectors) return false;
  // FAT entries beyond the physical end of the file cannot address any directory sector.
  const fatCount = Math.min(declaredFAT, Math.ceil(sectors / entriesPerFAT));
  async function sector(id) {
    signal?.throwIfAborted();
    return new DataView(await blob.slice((id + 1) * bytes, (id + 2) * bytes).arrayBuffer());
  }
  const fat = [];
  function collectFAT(view, start, end) {
    for (let i=start; i<end && fat.length<fatCount; i+=4) {
      const id = view.getUint32(i,true);
      if (id < sectors) fat.push(id);
    }
  }
  collectFAT(header,76,512);
  let extension = header.getUint32(68,true);
  const count = header.getUint32(72,true);
  const tablesNeeded = Math.max(0, Math.ceil((fatCount - 109) / (entriesPerFAT - 1)));
  if (count > sectors || count < tablesNeeded) return false;
  const seen = new Set();
  for (let i=0; i<tablesNeeded; i++) {
    if (extension >= sectors || seen.has(extension)) return false;
    seen.add(extension);
    const table = await sector(extension);
    collectFAT(table,0,bytes-4);
    extension = table.getUint32(bytes-4,true);
  }
  if (fat.length !== fatCount) return false;
  const directory = new Uint8Array(sectors);
  const fatPages = new Array(fatCount);
  let id = header.getUint32(48,true);
  while (id < sectors && !directory[id]) {
    directory[id] = 1;
    const index = Math.floor(id / entriesPerFAT);
    if (index >= fatCount) return false;
    fatPages[index] ??= await sector(fat[index]);
    id = fatPages[index].getUint32((id % entriesPerFAT)*4,true);
  }
  if (id !== 0xfffffffe) return false;

  // Scan each marked sector once. Fixed-size windows keep a fragmented directory from
  // issuing a separate asynchronous read for every 512 bytes.
  const names = {doc:['WordDocument'],xls:['Workbook','Book'],ppt:['PowerPoint Document']}[ext];
  const decoder = new TextDecoder('utf-16le');
  const windowSectors = 256 * 1024 / bytes;
  let first = directory.indexOf(1);
  while (first >= 0) {
    signal?.throwIfAborted();
    const end = Math.min(first + windowSectors, sectors);
    const last = directory.lastIndexOf(1,end - 1);
    const page = new DataView(await blob.slice((first + 1)*bytes,(last + 2)*bytes).arrayBuffer());
    for (let sectorId=first; sectorId<=last; sectorId++) {
      if (!directory[sectorId]) continue;
      const base = (sectorId - first)*bytes;
      for (let i=base; i<base+bytes; i+=128) {
        const size = page.getUint16(i+64,true);
        if (page.getUint8(i+66) !== 2 || size < 4 || size > 64 || size % 2) continue;
        const name = decoder.decode(new Uint8Array(page.buffer,i,size-2));
        if (names.includes(name) && page.getUint32(i+120,true) > 0) return true;
      }
    }
    first = directory.indexOf(1,end);
  }
  return false;
}

function textHeader(data) {
  const encoding = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' :
    data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(data);
}
function looksLikeHTML(head) {
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*)*<(?:!doctype\s+html\b|html\b|head\b|body\b|script\b)/i.test(head);
}
async function isTextAttachment(blob, ext) {
  const mime = blob.type.split(';')[0].trim().toLowerCase();
  const generic = ['', 'text/plain','application/octet-stream','binary/octet-stream'];
  const declared = ext === 'csv' ? ['text/csv','application/csv','text/x-csv','application/vnd.ms-excel'] :
    ext === 'md' ? ['text/markdown','text/x-markdown'] : [];
  if (!generic.includes(mime) && !declared.includes(mime)) return false;
  const head = textHeader(new Uint8Array(await blob.slice(0,8192).arrayBuffer()));
  return !/[\u0000-\u0008\u000e-\u001f]/.test(head) && !looksLikeHTML(head);
}

async function validateFile(blob, ext, signal) {
  const data = new Uint8Array(await blob.slice(0,8192).arrayBuffer());
  const view = new DataView(data.buffer);
  const head = textHeader(data);
  if (webpageType(blob.type.split(';')[0]) || looksLikeHTML(head)) return false;
  if (ext === 'svg') {
    return /^\s*(?:(?:<\?xml\b[^?]*\?>|<!--[^]*?-->|<!DOCTYPE\s+svg\b[^>]*>)\s*)*<svg(?=[\s/>])/.test(head);
  }
  if (ext === 'rar') return data.length >= 8 && view.getUint32(0) === 0x52617221 && view.getUint16(4) === 0x1a07 &&
    (data[6] === 0 || (data[6] === 1 && data[7] === 0));
  if (ext === 'md') return isTextAttachment(blob,ext);
  if (ext === 'json') {
    // Save larger JSON as data without constructing a second, potentially much larger object tree.
    if (blob.size > 1024*1024) return /^\s*(?:[\[{"\d-]|null\b|true\b|false\b)/.test(head) && !head.includes('\u0000');
    try { JSON.parse((await blob.text()).replace(/^\uFEFF/,'')); return true; } catch { return false; }
  }
  if (ext === '7z') {
    if (data.length < 32 || view.getUint32(0) !== 0x377abcaf || view.getUint16(4) !== 0x271c) return false;
    let crc = 0xffffffff;
    for (const b of data.subarray(12,32)) {
      crc ^= b;
      for (let bit=0;bit<8;bit++) crc = (crc>>>1)^((crc & 1) ? 0xedb88320 : 0);
    }
    return ((~crc)>>>0) === view.getUint32(8,true) &&
      32n + view.getBigUint64(12,true) + view.getBigUint64(20,true) <= BigInt(blob.size);
  }
  if (ext === 'psd') {
    return data.length >= 40 && view.getUint32(0) === 0x38425053 && view.getUint16(4) === 1 &&
      data.subarray(6,12).every(b=>b===0) && view.getUint16(12)>0 && view.getUint16(12)<=56 &&
      [view.getUint32(14),view.getUint32(18)].every(n=>n>0 && n<=30000) && [1,8,16,32].includes(view.getUint16(22));
  }
  if (ext === 'epub') {
    return data.length >= 58 && view.getUint32(0) === 0x504b0304 && view.getUint16(8,true) === 0 &&
      view.getUint16(26,true) === 8 && view.getUint16(28,true) === 0 &&
      new TextDecoder().decode(data.subarray(30,58)) === 'mimetypeapplication/epub+zip' && await hasZipDirectory(blob,ext,signal);
  }
  // The author explicitly named this attachment. Keep its bytes, without rendering or executing it.
  return true;
}

async function validateDocument(blob, ext, signal) {
  let valid;
  if (ext === 'pdf') {
    const head = await blob.slice(0,96).text();
    const tail = await blob.slice(-4096).text();
    valid = /^\s*%PDF-\d\.\d\b/.test(head) && tail.includes('%%EOF');
  } else if (Object.hasOwn(officeParts,ext)) {
    valid = await hasZipDirectory(blob,ext,signal);
  } else if (ext === 'txt' || ext === 'csv') {
    valid = await isTextAttachment(blob,ext);
  } else {
    valid = await hasLegacyOfficeStream(blob,ext,signal);
  }
  if (!valid) throw new Error('响应内容与 ' + ext.toUpperCase() + ' 文档不符，可能返回了网页或不完整的附件。');
}

// options.scope (temp-store.js) lets videos, documents, audio and attachments spill to temporary files
// up to 4 GiB. The returned blob may live in them until the caller disposes the scope. Images, and
// callers without a scope such as 做同款, stay in memory under the old limits.
export async function exportMedia(item, options) {
  if (item.kind === 'image') return makeImage(item,options);
  if (item.kind === 'video') return {blob:await makeVideo(item,options), ext:'mp4'};
  const ext = item.format;
  if (item.kind === 'file') {
    if (!safeFileExtension(ext) || (!['epub','7z','psd','svg','rar','md','json'].includes(ext) &&
        !item.sourceName?.toLowerCase().endsWith('.'+ext))) throw Error('附件没有可用的文件名。');
    const blob = await readBlob(item.url,options,'附件',MEMORY_MIB);
    if (!await validateFile(blob,ext,options.signal)) throw Error('响应与所选附件不符，或返回了网页。');
    options.signal?.throwIfAborted(); options.onProgress?.(1);
    return {blob:blob.slice(0,blob.size,'application/octet-stream'),ext};
  }
  if (item.kind === 'archive' && ext === 'zip') {
    const blob = await readBlob(item.url,options,'压缩包',MEMORY_MIB);
    if (!await hasZipDirectory(blob,ext,options.signal)) throw Error('响应不是完整的 ZIP 压缩包。');
    options.signal?.throwIfAborted(); options.onProgress?.(1);
    return {blob:blob.slice(0,blob.size,'application/zip'),ext};
  }
  const audio = item.kind === 'audio';
  if ((!audio && item.kind !== 'document') || !Object.hasOwn(audio ? audioTypes : documentTypes,ext)) {
    throw new Error('暂不支持这个文件格式。');
  }
  const blob = await readBlob(item.url,options,audio ? '音频' : '文档',MEMORY_MIB);
  if (audio) await validateAudio(blob,ext,options.signal);
  else await validateDocument(blob,ext,options.signal);
  options.signal?.throwIfAborted();
  options.onProgress?.(1);
  return {blob:blob.slice(0,blob.size,audio ? audioTypes[ext][1] : documentTypes[ext]), ext};
}
