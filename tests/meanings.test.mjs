import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLibs } from './helpers.mjs';

loadLibs('constants.js', 'text.js', 'patterns.js', 'meanings.js', 'translate.js');
const PM = globalThis.PM;
const M = PM.meanings;

const WORDS = [
  { key: 'a', word: 'alpha', count: 1, updatedAt: 100, contexts: [{ sentence: 'Alpha sentence.' }] },
  { key: 'b', word: 'beta', count: 5, updatedAt: 50, meaning: { zh: 'n. 贝塔' } },
  { key: 'c', word: 'gamma', count: 3, updatedAt: 300, contexts: [{ sentence: 'Gamma sentence.' }] },
  { key: 'd', word: 'delta', count: 1, updatedAt: 400, meaning: { en: 'a river mouth' } }
];

test('hasMeaning: zh 或 en 任一存在即算有释义', () => {
  assert.equal(M.hasMeaning(WORDS[0]), false);
  assert.equal(M.hasMeaning(WORDS[1]), true);
  assert.equal(M.hasMeaning(WORDS[3]), true);
  assert.equal(M.hasMeaning(null), false);
});

test('missing: 只挑缺释义的，按次数/更新时间排序', () => {
  const list = M.missing(WORDS, 10);
  assert.deepEqual(list.map((x) => x.word), ['gamma', 'alpha'], 'gamma 次数多，alpha 次之');
  assert.equal(list[0].sentence, 'Gamma sentence.');
  assert.equal(list[1].key, 'a');
});

test('missing: 支持 limit 与空输入', () => {
  assert.equal(M.missing(WORDS, 1).length, 1);
  assert.deepEqual(M.missing(null, 10), []);
  assert.deepEqual(M.missing([], 10), []);
});

test('normalizeBatch: 数组形式按词对齐（忽略大小写）', () => {
  const requested = [
    { key: 'a', word: 'alpha' },
    { key: 'c', word: 'gamma' }
  ];
  const out = M.normalizeBatch(
    [
      { word: 'Alpha', zh: 'n. 阿尔法', en: 'the first letter' },
      { word: 'gamma', zh: 'n. 伽马', en: 'the third letter' }
    ],
    requested
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((x) => x.key), ['a', 'c']);
  assert.equal(out[0].zh, 'n. 阿尔法');
});

test('normalizeBatch: 支持 {meanings:[...]} 包装', () => {
  const out = M.normalizeBatch(
    { meanings: [{ word: 'alpha', zh: 'n. 阿尔法' }] },
    [{ key: 'a', word: 'alpha' }]
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].en, '');
});

test('normalizeBatch: 丢弃未请求的词、空释义、重复词', () => {
  const requested = [{ key: 'a', word: 'alpha' }];
  const out = M.normalizeBatch(
    [
      { word: 'unknown', zh: 'x' },
      { word: 'alpha', zh: '   ' },
      { word: 'alpha', zh: 'n. 阿尔法' },
      { word: 'ALPHA', zh: 'n. 重复' }
    ],
    requested
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].zh, 'n. 阿尔法');
});

test('normalizeBatch: 非法输入返回空数组', () => {
  assert.deepEqual(M.normalizeBatch(null, []), []);
  assert.deepEqual(M.normalizeBatch('nope', []), []);
  assert.deepEqual(M.normalizeBatch([], [{ key: 'a', word: 'alpha' }]), []);
});

test('extractJson: 兼容数组与代码块', () => {
  const arr = PM.translate.extractJson('```json\n[{"word":"a","zh":"x"}]\n```');
  assert.ok(Array.isArray(arr));
  assert.equal(arr[0].word, 'a');

  const obj = PM.translate.extractJson('好的：{"translation":"你好"}');
  assert.equal(obj.translation, '你好');
  assert.equal(PM.translate.extractJson('没有 JSON'), null);
});
