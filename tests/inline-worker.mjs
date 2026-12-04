import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const manifest = JSON.parse(await readFile(new URL('../extension/manifest.json', import.meta.url)));
const oldScripts = ['inline-target.js', 'inline.js'];
const requests = [], starts = [], results = [];
let onInstall, onMessage, granted = false;
const extensionID = 'test-extension';
const idFor = origin => 'inline-'+encodeURIComponent(origin);
const oldSite = 'https://site.example/*', remembered = 'https://opted.example/*', revoked = 'https://revoked.example/*';
const saved = {[idFor(remembered)]:remembered,[idFor(revoked)]:revoked, 'inline-preference':true};
const allowedSites = new Set([oldSite,remembered,'https://only-media.example/*']);
let registered = [{id:idFor(oldSite),js:oldScripts,matches:[oldSite]},{id:'unrelated',js:oldScripts}];
globalThis.chrome = {
  runtime: {
    id:extensionID, getManifest:() => manifest, getURL:path => 'chrome-extension://' + extensionID + '/' + path,
    onStartup:{addListener(){}}, onInstalled:{addListener(fn){onInstall=fn;}}, onMessage:{addListener(fn){onMessage=fn;}},
    getContexts:async () => [{}], sendMessage:async msg => {starts.push(msg); return {ok:true};}
  },
  permissions: {
    request(options){requests.push(options); return Promise.resolve(granted);},
    contains:async ({origins}) => allowedSites.has(origins[0]) || granted
  },
  scripting: {
    getRegisteredContentScripts:async ({ids}={}) => registered.filter(s=>!ids || ids.includes(s.id)),
    unregisterContentScripts:async ({ids}) => {registered=registered.filter(s=>!ids.includes(s.id));}
  },
  storage:{local:{get:async keys=>Object.fromEntries(Object.entries(saved).filter(([k])=>keys==null || keys.includes(k))),
    set:async values=>Object.assign(saved,values),remove:async keys=>{for (const k of [].concat(keys)) delete saved[k];}}},
  tabs:{query:async()=>[],sendMessage:async (tabId,msg,options) => results.push({tabId,msg,options})}
};
await import('../extension/inline-worker.js');
await onInstall({reason:'update'});
await onInstall({reason:'update'});
assert.deepEqual(saved,{'inline-preference':true});
assert.deepEqual(registered.map(script=>script.id),['unrelated']);
assert.deepEqual(requests,[]);

// An update can find a live page, a stale page, and a Chrome-restricted page at the same time.
const normalTabs = chrome.tabs;
const injections = [];
chrome.tabs = {
  query:async options => {
    assert.equal(options.discarded,false);
    assert.deepEqual(options.url,['http://*/*','https://*/*']);
    return [1,2,3].map(id=>({id}));
  },
  sendMessage:async (tabId,msg,options) => {
    assert.equal(msg.type,'inline-ready');
    assert.deepEqual(options,{frameId:0});
    if (tabId === 1) return true;
    throw Error('Could not establish connection. Receiving end does not exist.');
  }
};
chrome.scripting.executeScript = async ({target,files}) => {
  injections.push(target.tabId);
  assert.deepEqual(target.frameIds,[0]);
  assert.deepEqual(files,manifest.content_scripts[0].js);
  if (target.tabId === 3) throw Error('Cannot access contents of the page.');
};
await onInstall({reason:'update'});
assert.deepEqual(injections,[2,3]);
chrome.tabs = normalTabs;
delete chrome.scripting.executeScript;

const page = 'https://site.example/post', origin = 'https://files.example';
const sender = {id:extensionID, frameId:0, documentId:'current', url:page, origin:new URL(page).origin, tab:{id:7}};
const message = {type:'inline-download', requestId:crypto.randomUUID(),
  target:{kind:'document',src:origin+'/asset-2',pageURL:page,name:'预算.xlsx',format:'xlsx'}};
const send = (msg, from=sender) => new Promise(resolve => assert.equal(onMessage(msg,from,resolve),true));

for (const path of ['offscreen.html','download.html#job-1','remix.html#remix-1']) {
  const reply = await send({type:'bili-read'},{id:extensionID,url:chrome.runtime.getURL(path)});
  assert.match(reply.error,/读取参数无效/);
}
for (const path of [page,chrome.runtime.getURL('popup.html'),chrome.runtime.getURL('remix.html.evil')]) {
  assert.equal(onMessage({type:'bili-read'},{id:extensionID,url:path},()=>assert.fail()),undefined);
}

for (const type of ['popup-download','popup-inspect','popup-cancel','toolbar-state','toolbar-saved','cancel-file']) {
  assert.equal(onMessage({type},sender,()=>assert.fail('unexpected privileged response')),undefined);
}
assert.equal((await send(message)).accepted,true);
assert.deepEqual(requests,[]);
const videoGrant = await send({...message, grantOrigin:origin,
  target:{src:origin+'/short.mp4',pageURL:page}});
assert.equal(videoGrant.permissionOrigin,origin);
assert.deepEqual(requests.pop(),{origins:[origin+'/*']});
assert.equal((await send({...message,grantOrigin:origin,
  target:{src:'blob:https://site.example/local',pageURL:page}})).ok,false);
assert.equal(starts.at(-1).item.sourceName,'预算.xlsx');
for (const invalid of [
  {...message,grantOrigin:'https://other.example'}, {...message,grantOrigin:'https://*',target:{...message.target,src:'https://*/x.pdf'}},
  {...message,grantOrigin:origin,target:{...message.target,pageURL:'https://other.example/'}}
]) assert.equal((await send(invalid)).ok,false);
assert.deepEqual(requests,[]);
const denied = send({...message,grantOrigin:origin});
assert.deepEqual(requests,[{origins:[origin+'/*']}]); // happens before an await can consume the click
assert.deepEqual(await denied,{ok:false,permissionOrigin:origin,error:'未获得读取该文件站点的权限。'});
granted = true;
assert.equal((await send({...message,grantOrigin:origin})).accepted,true);
assert.equal(starts.length,2);

const fromOffscreen = {id:extensionID,url:chrome.runtime.getURL('offscreen.html')};
for (granted of [false,true]) {
  await send({type:'inline-finished',recipient:{tabId:7,documentId:'current',requestId:message.requestId},
    result:{ok:false,error:'network',permissionOrigin:origin}},fromOffscreen);
  assert.equal(results.at(-1).msg.permissionOrigin,granted ? undefined : origin);
  assert.deepEqual(results.at(-1).options,{documentId:'current'});
}
console.log('Verified existing-site upgrade, scoped permission retry, denial and document-scoped feedback.');

const session = {};
chrome.storage.session={get:async key=>({[key]:session[key]}),set:async values=>Object.assign(session,values)};
const revealed = [];
chrome.downloads={search:async ({id})=>[{id,filename:'/home/downloads/budget.xlsx',state:'complete',exists:true,byExtensionId:extensionID}],
  show:async id=>revealed.push(id)};
// A user can press cancel after Chrome has already finished writing the file.
chrome.downloads.cancel=async()=>{throw Error('already finished')};
assert.deepEqual(await send({type:'cancel-file',id:9},fromOffscreen),{ok:true,complete:true});
const started=starts.at(-1);
await send({type:'inline-finished',key:started.key,sourceURL:started.sourceURL,downloadId:9,
  result:{ok:true},recipient:started.recipient},fromOffscreen);
let feedback=results.at(-1).msg;
assert.equal(feedback.ok,true);
assert.ok(feedback.revealToken);
assert.equal(feedback.downloadId,undefined);
assert.equal((await send({type:'inline-reveal',revealToken:feedback.revealToken})).ok,true);
assert.equal((await send({type:'inline-reveal',revealToken:feedback.revealToken},{...sender,documentId:'other'})).ok,false);
assert.deepEqual(revealed,[9]);
const duplicate=await send(message);
assert.equal(duplicate.existing,true);
assert.ok(duplicate.revealToken);
assert.equal(starts.length,2);
assert.equal((await send({...message,force:true})).accepted,true);
assert.equal((await send(message,{...sender,tab:{id:7,incognito:true}})).accepted,true);
const privateJob=starts.at(-1);
assert.equal(privateJob.key,null);
const localBefore=structuredClone(saved);
await send({type:'inline-finished',key:privateJob.key,sourceURL:privateJob.sourceURL,downloadId:10,
  result:{ok:true},recipient:privateJob.recipient},fromOffscreen);
assert.deepEqual(saved,localBefore);
console.log('Verified inline completed file, duplicate and force across a private tab and document-bound file reveal.');

const note = 'https://www.xiaohongshu.com/explore/65fa12345678901234567890';
const noteSender = {...sender,url:note,origin:new URL(note).origin,tab:{id:19,windowId:3,incognito:true}};
const photo = {kind:'image',src:'https://sns-webpic-qc.xhscdn.com/this!preview',noteImageIndex:1,pageURL:note,postURL:note};
const original = 'https://sns-webpic-bd.xhscdn.com/this!large';
const openPhoto = {type:'inline-note-download-page',requestId:crypto.randomUUID(),target:photo};
const pages = [];
chrome.tabs.create = async tab=>pages.push(tab);
let published = original;
chrome.scripting.executeScript = async ({target,world,args})=>{
  assert.deepEqual(target,{tabId:19,documentIds:['current']});
  assert.equal(world,'MAIN');
  assert.equal(args[0].noteImageIndex,1);
  return [{result:{sourceURL:note,title:'当前笔记',items:[{kind:'image',url:published,label:'笔记图片 2'}]}}];
};
const beforeRequests = requests.length;
assert.equal((await send({...openPhoto,grantOrigin:new URL(original).origin},noteSender)).ok,false);
assert.equal((await send(openPhoto,sender)).ok,false);
published = 'https://other.example/bait.jpg';
assert.equal((await send(openPhoto,noteSender)).ok,false);
assert.equal(pages.length,0);
published = original;
assert.deepEqual(await send(openPhoto,noteSender),{ok:true,opened:true});
assert.equal(pages.length,1);
assert.equal(pages[0].windowId,3);
assert(pages[0].url.startsWith(chrome.runtime.getURL('download.html#job-')));
const resumed = session[new URL(pages[0].url).hash.slice(1)];
assert.equal(resumed.item.url,original);
assert.equal(resumed.privateMode,true);
assert.equal(requests.length,beforeRequests);
