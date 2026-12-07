import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

test('百度搜索只识别结果配图和所属播放器，入口共享同一地址', async t => {
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || undefined,headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const image = '<div class="cos-image"><img class="cos-image-body" src="/poster.svg"></div>';
  const player = '<video preload="none" src="https://vd3.bdstatic.com/test.mp4"></video>';
  const cover = image.replace('class="cos-image"', 'class="cos-image ala-container-video_slETS"');
  const result = (id,body,tpl='www_index') => '<div class="c-container" id="'+id+'" tpl="'+tpl+'">'+body+'</div>';
  const html = '<style>.cos-image{width:200px;height:100px}.cluster img{display:none}</style><main id="content_left">'+
    result('photo',image+'<img class="cos-avatar-img" src="/avatar.svg">','rel_baikan_index')+
    result('video',player+cover,'sg_kg_entity_san')+result('ambiguous',cover+player+player,'sg_kg_entity_san')+
    result('cluster','<div class="cluster">'+image.replace('/poster','/second')+'</div>')+'</main>'+
    '<aside id="content_right">'+image.replace('/poster','/logo')+'</aside>';
  await page.route('https://www.baidu.com/**',route=>{
    if (route.request().url().includes('.svg')) {
      return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"/>'});
    }
    return route.fulfill({contentType:'text/html',body:html});
  });
  await page.goto('https://www.baidu.com/s?wd=示例');
  await page.addScriptTag({path:fileURLToPath(new URL('../extension/link-formats.js',import.meta.url))});
  await page.addScriptTag({path:fileURLToPath(new URL('../extension/baidu-search.js',import.meta.url))});
  const actual = await page.evaluate(()=>{
    const api = globalThis.shizhenBaiduSearch;
    const at = s => api.targetFor(document.querySelector(s));
    return {photo:at('#photo .cos-image-body'),cover:at('#video .cos-image-body'),player:at('#video video'),
      ambiguous:at('#ambiguous img'),avatar:at('.cos-avatar-img'),logo:at('aside img'),
      visual:api.visualFor(document.querySelector('#cluster img')).className,items:api.scan()};
  });
  assert.equal(actual.photo.kind,'image');
  assert.equal(actual.photo.width,200);
  assert.equal(actual.cover.kind,'video');
  assert.equal(actual.cover.src,actual.player.src);
  assert.equal(actual.ambiguous,null);
  assert.equal(actual.avatar,null);
  assert.equal(actual.logo,null);
  assert.equal(actual.visual,'cos-image');
  assert.deepEqual(actual.items.map(item=>item.url),[actual.photo.src,actual.cover.src,'https://www.baidu.com/second.svg']);
  const responsive = await page.evaluate(async()=>{
    const image = document.querySelector('#photo .cos-image-body');
    image.removeAttribute('src');
    image.srcset = '/responsive.svg 1.5x';
    await image.decode();
    return globalThis.shizhenBaiduSearch.targetFor(image);
  });
  assert.equal(responsive.src,'https://www.baidu.com/responsive.svg');
  assert.equal(responsive.width,undefined);
  const full = 'https://img.example/published/full.png?signature=unchanged';
  const chosen = await page.evaluate(full=>{
    const image = document.querySelector('#photo .cos-image-body');
    image.dataset.original = full;
    return {button:shizhenBaiduSearch.targetFor(image),row:shizhenBaiduSearch.scan()[0]};
  },full);
  assert.equal(chosen.button.src,full);
  assert.equal(chosen.row.url,full);
  assert.equal(chosen.row.sourceQuality,'original');
  assert.equal(chosen.row.thumbnail,responsive.src);
  assert.equal(chosen.row.width,undefined);

  await page.evaluate(()=>history.replaceState(null,'','/'));
  assert.deepEqual(await page.evaluate(()=>globalThis.shizhenBaiduSearch.scan()),[]);
});
