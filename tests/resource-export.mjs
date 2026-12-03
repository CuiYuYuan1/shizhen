import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exportMedia} from '../extension/resource.js';

const dir = await mkdtemp(join(tmpdir(),'shizhen-files-'));
function run(program,args) {
  execFileSync(program,args,{cwd:dir,stdio:'pipe',timeout:45000});
}
function request(kind,format,response,signal) {
  return exportMedia({kind,format,url:'https://files.example.test/read'}, {fetchMedia:async()=>response,signal});
}
async function check(file,kind,format) {
  const bytes = await readFile(kind === 'document' ? new URL('fixtures/'+file,import.meta.url) : join(dir,file));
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
  for (const [kind,ext] of [['document','pdf'],['audio','wav']]) {
    await assert.rejects(request(kind,ext,new Response('<html><title>Login</title></html>')), /不符/);
    await assert.rejects(request(kind,ext,new Response('x',{status:206,headers:{'Content-Range':'bytes 0-0/1024'}})), /部分文件/);
    await assert.rejects(request(kind,ext,new Response('x',{headers:{'Content-Length':String(257 * 1024 ** 2)}})), /256 MiB/);
    await assert.rejects(request(kind,ext,new Response('x'),AbortSignal.abort()), /abort/i);
  }
  console.log('Original bytes preserved for PDF, DOC, DOCX, XLS, XLSX, MP3, AAC, M4A, FLAC, WAV, Ogg and Opus. Mismatches, error pages, partial/oversized files and cancellation rejected.');
} finally { await rm(dir,{recursive:true,force:true}); }
