import assert from 'node:assert/strict';
import {appendFile,mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {remixReader} from '../native/remix-reader.mjs';
import {recentDownloadFile,recordStore} from '../extension/history.js';

test('本地做同款读取固定文件句柄并逐块核对，拒绝不完整、变动、越界或超限的文件',async t=>{
  const root=await mkdtemp(join(tmpdir(),'shizhen-read-recent-')),dir=join(root,'拾帧');
  await mkdir(dir);t.after(()=>rm(root,{recursive:true,force:true}));
  const reader=remixReader();t.after(()=>reader.close());
  const path=join(dir,'manual.pdf'),body=Buffer.alloc(512*1024+12,47);
  await writeFile(path,body);
  const meta=await reader.start(path,body.length);
  assert.equal(meta.name,'manual.pdf');
  await assert.rejects(reader.next(meta.id,2),/中断/);
  const first=await reader.next(meta.id,0),last=await reader.next(meta.id,512*1024);
  assert.deepEqual(Buffer.concat([Buffer.from(first.data,'base64'),Buffer.from(last.data,'base64')]),body);
  await assert.rejects(reader.next(meta.id,0),/中断/);
  const again=await reader.start(path,-1);
  await reader.next(again.id,0);await appendFile(path,'modified');
  await assert.rejects(reader.next(again.id,512*1024),/变化/);
  await assert.rejects(reader.start(path,body.length),/大小/);
  const other=join(root,'manual.pdf');await writeFile(other,'PDF');
  await assert.rejects(reader.start(other),/目录/);
  const link=join(dir,'link.pdf');await symlink(other,link);
  await assert.rejects(reader.start(link));
  const large=join(dir,'huge.pdf');
  const {open}=await import('node:fs/promises');
  const fd=await open(large,'w');await fd.truncate(12*1024**2+1);await fd.close();
  await assert.rejects(reader.start(large),/12 MiB/);
  await assert.rejects(reader.start(join(dir,'other.exe')),/格式/);
});

test('只按下载 ID 打开旧记录，阻止已删除、无痕、未完成或其它扩展的文件',async()=>{
  let privateTab=false;
  const record={downloadId:15,filename:'same.pdf'}, file={id:15,filename:'/saved/拾帧/same.pdf',exists:true,state:'complete'};
  globalThis.chrome={runtime:{id:'self'},extension:{},tabs:{query:async()=>[{incognito:privateTab}]},
    storage:{local:{get:async()=>({[recordStore]:[record]})}},downloads:{search:async({id})=>id===15?[file]:[]}};
  assert.equal(await recentDownloadFile(15),file);
  await assert.rejects(recentDownloadFile(14),/移除/);
  privateTab=true;await assert.rejects(recentDownloadFile(15),/无痕/);privateTab=false;
  for(const changes of [{exists:false},{incognito:true},{state:'interrupted'},{byExtensionId:'other'}]){
    const save={...file};Object.assign(file,changes);
    await assert.rejects(recentDownloadFile(15),/移除/);
    for(const key of Object.keys(changes))delete file[key];
    Object.assign(file,save);
  }
});
