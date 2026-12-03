import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { makeImage } from '../extension/image.js';

const samples = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAASCAIAAAC1qksFAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAIUlEQVR4nGNkYPjLQEvAQlPTRy0YtWDUglELRi0YtQAKALCEAUP9a4idAAAAAElFTkSuQmCC',
  jpg: '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjExLjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABwEBAQEAAAAAAAAAAAAAAAAAAAUHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAEgAgAwESAAISAAMSAP/aAAwDAQACEQMRAD8Ajg34SgAAAAAAAAAAAAAB/9k=',
  gif: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  webp: 'UklGRoQAAABXRUJQVlA4WAoAAAACAAAAHwAAEQAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAB8AABEAAMgAAAJWUDhMDwAAAC8fQAQABxDR/v4HIqL/AQBBTk1GKAAAAAAAAAAAAB8AABEAAMgAAABWUDhMDwAAAC8fQAQABxDlj/4HIqL/AQA=',
};
const item = { url: 'https://media.example.test/attachment' };
function exportResponse(response, options) {
  return makeImage(item, { fetchMedia: async () => response, ...options });
}
for (const [ext, base64] of Object.entries(samples)) {
  const bytes = Buffer.from(base64, 'base64');
  // The server's MIME label can be wrong; magic bytes identify the file.
  const progress = [];
  const output = await exportResponse(new Response(bytes, { headers: { 'Content-Type': 'text/html' } }), {
    onProgress: value => progress.push(value)
  });
  assert.equal(output.ext, ext);
  assert.equal(output.original, undefined);
  assert.deepEqual(Buffer.from(await output.blob.arrayBuffer()), bytes);
  assert.equal(progress.at(-1), 1);
}
const oversized = Buffer.from(samples.png, 'base64');
oversized.writeUInt32BE(60000, 16);
oversized.writeUInt32BE(60000, 20);
await assert.rejects(() => exportResponse(new Response(oversized)), /64 兆像素/);
await assert.rejects(() => exportResponse(new Response('login', { headers: { 'Content-Type': 'image/png' } })), /不是支持的图片/);
await assert.rejects(() => exportResponse(new Response(null, { status: 403 })), /403/);
await assert.rejects(() => exportResponse(new Response('x', { headers: { 'Content-Length': 97 * 1024 ** 2 } })), /96 MiB/);
await assert.rejects(() => makeImage(item, { signal: AbortSignal.abort(), fetchMedia: () => assert.fail() }), /abort/i);
if (process.platform === 'darwin') {
  const dir = await mkdtemp(join(tmpdir(),'shizhen-image-'));
  try {
    const source = join(dir,'sample.png');
    await writeFile(source,Buffer.from(samples.png,'base64'));
    for (const ext of ['bmp','tiff','heic']) {
      const path = join(dir,'sample.'+ext);
      execFileSync('sips',['-s','format',ext,source,'--out',path],{stdio:'pipe'});
      const bytes = await readFile(path);
      const result = await exportResponse(new Response(bytes));
      assert.equal(result.ext,ext);
      assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),bytes);
      execFileSync('qlmanage',['-t','-s','128','-o',dir,path],{stdio:'pipe',timeout:15000});
      assert.ok((await readFile(path+'.png')).length>100);
    }
    console.log('BMP, TIFF and HEIC kept their original bytes and produced macOS Quick Look thumbnails.');
  } finally { await rm(dir,{recursive:true,force:true}); }
}
console.log('Image checks passed: byte-preserving JPEG/PNG/GIF/animated WebP, content sniffing, oversized input, HTTP error and cancellation.');
