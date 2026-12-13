/**
 * PatternMark · content script
 *
 * 这一版针对「双击经常保存失败」做了 7 层加固：
 *   1. 监听 window 的 dblclick 捕获阶段：页面自己 stopPropagation 也拦不住我们；
 *      页面在冒泡阶段 preventDefault 也不影响（我们只读，不依赖默认行为）。
 *   2. 同步读取选区（不 setTimeout 等 50ms），同时立即用坐标做 caret 兜底，
 *      双层取词，任何一层命中就保存。
 *   3. 异步选区晚到（部分页面在 mouseup/setTimeout 里才设置 selection）：
 *      再按 0/40/120/260ms 重试，命中即停。
 *   4. 句子上下文按 Range 反推（最近的 p/li/td…），而不是全页 indexOf。
 *   5. 消息层有超时 + lastError + 同步异常三重保护（见 lib/messaging.js）。
 *   6. 消息失败时把记录写入 storage.local 的 pm:pending:* 兜底队列，SW 醒来后补写。
 *   7. 同一个单词 350ms 内重复触发只存一次；同一例句 8s 内重复不计入次数。
 */
(function () {
  'use strict';

  const PM = globalThis.PM;
  if (!PM || !PM.text) return;
  if (globalThis.__pmContentLoaded) return;
  globalThis.__pmContentLoaded = true;

  const state = {
    settings: PM.mergeSettings({}),
    host: location.hostname || '',
    active: false,
    shadow: null,
    ui: {},
    lastWordSave: { key: '', ts: 0 },
    lastAnalyze: { text: '', ts: 0 },
    selectionTimer: 0,
    suppressUntil: 0,
    pointer: { x: 0, y: 0, ts: 0, target: null },
    card: null,
    pdfMode: false,
    pdfContext: null, // PDF 阅读器会注入自己的上下文提取器
    stats: { ok: 0, pending: 0, failed: 0 }
  };

  // ------------------------------------------------------------------
  // 启动
  // ------------------------------------------------------------------
  init();

  async function init() {
    try {
      state.settings = await PM.getSettings();
    } catch (_err) {
      state.settings = PM.mergeSettings({});
    }
    if (PM.isSiteDisabled(state.settings, state.host)) {
      return;
    }
    state.active = true;
    state.pdfMode = document.documentElement.hasAttribute('data-pm-pdf');
    markReady();
    buildUI();
    bindEvents();
    bindStorage();
    // PDF 阅读器里的高亮由 pdf-bridge.js 用覆盖层实现（textLayer 不能改结构）
    if (!state.pdfMode && (state.settings.highlightWords || state.settings.highlightPatterns)) {
      PM.highlighter.start();
    }
    // 预热 service worker，避免第一次双击时正在冷启动
    PM.send({ type: 'PING' }, 4000);
  }

  function markReady() {
    try {
      document.documentElement.setAttribute('data-pm-ready', PM.VERSION);
    } catch (_err) {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------
  // 取词
  // ------------------------------------------------------------------
  function readSelection() {
    let sel;
    try {
      sel = window.getSelection();
    } catch (_err) {
      return null;
    }
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    // 只处理属于本文档的选区（排除我们自己的 Shadow DOM 里的选中）
    const node = sel.anchorNode;
    if (node && node.getRootNode && node.getRootNode() !== document) return null;
    const text = sel.toString();
    if (!text) return null;
    let range;
    try {
      range = sel.getRangeAt(0).cloneRange();
    } catch (_err) {
      range = null;
    }
    return { text, range };
  }

  function isOurUI(event) {
    try {
      const path = event.composedPath ? event.composedPath() : [];
      return path.some((n) => n && n.id === 'pm-root');
    } catch (_err) {
      return false;
    }
  }

  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  }

  function contextFor(range, cleaned) {
    if (state.pdfContext) {
      try {
        const res = state.pdfContext(range, cleaned);
        if (res && res.sentence) return res;
      } catch (_err) {
        /* 落到通用逻辑 */
      }
    }
    return PM.text.contextFromRange(range, { maxLen: PM.LIMITS.maxSentenceLength });
  }

  // ------------------------------------------------------------------
  // 双击保存
  // ------------------------------------------------------------------
  function onPointerDown(event) {
    state.pointer = {
      x: event.clientX,
      y: event.clientY,
      ts: Date.now(),
      target: event.target
    };
  }

  function onDblClick(event) {
    if (!state.active || !state.settings.autoSaveWord) return;
    if (event.button !== 0) return;
    if (isOurUI(event)) return;
    if (isEditable(event.target)) return;

    const x = event.clientX;
    const y = event.clientY;

    // 第 1 层：同步读选区
    if (trySaveFromSelection(readSelection())) return;
    // 第 2 层：立即用坐标取词（页面禁用选择 / 清空选区时最有效）
    if (trySaveFromPoint(x, y)) return;
    // 第 3 层：等异步选区
    retrySelection([40, 120, 260], 0);
  }

  function retrySelection(delays, index) {
    if (index >= delays.length) return;
    setTimeout(() => {
      if (trySaveFromSelection(readSelection())) return;
      if (index + 1 < delays.length) retrySelection(delays, index + 1);
    }, delays[index]);
  }

  function trySaveFromSelection(sel) {
    if (!sel) return false;
    const cleaned = PM.text.cleanWord(sel.text);
    if (!cleaned || !PM.text.isWordAllowed(cleaned, state.settings)) return false;
    saveWord(cleaned, sel.range);
    return true;
  }

  function trySaveFromPoint(x, y) {
    const found = PM.text.wordAtPoint(x, y);
    if (!found) return false;
    const cleaned = PM.text.cleanWord(found.word);
    if (!cleaned || !PM.text.isWordAllowed(cleaned, state.settings)) return false;
    saveWord(cleaned, found.range);
    return true;
  }

  async function saveWord(cleaned, range) {
    const now = Date.now();
    if (state.lastWordSave.key === cleaned.key && now - state.lastWordSave.ts < 350) return;
    state.lastWordSave = { key: cleaned.key, ts: now };

    const ctx = range ? contextFor(range, cleaned) : { sentence: '' };
    const payload = {
      word: cleaned.word,
      key: cleaned.key,
      sentence: (ctx && ctx.sentence) || '',
      url: location.href,
      title: document.title || '',
      source: (ctx && ctx.source) || 'none',
      ts: now
    };

    const res = await PM.send({ type: 'WORD_SAVE', payload }, 6000);
    if (res && res.ok) {
      state.stats.ok += 1;
      if (res.duplicate) {
        toast('「' + payload.word + '」已在单词本中', 'ok', 1200);
      } else {
        const times = res.count > 1 ? ' · 第 ' + res.count + ' 次' : '';
        toast('已收录 ' + payload.word + times, 'ok', 1500);
      }
      return;
    }

    // service worker 挂了 / 消息丢了：直接落盘，等它醒来补写
    const parked = await PM.pendingWrite({ type: 'word', payload });
    if (parked) {
      state.stats.pending += 1;
      toast('已收录 ' + payload.word + '（暂存，稍后自动同步）', 'warn', 2200);
      console.warn('[PatternMark] WORD_SAVE 失败，已暂存到 pm:pending', res && res.error);
    } else {
      state.stats.failed += 1;
      toast('保存失败：' + ((res && res.error) || '未知错误'), 'err', 3000);
      console.error('[PatternMark] WORD_SAVE 失败且无法暂存', res);
    }
  }

  // ------------------------------------------------------------------
  // 选中句子 -> 翻译 + 句型
  // ------------------------------------------------------------------
  function onSelectionChange() {
    if (!state.active) return;
    clearTimeout(state.selectionTimer);
    state.selectionTimer = setTimeout(checkSelection, state.settings.selectionDelayMs || 350);
  }

  function checkSelection() {
    if (!state.active) return;
    const sel = readSelection();
    if (!sel) {
      hideMiniButton();
      return;
    }
    const text = PM.text.collapseSpace(sel.text);
    if (text.length > 1000 || !PM.text.isSentenceLike(text)) {
      hideMiniButton();
      return;
    }
    const rect = selectionRect(sel.range);
    if (!rect) return;

    if (state.settings.autoTranslateSelection) {
      analyzeSelection(text, rect);
    } else {
      showMiniButton(rect, () => analyzeSelection(text, rect));
    }
  }

  function selectionRect(range) {
    try {
      const rects = range.getClientRects();
      if (rects && rects.length) {
        const last = rects[rects.length - 1];
        return { left: last.left, top: last.top, right: last.right, bottom: last.bottom, width: last.width, height: last.height };
      }
      const r = range.getBoundingClientRect();
      if (r && (r.width || r.height)) return r;
    } catch (_err) {
      /* ignore */
    }
    return null;
  }

  async function analyzeSelection(text, rect) {
    const now = Date.now();
    // 用户刚按了 Ctrl/Cmd+C（说明他只想复制），这次不翻译、不花 token
    if (now < state.suppressUntil) return;
    if (state.lastAnalyze.text === text && now - state.lastAnalyze.ts < 1500) return;
    state.lastAnalyze = { text, ts: now };
    hideMiniButton();

    showCard({
      loading: true,
      sentence: text,
      rect,
      translation: '',
      pattern: null
    });

    let result = await PM.send(
      { type: 'ANALYZE', sentence: text, url: location.href, title: document.title || '' },
      20000
    );
    if (!result || !result.ok) {
      // 兜底：在本地跑规则 + 模拟译文，保证 UI 一定有内容
      try {
        const local = await PM.translate.analyze({
          sentence: text,
          settings: { provider: 'mock', targetLang: state.settings.targetLang }
        });
        result = {
          ok: true,
          degraded: true,
          translation: local.translation,
          pattern: local.pattern,
          provider: 'mock',
          error: (result && result.error) || 'message-failed'
        };
      } catch (_err) {
        result = { ok: false, error: 'analyze-failed' };
      }
    }
    updateCard({ loading: false, sentence: text, rect, result });
  }

  // ------------------------------------------------------------------
  // 消息 & 存储
  // ------------------------------------------------------------------
  function bindStorage() {
    if (!chrome || !chrome.storage || !chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[PM.KEYS.SETTINGS]) {
        state.settings = PM.mergeSettings(changes[PM.KEYS.SETTINGS].newValue);
        const disabled = PM.isSiteDisabled(state.settings, state.host);
        if (disabled !== !state.active) {
          location.reload();
          return;
        }
        const wantHighlight = state.settings.highlightWords || state.settings.highlightPatterns;
        if (PM.highlighter && !state.pdfMode) {
          if (wantHighlight) PM.highlighter.refresh(state.settings);
          else PM.highlighter.stop();
        }
      }
      // 单词/句型库变化 -> 重新高亮（新增的立刻出现，删除的立刻消失）
      if (changes[PM.KEYS.WORDS] || changes[PM.KEYS.PATTERNS]) {
        if (!state.pdfMode && PM.highlighter && (state.settings.highlightWords || state.settings.highlightPatterns)) {
          PM.highlighter.refresh();
        }
      }
    });
  }

  // ------------------------------------------------------------------
  // 事件绑定
  // ------------------------------------------------------------------
  function bindEvents() {
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('dblclick', onDblClick, true);
    document.addEventListener('selectionchange', onSelectionChange, true);
    document.addEventListener('mouseup', onSelectionChange, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onDocumentClick, true);
    window.addEventListener('scroll', hideMiniButton, { passive: true });
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      hideCard();
      hideMiniButton();
      return;
    }
    // Ctrl/Cmd+C：说明用户只是想复制，取消这次自动翻译（省钱、也不打扰复制）
    if ((event.ctrlKey || event.metaKey) && (event.key === 'c' || event.key === 'C')) {
      state.suppressUntil = Date.now() + 1200;
      clearTimeout(state.selectionTimer);
      hideMiniButton();
      return;
    }
    // Alt+S：手动翻译当前选区（自动翻译关闭时的入口）
    if (event.altKey && (event.key === 's' || event.key === 'S')) {
      const sel = readSelection();
      if (!sel) return;
      const text = PM.text.collapseSpace(sel.text);
      if (!PM.text.isSentenceLike(text)) return;
      const rect = selectionRect(sel.range) || { left: 24, top: 80, right: 24, bottom: 80, width: 0, height: 0 };
      state.suppressUntil = 0; // 手动触发一律放行
      analyzeSelection(text, rect);
    }
  }

  /** Alt + 点击高亮词：显示单词卡片（删除/朗读） */
  function onDocumentClick(event) {
    if (!event.altKey) return;
    const target = event.target;
    if (!target || !target.closest) return;
    const span = target.closest('.pm-hl-word');
    if (!span) return;
    event.preventDefault();
    event.stopPropagation();
    showWordCard(span.getAttribute('data-pm-key'), span);
  }

  // ------------------------------------------------------------------
  // UI（Shadow DOM，避免被页面 CSS 影响）
  // ------------------------------------------------------------------
  const CSS = `
    :host { all: initial; }
    .pm-toasts { position: fixed; right: 16px; bottom: 16px; display: flex; flex-direction: column;
      gap: 8px; align-items: flex-end; pointer-events: none; z-index: 2147483647; }
    .pm-toast { background: #111827; color: #f9fafb; font: 13px/1.5 -apple-system, "Segoe UI",
      "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; padding: 8px 12px; border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0,0,0,.28); max-width: 340px; opacity: 0; transform: translateY(6px);
      transition: opacity .18s ease, transform .18s ease; word-break: break-word; }
    .pm-toast.show { opacity: 1; transform: translateY(0); }
    .pm-toast.ok { background: #065f46; }
    .pm-toast.warn { background: #92400e; }
    .pm-toast.err { background: #991b1b; }
    .pm-card { position: fixed; width: 420px; max-width: calc(100vw - 20px); background: #fff;
      color: #111827; border-radius: 12px; overflow: hidden; pointer-events: auto;
      box-shadow: 0 16px 48px rgba(15,23,42,.24), 0 0 0 1px rgba(15,23,42,.08);
      font: 13px/1.6 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; }
    .pm-card-head { display: flex; align-items: center; gap: 8px; padding: 9px 12px;
      background: #0f172a; color: #f8fafc; }
    .pm-badge { font-size: 10px; font-weight: 700; letter-spacing: .08em;
      background: linear-gradient(135deg, #9bd3ef, #46a5d8); color: #fff;
      border-radius: 4px; padding: 2px 5px; }
    .pm-title { flex: 1; font-size: 12px; font-weight: 600; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; }
    .pm-icon-btn { border: 0; background: transparent; color: #cbd5e1; font-size: 16px;
      line-height: 1; cursor: pointer; padding: 2px 4px; border-radius: 4px; }
    .pm-icon-btn:hover { background: rgba(255,255,255,.14); color: #fff; }
    .pm-body { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 7px; }
    .pm-row { display: flex; flex-direction: column; gap: 2px; }
    .pm-label { font-size: 10px; font-weight: 700; letter-spacing: .06em; color: #94a3b8;
      text-transform: uppercase; }
    .pm-sentence { color: #334155; }
    .pm-translation { color: #0f172a; font-size: 14px; }
    .pm-translation.loading { color: #94a3b8; }
    .pm-template { width: 100%; box-sizing: border-box; border: 1px solid #cbd5e1; border-radius: 6px;
      padding: 6px 8px; font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #0f172a;
      background: #f8fafc; }
    .pm-template:focus { outline: 2px solid #f59e0b; outline-offset: 1px; background: #fff; }
    .pm-tip { color: #64748b; font-size: 12px; }
    .pm-tip-en { color: #94a3b8; font-size: 11.5px; margin-top: -2px; }
    .pm-src-tag { margin-left: 6px; font-size: 9px; font-weight: 600; letter-spacing: 0;
      color: #94a3b8; text-transform: none; }
    .pm-segline { line-height: 2; font-size: 14px; color: #0f172a; }
    .pm-seg { border-radius: 4px; padding: 1px 3px; font-weight: 600;
      color: var(--seg-fg, inherit); background: var(--seg-bg, transparent);
      box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .pm-seg[data-role="S"] { --seg-fg: #1d4ed8; --seg-bg: rgba(37, 99, 235, .13); }
    .pm-seg[data-role="V"] { --seg-fg: #b91c1c; --seg-bg: rgba(220, 38, 38, .12); }
    .pm-seg[data-role="O"] { --seg-fg: #15803d; --seg-bg: rgba(22, 163, 74, .13); }
    .pm-seg[data-role="C"] { --seg-fg: #6d28d9; --seg-bg: rgba(124, 58, 237, .13); }
    .pm-seg[data-role="Adj"] { --seg-fg: #c2410c; --seg-bg: rgba(234, 88, 12, .13); }
    .pm-seg[data-role="Adv"] { --seg-fg: #0f766e; --seg-bg: rgba(13, 148, 136, .13); }
    .pm-seg[data-role="Prep"] { --seg-fg: #475569; --seg-bg: rgba(100, 116, 139, .12); }
    .pm-seg[data-role="Conj"] { --seg-fg: #be185d; --seg-bg: rgba(219, 39, 119, .12); }
    .pm-legend { display: flex; flex-direction: column; gap: 3px; margin-top: 6px; }
    .pm-legend-item { display: flex; align-items: baseline; gap: 6px; font-size: 11.5px;
      color: #475569; }
    .pm-dot { width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; }
    .pm-legend-label { font-weight: 700; color: #0f172a; min-width: 66px; }
    .pm-legend-en { color: #94a3b8; font-size: 10.5px; }
    .pm-legend-words { color: #475569; }
    .pm-seg-hint { font-size: 11px; color: #94a3b8; line-height: 1.6; }
    .pm-actions { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
    .pm-btn { border: 0; border-radius: 6px; padding: 6px 10px; font-size: 12px; font-weight: 600;
      cursor: pointer; background: #e2e8f0; color: #0f172a; }
    .pm-btn:hover { background: #cbd5e1; }
    .pm-btn.primary { background: linear-gradient(135deg, #4fa9d9, #2c82b2); color: #fff; }
    .pm-btn.primary:hover { background: linear-gradient(135deg, #62b4e0, #3690c2); }
    .pm-btn:disabled { opacity: .55; cursor: default; }
    .pm-status { font-size: 11px; color: #16a34a; }
    .pm-mini { position: fixed; pointer-events: auto; display: flex; align-items: center; gap: 4px;
      background: #0f172a; color: #fff; border: 0; border-radius: 999px; padding: 5px 10px;
      font: 12px/1 -apple-system, "Segoe UI", system-ui, sans-serif; cursor: pointer;
      box-shadow: 0 6px 20px rgba(15,23,42,.35); }
    .pm-mini:hover { background: #1e293b; }
    .pm-word-card { position: fixed; width: 260px; max-width: calc(100vw - 20px); background: #fff;
      color: #111827; border-radius: 10px; padding: 10px 12px; pointer-events: auto;
      box-shadow: 0 12px 36px rgba(15,23,42,.22), 0 0 0 1px rgba(15,23,42,.08);
      font: 13px/1.55 -apple-system, "Segoe UI", "PingFang SC", system-ui, sans-serif; }
    .pm-word-head { display: flex; align-items: baseline; gap: 6px; margin-bottom: 4px; }
    .pm-word { font-size: 16px; font-weight: 700; }
    .pm-count { font-size: 11px; color: #64748b; }
    .pm-word-ctx { color: #475569; font-size: 12px; margin: 4px 0 8px; max-height: 72px;
      overflow: hidden; }
  `;

  function buildUI() {
    if (state.shadow) return;
    const host = document.createElement('div');
    host.id = 'pm-root';
    host.setAttribute('data-pm', 'ui');
    host.style.cssText =
      'position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;' +
      'overflow:visible!important;z-index:2147483647!important;pointer-events:none!important;';
    (document.body || document.documentElement).appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch (_err) {
      const style = document.createElement('style');
      style.textContent = CSS;
      shadow.appendChild(style);
    }
    const toasts = document.createElement('div');
    toasts.className = 'pm-toasts';
    shadow.appendChild(toasts);
    state.shadow = shadow;
    state.ui.toasts = toasts;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function toast(message, kind, duration) {
    if (!state.settings.showToast) return;
    if (!state.shadow) buildUI();
    const box = el('div', 'pm-toast ' + (kind || ''), message);
    state.ui.toasts.appendChild(box);
    requestAnimationFrame(() => box.classList.add('show'));
    setTimeout(() => {
      box.classList.remove('show');
      setTimeout(() => box.remove(), 250);
    }, duration || 1600);
  }

  // ---- 选中句子卡片 -------------------------------------------------
  function showCard(data) {
    hideCard();
    if (!state.shadow) buildUI();
    const card = el('div', 'pm-card');

    const head = el('div', 'pm-card-head');
    head.appendChild(el('span', 'pm-badge', 'PM'));
    head.appendChild(el('span', 'pm-title', data.loading ? '正在识别句型…' : '句型 · ' + (data.result && data.result.pattern ? data.result.pattern.name : '分析中')));
    const close = el('button', 'pm-icon-btn', '\u00d7');
    close.title = '关闭 (Esc)';
    close.addEventListener('click', hideCard);
    head.appendChild(close);

    const body = el('div', 'pm-body');

    const rowSentence = el('div', 'pm-row');
    rowSentence.appendChild(el('div', 'pm-label', '原文'));
    rowSentence.appendChild(el('div', 'pm-sentence', PM.text.truncate(data.sentence, 260)));
    body.appendChild(rowSentence);

    const rowTrans = el('div', 'pm-row');
    rowTrans.appendChild(el('div', 'pm-label', '译文'));
    const trans = el('div', 'pm-translation' + (data.loading ? ' loading' : ''), data.loading ? '翻译中…' : (data.translation || '—'));
    rowTrans.appendChild(trans);
    body.appendChild(rowTrans);

    // 句子成分标注：颜色区分 S/V/O/C/Adj/Adv/Prep/Conj
    const rowStruct = el('div', 'pm-row');
    const structLabel = el('div', 'pm-label', '句子成分');
    const structTag = el('span', 'pm-src-tag', '');
    structLabel.appendChild(structTag);
    rowStruct.appendChild(structLabel);
    const segLine = el('div', 'pm-segline', '');
    const legend = el('div', 'pm-legend', '');
    rowStruct.appendChild(segLine);
    rowStruct.appendChild(legend);
    if (data.loading) rowStruct.style.display = 'none';
    body.appendChild(rowStruct);

    const rowPattern = el('div', 'pm-row');
    rowPattern.appendChild(el('div', 'pm-label', '句型模板（可直接编辑）'));
    const input = el('input', 'pm-template');
    input.type = 'text';
    input.value = (data.pattern && data.pattern.template) || '';
    input.placeholder = '例如：It is + adj. + that-clause';
    rowPattern.appendChild(input);
    body.appendChild(rowPattern);

    const tip = el('div', 'pm-tip', (data.pattern && data.pattern.tip) || '');
    body.appendChild(tip);
    const tipEn = el('div', 'pm-tip pm-tip-en', (data.pattern && data.pattern.tipEn) || '');
    body.appendChild(tipEn);

    const actions = el('div', 'pm-actions');
    const saveBtn = el('button', 'pm-btn primary', '保存句型');
    saveBtn.disabled = !!data.loading;
    const copyBtn = el('button', 'pm-btn', '复制译文');
    copyBtn.disabled = !!data.loading;
    const status = el('span', 'pm-status', '');
    actions.appendChild(saveBtn);
    actions.appendChild(copyBtn);
    actions.appendChild(status);
    body.appendChild(actions);

    card.appendChild(head);
    card.appendChild(body);
    state.shadow.appendChild(card);

    const ctx = Object.assign({}, data, {
      card, input, saveBtn, copyBtn, status, trans, tip, head,
      rowStruct, segLine, legend, structTag, tipEn
    });
    state.card = ctx;

    saveBtn.addEventListener('click', () => savePatternFromCard());
    copyBtn.addEventListener('click', () => {
      const value = (state.card && state.card.result && state.card.result.translation) || '';
      if (value) {
        navigator.clipboard.writeText(value).then(
          () => { status.textContent = '已复制'; },
          () => { status.textContent = '复制失败'; }
        );
      }
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) savePatternFromCard();
    });

    positionPanel(card, data.rect);
  }

  function updateCard({ loading, sentence, rect, result }) {
    if (!state.card) {
      showCard({ loading, sentence, rect, result });
      return;
    }
    const card = state.card;
    card.loading = loading;
    card.result = result;
    card.sentence = sentence;
    card.rect = rect || card.rect;

    const pattern = result && result.pattern;
    card.head.querySelector('.pm-title').textContent = pattern ? '句型 · ' + pattern.name : '句型分析';
    card.trans.classList.remove('loading');
    card.trans.textContent = (result && result.translation) || '—';
    if (pattern) {
      card.input.value = pattern.template || '';
      card.tip.textContent = pattern.tip || '';
      card.tipEn.textContent = pattern.tipEn || '';
      if (!pattern.src) card.input.placeholder = '这条句型没有匹配规则，只会在库里保存';
    }
    card.saveBtn.disabled = false;
    card.copyBtn.disabled = false;
    if (result && result.cached) {
      card.status.textContent = '缓存结果 · 未消耗额度';
      card.status.style.color = '#64748b';
    } else if (result && result.degraded) {
      card.status.textContent = '离线兜底结果';
      card.status.style.color = '#b45309';
    } else {
      card.status.textContent = '';
      card.status.style.color = '#16a34a';
    }
    renderStructure(card, result);
    positionPanel(card.card, card.rect);
  }

  /**
   * 渲染「句子成分」：彩色标注 + 图例清单。
   * 数据来自 translate 的 segments（模型标注或离线基础标注）。
   */
  function renderStructure(card, result) {
    if (!card || !card.segLine) return;
    const segs = (result && result.segments) || [];
    const source = result && result.segmentsSource;
    card.rowStruct.style.display = '';
    card.segLine.textContent = '';
    card.legend.textContent = '';
    card.structTag.textContent = source === 'llm' ? '模型标注' : (segs.length ? '基础标注' : '');

    if (!segs.length) {
      card.segLine.appendChild(
        el('span', 'pm-seg-hint', '接入模型后，这里会按 S / V / O / C / Adj / Adv 给句子着色。')
      );
      return;
    }

    const frag = document.createDocumentFragment();
    for (const seg of segs) {
      const role = seg.role || 'Other';
      if (role === 'Other') {
        frag.appendChild(document.createTextNode(seg.text + ' '));
        continue;
      }
      const span = el('span', 'pm-seg', seg.text);
      span.dataset.role = role;
      span.title = ((PM.segments && PM.segments.ROLE_META[role]) || {}).label || role;
      frag.appendChild(span);
      frag.appendChild(document.createTextNode(' '));
    }
    card.segLine.appendChild(frag);

    const groups = new Map();
    for (const seg of segs) {
      if (!seg.role || seg.role === 'Other') continue;
      if (!groups.has(seg.role)) groups.set(seg.role, []);
      groups.get(seg.role).push(seg.text);
    }

    const metaAll = (PM.segments && PM.segments.ROLE_META) || {};
    const order = (PM.segments && PM.segments.ROLE_ORDER) || [];
    for (const role of order) {
      const words = groups.get(role);
      if (!words) continue;
      const meta = metaAll[role] || {};
      const row = el('div', 'pm-legend-item');
      const dot = el('span', 'pm-dot');
      dot.style.background = meta.color || '#94a3b8';
      row.appendChild(dot);
      row.appendChild(el('span', 'pm-legend-label', meta.label || role));
      if (meta.en) row.appendChild(el('span', 'pm-legend-en', meta.en));
      row.appendChild(el('span', 'pm-legend-words', Array.from(new Set(words)).join('、')));
      card.legend.appendChild(row);
    }

    if (!card.legend.childNodes.length) {
      card.legend.appendChild(el('div', 'pm-seg-hint', '这条句子没有识别出可标注的成分。'));
    }
  }

  async function savePatternFromCard() {
    const card = state.card;
    if (!card || card.loading) return;
    const template = (card.input.value || '').trim();
    if (!template) {
      card.status.textContent = '模板不能为空';
      card.status.style.color = '#b91c1c';
      return;
    }
    const pattern = card.result && card.result.pattern ? card.result.pattern : {};
    card.saveBtn.disabled = true;
    card.status.textContent = '保存中…';
    const res = await PM.send({
      type: 'PATTERN_SAVE',
      payload: {
        template,
        name: pattern.name || '',
        tip: pattern.tip || '',
        src: pattern.src || '',
        flags: pattern.flags || '',
        confidence: pattern.confidence,
        provider: (card.result && card.result.provider) || 'mock',
        sentence: card.sentence,
        translation: (card.result && card.result.translation) || '',
        url: location.href,
        title: document.title || ''
      }
    }, 8000);

    if (res && res.ok) {
      card.status.style.color = '#16a34a';
      card.status.textContent = res.deduped ? '已在句型库中（已追加例句）' : '已保存到句型库';
      card.saveBtn.textContent = '已保存';
      card.input.disabled = false;
      setTimeout(() => {
        if (state.card === card) {
          card.saveBtn.textContent = '保存句型';
          card.saveBtn.disabled = false;
        }
      }, 1400);
    } else {
      const parked = await PM.pendingWrite({
        type: 'pattern',
        payload: {
          template,
          name: pattern.name,
          tip: pattern.tip,
          src: pattern.src,
          flags: pattern.flags,
          confidence: pattern.confidence,
          provider: card.result && card.result.provider,
          sentence: card.sentence,
          translation: card.result && card.result.translation,
          url: location.href,
          title: document.title
        }
      });
      card.status.style.color = parked ? '#b45309' : '#b91c1c';
      card.status.textContent = parked ? '已暂存，稍后自动同步' : '保存失败：' + ((res && res.error) || '未知错误');
      card.saveBtn.disabled = false;
    }
  }

  function hideCard() {
    if (state.card && state.card.card) state.card.card.remove();
    state.card = null;
  }

  // ---- 小按钮（自动翻译关闭时） -------------------------------------
  function showMiniButton(rect, onClick) {
    hideMiniButton();
    if (!state.shadow) buildUI();
    const btn = el('button', 'pm-mini', '译 / 句型');
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      hideMiniButton();
      onClick();
    });
    state.shadow.appendChild(btn);
    state.ui.mini = btn;
    positionPanel(btn, rect);
  }

  function hideMiniButton() {
    if (state.ui.mini) {
      state.ui.mini.remove();
      state.ui.mini = null;
    }
  }

  // ---- 单词卡片（Alt + 点击高亮词） ---------------------------------
  async function showWordCard(key, anchorEl) {
    if (!key) return;
    let map = {};
    try {
      const data = await chrome.storage.local.get(PM.KEYS.WORDS);
      map = data[PM.KEYS.WORDS] || {};
    } catch (_err) {
      return;
    }
    const rec = map[key];
    if (!rec) return;
    if (state.ui.wordCard) state.ui.wordCard.remove();

    const card = el('div', 'pm-word-card');
    const head = el('div', 'pm-word-head');
    head.appendChild(el('span', 'pm-word', rec.word));
    head.appendChild(el('span', 'pm-count', '收录 ' + (rec.count || 1) + ' 次'));
    const close = el('button', 'pm-icon-btn', '\u00d7');
    close.style.marginLeft = 'auto';
    close.style.color = '#94a3b8';
    close.addEventListener('click', () => card.remove());
    head.appendChild(close);
    card.appendChild(head);

    const ctx = (rec.contexts && rec.contexts[0]) || null;
    if (ctx) card.appendChild(el('div', 'pm-word-ctx', PM.text.truncate(ctx.sentence, 180)));

    const actions = el('div', 'pm-actions');
    const speak = el('button', 'pm-btn', '朗读');
    speak.addEventListener('click', () => {
      try {
        const u = new SpeechSynthesisUtterance(rec.word);
        u.lang = 'en-US';
        speechSynthesis.speak(u);
      } catch (_err) {
        /* ignore */
      }
    });
    const del = el('button', 'pm-btn', '从单词本删除');
    del.addEventListener('click', async () => {
      del.disabled = true;
      const res = await PM.send({ type: 'WORD_DELETE', key });
      if (res && res.ok) {
        card.remove();
        toast('已删除 ' + rec.word, 'ok', 1200);
        if (PM.highlighter) PM.highlighter.refresh();
      } else {
        del.disabled = false;
      }
    });
    actions.appendChild(speak);
    actions.appendChild(del);
    card.appendChild(actions);

    state.shadow.appendChild(card);
    state.ui.wordCard = card;
    const rect = anchorEl.getBoundingClientRect();
    positionPanel(card, rect);
  }

  // ---- 定位（视口内夹取） -------------------------------------------
  function positionPanel(panel, rect) {
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = panel.offsetWidth || 372;
    const height = panel.offsetHeight || 180;
    let left;
    let top;
    if (rect && (rect.left || rect.top)) {
      left = rect.left;
      top = rect.bottom + margin;
      if (top + height > vh - margin) top = Math.max(margin, rect.top - height - margin);
    } else {
      left = vw - width - 16;
      top = vh - height - 16;
    }
    left = Math.max(margin, Math.min(left, vw - width - margin));
    top = Math.max(margin, Math.min(top, vh - height - margin));
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }

  // 暴露给 PDF 阅读器 / 调试
  PM.content = {
    state,
    saveWord,
    analyzeSelection,
    toast,
    setPdfContext(fn) {
      state.pdfContext = fn;
    }
  };
})();
