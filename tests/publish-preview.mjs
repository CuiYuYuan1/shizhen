import assert from 'node:assert/strict';
import test from 'node:test';

// The workbench reads the staged copy in 512 KiB chunks when the connector cannot make a thumbnail.
const sent = [];
let listener, staged = Buffer.alloc(0), corrupt = false;
globalThis.chrome = {runtime:{connectNative:() => ({
  onMessage:{addListener(fn){ listener = fn; }}, onDisconnect:{addListener(){}},
  postMessage(message) {
    sent.push(message);
    queueMicrotask(() => {
      const chunk = staged.subarray(message.offset, message.offset + 512*1024);
      listener({seq:message.seq, ok:true, result:{offset:corrupt ? message.offset + 1 : message.offset,
        size:staged.length, data:chunk.toString('base64')}});
    });
  }
})}};
const {readAssetPreview} = await import('../extension/publish-client.js');

test('按块读回暂存素材生成预览，超出预览上限或数据错位时不显示', async () => {
  staged = Buffer.alloc(700*1024, 7);
  const url = await readAssetPreview({id:'video-1', name:'片段.MOV', kind:'video'});
  assert.match(url, /^blob:/);
  const blob = await (await fetch(url)).blob();
  assert.equal(blob.type, 'video/quicktime');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), staged);
  assert.deepEqual(sent.map(m => [m.action, m.id, m.offset]), [['asset-read','video-1',0],['asset-read','video-1',512*1024]]);
  URL.revokeObjectURL(url);

  sent.length = 0;
  staged = Buffer.alloc(33*1024**2, 1);
  assert.equal(await readAssetPreview({id:'photo', name:'大图.png', kind:'image'}), null);
  assert.equal(sent.length, 1, '读到第一块就知道超出图片预览上限');
  assert.equal(await readAssetPreview({id:'doc', name:'说明.pdf', kind:'image'}), null);
  staged = Buffer.alloc(10, 2);
  corrupt = true;
  await assert.rejects(readAssetPreview({id:'photo', name:'小图.jpg', kind:'image'}), /不完整/);
});
