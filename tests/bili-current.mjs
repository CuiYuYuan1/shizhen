import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {scanBiliCurrent} from '../extension/bili-current.js';

test('B 站正在播放的分 P 只选同 CID 的完整音、画轨', () => {
  const href = 'https://www.bilibili.com/video/BV1CuNNzJEsd/?p=2';
  const video = {videoWidth:640,videoHeight:360,duration:21,currentSrc:'blob:current'};
  const manifest = {bvid:'BV1CuNNzJEsd',cid:36537698583,p:2};
  const url = (cid,rep) => 'https://test.bilivideo.com/upgcxcode/83/85/'+cid+'/'+cid+'-1-'+rep+'.m4s';
  const audio = url(manifest.cid,30216), visual = url(manifest.cid,30016);
  let entries = [visual,audio,url(123,30216),visual+'?range=0-4095',visual.replace('.bilivideo.com','.example.test')];
  const source = '('+scanBiliCurrent.toString()+')(selection)';
  const run = (selection = null) => runInNewContext(source,{URL,location:{href},selection,
    window:{player:{getManifest:()=>manifest}},document:{querySelector:()=>video,title:'视频'},
    performance:{getEntriesByType:()=>entries.map(name=>({name}))}});
  const current = {biliMain:true,src:video.currentSrc};
  assert.equal(run(current).item.url,visual);
  assert.equal(run(current).item.audioUrl,audio);
  entries.push(url(manifest.cid,30080)); // A new quality can be buffered before it plays.
  assert.equal(run(current).item.url,entries.at(-1));
  assert.equal(run(current).item.width,undefined);
  entries.pop();
  assert.equal(run({biliMain:true,src:'blob:recycled'}),null);
  manifest.p=1; assert.equal(run(),null); manifest.p=2;
  video.mediaKeys={}; assert.equal(run(),null); delete video.mediaKeys;
  entries=[visual,url(123,30216)]; assert.equal(run(),null);
  // Tracks requested after the timeline buffer filled arrive through the content script's log.
  const late = (selection = null, loaded = [visual,audio]) => runInNewContext('('+scanBiliCurrent.toString()+')(selection,loaded)',
    {URL,location:{href},selection,loaded,window:{player:{getManifest:()=>manifest}},document:{querySelector:()=>video,title:'视频'},
      performance:{getEntriesByType:()=>[]}});
  assert.equal(late(current).item.audioUrl,audio);
  assert.equal(late(current,[visual]),null);
});
