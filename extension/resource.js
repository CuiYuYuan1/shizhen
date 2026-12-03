import {
  ADTS, BlobSource, EncodedPacketSink, FLAC, Input, MP3, MP4, OGG, WAVE
} from './vendor/mediabunny.min.mjs';
import {makeImage} from './image.js';
import {readBlob} from './read-blob.js';
import {makeVideo} from './video.js';

const audioTypes = {
  mp3:[MP3,'audio/mpeg'], m4a:[MP4,'audio/mp4'], aac:[ADTS,'audio/aac'],
  wav:[WAVE,'audio/wav'], flac:[FLAC,'audio/flac'], ogg:[OGG,'audio/ogg'], opus:[OGG,'audio/ogg']
};
const documentTypes = {
  pdf:'application/pdf', doc:'application/msword', xls:'application/vnd.ms-excel',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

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

async function hasOfficeParts(blob, ext, signal) {
  // Read the ZIP central directory without inflating or executing any document contents.
  if (blob.size < 22 || new DataView(await blob.slice(0,4).arrayBuffer()).getUint32(0) !== 0x504b0304) return false;
  const footer = new DataView(await blob.slice(-65557).arrayBuffer());
  let end = footer.byteLength - 22;
  while (end >= 0 && (footer.getUint32(end, true) !== 0x06054b50 ||
         end + 22 + footer.getUint16(end + 20, true) !== footer.byteLength)) end--;
  if (end < 0 || footer.getUint32(end + 4, true) !== 0) return false;
  const entries = footer.getUint16(end + 10,true);
  const length = footer.getUint32(end + 12,true);
  const offset = footer.getUint32(end + 16,true);
  if (!entries || offset + length > blob.size - footer.byteLength + end) return false;
  const directory = new DataView(await blob.slice(offset, offset + length).arrayBuffer());
  const decoder = new TextDecoder();
  const needed = new Set(['[Content_Types].xml', ext === 'docx' ? 'word/document.xml' : 'xl/workbook.xml']);
  let pos = 0;
  for (let i=0; i<entries; i++) {
    signal?.throwIfAborted();
    if (pos + 46 > directory.byteLength || directory.getUint32(pos,true) !== 0x02014b50) return false;
    const nameLength = directory.getUint16(pos + 28,true);
    const next = pos + 46 + nameLength + directory.getUint16(pos + 30,true) + directory.getUint16(pos + 32,true);
    if (next > directory.byteLength) return false;
    if (directory.getUint32(pos + 24,true) > 0 && directory.getUint32(pos + 42,true) < offset) {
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
  const names = ext === 'doc' ? ['WordDocument'] : ['Workbook','Book'];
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

async function validateDocument(blob, ext, signal) {
  let valid;
  if (ext === 'pdf') {
    const head = await blob.slice(0,96).text();
    const tail = await blob.slice(-4096).text();
    valid = /^\s*%PDF-\d\.\d\b/.test(head) && tail.includes('%%EOF');
  } else if (ext === 'docx' || ext === 'xlsx') {
    valid = await hasOfficeParts(blob,ext,signal);
  } else {
    valid = await hasLegacyOfficeStream(blob,ext,signal);
  }
  if (!valid) throw new Error('响应内容与 ' + ext.toUpperCase() + ' 文档不符，可能返回了网页或不完整的附件。');
}

export async function exportMedia(item, options) {
  if (item.kind === 'image') return makeImage(item,options);
  if (item.kind === 'video') return {blob:await makeVideo(item,options), ext:'mp4'};
  const ext = item.format;
  const audio = item.kind === 'audio';
  if ((!audio && item.kind !== 'document') || !Object.hasOwn(audio ? audioTypes : documentTypes,ext)) {
    throw new Error('暂不支持这个文件格式。');
  }
  const blob = await readBlob(item.url,options,audio ? '音频' : '文档',256);
  if (audio) await validateAudio(blob,ext,options.signal);
  else await validateDocument(blob,ext,options.signal);
  options.signal?.throwIfAborted();
  options.onProgress?.(1);
  return {blob:blob.slice(0,blob.size,audio ? audioTypes[ext][1] : documentTypes[ext]), ext};
}
