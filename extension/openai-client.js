import {createJSONRequester, readDataURL, completedOutputText, supportsVideoBatch, videoBatchHint} from './responses-client.js';
import {analysisInstructions, promptInstructions, partialPrompt, readPrompt, documentFormats} from './remix-instructions.js';

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

const audioFormats = {'audio/mpeg':'mp3','audio/mp4':'m4a','audio/wav':'wav','audio/ogg':'ogg','audio/flac':'flac'};

const requestOpenAI = createJSONRequester(OPENAI_BASE_URL,'OpenAI',{400:'请检查所选模型是否支持 Responses 和当前素材类型。',401:'请检查或更换 API Key。',
      403:'请检查此 Key 的项目权限。',404:'所选模型或接口不可用，请刷新模型列表。',
      413:'素材过大，请选择较小的文件。',429:'请检查 API 额度或稍后重试。'});

export async function listModels(key, signal) {
  const list = await requestOpenAI('/models',key,undefined,signal);
  if (!Array.isArray(list?.data) || list.data.some(entry => typeof entry?.id !== 'string' || !entry.id.trim())) {
    throw new Error('OpenAI 返回的模型列表格式无效。');
  }
  return [...new Set(list.data.map(entry => entry.id))].sort();
}

async function responseText(key,model,signal,instructions,content,onText) {
  const payload = {model,store:false,instructions,input:[{role:'user',content}],max_output_tokens:3500};
  if (onText) payload.stream = true;
  const result = await requestOpenAI('/responses',key,payload,signal,onText);
  return completedOutputText(result);
}

export async function analyzeMaterial({key,model,material,signal}) {
  if (!model) throw new Error('请先选择模型。');
  const {kind,files,description} = material;
  if (kind === 'video' && !supportsVideoBatch(files)) throw new Error(videoBatchHint);
  const content = [{type:'input_text',text:'采样说明：' + description}];
  if (kind === 'audio') {
    const [file] = files;
    if (!Object.hasOwn(audioFormats,file.type)) throw new Error('API 语音转写支持 MP3、M4A、WAV、Ogg 和 FLAC。');
    const form = new FormData();
    form.set('model','gpt-transcribe');
    form.set('file',file,'reference.' + audioFormats[file.type]);
    const transcript = await requestOpenAI('/audio/transcriptions',key,form,signal);
    if (typeof transcript?.text !== 'string' || !transcript.text.trim()) throw new Error('没有识别到可用的语音文字，请选择含清晰人声的音频。');
    if (transcript.text.length > 100000) throw new Error('转录文字较长，请选择较短的音频片段。');
    content.push({type:'input_text',text:'音频的自动语音转录：\n' + transcript.text});
  } else {
    for (const file of files) {
      const url = await readDataURL(file,signal);
      if (kind === 'document') {
        if (!Object.hasOwn(documentFormats,file.type)) throw new Error('不支持此文档格式。');
        content.push({type:'input_file',filename:'reference.' + documentFormats[file.type],file_data:url});
      } else {
        content.push({type:'input_image',detail:'high',image_url:url});
      }
    }
  }
  return responseText(key,model,signal,analysisInstructions(kind),content);
}

// gpt-transcribe answers with plain text. Timestamped segments are kept only if a reply includes them.
export async function transcribeSpeech({key,file,signal}) {
  if (!(file instanceof Blob) || !Object.hasOwn(audioFormats,file.type)) throw new Error('无法转录此格式的音轨。');
  const form = new FormData();
  form.set('model','gpt-transcribe');
  form.set('file',file,'speech.' + audioFormats[file.type]);
  const result = await requestOpenAI('/audio/transcriptions',key,form,signal);
  if (typeof result?.text !== 'string') throw new Error('OpenAI 返回的转录格式无效。');
  const segments = (Array.isArray(result.segments) ? result.segments : []).filter(part =>
    Number.isFinite(part?.start) && Number.isFinite(part.end) && part.end >= part.start && typeof part.text === 'string' && part.text.trim())
    .map(({start,end,text}) => ({start,end,text:text.trim()}));
  return {text:result.text.trim(),...(segments.length && {segments})};
}

export async function generatePrompt({key,model,kind,analysis,target,signal,onDelta}) {
  if (!model) throw new Error('请先选择模型。');
  if (!analysis?.trim()) throw new Error('缺少有效的分析结果。');
  const instructions = promptInstructions(kind,target);
  let shown = '';
  const raw = await responseText(key,model,signal,instructions,[{type:'input_text',text:analysis}],onDelta && (text => {
    const next = partialPrompt(text);
    if (next && next !== shown) { shown = next; onDelta(next); }
  }));
  return readPrompt(raw);
}
