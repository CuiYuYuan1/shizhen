import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {kuaishou} from '../native/publish-kuaishou.mjs';

test('快手拒绝越界图集、站外页面和不支持的素材，上传前停止',async t=>{
  const temp = await mkdtemp(join(tmpdir(),'ks-files-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const image = join(temp,'one.png');
  await writeFile(image,'test');
  const page = {url:()=> 'https://elsewhere.example/profile'};
  const draft = {kind:'image',files:[image],title:'标题',description:'正文'};
  assert.equal(await kuaishou.signedIn(page),false);
  await assert.rejects(kuaishou.prepare(page,{...draft,files:Array(32).fill(image)}),/31/);
  await assert.rejects(kuaishou.prepare(page,{...draft,kind:'video',files:[image,image]}),/一个视频/);
  await assert.rejects(kuaishou.prepare(page,{...draft,files:['relative.png']}),/完整路径/);
  await assert.rejects(kuaishou.prepare(page,{...draft,files:[join(temp,'image.gif')]}),/WebP/);
  await assert.rejects(kuaishou.prepare(page,draft),/官方/);
  await assert.rejects(kuaishou.submit(page),e=>/尚未准备/.test(e.message) && e.submitted===false);
});

test('快手图集上传校验、准备与单次提交是独立步骤',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
  t.after(()=>browser.close());
  const temp = await mkdtemp(join(tmpdir(),'ks-form-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const files = [join(temp,'a.png'),join(temp,'b.png')];
  for (const file of files) await writeFile(file,'test');
  const page = await browser.newPage();
  await page.route('https://cp.kuaishou.com/**',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:new URL(r.request().url()).pathname==='/profile' ? '<h1>新的创作</h1>' :
    '<button role="tab" aria-selected="true">上传图文</button><section role="tabpanel" aria-label="上传图文">'+
    '<input id="photos" type="file" multiple><button>上传图片</button><div id="details" hidden>'+
    '<input placeholder="标题"><div contenteditable="true" data-placeholder="描述"></div><button id="send">发布</button></div></section>'+
    '<output></output><script>photos.onchange=()=>{details.hidden=false};send.onclick=()=>{const o=document.querySelector("output");o.dataset.count=Number(o.dataset.count||0)+1;o.textContent="发布成功"};</script>'}));
  await page.goto(kuaishou.loginURL);
  assert.equal(await kuaishou.signedIn(page),true);
  const draft={kind:'image',title:'草稿标题',description:'两张图',files};
  assert.deepEqual(await kuaishou.prepare(page,draft),{ready:true});
  assert.deepEqual(await page.locator('#photos').evaluate(el=>Array.from(el.files,f=>f.name)),['a.png','b.png']);
  assert.equal(await page.locator('output').textContent(),'');
  const [first,duplicate] = await Promise.allSettled([kuaishou.submit(page),kuaishou.submit(page)]);
  assert.deepEqual(first,{status:'fulfilled',value:{success:true}});
  assert.equal(duplicate.status,'rejected');
  await assert.rejects(kuaishou.submit(page),e=>/已提交|尚未准备/.test(e.message) && e.submitted!==false);
  assert.equal(await page.locator('output').getAttribute('data-count'),'1');
});
