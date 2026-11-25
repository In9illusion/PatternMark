/**
 * PatternMark · PDF 阅读器桥接层
 *
 * 为什么需要这一层：
 *   PDF.js 的 textLayer 是「一个 span 一个文本块」的绝对定位结构，
 *   直接改它的 DOM（像网页那样包 <span>）会破坏缩放和选区，所以：
 *     - 取句：按 span 的 top/left 还原成「行 -> 文本」，得到页面纯文本 + 偏移表，
 *       再用 Range 在偏移表里找到点击位置，切出句子；
 *     - 高亮：用 Range.getClientRects() 算出每个词的屏幕矩形，
 *       在页面上盖一层 pointer-events:none 的色块，完全不动 textLayer。
 */
(function () {
  'use strict';

  const PM = globalThis.PM;
  if (!PM || !PM.text) return;

  const pageCache = new WeakMap();
  const state = {
    words: {},
    settings: PM.mergeSettings({}),
    regex: null,
    viewer: null,
    eventBus: null,
    pdf: null,
    timer: 0
  };

  function escapeRe(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildRegex(keys) {
    const list = (keys || []).filter((k) => k && k.length >= 2).sort((a, b) => b.length - a.length).slice(0, 4000);
    if (!list.length) return null;
    try {
      return new RegExp('(?<![\\p{L}\\p{M}])(' + list.map(escapeRe).join('|') + ')(?![\\p{L}\\p{M}])', 'giu');
    } catch (_err) {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // 页面文本索引：textLayer spans -> 纯文本 + 每个 span 的字符区间
  // PDF.js 4.x 的文字层是「外层 span > .markedContent > 内层 span」的嵌套结构，
  // 只取最内层的文字 span，否则同一段文字会被算两次。
  // 行与行之间用 \n 分隔（长度不变，不影响偏移映射），句子切分会在换行处断开。
  // ------------------------------------------------------------------
  function buildIndex(pageEl) {
    if (!pageEl) return null;
    const cached = pageCache.get(pageEl);
    if (cached) return cached;

    const textLayer = pageEl.querySelector('.textLayer');
    if (!textLayer) return null;

    const all = Array.from(textLayer.querySelectorAll('span'));
    const spans = all.filter((span) => {
      const text = span.textContent || '';
      if (!text.length) return false;
      // 有子 span 说明只是排版容器
      if (span.querySelector('span')) return false;
      return true;
    });
    if (!spans.length) return null;

    const items = spans.map((span) => ({
      span,
      top: span.offsetTop,
      left: span.offsetLeft,
      width: span.offsetWidth || 0
    }));
    items.sort((a, b) => a.top - b.top || a.left - b.left);

    let text = '';
    const entries = [];
    let prev = null;
    for (const item of items) {
      const content = item.span.textContent || '';
      if (!content) continue;
      if (prev) {
        const newLine = Math.abs(item.top - prev.top) > 6;
        const gap = item.left - (prev.left + prev.width);
        // 换行，或同一行里明显有间隙 -> 补一个空格（行尾换行用 \n）
        if (newLine) {
          if (!/\s$/.test(text)) text += '\n';
        } else if (gap > 2 && !/\s$/.test(text) && !/^\s/.test(content)) {
          text += ' ';
        }
      }
      entries.push({ span: item.span, start: text.length, end: text.length + content.length });
      text += content;
      prev = item;
    }

    const index = { text, entries };
    pageCache.set(pageEl, index);
    return index;
  }

  function pageOf(node) {
    if (!node) return null;
    const el = node.nodeType === 1 ? node : node.parentElement;
    return el && el.closest ? el.closest('.page') : null;
  }

  function textNodesOf(el) {
    const out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) out.push(n);
    return out;
  }

  function rangeForOffsets(span, from, to) {
    const nodes = textNodesOf(span);
    let acc = 0;
    let startNode = null;
    let startOffset = 0;
    let endNode = null;
    let endOffset = 0;
    for (const node of nodes) {
      const len = node.nodeValue.length;
      if (!startNode && from < acc + len) {
        startNode = node;
        startOffset = Math.max(0, from - acc);
      }
      if (startNode && to <= acc + len) {
        endNode = node;
        endOffset = Math.min(len, to - acc);
        break;
      }
      acc += len;
    }
    if (!startNode || !endNode) return null;
    try {
      const range = document.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, Math.max(startOffset, endOffset));
      return range;
    } catch (_err) {
      return null;
    }
  }

  function* pieces(index, start, end) {
    for (const entry of index.entries) {
      if (entry.end <= start) continue;
      if (entry.start >= end) break;
      const from = Math.max(start, entry.start) - entry.start;
      const to = Math.min(end, entry.end) - entry.start;
      if (to > from) yield { entry, from, to };
    }
  }

  function offsetInPage(index, range) {
    const node = range.startContainer;
    let span = null;
    try {
      if (node.nodeType === 1) {
        span = node.closest('span') || node.querySelector('span');
        if (!span && node.childNodes[range.startOffset]) {
          const cand = node.childNodes[range.startOffset];
          span = cand.nodeType === 1 ? cand.closest('span') : cand.parentElement && cand.parentElement.closest('span');
        }
      } else if (node.parentElement) {
        span = node.parentElement.closest('span');
      }
    } catch (_err) {
      span = null;
    }
    if (!span) return null;
    // 嵌套结构下取「最内层、包含当前节点」的那个 span
    let entry = index.entries.find((e) => e.span === span);
    if (!entry) {
      const containing = index.entries.filter((e) => e.span.contains(node));
      entry = containing.length ? containing[containing.length - 1] : null;
    }
    if (!entry) return null;
    if (node.nodeType !== 3) return entry.start;
    const rel = PM.text.offsetWithin(entry.span, node, range.startOffset);
    if (rel < 0) return entry.start;
    return entry.start + rel;
  }

  /** content script 调用的句子提取器 */
  function pdfContext(range, cleaned) {
    if (!range) return { sentence: '', source: 'pdf-no-range' };
    const pageEl = pageOf(range.startContainer);
    if (!pageEl) return { sentence: '', source: 'pdf-no-page' };
    const index = buildIndex(pageEl);
    if (!index) return { sentence: '', source: 'pdf-no-text' };

    const word = (cleaned && cleaned.word) || '';
    let offset = offsetInPage(index, range);
    if (offset == null && word) {
      const at = index.text.toLowerCase().indexOf(word.toLowerCase());
      if (at >= 0) offset = at;
    }
    if (offset == null) return { sentence: '', source: 'pdf-no-offset' };

    let res = PM.text.sentenceAt(index.text, offset, { maxLen: 420 });
    if (word && res.sentence && res.sentence.toLowerCase().indexOf(word.toLowerCase()) === -1) {
      const at = index.text.toLowerCase().indexOf(word.toLowerCase());
      if (at >= 0) res = PM.text.sentenceAt(index.text, at, { maxLen: 420 });
    }
    return {
      sentence: res.sentence,
      source: 'pdf-page',
      page: pageEl.getAttribute('data-page-number') || ''
    };
  }

  // ------------------------------------------------------------------
  // 高亮覆盖层
  // ------------------------------------------------------------------
  function ensureOverlay(pageEl) {
    let overlay = pageEl.querySelector(':scope > .pm-pdf-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'pm-pdf-overlay';
      pageEl.appendChild(overlay);
    }
    return overlay;
  }

  function clearOverlay(pageEl) {
    const overlay = pageEl.querySelector(':scope > .pm-pdf-overlay');
    if (overlay) overlay.textContent = '';
  }

  function highlightPage(pageEl) {
    if (!pageEl || !pageEl.isConnected) return;
    clearOverlay(pageEl);
    if (!state.settings.highlightWords) return;
    if (!state.regex) return;
    const index = buildIndex(pageEl);
    if (!index || !index.text) return;

    const pageRect = pageEl.getBoundingClientRect();
    const overlay = ensureOverlay(pageEl);
    const re = state.regex;
    re.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let count = 0;
    let match;
    while ((match = re.exec(index.text)) && count < 600) {
      const start = match.index;
      const end = start + match[0].length;
      if (!match[0]) {
        re.lastIndex += 1;
        continue;
      }
      for (const piece of pieces(index, start, end)) {
        const range = rangeForOffsets(piece.entry.span, piece.from, piece.to);
        if (!range) continue;
        let rects;
        try {
          rects = range.getClientRects();
        } catch (_err) {
          rects = null;
        }
        if (!rects) continue;
        for (const r of rects) {
          if (r.width < 1 || r.height < 1) continue;
          const div = document.createElement('div');
          div.className = 'pm-pdf-hl';
          div.style.left = r.left - pageRect.left + 'px';
          div.style.top = r.top - pageRect.top + 'px';
          div.style.width = r.width + 'px';
          div.style.height = r.height + 'px';
          frag.appendChild(div);
          count += 1;
        }
      }
    }
    if (frag.childNodes.length) overlay.appendChild(frag);
  }

  function highlightAll() {
    document.querySelectorAll('.page').forEach((pageEl) => {
      if (pageEl.querySelector('.textLayer')) highlightPage(pageEl);
    });
  }

  async function loadWords() {
    try {
      const data = await chrome.storage.local.get([PM.KEYS.WORDS, PM.KEYS.SETTINGS]);
      state.words = data[PM.KEYS.WORDS] || {};
      state.settings = PM.mergeSettings(data[PM.KEYS.SETTINGS]);
      state.regex = buildRegex(Object.keys(state.words));
    } catch (_err) {
      state.words = {};
      state.regex = null;
    }
    scheduleHighlight();
  }

  function scheduleHighlight() {
    clearTimeout(state.timer);
    state.timer = setTimeout(highlightAll, 200);
  }

  function attach({ viewer, eventBus, pdf }) {
    state.viewer = viewer;
    state.eventBus = eventBus;
    state.pdf = pdf;

    // 让 content script 用 PDF 专用取句逻辑
    if (PM.content && PM.content.setPdfContext) PM.content.setPdfContext(pdfContext);

    eventBus.on('pagerendered', (event) => {
      const pageEl = document.querySelector('.page[data-page-number="' + event.pageNumber + '"]');
      if (!pageEl) return;
      // 缩放会重建 textLayer，缓存必须失效
      pageCache.delete(pageEl);
      highlightPage(pageEl);
    });
    eventBus.on('pagesinit', highlightAll);

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[PM.KEYS.WORDS] || changes[PM.KEYS.SETTINGS]) loadWords();
    });

    loadWords();
  }

  PM.pdf = {
    attach,
    pdfContext,
    buildIndex,
    highlightAll,
    state
  };
})();
