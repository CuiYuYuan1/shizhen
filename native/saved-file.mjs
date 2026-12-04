import {open,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename,dirname,isAbsolute,normalize} from 'node:path';


// Both workbenches consume Chrome's completed download path inside the extension's download folder:
// 拾帧/ or, with「按来源网站分文件夹」, 拾帧/<site>/. Every folder level must be a real directory.
export async function openSavedFile(path) {
  const moved = () => Error('文件已移动或另存到其他目录，请选择本地文件。');
  if (typeof path!=='string'||!isAbsolute(path)||normalize(path)!==path) throw moved();
  const parent = dirname(path), grand = dirname(parent);
  const levels = basename(parent)==='拾帧' ? [parent] : basename(grand)==='拾帧' && grand!==parent ? [parent,grand] : null;
  if (!levels) throw moved();
  for (const folder of levels) if (!(await lstat(folder)).isDirectory()) throw moved();
  const root = await realpath(levels.at(-1));
  if (basename(root)!=='拾帧' || (levels.length===2 && dirname(await realpath(parent))!==root)) throw moved();
  // Windows has neither flag, so refuse a linked file explicitly before opening it.
  if (constants.O_NOFOLLOW === undefined && (await lstat(path)).isSymbolicLink()) throw Error('请选择普通媒体文件。');
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0)|(constants.O_NONBLOCK ?? 0));
  try {
    const info=await file.stat();
    if (!info.isFile()) throw Error('请选择普通媒体文件。');
    async function verify() {
      const after=await lstat(path);
      if (info.dev!==after.dev || info.ino!==after.ino || info.size!==after.size || info.mtimeMs!==after.mtimeMs) {
        throw Error('文件在读取期间发生了变化，请重新选择。');
      }
    }
    return {file,info,verify};
  } catch(e){await file.close();throw e;}
}
