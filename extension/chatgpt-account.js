import {readDataURL, supportsVideoBatch, videoBatchHint} from './responses-client.js';

const host = 'com.shizhen.chatgpt';

function accountRequest(action, payload = {}, signal, onDelta) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(host);
    function finish(error, value) {
      signal?.removeEventListener('abort', cancel);
      port.onDisconnect.removeListener(disconnected);
      port.onMessage.removeListener(received);
      port.disconnect();
      if (error) reject(error);
      else resolve(value);
    }
    function cancel() { finish(signal.reason); }
    function disconnected() {
      const reason = chrome.runtime.lastError?.message || '';
      const missing = /not found|forbidden|not allowed/i.test(reason);
      finish(new Error(missing ? 'Chrome 未找到拾帧的本机登录连接器。请在拾帧源码目录运行 node scripts/install-native.mjs，然后重新连接。' : '本机登录连接器已断开，请重新连接。'));
    }
    function received(message) {
      if (message?.event === 'authorize' && action === 'signIn') {
        const url = URL.canParse(message.url) ? new URL(message.url) : null;
        if (url?.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize' || url.username || url.password) {
          finish(new Error('登录地址无效，请重新连接。'));
          return;
        }
        chrome.tabs.create({url:url.href}).catch(() => finish(new Error('无法打开 ChatGPT 授权页。')));
        return;
      }
      if (message?.event === 'delta' && action === 'prompt') {
        if (typeof message.text === 'string') onDelta?.(message.text);
        return;
      }
      if (message?.ok === true) finish(null, message.result);
      else finish(new Error(typeof message?.error === 'string' ? message.error : 'ChatGPT 连接失败，请重试。'));
    }
    port.onDisconnect.addListener(disconnected);
    port.onMessage.addListener(received);
    signal?.addEventListener('abort', cancel, {once:true});
    try { port.postMessage({action, ...payload}); } catch { finish(new Error('无法向本机登录连接器发送请求。')); }
  });
}

export const accountStatus = () => accountRequest('status');
export const connectAccount = ({signal} = {}) => accountRequest('signIn', {}, signal);
export const disconnectAccount = () => accountRequest('signOut');

export async function analyzeWithAccount({material,signal}) {
  if (material.kind === 'audio') throw new Error('ChatGPT 套餐连接暂不支持音频转写，请切换到 API。');
  if (material.kind === 'video' && !supportsVideoBatch(material.files)) throw new Error(videoBatchHint);
  const files = [];
  for (const file of material.files) {
    const url = await readDataURL(file,signal);
    files.push({type:file.type,data:url.slice(url.indexOf(',') + 1)});
  }
  return accountRequest('analyze', {kind:material.kind,description:material.description,files},signal);
}

export async function promptWithAccount({kind,analysis,model,target,signal,onDelta}) {
  const result = await accountRequest('prompt',{kind,analysis,model,target},signal,onDelta);
  return result.prompt;
}
