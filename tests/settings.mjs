import assert from 'node:assert/strict';
import test from 'node:test';

const data = {};
globalThis.chrome = {storage:{local:{
  get:async key => ({[key]:structuredClone(data[key])}),
  set:async values => { Object.assign(data, structuredClone(values)); }
}}};
const {builtinSite, inlineEnabled, normalize, readSettings, saveOptions, setInlineSite, siteName, updateSettings} =
  await import('../extension/settings.js');
const {resourceFilename} = await import('../extension/shared.js');

test('只在支持的网站默认显示网页按钮，用户单独设置的网站优先', () => {
  for (const page of ['https://x.com/a/status/1','https://mobile.twitter.com/','https://www.douyin.com/video/1','https://jingxuan.douyin.com/',
    'https://www.xiaohongshu.com/explore/1','https://m.bilibili.com/video/BV1','https://zhuanlan.zhihu.com/p/1','https://tieba.baidu.com/p/1',
    'https://www.baidu.com/s?wd=a','https://www.youtube.com/watch?v=1','https://bsky.app/profile/a','https://old.reddit.com/']) {
    assert.equal(builtinSite(page),true,page);
  }
  for (const page of ['https://example.com/','https://evildouyin.com/','https://douyin.com.evil.test/','https://pan.baidu.com/','file:///tmp/a.png']) {
    assert.equal(builtinSite(page),false,page);
  }
  const defaults = normalize(undefined);
  assert.equal(defaults.inlineDisplay,'hover');
  assert.equal(defaults.inlineScope,'builtin');
  assert.equal(defaults.imageFormat,'original');
  assert.equal(defaults.historyLimit,200);
  assert.equal(inlineEnabled(defaults,'https://x.com/home'),true);
  assert.equal(inlineEnabled(defaults,'https://shop.example/item'),false);
  assert.equal(inlineEnabled({inlineScope:'all'},'https://shop.example/item'),true);
  assert.equal(inlineEnabled({inlineSites:{'https://x.com':false}},'https://x.com/home'),false);
  assert.equal(inlineEnabled({inlineScope:'all',inlineSites:{'https://shop.example':false}},'https://shop.example/item'),false);
  assert.equal(inlineEnabled({inlineSites:{'https://shop.example':true}},'https://shop.example/item'),true);
  assert.equal(inlineEnabled(defaults,'chrome://extensions/'),false);
  // Unknown values and malformed site entries fall back to the defaults.
  const odd = normalize({inlineDisplay:'blink',inlineScope:'none',imageFormat:'gif',historyLimit:7,fileDate:'yes',
    inlineSites:{'https://ok.example':true,'https://bad.example/path':true,'javascript:alert(1)':true,'https://x.com':'no'}});
  assert.deepEqual([odd.inlineDisplay,odd.inlineScope,odd.imageFormat,odd.historyLimit,odd.fileDate],['hover','builtin','original',200,false]);
  assert.deepEqual(odd.inlineSites,{'https://ok.example':true});
});

test('网站开关只保存与默认范围不同的选择，范围改变后其他网站随之变化', async () => {
  await setInlineSite('https://shop.example',true);
  await setInlineSite('https://x.com',false);
  assert.deepEqual((await readSettings()).inlineSites,{'https://shop.example':true,'https://x.com':false});
  await setInlineSite('https://shop.example',false);
  assert.deepEqual((await readSettings()).inlineSites,{'https://x.com':false});
  await updateSettings({inlineScope:'all'});
  const all = await readSettings();
  assert.equal(inlineEnabled(all,'https://other.example/'),true);
  assert.equal(inlineEnabled(all,'https://x.com/'),false);
  // Concurrent pages each start from the latest copy, so no change is lost.
  await Promise.all([updateSettings({fileDate:true}),updateSettings({fileSubfolder:true}),setInlineSite('https://a.example',false)]);
  const merged = await readSettings();
  assert.deepEqual([merged.fileDate,merged.fileSubfolder,merged.inlineSites['https://a.example']],[true,true,false]);
});

test('保存位置按来源网站分文件夹、加日期，并避开 Windows 保留文件名', () => {
  assert.equal(siteName('https://www.xiaohongshu.com/explore/1'),'小红书');
  assert.equal(siteName('https://x.com/i/web/status/1'),'X');
  assert.equal(siteName('https://forum.example.org/t/1'),'forum.example.org');
  const day = new Date(2026,11,4,9,30);
  assert.deepEqual(saveOptions(normalize({fileSubfolder:true,fileDate:true,imageFormat:'png'}),'https://www.bilibili.com/video/BV1',day),
    {imageFormat:'png',naming:{folder:'B站',date:'2026-12-04'}});
  assert.deepEqual(saveOptions(normalize({}),'https://www.bilibili.com/video/BV1',day),{imageFormat:'original',naming:{folder:'',date:''}});
  const item = {kind:'image',label:'图片 1',format:'jpeg'};
  assert.equal(resourceFilename('城市夜景',item,'jpg'),'拾帧/城市夜景 - 图片 1.jpg');
  assert.equal(resourceFilename('城市夜景',item,'jpg',{folder:'小红书',date:'2026-12-04'}),'拾帧/小红书/2026-12-04 城市夜景 - 图片 1.jpg');
  const named = {kind:'document',format:'pdf',sourceName:'手册.pdf',label:'手册'};
  assert.equal(resourceFilename('ignored',named,'pdf',{folder:'GitHub',date:'2026-12-04'}),'拾帧/GitHub/2026-12-04 手册.pdf');
  assert.equal(resourceFilename('',{kind:'document',format:'txt',sourceName:'CON.txt',label:'x'},'txt'),'拾帧/_CON.txt');
  assert.equal(resourceFilename('',{kind:'document',format:'txt',sourceName:'notes. .txt',label:'x'},'txt'),'拾帧/notes.txt');
  // A folder name never adds path separators of its own.
  assert.equal(resourceFilename('a',item,'jpg',{folder:'../evil/x',date:'bad'}),'拾帧/evil x/a - 图片 1.jpg');
  assert.equal(resourceFilename('a',item,'jpg',{folder:'nul'}),'拾帧/a - 图片 1.jpg');
});
