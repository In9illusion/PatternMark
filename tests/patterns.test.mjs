import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLibs } from './helpers.mjs';

loadLibs('constants.js', 'text.js', 'patterns.js');
const { patterns } = globalThis.PM;

const CASES = [
  ['it-was-not-until', 'It was not until he arrived that he realized the truth.'],
  ['not-until-inversion', 'Not until he arrived did he realize the truth.'],
  ['only-inversion', 'Only when you practise every day can you improve.'],
  ['hardly-when', 'Hardly had he sat down when the phone rang.'],
  ['no-sooner-than', 'No sooner had she left than it started raining.'],
  ['negative-adverb-inversion', 'Never have I seen such a beautiful sunset.'],
  ['not-only-but-also', 'Not only did he finish the work, but also he helped others.'],
  ['so-adj-that', 'The box was so heavy that nobody could lift it.'],
  ['such-that', 'It was such a good book that I read it twice.'],
  ['too-to', 'He is too young to drive a car.'],
  ['enough-to', 'She is old enough to make her own decisions.'],
  ['the-more-the-more', 'The more you read, the more you know.'],
  ['not-until', 'He did not go to bed until midnight.'],
  ['as-as', 'It is as important as it is difficult.'],
  ['it-takes', 'It took me three hours to finish the report.'],
  ['it-is-said', 'It is said that he will resign next month.'],
  ['it-seems-that', 'It seems that nobody noticed the mistake.'],
  ['subjunctive-that', 'It is necessary that every student attend the meeting.'],
  ['it-is-adj-that', 'It is obvious that he is lying.'],
  ['be-adj-that', 'I am glad that you came.'],
  ['there-is-that', 'There are many people that love music.'],
  ['there-is-no-doubt', 'There is no doubt that he is the best.'],
  ['whether-or', 'I do not know whether he will come or not.'],
  ['what-clause', 'What he said is true.'],
  ['with-compound', 'He sat there with his eyes closed.'],
  ['nonfinite-perfect', 'Having finished the work, she went home.'],
  ['if-only-wish', 'If only I had more time.'],
  ['would-rather', 'I would rather stay at home than go out.'],
  ['relative-clause', 'The book which I bought yesterday is interesting.'],
  ['so-do-i', 'He can swim, so can I.'],
  ['purpose-so-that', 'He got up early so that he could catch the train.'],
  ['concession', 'Although it was raining, we went out.'],
  ['condition', 'Unless you hurry, you will miss the train.']
];

for (const [expectedId, sentence] of CASES) {
  test('句型规则命中: ' + expectedId, () => {
    const res = patterns.extract(sentence);
    assert.equal(res.ruleId, expectedId, '实际命中 ' + res.ruleId + ' -> ' + res.template);
    assert.ok(res.template.length > 3);
    assert.ok(res.name.length > 1);
    assert.ok(res.tip.length > 3);
    assert.ok(res.confidence > 0.4);
    assert.ok(res.src.length > 0, '可复用的匹配规则');
    const matcher = patterns.makeMatcher(res);
    assert.ok(matcher instanceof RegExp);
    assert.ok(matcher.test(sentence));
  });
}

test('每条规则都有唯一 id（顺序即优先级）', () => {
  const ids = patterns.RULES.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('所有规则的 test 都是合法正则，且 src/flags 可重建', () => {
  for (const rule of patterns.RULES) {
    assert.ok(rule.test instanceof RegExp, rule.id);
    assert.ok(rule.test.source.length > 0, rule.id);
    assert.doesNotThrow(() => new RegExp(rule.test.source, rule.test.flags), rule.id);
  }
});

test('普通句子返回兜底模板而不是 null', () => {
  const res = patterns.extract('The cat sat on the mat quietly.');
  assert.equal(res.ruleId, 'fallback');
  assert.ok(res.template.length > 0);
  assert.ok(res.confidence <= 0.3);
  assert.equal(res.src, '');
});

test('空输入不抛错', () => {
  const res = patterns.extract('');
  assert.equal(res.ruleId, 'fallback');
  assert.equal(res.template, 'S + V + O');
});

test('句子前后空格/多余空白不影响命中', () => {
  const res = patterns.extract('   Not   until   he  arrived   did  he  realize   it.  ');
  assert.equal(res.ruleId, 'not-until-inversion');
});

test('模板去重依赖稳定的 template 字符串', () => {
  const a = patterns.extract('Not until he arrived did he realize it.');
  const b = patterns.extract('Not until the rain stopped did we leave.');
  assert.equal(a.template, b.template);
});
