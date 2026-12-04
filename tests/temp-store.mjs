import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, before, test} from 'node:test';
import {until} from './support/toolbar.mjs';

// The spill path needs OPFS, so these checks run inside a real extension page.
const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const types = {mp4:'video/mp4', m4a:'audio/mp4', m3u8:'application/vnd.apple.mpegurl', ts:'video/mp2t',
  pdf:'application/pdf', txt:'text/plain; charset=utf-8'};
const held = new Set(), missing = new Set(), holds = new Set();
const notes = Buffer.from('拾帧临时文件测试 0123456789 abcdefghij\n'.repeat(220_000));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
let dir, server, context, page;

function ff(...args) {
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args], {cwd:join(dir, 'www')});
}
async function probe(base64, name) {
  const file = join(dir, name);
  await writeFile(file, Buffer.from(base64, 'base64'));
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
}
function assertPlayable(info, width, duration) {
  assert.deepEqual(info.streams.map(s => s.codec_name).sort(), ['aac', 'h264']);
  assert.equal(info.streams.find(s => s.codec_type === 'video').width, width);
  assert.ok(Number(info.format.duration) > duration, 'duration ' + info.format.duration);
}
const run = (fn, arg) => page.evaluate(fn, arg);

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shizhen-temp-store-'));
  await mkdir(join(dir, 'www', 'hls'), {recursive:true});
  await mkdir(join(dir, 'www', 'noise'));
  await writeFile(join(dir, 'www', 'notes.txt'), notes);
  await copyFile(new URL('./fixtures/manual.pdf', import.meta.url), join(dir, 'www', 'manual.pdf'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=10:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '5', '-c:a', 'aac', '-shortest', 'clip.mp4');
  ff('-i', 'clip.mp4', '-map', '0:v', '-c', 'copy', 'video.mp4');
  ff('-i', 'clip.mp4', '-map', '0:a', '-c', 'copy', 'audio.m4a');
  ff('-i', 'clip.mp4', '-c', 'copy', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_filename', 'hls/seg%d.ts', 'hls/index.m3u8');
  // Noise keeps each segment near 2.5 MB, so the MP4 writer flushes output before the last segment arrives.
  ff('-f', 'lavfi', '-i', 'nullsrc=s=640x360:r=10:d=4,geq=random(1)*255:128:128', '-f', 'lavfi', '-i', 'sine=duration=4',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-g', '10', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'noise.mp4');
  ff('-i', 'noise.mp4', '-c', 'copy', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_filename', 'noise/part%d.ts', 'noise/index.m3u8');
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const name = decodeURIComponent(url.pathname.slice(1));
    let bytes;
    try {
      if (missing.has(name)) throw Error('missing');
      bytes = await readFile(join(dir, 'www', name));
    } catch { res.writeHead(404, {'Access-Control-Allow-Origin':'*'}).end(); return; }
    const headers = {'Content-Type':types[name.split('.').pop()] || 'application/octet-stream',
      'Access-Control-Allow-Origin':'*', 'Cache-Control':'no-store'};
    // ?chunked hides the size, as servers that stream without Content-Length do.
    if (!url.searchParams.has('chunked')) headers['Content-Length'] = bytes.length;
    res.writeHead(200, headers);
    if (!held.has(name)) { res.end(bytes); return; }
    // A held transfer stops halfway until the client gives up, like a stalled CDN.
    res.write(bytes.subarray(0, bytes.length >> 1));
    holds.add(res);
    res.once('close', () => holds.delete(res));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = join(dir, 'profile');
  await mkdir(profile);
  context = await chromium.launchPersistentContext(profile, {
    executablePath:process.env.CHROME_BIN || undefined, channel:process.env.CHROME_BIN ? undefined : 'chromium',
    headless:true, ignoreDefaultArgs:['--disable-extensions'], args:['--enable-unsafe-extension-debugging'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path:extension});
  page = context.pages()[0];
  // Any extension page shares the OPFS of the offscreen document. Without a job hash this page stays idle.
  await page.goto('chrome-extension://' + id + '/download.html');
  await page.evaluate(async base => {
    const store = await import('./temp-store.js');
    globalThis.T = {
      base, store, resource:await import('./resource.js'), video:await import('./video.js'),
      fetchMedia:(url, init) => fetch(url, init),
      async list() {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('shizhen-temp', {create:true});
        const names = [];
        for await (const name of folder.keys()) names.push(name);
        return names.sort();
      },
      // Records how the export used each temp file: inputs append, the MP4 output writes at offsets.
      watched() {
        const scope = store.tempScope(), files = [];
        return {files, dispose:() => scope.dispose(), async create(expected) {
          const file = await scope.create(expected);
          const entry = {name:file.name, writes:0, positional:0};
          files.push(entry);
          const write = file.write.bind(file), writeAt = file.writeAt.bind(file);
          file.write = data => (entry.writes++, write(data));
          file.writeAt = (position, data) => (entry.positional++, writeAt(position, data));
          return file;
        }};
      },
      async digest(blob) {
        return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
          .map(b => b.toString(16).padStart(2, '0')).join('');
      },
      async base64(blob) { return new Uint8Array(await blob.arrayBuffer()).toBase64(); },
      readable:blob => blob.arrayBuffer().then(() => 'readable', error => error.name),
      outcome:promise => promise.then(() => 'saved', error => error.name + ': ' + error.message),
    };
  }, 'http://127.0.0.1:' + server.address().port + '/');
});

after(async () => {
  for (const res of holds) res.destroy();
  await context?.close();
  server?.closeAllConnections();
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  if (dir) await rm(dir, {recursive:true, force:true});
});

test('临时文件支持顺序与定位写入，作用域释放后文件和快照都失效', async () => {
  const result = await run(async () => {
    const scope = T.store.tempScope();
    const small = await scope.create(16);
    await small.write(new Uint8Array([1, 2, 3]));
    await small.write(new Uint8Array([4]));
    await small.writeAt(8, new Uint8Array([9, 9]));
    const smallFile = await small.close();
    // More than one 4 MiB batch, written as separate 1 MiB parts.
    const large = await scope.create(5 * 1024 * 1024);
    for (let i = 0; i < 5; i++) await large.write(new Uint8Array(1024 * 1024).fill(i + 1));
    const largeView = new Uint8Array(await (await large.close()).arrayBuffer());
    const open = await scope.create();
    await open.write(new Uint8Array(8));
    const during = await T.list();
    const smallBytes = [...new Uint8Array(await smallFile.arrayBuffer())];
    await scope.dispose();
    const alone = await T.store.createTempFile();
    await alone.write(new Uint8Array(3));
    const aloneBefore = await T.list();
    await alone.remove();
    return {smallBytes, largeSize:largeView.length, samples:[largeView[0], largeView[1048576], largeView[4 * 1048576 + 5]],
      during, after:await T.list(), snapshot:await T.readable(smallFile), late:await T.outcome(scope.create()),
      aloneBefore, aloneAfter:await T.list()};
  });
  assert.deepEqual(result.smallBytes, [1, 2, 3, 4, 0, 0, 0, 0, 9, 9]);
  assert.equal(result.largeSize, 5 * 1024 * 1024);
  assert.deepEqual(result.samples, [1, 2, 5]);
  assert.equal(result.during.filter(name => name.endsWith('.tmp')).length, 3);
  assert.ok(result.during.some(name => name.endsWith('.crswap')), 'an open writer uses a swap file');
  assert.deepEqual(result.after, []);
  assert.equal(result.snapshot, 'NotFoundError');
  assert.match(result.late, /^AbortError/);
  assert.equal(result.aloneBefore.length, 2);
  assert.deepEqual(result.aloneAfter, []);
});

test('清理旧文件时保留较新的文件和其他页面正在写入的文件', async () => {
  const result = await run(async () => {
    const open = await T.store.createTempFile();
    await open.write(new Uint8Array(4));
    const closed = await T.store.createTempFile();
    await closed.write(new Uint8Array(4));
    await closed.close();
    await new Promise(resolve => setTimeout(resolve, 60));
    const recent = await T.store.sweepTemp();
    const afterRecent = await T.list();
    const stale = await T.store.sweepTemp(20);
    const afterStale = await T.list();
    await open.remove();
    return {open:open.name, closed:closed.name, recent, afterRecent, stale, afterStale, final:await T.list()};
  });
  assert.equal(result.recent, 0);
  assert.ok(result.afterRecent.includes(result.closed));
  assert.equal(result.stale, 1);
  assert.deepEqual(result.afterStale.filter(name => !name.endsWith('.crswap')), [result.open]);
  assert.deepEqual(result.final, []);
});

test('磁盘空间不足时在创建临时文件前给出中文提示', async () => {
  const result = await run(async () => {
    const MIB = 1024 * 1024;
    navigator.storage.estimate = async () => ({quota:160 * MIB, usage:100 * MIB});
    try {
      const scope = T.store.tempScope();
      const create = await T.outcome(scope.create(50 * MIB));
      const job = await T.outcome(T.resource.exportMedia({kind:'document', format:'txt', url:T.base + 'notes.txt'},
        {fetchMedia:T.fetchMedia, scope, spillAt:MIB}));
      const files = await T.list();
      await scope.dispose();
      return {create, job, files};
    } finally { delete navigator.storage.estimate; }
  });
  assert.equal(result.create, 'Error: 磁盘空间不足，暂存这个文件约需 50 MiB。请清理磁盘后重试。');
  assert.equal(result.job, 'Error: 磁盘空间不足，暂存这个文件约需 ' + Math.ceil(notes.length / 1024 ** 2) + ' MiB。请清理磁盘后重试。');
  assert.deepEqual(result.files, []);
});

test('超过阈值的文档写入临时文件，原样导出并在释放后删除', async () => {
  const result = await run(async () => {
    const scope = T.watched(), progress = [];
    const declared = await T.resource.exportMedia({kind:'document', format:'txt', url:T.base + 'notes.txt'},
      {fetchMedia:T.fetchMedia, scope, spillAt:1024 * 1024, onProgress:fraction => progress.push(fraction)});
    const during = await T.list();
    const streamed = await T.resource.exportMedia({kind:'document', format:'txt', url:T.base + 'notes.txt?chunked'},
      {fetchMedia:T.fetchMedia, scope, spillAt:1024 * 1024});
    const pdf = await T.resource.exportMedia({kind:'document', format:'pdf', url:T.base + 'manual.pdf'},
      {fetchMedia:T.fetchMedia, scope, spillAt:512});
    const out = {type:declared.blob.type, size:declared.blob.size, during, progress:progress.at(-1),
      declared:await T.digest(declared.blob), streamed:await T.digest(streamed.blob), pdf:await T.base64(pdf.blob), pdfType:pdf.blob.type};
    await scope.dispose();
    return {...out, files:scope.files, after:await T.list(), gone:await T.readable(declared.blob)};
  });
  assert.equal(result.type, 'text/plain');
  assert.equal(result.size, notes.length);
  assert.equal(result.declared, sha256(notes));
  assert.equal(result.streamed, sha256(notes));
  assert.deepEqual(Buffer.from(result.pdf, 'base64'), await readFile(new URL('./fixtures/manual.pdf', import.meta.url)));
  assert.equal(result.pdfType, 'application/pdf');
  assert.equal(result.during.length, 1);
  assert.equal(result.progress, 1);
  assert.equal(result.files.length, 3);
  assert.ok(result.files.every(file => file.writes > 0 && !file.positional));
  assert.deepEqual(result.after, []);
  assert.equal(result.gone, 'NotFoundError', 'the exported blob must be backed by the removed temp file');
});

test('落盘的文档仍受磁盘上限约束，失败或取消时立即删除临时文件', async () => {
  const limits = await run(async () => {
    const scope = T.store.tempScope();
    const options = {fetchMedia:T.fetchMedia, scope, spillAt:1024 * 1024, diskLimit:4 * 1024 * 1024};
    const declared = await T.outcome(T.resource.exportMedia({kind:'document', format:'txt', url:T.base + 'notes.txt'}, options));
    const streamed = await T.outcome(T.resource.exportMedia({kind:'document', format:'txt', url:T.base + 'notes.txt?chunked'}, options));
    const left = await T.list();
    await scope.dispose();
    return {declared, streamed, left};
  });
  assert.equal(limits.declared, 'Error: 文档超过 4 MiB，无法在浏览器内安全保存。');
  assert.equal(limits.streamed, 'Error: 文档超过 4 MiB，无法在浏览器内安全保存。');
  assert.deepEqual(limits.left, []);

  held.add('notes.txt');
  try {
    await run(() => {
      globalThis.job = {controller:new AbortController(), scope:T.store.tempScope()};
      job.result = T.outcome(T.resource.exportMedia({kind:'document', format:'txt', url:T.base + 'notes.txt'},
        {fetchMedia:T.fetchMedia, scope:job.scope, spillAt:1024 * 1024, signal:job.controller.signal}));
    });
    await until(() => run(async () => (await T.list()).length > 0), 'document spills to disk');
    const cancelled = await run(async () => {
      job.controller.abort();
      const outcome = await job.result, left = await T.list();
      await job.scope.dispose();
      return {outcome, left};
    });
    assert.match(cancelled.outcome, /^AbortError/);
    assert.deepEqual(cancelled.left, []);
  } finally { held.delete('notes.txt'); }
});

test('直连 MP4 与分离音轨的输入超过阈值后落盘，输出经定位写入临时文件', async () => {
  const result = await run(async () => {
    const scope = T.watched(), progress = [];
    const single = await T.video.makeVideo({url:T.base + 'clip.mp4'},
      {fetchMedia:T.fetchMedia, scope, spillAt:16 * 1024, onProgress:fraction => progress.push(fraction)});
    const left = await T.list();
    const split = await T.video.makeVideo({url:T.base + 'video.mp4', audioUrl:T.base + 'audio.m4a'},
      {fetchMedia:T.fetchMedia, scope, spillAt:16 * 1024});
    const out = {type:single.type, left, single:await T.base64(single), split:await T.base64(split),
      progress:Math.max(...progress), files:scope.files.map(({writes, positional}) => ({writes, positional}))};
    await scope.dispose();
    return {...out, after:await T.list(), gone:await T.readable(single)};
  });
  assert.equal(result.type, 'video/mp4');
  // One spilled input and one output, then two spilled inputs and one output.
  assert.deepEqual(result.files.map(file => file.positional > 0), [false, true, false, false, true]);
  assert.ok(result.files.every(file => file.writes > 0 || file.positional > 0));
  assert.equal(result.left.length, 1, 'only the finished output stays until the caller saves it');
  assert.ok(result.progress > 0.5, 'progress reaches the conversion half');
  assertPlayable(await probe(result.single, 'single.mp4'), 320, 2.5);
  assertPlayable(await probe(result.split, 'split.mp4'), 320, 2.5);
  assert.deepEqual(result.after, []);
  assert.equal(result.gone, 'NotFoundError');
});

test('HLS 播放列表留在内存，每个分片写入各自的临时文件', async () => {
  const result = await run(async () => {
    const scope = T.watched();
    const blob = await T.video.makeVideo({url:T.base + 'hls/index.m3u8'}, {fetchMedia:T.fetchMedia, scope, spillAt:4 * 1024});
    const out = {left:await T.list(), data:await T.base64(blob), files:scope.files.map(({writes, positional}) => ({writes, positional}))};
    await scope.dispose();
    return {...out, after:await T.list()};
  });
  const inputs = result.files.filter(file => !file.positional);
  assert.equal(inputs.length, 3, 'three segments, three temp files');
  assert.equal(result.files.length - inputs.length, 1);
  assert.equal(result.left.length, 1);
  assertPlayable(await probe(result.data, 'hls.mp4'), 320, 2.5);
  assert.deepEqual(result.after, []);
});

test('视频超出上限、分片失败或取消后不留下临时文件', async () => {
  const failures = await run(async () => {
    const scope = T.watched();
    // Without Content-Length the size is only known while streaming, after the input already spilled.
    const oversized = await T.outcome(T.video.makeVideo({url:T.base + 'noise.mp4?chunked'},
      {fetchMedia:T.fetchMedia, scope, spillAt:1024 * 1024, diskLimit:4 * 1024 * 1024}));
    const afterOversized = await T.list();
    await scope.dispose();
    return {oversized, afterOversized, spilledBefore:scope.files.length};
  });
  assert.equal(failures.oversized, 'Error: 视频过大：本地转换支持总输入和输出各 4 MiB 以内。');
  assert.equal(failures.spilledBefore, 1, 'the input spilled before it went over the limit');
  assert.deepEqual(failures.afterOversized, []);

  missing.add('noise/part3.ts');
  try {
    const broken = await run(async () => {
      const scope = T.watched();
      const outcome = await T.outcome(T.video.makeVideo({url:T.base + 'noise/index.m3u8'},
        {fetchMedia:T.fetchMedia, scope, spillAt:1024 * 1024}));
      const left = await T.list();
      await scope.dispose();
      return {outcome, left, output:scope.files.some(file => file.positional > 0)};
    });
    assert.match(broken.outcome, /HTTP 404/);
    assert.ok(broken.output, 'the MP4 output had started on disk');
    assert.deepEqual(broken.left, []);
  } finally { missing.delete('noise/part3.ts'); }

  for (const [name, url] of [['noise/part3.ts', 'noise/index.m3u8'], ['clip.mp4', 'clip.mp4']]) {
    held.add(name);
    try {
      await run(url => {
        const scope = T.watched();
        globalThis.job = {controller:new AbortController(), scope};
        job.result = T.outcome(T.video.makeVideo({url:T.base + url},
          {fetchMedia:T.fetchMedia, scope, spillAt:16 * 1024, signal:job.controller.signal}));
      }, url);
      const busy = url.endsWith('.m3u8') ? 'scope.files.some(file => file.positional > 0)' : 'scope.files.length > 0';
      await until(() => page.evaluate('(async () => { const scope = job.scope; return ' + busy + ' && (await T.list()).length > 0; })()'),
        'video spills before cancellation: ' + url);
      const cancelled = await run(async () => {
        job.controller.abort();
        const outcome = await job.result, left = await T.list();
        await job.scope.dispose();
        return {outcome, left};
      });
      // Callers tell cancellation from failure by their own signal, so only the cleanup matters here.
      assert.notEqual(cancelled.outcome, 'saved', url);
      assert.deepEqual(cancelled.left, [], url);
    } finally { held.delete(name); }
  }
});
