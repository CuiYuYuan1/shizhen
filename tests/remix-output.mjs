import assert from 'node:assert/strict';
import test from 'node:test';
import {partialPrompt,readPrompt} from '../extension/remix-instructions.js';

test('分镜的首尾、跨镜衔接和画内文字在流式预览和最终正文中完整保留', () => {
  const opening = '0–3 秒，在冷白侧光中俯拍折叠台灯，电源键位于画面右侧。';
  const ending = '3–7 秒，接同一位置的亮灯近景，保持灯臂的倾角，最后让右下角出现“暖光”字样。';
  const prompt = opening + '\n\n' + ending;
  const encoded = JSON.stringify({prompt});
  const cut = encoded.indexOf('3–7 秒');
  assert.equal(partialPrompt(encoded.slice(0,cut)),opening + '\n\n');
  assert.equal(partialPrompt(encoded),prompt);
  assert.equal(readPrompt(encoded),prompt);
});

test('只提取提示词字段，保留完整正文和分镜换行', () => {
  const prompt = '在白底画面上绘制红色圆形。\n\n0–3 秒：缓慢推近。\n3–6 秒：向右平移。';
  const reply = JSON.stringify({observation:'内部观察', prompt});
  assert.equal(readPrompt(reply),prompt);
  assert.equal(readPrompt('```json\n' + reply + '\n```'),prompt);
  for (const invalid of ['**观察**\n说明\n**创作提示词**\n正文','{"analysis":"观察"}','{"prompt":"  "}']) {
    assert.throws(() => readPrompt(invalid),/未返回完整提示词/);
  }
});
