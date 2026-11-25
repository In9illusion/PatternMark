/**
 * PatternMark · 文本工具（纯函数 + 少量 DOM 读取）
 *
 * 这里承担了「双击保存失败」最关键的一半工作：
 *   - 判断选中的到底是不是一个「英文单词」（而不是空格、标点、整句）
 *   - 从任意 DOM 位置反推「这个单词所在的句子」（而不是全页 indexOf 找第一个）
 *   - 句子切分时处理缩写、引号、PDF 换行等边界
 *
 * 纯函数部分（cleanWord / extractWordAt / sentenceAt / pdfNormalize）都有单元测试。
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  const LETTER_CLASS = '\\p{L}\\p{M}';
  // 单词字符：字母 + 组合符号 + 数字 + 撇号 + 连字符（don't / well-known / café / COVID-19）
  const WORD_CHAR = new RegExp('[' + LETTER_CLASS + "\\p{N}\\u2019'\\-]", 'u');
  const WORD_RE = new RegExp(
    '[' + LETTER_CLASS + '][' + LETTER_CLASS + "\\p{N}\\u2019'\\-]*|[" + LETTER_CLASS + ']',
    'gu'
  );

  /** 常见缩写：句号后面不是句末 */
  const ABBREVIATIONS = new Set([
    'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'al', 'fig', 'no',
    'inc', 'ltd', 'co', 'dept', 'est', 'approx', 'esp', 'min', 'max', 'vol', 'pp',
    'e.g', 'i.e', 'a.m', 'p.m', 'u.s', 'u.k', 'ph.d', 'd.c'
  ]);

  function collapseSpace(str) {
    return String(str || '').replace(/[\s\u00a0\u200b]+/g, ' ').trim();
  }

  /**
   * 把任意字符串规整成「候选单词」。
   * 不是单词时返回 null（这是防止误存的关键）。
   * @returns {{word:string,key:string}|null}
   */
  function cleanWord(raw) {
    if (typeof raw !== 'string') return null;
    let s = raw.normalize('NFKC');
    // 去掉零宽字符、软连字符
    s = s.replace(/[\u200b-\u200d\ufeff\u00ad]/g, '');
    s = s.trim();
    // 去掉两侧标点（双击时浏览器偶尔会带上句号、引号、括号）
    s = s.replace(/^[^\p{L}\p{M}]+/u, '').replace(/[^\p{L}\p{M}\p{N}]+$/u, '');
    if (!s) return null;
    if (/\s/.test(s)) return null; // 多词 = 不是单词
    if (!new RegExp('^[' + LETTER_CLASS + "][" + LETTER_CLASS + "\\p{N}\\u2019'\\-]*$", 'u').test(s)) {
      return null;
    }
    if (s.length > 45) return null;
    // 必须含拉丁字母（过滤纯 CJK / 纯数字）
    if (!/[a-zA-Z\u00c0-\u024f\u1e00-\u1eff]/.test(s)) return null;
    const key = s.toLowerCase().replace(/\u2019/g, "'");
    return { word: s, key };
  }

  /** 单词长度是否在设置范围内 */
  function isWordAllowed(cleaned, settings) {
    if (!cleaned) return false;
    const min = (settings && settings.minWordLength) || 1;
    const max = (settings && settings.maxWordLength) || 45;
    return cleaned.word.length >= min && cleaned.word.length <= max;
  }

  function isWordChar(ch) {
    return !!ch && WORD_CHAR.test(ch);
  }

  /**
   * 从一段文本的 offset 处取出所在的单词。
   * @returns {{word:string,key:string,start:number,end:number}|null}
   */
  function extractWordAt(text, offset) {
    if (!text || typeof text !== 'string') return null;
    let i = Math.max(0, Math.min(Number(offset) || 0, text.length));
    if (!isWordChar(text[i]) && isWordChar(text[i - 1])) i -= 1;
    if (!isWordChar(text[i])) return null;
    let start = i;
    let end = i + 1;
    while (start > 0 && isWordChar(text[start - 1])) start -= 1;
    while (end < text.length && isWordChar(text[end])) end += 1;
    let raw = text.slice(start, end).replace(/^[\u2019'-]+|[\u2019'-]+$/g, '');
    const cleaned = cleanWord(raw);
    if (!cleaned) return null;
    // 重新对齐 start/end（去掉前后缀后范围会缩小）
    const inText = text.slice(start, end);
    const lead = inText.length - inText.replace(/^[\u2019'-]+/, '').length;
    return { word: cleaned.word, key: cleaned.key, start: start + lead, end: start + lead + raw.length };
  }

  /** 句子切分：offset 处是不是一个「句子边界」 */
  function isBoundary(text, i) {
    const ch = text[i];
    if (ch === '?' || ch === '!' || ch === '\u2026') return true;
    // 换行：PDF / 标题换段时用；是否真的断句由 isSentenceStartAfter 决定
    if (ch === '\n') return true;
    if (ch !== '.') return false;
    // 缩写后面的句号不算边界
    let j = i - 1;
    let word = '';
    while (j >= 0 && word.length < 12 && /[A-Za-z.]/.test(text[j])) {
      word = text[j] + word;
      j -= 1;
    }
    const bare = word.toLowerCase().replace(/^\.+/, '');
    if (ABBREVIATIONS.has(bare)) return false;
    if (/^[A-Z]$/.test(word)) return false; // 人名首字母 J. K.
    if (/^\d+$/.test(word)) return false;   // 3.14 / 1.2
    return true;
  }

  /** 边界后面是否像「新句子开始」 */
  function isSentenceStartAfter(text, i) {
    const rest = text.slice(i + 1, i + 8);
    if (!rest || /^\s*$/.test(rest.slice(0, 2))) return true;
    if (/^\s*[\n\r]/.test(rest)) return true;
    // 允许引号/括号出现在句首，且引号与首字母之间可以隔空格："…fine." Then …
    return /^\s*["'\u201c\u201d\u2018\u2019(\[]*\s*[A-Z0-9]/.test(rest);
  }

  /**
   * 取出 offset 所在的句子。
   * @param {string} text
   * @param {number} offset
   * @param {{maxLen?:number}} [opts]
   */
  function sentenceAt(text, offset, opts) {
    const maxLen = (opts && opts.maxLen) || 500;
    const src = String(text || '');
    const pos = Math.max(0, Math.min(Number(offset) || 0, src.length));

    let start = 0;
    const leftLimit = Math.max(0, pos - maxLen);
    for (let i = Math.min(pos, src.length) - 1; i >= leftLimit; i -= 1) {
      if (isBoundary(src, i) && isSentenceStartAfter(src, i)) {
        start = i + 1;
        // 紧贴在句号后的右引号属于上一句："No." Then … -> 跳过引号
        while (start < src.length && /["'\u201d\u2019)\]]/.test(src[start])) start += 1;
        break;
      }
    }

    let end = src.length;
    const rightLimit = Math.min(src.length, pos + maxLen);
    for (let i = Math.max(0, pos); i < rightLimit; i += 1) {
      if (isBoundary(src, i) && isSentenceStartAfter(src, i)) {
        end = i + 1;
        // 句末紧贴的右引号要收进来：… fine." -> 包含引号
        while (end < src.length && /["'\u201d\u2019)\]]/.test(src[end])) end += 1;
        break;
      }
    }

    let from = start;
    let to = end;
    let truncated = false;
    if (to - from > maxLen) {
      // 以目标词为中心截一段，保证词还在窗口里
      from = Math.max(0, pos - Math.floor(maxLen * 0.55));
      to = Math.min(src.length, from + maxLen);
      if (to < pos + 1) {
        to = Math.min(src.length, pos + 20);
        from = Math.max(0, to - maxLen);
      }
      truncated = true;
    }

    const out = src.slice(from, to).replace(/\s+/g, ' ').trim();
    if (!out) return { sentence: '', start: from, end: to, truncated };
    return {
      sentence: (truncated ? '\u2026' : '') + out + (truncated ? '\u2026' : ''),
      start: from,
      end: to,
      truncated
    };
  }

  /** PDF 文本：把硬换行软化为空格，修复连字符断词 */
  function pdfNormalize(text) {
    return String(text || '')
      .replace(/\u00ad/g, '')
      .replace(/([A-Za-z])-\s*\n\s*([a-z])/g, '$1$2')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  /** 判断是否值得翻译（一句像样的话，而不是一个词/一堆空白） */
  function isSentenceLike(text) {
    const s = collapseSpace(text);
    if (s.length < 10) return false;
    if (!/[a-zA-Z]/.test(s)) return false;
    const words = s.split(/\s+/).filter((w) => /[a-zA-Z]/.test(w));
    return words.length >= 3;
  }

  function truncate(text, max) {
    const s = String(text || '');
    if (s.length <= max) return s;
    return s.slice(0, Math.max(0, max - 1)).trimEnd() + '\u2026';
  }

  // ------------------------------------------------------------------
  // 以下函数依赖 DOM，仅在浏览器/内容脚本里使用（Node 测试不会调用）
  // ------------------------------------------------------------------

  const BLOCK_TAGS = 'p,li,td,th,dd,dt,blockquote,figcaption,h1,h2,h3,h4,h5,h6,pre';
  const CONTAINER_TAGS = 'div,section,article,main,body';

  function closestBlock(el) {
    if (!el || !el.closest) return null;
    let fallback = null;
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 14; depth += 1) {
      if (!fallback && cur.matches && cur.matches(CONTAINER_TAGS)) fallback = cur;
      if (cur.matches && cur.matches(BLOCK_TAGS)) {
        const len = (cur.textContent || '').length;
        if (len >= 12) return cur;
      }
      cur = cur.parentElement;
    }
    return fallback;
  }

  /** range.startContainer 在 ancestor 的 textContent 中的字符偏移 */
  function offsetWithin(ancestor, node, offset) {
    if (!ancestor || !node) return -1;
    if (node.nodeType === 1) {
      // 选区落在元素边界上：取该元素内第一个文本节点
      const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT);
      let total = 0;
      let n;
      while ((n = walker.nextNode())) {
        if (node.contains(n)) return total + (n === node.firstChild ? 0 : 0);
        total += n.data.length;
      }
      return -1;
    }
    if (node.nodeType !== 3) return -1;
    if (!ancestor.contains(node)) return -1;
    const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT);
    let total = 0;
    let n;
    while ((n = walker.nextNode())) {
      if (n === node) return total + Math.max(0, Math.min(offset, n.data.length));
      total += n.data.length;
    }
    return -1;
  }

  /**
   * 由 Range 反推句子。三级兜底：
   *   1) 最近的块级元素（p/li/td…）内的整段文本
   *   2) 文本节点所在元素
   *   3) Range 自身的字符串
   */
  function contextFromRange(range, opts) {
    const options = opts || {};
    const maxLen = options.maxLen || 500;
    if (!range) return { sentence: '', source: 'none' };

    let block = null;
    try {
      const node = range.startContainer;
      const el = node && node.nodeType === 1 ? node : node && node.parentElement;
      block = closestBlock(el);
    } catch (_err) {
      block = null;
    }

    if (block && block.textContent) {
      const off = offsetWithin(block, range.startContainer, range.startOffset);
      if (off >= 0) {
        const res = sentenceAt(block.textContent, off, { maxLen });
        if (res.sentence) {
          return { sentence: res.sentence, source: 'block', blockTag: block.tagName };
        }
      }
    }

    // 兜底：文本节点本身
    let node2 = range.startContainer;
    if (node2 && node2.nodeType === 3 && node2.data) {
      const res = sentenceAt(node2.data, range.startOffset, { maxLen });
      if (res.sentence) return { sentence: res.sentence, source: 'textnode' };
    }

    const own = collapseSpace(range.toString());
    if (own) return { sentence: own, source: 'range' };
    return { sentence: '', source: 'none' };
  }

  /**
   * 坐标 -> 单词。当页面禁用选择、或 page 自己清空 selection 时（PDF / canvas 应用），
   * 这是最可靠的一层兜底。
   */
  function caretAtPoint(x, y) {
    try {
      if (document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos && pos.offsetNode) return { node: pos.offsetNode, offset: pos.offset };
      }
      if (document.caretRangeFromPoint) {
        const r = document.caretRangeFromPoint(x, y);
        if (r && r.startContainer) return { node: r.startContainer, offset: r.startOffset };
      }
    } catch (_err) {
      /* ignore */
    }
    return null;
  }

  function wordAtPoint(x, y) {
    const pos = caretAtPoint(x, y);
    if (!pos || pos.node.nodeType !== 3) return null;
    const found = extractWordAt(pos.node.data, pos.offset);
    if (!found) return null;
    try {
      const range = document.createRange();
      range.setStart(pos.node, found.start);
      range.setEnd(pos.node, found.end);
      return { word: found.word, key: found.key, range, source: 'caret' };
    } catch (_err) {
      return { word: found.word, key: found.key, range: null, source: 'caret' };
    }
  }

  PM.text = {
    collapseSpace,
    cleanWord,
    isWordAllowed,
    isWordChar,
    extractWordAt,
    sentenceAt,
    pdfNormalize,
    isSentenceLike,
    truncate,
    closestBlock,
    offsetWithin,
    contextFromRange,
    caretAtPoint,
    wordAtPoint,
    WORD_RE
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
