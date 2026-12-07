import {scanDouyinMedia} from './douyin-media.js';
import {scanNoteMedia} from './note-media.js';
import {normalizedItem,mediaURL} from './shared.js';
import './note-images.js';

export function notePage(page) {
  return page.origin === 'https://www.xiaohongshu.com' && /^\/(?:explore|discovery\/item|search_result)\/[a-f0-9]{24}\/?$/i.test(page.pathname);
}

export async function noteImages(page,documentTarget,selection = null) {
  if (!notePage(page)) return null;
  const [{result} = {}] = await chrome.scripting.executeScript({target:documentTarget,world:'MAIN',
    func:globalThis.shizhenNoteImages.scan,args:[selection]});
  if (result?.sourceURL !== page.origin + page.pathname || !Array.isArray(result.items)) return null;
  function noteImageURL(raw) {
    if (typeof raw !== 'string' || !URL.canParse(raw)) return null;
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /(^|\.)(xhscdn|rednotecdn)\.com$/.test(url.hostname) ? url.href : null;
  }
  const items = [];
  for (const item of result.items.slice(0,100)) {
    const url = noteImageURL(item?.url);
    if (item?.kind !== 'image' || !url) continue;
    items.push(normalizedItem({kind:'image',format:'image',url,thumbnail:noteImageURL(item.thumbnail) || undefined,
      label:item.label,width:item.width,height:item.height,sourceQuality:item.sourceQuality}));
  }
  // The page address carries the xsec_token that 小红书 needs to reopen this note from 最近保存.
  return items.length ? {items,title:String(result.title || '').slice(0,200),sourceURL:page.href} : null;
}

// A page-world reader must return a source from that community's video CDN.
export async function communityVideo(page,documentTarget,selection = null) {
  if (page.protocol !== 'https:') return null;
  const douyin = ['www.douyin.com','jingxuan.douyin.com','douyin.com'].includes(page.host);
  const note = ['www.xiaohongshu.com','xiaohongshu.com'].includes(page.host) &&
    /^\/(?:explore|discovery\/item|search_result)\/[a-f0-9]{24}\/?$/i.test(page.pathname);
  const zhihu = page.host === 'www.zhihu.com' && /^\/zvideo\/\d+\/?$/.test(page.pathname);
  if (!douyin && !note && !zhihu) return null;
  const [{result} = {}] = await chrome.scripting.executeScript({target:documentTarget,world:'MAIN',
    func:douyin ? scanDouyinMedia : scanNoteMedia,args:[selection]});
  if (result?.item?.kind !== 'video' || !['mp4','hls'].includes(result.item.format)) return null;
  const {url,format,width,height,label} = result.item;
  let src,post;
  try {
    src = mediaURL(url);
    post = mediaURL(result.sourceURL);
  } catch { return null; }
  const cdn = douyin ? /(^|\.)douyinvod\.com$/ : note ? /(^|\.)(xhscdn|rednotecdn)\.com$/ : /(^|\.)(vzuu|zhimg)\.com$/;
  if (src.protocol !== 'https:' || src.port || !cdn.test(src.hostname)) return null;
  if (douyin) {
    if (post.origin !== 'https://www.douyin.com' || !/^\/video\/\d{1,22}$/.test(post.pathname)) return null;
    if (selection?.postURL) {
      if (!URL.canParse(selection.postURL)) return null;
      const clicked = new URL(selection.postURL);
      if (![post.origin,page.origin].includes(clicked.origin) || clicked.pathname.replace(/\/$/,'') !== post.pathname) return null;
    }
  } else if (post.origin !== page.origin || post.pathname !== page.pathname) return null;
  return {item:normalizedItem({kind:'video',url:src.href,format,width,height,label}),
    title:String(result.title || '').slice(0,200),sourceURL:douyin ? post.origin + post.pathname : page.href};
}
