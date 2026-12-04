// Pasted share text names a post on a video or note platform. Those pages find their own media,
// so the toolbar opens the page instead of guessing at signed media addresses.

export const SHORT_LINK_TIMEOUT = 8000;

// A link ends at whitespace, zero-width marks, CJK or full-width punctuation, emoji,
// or a character that never appears raw in a URL.
const LINK = /https?:\/\/[^\s<>"'`{}|\\^\u00b7\u200b-\u200f\u2010-\u2027\u2060\u3000-\u303f\u30fb\ufe10-\ufe1f\ufe30-\ufe6f\ufeff\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\p{Extended_Pictographic}]+/iu;

function parse(value) {
  try {
    const url = new URL(String(value));
    return ['https:','http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

// Sentence punctuation after a link belongs to the sentence. A closing bracket stays when the link opened it.
function trimEnd(link) {
  const count = (text, char) => text.split(char).length - 1;
  let end = link.length;
  while (end > 0) {
    const char = link[end - 1], head = link.slice(0, end);
    if ('.,;:!?'.includes(char) || (char === ')' && count(head,'(') < count(head,')')) ||
        (char === ']' && count(head,'[') < count(head,']'))) end--;
    else break;
  }
  return link.slice(0, end);
}

function douyin(url) {
  const host = url.hostname;
  if (['www.douyin.com','douyin.com','jingxuan.douyin.com'].includes(host)) {
    const work = url.pathname.match(/^\/(video|note)\/(\d{12,22})\/?$/);
    if (work) return 'https://www.douyin.com/' + work[1] + '/' + work[2];
    // Feed and search pages open a work in a modal that only names it in the query.
    const modal = url.searchParams.get('modal_id');
    if (/^\d{12,22}$/.test(modal || '')) return 'https://www.douyin.com/video/' + modal;
  }
  // Short links land on a share page that names the same work.
  if (/^(?:www\.)?iesdouyin\.com$|^(?:www|m)\.douyin\.com$/.test(host)) {
    const shared = url.pathname.match(/^\/share\/(video|note|slides)\/(\d{12,22})\/?$/);
    if (shared) return 'https://www.douyin.com/' + (shared[1] === 'video' ? 'video' : 'note') + '/' + shared[2];
  }
  return '';
}

function xiaohongshu(url) {
  if (!['www.xiaohongshu.com','xiaohongshu.com'].includes(url.hostname)) return '';
  const note = url.pathname.match(/^\/(?:explore|discovery\/item|search_result)\/([a-f\d]{24})\/?$/i)?.[1];
  if (!note) return '';
  // The web app refuses a bare note ID. Share tracking and user IDs stay behind.
  const page = new URL('https://www.xiaohongshu.com/explore/' + note.toLowerCase());
  const token = url.searchParams.get('xsec_token');
  if (token && /^[\w+/=-]{8,256}$/.test(token)) {
    page.searchParams.set('xsec_token', token);
    const from = url.searchParams.get('xsec_source');
    if (/^[a-z_]{1,32}$/.test(from || '')) page.searchParams.set('xsec_source', from);
  }
  return page.href;
}

function bilibili(url) {
  if (!['www.bilibili.com','bilibili.com','m.bilibili.com'].includes(url.hostname)) return '';
  const video = url.pathname.match(/^\/video\/(BV[a-z\d]{10}|av\d{1,20})\/?$/i)?.[1];
  if (!video) return '';
  // Only the prefix is case-insensitive. The rest of a BV ID is not.
  const page = new URL('https://www.bilibili.com/video/' + (/^bv/i.test(video) ? 'BV' : 'av') + video.slice(2));
  const part = url.searchParams.get('p');
  if (/^[1-9]\d{0,3}$/.test(part || '') && part !== '1') page.searchParams.set('p', part);
  return page.href;
}

function kuaishou(url) {
  const host = url.hostname;
  const id = (['www.kuaishou.com','kuaishou.com'].includes(host) && url.pathname.match(/^\/short-video\/([\w-]{6,40})\/?$/)?.[1]) ||
    // Share pages live on several Kuaishou domains and name the same work.
    (/(^|\.)(?:kuaishou|chenzhongtech|gifshow|kuaishouapp)\.com$/.test(host) && url.pathname.match(/^\/fw\/photo\/([\w-]{6,40})\/?$/)?.[1]);
  return id ? 'https://www.kuaishou.com/short-video/' + id : '';
}

function zhihu(url) {
  const id = ['www.zhihu.com','zhihu.com'].includes(url.hostname) && url.pathname.match(/^\/zvideo\/(\d{1,22})\/?$/)?.[1];
  return id ? 'https://www.zhihu.com/zvideo/' + id : '';
}

function tieba(url) {
  const id = ['tieba.baidu.com','c.tieba.baidu.com'].includes(url.hostname) && url.pathname.match(/^\/p\/(\d{1,22})\/?$/)?.[1];
  return id ? 'https://tieba.baidu.com/p/' + id : '';
}

function haokan(url) {
  const id = url.hostname === 'haokan.baidu.com' && url.pathname === '/v' && url.searchParams.get('vid');
  return /^\d{1,20}$/.test(id || '') ? 'https://haokan.baidu.com/v?vid=' + id : '';
}

function youtube(url) {
  const host = url.hostname;
  let id, shorts = false;
  if (host === 'youtu.be') id = url.pathname.match(/^\/([\w-]{11})\/?$/)?.[1];
  else if (['www.youtube.com','youtube.com','m.youtube.com'].includes(host)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else {
      id = url.pathname.match(/^\/shorts\/([\w-]{11})\/?$/)?.[1];
      shorts = Boolean(id);
    }
  }
  if (!/^[\w-]{11}$/.test(id || '')) return '';
  return 'https://www.youtube.com/' + (shorts ? 'shorts/' : 'watch?v=') + id;
}

function weibo(url) {
  if (['weibo.com','www.weibo.com'].includes(url.hostname)) {
    const post = url.pathname.match(/^\/(\d{1,20})\/([a-z\d]{9}|\d{12,20})\/?$/i);
    if (post) return 'https://weibo.com/' + post[1] + '/' + post[2];
  }
  if (url.hostname === 'm.weibo.cn') {
    const post = url.pathname.match(/^\/(detail|status)\/([a-z\d]{9,20})\/?$/i);
    if (post) return 'https://m.weibo.cn/' + post[1] + '/' + post[2];
  }
  return '';
}

const platforms = [
  {name:'抖音', page:douyin, short:['v.douyin.com']},
  {name:'小红书', page:xiaohongshu, short:['xhslink.com']},
  {name:'B 站', page:bilibili, short:['b23.tv','bili2233.cn']},
  {name:'快手', page:kuaishou, short:['v.kuaishou.com']},
  {name:'知乎', page:zhihu},
  {name:'贴吧', page:tieba},
  {name:'好看视频', page:haokan},
  {name:'YouTube', page:youtube},
  {name:'微博', page:weibo}
];
const shortPlatform = url => platforms.find(platform => platform.short?.includes(url.hostname));

// Chinese text puts a space between itself and a Latin name such as「B 站」or「YouTube」.
export function spaced(name) {
  return (/^[a-z\d]/i.test(name) ? ' ' : '') + name + (/[a-z\d]$/i.test(name) ? ' ' : '');
}

// The first http(s) link in pasted text, or '' when there is none.
export function findLink(text) {
  const found = String(text ?? '').match(LINK)?.[0];
  if (!found) return '';
  const link = trimEnd(found);
  // Share text sometimes runs the title straight on after the link. Short codes and post IDs are ASCII,
  // while a file link may carry a raw Chinese filename, so cut only when that names a platform link.
  const ascii = trimEnd(link.match(/^[\x21-\x7e]+/)[0]);
  const named = value => {
    const url = parse(value);
    return Boolean(url && (shortPlatform(url) || platformPage(url)));
  };
  return ascii !== link && !platformPage(link) && named(ascii) ? ascii : link;
}

// {name, url} with the canonical page address, or null for any other link.
export function platformPage(value) {
  const url = parse(value);
  if (!url) return null;
  for (const {name, page} of platforms) {
    const canonical = page(url);
    if (canonical) return {name, url:canonical};
  }
  return null;
}

// Follows a short link to the page it names, or returns null for any other link. The request carries
// no cookies or referrer and reads no content. Only a page on the short link's own platform counts.
export async function resolveShortLink(value, {fetch = globalThis.fetch, timeout = SHORT_LINK_TIMEOUT} = {}) {
  const url = parse(value);
  const platform = url && shortPlatform(url);
  if (!platform) return null;
  const name = spaced(platform.name);
  const signal = AbortSignal.timeout(timeout);
  let response;
  try {
    response = await fetch('https://' + url.hostname + url.pathname + url.search, {method:'GET', credentials:'omit',
      redirect:'follow', referrer:'', referrerPolicy:'no-referrer', cache:'no-store', signal});
  } catch (error) {
    if (signal.aborted) throw new Error('打开' + name + '分享链接超时，请稍后重试。', {cause:error});
    throw new Error('无法打开这个' + name + '分享链接，请检查网络后重试。', {cause:error});
  }
  await response.body?.cancel().catch(() => {});
  const landing = parse(response.url);
  const canonical = landing && platform.page(landing);
  if (!canonical) throw new Error('这个' + name + '分享链接没有指向作品页面，可能已失效。请在' + name + '里重新复制分享链接。');
  return {name:platform.name, url:canonical};
}
