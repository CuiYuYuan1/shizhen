import assert from 'node:assert/strict';
import {assetKey, clearRecent, createRevealGrant, findExisting, forgetRecent, listRecent, rememberSaved,
  revealInline, revealRecent, sourceReference} from '../extension/history.js';
import {startDownload} from '../extension/actions.js';

const files = new Map(), reveals = [], opened = [];
let incognito = false;
const area = () => {
  const data = {};
  return {data, async get(key) { return structuredClone({[key]:data[key]}); },
    async set(value) { await Promise.resolve(); Object.assign(data,structuredClone(value)); },
    async remove(key) { delete data[key]; }};
};
globalThis.chrome = {runtime:{id:'test', getURL:p=>'chrome-extension://test/'+p},
  tabs:{query:async()=>[{windowId:7,incognito}],create:async options=>opened.push(options)},
  storage:{local:area(),session:area()},
  downloads:{search:async ({id})=>files.has(id) ? [files.get(id)] : [], show:async id=>reveals.push(id)}};
const media = {kind:'document',format:'pdf',url:'https://files.example/download?id=7&token=secret#page4'};
const key = await assetKey(media);
const source = 'https://x.com/user/status/123/video/2?private=private-query#secret-fragment';
const canonical = {sourceURL:'https://x.com/i/web/status/123', sourceKind:'post'};
assert.deepEqual(sourceReference(source),canonical);
assert.deepEqual(sourceReference('https://example.org/share/private-link?auth=secret'),
  {sourceURL:'https://example.org/', sourceKind:'site'});
assert.equal(sourceReference('https://bsky.app/profile/demo.test/post/3n2opitysuc2j?track=secret').sourceKind,'post');
assert.equal(sourceReference('https://www.reddit.com/r/sample/comments/abc123/title/private').sourceURL,'https://www.reddit.com/comments/abc123');
// 小红书 only reopens a note with its xsec_token. Other query parameters and fragments are dropped.
const xsecToken = 'example+share/token=';
assert.deepEqual(sourceReference('https://www.xiaohongshu.com/discovery/item/1234567890ABCDEF12345678?source=webshare&xsec_token=' +
  encodeURIComponent(xsecToken) + '&xsec_source=pc_feed&share_id=private#comments'),
  {sourceURL:'https://www.xiaohongshu.com/explore/1234567890abcdef12345678?xsec_token=' + encodeURIComponent(xsecToken) +
    '&xsec_source=pc_feed', sourceKind:'post'});
assert.deepEqual(sourceReference('https://www.xiaohongshu.com/explore/1234567890abcdef12345678'),
  {sourceURL:'https://www.xiaohongshu.com/explore/1234567890abcdef12345678',sourceKind:'post'});
assert.equal(sourceReference('https://www.xiaohongshu.com/user/profile/1234567890abcdef12345678').sourceKind,'site');
for (const [page,expected] of [
  ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=private&t=42','https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
  ['https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share','https://www.youtube.com/shorts/dQw4w9WgXcQ'],
  ['https://youtu.be/dQw4w9WgXcQ?si=private','https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
  ['https://www.bilibili.com/video/BV1xx411c7mD/?p=3&spm_id_from=private','https://www.bilibili.com/video/BV1xx411c7mD?p=3'],
  ['https://www.bilibili.com/video/BV1xx411c7mD?p=1','https://www.bilibili.com/video/BV1xx411c7mD'],
  ['https://www.douyin.com/jingxuan?modal_id=7301234567890123456','https://www.douyin.com/video/7301234567890123456'],
  ['https://www.douyin.com/user/self?modal_id=7301234567890123456&from=private','https://www.douyin.com/video/7301234567890123456'],
  ['https://www.douyin.com/note/7301234567890123456?previous_page=private','https://www.douyin.com/note/7301234567890123456'],
  ['https://weibo.com/1234567890/NabcdEfgh?pagetype=private','https://weibo.com/1234567890/NabcdEfgh'],
  ['https://www.zhihu.com/question/12345/answer/67890?utm_source=private','https://www.zhihu.com/question/12345/answer/67890'],
  ['https://www.kuaishou.com/short-video/3xabcdefgh?authorId=private','https://www.kuaishou.com/short-video/3xabcdefgh']
]) assert.deepEqual(sourceReference(page),{sourceURL:expected,sourceKind:'post'},page);
assert.equal(sourceReference('https://www.youtube.com/watch?v=short').sourceKind,'site');
for (const sourceURL of ['https://www.douyin.com/video/1234567890123456','https://www.zhihu.com/zvideo/1234',
  'https://tieba.baidu.com/p/12345','https://haokan.baidu.com/v?vid=12345678']) {
  const tracked = new URL(sourceURL);
  tracked.searchParams.set('share_token','secret');
  assert.deepEqual(sourceReference(tracked.href + '#share'),{sourceURL,sourceKind:'post'});
}
assert.equal(sourceReference('https://haokan.baidu.com/v?vid=private-token').sourceKind,'site');
for (const unsafe of ['data:text/plain,bad','https://user:password@example.org/post/34','file:///tmp/a.pdf']) {
  assert.deepEqual(sourceReference(unsafe),{sourceURL:'',sourceKind:''});
}
assert.equal(await assetKey({...media,url:media.url.split('#')[0]}),key);
assert.notEqual(await assetKey({...media,url:media.url.replace('id=7','id=8')}),key);
assert.notEqual(await assetKey(media,'original'),key);
const photoKey = url => assetKey({kind:'image',url:'https://pbs.twimg.com/media/' + url});
assert.equal(await photoKey('sample.jpg?name=orig'),await photoKey('sample?format=jpg&name=orig'));
assert.notEqual(await photoKey('sample.jpg?name=orig'),await photoKey('sample?format=png&name=orig'));
// Signed CDN addresses change on every visit. A later visit must still find the earlier save.
const sameFile = async (kind, a, b, audio = []) => assert.equal(
  await assetKey({kind,url:a,audioUrl:audio[0]}), await assetKey({kind,url:b,audioUrl:audio[1]}), a + ' ≡ ' + b);
const otherFile = async (kind, a, b) => assert.notEqual(await assetKey({kind,url:a}), await assetKey({kind,url:b}), a + ' ≠ ' + b);
const bili = (host, path, query) => 'https://' + host + '/upgcxcode/83/85/36537698583/36537698583-1-' + path + '.m4s?' + query;
await sameFile('video', bili('cn-gdfs-ct-01-01.bilivideo.com','30080','deadline=1&upsig=a&uipk=5'),
  bili('upos-sz-mirrorcos.bilivideo.com','30080','deadline=2&upsig=b&mid=9'),
  [bili('cn-gdfs-ct-01-01.bilivideo.com','30280','deadline=1&upsig=c'), bili('upos-hz-mirrorakam.akamaized.bilivideo.net','30280','deadline=2')]);
await otherFile('video', bili('a.bilivideo.com','30080','deadline=1'), bili('a.bilivideo.com','30064','deadline=1'));
const douyin = (sign, expiry, object, query) => 'https://v26-web.douyinvod.com/' + sign + '/' + expiry + '/video/tos/cn/tos-cn-ve-15/' + object + '/?' + query;
await sameFile('video', douyin('0d9f3c7a8e5b4c1f2a6d7e8b9c0a1b2c','675034fe','oYAAbcdEFG','a=6383&br=1012&l=first'),
  douyin('1a2b3c4d5e6f708192a3b4c5d6e7f809','6750a1b2','oYAAbcdEFG','a=6383&br=1012&l=second'));
await otherFile('video', douyin('0d9f3c7a8e5b4c1f2a6d7e8b9c0a1b2c','675034fe','oYAAbcdEFG','a=1'),
  douyin('0d9f3c7a8e5b4c1f2a6d7e8b9c0a1b2c','675034fe','oQBBother00','a=1'));
await sameFile('image', 'https://sns-webpic-qc.xhscdn.com/202412041200/9f8e7d6c5b4a/1040g00831abcdef0123456789abcdef!nd_dft_wlteh_webp_3',
  'https://sns-webpic-bd.xhscdn.com/202412051830/0a1b2c3d4e5f/1040g00831abcdef0123456789abcdef!nd_prv_wlteh_webp_3');
await otherFile('image', 'https://sns-webpic-qc.xhscdn.com/202412041200/9f8e/1040g00831abcdef0123456789abcdef!nd_dft_wlteh_webp_3',
  'https://sns-webpic-qc.xhscdn.com/202412041200/9f8e/1040g00831abcdef0123456789abcdee!nd_dft_wlteh_webp_3');
await sameFile('video', 'https://vdn6.vzuu.com/FHD/abcdef.mp4?auth_key=1-0-0-a&expiration=1', 'https://vdn3.vzuu.com/FHD/abcdef.mp4?auth_key=2-0-0-b&expiration=2');
await sameFile('video', 'https://vd3.bdstatic.com/mda-abc/sc/mda-abc.mp4?auth_key=1-0-0-a&logid=1', 'https://vd4.bdstatic.com/mda-abc/sc/mda-abc.mp4?auth_key=2-0-0-b&logid=2');
// Other sites can select a different file in the query string.
await otherFile('video', 'https://media.example/play.mp4?file=1', 'https://media.example/play.mp4?file=2');

function download(id, extra={}) {
  files.set(id,{id,byExtensionId:'test',exists:true,state:'complete',incognito:false,
    filename:'/home/example/Downloads/拾帧/report-'+id+'.pdf',endTime:new Date(1730000000000+id).toISOString(),...extra});
}
// The settings page chooses how many records to keep; this run uses the smallest choice.
chrome.storage.local.data.shizhenSettings = {historyLimit:40};
for (let id=1;id<=45;id++) download(id);
await Promise.all([...files.keys()].map(id=>rememberSaved(key,id,source,false)));
// The next extension context starts without any previous JS state.
const reopened = await import('../extension/history.js?reopened');
const recent = await reopened.listRecent();
assert.equal(recent.length,40);
assert.deepEqual(recent.map(r=>r.downloadId),Array.from({length:40},(_,n)=>45-n));
assert.deepEqual(recent[0],{downloadId:45,filename:'report-45.pdf',savedAt:1730000000045,...canonical,available:true});
const stored = JSON.stringify(chrome.storage.local.data);
for (const privateValue of ['secret','private-query','files.example','/Downloads/','private-link']) assert.ok(!stored.includes(privateValue));

for (const [id,info] of [[46,{incognito:true}],[47,{state:'interrupted'}],[48,{byExtensionId:'another'}]]) {
  download(id,info);
  await rememberSaved(key,id,source,false);
}
await rememberSaved(key,42,source,true);
assert.equal(JSON.stringify(chrome.storage.local.data), stored);
assert.equal(await findExisting(key,true),null);
assert.equal(await findExisting(key,false),45);
download(45,{exists:false});
files.delete(44);
assert.equal(await findExisting(key,false),43);
assert.equal((await listRecent()).filter(r=>!r.available).length,2);
await assert.rejects(revealRecent(45),/移除/);
await assert.rejects(revealRecent(46),/移除/);
await revealRecent(43);
assert.deepEqual(reveals,[43]);
assert.deepEqual(await startDownload(media,'report',source),{existing:true,downloadId:43});
assert.equal(opened.length,0);
assert.deepEqual(await startDownload(media,'report',source,true),{existing:false});
const job = opened[0].url.split('#')[1];
assert.equal(chrome.storage.session.data[job].sourceURL,canonical.sourceURL);
assert.equal(chrome.storage.session.data[job].privateMode,false);
assert.equal(opened[0].windowId,7);
incognito=true;
assert.deepEqual(await listRecent(),[]);
await clearRecent();
assert.equal(JSON.stringify(chrome.storage.local.data),stored);
await assert.rejects(revealRecent(43),/无痕/);
assert.deepEqual(await startDownload(media,'report',source),{existing:false});
assert.equal(chrome.storage.session.data[opened[1].url.split('#')[1]].privateMode,true);
incognito=false;
const recipient={tabId:17,documentId:'one'}, sender={frameId:0,tab:{id:17},documentId:'one'};
const token=await createRevealGrant(43,recipient);
for (const other of [{...sender,tab:{id:18}},{...sender,documentId:'reused'},{...sender,frameId:1}]) {
  await assert.rejects(revealInline(token,other),/无法定位/);
}
await assert.rejects(revealInline('unknown',sender),/无法定位/);
assert.deepEqual(await revealInline(token,sender),{ok:true});
// Removing one record keeps every other record and the file itself.
const listed = (await listRecent()).map(r=>r.downloadId);
await forgetRecent(43);
assert.deepEqual((await listRecent()).map(r=>r.downloadId),listed.filter(id=>id!==43));
assert.ok(files.has(43));
assert.equal(await findExisting(key,false),42);
await forgetRecent(43);
assert.equal((await listRecent()).length,listed.length-1);
for (const invalid of [-1,1.5,'42',null]) await assert.rejects(forgetRecent(invalid),/无效/);
incognito=true;
await forgetRecent(42);
incognito=false;
assert.ok((await listRecent()).some(r=>r.downloadId===42),'a private window leaves regular records alone');
await clearRecent();
assert.deepEqual(await listRecent(),[]);
assert.equal(await findExisting(key,false),null);
assert.deepEqual(reveals,[43,43]);
assert.ok(files.has(43));
// The popup reads the post title, kind and preview straight from each record.
const preview = 'data:image/jpeg;base64,/9j/4AAQ';
chrome.storage.local.data.recentDownloads = Array.from({length:45},(_,n)=>({key,downloadId:45-n,filename:'report-'+(45-n)+'.pdf',
  savedAt:1730000000045-n,...canonical,title:'帖子 '+(45-n),kind:'document',thumbnail:preview}));
const limited = await listRecent();
assert.equal(limited.length,40,'records beyond a lowered limit stay hidden until the next save trims them');
assert.deepEqual(limited[0],{downloadId:45,filename:'report-45.pdf',savedAt:1730000000045,...canonical,title:'帖子 45',kind:'document',thumbnail:preview,available:false});
chrome.storage.local.data.shizhenSettings = {historyLimit:100};
assert.equal((await listRecent()).length,45);
console.log('Verified completed-only history, concurrent bound, source redaction, document-scoped reveal, private isolation and duplicate/force/missing file handling.');
