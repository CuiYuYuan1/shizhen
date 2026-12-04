import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeVideo } from '../extension/video.js';
import { tempScope } from '../extension/temp-store.js';

const dir = await mkdtemp(join(tmpdir(), 'post-media-export-'));
const base = 'https://media.example.test/';
const fetches = [];
async function fetchMedia(url) {
  assert.equal(new URL(url).origin, new URL(base).origin);
  const name = new URL(url).pathname.slice(1);
  fetches.push(name);
  return new Response(await readFile(join(dir, name)));
}
function ff(...args) {
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...args], { cwd: dir });
}
async function converted(item, fetcher = fetchMedia, options = {}) {
  const blob = await makeVideo(item, { fetchMedia: fetcher, ...options });
  assert.equal(blob.type, 'video/mp4');
  const file = join(dir, 'result.mp4');
  await writeFile(file, Buffer.from(await blob.arrayBuffer()));
  const json = execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]);
  const info = JSON.parse(json);
  assert.deepEqual(info.streams.map(s => s.codec_name).sort(), ['aac', 'h264']);
  assert.equal(info.streams.find(s => s.codec_type === 'video').width, 160);
  assert.ok(Number(info.format.duration) > 0.8);
}
try {
  ff('-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=10:duration=1',
     '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
     '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'original.mp4');
  await converted({ url: base + 'original.mp4' });
  // Node has no OPFS, so a temp scope changes nothing: the job stays in memory under 256 MiB.
  // tests/temp-store.mjs covers the disk path in Chromium.
  const scope = tempScope();
  await converted({ url: base + 'original.mp4' }, fetchMedia, { scope, spillAt: 1 });
  await assert.rejects(() => makeVideo({ url: base + 'large' }, {
    scope, fetchMedia: () => new Response('x', { headers: { 'Content-Length': 257 * 1024 ** 2 } }),
  }), /各 256 MiB 以内/);
  await scope.dispose();
  ff('-i', 'original.mp4', '-c', 'copy', 'clip.mkv');
  await converted({ url: base + 'clip.mkv', format:'mkv' });
  ff('-i', 'original.mp4', '-c', 'copy', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', 'fragmented.mp4');
  await converted({ url: base + 'fragmented.mp4' });
  ff('-i', 'original.mp4', '-map', '0:v', '-c', 'copy', 'video.mp4');
  ff('-i', 'original.mp4', '-map', '0:a', '-c', 'copy', 'audio.m4a');
  await converted({ url: base + 'video.mp4', audioUrl: base + 'audio.m4a' });
  ff('-i', 'original.mp4', '-an', '-c:v', 'copy', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'high-init.mp4', 'high.m3u8');
  ff('-i', 'original.mp4', '-an', '-vf', 'scale=80:48', '-c:v', 'libx264', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'low-init.mp4', 'low.m3u8');
  ff('-i', 'original.mp4', '-vn', '-c:a', 'copy', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'audio-init.mp4',
     '-hls_time', '1', '-hls_playlist_type', 'vod', 'sound.m3u8');
  await writeFile(join(dir, 'master.m3u8'), [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="g",NAME="Main",DEFAULT=YES,AUTOSELECT=YES,URI="sound.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=80x48,CODECS="avc1.64000a,mp4a.40.2",AUDIO="g"',
    'low.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=160x96,CODECS="avc1.64000b,mp4a.40.2",AUDIO="g"',
    'high.m3u8',
  ].join('\n')+'\n');
  await converted({ url: base + 'master.m3u8' });
  assert.ok(fetches.includes('audio-init.mp4'));
  await assert.rejects(() => makeVideo({ url: base + 'high0.m4s' }, { fetchMedia }), /播放器分片.*\.m3u8/);
  ff('-i', 'original.mp4', '-c', 'copy', '-hls_time', '1', '-hls_playlist_type', 'vod', 'muxed.m3u8');
  await converted({ url: base + 'muxed.m3u8' });
  const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nseg.ts\n';
  await assert.rejects(() => makeVideo({ url: base + 'live.m3u8' }, { fetchMedia: () => new Response(playlist) }), /直播/);
  await assert.rejects(() => makeVideo({ url: base + 'encrypted' }, {
    fetchMedia: () => new Response(playlist + '#EXT-X-KEY:METHOD=AES-128,URI="secret.key"\n#EXT-X-ENDLIST\n'),
  }), /加密/);
  await assert.rejects(() => makeVideo({ url: base + 'large' }, {
    fetchMedia: () => new Response('x', { headers: { 'Content-Length': 257 * 1024 ** 2 } }),
  }), /256 MiB/);
  await assert.rejects(() => makeVideo({ url: base + 'abort' }, {
    signal: AbortSignal.abort(), fetchMedia: () => assert.fail('aborted jobs must not fetch'),
  }), /abort/i);
  console.log('Video export checks passed: MP4, complete and standalone fragments, separate audio, highest-quality HLS + external fMP4 audio, live/encrypted/oversize rejection, cancellation.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
