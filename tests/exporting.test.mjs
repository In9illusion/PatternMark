import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLibs } from './helpers.mjs';

loadLibs('constants.js', 'exporting.js');
const E = globalThis.PM.exporting;

const WORDS = [
  {
    key: 'resilience',
    word: 'resilience',
    count: 3,
    meaning: { zh: 'n. 韧性；恢复力', en: 'the ability to recover quickly' },
    contexts: [{ sentence: 'Resilience is built through small failures.', title: 'Reading', url: 'https://x' }]
  },
  {
    key: 'patience',
    word: 'patience',
    count: 1,
    contexts: [{ sentence: 'Patience matters.', title: 'Reading', url: 'https://x' }]
  }
];

test('buildRows: both 模式同时给单词和解释', () => {
  const rows = E.buildRows(WORDS, { mode: 'both', lang: 'zh' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].word, 'resilience');
  assert.equal(rows[0].meaning, 'n. 韧性；恢复力');
  assert.equal(rows[0].showWord, true);
  assert.equal(rows[0].showMeaning, true);
  assert.equal(rows[0].sentence, 'Resilience is built through small failures.');
});

test('buildRows: word 模式不要解释', () => {
  const rows = E.buildRows(WORDS, { mode: 'word' });
  assert.equal(rows[0].showWord, true);
  assert.equal(rows[0].showMeaning, false);
});

test('buildRows: meaning 模式不要单词', () => {
  const rows = E.buildRows(WORDS, { mode: 'meaning' });
  assert.equal(rows[0].showWord, false);
  assert.equal(rows[0].showMeaning, true);
});

test('buildRows: lang=en 取英文释义，缺失时为空', () => {
  const rows = E.buildRows(WORDS, { lang: 'en' });
  assert.equal(rows[0].meaning, 'the ability to recover quickly');
  assert.equal(rows[1].meaning, '');
  assert.equal(rows[1].hasMeaning, false);
});

test('buildRows: 没有 meaning 字段时安全降级', () => {
  const rows = E.buildRows([{ key: 'x', word: 'x' }], {});
  assert.equal(rows[0].meaning, '');
  assert.equal(rows[0].sentence, '');
  assert.equal(rows[0].count, 1);
});

test('buildRows: 关闭例句', () => {
  const rows = E.buildRows(WORDS, { sentence: false });
  assert.equal(rows[0].sentence, '');
});

test('buildRows: 非法输入不抛错', () => {
  assert.deepEqual(E.buildRows(null, {}), []);
  assert.deepEqual(E.buildRows([null, { word: '' }], {}), []);
});

test('stamp: 输出 YYYY-MM-DD', () => {
  assert.equal(E.stamp(new Date(2026, 11, 13)), '2026-12-13');
  assert.equal(E.stamp(new Date(2026, 0, 5)), '2026-01-05');
});

test('MODES / LANGS 都有中文标签', () => {
  assert.deepEqual(Object.keys(E.MODES), ['both', 'word', 'meaning']);
  assert.deepEqual(Object.keys(E.LANGS), ['zh', 'en']);
});
