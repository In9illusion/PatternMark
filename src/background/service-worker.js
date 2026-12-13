/**
 * PatternMark · service worker（MV3，经典 worker，用 importScripts 复用 lib）
 *
 * 职责：
 *   - 唯一的写入通道：所有 chrome.storage.local 的「读-改-写」在这里串行执行；
 *   - 兜底队列补写：处理 content script 在消息失败时写入的 pm:pending:*；
 *   - 句子分析（模拟 / DeepSeek / OpenAI / Ollama）；
 *   - 右键菜单（Chrome 内置 PDF 查看器里唯一还能用的入口）；
 *   - .pdf 链接接管到内置 PDF.js 阅读器；
 *   - 角标数量、安装初始化、诊断日志。
 */
importScripts(
  '../lib/constants.js',
  '../lib/text.js',
  '../lib/patterns.js',
  '../lib/segments.js',
  '../lib/meanings.js',
  '../lib/translate.js',
  '../lib/store.js'
);

const PM = self.PM;
const store = PM.createStore(chrome);

const PDF_VIEWER_PATH = 'src/pdf/pdf-viewer.html';
const PDF_NATIVE_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

// ----------------------------------------------------------------------
// 通用：并行初始化时复用同一个 promise，避免重复建菜单/重复刷角标
// ----------------------------------------------------------------------
let settingsCache = null;
async function getSettings() {
  if (!settingsCache) settingsCache = store.getSettings();
  return settingsCache;
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[PM.KEYS.SETTINGS]) settingsCache = null;
});

async function updateBadge() {
  try {
    const total = await store.countWords();
    await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
    await chrome.action.setBadgeTextColor?.({ color: '#111827' });
    await chrome.action.setBadgeText({ text: total ? String(total > 999 ? '999+' : total) : '' });
  } catch (_err) {
    /* ignore */
  }
}

// ----------------------------------------------------------------------
// 消息路由
// ----------------------------------------------------------------------
const handlers = {
  async PING() {
    await ensureInstalled();
    return { ok: true, version: PM.VERSION };
  },

  async WORD_SAVE(msg, sender) {
    const payload = Object.assign({}, msg.payload);
    if (!payload.url && sender && sender.tab) payload.url = sender.tab.url || '';
    if (!payload.title && sender && sender.tab) payload.title = sender.tab.title || '';
    const res = await store.saveWord(payload);
    if (res.ok) {
      await updateBadge();
      if (res.isNew) {
        store.diag({ kind: 'word-new', word: res.word, url: payload.url });
      }
      // 后台补一条中英释义（不阻塞保存，失败就算了；mock 模式不联网）
      if (!res.duplicate) {
        enrichWord(res.key, res.word, payload.sentence).catch(() => undefined);
      }
    } else {
      store.diag({ kind: 'word-fail', error: res.error, word: payload.word });
    }
    return res;
  },

  async WORD_DELETE(msg) {
    const res = await store.deleteWord(msg.key);
    await updateBadge();
    return res;
  },

  async WORDS_LIST() {
    return { ok: true, words: await store.listWords() };
  },

  async PATTERN_SAVE(msg, sender) {
    const payload = Object.assign({}, msg.payload);
    if (!payload.url && sender && sender.tab) payload.url = sender.tab.url || '';
    if (!payload.title && sender && sender.tab) payload.title = sender.tab.title || '';
    const res = await store.savePattern(payload);
    if (!res.ok) store.diag({ kind: 'pattern-fail', error: res.error });
    return res;
  },

  async PATTERN_UPDATE(msg) {
    return store.updatePattern(msg.id, msg.patch || {});
  },

  async PATTERN_DELETE(msg) {
    return store.deletePattern(msg.id);
  },

  async PATTERNS_LIST() {
    return { ok: true, patterns: await store.listPatterns() };
  },

  async ANALYZE(msg) {
    const settings = await getSettings();
    const provider = settings.provider || 'mock';
    const sentence = String(msg.sentence || '');
    // 只有真正调用模型时才需要缓存（mock 是本地计算，不花钱）
    const cacheKey =
      provider === 'mock'
        ? null
        : store._hashId([provider, settings.apiModel, settings.targetLang, sentence].join('|'));

    if (cacheKey) {
      const hit = await store.getCached(cacheKey);
      if (hit) return Object.assign({ ok: true, cached: true }, hit);
    }

    const result = await PM.translate.analyze({
      sentence,
      settings,
      url: msg.url,
      title: msg.title
    });

    if (cacheKey && !result.degraded) {
      await store.putCached(cacheKey, result);
    }
    return Object.assign({ ok: true }, result);
  },

  async CLEAR_CACHE() {
    await store.clearCache();
    return { ok: true };
  },

  /** 批量补释义：一次调用处理一批，popup 循环调用直到 remaining === 0 */
  async MEANINGS_BACKFILL(msg) {
    const settings = await getSettings();
    if (!settings || settings.provider === 'mock') {
      return { ok: false, error: 'mock-provider' };
    }
    const batch = Math.min(Math.max(Number(msg && msg.batch) || 20, 1), 30);
    const all = await store.listWords();
    const todo = PM.meanings.missing(all, batch);
    if (!todo.length) return { ok: true, updated: 0, remaining: 0 };

    const raw = await PM.translate.translateWords({ words: todo, settings });
    const normalized = PM.meanings.normalizeBatch(raw, todo);
    let updated = 0;
    for (const item of normalized) {
      const res = await store.updateWordMeaning(item.key, { zh: item.zh, en: item.en });
      if (!res.ok) continue;
      updated += 1;
      await store.putCached(
        store._hashId(['word', settings.provider, settings.apiModel, item.key].join('|')),
        { zh: item.zh, en: item.en }
      );
    }
    const remaining = PM.meanings.missing(await store.listWords(), 99999).length;
    return { ok: true, updated, remaining, requested: todo.length };
  },

  async MEANINGS_STATUS() {
    const all = await store.listWords();
    const missing = PM.meanings.missing(all, 99999).length;
    return { ok: true, total: all.length, missing };
  },

  async SETTINGS_GET() {
    return { ok: true, settings: await getSettings() };
  },

  async SETTINGS_SET(msg) {
    const next = await store.setSettings(msg.patch || {});
    settingsCache = next;
    if (msg.patch && Object.prototype.hasOwnProperty.call(msg.patch, 'contextMenu')) {
      await setupContextMenus();
    }
    return { ok: true, settings: next };
  },

  async STATS() {
    const [words, patterns, settings, diag] = await Promise.all([
      store.listWords(),
      store.listPatterns(),
      getSettings(),
      store.listDiag()
    ]);
    return {
      ok: true,
      wordCount: words.length,
      patternCount: patterns.length,
      settings,
      diag,
      pending: await countPending()
    };
  },

  async EXPORT_ALL() {
    return { ok: true, data: await store.exportAll() };
  },

  async IMPORT_ALL(msg) {
    try {
      const res = await store.importAll(msg.data, msg.mode || 'merge');
      await updateBadge();
      return res;
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  },

  async PENDING_FLUSH() {
    return flushPending();
  },

  async DIAG_GET() {
    return { ok: true, diag: await store.listDiag() };
  },

  async CLEAR_ALL() {
    const res = await store.clearAll();
    await updateBadge();
    return res;
  },

  /** 弹出页：把剪贴板里的内容按「单词 / 句子」自动分流保存 */
  async SAVE_FROM_CLIPBOARD(msg) {
    const text = PM.text.collapseSpace(msg.text || '');
    if (!text) return { ok: false, error: 'empty' };
    const settings = await getSettings();
    const cleaned = PM.text.cleanWord(text);
    if (cleaned && !/\s/.test(text)) {
      const res = await store.saveWord({
        word: cleaned.word,
        sentence: msg.sentence || '',
        url: msg.url || '',
        title: msg.title || '',
        source: 'clipboard'
      });
      await updateBadge();
      return Object.assign({ kind: 'word' }, res);
    }
    const analysis = await PM.translate.analyze({ sentence: text, settings, url: msg.url, title: msg.title });
    const saved = await store.savePattern({
      template: analysis.pattern.template,
      name: analysis.pattern.name,
      tip: analysis.pattern.tip,
      src: analysis.pattern.src,
      flags: analysis.pattern.flags,
      confidence: analysis.pattern.confidence,
      provider: analysis.provider,
      sentence: text,
      translation: analysis.translation,
      url: msg.url || '',
      title: msg.title || ''
    });
    return Object.assign({ kind: 'pattern', translation: analysis.translation, pattern: analysis.pattern }, saved);
  },

  async OPEN_PDF_VIEWER(msg) {
    const url = msg.url;
    if (!url) return { ok: false, error: 'no-url' };
    await chrome.tabs.create({ url: viewerUrlFor(url) });
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return undefined;
  const handler = handlers[msg.type];
  if (!handler) return undefined;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then((res) => sendResponse(res))
    .catch((err) => {
      const message = String((err && err.message) || err);
      store.diag({ kind: 'handler-error', type: msg.type, error: message });
      sendResponse({ ok: false, error: message });
    });
  return true; // 异步响应，保持通道
});

// ----------------------------------------------------------------------
// 兜底队列
// ----------------------------------------------------------------------
async function countPending() {
  try {
    // getKeys 只拿键名，避免把整份单词本读进内存
    if (typeof chrome.storage.local.getKeys === 'function') {
      const keys = await chrome.storage.local.getKeys();
      return keys.filter((k) => k.startsWith(PM.KEYS.PENDING_PREFIX)).length;
    }
    const all = await chrome.storage.local.get(null);
    return Object.keys(all).filter((k) => k.startsWith(PM.KEYS.PENDING_PREFIX)).length;
  } catch (_err) {
    return 0;
  }
}

/**
 * 后台补一条中英释义（只对配置了模型的用户生效）。
 * 用缓存避免重复请求；失败静默，不影响存词。
 */
async function enrichWord(key, word, sentence) {
  try {
    const settings = await getSettings();
    if (!settings || settings.provider === 'mock') return;
    const rec = await store.getWord(key);
    if (!rec || (rec.meaning && (rec.meaning.zh || rec.meaning.en))) return;

    const cacheKey = store._hashId(['word', settings.provider, settings.apiModel, key].join('|'));
    const cached = await store.getCached(cacheKey);
    if (cached) {
      await store.updateWordMeaning(key, cached);
      return;
    }
    const meaning = await PM.translate.translateWord({ word, sentence, settings });
    if (!meaning || (!meaning.zh && !meaning.en)) return;
    await store.updateWordMeaning(key, meaning);
    await store.putCached(cacheKey, meaning);
  } catch (_err) {
    /* 静默失败：下次保存/导出时再补 */
  }
}

async function flushPending() {  try {
    const res = await store.drainPending({
      word: async (payload) => {
        await store.saveWord(payload);
      },
      pattern: async (payload) => {
        await store.savePattern(payload);
      }
    });
    if (res.drained) {
      await updateBadge();
      store.diag({ kind: 'pending-flushed', count: res.drained });
    }
    return res;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// ----------------------------------------------------------------------
// 右键菜单（Chrome 内置 PDF 查看器里唯一可靠的入口）
// ----------------------------------------------------------------------
async function setupContextMenus() {
  const settings = await getSettings();
  await chrome.contextMenus.removeAll();
  if (!settings.contextMenu) return;

  chrome.contextMenus.create({
    id: 'pm-save-word',
    title: '把「%s」加入 PatternMark 单词本',
    contexts: ['selection']
  });
  chrome.contextMenus.create({
    id: 'pm-analyze-selection',
    title: '翻译选中内容并存入句型库',
    contexts: ['selection']
  });
  chrome.contextMenus.create({ id: 'pm-sep-1', type: 'separator', contexts: ['selection'] });
  chrome.contextMenus.create({
    id: 'pm-open-pdf',
    title: '用 PatternMark 阅读器打开 PDF',
    contexts: ['link'],
    targetUrlPatterns: ['*://*/*.pdf*']
  });
  chrome.contextMenus.create({
    id: 'pm-toggle-site',
    title: '在本站暂停 / 恢复 PatternMark',
    contexts: ['page', 'frame']
  });
}

/**
 * 右键菜单在 PDF 里拿到的 pageUrl 可能是内置查看器的 chrome-extension:// 地址，
 * 真正的 PDF 地址藏在 URL 的 file= 参数里（或 frameUrl）。
 */
function resolveSourceUrl(info, tab) {
  const candidates = [info.pageUrl, info.frameUrl, tab && tab.url, tab && tab.pendingUrl];
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.startsWith(PDF_NATIVE_VIEWER)) {
      try {
        const u = new URL(cand);
        const file = u.searchParams.get('file');
        if (file) return file;
      } catch (_err) {
        /* ignore */
      }
      continue;
    }
    if (/^https?:|^file:/.test(cand)) return cand;
  }
  return (tab && tab.url) || '';
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!info || !info.menuItemId) return;
  try {
    if (info.menuItemId === 'pm-save-word') {
      const text = PM.text.collapseSpace(info.selectionText || '');
      const cleaned = PM.text.cleanWord(text);
      if (!cleaned) {
        store.diag({ kind: 'ctx-invalid-word', text: text.slice(0, 40) });
        return;
      }
      await store.saveWord({
        word: cleaned.word,
        sentence: '',
        url: resolveSourceUrl(info, tab),
        title: (tab && tab.title) || '',
        source: 'context-menu'
      });
      await updateBadge();
      flashBadge('✓');
    } else if (info.menuItemId === 'pm-analyze-selection') {
      const sentence = PM.text.collapseSpace(info.selectionText || '');
      if (!PM.text.isSentenceLike(sentence)) return;
      const settings = await getSettings();
      const analysis = await PM.translate.analyze({
        sentence,
        settings,
        url: resolveSourceUrl(info, tab),
        title: (tab && tab.title) || ''
      });
      await store.savePattern({
        template: analysis.pattern.template,
        name: analysis.pattern.name,
        tip: analysis.pattern.tip,
        src: analysis.pattern.src,
        flags: analysis.pattern.flags,
        confidence: analysis.pattern.confidence,
        provider: analysis.provider,
        sentence,
        translation: analysis.translation,
        url: resolveSourceUrl(info, tab),
        title: (tab && tab.title) || ''
      });
      flashBadge('✓');
    } else if (info.menuItemId === 'pm-open-pdf') {
      if (info.linkUrl) await chrome.tabs.create({ url: viewerUrlFor(info.linkUrl) });
    } else if (info.menuItemId === 'pm-toggle-site') {
      const url = resolveSourceUrl(info, tab);
      let host = '';
      try {
        host = new URL(url).hostname;
      } catch (_err) {
        host = '';
      }
      if (!host) return;
      const settings = await getSettings();
      const disabled = new Set(settings.disabledSites || []);
      if (disabled.has(host)) disabled.delete(host);
      else disabled.add(host);
      await store.setSettings({ disabledSites: Array.from(disabled) });
      await chrome.tabs.reload(tab.id).catch(() => undefined);
    }
  } catch (err) {
    store.diag({ kind: 'ctx-error', error: String((err && err.message) || err) });
  }
});

function flashBadge(text) {
  chrome.action.setBadgeText({ text }).catch(() => undefined);
  setTimeout(() => updateBadge(), 1200);
}

// ----------------------------------------------------------------------
// PDF 接管：地址以 .pdf 结尾的主框架请求 -> 内置阅读器
// ----------------------------------------------------------------------
const takeoverGuard = new Map(); // tabId -> timestamp，防止来回跳转

function viewerUrlFor(pdfUrl) {
  return chrome.runtime.getURL(PDF_VIEWER_PATH) + '?file=' + encodeURIComponent(pdfUrl);
}

chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  const url = details.url || '';
  if (!/^https?:|^file:/i.test(url)) return;
  if (!/\.pdf(?:[?#]|$)/i.test(url)) return;
  if (url.startsWith(chrome.runtime.getURL(''))) return;

  const last = takeoverGuard.get(details.tabId) || 0;
  if (Date.now() - last < 3000) return;
  takeoverGuard.set(details.tabId, Date.now());

  try {
    const settings = await getSettings();
    if (!settings.pdfTakeover) return;
    await chrome.tabs.update(details.tabId, { url: viewerUrlFor(url) });
  } catch (_err) {
    /* ignore */
  }
});

chrome.tabs.onRemoved.addListener((tabId) => takeoverGuard.delete(tabId));

// 扩展自己的页面（PDF 阅读器）里点链接打开 .pdf 时，Chrome 不会触发 webNavigation 的
// 主框架判断问题不大：我们只处理顶层导航，已经足够覆盖「在 Chrome 里直接打开 PDF」。

// ----------------------------------------------------------------------
// 生命周期
// ----------------------------------------------------------------------
let installedOnce = null;
async function ensureInstalled() {
  if (!installedOnce) {
    installedOnce = (async () => {
      await store.ensureMeta();
      await setupContextMenus();
      await updateBadge();
      await flushPending();
    })();
  }
  return installedOnce;
}

chrome.runtime.onInstalled.addListener((details) => {
  installedOnce = null;
  ensureInstalled()
    .then(() => store.diag({ kind: 'installed', reason: details.reason, version: PM.VERSION }))
    .catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  installedOnce = null;
  ensureInstalled().catch(() => undefined);
});

// SW 每次冷启动都会执行到这里：补写队列 + 刷新角标
ensureInstalled().catch(() => undefined);
