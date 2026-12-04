import assert from 'node:assert/strict';
import test from 'node:test';
import {createRemixPrompt,videoPageRange} from '../extension/remix-run.js';

test('选择的页码不会扩大到相邻页，全片按每四页一批', () => {
  const plan = {pageCount:5,pagesPerBatch:4};
  assert.deepEqual(videoPageRange(plan,null),{firstPage:0,endPage:5,batchCount:2});
  assert.deepEqual(videoPageRange(plan,undefined,0),{firstPage:0,endPage:4,batchCount:2});
  assert.deepEqual(videoPageRange(plan,null,1),{firstPage:4,endPage:5,batchCount:2});
  for (const index of [0,2,4]) {
    assert.deepEqual(videoPageRange(plan,index,0),{firstPage:index,endPage:index+1,batchCount:1});
  }
  for (const index of [-1,0.5,5]) assert.throws(()=>videoPageRange(plan,index),RangeError);
  assert.throws(()=>videoPageRange(plan,2,1),RangeError);
});

test('整片恰好一批时，单选中间页也只发送该页，并为提示词标注原片时间',async () => {
  const read = [];
  const plan = {duration:90,pageCount:3,pagesPerBatch:4,async readPage(index) {
    read.push(index);
    return {file:'page-'+index,start:index*30,end:(index+1)*30,description:'样本'};
  }};
  const adapter = {
    async analyze({material}) {
      assert.deepEqual(material.files,['page-1']);
      return {analysis:'画面',model:'vision'};
    },
    async generate({analysis}) {
      assert.match(analysis,/0:30–1:00/);
      return '向远处平移';
    }
  };
  const prompt = await createRemixPrompt({material:{kind:'video',videoPlan:plan},pageIndex:1,
    run:{},adapter,signal:new AbortController().signal,onStage() {},onText() {}});
  assert.deepEqual(read,[1]);
  assert.equal(prompt,'【0:30–1:00】\n向远处平移');
});
