import assert from 'node:assert/strict';
import {assetKey, clearRecent, createRevealGrant, findExisting, listRecent, rememberSaved,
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
for (const unsafe of ['data:text/plain,bad','https://user:password@example.org/post/34','file:///tmp/a.pdf']) {
  assert.deepEqual(sourceReference(unsafe),{sourceURL:'',sourceKind:''});
}
assert.equal(await assetKey({...media,url:media.url.split('#')[0]}),key);
assert.notEqual(await assetKey({...media,url:media.url.replace('id=7','id=8')}),key);
assert.notEqual(await assetKey(media,'original'),key);
const photoKey = url => assetKey({kind:'image',url:'https://pbs.twimg.com/media/' + url});
assert.equal(await photoKey('sample.jpg?name=orig'),await photoKey('sample?format=jpg&name=orig'));
assert.notEqual(await photoKey('sample.jpg?name=orig'),await photoKey('sample?format=png&name=orig'));

function download(id, extra={}) {
  files.set(id,{id,byExtensionId:'test',exists:true,state:'complete',incognito:false,
    filename:'/home/example/Downloads/拾帧/report-'+id+'.pdf',endTime:new Date(1730000000000+id).toISOString(),...extra});
}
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
await clearRecent();
assert.deepEqual(await listRecent(),[]);
assert.equal(await findExisting(key,false),null);
assert.deepEqual(reveals,[43,43]);
assert.ok(files.has(43));
console.log('Verified completed-only history, concurrent bound, source redaction, document-scoped reveal, private isolation and duplicate/force/missing file handling.');
