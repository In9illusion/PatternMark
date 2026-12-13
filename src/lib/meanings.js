/**
 * PatternMark · 批量补释义的纯逻辑
 *
 * 单词记录可能还没有 meaning（1.2.0 之前收录的词，或当时没配模型）。
 * 这里负责：挑出缺释义的词、把模型返回的批量结果对齐到词条。
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  function sentenceOf(rec) {
    return rec && rec.contexts && rec.contexts[0] ? rec.contexts[0].sentence || '' : '';
  }

  function hasMeaning(rec) {
    return !!(rec && rec.meaning && (rec.meaning.zh || rec.meaning.en));
  }

  /**
   * 挑出缺释义的词（按收录次数、最近更新时间排序）
   * @returns {Array<{key:string, word:string, sentence:string, count:number}>}
   */
  function missing(words, limit) {
    const list = (Array.isArray(words) ? words : [])
      .filter((rec) => rec && rec.word && !hasMeaning(rec))
      .sort((a, b) => (b.count || 1) - (a.count || 1) || (b.updatedAt || 0) - (a.updatedAt || 0));
    return list.slice(0, limit || 20).map((rec) => ({
      key: rec.key || String(rec.word).toLowerCase(),
      word: rec.word,
      sentence: sentenceOf(rec),
      count: rec.count || 1
    }));
  }

  /**
   * 把模型返回的批量释义对齐到请求的词上。
   * 兼容 [ {word,zh,en} ] 与 {meanings:[...]} / {words:[...]} 两种返回。
   */
  function normalizeBatch(raw, requested) {
    const arr = Array.isArray(raw)
      ? raw
      : (raw && (raw.meanings || raw.words || raw.items)) || [];
    if (!Array.isArray(arr)) return [];

    const wanted = new Map();
    for (const item of requested || []) {
      if (item && item.word) wanted.set(String(item.word).toLowerCase(), item);
    }

    const out = [];
    const seen = new Set();
    for (const item of arr) {
      if (!item) continue;
      const word = String(item.word || item.key || '').trim();
      if (!word) continue;
      const hit = wanted.get(word.toLowerCase());
      if (!hit || seen.has(hit.key)) continue;
      const zh = String(item.zh || item.zhCN || item.chinese || '').trim();
      const en = String(item.en || item.english || '').trim();
      if (!zh && !en) continue;
      seen.add(hit.key);
      out.push({ key: hit.key, word: hit.word, zh, en });
    }
    return out;
  }

  PM.meanings = { hasMeaning, missing, normalizeBatch, sentenceOf };
})(typeof globalThis !== 'undefined' ? globalThis : self);
