import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import test from 'node:test';
import {douyin,readDouyinDescription,setDouyinDescription} from '../native/publish-douyin.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');

test('抖音图文准备后不发布，提交前核对正文并且只点击一次',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shizhen-dy-editor-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'sample.png');
  await writeFile(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5Qa0YAAAAASUVORK5CYII=','base64'));
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('https://creator.douyin.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`
    <button id="photos">发布图文 支持常用图片格式</button><button>发布视频 推荐MP4格式</button>
    <section hidden id="upload"><input type="file" accept="image/*" multiple hidden><button id="choose">上传图文</button></section>
    <main hidden id="editor"><input placeholder="添加作品标题"><p>已添加1张图片</p><div contenteditable="true" class="editor-comp-publish"><div class="ace-line"><span data-string data-enter>\u200b</span></div></div><button id="send">发布</button></main>
    <script>
      window.sends=0;
      photos.onclick=()=>{upload.hidden=false;history.pushState({},'', '/creator-micro/content/upload?default-tab=3');};
      choose.onclick=()=>upload.querySelector('input').click();
      upload.onchange=()=>{editor.hidden=false;history.pushState({},'', '/creator-micro/content/publish');};
      send.onclick=()=>{window.sends++;editor.hidden=true;const receipt=document.createElement('p');receipt.textContent='作品发布成功';document.body.append(receipt);};
    </script>`}));
  await page.goto(douyin.loginURL);
  assert.equal(await douyin.signedIn(page),true);
  const draft={kind:'image',title:'测试标题',description:'测试描述',files:[file],coverPath:null};
  await assert.rejects(()=>douyin.prepare(page,{...draft,files:['relative.png']}),/检查/);
  await douyin.prepare(page,draft);
  assert.equal(await page.evaluate(()=>window.sends),0);
  const desc=page.locator('.editor-comp-publish');
  await desc.evaluate((el,text)=>{
    el.querySelector('[data-string]').textContent='\u200b';
    const display=document.createElement('span');display.textContent=text;el.append(display);
  },draft.description);
  assert.equal((await desc.innerText()).replace(/\u200b/g,'').trim(),draft.description);
  assert.equal(await readDouyinDescription(page),'');
  await assert.rejects(()=>douyin.submit(page),e=>/检查/.test(e.message) && e.submitted===false);
  assert.equal(await page.evaluate(()=>window.sends),0);
  await desc.evaluate(el=>el.lastElementChild.remove());
  await setDouyinDescription(page,draft.description);
  const submissions=await Promise.allSettled([douyin.submit(page),douyin.submit(page)]);
  assert.equal(submissions.filter(s=>s.status==='fulfilled' && s.value.success).length,1);
  await assert.rejects(()=>douyin.submit(page),e=>/已提交/.test(e.message) && e.submitted!==false);
  assert.equal(await page.evaluate(()=>window.sends),1);
});

test('抖音视频和自定义封面经过各自的文件选择器，确认封面不触发发布',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shizhen-dy-video-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const video=join(dir,'sample.mp4'),cover=join(dir,'cover.png');
  await Promise.all([writeFile(video,'test media'),writeFile(cover,'test cover')]);
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('https://creator.douyin.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`
    <button id="start">发布视频 推荐MP4格式</button>
    <section id="upload" hidden><input id="film" type="file" accept="video/*" hidden><button id="choose">上传视频</button></section>
    <main id="editor" hidden><input placeholder="作品标题"><textarea placeholder="添加作品描述"></textarea><span>重新上传</span><a id="edit">编辑封面</a><button id="publish">发布</button></main>
    <section id="settings" hidden><div role="tab" id="coverTab">上传封面</div><button hidden id="pick">点击上传或直接将文件拖入此区域</button><input type="file" accept="image/*" id="photo" hidden><button id="ok" disabled>确定</button></section>
    <script>
      window.sends=0;
      start.onclick=()=>upload.hidden=false;
      choose.onclick=()=>film.click();
      film.onchange=()=>{upload.hidden=true;editor.hidden=false;history.pushState({},'','/creator-micro/content/post/video');};
      edit.onclick=()=>{editor.hidden=true;settings.hidden=false;history.pushState({},'','/creator-micro/content/publish/poster/');};
      coverTab.onclick=()=>pick.hidden=false;pick.onclick=()=>photo.click();photo.onchange=()=>{ok.disabled=false;pick.hidden=true;};
      ok.onclick=()=>{editor.hidden=false;settings.hidden=true;history.pushState({},'','/creator-micro/content/post/video');};
      publish.onclick=()=>window.sends++;
    </script>`}));
  await page.goto(douyin.loginURL);
  const r=await douyin.prepare(page,{kind:'video',files:[video],coverPath:cover,title:'测试',description:'封面'});
  assert.equal(r.ready,true);
  assert.deepEqual(await page.evaluate(()=>[film.files[0].name,photo.files[0].name,window.sends]),['sample.mp4','cover.png',0]);
});

test('抖音 ACE 正文只以结构化文本为准，真实键盘录入在失焦重绘后保留',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('https://creator.douyin.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`
    <style>.ace-line { min-height:24px; }</style>
    <div contenteditable="true" class="editor-comp-publish" id="editor"></div><button>保存修改</button>
    <script>
      window.model=[''];
      function render(){
        editor.replaceChildren(...model.map(text=>{
          const line=document.createElement('div'), leaf=document.createElement('span');
          line.className='ace-line';leaf.dataset.string='true';
          if(!text)leaf.dataset.enter='true';
          leaf.textContent=text||'\u200b';line.append(leaf);return line;
        }));
      }
      render();
      editor.addEventListener('beforeinput',e=>{
        const sel=getSelection(),node=sel.anchorNode;
        const parent=node?.nodeType===3?node.parentElement:node;
        if(!e.isTrusted || !parent?.closest('[data-string]')) return;
        if(e.inputType==='deleteContentBackward') model=[''];
        else if(e.inputType==='insertParagraph') model.push('');
        else if(e.inputType==='insertText') model[model.length-1]+=e.data;
        else return;
        e.preventDefault();render();
        const text=editor.lastElementChild.firstElementChild.firstChild;
        sel.setBaseAndExtent(text,text.length,text,text.length);
      });
      editor.addEventListener('blur',()=>setTimeout(render,40));
    </script>`}));
  await page.goto('https://creator.douyin.com/creator-micro/content/post/image?mid=fixture');
  const root=page.locator('#editor');
  await root.evaluate(el=>{const visible=document.createElement('span');visible.textContent='看起来已有正文';el.prepend(visible);});
  assert.match(await root.innerText(),/看起来已有正文/);
  assert.equal(await readDouyinDescription(page),'');
  const content='拾帧发布功能测试📷\n\n第二段 English 123';
  await setDouyinDescription(page,content);
  assert.deepEqual(await page.evaluate(()=>window.model),content.split('\n'));
  assert.equal(await readDouyinDescription(page),content);
  await setDouyinDescription(page,'更换现有正文');
  assert.equal(await readDouyinDescription(page),'更换现有正文');
  await setDouyinDescription(page,'');
  assert.equal(await readDouyinDescription(page),'');
  await root.evaluate(el=>{el.textContent='只有根节点显示的内容';});
  await assert.rejects(readDouyinDescription(page),/正文段落/);
});
