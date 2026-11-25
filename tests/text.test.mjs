import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLibs } from './helpers.mjs';

loadLibs('constants.js', 'text.js');
const { text } = globalThis.PM;

test('cleanWord: 提取真正的单词', () => {
  assert.deepEqual(text.cleanWord('Hello'), { word: 'Hello', key: 'hello' });
  assert.deepEqual(text.cleanWord('  “world,”  '), { word: 'world', key: 'world' });
  assert.deepEqual(text.cleanWord("don’t"), { word: "don’t", key: "don't" });
  assert.deepEqual(text.cleanWord('well-known'), { word: 'well-known', key: 'well-known' });
  assert.deepEqual(text.cleanWord('café'), { word: 'café', key: 'café' });
});

test('cleanWord: 拒绝非单词', () => {
  assert.equal(text.cleanWord(''), null);
  assert.equal(text.cleanWord('   '), null);
  assert.equal(text.cleanWord('hello world'), null, '多词不是单词');
  assert.equal(text.cleanWord('12345'), null);
  assert.equal(text.cleanWord('，。！'), null);
  assert.equal(text.cleanWord('中文字'), null);
  assert.equal(text.cleanWord('-'), null);
  assert.equal(text.cleanWord(null), null);
});

test('cleanWord: 含数字的词保留，纯数字拒绝', () => {
  assert.deepEqual(text.cleanWord('COVID-19'), { word: 'COVID-19', key: 'covid-19' });
  assert.deepEqual(text.cleanWord('B2B'), { word: 'B2B', key: 'b2b' });
  assert.equal(text.cleanWord('2024'), null);
  assert.equal(text.cleanWord('3.14'), null);
});

test('cleanWord: 长度上限', () => {
  assert.equal(text.cleanWord('a'.repeat(46)), null);
  assert.ok(text.cleanWord('a'.repeat(45)));
});

test('extractWordAt: 从文本偏移取词', () => {
  const s = 'He said, "Not until he arrived did he realize the truth."';
  const at = s.indexOf('arrived');
  const found = text.extractWordAt(s, at + 2);
  assert.equal(found.word, 'arrived');
  assert.equal(s.slice(found.start, found.end), 'arrived');
});

test('extractWordAt: 偏移落在词尾/标点/空格也能兜住', () => {
  const s = 'alpha beta gamma';
  assert.equal(text.extractWordAt(s, 5).word, 'alpha', '词尾空格');
  assert.equal(text.extractWordAt(s, 6).word, 'beta', '下一个词起点');
  assert.equal(text.extractWordAt(s, 0).word, 'alpha');
  assert.equal(text.extractWordAt('...', 1), null);
});

test('extractWordAt: 撇号缩写不被拆开', () => {
  const s = "I don't know";
  const at = s.indexOf("don't");
  assert.equal(text.extractWordAt(s, at + 3).word, "don't");
});

test('sentenceAt: 基本句子边界', () => {
  const s = 'The first sentence is here. The second one follows it! And a third?';
  const res = text.sentenceAt(s, s.indexOf('second'));
  assert.equal(res.sentence, 'The second one follows it!');
});

test('sentenceAt: 缩写不误切', () => {
  const s = 'Mr. Smith went to Washington. He arrived at 9 a.m. and started work.';
  const res = text.sentenceAt(s, s.indexOf('Washington'));
  assert.equal(res.sentence, 'Mr. Smith went to Washington.');
});

test('sentenceAt: 引号包住的句子完整保留', () => {
  const s = 'She said, "This is fine." Then she left.';
  const res = text.sentenceAt(s, s.indexOf('fine'));
  assert.equal(res.sentence, 'She said, "This is fine."');
});

test('sentenceAt: 超长句子会截断但保留目标词', () => {
  const filler = 'word '.repeat(300).trim();
  const s = 'Start ' + filler + ' target ' + filler + ' end.';
  const target = s.indexOf('target');
  const res = text.sentenceAt(s, target, { maxLen: 120 });
  assert.ok(res.sentence.includes('target'), res.sentence);
  assert.ok(res.sentence.length <= 130, '长度受限:' + res.sentence.length);
  assert.ok(res.truncated);
});

test('sentenceAt: 冒号/分号不切断句子', () => {
  const s = 'There are two options: stay here or leave now.';
  const res = text.sentenceAt(s, s.indexOf('stay'));
  assert.equal(res.sentence, 'There are two options: stay here or leave now.');
});

test('sentenceAt: 换行处按「下一行是否像新句子」决定断句', () => {
  const heading = 'PatternMark PDF test\nThe committee concluded that resilience matters.';
  assert.equal(text.sentenceAt(heading, heading.indexOf('committee')).sentence, 'The committee concluded that resilience matters.');

  const wrapped = 'The quick brown\nfox jumps over the lazy dog.';
  assert.equal(text.sentenceAt(wrapped, wrapped.indexOf('fox')).sentence, 'The quick brown fox jumps over the lazy dog.');
});

test('pdfNormalize: 软化换行并修复连字符断词', () => {
  assert.equal(text.pdfNormalize('inter-\nnational trade'), 'international trade');
  assert.equal(text.pdfNormalize('line one\nline two'), 'line one line two');
  assert.equal(text.pdfNormalize('a  b   c'), 'a b c');
});

test('isSentenceLike: 区分词与句子', () => {
  assert.equal(text.isSentenceLike('hello'), false);
  assert.equal(text.isSentenceLike('Hi there.'), false, '两个词太短');
  assert.equal(text.isSentenceLike('This is a long enough sentence.'), true);
  assert.equal(text.isSentenceLike('一二三四五六七八'), false);
});

test('isWordAllowed: 尊重设置里的长度限制', () => {
  const settings = { minWordLength: 4, maxWordLength: 10 };
  assert.equal(text.isWordAllowed(text.cleanWord('cat'), settings), false);
  assert.equal(text.isWordAllowed(text.cleanWord('word'), settings), true);
});
