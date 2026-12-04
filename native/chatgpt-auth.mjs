import {createHash, createPublicKey, randomBytes, randomUUID, verify} from 'node:crypto';
import {constants} from 'node:fs';
import {chmod, lstat, mkdir, open, readFile, rename, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {chatgptDirectory, ownedByUser, privateToUser} from './platform.mjs';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const plan = 'chatgpt.tokens.use.direct';
const scopes = 'openid profile email offline_access resource.invoke ' + plan;
const initialClient = 'dynamic_agent_client';
const callbackPath = '/auth/callback';
const sessionDirectory = chatgptDirectory();
const random = () => randomBytes(32).toString('base64url');
const unusable = new Set(['invalid_grant','invalid_refresh_token','token_expired','refresh_token_expired',
  'refresh_token_invalidated','refresh_token_reused']);
const text = value => typeof value === 'string' && value.length > 0;
const signedIn = state => ({connected: Boolean(state.session?.scopes.includes(plan)),
  ...(state.identity?.email && {email:state.identity.email})});

function validSession(session) {
  return session && text(session.access) && text(session.refresh) && Number.isFinite(session.expires) &&
    Array.isArray(session.scopes) && session.scopes.every(text) &&
    (session.idToken === undefined || text(session.idToken));
}

// All ports and callbacks are local to this login. Unrelated requests cannot complete or cancel it.
async function browserCode(params, openBrowser, signal) {
  const server = createServer();
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  const host = '127.0.0.1:' + server.address().port;
  const redirectURI = 'http://' + host + callbackPath;
  params.set('redirect_uri',redirectURI);
  const url = new URL('/api/accounts/authorize',issuer);
  url.search = params.toString();
  try {
    return await new Promise((resolve,reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
      server.once('close',() => signal.removeEventListener('abort',abort));
      let received = false;
      server.on('request',(req,res) => {
        const headers = {'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
          'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'",Connection:'close'};
        if (req.method !== 'GET' || req.headers.host !== host || !req.url.startsWith(callbackPath+'?')) {
          res.writeHead(404,headers).end(); return;
        }
        const q = new URL(req.url,'http://'+host).searchParams;
        if (received || q.getAll('state').length !== 1 || q.get('state') !== params.get('state')) {
          res.writeHead(400,headers).end('授权请求不匹配，请返回拾帧。'); return;
        }
        received = true;
        const client = q.get('client_id') || (params.get('client_id') !== initialClient && params.get('client_id'));
        if (q.has('error') || !text(client) || client === initialClient || client.length > 512 ||
            (params.get('client_id') !== initialClient && client !== params.get('client_id')) ||
            q.getAll('code').length !== 1 || !q.get('code')) {
          res.writeHead(400,headers).end('授权未完成，可以返回拾帧重试。');
          reject(new Error('ChatGPT 授权未完成，请返回拾帧重试。')); return;
        }
        res.writeHead(200,headers).end('已收到授权回调，请返回拾帧查看连接结果。');
        resolve({code:q.get('code'),client,redirectURI});
      });
      if (signal.aborted) return abort();
      Promise.resolve().then(() => openBrowser(url.href)).catch(reject);
    });
  } finally {
    server.close();
    server.closeIdleConnections();
  }
}

async function verifiedIdentity(jwt, client, nonce, request, signal) {
  if (typeof jwt !== 'string' || jwt.length > 65536) throw new Error('无效的 ChatGPT 身份令牌。');
  const parts = jwt.split('.');
  const decode = part => JSON.parse(Buffer.from(part,'base64url').toString('utf8'));
  const invalid = () => new Error('无法验证本次 ChatGPT 登录身份。');
  if (parts.length !== 3) throw invalid();
  let header, claim;
  try { header = decode(parts[0]); claim = decode(parts[1]); } catch { throw invalid(); }
  if (header?.alg !== 'RS256' || !text(header.kid) || header.crit || !claim) throw invalid();
  const keys = await request('/.well-known/jwks.json',{},signal);
  const jwk = keys.keys?.find(k => k.kid === header.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig') &&
    (!k.alg || k.alg === 'RS256'));
  if (!jwk || !verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key:jwk,format:'jwk'}),
    Buffer.from(parts[2],'base64url'))) throw invalid();
  const now = Date.now()/1000;
  const audiences = Array.isArray(claim.aud) ? claim.aud : [claim.aud];
  if (claim.iss !== issuer || !audiences.includes(client) ||
      ((audiences.length > 1 || claim.azp !== undefined) && claim.azp !== client) ||
      !Number.isFinite(claim.exp) || claim.exp <= now || !Number.isFinite(claim.iat) || claim.iat > now + 60 ||
      (claim.nbf !== undefined && (!Number.isFinite(claim.nbf) || claim.nbf > now + 60)) ||
      (nonce !== undefined && claim.nonce !== nonce) || !text(claim.sub)) throw invalid();
  return {subject:claim.sub, ...(text(claim.email) && {email:claim.email})};
}

// Windows refuses to replace a file that a reader or virus scanner holds open for a moment.
async function replace(from, to) {
  for (let attempt = 0;; attempt++) {
    try { return await rename(from,to); }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= 5 || !['EPERM','EBUSY','EACCES'].includes(error.code)) throw error;
      await delay(60 * (attempt + 1));
    }
  }
}

export function createChatGPTAuth({directory = sessionDirectory, fetcher = fetch} = {}) {
  const file = join(directory,'session.json');
  async function read() {
    try {
      const stat = await lstat(file);
      if (!stat.isFile() || !ownedByUser(stat) || !privateToUser(stat)) throw new Error('请检查拾帧账户文件权限。');
      let state;
      try { state = JSON.parse(await readFile(file,'utf8')); }
      catch (e) { if (!(e instanceof SyntaxError)) throw e; }
      if (!state || typeof state !== 'object' || Array.isArray(state) ||
          (state.host !== undefined && !/^urn:uuid:[a-f0-9-]{36}$/.test(state.host)) ||
          (state.client !== undefined && (!state.host || !text(state.client) || state.client === initialClient)) ||
          (state.identity !== undefined && (!state.client || !text(state.identity?.subject) ||
            (state.identity.email !== undefined && !text(state.identity.email)))) ||
          (state.session !== undefined && (!state.identity || !validSession(state.session))) ||
          (state.pendingRefresh !== undefined && (!state.session || !validSession(state.pendingRefresh?.session) ||
            typeof state.pendingRefresh.verifyIdentity !== 'boolean'))) {
        throw new Error('拾帧的 ChatGPT 账户记录损坏，请检查本机账户存储。');
      }
      return state;
    } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  }
  async function save(state) {
    const tmp = file + '.' + randomUUID();
    const fd = await open(tmp,'wx',0o600);
    try {
      try { await fd.writeFile(JSON.stringify(state)); await fd.sync(); } finally { await fd.close(); }
      await replace(tmp,file);
    } finally { await rm(tmp,{force:true}); }
  }
  // A kernel-backed lock spans native-host processes. Crashed clients cannot strand a rotated-token lock.
  async function exclusive(fn,signal) {
    await mkdir(directory,{recursive:true,mode:0o700});
    const stat = await lstat(directory);
    if (!stat.isDirectory() || !ownedByUser(stat)) throw new Error('拾帧账户目录无效。');
    if (!privateToUser(stat)) await chmod(directory,0o700);
    const lock = join(directory,'auth-lock.sqlite');
    // Windows has no O_NOFOLLOW. Its per-user AppData folder is not writable by other accounts.
    const handle = await open(lock,(constants.O_NOFOLLOW ?? 0)|constants.O_CREAT|constants.O_RDWR,0o600); await handle.close();
    const db = new DatabaseSync(lock);
    const budget = AbortSignal.any([AbortSignal.timeout(16000),...(signal ? [signal] : [])]);
    try {
      for (;;) {
        budget.throwIfAborted();
        try { db.exec('BEGIN IMMEDIATE'); break; } catch (error) {
          if (error.errcode !== 5) throw error;
          await delay(120,undefined,{signal:budget});
        }
      }
      return await fn(await read());
    } finally { db.close(); }
  }
  async function request(path,options={},signal) {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetcher(new URL(path,issuer).href,{...options,credentials:'omit',redirect:'error',
      signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error('ChatGPT 授权服务返回 HTTP ' + response.status + '，请重新连接或稍后重试。');
      error.httpStatus = response.status;
      error.oauthCode = typeof body?.error === 'string' ? body.error : body?.error?.code;
      throw error;
    }
    return body;
  }
  function token(params,signal) {
    return request('/api/accounts/oauth/token',{method:'POST',body:new URLSearchParams({...params,resource})},signal);
  }
  function tokenSet(data,old) {
    const granted = typeof data.scope === 'string' ? data.scope.split(/\s+/).filter(Boolean) : old?.scopes;
    if (!text(data.access_token) || !text(data.refresh_token) || !Number.isFinite(data.expires_in) ||
        data.expires_in <= 0 || data.token_type?.toLowerCase() !== 'bearer' || !granted) {
      throw new Error('ChatGPT 返回的授权信息不完整，请重新登录。');
    }
    return {access:data.access_token,refresh:data.refresh_token,idToken:data.id_token ?? old?.idToken,scopes:granted,
      expires:Date.now()+data.expires_in*1000};
  }
  async function signIn({openBrowser,signal} = {}) {
    if (typeof openBrowser !== 'function') throw new Error('缺少系统浏览器。');
    const bounded = AbortSignal.any([AbortSignal.timeout(300000),...(signal ? [signal] : [])]);
    return exclusive(async state => {
      if (!state.host) { state.host = 'urn:uuid:'+randomUUID(); await save(state); }
      const verifier = random(), nonce = random();
      const query = new URLSearchParams({client_id:state.client || initialClient, ext_agent_host_id:state.host,
        response_type:'code',resource,scope:scopes, state:random(),nonce,code_challenge_method:'S256',
        code_challenge:createHash('sha256').update(verifier).digest('base64url')});
      if (!state.client) query.set('agent_name_hint','拾帧');
      else {
        if (state.identity?.email) query.set('login_hint',state.identity.email);
        if (state.session && !state.session.scopes.includes(plan)) query.set('prompt','consent');
      }
      // A browser command line can be inspected by other processes. Use the saved email hint only.
      const {code,client,redirectURI} = await browserCode(query,openBrowser,bounded);
      if (!state.client) { state.client=client; await save(state); }
      const data = await token({grant_type:'authorization_code',client_id:client,redirect_uri:redirectURI,code,code_verifier:verifier},bounded);
      const identity = await verifiedIdentity(data.id_token,client,nonce,request,bounded);
      if (state.identity && identity.subject !== state.identity.subject) throw new Error('ChatGPT 账户与已有授权不匹配。');
      state.identity = identity; state.session = tokenSet(data); delete state.pendingRefresh; await save(state);
      if (!state.session.scopes.includes(plan)) throw new Error('已登录，但未授权使用 ChatGPT 套餐。请重新连接并允许使用套餐额度。');
      return signedIn(state);
    },bounded);
  }
  async function getAccessToken() {
    return exclusive(async state => {
      if (!signedIn(state).connected) throw new Error('请先连接 ChatGPT 并授权使用套餐。');
      if (!state.pendingRefresh) {
        if (state.session.expires > Date.now()+30000) return state.session.access;
        let data;
        try { data = await token({grant_type:'refresh_token',refresh_token:state.session.refresh,client_id:state.client}); }
        catch (e) {
          if (unusable.has(e.oauthCode)) {
            delete state.session; await save(state); throw new Error('ChatGPT 授权已过期，请重新连接。');
          }
          throw e;
        }
        // The old refresh token is spent even if JWKS is offline when verifying its replacement.
        state.pendingRefresh = {session:tokenSet(data,state.session),verifyIdentity:Boolean(data.id_token)};
        await save(state);
      }
      if (state.pendingRefresh.verifyIdentity) {
        const identity = await verifiedIdentity(state.pendingRefresh.session.idToken,state.client,undefined,request);
        if (identity.subject !== state.identity?.subject) throw new Error('续期响应的 ChatGPT 账户不匹配。');
      }
      state.session = state.pendingRefresh.session; delete state.pendingRefresh; await save(state);
      if (!signedIn(state).connected) throw new Error('ChatGPT 套餐授权已撤销，请重新连接。');
      return state.session.access;
    });
  }
  async function signOut() {
    return exclusive(async state => {
      let warning;
      const current = state.pendingRefresh?.session || state.session;
      if (current?.refresh) {
        try {
          const discovery = await request('/.well-known/openid-configuration');
          const endpoint = new URL(discovery.revocation_endpoint);
          if (discovery.issuer !== issuer || endpoint.origin !== issuer) throw new Error('无效的撤销端点。');
          const revoke = () => request(endpoint.pathname,{method:'POST',body:new URLSearchParams({client_id:state.client,
            token:current.refresh,token_type_hint:'refresh_token'})});
          try { await revoke(); } catch (error) {
            if (error.httpStatus && error.httpStatus < 500) throw error;
            await delay(250); await revoke();
          }
        } catch { warning='本机已退出。远端撤销尚未确认，可在 ChatGPT 设置中断开拾帧。'; }
      }
      delete state.session; delete state.pendingRefresh;
      await save(state); return {...signedIn(state),...(warning && {warning})};
    });
  }
  return {status:async () => signedIn(await read()),signIn,getAccessToken,signOut};
}
const auth = createChatGPTAuth();
export const {status,signIn,getAccessToken,signOut} = auth;
