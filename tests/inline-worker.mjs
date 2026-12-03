import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const manifest = JSON.parse(await readFile(new URL('../extension/manifest.json', import.meta.url)));
const scripts = manifest.content_scripts[0].js;
const oldScripts = ['inline-target.js', 'inline.js'];
const requests = [], starts = [], updates = [], results = [];
let onInstall, onMessage, onRemoved, granted = false;
const extensionID = 'test-extension';
const idFor = origin => 'inline-'+encodeURIComponent(origin);
const oldSite = 'https://site.example/*', remembered = 'https://opted.example/*', revoked = 'https://revoked.example/*';
const saved = {[idFor(remembered)]:remembered,[idFor(revoked)]:revoked};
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
    contains:async ({origins}) => allowedSites.has(origins[0]) || granted,
    onRemoved:{addListener(fn){onRemoved=fn;}}
  },
  scripting: {
    getRegisteredContentScripts:async ({ids}={}) => registered.filter(s=>!ids || ids.includes(s.id)),
    registerContentScripts:async specs => registered.push(...specs),
    updateContentScripts:async specs => {updates.push(...specs); for(const s of specs) Object.assign(registered.find(r=>r.id===s.id),s);},
    unregisterContentScripts:async ({ids}) => {registered=registered.filter(s=>!ids.includes(s.id));}
  },
  storage:{local:{get:async keys=>Object.fromEntries(Object.entries(saved).filter(([k])=>keys==null || keys.includes(k))),
    set:async values=>Object.assign(saved,values),remove:async key=>{delete saved[key];}}},
  tabs:{sendMessage:async (tabId,msg,options) => results.push({tabId,msg,options})}
};
await import('../extension/inline-worker.js');
await onInstall({reason:'update'});
assert.deepEqual(updates,[{id:idFor(oldSite),js:scripts}]);
assert.deepEqual(saved,{[idFor(remembered)]:remembered,[idFor(oldSite)]:oldSite});
assert.deepEqual(registered.filter(s=>s.js===scripts).map(s=>s.matches[0]).sort(),[remembered,oldSite].sort());
await onRemoved({origins:[oldSite]});
await onInstall({reason:'update'});
assert.equal(saved[idFor(oldSite)],undefined);
assert.equal(registered.some(s=>s.id===idFor(oldSite)),false);

const page = 'https://site.example/post', origin = 'https://files.example';
const sender = {id:extensionID, frameId:0, documentId:'current', url:page, origin:new URL(page).origin, tab:{id:7}};
const message = {type:'inline-download', requestId:crypto.randomUUID(),
  target:{kind:'document',src:origin+'/asset-2',pageURL:page,name:'预算.xlsx',format:'xlsx'}};
const send = (msg, from=sender) => new Promise(resolve => assert.equal(onMessage(msg,from,resolve),true));

assert.equal((await send(message)).accepted,true);
assert.deepEqual(requests,[]);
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
