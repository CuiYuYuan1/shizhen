import {analysisInstructions, promptInstructions, partialPrompt, readPrompt, documentFormats} from '../extension/remix-instructions.js';

const base = 'https://api.openai.com/v1';
const limit = 12 * 1024 * 1024;
const textLimit = 32000;

function planError(code,status) {
  const codes = {
    subscription_sharing_usage_limit_exceeded:'当前 ChatGPT 套餐可用额度已用完，请在额度恢复后重试。',
    subscription_sharing_usage_unavailable:'ChatGPT 暂时无法确认套餐可用额度，请稍后重试。',
    subscription_sharing_unsupported_capability:'此 ChatGPT 模型不支持这份素材，请使用 API 渠道或更换素材。',
    subscription_sharing_invalid_user:'ChatGPT 授权无效，请重新登录。'
  };
  const statuses = {401:'ChatGPT 授权已失效，请重新登录。',403:'当前账户、工作区或应用授权无法使用 ChatGPT 套餐推理。',
    400:'ChatGPT 拒绝了模型或素材格式，请更换素材或使用 API 渠道。',429:'ChatGPT 暂时限制了此请求，请稍后重试。'};
  const message = Object.hasOwn(codes,code) ? codes[code] : statuses[status] || 'ChatGPT 未完成请求，请稍后重试。';
  const error = new Error(message);
  if (status) error.status = status;
  return error;
}

async function request(path,token,body,signal) {
  if (typeof token !== 'string' || !token || /[^\x21-\x7e]/.test(token)) throw new Error('请先登录并授权 ChatGPT。');
  const timeout = AbortSignal.timeout(body ? 180000 : 20000);
  const active = signal ? AbortSignal.any([signal,timeout]) : timeout;
  active.throwIfAborted();
  const headers = {Authorization:'Bearer ' + token, Accept:body ? 'text/event-stream' : 'application/json'};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(base+path,{method:body ? 'POST' : 'GET',headers,body:body && JSON.stringify(body),
    credentials:'omit',redirect:'error',cache:'no-store',signal:active});
  if (!response.ok) {
    let code;
    try { code = (await response.json())?.error?.code; } catch { active.throwIfAborted(); }
    throw planError(code,response.status);
  }
  return response;
}

function checkKind(kind) {
  if (kind === 'audio') throw new Error('ChatGPT 网页版授权当前不支持音频转写，请切换到 API。');
  if (!['image','video','document'].includes(kind)) throw new Error('不支持此素材类型。');
}

function inputContent({kind,description,files}) {
  checkKind(kind);
  if (typeof description !== 'string' || description.length > 4096 || !Array.isArray(files) || !files.length ||
      files.length > (kind === 'video' ? 8 : 1)) throw new Error('分析素材或取样说明无效。');
  const content = [{type:'input_text',text:'采样说明：' + description}];
  let left = limit;
  for (const file of files) {
    const type = file?.type;
    if (!(kind === 'document' ? Object.hasOwn(documentFormats,type) : ['image/png','image/jpeg'].includes(type))) {
      throw new Error('附件格式与选择的素材类型不一致。');
    }
    const data = file.data;
    if (typeof data !== 'string' || !data.length) throw new Error('参考附件缺少内容。');
    if (data.length > 4*Math.ceil(left/3)) throw new Error('参考附件总量超过 12 MiB。');
    const bytes = Buffer.from(data,'base64');
    if (bytes.length > left) throw new Error('参考附件总量超过 12 MiB。');
    if (!bytes.length || bytes.toString('base64') !== data) throw new Error('参考附件编码无效。');
    left -= bytes.length;
    const uri = 'data:' + type + ';base64,' + data;
    content.push(kind === 'document' ? {type:'input_file',filename:'reference.' + documentFormats[type],file_data:uri} :
      {type:'input_image',detail:'high',image_url:uri});
  }
  return content;
}

async function selectModel(token,kind,signal) {
  const catalog = await (await request('/models',token,undefined,signal)).json();
  if (!Array.isArray(catalog?.models)) throw new Error('无法读取 ChatGPT 套餐模型目录。');
  const listed = catalog.models.filter(m => m?.visibility === 'list' && typeof m.slug === 'string' && m.slug.trim());
  if (!listed.length) throw new Error('当前 ChatGPT 账户没有可用的套餐模型。');
  const modality = kind === 'document' ? 'file' : 'image';
  const preferred = listed.find(m => Array.isArray(m.input_modalities) && m.input_modalities.includes(modality));
  if (preferred) return preferred.slug;
  if (modality === 'file') return listed[0].slug;
  const unspecified = listed.find(m => !Array.isArray(m.input_modalities) || !m.input_modalities.length);
  if (unspecified) return unspecified.slug;
  throw new Error('当前 ChatGPT 账户没有可用的视觉模型。');
}

function parseJSON(text) {
  try { return JSON.parse(text); } catch { throw new Error('ChatGPT 返回的 JSON 格式无效。'); }
}

function completedOutput(response, deltaText = '') {
  if (response?.error || response?.status === 'failed') throw planError(response?.error?.code);
  if (response?.status && response.status !== 'completed') throw new Error('ChatGPT 输出未完成，请重试或缩短素材。');
  const output = Array.isArray(response?.output) ? response.output : [];
  const parts = output.filter(item => item?.type === 'message' && Array.isArray(item.content)).flatMap(item => item.content);
  if (parts.some(part => part?.type === 'refusal')) throw new Error('ChatGPT 拒绝了这份素材的请求。');
  const final = parts.filter(part => part?.type === 'output_text' && typeof part.text === 'string').map(part => part.text).join('\n');
  const text = (final || deltaText).trim();
  if (!text || text.length > textLimit) throw new Error('ChatGPT 没有返回可用的文本结果。');
  const model = response?.model;
  const reportedModel = typeof model === 'string' && model.length <= 512 && /^[\w./:-]+$/.test(model) ? model : undefined;
  return {text,reportedModel};
}

async function streamOutput(token,model,instructions,content,signal,onText) {
  const response = await request('/responses',token,{model,store:false,stream:true,instructions,input:[{role:'user',content}]},signal);
  const empty = () => new Error('ChatGPT 没有返回正文（HTTP ' + response.status + '）。');
  if (!response.body) throw empty();
  const fields = ['data:', 'event:', ':', 'id:', 'retry:'];
  let format, pending = '', text = '', lastCR = false, size = 0;
  const decoder = new TextDecoder();
  for await (const bytes of response.body) {
    signal?.throwIfAborted();
    size += bytes.length;
    if (size > 8 * 1024 * 1024) throw new Error('ChatGPT 回复过长。');
    let chunk = decoder.decode(bytes,{stream:true});
    if (!chunk) continue;
    if (lastCR && chunk.startsWith('\n')) chunk = chunk.slice(1);
    lastCR = chunk.endsWith('\r');
    pending += chunk.replace(/\r\n?/g,'\n');
    // The same response endpoint may return a complete JSON object or SSE without its usual MIME type.
    if (!format) {
      pending = pending.trimStart();
      if (!pending) continue;
      if (pending.startsWith('{')) format = 'json';
      else if (pending.startsWith('<')) throw new Error('预期的模型接口返回了 HTML 页面，请检查网络或代理设置。');
      else if (fields.some(field => pending.startsWith(field))) format = 'sse';
      else if (fields.some(field => field.startsWith(pending))) continue;
      else throw new Error('ChatGPT 返回了无法识别的回复格式（HTTP ' + response.status + '）。');
    }
    if (format === 'json') continue;
    let boundary;
    while ((boundary = pending.indexOf('\n\n')) !== -1) {
      const frame = pending.slice(0,boundary);
      pending = pending.slice(boundary+2);
      const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /,'')).join('\n');
      if (!data) continue;
      if (data === '[DONE]') throw new Error('ChatGPT 流已结束，但未收到完成确认。');
      const event = parseJSON(data);
      if (typeof event?.type !== 'string') throw new Error('ChatGPT 流式数据格式无效。');
      if (event.type === 'error' || event.type === 'response.failed') throw planError(event.response?.error?.code || event.error?.code || event.code);
      if (event.type === 'response.incomplete') throw new Error('ChatGPT 输出未完成，请重试或缩短素材。');
      if (event.type.startsWith('response.refusal.')) throw new Error('ChatGPT 拒绝了这份素材的请求。');
      if (event.type === 'response.output_text.delta') {
        if (typeof event.delta !== 'string') throw new Error('ChatGPT 流式文本格式无效。');
        text += event.delta;
        if (text.length > textLimit) throw new Error('ChatGPT 输出过长，请缩短素材。');
        onText?.(text);
      }
      if (event.type === 'response.completed') return completedOutput(event.response,text);
    }
  }
  if (!size || (!format && !pending)) throw empty();
  if (format === 'json') {
    const result = parseJSON(pending + decoder.decode());
    if (result?.error) throw planError(result.error.code);
    if (result?.object !== 'response' || typeof result.status !== 'string') throw new Error('ChatGPT 回复格式与 Responses 接口不符。');
    return completedOutput(result);
  }
  throw new Error('ChatGPT 流已中断，未收到完成确认。');
}

export async function analyzeWithPlan(token,input,signal) {
  const content = inputContent(input);
  const model = await selectModel(token,input.kind,signal);
  const {text:analysis,reportedModel} = await streamOutput(token,model,analysisInstructions(input.kind),content,signal);
  return {analysis,model,...(reportedModel && {reportedModel})};
}

export async function generateWithPlan(token,{kind,analysis,model,target},signal,onDelta) {
  checkKind(kind);
  if (typeof model !== 'string' || !model.trim() || model.length > 512 || typeof analysis !== 'string' ||
      !analysis.trim() || analysis.length > textLimit) throw new Error('缺少所选模型或有效分析结果。');
  // An unknown target is rejected here, before the token is used.
  const instructions = promptInstructions(kind,target);
  let shown = '';
  const {text} = await streamOutput(token,model,instructions,[{type:'input_text',text:analysis}],signal,onDelta && (raw => {
    const next = partialPrompt(raw);
    if (next && next !== shown) { shown = next; onDelta(next); }
  }));
  return {prompt:readPrompt(text)};
}
