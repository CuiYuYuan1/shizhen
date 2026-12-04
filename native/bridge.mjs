import {endianness} from 'node:os';
import {status,signIn,getAccessToken,signOut} from './chatgpt-auth.mjs';
import {analyzeWithPlan,generateWithPlan} from './chatgpt-inference.mjs';

// Chrome starts one process per port. Each workbench operation owns its port and can cancel it.
const expectedOrigin = process.argv[2];
if (!/^chrome-extension:\/\/[a-p]{32}\/$/.test(expectedOrigin || '') || expectedOrigin !== process.argv[3]) process.exit(1);

const little = endianness() === 'LE';
function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > 1024 * 1024) throw new Error('模型输出过长，请缩小素材范围。');
  const header = Buffer.alloc(4);
  if (little) header.writeUInt32LE(body.length); else header.writeUInt32BE(body.length);
  process.stdout.write(Buffer.concat([header,body]));
}

const controller = new AbortController();
async function run(message) {
  const signal = controller.signal;
  switch (message?.action) {
    case 'status': return status();
    case 'signIn': return signIn({signal,openBrowser:url => send({event:'authorize',url:String(url)})});
    case 'signOut': return signOut();
    case 'analyze': return analyzeWithPlan(await getAccessToken(),message,signal);
    case 'prompt': return generateWithPlan(await getAccessToken(),message,signal,text => send({event:'delta',text}));
    default: throw new Error('未知的拾帧操作。');
  }
}

let size, started = false;
process.stdin.on('readable', () => {
  if (started) return;
  if (size === undefined) {
    const header = process.stdin.read(4);
    if (!header) return;
    size = little ? header.readUInt32LE() : header.readUInt32BE();
    if (!size || size > 17 * 1024 * 1024) process.exit(1);
  }
  const bytes = process.stdin.read(size);
  if (!bytes) return;
  started = true;
  let message;
  try { message = JSON.parse(bytes.toString('utf8')); }
  catch { send({ok:false,error:'本机连接器收到无效请求。'}); return; }
  run(message).then(result => {
    if (!controller.signal.aborted) send({ok:true,result});
  }).catch(error => {
    if (!controller.signal.aborted) send({ok:false,error:error.message || 'ChatGPT 操作失败，请重试。'});
  });
});
process.stdin.on('end', () => controller.abort());
process.stdin.on('error', () => controller.abort());
process.stdout.on('error', () => controller.abort());
