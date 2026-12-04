import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {clearHistory,historyEntries,historyKey,historyLimit,historyTextLimit,readHistory,removeHistory,saveHistory} from '../extension/remix-run.js';

// Like chrome.storage.local: values are copied and every call is asynchronous.
function memoryStorage(initial = {}) {
  const data = structuredClone(initial);
  return {data,
    async get(key) { await delay(1); return Object.hasOwn(data,key) ? {[key]:structuredClone(data[key])} : {}; },
    async set(values) { await delay(1); Object.assign(data,structuredClone(values)); },
    async remove(key) { await delay(1); delete data[key]; }};
}

const fields = {source:'番茄炒蛋.mp4',kind:'video',provider:'ChatGPT',channel:'api',model:'gpt-fixture',target:'sora'};

test('记录新的在前，最多 50 条，保存时间、来源、类型、渠道、模型和目标', async () => {
  assert.equal(historyKey,'remixHistory');
  assert.equal(historyLimit,50);
  const storage = memoryStorage({unrelated:1});
  for (let i = 0; i < 55; i++) await saveHistory({...fields,prompt:' 提示词 ' + i + ' '},storage);
  const entries = storage.data[historyKey];
  assert.equal(entries.length,50);
  assert.deepEqual([entries[0].prompt,entries.at(-1).prompt],['提示词 54','提示词 5']);
  const [newest] = entries;
  assert.deepEqual(Object.keys(newest).sort(),['channel','id','kind','model','prompt','provider','source','target','time']);
  assert.deepEqual({...newest,id:undefined,time:undefined,prompt:undefined},{...fields,id:undefined,time:undefined,prompt:undefined});
  assert.match(newest.id,/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/);
  assert.ok(Math.abs(newest.time - Date.now()) < 10_000);
  assert.ok(entries.every((entry,i) => !i || entry.time <= entries[i - 1].time));
  assert.equal(storage.data.unrelated,1,'other keys stay untouched');
  assert.deepEqual(await readHistory(storage),entries);
});

test('正文超过 20000 字时截断并标记，空提示词不保存', async () => {
  assert.equal(historyTextLimit,20000);
  const storage = memoryStorage();
  const [capped] = await saveHistory({...fields,prompt:'镜'.repeat(historyTextLimit + 5)},storage);
  assert.equal(capped.prompt.length,historyTextLimit);
  assert.equal(capped.truncated,true);
  const [exact] = await saveHistory({...fields,prompt:'镜'.repeat(historyTextLimit)},storage);
  assert.equal(exact.truncated,undefined);
  for (const prompt of ['','   ',undefined,42]) await assert.rejects(saveHistory({...fields,prompt},storage),/没有可保存的提示词/);
  assert.equal(storage.data[historyKey].length,2);
  const [long] = await saveHistory({prompt:'p',source:'名'.repeat(500),model:{},target:7},storage);
  assert.deepEqual([long.source.length,long.model,long.target,long.kind],[200,'','','']);
});

test('删除单条、清空全部，并忽略损坏的存储数据', async () => {
  const storage = memoryStorage({[historyKey]:[{id:'keep',prompt:'保留',time:1},{id:'bad'},null,'x',{id:'t',prompt:'无时间'}]});
  assert.deepEqual((await readHistory(storage)).map(entry => entry.id),['keep']);
  assert.deepEqual(historyEntries('not a list'),[]);
  const saved = await saveHistory({...fields,prompt:'新'},storage);
  assert.deepEqual(saved.map(entry => entry.prompt),['新','保留']);
  assert.deepEqual((await removeHistory(saved[0].id,storage)).map(entry => entry.id),['keep']);
  assert.deepEqual((await removeHistory('missing',storage)).map(entry => entry.id),['keep']);
  await clearHistory(storage);
  assert.equal(Object.hasOwn(storage.data,historyKey),false);
  assert.deepEqual(await readHistory(storage),[]);
});

test('同时保存的多条记录不会互相覆盖', async () => {
  const storage = memoryStorage();
  await Promise.all(Array.from({length:6},(_,i) => saveHistory({...fields,prompt:'并发 ' + i},storage)));
  assert.deepEqual(storage.data[historyKey].map(entry => entry.prompt).sort(),Array.from({length:6},(_,i) => '并发 ' + i));
});
