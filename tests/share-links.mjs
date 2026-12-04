import assert from 'node:assert/strict';
import {SHORT_LINK_TIMEOUT, findLink, platformPage, resolveShortLink, spaced} from '../extension/share-links.js';
import {scanPostLink} from '../extension/actions.js';

// Share text as the apps copy it: the link sits among titles, codes, emoji and Chinese punctuation.
for (const [text, link] of [
  ['7.43 复制打开抖音，看看【小猫的作品】晒太阳 # 日常 https://v.douyin.com/iRNBho6u/ zGI:/ 08/12 x@S.yg ', 'https://v.douyin.com/iRNBho6u/'],
  ['【晒太阳】😆 AbCdEfGhIjK 😆 http://xhslink.com/a/AbCdEf123，复制本条信息，打开【小红书】App查看精彩内容！', 'http://xhslink.com/a/AbCdEf123'],
  ['【晒太阳-哔哩哔哩】 https://b23.tv/AbCdEfG', 'https://b23.tv/AbCdEfG'],
  ['https://v.kuaishou.com/AbCdEf小猫的作品 复制此消息，打开【快手】直接观看！', 'https://v.kuaishou.com/AbCdEf'],
  ['看这个（https://youtu.be/dQw4w9WgXcQ）。', 'https://youtu.be/dQw4w9WgXcQ'],
  ['看这个 https://youtu.be/dQw4w9WgXcQ。好看', 'https://youtu.be/dQw4w9WgXcQ'],
  ['链接：https://www.bilibili.com/video/BV1xx411c7mD?p=2、还有别的', 'https://www.bilibili.com/video/BV1xx411c7mD?p=2'],
  ['“https://weibo.com/1234567890/NabcdEfgh”', 'https://weibo.com/1234567890/NabcdEfgh'],
  ['see https://en.wikipedia.org/wiki/Foo_(bar).', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
  ['(https://example.com/a.pdf)', 'https://example.com/a.pdf'],
  ['下载 https://example.com/报告.pdf。', 'https://example.com/报告.pdf'],
  // Words run straight on after a post link are cut, but a page that names its post in Chinese keeps them.
  ['https://www.bilibili.com/video/BV1xx411c7mD哈哈哈', 'https://www.bilibili.com/video/BV1xx411c7mD'],
  ['https://www.douyin.com/search/小猫?modal_id=7301234567890123456', 'https://www.douyin.com/search/小猫?modal_id=7301234567890123456'],
  ['https://b23.tv/AbCdEfG\u200b复制链接', 'https://b23.tv/AbCdEfG'],
  ['token https://www.xiaohongshu.com/explore/0123456789abcdef01234567?xsec_token=AB12cd34ef=', 'https://www.xiaohongshu.com/explore/0123456789abcdef01234567?xsec_token=AB12cd34ef='],
  ['HTTPS://X.COM/user/status/123 and https://bsky.app/later', 'HTTPS://X.COM/user/status/123'],
  ['  https://files.example/report.pdf  ', 'https://files.example/report.pdf'],
  ['9.99 abc:/ 复制打开抖音，看看作品', ''],
  ['ftp://files.example/report.pdf', ''],
  ['', ''], [undefined, '']
]) assert.equal(findLink(text), link, String(text));

const page = (name, url) => ({name, url});
for (const [link, expected] of [
  // 抖音: work pages, share pages and feed modals all reopen the work page itself.
  ['https://www.douyin.com/video/7301234567890123456?previous_page=app_code_link', page('抖音','https://www.douyin.com/video/7301234567890123456')],
  ['https://douyin.com/note/7301234567890123456/', page('抖音','https://www.douyin.com/note/7301234567890123456')],
  ['https://www.iesdouyin.com/share/video/7301234567890123456/?region=CN&mid=7301&u_code=private&did=1&iid=2', page('抖音','https://www.douyin.com/video/7301234567890123456')],
  ['https://www.iesdouyin.com/share/note/7301234567890123456/', page('抖音','https://www.douyin.com/note/7301234567890123456')],
  ['https://www.iesdouyin.com/share/slides/7301234567890123456/', page('抖音','https://www.douyin.com/note/7301234567890123456')],
  ['https://m.douyin.com/share/video/7301234567890123456', page('抖音','https://www.douyin.com/video/7301234567890123456')],
  ['https://www.douyin.com/jingxuan?modal_id=7301234567890123456', page('抖音','https://www.douyin.com/video/7301234567890123456')],
  ['https://www.douyin.com/user/self?modal_id=7301234567890123456&from_tab_name=main', page('抖音','https://www.douyin.com/video/7301234567890123456')],
  ['https://www.douyin.com/user/MS4wLjABAAAA', null],
  ['https://www.douyin.com/video/123', null],
  // 小红书 keeps only the access token the web app needs to reopen a note.
  ['https://www.xiaohongshu.com/discovery/item/66A1B2C3D4E5F60718293A4B?app_platform=ios&xsec_source=app_share&type=normal&xsec_token=CBabc123XYZ%3D&author_share=1&shareRedId=private&share_id=secret',
    page('小红书','https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b?xsec_token=CBabc123XYZ%3D&xsec_source=app_share')],
  ['http://xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b', page('小红书','https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b')],
  ['https://www.xiaohongshu.com/search_result/66a1b2c3d4e5f60718293a4b?xsec_token=short&xsec_source=pc_search', page('小红书','https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b')],
  ['https://www.xiaohongshu.com/user/profile/66a1b2c3d4e5f60718293a4b', null],
  // B 站 keeps the part number and nothing else.
  ['https://www.bilibili.com/video/BV1xx411c7mD/?p=3&spm_id_from=333.1007&vd_source=private', page('B 站','https://www.bilibili.com/video/BV1xx411c7mD?p=3')],
  ['https://m.bilibili.com/video/BV1xx411c7mD?p=1&share_source=COPY', page('B 站','https://www.bilibili.com/video/BV1xx411c7mD')],
  ['https://www.bilibili.com/video/bv1xx411c7mD', page('B 站','https://www.bilibili.com/video/BV1xx411c7mD')],
  ['https://www.bilibili.com/video/AV170001/', page('B 站','https://www.bilibili.com/video/av170001')],
  ['https://www.bilibili.com/bangumi/play/ep123456', null],
  ['https://space.bilibili.com/12345', null],
  // 快手 share pages on its other domains name the same work.
  ['https://www.kuaishou.com/short-video/3xabcdefgh2345?authorId=private&streamSource=find', page('快手','https://www.kuaishou.com/short-video/3xabcdefgh2345')],
  ['https://v.m.chenzhongtech.com/fw/photo/3xabcdefgh2345?cc=share_copylink&shareId=private&shareToken=secret', page('快手','https://www.kuaishou.com/short-video/3xabcdefgh2345')],
  ['https://c.kuaishou.com/fw/photo/3xabcdefgh2345', page('快手','https://www.kuaishou.com/short-video/3xabcdefgh2345')],
  ['https://m.gifshow.com/fw/photo/3xabcdefgh2345', page('快手','https://www.kuaishou.com/short-video/3xabcdefgh2345')],
  ['https://live.kuaishou.com/u/someone', null],
  ['https://kuaishou.com.example.net/fw/photo/3xabcdefgh2345', null],
  ['https://www.zhihu.com/zvideo/1234567890123?utm_source=private', page('知乎','https://www.zhihu.com/zvideo/1234567890123')],
  ['https://www.zhihu.com/question/12345/answer/67890', null],
  ['https://tieba.baidu.com/p/8123456789?share=9105&fr=sharewise', page('贴吧','https://tieba.baidu.com/p/8123456789')],
  ['https://c.tieba.baidu.com/p/8123456789', page('贴吧','https://tieba.baidu.com/p/8123456789')],
  ['https://haokan.baidu.com/v?vid=12345678901234567&tab=recommend', page('好看视频','https://haokan.baidu.com/v?vid=12345678901234567')],
  ['https://haokan.baidu.com/v?vid=private-token', null],
  ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=private&t=42', page('YouTube','https://www.youtube.com/watch?v=dQw4w9WgXcQ')],
  ['https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share', page('YouTube','https://www.youtube.com/shorts/dQw4w9WgXcQ')],
  ['https://youtu.be/dQw4w9WgXcQ?si=private', page('YouTube','https://www.youtube.com/watch?v=dQw4w9WgXcQ')],
  ['https://www.youtube.com/@channel', null],
  ['https://www.youtube.com/watch?v=short', null],
  ['https://weibo.com/1234567890/NabcdEfgh?pagetype=profilefeed', page('微博','https://weibo.com/1234567890/NabcdEfgh')],
  ['https://m.weibo.cn/status/NabcdEfgh?sourceType=weixin', page('微博','https://m.weibo.cn/status/NabcdEfgh')],
  ['https://m.weibo.cn/detail/4987654321098765', page('微博','https://m.weibo.cn/detail/4987654321098765')],
  // X, Bluesky and file links keep the toolbar's own flow.
  ['https://x.com/user/status/123', null],
  ['https://bsky.app/profile/demo.test/post/3n2opitysuc2j', null],
  ['https://v26-web.douyinvod.com/abc/def/video/tos/main.mp4', null],
  ['https://files.example/report.pdf', null],
  ['https://user:secret@www.douyin.com/video/7301234567890123456', null],
  ['not a link', null]
]) assert.deepEqual(platformPage(link), expected, link);
assert.equal(spaced('B 站') + '分享', ' B 站分享');
assert.equal('打开' + spaced('YouTube') + '页面', '打开 YouTube 页面');

// Short links: a mocked network that redirects like the real services do.
assert.equal(SHORT_LINK_TIMEOUT, 8000);
const requests = [];
let landing = '', cancelled = 0;
const network = async (url, options) => {
  requests.push({url, options});
  const response = new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new TextEncoder().encode('<!doctype html>')); },
    cancel() { cancelled++; }
  }), {headers:{'Content-Type':'text/html'}});
  Object.defineProperty(response, 'url', {value:landing || url});
  return response;
};
for (const [link, final, expected, requested = link] of [
  ['https://v.douyin.com/iRNBho6u/', 'https://www.iesdouyin.com/share/video/7301234567890123456/?region=CN&mid=7301&u_code=private',
    page('抖音','https://www.douyin.com/video/7301234567890123456')],
  ['https://v.douyin.com/iRNBho6u/', 'https://www.douyin.com/note/7301234567890123456?previous_page=app_code_link',
    page('抖音','https://www.douyin.com/note/7301234567890123456')],
  ['http://xhslink.com/a/AbCdEf123', 'https://www.xiaohongshu.com/discovery/item/66a1b2c3d4e5f60718293a4b?xsec_token=CBabc123XYZ%3D&xsec_source=app_share&shareRedId=private',
    page('小红书','https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b?xsec_token=CBabc123XYZ%3D&xsec_source=app_share'), 'https://xhslink.com/a/AbCdEf123'],
  ['https://b23.tv/AbCdEfG', 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&share_source=COPY&share_medium=android',
    page('B 站','https://www.bilibili.com/video/BV1xx411c7mD?p=2')],
  ['https://bili2233.cn/AbCdEfG', 'https://m.bilibili.com/video/BV1xx411c7mD', page('B 站','https://www.bilibili.com/video/BV1xx411c7mD')],
  ['https://v.kuaishou.com/AbCdEf', 'https://v.m.chenzhongtech.com/fw/photo/3xabcdefgh2345?cc=share_copylink&shareToken=secret',
    page('快手','https://www.kuaishou.com/short-video/3xabcdefgh2345')],
  ['https://v.kuaishou.com/AbCdEf', 'https://www.kuaishou.com/short-video/3xabcdefgh2345?fid=private', page('快手','https://www.kuaishou.com/short-video/3xabcdefgh2345')]
]) {
  landing = final;
  const before = cancelled;
  assert.deepEqual(await resolveShortLink(link, {fetch:network}), expected, link);
  const {url, options} = requests.at(-1);
  assert.equal(url, requested);
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'follow');
  assert.equal(options.referrer, '');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(cancelled, before + 1, 'the landing page body is never read');
}
// The default deadline is eight seconds.
const timeout = AbortSignal.timeout;
let deadline;
landing = 'https://www.bilibili.com/video/BV1xx411c7mD';
AbortSignal.timeout = ms => { deadline = ms; return timeout.call(AbortSignal, ms); };
try { await resolveShortLink('https://b23.tv/AbCdEfG', {fetch:network}); } finally { AbortSignal.timeout = timeout; }
assert.equal(deadline, 8000);

// Only a work page on the short link's own platform is accepted.
for (const [link, final] of [
  ['https://v.douyin.com/iRNBho6u/', 'https://www.xiaohongshu.com/explore/66a1b2c3d4e5f60718293a4b'],
  ['https://v.douyin.com/iRNBho6u/', 'https://www.douyin.com/'],
  ['https://b23.tv/AbCdEfG', 'https://space.bilibili.com/12345'],
  ['https://b23.tv/AbCdEfG', 'https://evil.example/video/BV1xx411c7mD'],
  ['https://xhslink.com/a/expired', ''],
  ['https://v.kuaishou.com/AbCdEf', 'https://v.kuaishou.com/AbCdEf']
]) {
  landing = final;
  await assert.rejects(resolveShortLink(link, {fetch:network}), /没有指向作品页面/, link + ' → ' + final);
}
landing = '';
await assert.rejects(resolveShortLink('https://b23.tv/AbCdEfG', {fetch:network}), /这个 B 站分享链接没有指向作品页面.*在 B 站里/);
await assert.rejects(resolveShortLink('https://v.douyin.com/x/', {fetch:async () => { throw new TypeError('Failed to fetch'); }}), /无法打开这个抖音分享链接/);
const hanging = (url, {signal}) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
const started = Date.now();
// Node does not wait for AbortSignal.timeout on its own; a browser page does.
const awake = setTimeout(() => {}, 5000);
await assert.rejects(resolveShortLink('https://xhslink.com/a/slow', {fetch:hanging, timeout:60}), /打开小红书分享链接超时/);
clearTimeout(awake);
assert.ok(Date.now() - started < 2000);
// Anything that is not a short link never touches the network.
const calls = requests.length;
for (const link of ['https://www.douyin.com/video/7301234567890123456', 'https://x.com/a/status/1', 'https://douyin.com.example/abc', 'nonsense']) {
  assert.equal(await resolveShortLink(link, {fetch:network}), null);
}
assert.equal(requests.length, calls);

// The toolbar's paste box takes the whole share text.
globalThis.fetch = network;
landing = 'https://www.iesdouyin.com/share/video/7301234567890123456/?region=CN';
assert.deepEqual(await scanPostLink('7.43 复制打开抖音，看看【小猫的作品】 https://v.douyin.com/iRNBho6u/ zGI:/ 08/12'),
  {platformPage:page('抖音','https://www.douyin.com/video/7301234567890123456')});
const fetched = requests.length;
assert.deepEqual(await scanPostLink('【晒太阳-哔哩哔哩】 https://www.bilibili.com/video/BV1xx411c7mD/?p=3&vd_source=private'),
  {platformPage:page('B 站','https://www.bilibili.com/video/BV1xx411c7mD?p=3')});
assert.equal(requests.length, fetched, 'a full platform link needs no request');
globalThis.fetch = async () => assert.fail('a direct file link needs no request');
const direct = await scanPostLink('报告在这里：https://files.example/attachments/report.pdf。');
assert.equal(direct.items[0].sourceName, 'report.pdf');
assert.equal(direct.platformPage, undefined);
await assert.rejects(scanPostLink('复制打开抖音，看看作品'), /没有找到链接/);
await assert.rejects(scanPostLink('   '), /没有找到链接/);
globalThis.fetch = async () => { throw new TypeError('offline'); };
await assert.rejects(scanPostLink('https://b23.tv/AbCdEfG'), /无法打开这个 B 站分享链接/);
const actor = 'demo.example', rkey = '3n2opitysuc2j';
const post = {uri:'at://did:plc:demo/app.bsky.feed.post/' + rkey, author:{handle:actor, did:'did:plc:demo'}, record:{text:'Test'},
  embed:{$type:'app.bsky.embed.video#view', playlist:'https://video.bsky.app/video.m3u8'}};
globalThis.fetch = async () => Response.json({thread:{post}});
assert.equal((await scanPostLink('看看 https://bsky.app/profile/' + actor + '/post/' + rkey + ' 很有意思')).items[0].format, 'hls');
console.log('Share text extraction, platform page canonicalization, short-link resolution (mocked fetch) and paste-box routing passed.');
