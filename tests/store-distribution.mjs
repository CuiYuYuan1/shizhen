import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import test from 'node:test';

test('商店发行物排除受限站点的页面、普通链接、媒体读取和默认按钮', async t => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dist = await mkdtemp(join(tmpdir(), 'shizhen-store-'));
  t.after(() => rm(dist, {recursive:true, force:true}));
  const packageJSON = JSON.parse(await readFile(join(root, 'package.json')));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(python, ['scripts/package.py', '--store', '--output-dir', dist], {cwd:root});
  const archive = join(dist, 'shizhen-store-' + packageJSON.version + '.zip');
  const folder = join(dist, 'bundle');
  execFileSync(python, ['-m', 'zipfile', '-e', archive, folder]);
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json')));
  assert.ok(manifest.version_name.includes('Chrome Web Store'));
  assert.equal(manifest.content_scripts[0].js[0], 'link-formats.js');
  assert.ok(manifest.content_scripts[0].exclude_matches.includes('*://*.googlevideo.com/*'));
  assert.doesNotMatch(await readFile(join(folder, 'watch-page.js'), 'utf8'), /youtubePlayback|ytInitialPlayerResponse/);

  let tabURL;
  globalThis.chrome = {runtime:{getManifest:() => manifest}, tabs:{query:async () => [{id:1, url:tabURL}]}};
  const load = name => import(pathToFileURL(join(folder, name)));
  const {scanActiveTab, scanPostLink} = await load('actions.js');
  const {mediaNetwork} = await load('network.js');
  const {inlineEnabled} = await load('settings.js');
  await load('ui-text.js');
  await assert.rejects(scanPostLink('https://youtu.be/12345678901'), error =>
    globalThis.shizhenText('en', error.message) === 'The Chrome Web Store edition does not support links from this site.');
  for (const url of ['https://m.youtube.com/watch?v=12345678901', 'https://www.youtube-nocookie.com/embed/12345678901',
    'https://youtu.be/12345678901', 'https://r1.googlevideo.com./videoplayback', 'https://cn.pornhub.com/view_video.php?viewkey=abc',
    'https://media.phncdn.com/clip.mp4', 'https://51cg55.example/clip.mp4']) {
    tabURL = url;
    await assert.rejects(scanActiveTab(), /商店版/);
    await assert.rejects(scanPostLink(url), /商店版/);
    assert.throws(() => mediaNetwork({url}), /商店版/);
    assert.equal(inlineEnabled({inlineScope:'all'}, url), false);
  }
  const file = 'https://training.example/course.pdf';
  assert.equal((await scanPostLink(file)).items[0].url, file);
  assert.equal(inlineEnabled({inlineScope:'all'}, 'https://youtube.com.training.example'), true);
});
