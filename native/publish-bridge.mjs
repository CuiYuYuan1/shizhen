import {endianness} from 'node:os';
import {join} from 'node:path';
import {readFile,unlink} from 'node:fs/promises';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {stagingArea} from './publish-assets.mjs';
import {publishSession} from './publish-session.mjs';
import {remixReader} from './remix-reader.mjs';

const origin=process.argv[2];
if (!/^chrome-extension:\/\/[a-p]{32}\/$/.test(origin||'') || origin!==process.argv[3]) process.exit(1);
const assets=await stagingArea(),session=publishSession(assets),reader=remixReader();
const execute=promisify(execFile), le=endianness()==='LE';
let stopping=false;
async function stop(){if(stopping)return;stopping=true;await reader.close();await session.dispose();await assets.close();}
process.stdin.on('end',()=>{void stop()});
process.stdout.on('error',()=>{void stop()});
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{void stop().finally(()=>process.exit())});
// macOS can make a small thumbnail with Quick Look and sips. Elsewhere the workbench reads the
// staged file through asset-read and shows it directly.
async function preview(id){
  if(process.platform!=='darwin')return null;
  const a=assets.get(id), thumbnail=join(assets.dir,id+'.preview.jpg');
  let source=a.path;
  try {
    if(a.kind==='video'){
      await execute('/usr/bin/qlmanage',['-t','-s','360','-o',assets.dir,a.path],{timeout:5000});source=a.path+'.png';
    }
    await execute('/usr/bin/sips',['-s','format','jpeg','-Z','360',source,'--out',thumbnail],{timeout:4000});
    const data=await readFile(thumbnail);return data.length<=400000?'data:image/jpeg;base64,'+data.toString('base64'):null;
  } catch { return null; }
  finally{await unlink(thumbnail).catch(()=>{});if(source!==a.path)await unlink(source).catch(()=>{})}
}
async function request(m){
  switch(m.action){
    case 'remix-open':return reader.start(m.path,m.size);
    case 'remix-next':return reader.next(m.id,m.offset);
    case 'saved':{const asset=await assets.saved(m.path);return {...asset,url:await preview(asset.id)};}
    case 'begin':return assets.begin(m.name,m.size);
    case 'append':await assets.append(m.id,m.offset,m.data);return {};
    case 'finish':return assets.finish(m.id);
    case 'discard':await assets.discard(m.id);return {};
    case 'asset-read':return assets.read(m.id,m.offset);
    default:return session.run(m);
  }
}
function send(msg){
  if(stopping)return;
  const b=Buffer.from(JSON.stringify(msg)),head=Buffer.alloc(4);
  if(b.length>1024**2)throw Error('回复超过本机消息限制。');
  le?head.writeUInt32LE(b.length):head.writeUInt32BE(b.length);
  process.stdout.write(Buffer.concat([head,b]));
}
let pending=Buffer.alloc(0);
try{
  for await (const incoming of process.stdin){
    pending=Buffer.concat([pending,incoming]);
    while(pending.length>=4){
      const size=le?pending.readUInt32LE():pending.readUInt32BE();
      if(size<2 || size>1024**2) throw Error('消息长度无效。');
      if(pending.length<size+4)break;
      const msg=JSON.parse(pending.subarray(4,size+4).toString());pending=pending.subarray(size+4);
      if(!Number.isSafeInteger(msg?.seq)||msg.seq<1)throw Error('消息编号无效。');
      try{send({seq:msg.seq,ok:true,result:await request(msg)})}
      catch(e){send({seq:msg.seq,ok:false,error:String(e.message||'本机发布失败。').split('\n')[0].slice(0,280)})}
    }
  }
}finally{await stop()}
