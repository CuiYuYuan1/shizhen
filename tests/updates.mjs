import assert from 'node:assert/strict';
import {checkRelease, newerRelease} from '../extension/updates.js';

const release = (version) => ({version,url:'https://github.com/CuiYuYuan1/shizhen/releases/tag/v' + version});
assert.deepEqual(newerRelease('v1.10.0','1.9.12'),release('1.10.0'));
assert.deepEqual(newerRelease('v2.3.4.1','2.3.4'),release('2.3.4.1'));
for (const tag of ['v1.3','v1.4.0.0','v1.4.01','v1.5-beta','v1.65536.1','v3/../bad','3.1.2.3.4',null,{}]) {
  assert.equal(newerRelease(tag,'1.4.0'),null);
}

let stored = {}, calls = 0, payload = {tag_name:'v1.5.0',draft:false,prerelease:false};
let status = 200, body, installed = '1.4.0', installType = 'development', offline = false;
globalThis.chrome = {
  extension:{inIncognitoContext:false}, runtime:{getManifest:() => ({version:installed})},
  management:{getSelf:async () => ({installType})},
  storage:{local:{get:async () => stored,set:async data => {Object.assign(stored,data);}}}
};
globalThis.fetch = async (url,options) => {
  calls++;
  assert.equal(url,'https://api.github.com/repos/CuiYuYuan1/shizhen/releases/latest');
  assert.equal(options.credentials,'omit');
  assert.equal(options.referrerPolicy,'no-referrer');
  assert.equal(options.redirect,'error');
  if (offline) throw new TypeError('offline');
  return body ? new Response(body,{status}) : Response.json(payload,{status});
};
const checks = await Promise.all([checkRelease(),checkRelease(),checkRelease()]);
assert.deepEqual(checks,[release('1.5.0'),release('1.5.0'),release('1.5.0')]);
assert.equal(calls,1);
await checkRelease();
assert.equal(calls,1);
stored.githubReleaseCheck.checkedAt = 0;
offline = true;
assert.deepEqual(await checkRelease(),release('1.5.0'));
assert.equal(calls,2);
await checkRelease();
assert.equal(calls,2);
installed = '1.5.0';
assert.equal(await checkRelease(),null);

offline = false;
installed = '1.0.0';
for (const bad of [{draft:true},{prerelease:true},{tag_name:'v9-beta'},{tag_name:'v9/steal'}]) {
  payload = {tag_name:'v9',draft:false,prerelease:false,...bad};
  stored = {};
  assert.equal(await checkRelease(),null);
}
stored = {};
body = ' '.repeat(256 * 1024) + JSON.stringify({tag_name:'v2',draft:false,prerelease:false});
assert.equal(await checkRelease(),null);
stored = {githubReleaseCheck:{checkedAt:0,tag:'v1.5.0'}};
body = undefined;
status = 404;
assert.equal(await checkRelease(),null);
assert.equal(stored.githubReleaseCheck.tag,'');
const networkCount = calls;
stored = {};
chrome.extension.inIncognitoContext = true;
assert.equal(await checkRelease(),null);
chrome.extension.inIncognitoContext = false;
installType = 'normal';
assert.equal(await checkRelease(),null);
assert.equal(calls,networkCount);
assert.deepEqual(stored,{});
console.log('Release checks: stable tags, numeric ordering, no redirects or credentials, bounded response, daily throttling, offline and store/incognito modes passed.');
