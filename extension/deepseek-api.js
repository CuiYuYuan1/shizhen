import {analysisInstructions, promptInstructions, partialPrompt, readPrompt} from './remix-instructions.js';
import {createJSONRequester, readDataURL, completedOutputText, supportsVideoBatch} from './responses-client.js';

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
export const unsupportedHint = 'DeepSeek 渠道支持参考图片和视频分镜图。音频和文档可选择其他渠道。';
export const emptyModelsHint = '此 Key 没有返回支持图片或视频分镜的视觉模型。';

// DeepSeek also accepts the two former Flash identifiers for its current vision model.
const visionModels = new Set(['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp']);
const request = createJSONRequester(DEEPSEEK_BASE_URL,'DeepSeek',{
  400:'请检查所选模型是否支持图片输入。', 401:'请检查 DeepSeek API Key。',
  402:'DeepSeek API 余额不足。', 403:'请检查此 Key 的访问权限。',
  404:'请刷新模型列表并重新选择。', 413:'请缩小参考图后重试。', 429:'请求过于频繁，请稍后重试。'
});

export async function listModels(key,signal) {
  const catalog = await request('/models',key,undefined,signal);
  if (!Array.isArray(catalog?.data)) throw new Error('DeepSeek 返回的模型列表格式无效。');
  const models = new Set();
  for (const row of catalog.data) {
    if (typeof row?.id !== 'string' || !row.id.trim() ||
        [row.input_modalities,row.output_modalities].some(values => values !== undefined &&
          (!Array.isArray(values) || values.some(value => typeof value !== 'string')))) {
      throw new Error('DeepSeek 返回的模型列表格式无效。');
    }
    const vision = row.input_modalities?.includes('image') ?? visionModels.has(row.id);
    if (vision && (row.output_modalities?.includes('text') ?? true)) models.add(row.id);
  }
  return [...models];
}

export function supportsMaterial(material) {
  if (material?.kind === 'video') return supportsVideoBatch(material.files);
  const file = material?.files?.[0];
  return material?.kind === 'image' && material.files?.length === 1 &&
    ['image/jpeg','image/png'].includes(file?.type) && file.size > 0 && file.size <= 32 * 1024 ** 2;
}

export async function analyze({key,model,material,signal}) {
  if (!model?.trim()) throw new Error('请先选择 DeepSeek 视觉模型。');
  if (!supportsMaterial(material)) throw new Error(unsupportedHint);
  const content = [{type:'input_text',text:'取样说明：' + material.description}];
  for (const page of material.files) {
    content.push({type:'input_image',image_url:await readDataURL(page,signal),detail:'high'});
  }
  const result = await request('/responses',key,{model,store:false,instructions:analysisInstructions(material.kind),
    input:[{role:'user',content}]},signal);
  return {analysis:completedOutputText(result),model};
}

export async function generate({key,model,kind,analysis,target,signal,onDelta}) {
  if (!model?.trim()) throw new Error('请先选择 DeepSeek 视觉模型。');
  if (typeof analysis !== 'string' || !analysis.trim()) throw new Error('缺少有效的分析结果。');
  const payload = {model,store:false,instructions:promptInstructions(kind,target),input:analysis,
    text:{format:{type:'json_object'}},stream:Boolean(onDelta)};
  let shown = '';
  const result = await request('/responses',key,payload,signal,onDelta && (text => {
    const next = partialPrompt(text);
    if (next && next !== shown) { shown = next; onDelta(next); }
  }));
  return readPrompt(completedOutputText(result));
}
