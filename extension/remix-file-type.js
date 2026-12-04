import './link-formats.js';

export const attachmentMiB=12;
export const imageMiB=32;
export function savedRemixType(name) {
  const {resourceFromLink,fileFormats,canRemix}=globalThis.shizhenLinks;
  const spec=resourceFromLink('https://local.invalid/',{name});
  if (!canRemix(spec) || spec.format==='hls') throw Error('此文件格式无法准备为参考素材。');
  const limitMiB=spec.kind==='video' ? 256 : spec.kind==='image' ? imageMiB : attachmentMiB;
  return {mime:fileFormats[spec.kind][spec.format][0],limitMiB};
}
