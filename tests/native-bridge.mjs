import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {copyFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir,endianness} from 'node:os';
import test from 'node:test';

test('本机端口校验来源，跨多段输入传递素材，并单独返回授权地址', {timeout:10000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'shizhen-host-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const script = join(dir,'bridge.mjs');
  await copyFile(new URL('../native/bridge.mjs',import.meta.url),script);
  await writeFile(join(dir,'chatgpt-auth.mjs'), `
    export const status = async () => ({connected:false});
    export const signIn = async ({openBrowser}) => { openBrowser('https://auth.openai.com/api/accounts/authorize'); return {connected:true}; };
    export const signOut = status;
    export const getAccessToken = async () => 'native-only';
  `);
  await writeFile(join(dir,'chatgpt-inference.mjs'), `
    export const analyzeWithPlan = async (token,{files}) => ({length:files[0].data.length});
    export const generateWithPlan = async (token,{kind,analysis,model,target}) => ({prompt:'示例',echo:{token,kind,analysis,model,target}});
  `);
  const origin = 'chrome-extension://' + 'a'.repeat(32) + '/';
  const other = origin.replace('aaaa','bbbb');
  assert.equal(spawnSync(process.execPath,[script,origin,other]).status,1);
  async function invoke(message) {
    const proc = spawn(process.execPath,[script,origin,origin],{stdio:['pipe','pipe','inherit']});
    const closed = once(proc,'close');
    const body = Buffer.from(JSON.stringify(message)), header = Buffer.alloc(4);
    const little = endianness() === 'LE';
    if (little) header.writeUInt32LE(body.length); else header.writeUInt32BE(body.length);
    proc.stdin.write(header.subarray(0,2));
    proc.stdin.write(header.subarray(2));
    proc.stdin.write(body);
    let pending = Buffer.alloc(0);
    const replies = [];
    try {
      for await (const bytes of proc.stdout) {
        pending = Buffer.concat([pending,bytes]);
        while (pending.length >= 4) {
          const len = little ? pending.readUInt32LE() : pending.readUInt32BE();
          if (pending.length < len+4) break;
          replies.push(JSON.parse(pending.subarray(4,len+4).toString()));
          pending = pending.subarray(len+4);
        }
        if (typeof replies.at(-1)?.ok === 'boolean') break;
      }
    } finally { proc.stdin.end(); proc.kill(); await closed; }
    return replies;
  }
  assert.deepEqual(await invoke({action:'signIn'}),[
    {event:'authorize',url:'https://auth.openai.com/api/accounts/authorize'},
    {ok:true,result:{connected:true}}
  ]);
  const data = 'x'.repeat(512*1024);
  assert.deepEqual(await invoke({action:'analyze',files:[{data}]}),[{ok:true,result:{length:data.length}}]);
  // The prompt target travels inside the same message the extension posts.
  assert.deepEqual(await invoke({action:'prompt',kind:'video',analysis:'镜头观察',model:'vision',target:'sora'}),[{ok:true,result:{
    prompt:'示例',echo:{token:'native-only',kind:'video',analysis:'镜头观察',model:'vision',target:'sora'}}}]);
  assert.equal((await invoke({action:'unrecognized'}))[0].ok,false);
});
