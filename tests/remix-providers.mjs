import assert from 'node:assert/strict';
import test from 'node:test';
import {providers, providersFor, apiSettingsKey} from '../extension/remix-providers.js';

test('每个已注册的接入方式提供完整的创作及认证接口', () => {
  assert.equal(new Set(providers.map(p => p.id)).size, providers.length);
  for (const mode of ['web','api']) {
    const available = providersFor(mode);
    assert.ok(available.length);
    for (const provider of available) {
      const adapter = provider[mode];
      assert.match(provider.id,/^[a-z][a-z0-9-]*$/);
      assert.ok(provider.name && adapter.kinds.length);
      for (const method of ['analyze','generate',...(mode === 'web' ? ['connect','status','disconnect'] : ['listModels'])]) {
        assert.equal(typeof adapter[method],'function',provider.id + '/' + mode + '/' + method);
      }
      if (mode === 'api') assert.equal(new URL(adapter.baseURL).protocol,'https:');
    }
  }
  assert.equal(apiSettingsKey(providers.find(p => p.id === 'chatgpt')),'remixOpenAI');
});

test('火山沿用原方舟设置，DeepSeek 使用独立设置，两者都只提供 API', () => {
  const api = providersFor('api');
  assert.deepEqual(api.map(p=>p.name),['ChatGPT','火山','DeepSeek']);
  assert.deepEqual(providersFor('web').map(p=>p.name),['ChatGPT']);
  const volcano=api.find(p=>p.name==='火山'), deepseek=api.find(p=>p.name==='DeepSeek');
  assert.equal(apiSettingsKey(volcano),'remix:api:doubao');
  assert.equal(apiSettingsKey(deepseek),'remix:api:deepseek');
  assert.equal(new URL(volcano.api.baseURL).hostname,'ark.cn-beijing.volces.com');
  assert.equal(new URL(deepseek.api.baseURL).hostname,'api.deepseek.com');
});

test('仅接入 API 的供应商拥有独立的模型设置且不出现在网页版', () => {
  const mock = {id:'test-provider',name:'Test',api:{}};
  providers.push(mock);
  try {
    assert.ok(providersFor('api').includes(mock));
    assert.ok(!providersFor('web').includes(mock));
    assert.equal(apiSettingsKey(mock),'remix:api:test-provider');
    assert.equal(new Set(providersFor('api').map(apiSettingsKey)).size,providersFor('api').length);
  } finally { providers.pop(); }
});
