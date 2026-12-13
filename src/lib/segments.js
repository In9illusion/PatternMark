/**
 * PatternMark · 句子成分标注（S / V / O / C / Adj / Adv / Prep / Conj）
 *
 * 两种来源：
 *   1. 模型标注（provider 不是 mock 时，翻译接口一起返回 segments）——准确，带词形对齐；
 *   2. 基础标注（离线 / 模型失败时）——只用词表和后缀规则标出连词、介词、-ly 副词，
 *      其余留白，宁可少标也不乱标。
 *
 * 数据形状：[{ text: "Not until", role: "Conj" }, { text: "we", role: "S" }, …]
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  const ROLE_ORDER = ['S', 'V', 'O', 'C', 'Adj', 'Adv', 'Prep', 'Conj', 'Other'];

  const ROLE_META = {
    S: { label: '主语', en: 'Subject', color: '#1d4ed8' },
    V: { label: '谓语', en: 'Verb', color: '#dc2626' },
    O: { label: '宾语', en: 'Object', color: '#15803d' },
    C: { label: '表语/补语', en: 'Complement', color: '#7c3aed' },
    Adj: { label: '定语/形容词', en: 'Adjective', color: '#c2410c' },
    Adv: { label: '状语/副词', en: 'Adverb', color: '#0f766e' },
    Prep: { label: '介词短语', en: 'Prepositional', color: '#475569' },
    Conj: { label: '连词/引导词', en: 'Conjunction', color: '#be185d' },
    Other: { label: '其他', en: 'Other', color: '#94a3b8' }
  };

  /** 模型可能返回这些别名，统一映射到规范 role */
  const ALIASES = {
    s: 'S', subject: 'S', 主语: 'S',
    v: 'V', verb: 'V', predicate: 'V', 谓语: 'V',
    o: 'O', object: 'O', 宾语: 'O',
    c: 'C', complement: 'C', predicative: 'C', 表语: 'C', 补语: 'C',
    adj: 'Adj', adjective: 'Adj', attributive: 'Adj', 定语: 'Adj', 形容词: 'Adj',
    adv: 'Adv', adverb: 'Adv', adverbial: 'Adv', 状语: 'Adv', 副词: 'Adv',
    prep: 'Prep', preposition: 'Prep', 介词: 'Prep', 介词短语: 'Prep',
    conj: 'Conj', conjunction: 'Conj', clause: 'Conj', 连词: 'Conj', 引导词: 'Conj'
  };

  const CONJUNCTIONS = new Set([
    'and', 'but', 'or', 'nor', 'so', 'yet', 'for', 'because', 'although', 'though',
    'while', 'whereas', 'if', 'unless', 'until', 'till', 'when', 'whenever', 'before',
    'after', 'since', 'as', 'than', 'that', 'which', 'who', 'whom', 'whose', 'whether',
    'not', 'only', 'both', 'either', 'neither', 'however', 'therefore', 'once', 'lest'
  ]);

  const PREPOSITIONS = new Set([
    'of', 'in', 'on', 'at', 'to', 'for', 'with', 'without', 'by', 'from', 'about',
    'into', 'onto', 'over', 'under', 'between', 'among', 'during', 'through', 'across',
    'against', 'toward', 'towards', 'upon', 'within', 'beyond', 'despite', 'except',
    'per', 'via', 'off', 'out', 'up', 'down', 'around', 'behind', 'beside', 'near'
  ]);

  function canonicalRole(role) {
    const raw = String(role == null ? '' : role).trim();
    if (!raw) return 'Other';
    if (ROLE_META[raw]) return raw;
    const lower = raw.toLowerCase();
    if (ALIASES[lower]) return ALIASES[lower];
    const titled = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
    if (ROLE_META[titled]) return titled;
    return 'Other';
  }

  /** -ly 结尾但不是副词的高频词（名词 / 形容词），避免离线标注乱标 */
  const NOT_ADV = new Set([
    'family', 'italy', 'july', 'apply', 'reply', 'supply', 'imply', 'comply', 'multiply',
    'monopoly', 'ally', 'bully', 'jelly', 'belly', 'fly', 'assembly', 'anomaly', 'melancholy',
    'friendly', 'lovely', 'lonely', 'likely', 'lively', 'silly', 'ugly', 'holy', 'early',
    'daily', 'weekly', 'monthly', 'yearly', 'costly', 'deadly', 'elderly', 'curly', 'only'
  ]);

  function roleOfToken(token) {
    const bare = String(token).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase();
    if (!bare) return 'Other';
    if (CONJUNCTIONS.has(bare)) return 'Conj';
    if (PREPOSITIONS.has(bare)) return 'Prep';
    if (bare.length > 3 && /ly$/.test(bare) && !NOT_ADV.has(bare)) return 'Adv';
    return 'Other';
  }

  /**
   * 离线基础标注：只标高置信度的连词、介词、-ly 副词。
   * 拼接后与原文一致（按空格 join 即可还原）。
   */
  function basicSegments(sentence) {
    const text = String(sentence == null ? '' : sentence).trim();
    if (!text) return [];
    return text
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => ({ text: token, role: roleOfToken(token) }));
  }

  /**
   * 校验并规范化模型返回的 segments。
   * @returns {{segments: Array<{text:string, role:string}>, verified: boolean}|null}
   */
  function normalizeSegments(raw, sentence) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const segments = [];
    for (const item of raw) {
      if (item == null) continue;
      const text = typeof item === 'string' ? item : String(item.text == null ? '' : item.text).trim();
      if (!text) continue;
      const role = canonicalRole(typeof item === 'string' ? 'Other' : item.role);
      segments.push({ text: text.replace(/\s+/g, ' '), role });
    }
    if (!segments.length) return null;

    const joined = segments.map((seg) => seg.text).join(' ');
    const target = PM.text ? PM.text.collapseSpace(sentence) : String(sentence || '').trim();
    const verified = joined.replace(/\s+/g, ' ').trim() === target.replace(/\s+/g, ' ').trim();
    return { segments, verified };
  }

  PM.segments = {
    ROLE_ORDER,
    ROLE_META,
    basicSegments,
    normalizeSegments,
    canonicalRole,
    roleOfToken
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
