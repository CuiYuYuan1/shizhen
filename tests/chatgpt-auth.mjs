import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createChatGPTAuth} from '../native/chatgpt-auth.mjs';

const issuer = 'https://auth.openai.com';
const client = 'oaiapp_example';
const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:2048});
const direct = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const jwk = {...publicKey.export({format:'jwk'}),kid:'test-key',alg:'RS256',use:'sig'};
function idToken(claim,override = {}) {
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const content = [encode({alg:'RS256',kid:jwk.kid,...override}),encode(claim)].join('.');
  return content+'.'+sign('RSA-SHA256',Buffer.from(content),privateKey).toString('base64url');
}
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(),'shizhen-signin-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const f = {directory,calls:[],queries:[],now:Math.floor(Date.now()/1000),scopes:direct,expires:3600};
  f.fetcher = async (raw,options) => {
    const url = new URL(raw); assert.equal(url.origin,issuer);
    assert.equal(options.redirect,'error');
    f.calls.push(url.pathname);
    const q = options.body;
    if (url.pathname.endsWith('/jwks.json')) return f.jwksOffline ? new Response(null,{status:503}) : Response.json({keys:[jwk]});
    if (url.pathname.endsWith('/openid-configuration')) return Response.json({issuer,revocation_endpoint:issuer+'/revoke'});
    if (url.pathname === '/revoke') { f.revoked = q.get('token'); return new Response(null,{status:f.revokeError ? 500 : 200}); }
    assert.equal(url.pathname,'/api/accounts/oauth/token');
    assert.equal(q.get('client_id'),client);
    assert.equal(q.get('resource'),'https://api.openai.com/v1');
    if (q.get('grant_type') === 'refresh_token') {
      f.refreshes = (f.refreshes ?? 0) + 1;
      assert.equal(q.get('refresh_token'),'refresh-1');
      if (f.refreshError) return Response.json({error:f.refreshError},{status:400});
      return Response.json({...f.data,access_token:'access-2',refresh_token:'refresh-2',expires_in:3600,
        id_token:f.rotatedID ? idToken({iss:issuer,sub:'person',aud:client,iat:f.now,exp:f.now+3600}) : undefined});
    }
    assert.equal(q.get('grant_type'),'authorization_code');
    assert.equal(q.get('code'),'grant');
    const params=f.queries.at(-1);
    assert.equal(q.get('redirect_uri'),params.get('redirect_uri'));
    assert.equal(createHash('sha256').update(q.get('code_verifier')).digest('base64url'),params.get('code_challenge'));
    const claims = {iss:issuer,aud:client,iat:f.now,exp:f.now+3600,sub:'person',email:'user@example.test',nonce:params.get('nonce'),...f.claim};
    const signed = idToken(claims,f.header);
    f.data = {token_type:'Bearer',access_token:'access-1',refresh_token:'refresh-1',
      id_token:f.forge ? signed.slice(0,signed.lastIndexOf('.')+1)+'ZmFrZQ' : signed,expires_in:f.expires,scope:f.scopes};
    return Response.json(f.data);
  };
  f.openBrowser = async address => {
    const url = new URL(address); const params = url.searchParams;
    assert.equal(url.origin,issuer);
    assert.equal(url.pathname,'/api/accounts/authorize');
    assert.equal(params.get('code_challenge_method'),'S256');
    assert.match(params.get('ext_agent_host_id'),/^urn:uuid:/);
    f.queries.push(params);
    const callback = new URL(params.get('redirect_uri'));
    assert.equal(callback.hostname,'127.0.0.1');
    assert.equal(callback.pathname,'/auth/callback');
    callback.search = new URLSearchParams({state:'wrong',client_id:client,code:'should-be-ignored'});
    assert.equal((await fetch(callback)).status,400);
    callback.searchParams.set('state',params.get('state')); callback.searchParams.set('code','grant');
    if (f.denied) callback.searchParams.set('error','access_denied');
    assert.equal((await fetch(callback)).status,f.denied ? 400 : 200);
  };
  f.auth = createChatGPTAuth(f); return f;
}
test('浏览器同意、PKCE、公开密钥验签、重启、撤销与保留注册',async t=>{
  const f=await fixture(t);
  assert.deepEqual(await f.auth.status(),{connected:false});
  const success={connected:true,email:'user@example.test'};
  assert.deepEqual(await f.auth.signIn(f),success);
  assert.equal(f.queries[0].get('client_id'),'dynamic_agent_client');
  assert.equal(f.queries[0].get('agent_name_hint'),'拾帧');
  assert.equal((await stat(join(f.directory,'session.json'))).mode & 0o777,0o600);
  const other=createChatGPTAuth(f);
  assert.deepEqual(await other.status(),success);
  assert.equal(await other.getAccessToken(),'access-1');
  assert.equal((await f.auth.signOut()).connected,false);
  assert.equal(f.revoked,'refresh-1');
  assert.doesNotMatch(await readFile(join(f.directory,'session.json'),'utf8'),/access-1|refresh-1/);
  await f.auth.signIn(f);
  assert.equal(f.queries[1].get('client_id'),client);
  assert.equal(f.queries[1].get('agent_name_hint'),null);
  assert.equal(f.queries[1].get('ext_agent_host_id'),f.queries[0].get('ext_agent_host_id'));
  assert.notEqual(f.queries[1].get('state'),f.queries[0].get('state'));
});
test('拒绝、签名算法、身份或权限不符均不允许访问资源',async t=>{
  const f=await fixture(t);
  for (const claim of [{nonce:'unrelated'},{exp:f.now-1},{aud:'other'},{iss:'https://other.invalid'},{sub:''}]) {
    f.claim=claim; await assert.rejects(f.auth.signIn(f),/无法验证/);
    await assert.rejects(f.auth.getAccessToken(),/请先连接/);
  }
  f.claim={}; f.forge=true; await assert.rejects(f.auth.signIn(f),/无法验证/);
  f.forge=false; f.header={alg:'none'}; await assert.rejects(f.auth.signIn(f),/无法验证/);
  f.header={}; f.denied=true; await assert.rejects(f.auth.signIn(f),/未完成/);
  f.denied=false; f.scopes='openid profile email'; await assert.rejects(f.auth.signIn(f),/未授权/);
  assert.deepEqual(await f.auth.status(),{connected:false,email:'user@example.test'});
  f.scopes=direct; await f.auth.signIn(f); assert.equal(f.queries.at(-1).get('prompt'),'consent');
  f.claim={sub:'unrelated'}; await assert.rejects(f.auth.signIn(f),/不匹配/);
  assert.equal(await f.auth.getAccessToken(),'access-1');
});
test('跨实例同步刷新，JWKS 暂时离线时可恢复并复用已轮换令牌',async t=>{
  const f=await fixture(t); f.expires=1; f.rotatedID=true; await f.auth.signIn(f);
  f.jwksOffline=true; await assert.rejects(f.auth.getAccessToken(),/503/);
  f.jwksOffline=false;
  const results=await Promise.all([createChatGPTAuth(f).getAccessToken(),createChatGPTAuth(f).getAccessToken()]);
  assert.deepEqual(results,['access-2','access-2']); assert.equal(f.refreshes,1);
  f.revokeError=true;
  const bye=await f.auth.signOut(); assert.equal(bye.connected,false); assert.match(bye.warning,/远端撤销/);
  assert.equal(f.revoked,'refresh-2');
});
test('暂时错误保留会话，刷新令牌撤销后需要重新授权',async t=>{
  const f=await fixture(t); f.expires=1; await f.auth.signIn(f); f.refreshError='temporarily_unavailable';
  await assert.rejects(f.auth.getAccessToken(),/400/); assert.equal((await f.auth.status()).connected,true);
  f.refreshError='invalid_grant'; await assert.rejects(f.auth.getAccessToken(),/已过期/);
  assert.equal((await f.auth.status()).connected,false);
});
test('损坏会话不泄露内容，取消会关闭本地监听器',async t=>{
  const f=await fixture(t); const abort=new AbortController(); let callback;
  await assert.rejects(f.auth.signIn({signal:abort.signal,openBrowser:url=>{
    callback=new URL(url).searchParams.get('redirect_uri'); abort.abort();
  }}),{name:'AbortError'});
  await assert.rejects(fetch(callback));
  const path=join(f.directory,'session.json');
  await writeFile(path,'not-json-sensitive-user-token');
  await assert.rejects(f.auth.status(),e=> e.message.includes('损坏') && !e.message.includes('sensitive'));
  await writeFile(path,JSON.stringify({session:'sensitive-user-token'}));
  await assert.rejects(f.auth.status(),/损坏/);
});
