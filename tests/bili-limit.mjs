import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {handleBiliRead,readBiliRange} from '../extension/bili-read.js';

const MIB = 1024 ** 2, GIB = 1024 ** 3;
const post = 'https://www.bilibili.com/video/BV1CuNNzJEsd/';
const url = 'https://sample.bilivideo.com/upgcxcode/83/85/36537698583/36537698583-1-30016.m4s';
const source = {post,cid:'36537698583',tabId:5,documentId:'D8B2FB994D41DA68D4B279367C09BCFC'};

test('B 站分块读取允许落盘导出的 4 GiB 上限', async () => {
  const calls = [];
  globalThis.chrome = {scripting:{executeScript:async ({args}) => {
    calls.push(args);
    return [{result:{data:'',total:4 * GIB}}];
  }}};
  try {
    assert.equal((await handleBiliRead({source,url,start:4095 * MIB})).ok, true);
    assert.equal(calls[0][3], 4095 * MIB);
    assert.equal(calls[0][5], 4 * GIB);
    await assert.rejects(handleBiliRead({source,url,start:4 * GIB}), /参数无效/);
    assert.equal(calls.length, 1);
  } finally { delete globalThis.chrome; }
});

test('超过上限的 B 站媒体按传入的上限提示', async () => {
  const video = {videoWidth:640,duration:21};
  const context = {URL,AbortSignal,Uint8Array,Response,Blob,location:{href:post},document:{querySelector:()=>video},
    performance:{getEntriesByName:name => name===url ? [{}] : []},post,url,cid:'36537698583',chunk:MIB};
  context.fetch = async () => new Response('x',{status:206,headers:{'Content-Length':1,'Content-Range':'bytes 0-0/' + (4 * GIB + 1)}});
  const read = limit => runInNewContext('('+readBiliRange.toString()+')(post,cid,url,0,chunk,'+limit+')',context);
  assert.equal((await read(4 * GIB)).error,'视频超过本地导出的 4 GiB 上限。');
  assert.equal((await read(256 * MIB)).error,'视频超过本地导出的 256 MiB 上限。');
});
