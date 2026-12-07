import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN || undefined});
const page = await browser.newPage();
const id = '65fa12345678901234567890';
const route = 'https://www.xiaohongshu.com/explore/'+id;
const ids = ['1040g1a01234567890123456','1040g2a01234567890123457'];
const files = ids.map(i=>'https://sns-webpic-qc.xhscdn.com/dated/'+i+'!web_default');
const previews = ids.map(i=>'https://sns-webpic-qc.xhscdn.com/cache/'+i+'!web_preview');
try {
  const png = async(width,height)=>Buffer.from(await page.evaluate(([w,h])=>{
    const image=document.createElement('canvas'); image.width=w; image.height=h;
    return image.toDataURL().split(',')[1];
  },[width,height]),'base64');
  const [preview,original,largeFile]=await Promise.all([png(160,100),png(1280,960),png(1600,1200)]);
  await page.route('https://sns-webpic-qc.xhscdn.com/**',route=>{
    const query = new URL(route.request().url()).searchParams;
    const body = query.has('quality') ? largeFile : query.has('token') ? original : preview;
    return route.fulfill({contentType:'image/png',headers:{'Access-Control-Allow-Origin':'*'},body});
  });
  const slide = (i,active=false)=>'<div class="swiper-slide '+(active?'swiper-slide-active':'')+'" data-swiper-slide-index="'+i+
    '"><div class="note-slider-img"><img src="'+previews[i]+'"></div></div>';
  await page.route(route,request=>request.fulfill({contentType:'text/html',body:'<main id="noteContainer"><h1 id="detail-title">旅行</h1>'+
    '<div class="note-slider">'+slide(1)+slide(0,true)+slide(1)+slide(0)+'</div><aside><img src="'+previews[0]+'"></aside></main>'}));
  await page.goto(route);
  await page.addScriptTag({path:fileURLToPath(new URL('../extension/note-images.js',import.meta.url))});
  await page.evaluate(({id,files,previews})=>{
    const imageList=files.map((url,i)=>({url:'',urlDefault:url.replace('https:','http:'),infoList:[{imageScene:'WB_PRV',url:previews[i]}],width:2000,height:1200}));
    window.__INITIAL_STATE__={note:{noteDetailMap:{[id]:{note:{noteId:id,type:'normal',imageList}}}}};
  },{id,files,previews});
  const items = await page.evaluate(()=>shizhenNoteImages.scan().items);
  assert.deepEqual(items.map(i=>[i.url,i.label]),files.map((u,i)=>[u,'笔记图片 '+(i+1)]));
  assert.equal(items[0].sourceQuality,'candidate');
  assert(!items[0].width); // Uploaded dimensions differ from the public rendition.
  const first = await page.locator('.swiper-slide-active img').evaluate(el=>shizhenNoteImages.target(el));
  assert.equal(first.noteImageIndex,0);
  assert.equal((await page.evaluate(t=>shizhenNoteImages.scan(t),first)).items[0].url,files[0]);
  assert.equal(await page.locator('.swiper-slide img').first().evaluate(el=>shizhenNoteImages.target(el)),null);
  assert.equal(await page.locator('aside img').evaluate(el=>shizhenNoteImages.target(el)),null);
  const signed = files[0] + '?token=published%2Fsignature';
  const full = files[1] + '?quality=largest&token=kept';
  await page.evaluate(({id,files,previews,signed,full})=>{
    const [one,two] = window.__INITIAL_STATE__.note.noteDetailMap[id].note.imageList;
    one.url = previews[0];
    one.urlPre = previews[0];
    one.urlOriginal = signed;
    two.url = previews[1];
    two.urlPre = previews[1];
    two.infoList.push({imageScene:'WB_DFT',url:files[1],width:720,height:540},
      {imageScene:'WB_DFT',url:full,width:1600,height:1200},
      {imageScene:'WB_DFT',url:'https://elsewhere.test/big',width:8000,height:6000});
  },{id,files,previews,signed,full});
  const large = await page.evaluate(()=>shizhenNoteImages.scan().items);
  assert.deepEqual(large.map(i=>i.url),[signed,full]);
  const sizes = await page.evaluate(items=>Promise.all(items.map(async item=>{
    const response = await fetch(item.url);
    const bitmap = await createImageBitmap(await response.blob());
    const size = [bitmap.width,bitmap.height]; bitmap.close(); return size;
  })),large);
  assert.deepEqual(sizes,[[1280,960],[1600,1200]]);

  assert.deepEqual(large.map(i=>i.thumbnail),previews);
  assert.equal(large[0].sourceQuality,'original');
  assert.deepEqual([large[1].width,large[1].height],[1600,1200]);
  assert.equal((await page.evaluate(t=>shizhenNoteImages.scan(t),first)).items[0].url,signed);
  await page.evaluate(({id,previews})=>{
    const [one] = window.__INITIAL_STATE__.note.noteDetailMap[id].note.imageList;
    delete one.urlOriginal;
    one.url = previews[0];
    one.infoList.push({url:previews[0]+'?crop=tiny',width:48,height:48});
  },{id,previews});
  assert.equal((await page.evaluate(t=>shizhenNoteImages.scan(t),first)).items[0].url,files[0]);

  await page.evaluate(()=>{
    document.querySelector('.swiper-slide-active').classList.remove('swiper-slide-active');
    document.querySelectorAll('.swiper-slide')[2].classList.add('swiper-slide-active');
  });
  const second = await page.locator('.swiper-slide-active img').evaluate(el=>shizhenNoteImages.target(el));
  assert.equal(second.noteImageIndex,1);
  assert.equal((await page.evaluate(t=>shizhenNoteImages.scan(t),second)).items[0].url,full);
  assert.equal(await page.evaluate(t=>shizhenNoteImages.scan({...t,noteImageIndex:0}),second),null);
  assert.equal(await page.evaluate(t=>shizhenNoteImages.scan({...t,src:'https://unrelated.example/pic'}),second),null);
  await page.addStyleTag({content:'.note-slider img { width:160px; height:96px }'});
  await page.evaluate(()=>{
    window.sent = [];
    window.chrome.runtime = {id:'test',onMessage:{addListener(fn){window.inlineResult=fn;}},
      async sendMessage(message) {
        window.sent.push(message);
        return message.type === 'inline-note-download-page' ? {ok:true,opened:true} : {ok:true,accepted:true};
      }};
    window.chrome.storage={local:{get:async()=>({shizhenSettings:{inlineScope:'all',inlineDisplay:'always'}})},onChanged:{addListener(){}}};
  });
  for (const file of ['link-formats.js','site-rules.js','ui-text.js','inline-target.js','inline.js']) {
    await page.addScriptTag({path:fileURLToPath(new URL('../extension/'+file,import.meta.url))});
  }
  const active = page.locator('.swiper-slide-active');
  await active.getByRole('button',{name:'下载这张图片',exact:true}).click();
  await page.evaluate(()=>window.inlineResult({type:'inline-result',requestId:window.sent.at(-1).requestId,
    ok:false,permissionOrigin:'https://sns-webpic-bd.xhscdn.com',error:'当前大图站点需要授权'},{id:'test'}));
  await active.getByRole('button',{name:'在下载页授权',exact:true}).click();
  const retry = await page.evaluate(()=>window.sent.at(-1));
  assert.equal(retry.type,'inline-note-download-page');
  assert.equal(retry.grantOrigin,undefined);
  assert.equal(retry.target.noteImageIndex,1);
  await active.getByRole('button',{name:'下载这张图片',exact:true}).waitFor();
  assert.match(await active.locator('[role="status"]').innerText(),/已打开/);
  assert.equal(await active.getByRole('button',{name:'显示文件',exact:true}).count(),0);
  await page.evaluate(()=>delete window.__INITIAL_STATE__);
  assert.equal(await page.evaluate(()=>shizhenNoteImages.scan()),null);
  await page.locator('main').evaluate((el,id)=>{el.dataset.noteId=id;},id);
  assert.deepEqual((await page.evaluate(()=>shizhenNoteImages.scan().items)).map(i=>i.url),previews);
  await page.locator('.note-slider').evaluate(g=>{
    const [slide] = g.children;
    g.replaceChildren(slide);
    slide.removeAttribute('data-swiper-slide-index');
  });
  const single = page.locator('.note-slider img');
  assert.equal((await single.evaluate(el=>shizhenNoteImages.target(el))).noteImageIndex,0);
  const [sameFile] = await page.evaluate(()=>shizhenNoteImages.scan().items);
  assert.deepEqual([sameFile.width,sameFile.height],[160,100]);
  await single.evaluate(async image=>{image.srcset=image.src+' 2x'; await image.decode();});
  assert.deepEqual(await single.evaluate(image=>[image.naturalWidth,image.naturalHeight]),[80,50]);
  assert.equal((await page.evaluate(()=>shizhenNoteImages.scan())).items[0].width,undefined);
  await page.locator('.swiper-slide').evaluate(s=>s.replaceWith(...s.children));
  assert.equal((await single.evaluate(el=>shizhenNoteImages.target(el))).noteImageIndex,0);
  await page.locator('.note-slider').evaluate(g=>g.append(g.firstElementChild.cloneNode(true)));
  assert.equal(await single.first().evaluate(el=>shizhenNoteImages.target(el)),null);
  await page.evaluate(()=>history.replaceState({},'','/explore'));
  assert.equal(await page.evaluate(()=>shizhenNoteImages.scan()),null);
  console.log('Verified note ownership, active slide, duplicated carousel nodes, CDN renditions and ordered DOM fallback.');
} finally { await browser.close(); }
