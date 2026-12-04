import assert from 'node:assert/strict';
import {access,mkdir,mkdtemp,readFile,readdir,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import test from 'node:test';
import {stagingArea} from '../native/publish-assets.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5Qa0YAAAAASUVORK5CYII=','base64');
async function area(t) {
  const a=await stagingArea();
  t.after(()=>a.close());
  return a;
}

test('分块暂存保持原字节顺序，只有所属工作台可读取完成的句柄',async t=>{
  const a=await area(t), b=await area(t);
  const handle=a.begin('配图.PNG',png.length);
  assert.deepEqual(Object.keys(handle).sort(),['id','kind','name']);
  assert.equal(handle.kind,'image');
  assert.throws(()=>a.get(handle.id),/素材已失效/);
  assert.throws(()=>b.get(handle.id,false),/素材已失效/);
  const first=png.subarray(0,20).toString('base64'),last=png.subarray(20).toString('base64');
  await assert.rejects(b.append(handle.id,0,first),/素材已失效/);
  await assert.rejects(a.append(handle.id,1,first),/偏移/);
  await a.append(handle.id,0,first);
  await assert.rejects(a.finish(handle.id),/不完整/);
  await assert.rejects(a.append(handle.id,0,first),/偏移/);
  await assert.rejects(a.append(handle.id,20,png.toString('base64')),/偏移/);
  await a.append(handle.id,20,last);
  assert.deepEqual(await a.finish(handle.id),handle);
  const staged=a.get(handle.id).path;
  assert.equal(dirname(staged),a.dir);
  assert.deepEqual(await readFile(staged),png);
  assert.equal((await stat(staged)).mode & 0o777,0o600);
  assert.throws(()=>b.get(handle.id),/素材已失效/);
  await assert.rejects(a.append(handle.id,png.length,last),/素材已失效/);
  await a.discard(handle.id);
  await assert.rejects(access(staged),{code:'ENOENT'});
  assert.throws(()=>a.get(handle.id),/素材已失效/);
});

test('拒绝不支持的类型、无效大小、偏移或分块，取消后释放额度并清理部分文件',async t=>{
  const a=await area(t), limit=2*1024**3;
  for(const name of ['report.pdf','../cover.png','path/cover.png','bad\\name.jpg','line\nbreak.png']) {
    assert.throws(()=>a.begin(name,16));
  }
  for(const size of [0,-1,1.5,Infinity,limit+1]) assert.throws(()=>a.begin('video.mp4',size),/上限/);
  const full=a.begin('video.mp4',limit);
  assert.throws(()=>a.begin('photo.webp',1),/上限/);
  await a.discard(full.id);
  const h=a.begin('wrong.jpg',png.length);
  for(const bad of ['', '!!!!', 'A', 'A'.repeat(750004)]) await assert.rejects(a.append(h.id,0,bad),/分块/);
  await a.append(h.id,0,png.toString('base64'));
  await assert.rejects(a.finish(h.id),/内容与扩展名/);
  await a.discard(h.id);
  assert.deepEqual(await readdir(a.dir),[]);
  const partial=a.begin('片段.webm',50);
  await a.append(partial.id,0,'YWJj');
  await a.close();
  await assert.rejects(access(a.dir),{code:'ENOENT'});
});

test('最近保存复制为私有快照，拒绝文件符号链接、越界目录与类型不符的源',async t=>{
  const a=await area(t), root=await mkdtemp(join(tmpdir(),'shizhen-assets-fixture-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const saved=join(root,'拾帧'), elsewhere=join(root,'elsewhere');
  await Promise.all([mkdir(saved),mkdir(elsewhere)]);
  const file=join(saved,'相片.png'), other=join(elsewhere,'other.png');
  await Promise.all([writeFile(file,png),writeFile(other,png)]);
  const h=await a.saved(file);
  const copy=a.get(h.id).path;
  assert.notEqual(copy,file);
  await writeFile(file,'changed after import');
  assert.deepEqual(await readFile(copy),png);
  await assert.rejects(a.saved(other),/目录/);
  const alias=join(saved,'link.png');
  await symlink(other,alias);
  await assert.rejects(a.saved(alias));
  const fake=join(saved,'pretend.mov');
  await writeFile(fake,png);
  await assert.rejects(a.saved(fake),/内容与扩展名/);
  const directory=join(saved,'folder.png');
  await mkdir(directory);
  await assert.rejects(a.saved(directory),/普通媒体文件/);
  assert.equal((await readdir(a.dir)).length,1);
  await a.close();
  assert.deepEqual(await readFile(other),png);
  await assert.rejects(access(copy),{code:'ENOENT'});
  assert.throws(()=>a.get(h.id));
  assert.throws(()=>a.begin('new.png',png.length));
});

test('拒绝已替换为符号链接的保存目录，即使目标也叫拾帧',async t=>{
  const a=await area(t), root=await mkdtemp(join(tmpdir(),'shizhen-folder-fixture-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const original=join(root,'download-location','拾帧'), elsewhere=join(root,'separate-location','拾帧');
  await Promise.all([mkdir(dirname(original),{recursive:true}),mkdir(elsewhere,{recursive:true})]);
  await writeFile(join(elsewhere,'fixture.png'),png);
  await symlink(elsewhere,original);
  await assert.rejects(a.saved(join(original,'fixture.png')));
  assert.deepEqual(await readdir(a.dir),[]);
});

test('工作台按块读回暂存素材以显示预览，拒绝越界位置和未完成的素材',async t=>{
  const a=await area(t);
  const body=Buffer.alloc(512*1024+7,9);body[0]=0x89;
  const handle=a.begin('长图.png',body.length);
  await assert.rejects(a.read(handle.id,0),/素材已失效/);
  for (let offset=0;offset<body.length;offset+=300000) {
    await a.append(handle.id,offset,body.subarray(offset,offset+300000).toString('base64'));
  }
  await assert.rejects(a.finish(handle.id),/不符/);
  const image=a.begin('预览.png',png.length);
  await a.append(image.id,0,png.toString('base64'));
  await a.finish(image.id);
  const first=await a.read(image.id,0);
  assert.deepEqual({offset:first.offset,size:first.size},{offset:0,size:png.length});
  assert.deepEqual(Buffer.from(first.data,'base64'),png);
  assert.equal((await a.read(image.id,png.length)).data,'');
  for (const bad of [-1,png.length+1,1.5]) await assert.rejects(a.read(image.id,bad),/位置无效/);
  await assert.rejects(a.read('missing',0),/素材已失效/);
});
