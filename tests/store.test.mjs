import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAllLibs, fakeChrome } from './helpers.mjs';

loadAllLibs();
const PM = globalThis.PM;

function newStore() {
  const chromeLike = fakeChrome();
  return { store: PM.createStore(chromeLike), chrome: chromeLike };
}

const base = {
  url: 'https://example.com/article',
  title: 'Example article',
  sentence: 'Not until he arrived did he realize the truth.'
};

test('saveWord: 首次收录', async () => {
  const { store } = newStore();
  const res = await store.saveWord({ word: 'Arrived', sentence: base.sentence, url: base.url, title: base.title });
  assert.equal(res.ok, true);
  assert.equal(res.isNew, true);
  assert.equal(res.count, 1);
  assert.equal(res.key, 'arrived');
  assert.equal(res.word, 'Arrived', '保留原始大小写用于展示');
  const words = await store.listWords();
  assert.equal(words.length, 1);
  assert.equal(words[0].contexts[0].sentence, base.sentence);
});

test('saveWord: 同一个词第二次收录累加次数并追加例句', async () => {
  const { store } = newStore();
  await store.saveWord({ word: 'realize', sentence: 'A sentence with realize.', url: base.url });
  const res = await store.saveWord({ word: 'realize', sentence: 'Another sentence with realize.', url: base.url });
  assert.equal(res.count, 2);
  assert.equal(res.isNew, false);
  const [rec] = await store.listWords();
  assert.equal(rec.count, 2);
  assert.equal(rec.contexts.length, 2);
});

test('saveWord: 同一条例句 8 秒内重复视为误触', async () => {
  const { store } = newStore();
  await store.saveWord({ word: 'duplicate', sentence: base.sentence, url: base.url });
  const res = await store.saveWord({ word: 'duplicate', sentence: base.sentence, url: base.url });
  assert.equal(res.duplicate, true);
  assert.equal(res.count, 1);
});

test('saveWord: 并发写入不丢词（串行队列）', async () => {
  const { store } = newStore();
  const words = Array.from({ length: 25 }, (_, i) => 'word' + i);
  await Promise.all(words.map((word, i) => store.saveWord({ word, sentence: 'Sentence ' + i + ' has ' + word, url: base.url })));
  const list = await store.listWords();
  assert.equal(list.length, 25);
  assert.deepEqual(new Set(list.map((w) => w.word)), new Set(words));
});

test('saveWord: 非法输入被拒绝', async () => {
  const { store } = newStore();
  assert.equal((await store.saveWord({ word: 'hello world' })).ok, false);
  assert.equal((await store.saveWord({ word: '' })).ok, false);
  assert.equal((await store.saveWord({})).ok, false);
  assert.equal((await store.listWords()).length, 0);
});

test('saveWord: contexts 上限 8 条', async () => {
  const { store } = newStore();
  for (let i = 0; i < 12; i += 1) {
    await store.saveWord({ word: 'many', sentence: 'Sentence number ' + i + ' contains many.', url: base.url + i });
  }
  const [rec] = await store.listWords();
  assert.equal(rec.contexts.length, 8);
  assert.equal(rec.count, 12);
});

test('deleteWord', async () => {
  const { store } = newStore();
  await store.saveWord({ word: 'gone', sentence: 'This word will be gone.', url: base.url });
  const res = await store.deleteWord('gone');
  assert.equal(res.deleted, true);
  assert.equal((await store.listWords()).length, 0);
});

test('savePattern: 相同模板去重并追加例句', async () => {
  const { store } = newStore();
  const first = await store.savePattern({
    template: 'Not until + 时间 + did + S + V',
    name: 'Not until 倒装',
    sentence: 'Not until he arrived did he realize it.',
    translation: '直到他到了才意识到。',
    url: base.url
  });
  assert.equal(first.ok, true);
  assert.equal(first.deduped, false);
  const second = await store.savePattern({
    template: 'not until + 时间 + did + s + v',
    name: 'Not until 倒装',
    sentence: 'Not until the rain stopped did we leave.',
    url: base.url
  });
  assert.equal(second.deduped, true);
  assert.equal(second.id, first.id);
  const patterns = await store.listPatterns();
  assert.equal(patterns.length, 1);
  assert.equal(patterns[0].examples.length, 2);
});

test('savePattern: 空模板被拒绝', async () => {
  const { store } = newStore();
  assert.equal((await store.savePattern({ template: '   ' })).ok, false);
});

test('updatePattern: 用户编辑模板', async () => {
  const { store } = newStore();
  const saved = await store.savePattern({ template: 'S + V + O', sentence: 'A simple one.', url: base.url });
  const res = await store.updatePattern(saved.id, { template: 'It is + adj. + that-clause' });
  assert.equal(res.ok, true);
  assert.equal(res.pattern.template, 'It is + adj. + that-clause');
  assert.equal(res.pattern.edited, true);
});

test('pending: 兜底队列写入与补写', async () => {
  const { store, chrome } = newStore();
  await store.addPending({ type: 'word', payload: { word: 'offline', sentence: 'Saved while offline.', url: base.url } });
  await store.addPending({ type: 'pattern', payload: { template: 'S + V + O', sentence: 'Offline pattern.', url: base.url } });
  const keys = Object.keys(chrome._data).filter((k) => k.startsWith(PM.KEYS.PENDING_PREFIX));
  assert.equal(keys.length, 2, '每条 pending 一个独立 key，天然避免并发覆盖');

  const res = await store.drainPending({
    word: (payload) => store.saveWord(payload),
    pattern: (payload) => store.savePattern(payload)
  });
  assert.equal(res.drained, 2);
  const remaining = Object.keys(chrome._data).filter((k) => k.startsWith(PM.KEYS.PENDING_PREFIX));
  assert.equal(remaining.length, 0);
  assert.equal((await store.listWords()).length, 1);
  assert.equal((await store.listPatterns()).length, 1);
});

test('pending: 处理失败的记录会保留', async () => {
  const { store, chrome } = newStore();
  await store.addPending({ type: 'word', payload: { word: 'retry', sentence: 'Retry me.', url: base.url } });
  const res = await store.drainPending({
    word: () => {
      throw new Error('boom');
    },
    pattern: () => undefined
  });
  assert.equal(res.drained, 0);
  assert.equal(Object.keys(chrome._data).filter((k) => k.startsWith(PM.KEYS.PENDING_PREFIX)).length, 1);
});

test('settings: 默认值合并与局部更新', async () => {
  const { store } = newStore();
  const defaults = await store.getSettings();
  assert.equal(defaults.autoSaveWord, true);
  assert.equal(defaults.provider, 'mock');
  const next = await store.setSettings({ provider: 'deepseek', highlightWords: false });
  assert.equal(next.provider, 'deepseek');
  assert.equal(next.highlightWords, false);
  assert.equal(next.autoSaveWord, true, '未覆盖的字段保留默认值');
});

test('export / import 往返', async () => {
  const { store } = newStore();
  await store.saveWord({ word: 'exported', sentence: 'Exported sentence.', url: base.url });
  await store.savePattern({ template: 'S + V + O', sentence: 'Pattern sentence.', url: base.url });
  const dump = await store.exportAll();
  assert.equal(dump.app, 'PatternMark');
  assert.equal(Object.keys(dump.words).length, 1);

  const other = newStore();
  await other.store.importAll(dump, 'merge');
  assert.equal((await other.store.listWords()).length, 1);
  assert.equal((await other.store.listPatterns()).length, 1);
});

test('import: 拒绝非本扩展的 JSON', async () => {
  const { store } = newStore();
  await assert.rejects(() => store.importAll({ foo: 1 }, 'merge'));
});

test('diag: 诊断日志环形缓冲', async () => {
  const { store } = newStore();
  for (let i = 0; i < PM.LIMITS.maxDiagEntries + 5; i += 1) {
    await store.diag({ kind: 'k' + i });
  }
  const list = await store.listDiag();
  assert.equal(list.length, PM.LIMITS.maxDiagEntries);
  assert.equal(list[0].kind, 'k' + (PM.LIMITS.maxDiagEntries + 4));
});

test('cache: 写入后命中，且带 TTL', async () => {
  const { store, chrome } = newStore();
  const key = 'k1';
  assert.equal(await store.getCached(key), null);
  await store.putCached(key, { translation: '你好', pattern: { template: 'S+V' } });
  const hit = await store.getCached(key);
  assert.equal(hit.translation, '你好');
  assert.equal(await store.cacheCount(), 1);

  // 手工把时间戳改成过期
  const map = chrome._data[PM.KEYS.CACHE];
  map[key].ts = Date.now() - PM.LIMITS.cacheTtlMs - 1000;
  chrome._data[PM.KEYS.CACHE] = map;
  assert.equal(await store.getCached(key), null, '过期应视为未命中');
});

test('cache: 超过上限按最近使用淘汰', async () => {
  const { store } = newStore();
  const n = PM.LIMITS.maxCacheEntries + 5;
  for (let i = 0; i < n; i += 1) {
    await store.putCached('k' + i, { translation: 't' + i });
  }
  assert.equal(await store.cacheCount(), PM.LIMITS.maxCacheEntries);
});

test('cache: 空 key / 空值不写入', async () => {
  const { store } = newStore();
  assert.equal(await store.putCached('', { translation: 'x' }), false);
  assert.equal(await store.putCached('k', null), false);
  assert.equal(await store.cacheCount(), 0);
});

test('cache: 清空全部数据时一起清掉', async () => {
  const { store } = newStore();
  await store.putCached('k', { translation: 'x' });
  await store.saveWord({ word: 'keep', sentence: 'a sentence', url: 'https://x' });
  await store.clearAll();
  assert.equal(await store.cacheCount(), 0);
  assert.equal((await store.listWords()).length, 0);
});
