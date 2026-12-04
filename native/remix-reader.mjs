import {basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {savedRemixType} from '../extension/remix-file-type.js';
import {openSavedFile} from './saved-file.mjs';

export function remixReader() {
  let current;
  async function close() {
    const prior=current;
    current=null;
    await prior?.file.close();
  }
  async function start(path,expectedSize) {
    if (current) throw Error('当前参考素材仍在读取。');
    if (typeof path!=='string') throw Error('保存记录没有有效的文件路径。');
    const name=basename(path),{limitMiB}=savedRemixType(name);
    const source=await openSavedFile(path);
    try {
      const size=source.info.size;
      if (!Number.isSafeInteger(size)||size<1||size>limitMiB*1024**2) throw Error('此类参考素材须为非空文件且不超过 '+limitMiB+' MiB。');
      if (Number.isSafeInteger(expectedSize)&&expectedSize>0&&size!==expectedSize) throw Error('磁盘文件大小与保存记录不符，请重新选择。');
      current={...source,id:randomUUID(),offset:0};
      return {id:current.id,name,size};
    } catch(e){await source.file.close();throw e;}
  }
  async function next(id,offset) {
    if (!current || current.id!==id || current.offset!==offset) throw Error('素材读取已中断，请重新准备。');
    const file=current;
    try {
      const size=Math.min(512*1024,file.info.size-offset), bytes=Buffer.alloc(size);
      let read=0;
      while(read<size){
        const {bytesRead}=await file.file.read(bytes,read,size-read,offset+read);
        if (!bytesRead) throw Error('磁盘文件不完整，请重新选择。');
        read+=bytesRead;
      }
      file.offset+=size;
      if(file.offset===file.info.size){await file.verify();await close();}
      return {offset,data:bytes.toString('base64')};
    } catch(e){await close();throw e;}
  }
  return {start,next,close};
}
