import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {until,evalPopup} from './support/toolbar.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
const extension=fileURLToPath(new URL('../extension/',import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'shizhen-batch-'));
const downloads=join(dir,'downloads');
const screenshot=process.env.SHIZHEN_PROGRESS_SCREENSHOT;
const fixtures=new URL('./fixtures/',import.meta.url);

const brief='采访逐字稿.txt',minutes='会议记录.txt',manual='参考手册.pdf',notes='修订稿.docx',slides='演示文稿.pptx';
const files=new Map([
  [brief,Buffer.from('采访逐字稿\n'.repeat(24000))],[minutes,Buffer.from('会议记录\n'.repeat(20000))],
  [manual,await readFile(new URL('manual.pdf',fixtures))],[notes,await readFile(new URL('notes.docx',fixtures))],
  [slides,await readFile(new URL('slides.pptx',fixtures))]
]);
const types={txt:'text/plain',pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'};
const requests=new Map(), held=new Map();
const pageHTML='<meta charset="utf-8"><title>采访资料</title><main><h1>采访资料</h1>'+
  [...files.keys()].map(name=>'<p><a download="'+name+'" href="/'+encodeURIComponent(name)+'">'+name+'</a></p>').join('')+'</main>';
const server=createServer((req,res)=>{
  const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname.slice(1));
  if (!name) {res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(pageHTML);return;}
  const bytes=files.get(name);
  if (!bytes) {res.writeHead(404).end();return;}
  const count=(requests.get(name)||0)+1;
  requests.set(name,count);
  const headers={'Access-Control-Allow-Origin':'*','Content-Type':types[name.split('.').at(-1)],
    'Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  if (name===notes && count===1) {res.writeHead(503,{'Access-Control-Allow-Origin':'*'}).end();return;}
  res.writeHead(200,headers);
  if ((name===brief || name===minutes) && count===1) {
    const sent=Math.floor(bytes.length/(name===brief ? 4 : 2));
    res.write(bytes.subarray(0,sent));
    held.set(name,{res,sent});
    res.once('close',()=>held.delete(name));
  } else res.end(bytes);
});

// Action popups are separate CDP targets. Capture the real popup while both transfers are held.
async function capturePopup(cdp,sessionId,path) {
  const data=await new Promise((resolve,reject)=>{
    const finish=()=>{clearTimeout(timer);cdp.off('Target.receivedMessageFromTarget',onMessage);};
    const onMessage=m=>{
      if (m.sessionId!==sessionId) return;
      const reply=JSON.parse(m.message);
      if (reply.id!==74) return;
      finish();
      if (reply.error) reject(Error(reply.error.message));
      else resolve(reply.result.data);
    };
    const timer=setTimeout(()=>{finish();reject(Error('未能截取弹窗'));},10000);
    cdp.on('Target.receivedMessageFromTarget',onMessage);
    cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:74,method:'Page.captureScreenshot',
      params:{format:'png',captureBeyondViewport:false}})}).catch(e=>{finish();reject(e);});
  });
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,Buffer.from(data,'base64'));
}

let context;
try {
  await mkdir(downloads);
  const profile=join(dir,'profile');
  await mkdir(join(profile,'Default'),{recursive:true});
  await writeFile(join(profile,'Default','Preferences'),JSON.stringify({download:{default_directory:downloads,prompt_for_download:false}}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  context=await chromium.launchPersistentContext(profile,{
    executablePath:process.env.CHROME_BIN||undefined,channel:process.env.CHROME_BIN?undefined:'chromium',
    headless:process.env.SHIZHEN_TEST_HEADED!=='1',downloadsPath:downloads,acceptDownloads:true,
    ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']
  });
  const cdp=await context.browser().newBrowserCDPSession();
  const {id}=await cdp.send('Extensions.loadUnpacked',{path:extension});
  const page=context.pages()[0];
  await page.goto('http://127.0.0.1:'+server.address().port+'/');
  const targets=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false},{exclude:true}]});
  const source=targets.targetInfos.find(t=>t.url===page.url());
  await cdp.send('Browser.setDownloadBehavior',{behavior:'default',browserContextId:source.browserContextId});
  const extraTabs=[];
  context.on('page',p=>extraTabs.push(p));
  let popup,sessionId;
  const read=expression=>evalPopup(cdp,sessionId,expression);
  const rows=()=>read(`Object.fromEntries([...document.querySelectorAll('#items .media-row')].map(row=>{
    const btn=row.querySelector('.download'),meter=row.querySelector('progress');
    return [row.querySelector('.label').textContent,{caption:btn.textContent.trim(),error:row.querySelector('.row-error').textContent,
      percent:meter.hidden||!meter.hasAttribute('value')?null:meter.value}];
  }))`);
  function waitRows(check,hint) {
    let last;
    return until(async()=>{last=await rows();return check(last)?last:false;},hint)
      .catch(e=>{throw Error(e.message+' '+JSON.stringify(last),{cause:e});});
  }
  async function open() {
    await page.bringToFront();
    await cdp.send('Extensions.triggerAction',{id,targetId:source.targetId});
    popup=await until(async()=>(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url==='chrome-extension://'+id+'/popup.html'),'toolbar popup');
    ({sessionId}=await cdp.send('Target.attachToTarget',{targetId:popup.targetId,flatten:false}));
    await waitRows(r=>Object.keys(r).length===files.size,'resources on page');
  }
  const close=()=>cdp.send('Target.closeTarget',{targetId:popup.targetId});
  async function clickRow(name,action) {
    assert.equal(await read(`(()=>{
      const row=[...document.querySelectorAll('#items li')].find(li=>li.querySelector('.label').textContent===${JSON.stringify(name)});
      const button=[...row.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(action)}&&!b.hidden&&!b.disabled);
      if(!button)return false;button.click();return true;
    })()`),true,name+' '+action);
  }

  await open();
  await until(()=>read('!document.querySelector("#download-all").disabled'),'batch enabled');
  await read('document.querySelector("#download-all").click();true');
  const active=await waitRows(r=>r[brief]?.percent>0 && r[minutes]?.percent>0 && r[manual]?.caption==='排队中','two active transfers and queue');
  assert.equal(requests.has(manual),false);
  if (screenshot) {
    await read('document.querySelector("#media").scrollIntoView({block:"start"});true');
    // Let the progress fill's short CSS transition paint before capturing the popup.
    await new Promise(resolve=>setTimeout(resolve,250));
    await capturePopup(cdp,sessionId,screenshot);
  }
  await close();

  // Send the next server chunk after the popup closes. Progress reports are throttled.
  await new Promise(resolve=>setTimeout(resolve,350));
  const first=held.get(brief),bytes=files.get(brief),half=Math.floor(bytes.length/2);
  assert.ok(first,'closing the popup must keep the request alive');
  first.res.write(bytes.subarray(first.sent,half));
  await open();
  await waitRows(r=>r[brief]?.percent>active[brief].percent && r[manual]?.caption==='排队中','restored, advancing progress');
  await clickRow(manual,'取消下载');
  await waitRows(r=>r[manual]?.caption==='重试下载' && /取消/.test(r[manual].error),'cancel queued file');
  assert.equal(requests.has(manual),false,'取消队列中的文件不应发起下载请求');
  await clickRow(minutes,'取消下载');
  await waitRows(r=>r[minutes]?.caption==='重试下载' && /取消/.test(r[minutes].error),'cancel running file');
  await until(()=>!held.has(minutes),'server observes cancellation');
  await waitRows(r=>r[notes]?.caption==='重试下载' && /503/.test(r[notes].error) && r[slides]?.caption==='重新下载','one failure does not stop other files');
  first.res.end(bytes.subarray(half));
  await waitRows(r=>r[brief]?.caption==='重新下载','complete long-running file');

  await clickRow(notes,'重试下载');
  await waitRows(r=>r[notes]?.caption==='重新下载','retry only the failed file');
  assert.equal(requests.get(minutes),1);
  assert.equal(requests.has(manual),false);
  await clickRow(minutes,'重试下载');
  // The second batch must skip saved files and the individual retry just started.
  await read('document.querySelector("#download-all").click();true');
  await until(()=>read('document.querySelector("#download-all").disabled && document.querySelector("#download-all").textContent==="已全部下载"'),'all saved');
  assert.deepEqual([...files.keys()].map(n=>requests.get(n)),[1,2,1,2,1]);

  const worker=context.serviceWorkers().find(w=>w.url().startsWith('chrome-extension://'+id+'/'));
  const saved=await worker.evaluate(async()=>(await chrome.downloads.search({state:'complete'})).map(d=>d.filename));
  assert.equal(saved.length,files.size);
  for (const [name,data] of files) {
    const file=saved.find(p=>p.endsWith(name));
    assert.ok(file,'Chrome 下载历史中应含 '+name);
    assert.deepEqual(await readFile(file),data,name+' 文件完整性');
  }
  assert.equal(extraTabs.length,0,'批量下载、取消和重试都不应新开标签页');
  console.log('真实 Chrome 批量下载通过：关闭弹窗后继续传输，重开显示进度，已排队/传输中可取消，HTTP 503 可单项重试，五份文件均与源字节一致。');
} finally {
  await context?.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
