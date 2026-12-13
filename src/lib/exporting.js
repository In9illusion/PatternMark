/**
 * PatternMark · 导出练习册的数据整形（纯函数，可单测）
 *
 * 单词记录里可能带 meaning: { zh, en }（由模型后台补齐，或用户手填）。
 * 导出模式：
 *   both    单词 + 解释
 *   word    只要单词（留白默写）
 *   meaning 只要解释（看释义猜单词）
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  const MODES = {
    both: '单词 + 解释',
    word: '只要单词',
    meaning: '只要解释'
  };

  const LANGS = {
    zh: '中文',
    en: 'English'
  };

  function pickMeaning(rec, lang) {
    if (!rec || !rec.meaning) return '';
    const value = rec.meaning[lang];
    return value == null ? '' : String(value).trim();
  }

  function buildRows(words, opts) {
    const options = opts || {};
    const mode = MODES[options.mode] ? options.mode : 'both';
    const lang = LANGS[options.lang] ? options.lang : 'zh';
    const withSentence = options.sentence !== false;

    return (Array.isArray(words) ? words : []).map((rec) => {
      if (!rec || !rec.word) return null;
      const ctx = rec.contexts && rec.contexts[0] ? rec.contexts[0] : null;
      const meaning = pickMeaning(rec, lang);
      return {
        key: rec.key || String(rec.word).toLowerCase(),
        word: rec.word,
        count: rec.count || 1,
        meaning,
        hasMeaning: !!meaning,
        sentence: withSentence && ctx ? ctx.sentence || '' : '',
        title: ctx ? ctx.title || '' : '',
        showWord: mode !== 'meaning',
        showMeaning: mode !== 'word'
      };
    }).filter(Boolean);
  }

  /** 导出页标题里的日期，如 2026-12-13 */
  function stamp(date) {
    const d = date instanceof Date ? date : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  PM.exporting = { MODES, LANGS, buildRows, stamp, pickMeaning };
})(typeof globalThis !== 'undefined' ? globalThis : self);
