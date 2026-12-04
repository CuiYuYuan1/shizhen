import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {mediaNetwork} from '../extension/network.js';
import {githubFileURL} from '../extension/media-redirect.js';

test('GitHub 文件映射保留引用与编码路径，忽略其他站点与有认证参数的链接',()=>{
  const cdn = 'https://raw.githubusercontent.com/o/r/refs/heads/main/a%20b.png';
  for (const kind of ['raw','blob']) {
    const address = new URL('https://github.com/o/r/'+kind+'/refs/heads/main/a%20b.png?raw=true#readme');
    assert.equal(githubFileURL(address).href,cdn);
  }
  for (const raw of ['https://github.com.evil.example/o/r/raw/main/f.webp',
    'https://github.com:9443/o/r/raw/main/f.webp','https://github.com/o/r/raw/main/f.webp?token=test',
    'https://github.com/o/r/tree/main/f.webp','https://example.com/o/r/blob/main/f.webp']) {
    assert.equal(githubFileURL(new URL(raw)).href,raw);
  }
});

test('显式重定向逐跳校验；拒绝其他站点、端口及循环',async t=>{
  const original = globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  const base = 'https://assets.example.org';
  const file = base+'/old';
  const calls = [];
  let location = '/new';
  globalThis.fetch = async (u,options)=>{
    calls.push({u,options});
    return u===base+'/new'?new Response('file'):new Response(null,{status:302,headers:{Location:location}});
  };
  const network = mediaNetwork({url:file});
  assert.equal(await (await network.fetchMedia(file,{headers:{Range:'bytes=0-3'}})).text(),'file');
  assert.deepEqual(calls.map(r=>r.u),[file,base+'/new']);
  assert.equal(calls[1].options.headers.get('Range'),'bytes=0-3');
  assert.equal(calls[1].options.credentials,'omit');
  for (const target of ['https://other.example.org/f',base+':9443/f','http://127.0.0.1/f','https://user:pw@assets.example.org/f']) {
    location=target;calls.length=0;
    await assert.rejects(network.fetchMedia(file));
    assert.deepEqual(calls.map(r=>r.u),[file]);
  }
  location='/old';calls.length=0;
  await assert.rejects(network.fetchMedia(file),/次数/);
  assert.ok(calls.length<=6);
});

test('Chrome 同源跳转保留真实文件与最终路径，阻止跨域请求并释放临时文档',async t=>{
  const helper = await readFile(new URL('../extension/media-redirect.js',import.meta.url),'utf8');
  const seen = [];
  const server=createServer((req,res)=>{
    seen.push({host:req.headers.host,path:req.url,range:req.headers.range,cookie:req.headers.cookie});
    if(req.url==='/helper.js'){res.setHeader('Content-Type','text/javascript');res.end(helper);return;}
    if(req.url==='/start'||req.url==='/escape'){
      const location=req.url==='/start'?'/folder/file':'http://127.0.0.1:'+server.address().port+'/blocked';
      res.writeHead(302,{Location:location});res.end();return;
    }
    if(req.url==='/folder/file'){res.end('complete');return;}
    res.setHeader('Content-Type','text/html');res.end('<!doctype html><body></body>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright');
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const origin='http://localhost:'+server.address().port;
  await page.goto(origin);
  const result=await page.evaluate(async()=>{
    const {followWithinOrigin}=await import('/helper.js');
    document.cookie='test=local';
    const options={credentials:'omit',referrerPolicy:'no-referrer',headers:{Range:'bytes=0-'}};
    const response=await followWithinOrigin(new URL('/start',location.href),options);
    const body=await response.text();
    let denied=false;
    try{await followWithinOrigin(new URL('/escape',location.href),options);}catch{denied=true;}
    return {url:response.url,body,denied,frames:document.querySelectorAll('iframe').length};
  });
  assert.deepEqual(result,{url:origin+'/folder/file',body:'complete',denied:true,frames:0});
  assert.equal(seen.some(r=>r.path==='/blocked'),false);
  assert.deepEqual(seen.filter(r=>r.path==='/folder/file').map(r=>[r.range,r.cookie]),[['bytes=0-',undefined]]);
});
