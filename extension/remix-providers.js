import {accountStatus, connectAccount, disconnectAccount, analyzeWithAccount, promptWithAccount} from './chatgpt-account.js';
import {OPENAI_BASE_URL, listModels, analyzeMaterial, generatePrompt, transcribeSpeech} from './openai-client.js';
import * as arkAPI from './doubao-api.js';
import * as deepseekAPI from './deepseek-api.js';

// A provider may implement either connection mode or both. Only registered modes are offered.
export const providers = [{
  id:'chatgpt', name:'ChatGPT', recipient:'OpenAI',
  web:{
    kinds:['image','video','document'],
    description:'在浏览器中授权 ChatGPT 账号，拾帧会使用该账号可用的 ChatGPT 套餐额度分析素材，并在这里生成提示词。',
    loginLabel:'使用 ChatGPT 登录', usageURL:'https://chatgpt.com/settings/usage',
    status:accountStatus, connect:connectAccount, disconnect:disconnectAccount,
    analyze:analyzeWithAccount, generate:promptWithAccount
  },
  api:{
    kinds:['image','video','audio','document'], baseURL:OPENAI_BASE_URL, keyLabel:'OpenAI API Key',
    settingsKey:'remixOpenAI', // Keep session settings from the first ChatGPT-only release.
    listModels,
    async analyze(options) {
      return {analysis:await analyzeMaterial(options),model:options.model};
    },
    generate:generatePrompt,
    // Only this channel adds a voice transcript to video batches. The others analyse frames only.
    transcribe:transcribeSpeech
  }
}, {
  id:'doubao', name:'火山', recipient:'火山方舟',
  api:{
    kinds:['image','video','audio','document'], baseURL:arkAPI.DOUBAO_BASE_URL, keyLabel:'火山方舟 API Key',
    supportsMaterial:arkAPI.supportsMaterial, unsupportedHint:arkAPI.unsupportedHint,
    listModels:arkAPI.listModels, analyze:arkAPI.analyze, generate:arkAPI.generate
  }
}, {
  id:'deepseek', name:'DeepSeek', recipient:'DeepSeek',
  api:{
    kinds:['image','video'], baseURL:deepseekAPI.DEEPSEEK_BASE_URL, keyLabel:'DeepSeek API Key',
    supportsMaterial:deepseekAPI.supportsMaterial, unsupportedHint:deepseekAPI.unsupportedHint,
    emptyModelsHint:deepseekAPI.emptyModelsHint,
    listModels:deepseekAPI.listModels, analyze:deepseekAPI.analyze, generate:deepseekAPI.generate
  }
}];

export function providersFor(mode) {
  return providers.filter(provider => provider[mode]);
}

export function apiSettingsKey(provider) {
  return provider.api.settingsKey || 'remix:api:' + provider.id;
}
