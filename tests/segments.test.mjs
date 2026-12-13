import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLibs } from './helpers.mjs';

loadLibs('constants.js', 'text.js', 'segments.js');
const PM = globalThis.PM;
const S = PM.segments;
const { ROLE_META, ROLE_ORDER } = S;

const SENTENCE =
  'Not until we slow down do we notice how much of a sentence we were skipping.';

test('ROLE_META: 九种角色齐全，颜色互不相同', () => {
  assert.deepEqual(Object.keys(ROLE_META).sort(), [...ROLE_ORDER].sort());
  const colors = ROLE_ORDER.map((r) => ROLE_META[r].color);
  assert.equal(new Set(colors).size, colors.length, '颜色不能重复');
  for (const role of ROLE_ORDER) {
    assert.ok(ROLE_META[role].label.length > 0, role + ' 缺少中文名');
    assert.match(ROLE_META[role].color, /^#[0-9a-f]{6}$/i, role + ' 颜色格式');
  }
});

test('basicSegments: 标出连词 / 介词 / -ly 副词，其余留白', () => {
  const segs = S.basicSegments(SENTENCE);
  const byText = Object.fromEntries(segs.map((s) => [s.text, s.role]));
  assert.equal(byText['Not'], 'Conj');
  assert.equal(byText['until'], 'Conj');
  assert.equal(byText['of'], 'Prep');
  assert.equal(byText['we'], 'Other');
  assert.equal(byText['skipping.'], 'Other');
});

test('basicSegments: -ly 副词识别，但 only 归连词', () => {
  assert.equal(S.roleOfToken('quickly'), 'Adv');
  assert.equal(S.roleOfToken('carefully'), 'Adv');
  assert.equal(S.roleOfToken('only'), 'Conj');
  assert.equal(S.roleOfToken('family'), 'Other');
});

test('basicSegments: 拼接可还原原句（空格 join）', () => {
  const segs = S.basicSegments(SENTENCE);
  assert.equal(segs.map((s) => s.text).join(' '), SENTENCE);
  assert.ok(segs.length > 5);
});

test('basicSegments: 空输入返回空数组', () => {
  assert.deepEqual(S.basicSegments(''), []);
  assert.deepEqual(S.basicSegments(null), []);
  assert.deepEqual(S.basicSegments('   '), []);
});

test('normalizeSegments: 合法输入原样保留并通过校验', () => {
  const raw = [
    { text: 'Not until', role: 'Conj' },
    { text: 'we', role: 'S' },
    { text: 'slow down', role: 'V' },
    { text: 'do', role: 'V' },
    { text: 'we', role: 'S' },
    { text: 'notice', role: 'V' },
    { text: 'how much of a sentence we were skipping.', role: 'O' }
  ];
  const res = S.normalizeSegments(raw, 'Not until we slow down do we notice how much of a sentence we were skipping.');
  assert.ok(res);
  assert.equal(res.verified, true);
  assert.equal(res.segments.length, 7);
  assert.equal(res.segments[0].text, 'Not until');
});

test('normalizeSegments: 角色别名统一到规范值', () => {
  const res = S.normalizeSegments(
    [
      { text: 'He', role: 'subject' },
      { text: 'runs', role: 'VERB' },
      { text: 'fast', role: 'adverb' }
    ],
    'He runs fast'
  );
  assert.deepEqual(res.segments.map((s) => s.role), ['S', 'V', 'Adv']);
});

test('normalizeSegments: 未知角色降级为 Other，不抛错', () => {
  const res = S.normalizeSegments(
    [
      { text: 'Hello', role: 'whatever' },
      { text: 'world', role: null }
    ],
    'Hello world'
  );
  assert.deepEqual(res.segments.map((s) => s.role), ['Other', 'Other']);
});

test('normalizeSegments: 拼接对不上时 verified=false 但数据仍可用', () => {
  const res = S.normalizeSegments([{ text: 'Totally different', role: 'S' }], SENTENCE);
  assert.equal(res.verified, false);
  assert.equal(res.segments.length, 1);
});

test('normalizeSegments: 过滤空项 / 非数组返回 null', () => {
  assert.equal(S.normalizeSegments(null, SENTENCE), null);
  assert.equal(S.normalizeSegments([], SENTENCE), null);
  assert.equal(S.normalizeSegments([{ text: '  ', role: 'S' }], SENTENCE), null);
  const res = S.normalizeSegments([{ text: 'Hi', role: 'S' }, null, { text: '' }], 'Hi');
  assert.equal(res.segments.length, 1);
});

test('canonicalRole: 大小写与中文角色名都认', () => {
  assert.equal(S.canonicalRole('s'), 'S');
  assert.equal(S.canonicalRole('ADJ'), 'Adj');
  assert.equal(S.canonicalRole('介词'), 'Prep');
  assert.equal(S.canonicalRole('谓语'), 'V');
  assert.equal(S.canonicalRole(''), 'Other');
});
