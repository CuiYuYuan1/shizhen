import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {watchSite,scanWatchPage,youtubePlayback} from '../extension/watch-page.js';

const id = 'aqz-KE-bpKQ', href = 'https://www.youtube.com/watch?v=' + id;
const cover = 'https://i.ytimg.com/vi/' + id + '/maxresdefault.jpg';
test('YouTube shows the current cover and explicit video attachments in the matching description',() => {
  assert.equal(watchSite(new URL(href)),'youtube');
  assert.equal(watchSite(new URL(href.replace('youtube.com','youtube.com.example'))),'');
  assert.equal(watchSite(new URL('https://cn.pornhub.com/view_video.php?viewkey=sample')),'pornhub');
  let poster = cover;
  const links = ['https://media.example.org/film.mp4','https://www.youtube.com/redirect?q=https%3A%2F%2Fmedia.example.org%2Ffilm.mp4',
    'https://other.example.org/watch','http://media.example.org/old.mp4','https://127.0.0.1/film.mp4'];
  const document = {title:'Film',querySelector(s) {
    if (s.startsWith('meta')) return {content:poster};
    if (s.includes(id)) return {querySelectorAll:() => links.map(href => ({href}))};
  }};
  const ctx = {document,URL,CSS:{escape:s=>s},location:{href},href};
  const scan = () => runInNewContext('('+scanWatchPage.toString()+')("youtube",href)',ctx);
  assert.deepEqual(Array.from(scan().items,i=>i.url),[cover,links[0]]);
  poster = cover.replace(id,'unrelated-01');
  links.length = 0;
  assert.equal(scan().items.length,0);
  assert.match(scan().hint,/YouTube Studio/);
  ctx.location.href = href.replace(id,'unrelated-01');
  assert.match(scan().hint,/已切换/);
});
test('YouTube binds ordinary complete audio/video URLs to the playing work',() => {
  const file = {height:720,width:1280,url:'https://r1.googlevideo.com/videoplayback?id=1',audioQuality:'medium',mimeType:'video/mp4; codecs="avc1.4d, mp4a.40.2"'};
  const formats=[file],video={videoWidth:1280,duration:10,currentSrc:'blob:watch'};
  const details={videoId:id,lengthSeconds:'10'};
  const ctx={URL,location:{href},window:{ytInitialPlayerResponse:{videoDetails:details,playabilityStatus:{status:'OK'},streamingData:{formats}}},
    document:{querySelector:()=>({querySelector:()=>video})}};
  const scan = () => runInNewContext('('+youtubePlayback.toString()+')({src:"blob:watch"})',ctx);
  assert.equal(scan().url,file.url);
  for (const extra of [{signatureCipher:'cipher'}, {drmFamilies:['DRM']},{audioQuality:''},{url:file.url+'&range=1-10'},{url:'https://googlevideo.com.invalid/clip.mp4'}]) {
    formats[0]={...file,...extra};
    assert.equal(scan(),null);
  }
  formats[0]=file; details.videoId='other';
  assert.equal(scan(),null);
});
