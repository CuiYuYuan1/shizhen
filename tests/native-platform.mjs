import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {endianness,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import test from 'node:test';
import {chatgptDirectory,creatorProfile,dataRoot,ownedByUser,privateToUser} from '../native/platform.mjs';
import {extensionIdFromPath,macLauncher,plan,windowsLauncher} from '../scripts/install-native.mjs';

const windows = {platform:'win32', env:{LOCALAPPDATA:'C:\\Users\\张三\\AppData\\Local'}, home:'C:\\Users\\张三'};
const mac = {platform:'darwin', env:{}, home:'/Users/demo'};

test('macOS 沿用已有数据目录，Windows 使用当前用户的 LocalAppData', () => {
  assert.equal(dataRoot(mac),'/Users/demo/Library/Application Support');
  assert.equal(chatgptDirectory(mac),'/Users/demo/Library/Application Support/拾帧/ChatGPT');
  assert.equal(creatorProfile('douyin',mac),'/Users/demo/Library/Application Support/Shizhen/CreatorProfiles/douyin');
  assert.equal(chatgptDirectory(windows),'C:\\Users\\张三\\AppData\\Local\\Shizhen\\ChatGPT');
  assert.equal(creatorProfile('kuaishou',windows),'C:\\Users\\张三\\AppData\\Local\\Shizhen\\CreatorProfiles\\kuaishou');
  assert.equal(dataRoot({...windows,env:{}}),'C:\\Users\\张三\\AppData\\Local');
  // Windows reports synthetic owner and mode bits; POSIX still refuses a shared file.
  assert.equal(privateToUser({mode:0o100666},'win32'),true);
  assert.equal(ownedByUser({uid:-1},'win32'),true);
  assert.equal(privateToUser({mode:0o100644},'darwin'),false);
  assert.equal(privateToUser({mode:0o100600},'darwin'),true);
  assert.equal(ownedByUser({uid:process.getuid()+1},'darwin'),false);
});

test('扩展 ID 按 Chrome 规则计算：macOS 为 UTF-8，Windows 为 UTF-16LE 且盘符大写', () => {
  const expected = bytes => [...createHash('sha256').update(bytes).digest('hex').slice(0,32)]
    .map(d => 'abcdefghijklmnop'[parseInt(d,16)]).join('');
  assert.equal(extensionIdFromPath('/Users/demo/Projects/shizhen/extension','darwin'),'pecbkdaockimgbhiepefgdkbddcibhjn');
  const folder = 'C:\\Users\\张三\\拾帧\\extension';
  assert.equal(extensionIdFromPath(folder,'win32'),expected(Buffer.from(folder,'utf16le')));
  assert.equal(extensionIdFromPath('c:\\Users\\张三\\拾帧\\extension','win32'),extensionIdFromPath(folder,'win32'));
  assert.notEqual(extensionIdFromPath(folder,'win32'),expected(Buffer.from(folder,'utf8')));
  assert.match(extensionIdFromPath(folder,'win32'),/^[a-p]{32}$/);
});

test('Windows 注册项：ASCII 启动脚本、UTF-8 入口、HKCU 注册表与清单', () => {
  const extensionId = 'a'.repeat(32), node = 'C:\\Program Files\\nodejs\\node.exe';
  const entries = plan({...windows, root:'C:\\Users\\张三\\拾帧', node, extensionId});
  assert.deepEqual(entries.map(e => e.name),['com.shizhen.chatgpt','com.shizhen.publisher']);
  const [chatgpt] = entries;
  const folder = 'C:\\Users\\张三\\AppData\\Local\\Shizhen\\NativeMessaging\\';
  assert.deepEqual(chatgpt.files.map(f => f.path),[folder+'chatgpt-host.mjs',folder+'chatgpt-host.cmd',folder+'com.shizhen.chatgpt.json']);
  const [entry, launcher, manifest] = chatgpt.files.map(f => f.data);
  assert.match(launcher,/^[\x20-\x7e\r\n]+$/,'cmd.exe 按控制台代码页读取，启动脚本只能含 ASCII');
  assert.equal(launcher,'@echo off\r\n"'+node+'" "%~dp0chatgpt-host.mjs" chrome-extension://'+extensionId+'/ %*\r\n');
  const imported = JSON.parse(entry.match(/import\((.+)\)/)[1]);
  assert.equal(imported,'file:///C:/Users/%E5%BC%A0%E4%B8%89/%E6%8B%BE%E5%B8%A7/native/bridge.mjs');
  assert.deepEqual(JSON.parse(manifest),{name:'com.shizhen.chatgpt',description:'拾帧 ChatGPT 套餐登录与分析',
    path:folder+'chatgpt-host.cmd',type:'stdio',allowed_origins:['chrome-extension://'+extensionId+'/']});
  assert.equal(chatgpt.registry,'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.shizhen.chatgpt');
  assert.equal(chatgpt.manifest,folder+'com.shizhen.chatgpt.json');
  assert.equal(entries[1].files[0].data.includes('publish-bridge.mjs'),true);
  assert.throws(() => windowsLauncher({node:'C:\\Users\\张三\\node.exe',origin:'x',launcher:'y'}),/无法安全读取/);
  assert.throws(() => plan({...windows,node,extensionId:'not-an-id'}),/扩展 ID/);
  assert.throws(() => plan({platform:'linux',node,extensionId}),/macOS 和 Windows/);
});

test('macOS 注册项与旧安装脚本的位置一致，路径中的引号被转义', () => {
  const entries = plan({...mac, root:"/Users/demo/it's/拾帧", node:'/opt/node/bin/node', extensionId:'b'.repeat(32), only:['publisher']});
  assert.equal(entries.length,1);
  const [launcher, manifest] = entries[0].files;
  assert.equal(launcher.path,'/Users/demo/Library/Application Support/Shizhen/NativeMessaging/publish-host');
  assert.equal(launcher.mode,0o700);
  assert.equal(launcher.data,"#!/bin/sh\nexec '/opt/node/bin/node' '/Users/demo/it'\"'\"'s/拾帧/native/publish-bridge.mjs' 'chrome-extension://"+
    'b'.repeat(32)+"/' \"$@\"\n");
  assert.equal(manifest.path,'/Users/demo/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.shizhen.publisher.json');
  assert.equal(JSON.parse(manifest.data).path,launcher.path);
});

test('macOS 安装命令写入临时主目录，生成的启动文件能启动连接器，卸载后移除', {skip:process.platform !== 'darwin', timeout:20000}, async t => {
  const home = await mkdtemp(join(tmpdir(),'shizhen-home-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  const installer = fileURLToPath(new URL('../scripts/install-native.mjs',import.meta.url));
  const env = {...process.env, HOME:home};
  const id = 'e'.repeat(32);
  const diagnose = target => spawnSync(process.execPath,[installer,'--chatgpt','--check','--extension-id',target],{env, encoding:'utf8'});
  assert.equal(diagnose(id).status, 1);
  const install = spawn(process.execPath,[installer,'--chatgpt','--extension-id',id],{env});
  let output = '';
  install.stdout.on('data',chunk => { output += chunk; });
  assert.equal((await once(install,'close'))[0],0);
  assert.match(output,new RegExp('允许的扩展 ID：'+id));
  const checked = diagnose(id);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /已核对 com\.shizhen\.chatgpt/);
  assert.equal(diagnose('f'.repeat(32)).status, 1);
  assert.equal(diagnose(id).status, 0, 'checking a different ID must not update the registration');
  const wrongRemoval = spawnSync(process.execPath,[installer,'--chatgpt','--uninstall','--extension-id','f'.repeat(32)],{env});
  assert.equal(wrongRemoval.status, 1);
  assert.equal(diagnose(id).status, 0);
  const manifest = join(home,'Library','Application Support','Google','Chrome','NativeMessagingHosts','com.shizhen.chatgpt.json');
  const {path:launcher,allowed_origins:origins} = JSON.parse(await (await import('node:fs/promises')).readFile(manifest,'utf8'));
  assert.deepEqual(origins,['chrome-extension://'+id+'/']);
  // Chrome passes the calling origin as the first argument.
  const proc = spawn(launcher,['chrome-extension://'+id+'/'],{stdio:['pipe','pipe','inherit'],env});
  const closed = once(proc,'close');
  const body = Buffer.from(JSON.stringify({action:'unrecognized'})), header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  proc.stdin.write(Buffer.concat([header,body]));
  let pending = Buffer.alloc(0), reply;
  for await (const bytes of proc.stdout) {
    pending = Buffer.concat([pending,bytes]);
    if (pending.length >= 4 && pending.length >= pending.readUInt32LE() + 4) { reply = JSON.parse(pending.subarray(4).toString()); break; }
  }
  proc.stdin.end(); proc.kill(); await closed;
  assert.equal(reply.ok,false);
  const remove = spawn(process.execPath,[installer,'--chatgpt','--extension-id',id,'--uninstall'],{env});
  assert.equal((await once(remove,'close'))[0],0);
  await assert.rejects((await import('node:fs/promises')).access(manifest));
});

test('经由入口文件启动时，连接器仍校验 Chrome 传入的来源并应答', {timeout:10000}, async t => {
  // Windows starts the bridge through a generated entry file, which shifts no command-line arguments.
  const dir = await mkdtemp(join(tmpdir(),'shizhen-entry-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const bridge = fileURLToPath(new URL('../native/bridge.mjs',import.meta.url));
  const entry = join(dir,'chatgpt-host.mjs');
  await writeFile(entry,'await import('+JSON.stringify(pathToFileURL(bridge).href)+');\n');
  const origin = 'chrome-extension://'+'c'.repeat(32)+'/';
  const rejected = spawn(process.execPath,[entry,origin,origin.replace('cccc','dddd'),'--parent-window=0']);
  assert.equal((await once(rejected,'close'))[0],1);
  const proc = spawn(process.execPath,[entry,origin,origin,'--parent-window=0'],{stdio:['pipe','pipe','inherit']});
  const closed = once(proc,'close');
  const body = Buffer.from(JSON.stringify({action:'unrecognized'})), header = Buffer.alloc(4);
  const little = endianness() === 'LE';
  if (little) header.writeUInt32LE(body.length); else header.writeUInt32BE(body.length);
  proc.stdin.write(Buffer.concat([header,body]));
  let pending = Buffer.alloc(0), reply;
  for await (const bytes of proc.stdout) {
    pending = Buffer.concat([pending,bytes]);
    if (pending.length < 4) continue;
    const length = little ? pending.readUInt32LE() : pending.readUInt32BE();
    if (pending.length >= length + 4) { reply = JSON.parse(pending.subarray(4,length+4).toString()); break; }
  }
  proc.stdin.end(); proc.kill(); await closed;
  assert.deepEqual(reply,{ok:false,error:'未知的拾帧操作。'});
});
