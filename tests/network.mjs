import assert from 'node:assert/strict';
import { mediaNetwork } from '../extension/network.js';

const contacted = [];
const permissionChecks = [];
let failNetwork = false;
let status = 200;
let granted = false;
globalThis.chrome = { permissions: { contains: async options => {
  permissionChecks.push(options);
  return granted;
} } };
globalThis.fetch = async (url, init) => {
  contacted.push({ url, init });
  if (failNetwork) throw new TypeError('Failed to fetch');
  return new Response(null, { status });
};
const origin = 'https://video.example.com';
const player = mediaNetwork({ url: origin + '/master.m3u8', audioUrl: 'https://audio.example.org/a.m4a' });
await player.fetchMedia(new Request(origin + '/part', { headers: { Authorization: 'test', Range: 'bytes=0-127' } }),
  { credentials: 'include', referrerPolicy: 'unsafe-url', redirect: 'follow' });
const { init } = contacted.at(-1);
assert.equal(init.credentials, 'omit');
assert.equal(init.redirect, 'manual');
assert.equal(init.referrerPolicy, 'no-referrer');
assert.equal(init.referrer, '');
assert.deepEqual([...init.headers], [['range', 'bytes=0-127']]);
await player.fetchMedia('https://audio.example.org/sound');
for (const url of ['http://127.0.0.1/x', 'http://[::1]/x', 'http://localhost/x', 'http://169.254.169.254/x',
  'https://metadata.google.internal/x', 'https://another.example.org/x', 'file:///tmp/test', 'https://name:pw@video.example.com/',
  'https://video.example.com:4444/part']) {
  const count = contacted.length;
  await assert.rejects(() => player.fetchMedia(url));
  assert.equal(contacted.length, count);
}
for (const badAudio of ['http://router.local/', 'http://0x7f000001/', 'http://[::ffff:a00:1]/',
  'http://metadata.google.internal./', 'http://instance-data/', 'http://printer.home.arpa/']) {
  assert.throws(() => mediaNetwork({ url: origin+'/v', audioUrl: badAudio }), /内网/);
}
const bluesky = mediaNetwork({ url: 'https://video.bsky.app/watch/playlist.m3u8' });
await bluesky.fetchMedia('https://video.cdn.bsky.app/part.m4s');
await assert.rejects(() => bluesky.fetchMedia('https://video.cdn.bsky.app.evil.test/part'));
await assert.rejects(() => player.fetchMedia(origin+'/post', { method: 'POST' }));
status = 302;
await assert.rejects(() => player.fetchMedia(origin+'/old'), /重定向/);
status = 404;
assert.equal((await player.fetchMedia(origin+'/404')).status, 404);
assert.equal(player.missingOrigin, null);
assert.equal(permissionChecks.length, 0);
failNetwork = true;
await assert.rejects(() => bluesky.fetchMedia('https://video.cdn.bsky.app/part.m4s'), /无法读取/);
assert.equal(bluesky.missingOrigin, null);
await assert.rejects(() => player.fetchMedia('https://audio.example.org/sound'), /无法读取/);
assert.equal(player.missingOrigin, 'https://audio.example.org');
assert.deepEqual(permissionChecks.at(-1), { origins: ['https://audio.example.org/*'] });
granted = true;
const authorized = mediaNetwork({url:origin+'/media'});
await assert.rejects(() => authorized.fetchMedia(origin+'/media'), /无法读取/);
assert.equal(authorized.missingOrigin, null);
const aborted = mediaNetwork({url:origin+'/media'}, AbortSignal.abort());
const lastCount = contacted.length;
await assert.rejects(() => aborted.fetchMedia(origin+'/media'), /abort/i);
assert.equal(contacted.length, lastCount);
// A server that never answers, or stops sending in the middle of a file, must not keep a job forever.
const quick = {responseTimeout:150, idleTimeout:150};
globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true});
});
const silent = mediaNetwork({url:origin+'/media'}, undefined, quick);
let started = Date.now();
await assert.rejects(() => silent.fetchMedia(origin+'/media'), /没有响应/);
assert.ok(Date.now() - started < 2000);
globalThis.fetch = async (url, init) => new Response(new ReadableStream({start(controller) {
  controller.enqueue(new Uint8Array([1,2,3]));
  init.signal.addEventListener('abort', () => controller.error(init.signal.reason), {once:true});
}}), {status:200, headers:{'Content-Type':'video/mp4'}});
const stalled = await mediaNetwork({url:origin+'/media'}, undefined, quick).fetchMedia(origin+'/media');
assert.equal(stalled.headers.get('Content-Type'), 'video/mp4');
started = Date.now();
await assert.rejects(() => stalled.arrayBuffer(), /没有传来数据/);
assert.ok(Date.now() - started < 2000);
// A slow but steady transfer only waits while each read is pending.
globalThis.fetch = async () => {
  let sent = 0;
  return new Response(new ReadableStream({async pull(controller) {
    await new Promise(resolve => setTimeout(resolve, 60));
    if (sent++ < 5) controller.enqueue(new Uint8Array([sent])); else controller.close();
  }}), {status:200});
};
const steady = await mediaNetwork({url:origin+'/media'}, undefined, quick).fetchMedia(origin+'/media');
assert.deepEqual([...new Uint8Array(await steady.arrayBuffer())], [1,2,3,4,5]);
const cancelled = new AbortController();
globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true});
});
const pending = mediaNetwork({url:origin+'/media'}, cancelled.signal, quick).fetchMedia(origin+'/media');
cancelled.abort();
await assert.rejects(pending, /abort/i);
console.log('Network checks passed: selected video and audio, scoped CDN, credentials, private hosts, redirects, HTTP status, optional grants, cancellation, response and idle timeouts.');
