import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {endianness, tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

async function request(host, origin, env, message) {
  const proc = spawn(process.execPath, [host, origin, origin], {
    env, timeout:5000, stdio:['pipe', 'pipe', 'inherit']
  });
  const closed = once(proc, 'close');
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  new DataView(header.buffer, header.byteOffset, 4).setUint32(0, body.length, endianness() === 'LE');
  proc.stdin.write(Buffer.concat([header, body]));
  let reply = Buffer.alloc(0);
  for await (const chunk of proc.stdout) {
    reply = Buffer.concat([reply, chunk]);
    if (reply.length < 4) continue;
    const size = new DataView(reply.buffer, reply.byteOffset, 4).getUint32(0, endianness() === 'LE');
    if (reply.length >= 4 + size) proc.stdin.end();
  }
  const [code] = await closed;
  assert.equal(code, 0, host);
  assert.ok(reply.length > 4, host);
  return JSON.parse(reply.subarray(4));
}

test('独立连接器 ZIP 解压后能查询账号状态并读取已保存素材', async t => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), 'shizhen-connectors-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const {version} = JSON.parse(await readFile(join(root, 'package.json')));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(python, ['scripts/package.py', '--connectors', '--output-dir', dir], {cwd:root});
  await writeFile(join(dir, 'package.json'), '{"type":"commonjs"}');
  const bundle = join(dir, 'bundle');
  execFileSync(python, ['-m', 'zipfile', '-e', join(dir, 'shizhen-connectors-' + version + '.zip'), bundle]);

  const env = {...process.env, HOME:dir, USERPROFILE:dir, XDG_DATA_HOME:dir, LOCALAPPDATA:dir};
  const origin = 'chrome-extension://' + 'a'.repeat(32) + '/';
  assert.deepEqual(await request(join(bundle, 'native/bridge.mjs'), origin, env, {action:'status'}),
    {ok:true, result:{connected:false}});

  const downloads = join(dir, '拾帧');
  await mkdir(downloads);
  const file = join(downloads, 'manual.pdf');
  await copyFile(join(root, 'tests/fixtures/manual.pdf'), file);
  const {size} = await stat(file);
  const reply = await request(join(bundle, 'native/publish-bridge.mjs'), origin, env,
    {seq:1, action:'remix-open', path:file, size});
  assert.equal(reply.seq, 1);
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.name, basename(file));
  assert.equal(reply.result.size, size);
  assert.ok(reply.result.id);
});
