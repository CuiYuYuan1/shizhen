import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {exportMedia} from '../extension/resource.js';
import {readBlob} from '../extension/read-blob.js';
import {resourceFromLink,normalizedItem,resourceFilename} from '../extension/shared.js';
import {tempScope} from '../extension/temp-store.js';

const dir = await mkdtemp(join(tmpdir(),'shizhen-files-'));
function run(program,args) {
  execFileSync(program,args,{cwd:dir,stdio:'pipe',timeout:45000});
}
function request(kind,format,response,signal) {
  return exportMedia({kind,format,url:'https://files.example.test/read'}, {fetchMedia:async()=>response,signal});
}
async function check(file,kind,format) {
  const input = await readFile(kind === 'audio' ? join(dir,file) : new URL('fixtures/'+file,import.meta.url));
  const bytes = file.endsWith('.gz') ? gunzipSync(input) : input;
  const output = await request(kind,format,new Response(bytes, {headers:{'Content-Type':'application/octet-stream'}}));
  assert.equal(output.ext,format);
  assert.deepEqual(Buffer.from(await output.blob.arrayBuffer()),bytes);
  return bytes;
}
try {
  await check('manual.pdf','document','pdf');
  await check('legacy.doc','document','doc');
  await check('notes.docx','document','docx');
  const xls = await check('legacy.xls','document','xls');
  const xlsx = await check('budget.xlsx','document','xlsx');
  await check('slides.ppt.gz','document','ppt');
  const pptx = await check('slides.pptx','document','pptx');
  await assert.rejects(request('document','ppt',new Response(xls)),/文档不符/);
  await assert.rejects(request('document','pptx',new Response(xlsx)),/文档不符/);
  await assert.rejects(request('document','xlsx',new Response(pptx)),/文档不符/);
  const archive = await request('archive','zip',new Response(pptx));
  assert.deepEqual(Buffer.from(await archive.blob.arrayBuffer()),pptx);
  const emptyZip = Buffer.alloc(22); emptyZip.writeUInt32LE(0x06054b50,0);
  assert.equal((await request('archive','zip',new Response(emptyZip))).blob.size,22);
  await assert.rejects(request('archive','zip',new Response(pptx.subarray(0,120))),/ZIP/);
  await assert.rejects(request('archive','zip',new Response('<html>登录</html>')),/ZIP/);
  await check('sample.7z','file','7z');
  await check('sample.epub','file','epub');
  const psd = Buffer.alloc(43); psd.write('8BPS'); psd.writeUInt16BE(1,4);
  psd.writeUInt16BE(3,12); psd.writeUInt32BE(1,14); psd.writeUInt32BE(1,18);
  psd.writeUInt16BE(8,22); psd.writeUInt16BE(3,24); psd[40]=255;
  const savedPsd=await request('file','psd',new Response(psd));
  assert.deepEqual(Buffer.from(await savedPsd.blob.arrayBuffer()),psd);
  await assert.rejects(request('file','epub',new Response(pptx)),/附件不符/);
  await assert.rejects(request('file','7z',new Response(pptx)),/附件不符/);
  await assert.rejects(request('file','psd',new Response('<html>login</html>')),/附件不符/);
  const custom = {kind:'file',format:'projectdata',sourceName:'demo.projectdata',url:'https://files.example.test/opaque'};
  const raw = Buffer.from([0,128,1,254,42]);
  const customExport=await exportMedia(custom,{fetchMedia:async()=>new Response(raw)});
  assert.deepEqual(Buffer.from(await customExport.blob.arrayBuffer()),raw);
  const normalized=normalizedItem(resourceFromLink(custom.url,{name:'演示.projectdata',download:true}));
  assert.equal(resourceFilename('Post',normalized,normalized.format),'拾帧/演示.projectdata');
  assert.throws(()=>normalizedItem({...normalized,format:'exe',sourceName:'test.exe'}));
  assert.equal(resourceFromLink('https://files.example/app.js',{mime:'text/javascript',download:true}),null);
  for (const [format,content,type] of [
    ['svg','<?xml version="1.0"?>\n<!-- sample --> <svg xmlns="http://www.w3.org/2000/svg"><text>Hi</text></svg>','image/svg+xml'],
    ['json','{"value":"example"}','application/json'],['md','# Read me\n原文','text/markdown']
  ]) {
    const actual=await request('file',format,new Response(content,{headers:{'content-type':type}}));
    assert.equal(actual.blob.type,'application/octet-stream');
    assert.equal(await actual.blob.text(),content);
  }
  await assert.rejects(request('file','svg',new Response('<html><svg></svg></html>',{headers:{'content-type':'image/svg+xml'}})),/附件不符/);
  await assert.rejects(request('file','json',new Response('definitely not json')),/附件不符/);
  await assert.rejects(request('file','rar',new Response('no archive')),/附件不符/);
  for (const response of [new Response('please sign in',{headers:{'content-type':'text/html'}}),new Response('<!doctype html><html>sign in</html>')]) {
    await assert.rejects(exportMedia(custom,{fetchMedia:async()=>response}),/附件不符/);
  }
  for (const [format,bytes,type] of [
    ['csv',Buffer.from('\uFEFF列一,列二\r\n"甲,乙",30\r\n'),'text/csv'],
    ['csv',Buffer.from('\uFEFF姓名,值\r\n甲,1','utf16le'),'application/octet-stream'],
    ['txt',Buffer.from('记录\r\n第二行\r\n'),'text/plain; charset=utf-8']
  ]) {
    const original = await request('document',format,new Response(bytes,{headers:{'Content-Type':type}}));
    assert.deepEqual(Buffer.from(await original.blob.arrayBuffer()),bytes);
  }
  for (const ext of ['txt','csv']) {
    await assert.rejects(request('document',ext,new Response('sign in',{headers:{'Content-Type':'text/html'}})),/文档不符/);
    await assert.rejects(request('document',ext,new Response('\uFEFF <!-- generated login --> <!DOCTYPE html><title>Log in</title>')),/文档不符/);
    await assert.rejects(request('document',ext,new Response(xls)),/文档不符/);
  }
  const inflatedFAT = Buffer.from(xls);
  inflatedFAT.writeUInt32LE(0xffffffff,44);
  await assert.rejects(request('document','xls',new Response(inflatedFAT)),/文档不符/);
  const cycle = Buffer.from(xls);
  const sectorSize = 2 ** cycle.readUInt16LE(30);
  const directoryId = cycle.readUInt32LE(48);
  const fatSector = cycle.readUInt32LE(76 + 4 * Math.floor(directoryId / (sectorSize/4)));
  cycle.writeUInt32LE(directoryId,(fatSector+1)*sectorSize + (directoryId % (sectorSize/4))*4);
  await assert.rejects(request('document','xls',new Response(cycle)),/文档不符/);
  await assert.rejects(request('document','doc',new Response(xls)),/文档不符/);
  await assert.rejects(request('document','docx',new Response(xlsx)),/文档不符/);
  await assert.rejects(request('document','xlsx',new Response(xlsx.subarray(0,100))),/文档不符/);
  await assert.rejects(request('document','pdf',new Response('%PDF-1.7\ntruncated')),/文档不符/);
  for (const ext of ['mp3','aac','m4a','flac','wav','ogg','opus']) {
    run('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','sine=duration=0.3','-y','clip.'+ext]);
    await check('clip.'+ext,'audio',ext);
  }
  run('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','sine=duration=0.3','-ac','2','-c:a','vorbis','-strict','experimental','vorbis.ogg']);
  await check('vorbis.ogg','audio','ogg');
  await assert.rejects(request('audio','mp3',new Response(await readFile(join(dir,'clip.aac')))),/音频格式/);
  // Node has no OPFS, so a temp scope keeps the file in memory under the old limit.
  // tests/temp-store.mjs covers the disk path in Chromium.
  const scope = tempScope();
  const kept = await readBlob('https://files.example.test/read',{scope,spillAt:1,fetchMedia:async()=>new Response(xls)},'文档',256);
  assert.ok(!(kept instanceof File));
  assert.deepEqual(Buffer.from(await kept.arrayBuffer()),xls);
  await assert.rejects(exportMedia({kind:'document',format:'pdf',url:'https://files.example.test/read'},{scope,
    fetchMedia:async()=>new Response('x',{headers:{'Content-Length':String(257 * 1024 ** 2)}})}),/文档超过 256 MiB/);
  await scope.dispose();
  for (const [kind,ext] of [['document','pdf'],['audio','wav']]) {
    await assert.rejects(request(kind,ext,new Response('<html><title>Login</title></html>')), /不符/);
    await assert.rejects(request(kind,ext,new Response('x',{status:206,headers:{'Content-Range':'bytes 0-0/1024'}})), /部分文件/);
    await assert.rejects(request(kind,ext,new Response('x',{headers:{'Content-Length':String(257 * 1024 ** 2)}})), /256 MiB/);
    await assert.rejects(request(kind,ext,new Response('x'),AbortSignal.abort()), /abort/i);
  }
  console.log('Original bytes preserved for PDF, DOC, DOCX, XLS, XLSX, MP3, AAC, M4A, FLAC, WAV, Ogg and Opus. Mismatches, error pages, partial/oversized files and cancellation rejected.');
} finally { await rm(dir,{recursive:true,force:true}); }
