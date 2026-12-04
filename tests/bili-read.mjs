import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {biliResponse,biliSource,readBiliRange} from '../extension/bili-read.js';

const post = 'https://www.bilibili.com/video/BV1CuNNzJEsd/';
const url = 'https://sample.bilivideo.com/upgcxcode/83/85/36537698583/36537698583-1-30016.m4s';
const chunk = 1024 * 1024;
// Node has Blob but no FileReader; the injected reader only needs data URLs.
class FileReader {
  readAsDataURL(blob) {
    blob.arrayBuffer().then(bytes => {
      this.result = 'data:application/octet-stream;base64,' + Buffer.from(bytes).toString('base64');
      this.onload();
    }, error => { this.error = error; this.onerror(); });
  }
}

test('Chrome 注入结果的文档标识与投稿上下文可通过任务序列化', () => {
  const source={post,cid:'36537698583',tabId:5,documentId:'D8B2FB994D41DA68D4B279367C09BCFC'};
  assert.deepEqual(biliSource(source),source);
  assert.equal(biliSource({...source,documentId:'not-a-document'}),undefined);
  assert.equal(biliSource({...source,post:'https://www.bilibili.com.evil.example/video/BV1CuNNzJEsd/'}),undefined);
});

test('B 站分块限于已加载的同一投稿及 CID，拒绝错位或不完整响应',async () => {
  let requests = 0;
  const video = {videoWidth:640,duration:21};
  const context = {URL,AbortSignal,Uint8Array,Response,Blob,location:{href:post},document:{querySelector:()=>video},
    performance:{getEntriesByName:name => name===url ? [{}] : []},post,url,cid:'36537698583',chunk};
  const read = () => runInNewContext('('+readBiliRange.toString()+')(post,cid,url,0,chunk,256*chunk)',context);
  context.fetch = async (name,options) => {
    requests++;
    assert.equal(name,url);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Range,'bytes=0-1048575');
    return new Response('test',{status:206,headers:{'Content-Length':4,'Content-Range':'bytes 1-4/5'}});
  };
  assert.match((await read()).error,/字节范围/);
  for (const variant of ['?p=2', 'https://notbili.example/video/BV1CuNNzJEsd/']) {
    context.location.href = new URL(variant,post).href;
    assert.match((await read()).error,/原投稿/);
  }
  context.location.href = post;
  context.cid='123';
  assert.match((await read()).error,/原投稿/);
  context.cid='36537698583'; video.mediaKeys={};
  assert.match((await read()).error,/原投稿/);
  assert.equal(requests,1);
  delete video.mediaKeys;
  context.fetch = async () => new Response('data',{status:206,headers:{'Content-Length':9,'Content-Range':'bytes 0-8/9'}});
  assert.match((await read()).error,/分块不完整/);
  context.fetch = async () => new Response('x',{status:206,headers:{'Content-Length':1,'Content-Range':'bytes 0-0/268435457'}});
  assert.match((await read()).error,/256 MiB/);
});

test('B 站后续分块在自动连播或切换分 P 后继续读取，离开 B 站则停止',async () => {
  const total = 2 * chunk;
  const video = {videoWidth:640,duration:21};
  const context = {URL,AbortSignal,Uint8Array,Response,Blob,FileReader,location:{href:post},
    document:{querySelector:()=>video},performance:{getEntriesByName:name => name===url ? [{}] : []},post,url,cid:'36537698583',chunk};
  context.fetch = async (name,options) => {
    const start = Number(options.headers.Range.match(/bytes=(\d+)-/)[1]);
    return new Response(new Uint8Array(chunk),{status:206,
      headers:{'Content-Length':chunk,'Content-Range':'bytes '+start+'-'+(start+chunk-1)+'/'+total}});
  };
  const read = start => runInNewContext('('+readBiliRange.toString()+')(post,cid,url,'+start+',chunk,256*chunk)',context);
  // Autoplay moved to the next part and the player is between videos; the bound transfer still finishes.
  context.location.href = new URL('?p=2',post).href;
  delete video.videoWidth;
  context.performance.getEntriesByName = () => [];
  const later = await read(chunk);
  assert.equal(later.error,undefined);
  assert.equal(later.total,total);
  assert.match((await read(0)).error,/原投稿/);
  context.location.href = 'https://www.example.com/video/BV1CuNNzJEsd/';
  assert.match((await read(chunk)).error,/B 站标签页/);
  context.location.href = post;
  context.cid = '123';
  assert.match((await read(chunk)).error,/B 站标签页/);
});

test('内容脚本的资源记录补足页面 250 条计时上限之后加载的分块',async () => {
  const video = {videoWidth:640,duration:21};
  const logged = new Set([url]);
  const context = {URL,AbortSignal,Uint8Array,Response,Blob,FileReader,location:{href:post},document:{querySelector:()=>video},
    performance:{getEntriesByName:() => []},post,url,cid:'36537698583',chunk,
    shizhenResourceLog:{has:name => logged.has(name)}};
  context.globalThis = context;
  context.fetch = async () => new Response('x',{status:206,headers:{'Content-Length':1,'Content-Range':'bytes 0-0/1'}});
  const result = await runInNewContext('('+readBiliRange.toString()+')(post,cid,url,0,chunk,256*chunk)',context);
  assert.equal(result.error,undefined);
  logged.clear();
  assert.match((await runInNewContext('('+readBiliRange.toString()+')(post,cid,url,0,chunk,256*chunk)',context)).error,/原投稿/);
});

test('B 站音画数据按范围顺序读取，重复或变化的区块无法完成导出',async () => {
  const total = chunk + 9;
  let starts = [], changed=false;
  globalThis.chrome={runtime:{sendMessage:async ({start}) => {
    starts.push(start);
    return {ok:true,total:changed && start ? total+1 : total,data:Buffer.alloc(Math.min(chunk,total-start),start?2:1).toString('base64')};
  }}};
  const response=await biliResponse({},url);
  assert.equal(response.headers.get('Content-Length'),String(total));
  const data = new Uint8Array(await response.arrayBuffer());
  assert.equal(data.length,total);
  assert.equal(data[chunk-1],1);
  assert.equal(data[chunk],2);
  assert.deepEqual(starts,[0,chunk]);
  changed=true;
  await assert.rejects(async ()=>(await biliResponse({},url)).arrayBuffer(),/发生了变化/);
});
