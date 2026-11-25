/**
 * PatternMark · 页面高亮
 *
 * 两层标记：
 *   1. 已学单词：逐文本节点命中，包一层 <span class="pm-hl-word">；
 *   2. 已学句型：以「块级容器」为单位拼接文本，用句型自带的 regex 匹配，
 *      再按字符偏移映射回 DOM 节点包 <span class="pm-hl-pattern">。
 *
 * 性能与安全措施：
 *   - 跳过 script/style/textarea/input/code/pre/svg/canvas/iframe 以及我们自己的节点；
 *   - 分批 + requestIdleCallback，单页上限 2000 处，超出就停；
 *   - 处理期间 mute MutationObserver，避免自己写的 DOM 触发自己再扫描（死循环）；
 *   - 已删除的单词/句型会主动 unwrap，不会残留高亮。
 */
(function () {
  'use strict';

  const PM = globalThis.PM;
  if (!PM) return;

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'BUTTON',
    'CODE', 'PRE', 'KBD', 'SAMP', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO',
    'AUDIO', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK'
  ]);
  const SKIP_SELECTOR =
    'script,style,noscript,textarea,input,select,option,code,pre,kbd,samp,svg,canvas,iframe,object,embed,[contenteditable=""],[contenteditable="true"],[data-pm]';

  const state = {
    running: false,
    settings: PM.mergeSettings({}),
    words: {},
    wordRegex: null,
    patternMatchers: [],
    observer: null,
    muting: false,
    rescanTimer: 0,
    generation: 0,
    count: 0
  };

  function idle() {
    return new Promise((resolve) => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => resolve(), { timeout: 200 });
      } else {
        setTimeout(resolve, 16);
      }
    });
  }

  function escapeRe(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildWordRegex(keys) {
    const list = (keys || [])
      .filter((k) => k && k.length >= 2)
      .sort((a, b) => b.length - a.length)
      .slice(0, 4000);
    if (!list.length) return null;
    try {
      return new RegExp('(?<![\\p{L}\\p{M}])(' + list.map(escapeRe).join('|') + ')(?![\\p{L}\\p{M}])', 'giu');
    } catch (_err) {
      return null;
    }
  }

  function buildPatternMatchers(patterns) {
    const out = [];
    (patterns || []).slice(0, 120).forEach((p) => {
      if (!p || typeof p.src !== 'string' || !p.src) return;
      try {
        out.push({ rec: p, re: new RegExp(p.src, 'gi') });
      } catch (_err) {
        /* 用户手改坏的规则直接跳过 */
      }
    });
    return out;
  }

  async function loadData() {
    try {
      const data = await chrome.storage.local.get([PM.KEYS.WORDS, PM.KEYS.PATTERNS]);
      state.words = data[PM.KEYS.WORDS] || {};
      const patterns = Object.values(data[PM.KEYS.PATTERNS] || {});
      state.wordRegex = buildWordRegex(Object.keys(state.words));
      state.patternMatchers = buildPatternMatchers(patterns);
    } catch (_err) {
      state.words = {};
      state.wordRegex = null;
      state.patternMatchers = [];
    }
  }

  function makeWordSpan(key, text) {
    const rec = state.words[key];
    const count = rec && rec.count ? rec.count : 1;
    const span = document.createElement('span');
    span.className = 'pm-hl-word';
    span.setAttribute('data-pm', 'w');
    span.setAttribute('data-pm-key', key);
    span.setAttribute('title', (rec && rec.word ? rec.word : text) + ' · 已收录 ' + count + ' 次（Alt+点击查看）');
    span.textContent = text;
    return span;
  }

  function highlightTextNode(node) {
    const text = node.nodeValue;
    if (!text || text.length < 2) return 0;
    const regex = state.wordRegex;
    if (!regex) return 0;
    regex.lastIndex = 0;
    if (!regex.test(text)) return 0;
    regex.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let last = 0;
    let hits = 0;
    let match;
    while ((match = regex.exec(text))) {
      const key = match[1].toLowerCase();
      if (!state.words[key]) continue;
      if (match.index > last) frag.appendChild(document.createTextNode(text.slice(last, match.index)));
      frag.appendChild(makeWordSpan(key, match[1]));
      last = match.index + match[1].length;
      hits += 1;
      if (hits > 200) break;
    }
    if (!hits) return 0;
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    const parent = node.parentNode;
    if (!parent) return 0;
    parent.replaceChild(frag, node);
    return hits;
  }

  /** 把块级容器里的文本节点拼成字符串，并记录每个节点在字符串中的位置 */
  function mapBlock(block) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (parent && parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const map = [];
    let text = '';
    let n;
    while ((n = walker.nextNode())) {
      map.push({ node: n, start: text.length, end: text.length + n.nodeValue.length });
      text += n.nodeValue;
    }
    return { text, map };
  }

  function wrapRange(map, start, end, rec) {
    const parts = [];
    for (const entry of map) {
      if (entry.end <= start) continue;
      if (entry.start >= end) break;
      const from = Math.max(start, entry.start) - entry.start;
      const to = Math.min(end, entry.end) - entry.start;
      if (to > from) parts.push([entry.node, from, to]);
    }
    // 从后往前包，避免前面的偏移失效
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const [node, from, to] = parts[i];
      if (!node.parentNode) continue;
      try {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        const span = document.createElement('span');
        span.className = 'pm-hl-pattern';
        span.setAttribute('data-pm', 'p');
        span.setAttribute('data-pm-pattern', rec.template || '');
        span.setAttribute('title', '已学句型：' + (rec.name || rec.template || ''));
        range.surroundContents(span);
      } catch (_err) {
        /* 跨节点失败就跳过 */
      }
    }
  }

  function highlightPatternsIn(block) {
    if (!state.patternMatchers.length) return 0;
    if (!(block.textContent || '').trim()) return 0;
    const { text, map } = mapBlock(block);
    if (!text) return 0;

    let hits = 0;
    const marks = [];
    for (const matcher of state.patternMatchers) {
      const re = matcher.re;
      re.lastIndex = 0;
      let m;
      let guard = 0;
      while ((m = re.exec(text)) && guard < 20) {
        guard += 1;
        if (!m[0] || !m[0].trim()) {
          re.lastIndex += 1;
          continue;
        }
        marks.push({ start: m.index, end: m.index + m[0].length, rec: matcher.rec });
      }
    }
    if (!marks.length) return 0;

    marks.sort((a, b) => b.start - a.start);
    let lastStart = Infinity;
    for (const mark of marks) {
      if (mark.end > lastStart) continue; // 重叠的跳过
      wrapRange(map, mark.start, mark.end, mark.rec);
      lastStart = mark.start;
      hits += 1;
      if (hits >= 60) break;
    }
    return hits;
  }

  function collectNodes(root) {
    const out = [];
    let walker;
    try {
      walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
          if (parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
    } catch (_err) {
      return out;
    }
    let n;
    while ((n = walker.nextNode())) {
      out.push(n);
      if (out.length >= 6000) break;
    }
    return out;
  }

  function collectBlocks(root) {
    if (!state.patternMatchers.length) return [];
    const selector = 'p,li,td,th,dd,dt,blockquote,figcaption,h1,h2,h3,h4,h5,h6,article,section,div';
    let nodes;
    try {
      nodes = Array.from(root.querySelectorAll(selector));
    } catch (_err) {
      return [];
    }
    return nodes
      .filter((n) => {
        if (n.closest('[data-pm]')) return false;
        const text = n.textContent || '';
        return text.length >= 12 && text.length <= 4000;
      })
      .slice(0, 600);
  }

  async function scan(root) {
    if (!state.running) return;
    const generation = state.generation;
    const wordsOn = state.settings.highlightWords && state.wordRegex;
    const patternsOn = state.settings.highlightPatterns && state.patternMatchers.length;

    state.muting = true;
    let budget = state.count;
    try {
      if (wordsOn) {
        const nodes = collectNodes(root);
        for (let i = 0; i < nodes.length; i += 1) {
          if (generation !== state.generation) return;
          if (state.count >= PM.LIMITS.maxHighlightPerPage) break;
          state.count += highlightTextNode(nodes[i]);
          if (i % 120 === 0) {
            await idle();
            budget = state.count;
          }
        }
      }
      if (patternsOn) {
        const blocks = collectBlocks(root);
        for (let i = 0; i < blocks.length; i += 1) {
          if (generation !== state.generation) return;
          if (!blocks[i].isConnected) continue;
          highlightPatternsIn(blocks[i]);
          if (i % 40 === 0) await idle();
        }
      }
    } finally {
      // 丢掉自己产生的 mutation 记录，防止自触发
      if (state.observer) state.observer.takeRecords();
      state.muting = false;
      void budget;
    }
  }

  function scheduleRescan(delay) {
    clearTimeout(state.rescanTimer);
    state.rescanTimer = setTimeout(() => {
      if (!state.running) return;
      state.generation += 1;
      scan(document.body).catch(() => undefined);
    }, delay || 600);
  }

  function onMutations(records) {
    if (state.muting || !state.running) return;
    let interesting = false;
    for (const record of records) {
      const target = record.target;
      if (target && target.nodeType === 1 && target.closest && target.closest('[data-pm]')) continue;
      const added = record.addedNodes;
      let allOurs = true;
      if (added && added.length) {
        for (const node of added) {
          if (node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-pm')) continue;
          allOurs = false;
          break;
        }
      } else {
        allOurs = false;
      }
      if (!allOurs) {
        interesting = true;
        break;
      }
    }
    if (interesting) scheduleRescan(700);
  }

  /** 清掉已经不在库里的高亮 */
  function unwrapStale() {
    state.muting = true;
    try {
      document.querySelectorAll('.pm-hl-word[data-pm-key]').forEach((span) => {
        const key = span.getAttribute('data-pm-key');
        if (!state.words[key]) span.replaceWith(document.createTextNode(span.textContent || ''));
      });
      const templates = new Set(state.patternMatchers.map((m) => m.rec.template));
      document.querySelectorAll('.pm-hl-pattern[data-pm-pattern]').forEach((span) => {
        if (!templates.has(span.getAttribute('data-pm-pattern'))) {
          span.replaceWith(document.createTextNode(span.textContent || ''));
        }
      });
    } finally {
      if (state.observer) state.observer.takeRecords();
      state.muting = false;
    }
  }

  async function start() {
    if (state.running) return;
    state.running = true;
    state.count = 0;
    state.settings = state.settings || PM.mergeSettings({});
    await loadData();
    await scan(document.body || document.documentElement);
    try {
      state.observer = new MutationObserver(onMutations);
      state.observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (_err) {
      /* ignore */
    }
  }

  function stop() {
    state.running = false;
    state.generation += 1;
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    clearTimeout(state.rescanTimer);
    unwrapStale();
  }

  async function refresh(settings) {
    if (settings) state.settings = PM.mergeSettings(settings);
    if (!state.running) return;
    await loadData();
    unwrapStale();
    state.count = 0;
    state.generation += 1;
    await scan(document.body || document.documentElement);
  }

  PM.highlighter = { start, stop, refresh, state };
})();
