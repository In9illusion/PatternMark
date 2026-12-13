/**
 * PatternMark · popup
 * 只做展示与设置；所有写入都通过 service worker，保证串行、不丢数据。
 */
(function () {
  'use strict';

  const PM = globalThis.PM;
  const $ = (id) => document.getElementById(id);
  const NATIVE_PDF_PREFIX = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai';

  const state = {
    tab: 'words',
    words: [],
    patterns: [],
    settings: PM.mergeSettings({}),
    diag: [],
    tabInfo: null,
    filter: '',
    host: ''
  };

  boot();

  async function boot() {
    renderProviderOptions();
    bindStaticEvents();
    await loadAll();
    renderAll();
  }

  async function loadAll() {
    const [wordsRes, patternsRes, settingsRes, statsRes, meaningRes] = await Promise.all([
      PM.send({ type: 'WORDS_LIST' }),
      PM.send({ type: 'PATTERNS_LIST' }),
      PM.send({ type: 'SETTINGS_GET' }),
      PM.send({ type: 'STATS' }),
      PM.send({ type: 'MEANINGS_STATUS' })
    ]);
    state.words = (wordsRes && wordsRes.words) || [];
    state.patterns = (patternsRes && patternsRes.patterns) || [];
    state.settings = (settingsRes && settingsRes.settings) || PM.mergeSettings({});
    state.diag = (statsRes && statsRes.diag) || [];
    state.meaningStatus = meaningRes && meaningRes.ok ? meaningRes : { total: state.words.length, missing: 0 };

    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      state.tabInfo = (tabs && tabs[0]) || null;
    } catch (_err) {
      state.tabInfo = null;
    }
    try {
      state.host = state.tabInfo && state.tabInfo.url ? new URL(state.tabInfo.url).hostname : '';
    } catch (_err) {
      state.host = '';
    }
  }

  function renderAll() {
    $('stats').textContent = state.words.length + ' 个单词 · ' + state.patterns.length + ' 条句型';
    renderBanner();
    renderWords();
    renderPatterns();
    renderSettings();
  }

  // ------------------------------------------------------------------
  // banner：识别 Chrome 内置 PDF 查看器
  // ------------------------------------------------------------------
  function renderBanner() {
    const banner = $('banner');
    const url = (state.tabInfo && state.tabInfo.url) || '';
    if (!url.startsWith(NATIVE_PDF_PREFIX)) {
      banner.classList.add('hidden');
      banner.textContent = '';
      return;
    }
    banner.classList.remove('hidden');
    banner.textContent = '';
    const title = document.createElement('b');
    title.textContent = '当前是 Chrome 内置 PDF 查看器';
    banner.appendChild(title);
    banner.appendChild(
      document.createTextNode(
        'Chrome 禁止扩展向 chrome-extension:// 页面注入脚本，所以报「Invalid scheme」是正常的。两个办法：① 选中 PDF 文字 → Ctrl+C → 点右上角「剪贴板」；② 打开下方开关，让 .pdf 链接改由内置 PDF.js 阅读器打开，双击选中都好用。'
      )
    );

    let file = '';
    try {
      file = new URL(url).searchParams.get('file') || '';
    } catch (_err) {
      file = '';
    }
    if (file) {
      const row = document.createElement('div');
      row.className = 'row-btns';
      const open = document.createElement('button');
      open.className = 'ghost';
      open.textContent = '用 PatternMark 阅读器打开';
      open.addEventListener('click', async () => {
        const res = await PM.send({ type: 'OPEN_PDF_VIEWER', url: file });
        if (res && res.ok) window.close();
      });
      row.appendChild(open);
      banner.appendChild(row);
    }
  }

  // ------------------------------------------------------------------
  // 单词本
  // ------------------------------------------------------------------
  function renderWords() {
    const list = $('word-list');
    list.textContent = '';
    const filter = state.filter.trim().toLowerCase();
    const items = state.words.filter((rec) => {
      if (!filter) return true;
      const hay = [rec.word, rec.lastTitle, ...(rec.contexts || []).map((c) => c.sentence + ' ' + c.title)]
        .join(' ')
        .toLowerCase();
      return hay.includes(filter);
    });

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = state.words.length
        ? '没有匹配的单词'
        : '还没有单词。\n在网页上双击英文单词即可自动收录。';
      empty.style.whiteSpace = 'pre-line';
      list.appendChild(empty);
      return;
    }

    for (const rec of items) {
      const item = document.createElement('div');
      item.className = 'item';

      const top = document.createElement('div');
      top.className = 'item-top';
      const word = document.createElement('span');
      word.className = 'item-word';
      word.textContent = rec.word;
      const count = document.createElement('span');
      count.className = 'item-count';
      count.textContent = '×' + (rec.count || 1);
      const actions = document.createElement('span');
      actions.className = 'item-actions';
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        del.disabled = true;
        const res = await PM.send({ type: 'WORD_DELETE', key: rec.key });
        if (res && res.ok) {
          state.words = state.words.filter((w) => w.key !== rec.key);
          renderWords();
          $('stats').textContent = state.words.length + ' 个单词 · ' + state.patterns.length + ' 条句型';
          setStatus('已删除 ' + rec.word);
        } else {
          del.disabled = false;
          setStatus('删除失败', true);
        }
      });
      actions.appendChild(del);
      top.appendChild(word);
      top.appendChild(count);
      top.appendChild(actions);
      item.appendChild(top);

      const ctx = (rec.contexts && rec.contexts[0]) || null;
      if (rec.meaning && (rec.meaning.zh || rec.meaning.en)) {
        const meaning = document.createElement('div');
        meaning.className = 'item-meaning';
        meaning.textContent = [rec.meaning.zh, rec.meaning.en].filter(Boolean).join(' · ');
        item.appendChild(meaning);
      }
      if (ctx && ctx.sentence) {
        const sentence = document.createElement('div');
        sentence.className = 'item-sentence';
        sentence.textContent = ctx.sentence;
        sentence.title = '点击打开来源页面';
        sentence.addEventListener('click', () => openUrl(ctx.url));
        item.appendChild(sentence);
      }

      const meta = document.createElement('div');
      meta.className = 'item-meta';
      const source = (ctx && ctx.title) || rec.lastTitle || '';
      const host = hostOf((ctx && ctx.url) || rec.lastUrl || '');
      meta.textContent = [host, source].filter(Boolean).join(' · ') || '本地记录';
      item.appendChild(meta);

      list.appendChild(item);
    }
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch (_err) {
      return '';
    }
  }

  function openUrl(url) {
    if (!url) return;
    chrome.tabs.create({ url }).catch(() => undefined);
  }

  // ------------------------------------------------------------------
  // 句型库
  // ------------------------------------------------------------------
  function renderPatterns() {
    const list = $('pattern-list');
    list.textContent = '';
    if (!state.patterns.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '还没有句型。\n在网页上选中一句英文，等卡片弹出后点「保存句型」。';
      empty.style.whiteSpace = 'pre-line';
      list.appendChild(empty);
      return;
    }
    for (const rec of state.patterns) {
      const item = document.createElement('div');
      item.className = 'item';

      const top = document.createElement('div');
      top.className = 'item-top';
      const name = document.createElement('span');
      name.className = 'item-word';
      name.style.fontSize = '13px';
      name.textContent = rec.name || '自定义句型';
      const actions = document.createElement('span');
      actions.className = 'item-actions';
      const edit = document.createElement('button');
      edit.className = 'edit';
      edit.textContent = '编辑';
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '删除';
      actions.appendChild(edit);
      actions.appendChild(del);
      top.appendChild(name);
      top.appendChild(actions);
      item.appendChild(top);

      const template = document.createElement('div');
      template.className = 'item-template';
      template.textContent = rec.template;
      item.appendChild(template);

      const example = (rec.examples && rec.examples[0]) || null;
      if (example && example.sentence) {
        const sentence = document.createElement('div');
        sentence.className = 'item-sentence';
        sentence.textContent = example.sentence;
        sentence.addEventListener('click', () => openUrl(example.url));
        item.appendChild(sentence);
      }
      if (example && example.translation) {
        const trans = document.createElement('div');
        trans.className = 'item-trans';
        trans.textContent = example.translation;
        item.appendChild(trans);
      }
      if (rec.tip) {
        const tip = document.createElement('div');
        tip.className = 'item-tip';
        tip.textContent = rec.tip;
        item.appendChild(tip);
      }

      edit.addEventListener('click', () => startEditPattern(item, template, rec));
      del.addEventListener('click', async () => {
        del.disabled = true;
        const res = await PM.send({ type: 'PATTERN_DELETE', id: rec.id });
        if (res && res.ok) {
          state.patterns = state.patterns.filter((p) => p.id !== rec.id);
          renderPatterns();
          setStatus('已删除句型');
        } else {
          del.disabled = false;
          setStatus('删除失败', true);
        }
      });

      list.appendChild(item);
    }
  }

  function startEditPattern(item, templateEl, rec) {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = rec.template;
    input.className = 'item-template';
    input.style.width = '100%';
    input.style.border = '1px solid #cbd5e1';
    templateEl.replaceWith(input);
    input.focus();
    input.select();

    const row = document.createElement('div');
    row.className = 'row-btns';
    row.style.marginTop = '5px';
    const save = document.createElement('button');
    save.className = 'primary';
    save.textContent = '保存';
    const cancel = document.createElement('button');
    cancel.className = 'ghost';
    cancel.textContent = '取消';
    row.appendChild(save);
    row.appendChild(cancel);
    item.appendChild(row);

    cancel.addEventListener('click', () => renderPatterns());
    save.addEventListener('click', async () => {
      const value = input.value.trim();
      if (!value) return;
      const res = await PM.send({ type: 'PATTERN_UPDATE', id: rec.id, patch: { template: value } });
      if (res && res.ok) {
        rec.template = value;
        renderPatterns();
        setStatus('模板已更新');
      } else {
        setStatus('更新失败', true);
      }
    });
  }

  // ------------------------------------------------------------------
  // 设置
  // ------------------------------------------------------------------
  function renderProviderOptions() {
    const select = $('s-provider');
    select.textContent = '';
    Object.entries(PM.PROVIDERS).forEach(([key, cfg]) => {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = cfg.label;
      select.appendChild(opt);
    });
  }

  function renderSettings() {
    const s = state.settings;
    $('s-enabled').checked = !!s.enabled;
    $('s-autosave').checked = !!s.autoSaveWord;
    $('s-toast').checked = !!s.showToast;
    $('s-hlwords').checked = !!s.highlightWords;
    $('s-hlpatterns').checked = !!s.highlightPatterns;
    $('s-autotranslate').checked = !!s.autoTranslateSelection;
    $('s-pdf').checked = !!s.pdfTakeover;
    $('s-ctx').checked = !!s.contextMenu;

    $('s-provider').value = s.provider || 'mock';
    $('s-base').value = s.apiBaseUrl || '';
    $('s-model').value = s.apiModel || '';
    $('s-key').value = s.apiKey || '';
    updateModelPlaceholders();

    $('s-host').textContent = state.host || '（当前标签页不可用）';    $('s-toggle-site').textContent = state.settings.disabledSites.includes(state.host) ? '恢复本站' : '暂停本站';
    $('s-toggle-site').disabled = !state.host;

    const sites = $('s-sites');
    sites.textContent = '';
    (s.disabledSites || []).forEach((host) => {
      const chip = document.createElement('span');
      chip.className = 'site-chip';
      chip.appendChild(document.createTextNode(host));
      const remove = document.createElement('button');
      remove.textContent = '×';
      remove.title = '恢复';
      remove.addEventListener('click', () => toggleSite(host));
      chip.appendChild(remove);
      sites.appendChild(chip);
    });

    renderDiag();
    renderMeaningStatus();
  }

  function renderMeaningStatus() {
    const status = state.meaningStatus || { total: 0, missing: 0 };
    const hint = $('meaning-hint');
    const btn = $('s-backfill');
    if (!status.total) {
      hint.textContent = '还没有单词。';
      btn.disabled = true;
      return;
    }
    if (!status.missing) {
      hint.textContent = '全部 ' + status.total + ' 个单词都有释义了。';
      btn.disabled = true;
      return;
    }
    const mock = (state.settings.provider || 'mock') === 'mock';
    hint.textContent =
      status.missing + ' / ' + status.total + ' 个单词缺释义' + (mock ? '（先在下方配置模型）' : '');
    btn.disabled = mock;
  }

  function updateModelPlaceholders() {
    const provider = $('s-provider').value;
    const cfg = PM.PROVIDERS[provider] || {};
    $('s-base').placeholder = cfg.baseUrl ? '默认：' + cfg.baseUrl : 'API Base URL（OpenAI 兼容）';
    $('s-model').placeholder = cfg.model ? '默认：' + cfg.model : '模型名';
  }

  function renderDiag() {
    const box = $('s-diag');
    box.textContent = '';
    const entries = state.diag.slice(0, 12);
    if (!entries.length) {
      const div = document.createElement('div');
      div.textContent = '暂无记录';
      box.appendChild(div);
      return;
    }
    entries.forEach((entry) => {
      const div = document.createElement('div');
      const time = new Date(entry.ts || Date.now()).toLocaleTimeString('zh-CN', { hour12: false });
      const detail = entry.error || entry.word || entry.count || entry.type || entry.kind || '';
      div.textContent = time + ' · ' + entry.kind + ' · ' + detail;
      box.appendChild(div);
    });
  }

  async function saveSettings(patch) {
    const res = await PM.send({ type: 'SETTINGS_SET', patch });
    if (res && res.ok) {
      state.settings = res.settings;
      setStatus('设置已保存');
      return res.settings;
    }
    setStatus('设置保存失败：' + ((res && res.error) || '未知错误'), true);
    return null;
  }

  async function toggleSite(host) {
    if (!host) return;
    const disabled = new Set(state.settings.disabledSites || []);
    if (disabled.has(host)) disabled.delete(host);
    else disabled.add(host);
    const next = await saveSettings({ disabledSites: Array.from(disabled) });
    if (next) renderSettings();
  }

  // ------------------------------------------------------------------
  // 事件
  // ------------------------------------------------------------------
  function bindStaticEvents() {
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        state.tab = tab.dataset.tab;
        ['words', 'patterns', 'settings'].forEach((name) => {
          $('pane-' + name).classList.toggle('hidden', name !== state.tab);
        });
      });
    });

    $('search').addEventListener('input', (event) => {
      state.filter = event.target.value;
      renderWords();
    });

    const toggles = [
      ['s-enabled', 'enabled'],
      ['s-autosave', 'autoSaveWord'],
      ['s-toast', 'showToast'],
      ['s-hlwords', 'highlightWords'],
      ['s-hlpatterns', 'highlightPatterns'],
      ['s-autotranslate', 'autoTranslateSelection'],
      ['s-pdf', 'pdfTakeover'],
      ['s-ctx', 'contextMenu']
    ];
    toggles.forEach(([id, key]) => {
      $(id).addEventListener('change', (event) => {
        saveSettings({ [key]: event.target.checked });
      });
    });

    $('s-provider').addEventListener('change', () => {
      updateModelPlaceholders();
      saveSettings({ provider: $('s-provider').value });
    });

    $('s-save-model').addEventListener('click', async () => {
      await saveSettings({
        apiBaseUrl: $('s-base').value.trim(),
        apiModel: $('s-model').value.trim(),
        apiKey: $('s-key').value.trim(),
        provider: $('s-provider').value
      });
    });

    $('s-toggle-site').addEventListener('click', () => toggleSite(state.host));

    $('s-backfill').addEventListener('click', backfillMeanings);

    $('s-flush').addEventListener('click', async () => {
      const res = await PM.send({ type: 'PENDING_FLUSH' });
      if (res && res.ok) setStatus('已同步 ' + (res.drained || 0) + ' 条暂存数据');
      else setStatus('同步失败', true);
      await loadAll();
      renderAll();
    });

    $('s-reset').addEventListener('click', async () => {
      if (!confirm('确定清空全部本地单词与句型？此操作不可恢复，建议先导出备份。')) return;
      const res = await PM.send({ type: 'CLEAR_ALL' });
      if (res && res.ok) {
        state.words = [];
        state.patterns = [];
        await loadAll();
        renderAll();
        setStatus('已清空');
      } else {
        setStatus('清空失败', true);
      }
    });

    $('btn-pdf').addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/ui/export.html') }).catch(() => undefined);
    });

    $('btn-export').addEventListener('click', async () => {
      const res = await PM.send({ type: 'EXPORT_ALL' });
      if (!res || !res.ok || !res.data) {
        setStatus('导出失败', true);
        return;
      }
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'patternmark-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setStatus('已导出');
    });

    $('file-import').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const res = await PM.send({ type: 'IMPORT_ALL', data, mode: 'merge' });
        if (res && res.ok) {
          await loadAll();
          renderAll();
          setStatus('已导入：' + res.words + ' 个单词 / ' + res.patterns + ' 条句型');
        } else {
          setStatus('导入失败：' + ((res && res.error) || '格式错误'), true);
        }
      } catch (err) {
        setStatus('导入失败：' + String(err.message || err), true);
      }
    });

    $('btn-clip').addEventListener('click', saveFromClipboard);
  }

  async function saveFromClipboard() {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch (_err) {
      setStatus('读取剪贴板失败：请先点亮扩展窗口再点一次', true);
      return;
    }
    text = (text || '').trim();
    if (!text) {
      setStatus('剪贴板是空的', true);
      return;
    }
    const res = await PM.send({
      type: 'SAVE_FROM_CLIPBOARD',
      text,
      url: (state.tabInfo && state.tabInfo.url) || '',
      title: (state.tabInfo && state.tabInfo.title) || ''
    });
    if (res && res.ok) {
      await loadAll();
      renderAll();
      setStatus(res.kind === 'word' ? '已收录 ' + (res.word || text) : '已保存句型');
    } else {
      setStatus('保存失败：' + ((res && res.error) || '未知错误'), true);
    }
  }

  async function backfillMeanings() {
    const btn = $('s-backfill');
    btn.disabled = true;
    let updatedTotal = 0;
    try {
      for (let round = 0; round < 30; round += 1) {
        const res = await PM.send({ type: 'MEANINGS_BACKFILL', batch: 20 }, 120000);
        if (!res || !res.ok) {
          setStatus(
            res && res.error === 'mock-provider'
              ? '先在设置里配置模型'
              : '补全失败：' + ((res && res.error) || '未知错误'),
            true
          );
          break;
        }
        updatedTotal += res.updated || 0;
        setStatus('已补 ' + updatedTotal + ' 个，剩 ' + res.remaining + ' 个');
        if (!res.remaining) break;
        if (!res.updated) {
          setStatus('这批没有返回结果，稍后再试', true);
          break;
        }
      }
      await loadAll();
      renderAll();
      setStatus(updatedTotal ? '释义补全完成：' + updatedTotal + ' 个' : '没有需要补的单词');
    } finally {
      renderMeaningStatus();
    }
  }

  function setStatus(message, isError) {
    const el = $('status');
    el.textContent = message || '';
    el.classList.toggle('err', !!isError);
    clearTimeout(setStatus._timer);
    setStatus._timer = setTimeout(() => {
      el.textContent = '';
    }, 4000);
  }
})();
