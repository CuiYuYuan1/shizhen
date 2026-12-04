import {mkdtemp,rm,open,unlink} from 'node:fs/promises';
import {basename,extname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {publishKind} from '../extension/publish-kinds.js';
import {openSavedFile} from './saved-file.mjs';

const limit = 2 * 1024 ** 3;
export async function stagingArea() {
  const dir = await mkdtemp(join(tmpdir(),'shizhen-publish-'));
  const assets = new Map();
  let reserved = 0, closed = false;
  function begin(name,size) {
    if (closed) throw Error('素材工作台已关闭。');
    const kind = publishKind(name);
    if (!kind || typeof name !== 'string' || name !== basename(name) || /[\\/\x00-\x1f]/.test(name) || name.length>255) throw Error('请选择 JPG、PNG、WebP、MP4、MOV 或 WebM 素材。');
    if (!Number.isSafeInteger(size) || size<1 || reserved+size>limit) throw Error('本次工作台暂存素材合计上限为 2 GiB。');
    const id=randomUUID();
    const asset={id,name,kind,size,path:join(dir,id+extname(name).toLowerCase()),received:0,ready:false};
    assets.set(id,asset);reserved+=size;
    return asset;
  }
  function get(id,ready=true) {
    const asset=assets.get(id);
    if (!asset || asset.ready!==ready) throw Error('素材已失效，请重新选择。');
    return asset;
  }
  const describe = ({id,name,kind})=>({id,name,kind});
  async function discard(id) {
    const asset=assets.get(id);
    if (!asset) return;
    assets.delete(id);reserved-=asset.size;
    await unlink(asset.path).catch(e=>{if(e.code!=='ENOENT') throw e});
  }
  async function finish(id) {
    const a=get(id,false);
    if (a.received!==a.size) throw Error('素材传输不完整。');
    const file=await open(a.path,'r');
    try {
      const b=Buffer.alloc(16);const {bytesRead}=await file.read(b,0,b.length,0);
      const ext=extname(a.name).toLowerCase();
      const ok=ext==='.png' ? b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) :
        ['.jpg','.jpeg'].includes(ext) ? b[0]===255&&b[1]===216&&b[2]===255 :
        ext==='.webp' ? b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP' :
        ext==='.webm' ? b.readUInt32BE(0)===0x1a45dfa3 : ['ftyp','moov','mdat','wide','free'].includes(b.toString('ascii',4,8));
      if (bytesRead<12 || !ok || (await file.stat()).size!==a.size) throw Error('文件内容与扩展名不符，请重新选择素材。');
    } finally {await file.close()}
    a.ready=true;return describe(a);
  }
  async function saved(path) {
    if (typeof path!=='string'||!publishKind(basename(path))) throw Error('请选择支持的图片或视频。');
    const {file:input,info:s,verify}=await openSavedFile(path);
    let asset;
    try {
      asset=begin(basename(path),s.size);
      const output=await open(asset.path,'wx',0o600);
      await pipeline(input.createReadStream({end:s.size-1}),output.createWriteStream());
      await verify();
      asset.received=s.size;return await finish(asset.id);
    } catch (e) {if(asset)await discard(asset.id);throw e}
    finally {await input.close()}
  }
  async function append(id,offset,data) {
    const a=get(id,false);
    if (typeof data!=='string'||data.length>750000||!data.length||data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw Error('素材分块无效。');
    const bytes=Buffer.from(data,'base64');
    if (offset!==a.received || bytes.length+a.received>a.size) throw Error('素材传输偏移不匹配。');
    const file=await open(a.path,offset===0?'wx':'a',0o600);
    try {await file.writeFile(bytes)} finally {await file.close()}
    a.received+=bytes.length;
  }
  // The workbench builds its own preview from these chunks where the OS offers no thumbnail tool.
  async function read(id,offset) {
    const a=get(id);
    if (!Number.isSafeInteger(offset) || offset<0 || offset>a.size) throw Error('素材预览读取位置无效。');
    const length=Math.min(512*1024,a.size-offset), bytes=Buffer.alloc(length);
    const file=await open(a.path,'r');
    try {
      for (let done=0;done<length;) {
        const {bytesRead}=await file.read(bytes,done,length-done,offset+done);
        if (!bytesRead) throw Error('暂存素材不完整，请重新选择。');
        done+=bytesRead;
      }
    } finally {await file.close()}
    return {offset,size:a.size,data:bytes.toString('base64')};
  }
  return {begin:(name,size)=>describe(begin(name,size)),append,finish,saved,get,discard,read,dir,
    // Windows can hold a just-uploaded file for a moment; retry instead of leaving the folder behind.
    close:()=>{closed=true;assets.clear();reserved=0;return rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})}};
}
