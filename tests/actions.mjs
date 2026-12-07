import assert from 'node:assert/strict';
import {scanActiveTab, scanPostLink} from '../extension/actions.js';
import {filename, mediaURL, normalizedItem, mediaQualityLabel, permissionPattern, resourceFilename, resourceFromLink} from '../extension/shared.js';
import {blueskyMedia} from '../extension/bluesky.js';
import {communityVideo} from '../extension/community-video.js';

const quality = fields => mediaQualityLabel(normalizedItem({kind:'image',format:'png',url:'https://example.org/image.png',...fields}));
assert.equal(quality({sourceQuality:'candidate',width:300,height:200}),'网页版本 · 300 × 200 像素');
assert.equal(quality({sourceQuality:'4K',width:Infinity,height:200}),'尺寸未知');
assert.equal(quality({url:'https://pbs.twimg.com/media/a?format=png&name=orig'}),'原图 · 尺寸未知');
assert.equal(quality({kind:'video',width:1080,height:1920,sourceQuality:'original'}),'1080p · 1080 × 1920 像素');
assert.equal(quality({kind:'video',width:1920,height:800}),'1920 × 800 像素');
assert.equal(quality({kind:'video',width:0,height:1080}),'分辨率未知');
assert.equal(quality({kind:'audio',format:'mp3'}),'');

const id='123456789123456789';
const mediaDetails=[
  {type:'photo',media_url_https:'https://pbs.twimg.com/media/picture.jpg'},
  {type:'video',video_info:{variants:[{content_type:'video/mp4',bitrate:1000,url:'https://video.twimg.com/vid/720x1280/clip.mp4'}]}}
];
let pageUrl='https://x.com/sample/status/'+id+'/video/2';
let resources=[];
globalThis.chrome={tabs:{query:async()=>[{id:42,url:pageUrl}]},scripting:{executeScript:async()=>[{result:{pageUrl,title:'Post',items:[],xPostId:id,resources}}]}};
const fakeX='https://x.com.example.net/a/status/1234';
globalThis.fetch=async(value, options)=>{
  assert.equal(value,fakeX);
  assert.equal(options.method,'HEAD');
  return new Response(null,{headers:{'Content-Type':'text/html'}});
};
await assert.rejects(scanPostLink(fakeX), /指向网页/);
globalThis.fetch=async()=>Response.json({id_str:id,mediaDetails});
await assert.rejects(scanPostLink('https://x.com/user'), /status/);
assert.equal((await scanPostLink(pageUrl)).items[0].label,'附件 2 · 帖子视频');
const selected=await scanActiveTab();
assert.equal(selected.items.length,1);
assert.equal(selected.sourceURL,'https://x.com/i/web/status/'+id);
assert.equal(selected.items[0].kind,'video');
assert.match(selected.items[0].label,/附件 2/);
pageUrl='https://x.com/sample/status/'+id+'/video/1';
assert.equal((await scanActiveTab()).items.length,0);
pageUrl='https://x.com/sample/status/'+id;
assert.equal((await scanActiveTab()).items.length,2);
const pdf = 'https://files.example/attachments/f?id=32&filename=Report%20Q4.PDF';
resources=[{url:pdf,label:'报表'},{url:pdf,label:'重复报表'}];
assert.deepEqual((await scanActiveTab()).items.map(i=>i.kind), ['image','video','document']);
pageUrl += '/video/2';
assert.equal((await scanActiveTab()).items.length,1);
const directScan=await scanPostLink(pdf);
assert.equal(directScan.sourceURL,'https://files.example/');
const attachment=directScan.items[0];
assert.equal(attachment.sourceName,'Report Q4.PDF');
assert.equal(resourceFilename('Post',attachment,'pdf'),'拾帧/Report Q4.pdf');
assert.equal(resourceFilename('Post',{sourceName:'../.dir/报表.XLSX'},'xlsx'),'拾帧/报表.xlsx');
const long='q'.repeat(250)+'.xlsx';
assert.equal(resourceFilename('Post',normalizedItem(resourceFromLink('https://example.org/'+long)),'xlsx'),'拾帧/'+long);
assert.equal(resourceFilename('',{sourceName:'report.v2'},'docx'),'拾帧/report.v2.docx');
assert.equal(resourceFilename('',{sourceName:'report.pdf.exe'},'pdf'),'拾帧/report.pdf');
assert.throws(()=>resourceFilename('',{sourceName:'report.pdf'},'exe'),/格式/);
assert.ok(Buffer.byteLength(resourceFilename('',{sourceName:'山'.repeat(140)+'.docx'},'docx').split('/')[1])<=255);
assert.equal(resourceFromLink('https://example.org/report.pdf',{mime:'text/html'}),null);
assert.equal(resourceFromLink('https://example.org/page'),null);
assert.equal(resourceFromLink('file:///tmp/report.pdf'),null);
assert.equal(resourceFromLink('https://example.org/a.opus',{mime:'audio/ogg; codecs=opus'}).format,'opus');
assert.throws(()=>normalizedItem({kind:'document',format:'html',url:pdf}));
assert.throws(()=>normalizedItem({kind:'audio',format:'mp4',url:pdf}));
pageUrl='https://example.org/report.pdf';
chrome.scripting.executeScript=async()=>{throw new Error('PDF viewer blocks injection');};
assert.equal((await scanActiveTab()).items[0].sourceName,'report.pdf');
pageUrl='https://forum.example/gallery';
let helperLoaded=false;
chrome.scripting.executeScript=async({target,files})=>{
  if (!target.documentIds) return [{documentId:'gallery',result:{needsImageHelper:true}}];
  assert.deepEqual(target,{tabId:42,documentIds:['gallery']});
  if (files) {
    assert.deepEqual(files,['link-formats.js']);
    helperLoaded=true;
    return [];
  }
  assert.ok(helperLoaded);
  return [{documentId:'gallery',result:{pageUrl,items:[{kind:'image',url:pageUrl+'/full.jpg',format:'jpeg'}]}}];
};
assert.equal((await scanActiveTab()).items[0].url,pageUrl+'/full.jpg');
const endpoint='https://files.example/download/8';
let headRequests=0;
let headers={'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename=fallback.xls; filename*=UTF-8'zh'%E6%9C%88%E6%8A%A5.xlsx"};
globalThis.fetch=async(value,options)=>{
  assert.equal(value,endpoint);
  assert.equal(options.method,'HEAD');
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'manual');
  headRequests++;
  return new Response(null,{headers});
};
assert.equal((await scanPostLink(endpoint)).items[0].sourceName,'月报.xlsx');
assert.equal(headRequests,1);
headers={'Content-Disposition':'attachment; filename="two; parts.pdf"; filename*=utf-8\'\'%zz'};
assert.equal((await scanPostLink(endpoint)).items[0].sourceName,'two; parts.pdf');
headers={'Content-Type':'application/pdf','Content-Disposition':'inline; filename="report.v2"'};
assert.equal(resourceFilename('',(await scanPostLink(endpoint)).items[0],'pdf'),'拾帧/report.v2.pdf');
headers={'Content-Type':'text/html','Content-Disposition':'attachment;filename=fake.pdf'};
await assert.rejects(scanPostLink(endpoint),/指向网页/);
globalThis.fetch=async()=>new Response(null,{status:405});
await assert.rejects(scanPostLink(endpoint),/405/);
globalThis.fetch=async()=>new Response(null,{status:302});
await assert.rejects(scanPostLink(endpoint),/重定向/);
const actor='demo.example', rkey='3n2opitysuc2j';
const post={uri:'at://did:plc:demo/app.bsky.feed.post/'+rkey,author:{handle:actor,did:'did:plc:demo'},record:{text:'Test'},embed:{$type:'app.bsky.embed.video#view',playlist:'https://video.bsky.app/video.m3u8'}};
globalThis.fetch=async()=>Response.json({thread:{post}});
assert.equal((await blueskyMedia('https://bsky.app/profile/'+actor+'/post/'+rkey)).items[0].format,'hls');
assert.equal(await blueskyMedia('https://bsky.app/profile/other.example/post/'+rkey),null);
assert.equal(permissionPattern('http://localhost:8181/video.mp4'),'http://localhost/*');
assert.throws(()=>mediaURL('file:///x'));
assert.throws(()=>mediaURL('https://user:pass@example.com/x'));
const path=filename('../some / post\u000b','clip:1','mp4');
assert.equal(path.split('/').length,2);
assert.ok(!path.includes('..'));
assert.ok(Buffer.byteLength(filename('山'.repeat(140),'花'.repeat(100),'mp4').split('/')[1])<255);
const feed = new URL('https://www.douyin.com/');
const sourceURL = 'https://www.douyin.com/video/1234567890123456';
const tabTarget = {tabId:42,documentIds:['original']};
const video = {kind:'video',format:'mp4',url:'https://v.example.douyinvod.com/main.mp4'};
let playerResult = {item:video,sourceURL};
chrome.scripting.executeScript = async ({target}) => {
  assert.deepEqual(target,tabTarget);
  return [{result:playerResult}];
};
assert.equal((await communityVideo(feed,tabTarget,{postURL:sourceURL})).item.url,video.url);
assert.equal(await communityVideo(feed,tabTarget,{postURL:sourceURL.replace('www.douyin.com','elsewhere.example')}),null);
for (const url of ['not a URL','http://v.douyinvod.com/main.mp4','https://douyinvod.com.example/main.mp4']) {
  playerResult = {item:{...video,url},sourceURL};
  assert.equal(await communityVideo(feed,tabTarget),null);
}
const noteURL = 'https://www.xiaohongshu.com/explore/0123456789abcdef01234567';
const photo = {kind:'image',format:'image',url:'https://preview.xhscdn.com/photo.jpg',label:'笔记图片 1'};
let gallery = null;
chrome.scripting.executeScript = async ({func}) => {
  if (func.name === 'scanPage') return [{documentId:'original',result:{pageUrl:noteURL,title:'笔记',
    items:[{...photo,url:'https://recommend.example/another.jpg'}],
    resources:[{url:'https://footer.example/footer.pdf'}]}}];
  return [{result:func.name === 'readNoteImages' ? gallery : null}];
};
assert.equal((await scanActiveTab()).items.length,0);
gallery = {title:'当前图集',sourceURL:noteURL,items:[photo]};
assert.deepEqual((await scanActiveTab()).items.map(item=>item.url),[photo.url]);
const article = {pageUrl:'https://forum.test/posts/2',title:'嵌入视频',items:[],frameURLs:['https://player.test/embed/2']};
const iframeVideo = {kind:'video',url:'https://cdn.test/clip.mp4',format:'mp4',label:'片段'};
let topDocument = 'original';
chrome.scripting.executeScript = async ({target,args}) => {
  if (!target.allFrames) return [{frameId:0,documentId:'original',result:article}];
  assert.deepEqual(args[1],article.frameURLs);
  return [
    {frameId:0,documentId:topDocument,result:null},
    {frameId:3,documentId:'player',result:{pageUrl:article.frameURLs[0],items:[iframeVideo]}},
    {frameId:5,documentId:'sidebar',result:{pageUrl:'https://ads.test/embed',items:[{...iframeVideo,url:'https://cdn.test/ad.mp4'}]}}
  ];
};
assert.deepEqual((await scanActiveTab()).items.map(item=>item.url),[iframeVideo.url]);
topDocument = 'new-page';
assert.deepEqual((await scanActiveTab()).items,[]);
console.log('Exact X attachment, Bluesky identity, filename and permission checks passed.');
