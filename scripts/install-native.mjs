// Register the local connectors for this user's unpacked Chrome extension on macOS or Windows.
//   node scripts/install-native.mjs                  install both connectors for ./extension
//   node scripts/install-native.mjs --chatgpt        only the ChatGPT sign-in connector
//   node scripts/install-native.mjs --publisher      only the saved-file connector
//   node scripts/install-native.mjs --extension-id <ID> | --extension-dir <folder loaded in Chrome>
//   node scripts/install-native.mjs --check | --uninstall
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {constants,realpathSync} from 'node:fs';
import {access, chmod, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve, win32} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {dataRoot} from '../native/platform.mjs';

const run = promisify(execFile);
const repository = fileURLToPath(new URL('..', import.meta.url));

export const connectors = {
  chatgpt:{name:'com.shizhen.chatgpt', script:'bridge.mjs', launcher:'chatgpt-host', description:'拾帧 ChatGPT 套餐登录与分析'},
  publisher:{name:'com.shizhen.publisher', script:'publish-bridge.mjs', launcher:'publish-host', description:'拾帧读取已保存文件'}
};

// Chrome hashes the absolute folder path of an unpacked extension: UTF-8 on macOS, UTF-16LE with an
// upper-case drive letter on Windows. The first 32 hex digits map 0-f to a-p.
export function extensionIdFromPath(path, platform = process.platform) {
  let bytes;
  if (platform === 'win32') {
    const absolute = win32.resolve(path).replace(/^[a-z](?=:)/, letter => letter.toUpperCase());
    bytes = Buffer.from(absolute, 'utf16le');
  } else bytes = Buffer.from(path, 'utf8');
  const hex = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  return [...hex].map(digit => 'abcdefghijklmnop'[parseInt(digit, 16)]).join('');
}

// macOS records the resolved folder. On Windows, Chrome keeps the path its folder picker reports,
// which carries the on-disk letter case even when the shell's working directory was typed differently.
export function chromeFolderPath(folder, platform = process.platform) {
  if (platform !== 'win32') return realpathSync(folder);
  try { return realpathSync.native(folder); } catch { return win32.resolve(folder); }
}

const shellQuote = value => "'" + String(value).replaceAll("'", `'"'"'`) + "'";
const ascii = value => /^[\x20-\x7e]+$/.test(value);

// cmd.exe reads a batch file in the console code page, so the .cmd file itself stays ASCII. It finds
// its JavaScript next to itself through %~dp0, and that file may name any Unicode path.
export function windowsLauncher({node, origin, launcher}) {
  if (!ascii(node) || /["%]/.test(node)) throw new Error('Node.js 的路径包含 cmd.exe 无法安全读取的字符。');
  return '@echo off\r\n"' + node + '" "%~dp0' + launcher + '.mjs" ' + origin + ' %*\r\n';
}

export function windowsEntry(script) {
  return '// 由 scripts/install-native.mjs 生成。Chrome 通过同目录的 .cmd 启动本文件。\n' +
    'await import(' + JSON.stringify(pathToFileURL(script, {windows:true}).href) + ');\n';
}

export function macLauncher({node, script, origin}) {
  return '#!/bin/sh\nexec ' + [node, script, origin].map(shellQuote).join(' ') + ' "$@"\n';
}

export function registryKey(name) {
  return 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + name;
}

// Everything one installation writes, so tests can check both platforms on any machine.
export function plan({platform = process.platform, env = process.env, home = homedir(), root = repository,
  node, extensionId, only = Object.keys(connectors)}) {
  if (!['darwin','win32'].includes(platform)) throw new Error('本机连接器目前支持 macOS 和 Windows。');
  if (!/^[a-p]{32}$/.test(extensionId || '')) throw new Error('扩展 ID 无效，应为 32 个 a-p 小写字母。');
  const path = platform === 'win32' ? win32 : {join, dirname};
  const origin = 'chrome-extension://' + extensionId + '/';
  const support = dataRoot({platform, env, home});
  const folder = path.join(support, 'Shizhen', 'NativeMessaging');
  return only.map(key => {
    const connector = connectors[key];
    const script = path.join(root, 'native', connector.script);
    if (platform === 'win32') {
      const launcher = path.join(folder, connector.launcher + '.cmd');
      const manifest = path.join(folder, connector.name + '.json');
      return {key, ...connector, origin, manifest, launcher, registry:registryKey(connector.name), files:[
        {path:path.join(folder, connector.launcher + '.mjs'), data:windowsEntry(script)},
        {path:launcher, data:windowsLauncher({node, origin, launcher:connector.launcher})},
        {path:manifest, data:hostManifest(connector, launcher, origin)}
      ]};
    }
    const launcher = path.join(folder, connector.launcher);
    const manifest = path.join(support, 'Google', 'Chrome', 'NativeMessagingHosts', connector.name + '.json');
    return {key, ...connector, origin, manifest, launcher, files:[
      {path:launcher, data:macLauncher({node, script, origin}), mode:0o700},
      {path:manifest, data:hostManifest(connector, launcher, origin), mode:0o600}
    ]};
  });
}

function hostManifest(connector, launcher, origin) {
  return JSON.stringify({name:connector.name, description:connector.description, path:launcher,
    type:'stdio', allowed_origins:[origin]}, null, 2) + '\n';
}

// Windows locks a .cmd file while a connector started from it is still running.
const locked = error => process.platform === 'win32' && ['EPERM','EBUSY','EACCES'].includes(error?.code);
const lockedMessage = '连接器正在运行，请关闭拾帧工作台或退出 Chrome 后重试。';

async function writeAtomic({path, data, mode}) {
  await mkdir(dirname(path), {recursive:true, mode:0o700});
  const temporary = path + '.' + process.pid + '.tmp';
  try {
    await writeFile(temporary, data, {mode:mode ?? 0o600});
    if (mode !== undefined && process.platform !== 'win32') await chmod(temporary, mode);
    await rename(temporary, path);
  } catch (error) {
    throw locked(error) ? new Error(lockedMessage, {cause:error}) : error;
  } finally { await rm(temporary, {force:true}); }
}

// reg.exe prints in the console code page, which garbles a Chinese user name. PowerShell can answer in UTF-8.
async function registered(key) {
  const script = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' +
    '$k=Get-Item -LiteralPath \'Registry::' + key.replace(/^HKCU\\/, 'HKEY_CURRENT_USER\\') + '\' -ErrorAction SilentlyContinue;' +
    'if($k){[Console]::Out.Write($k.GetValue(\'\'))}';
  try {
    const {stdout} = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
    return stdout.trim();
  } catch {
    try {
      const {stdout} = await run('reg', ['query', key, '/ve']);
      return stdout.match(/REG_SZ\s+(.+?)\s*$/m)?.[1] || '';
    } catch { return ''; }
  }
}

async function currentPath(entry, platform) {
  if (platform === 'win32') {
    const manifest = await registered(entry.registry);
    if (!manifest) return '';
    if (manifest.toLowerCase() !== entry.manifest.toLowerCase()) return manifest;
  }
  try { return JSON.parse(await readFile(entry.manifest, 'utf8')).path || ''; }
  catch { return ''; }
}

// Prefer the 8.3 short name when Node lives under a non-ASCII folder, such as a Chinese user name.
async function windowsNode(node) {
  if (ascii(node)) return node;
  try {
    const {stdout} = await run('cmd.exe', ['/d', '/s', '/c', '"for %I in ("' + node + '") do @echo %~sI"'], {windowsVerbatimArguments:true});
    const short = stdout.trim();
    if (ascii(short) && short.toLowerCase().endsWith('.exe')) return short;
  } catch { /* Fall through to PATH. */ }
  console.warn('Node.js 位于含中文等字符的路径，且系统没有提供短路径；连接器将使用 PATH 里的 node。');
  return 'node';
}

async function checkNode(node) {
  const {stdout} = await run(node, ['-p', 'process.versions.node']);
  if (Number.parseInt(stdout, 10) < 24) throw new Error('本机连接器需要 Node.js 24 或更新版本，当前为 ' + stdout.trim() + '。');
}

async function main() {
  const {values} = parseArgs({options:{
    'extension-id':{type:'string'}, 'extension-dir':{type:'string'}, node:{type:'string'},
    chatgpt:{type:'boolean'}, publisher:{type:'boolean'}, check:{type:'boolean'}, uninstall:{type:'boolean'}, force:{type:'boolean'}, help:{type:'boolean'}
  }});
  if (values.help) {
    console.log(usage());
    return;
  }
  if (values.check && values.uninstall) throw new Error('--check 与 --uninstall 请选择一个。');
  if (values['extension-id'] && values['extension-dir']) throw new Error('--extension-id 与 --extension-dir 请选择一个。');
  const platform = process.platform;
  const only = Object.keys(connectors).filter(key => values[key]);
  const selected = only.length ? only : Object.keys(connectors);
  const folder = values['extension-dir'] || join(repository, 'extension');
  if (!values['extension-id']) {
    let manifest;
    try { manifest = JSON.parse(await readFile(join(folder,'manifest.json'),'utf8')); } catch { /* Report the actionable instruction below. */ }
    if (manifest?.background?.service_worker !== 'inline-worker.js') {
      throw new Error('此目录不是拾帧的扩展目录。请在 chrome://extensions 复制拾帧的 ID，再加 --extension-id ID；解压安装也可用 --extension-dir 指向含 manifest.json 的文件夹。');
    }
  }
  const extensionId = values['extension-id'] || extensionIdFromPath(chromeFolderPath(folder, platform), platform);
  const nodePath = values.node || process.execPath;
  if (!values.uninstall) await checkNode(nodePath);
  const node = platform === 'win32' ? await windowsNode(nodePath) : nodePath;
  const entries = plan({platform, node, extensionId, only:selected});

  if (values.check) {
    const problems = [];
    for (const entry of entries) {
      try {
        const manifest = JSON.parse(await readFile(entry.manifest,'utf8'));
        if (manifest.name !== entry.name || manifest.type !== 'stdio' || manifest.allowed_origins?.length !== 1 ||
            manifest.allowed_origins[0] !== entry.origin) throw new Error('登记的扩展 ID 或清单与本次选择不符');
        if (await currentPath(entry,platform) !== entry.launcher) throw new Error('Chrome 登记的启动文件与安装位置不符');
        for (const file of entry.files.filter(file => file.path !== entry.manifest)) {
          if (await readFile(file.path,'utf8') !== file.data) throw new Error('启动文件与当前连接器目录或 Node.js 路径不符');
        }
        await access(join(repository,'native',entry.script));
        if (platform === 'darwin') await access(entry.launcher,constants.X_OK);
        console.log('已核对 ' + entry.name);
      } catch (error) {
        problems.push(entry.name + '：' + (error.code === 'ENOENT' ? '缺少注册清单、启动文件或连接器源码' : error.message));
      }
    }
    if (problems.length) throw new Error(problems.join('\n') + '\n核对 chrome://extensions 中拾帧的 ID，再运行安装命令。');
    console.log('允许的扩展 ID：' + extensionId);
    return;
  }

  if (values.uninstall) {
    for (const entry of entries) {
      const path = await currentPath(entry, platform);
      if (!path || values.force) continue;
      if (path !== entry.launcher || !(JSON.parse(await readFile(entry.manifest,'utf8')).allowed_origins || []).includes(entry.origin)) {
        throw new Error(entry.name + ' 当前关联其他安装。请核对扩展 ID。');
      }
    }
    for (const entry of entries) {
      for (const file of entry.files) {
        await rm(file.path, {force:true}).catch(error => { throw locked(error) ? new Error(lockedMessage, {cause:error}) : error; });
      }
      if (entry.registry) await run('reg', ['delete', entry.registry, '/f']).catch(() => {});
      console.log('已移除 ' + entry.name);
    }
    return;
  }
  for (const entry of entries) {
    const existing = await currentPath(entry, platform);
    if (existing && existing.toLowerCase() !== entry.launcher.toLowerCase() && !values.force) {
      throw new Error(entry.name + ' 已由其他程序注册（' + existing + '）。确认可以覆盖时加 --force。');
    }
  }
  for (const entry of entries) {
    for (const file of entry.files) await writeAtomic(file);
    if (entry.registry) await run('reg', ['add', entry.registry, '/ve', '/t', 'REG_SZ', '/d', entry.manifest, '/f']);
    console.log('已注册 ' + entry.name + ' → ' + entry.launcher);
  }
  console.log('允许的扩展 ID：' + extensionId);
  console.log('请在 chrome://extensions 核对拾帧的 ID 与上面一致。不一致时加 --extension-id 重新运行。');
}

function usage() {
  return ['用法：node scripts/install-native.mjs [--chatgpt] [--publisher] [--extension-id ID | --extension-dir 目录]',
    '                 [--node Node.js 路径] [--force] [--check | --uninstall]',
    '--check 只核对登记的 ID、连接器文件与 Node 路径。',
    '默认为当前源码的 extension 目录注册两个本机连接器。'].join('\n');
}

// Node resolves links in the entry module's own URL, so compare real paths. A checkout reached
// through a symlink or a Windows junction must still run the installer.
const entry = path => { try { return realpathSync(resolve(path)); } catch { return resolve(path); } };
if (process.argv[1] && entry(process.argv[1]) === entry(fileURLToPath(import.meta.url))) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
