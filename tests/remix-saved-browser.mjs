import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import test from 'node:test';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const project=fileURLToPath(new URL('..',import.meta.url));
const quote=s=>"'"+s.replaceAll("'","'\"'\"'")+"'";

test('最近保存的同名图片、视频、音频及文档在真实扩展中直接载入磁盘原件', {skip:process.platform==='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shizhen-recent-chrome-'));
  let ctx;
  t.after(async()=>{try {await ctx?.close();} finally {await rm(dir,{recursive:true,force:true});}});
  const profile=join(dir,'profile'),dest=join(dir,'downloads');
  await Promise.all([mkdir(join(profile,'Default'),{recursive:true}),mkdir(dest)]);
  await writeFile(join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:dest,prompt_for_download:false},savefile:{default_directory:dest}}));
  const ff=(...args)=>execFileSync('ffmpeg',['-nostdin','-v','error','-y',...args],{cwd:dir});
  ff('-f','lavfi','-i','color=red:s=96x64','-frames:v','1','first.png');
  ff('-f','lavfi','-i','color=blue:s=180x100','-frames:v','1','second.png');
  ff('-f','lavfi','-i','color=green:s=64x48:r=10:d=1','-c:v','libx264','-pix_fmt','yuv420p','clip.mp4');
  ff('-f','lavfi','-i','sine=duration=0.25','audio.mp3');
  ff('-f','lavfi','-i','sine=duration=7','audio.wav');
  const samples=[
    ['first.png','a/拾帧/same.png','原图 96 × 64'],['second.png','b/拾帧/same.png','原图 180 × 100'],
    ['clip.mp4','拾帧/clip.mp4','视频时长 1.00 秒'],['audio.mp3','拾帧/audio.mp3','MP3 音频原件'],
    ['audio.wav','拾帧/audio.wav','WAV 音频原件'],['manual.pdf','拾帧/manual.pdf','PDF 文档原件'],
    ['notes.docx','拾帧/notes.docx','DOCX 文档原件'],['budget.xlsx','拾帧/budget.xlsx','XLSX 文档原件']
  ];
  ctx=await chromium.launchPersistentContext(profile,{executablePath:process.env.CHROME_BIN||undefined,
    channel:process.env.CHROME_BIN?undefined:'chromium',headless:true,acceptDownloads:true,downloadsPath:dest,
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']});
  const modelRequests=[];
  ctx.on('request',request=>{
    if (/^(?:api\.openai\.com|chatgpt\.com|ark\.cn-beijing\.volces\.com)$/.test(new URL(request.url()).hostname)) modelRequests.push(request.method());
  });
  const cdp=await ctx.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:join(project,'extension')});
  const launcher=join(dir,'recent-host'),manifestDir=join(profile,'NativeMessagingHosts');
  await mkdir(manifestDir,{recursive:true});
  await writeFile(launcher,'#!/bin/sh\nexec '+[process.execPath,join(project,'native/publish-bridge.mjs'),'chrome-extension://'+id+'/'].map(quote).join(' ')+' "$@"\n',{mode:0o700});
  await writeFile(join(manifestDir,'com.shizhen.publisher.json'),JSON.stringify({name:'com.shizhen.publisher',description:'Fixture',
    path:launcher,type:'stdio',allowed_origins:['chrome-extension://'+id+'/']}));
  const popup=ctx.pages()[0];await popup.goto('chrome-extension://'+id+'/popup.html');
  const targets=(await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]})).targetInfos;
  await cdp.send('Browser.setDownloadBehavior',{browserContextId:targets.find(e=>e.url===popup.url()).browserContextId,behavior:'default'});
  const local=[];
  for(const [source,name,expect] of samples) {
    const data=await readFile(/\.(pdf|docx|xlsx)$/.test(source)?join(project,'tests/fixtures',source):join(dir,source));
    const downloaded=await popup.evaluate(async({encoded,name})=>{
      const {rememberSaved}=await import('./history.js');
      const {savedRemixType}=await import('./remix-file-type.js');
      const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:savedRemixType(name).mime}));
      try {
        const id=await chrome.downloads.download({url,filename:name,saveAs:false});
        for(let i=0;i<200;i++){
          const [r]=await chrome.downloads.search({id});
          if(r?.state==='complete'){await rememberSaved('fixture-'+id,id,'https://example.com/',false);return {id,path:r.filename};}
          if(r?.state==='interrupted')throw Error(r.error);
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        throw Error('Chrome 下载未完成');
      }finally{URL.revokeObjectURL(url);}
    },{encoded:data.toString('base64'),name});
    assert.equal(downloaded.path,join(dest,name));
    assert.deepEqual(await readFile(downloaded.path),data);
    local.push({downloadId:downloaded.id,name,expect});
  }
  await popup.evaluate(async id=>{
    const {recordStore}=await import('./history.js'), rows=(await chrome.storage.local.get(recordStore))[recordStore];
    await chrome.storage.local.set({[recordStore]:rows.map(row=>row.downloadId===id?{downloadId:id,filename:row.filename,savedAt:row.savedAt}:row)});
  },local[0].downloadId);
  await popup.getByRole('button',{name:'最近保存'}).click();
  for(const {downloadId,name,expect} of local) {
    const row=popup.locator('[data-download-id="'+downloadId+'"]').filter({has:popup.getByRole('button',{name:'做同款',exact:true})});
    const [workbench]=await Promise.all([ctx.waitForEvent('page'),row.getByRole('button',{name:'做同款',exact:true}).click()]);
    await workbench.locator('#description').filter({hasText:expect}).waitFor({timeout:15000});
    assert.equal(await workbench.locator('#filename').innerText(),name.split('/').pop());
    assert.equal(await workbench.locator('#local-file').evaluate(el=>el.files.length),0);
    await workbench.close();
  }
  // Chrome may briefly cache exists=true after a Finder deletion. The native reader must still offer the picker.
  await rm(join(dest,local[0].name));
  const [missing]=await Promise.all([ctx.waitForEvent('page'),popup.locator('[data-download-id="'+local[0].downloadId+'"]')
    .getByRole('button',{name:'做同款',exact:true}).click()]);
  await missing.locator('#local-file').waitFor();
  assert.match(await missing.locator('#error').innerText(),/移动|移除|删除/);
  assert.deepEqual(modelRequests,[]);
});
