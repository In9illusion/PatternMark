/**
 * PatternMark · 本地存储层（chrome.storage.local 唯一数据源）
 *
 * 关键设计：所有「读-改-写」都串行化。
 * 之前的版本在 background 里直接 get→push→set，用户连续双击两个单词时
 * 两个异步任务会交叉执行，后写的把先写的覆盖掉，表现出来就是「保存失败/丢词」。
 *
 * createStore() 接收一个 chrome-like 对象，方便在 Node 里用假实现做单元测试。
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  function hashId(input) {
    let h = 2166136261;
    const s = String(input || '');
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function createStore(chromeApi) {
    const local = chromeApi.storage.local;
    let chain = Promise.resolve();

    /** 串行执行，保证同一个 SW 实例内的写操作不互相覆盖 */
    function enqueue(task) {
      const run = chain.then(task, task);
      chain = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    }

    async function read(keys) {
      return (await local.get(keys)) || {};
    }

    async function write(obj) {
      await local.set(obj);
    }

    async function getSettings() {
      const data = await read(PM.KEYS.SETTINGS);
      return PM.mergeSettings(data[PM.KEYS.SETTINGS]);
    }

    async function setSettings(patch) {
      return enqueue(async () => {
        const data = await read(PM.KEYS.SETTINGS);
        const next = PM.mergeSettings(Object.assign({}, data[PM.KEYS.SETTINGS], patch || {}));
        await write({ [PM.KEYS.SETTINGS]: next });
        return next;
      });
    }

    async function listWords() {
      const data = await read(PM.KEYS.WORDS);
      const map = data[PM.KEYS.WORDS] || {};
      return Object.values(map).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    async function getWord(key) {
      const data = await read(PM.KEYS.WORDS);
      const map = data[PM.KEYS.WORDS] || {};
      return map[key] || null;
    }

    /** 写入/更新单词释义（中英），供导出练习册用 */
    async function updateWordMeaning(key, meaning) {
      if (!key || !meaning) return { ok: false, error: 'invalid-args' };
      return enqueue(async () => {
        const data = await read(PM.KEYS.WORDS);
        const map = data[PM.KEYS.WORDS] || {};
        const rec = map[key];
        if (!rec) return { ok: false, error: 'not-found' };
        rec.meaning = Object.assign({}, rec.meaning || {}, meaning, { ts: Date.now() });
        await write({ [PM.KEYS.WORDS]: map });
        return { ok: true, word: rec };
      });
    }

    async function listPatterns() {
      const data = await read(PM.KEYS.PATTERNS);
      const map = data[PM.KEYS.PATTERNS] || {};
      return Object.values(map).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    async function countWords() {
      const data = await read(PM.KEYS.WORDS);
      return Object.keys(data[PM.KEYS.WORDS] || {}).length;
    }

    /**
     * 保存/更新一个单词。
     * 同一个单词重复双击 -> count+1、补充新例句（最多 8 条）。
     * 同一条例句 8 秒内重复 -> 视为误触，直接返回 duplicate。
     */
    async function saveWord(payload) {
      const cleaned = PM.text.cleanWord(payload && payload.word);
      if (!cleaned) return { ok: false, error: 'invalid-word' };

      return enqueue(async () => {
        const data = await read(PM.KEYS.WORDS);
        const map = data[PM.KEYS.WORDS] || {};
        const key = cleaned.key;
        const now = Date.now();
        const existing = map[key];
        const sentence = PM.text.truncate((payload.sentence || '').trim(), PM.LIMITS.maxSentenceLength);
        const url = payload.url || '';
        const title = payload.title || '';

        if (!existing && Object.keys(map).length >= PM.LIMITS.maxWords) {
          return { ok: false, error: 'word-limit-reached' };
        }

        const record = existing || {
          key,
          word: cleaned.word,
          count: 0,
          createdAt: now,
          contexts: []
        };

        const last = record.contexts && record.contexts[0];
        const duplicated =
          last && last.sentence === sentence && last.url === url && now - (last.ts || 0) < 8000;

        if (!duplicated) {
          record.count = (record.count || 0) + 1;
          record.updatedAt = now;
          record.lastUrl = url;
          record.lastTitle = title;
          if (sentence) {
            record.contexts = [
              { sentence, url, title, ts: now, source: payload.source || '' },
              ...(record.contexts || [])
            ].slice(0, PM.LIMITS.maxContextsPerWord);
          }
          map[key] = record;
          await write({ [PM.KEYS.WORDS]: map });
        }

        return {
          ok: true,
          word: record.word,
          key,
          count: record.count,
          isNew: !existing,
          duplicate: !!duplicated,
          total: Object.keys(map).length
        };
      });
    }

    async function deleteWord(key) {
      return enqueue(async () => {
        const data = await read(PM.KEYS.WORDS);
        const map = data[PM.KEYS.WORDS] || {};
        if (!map[key]) return { ok: true, deleted: false };
        delete map[key];
        await write({ [PM.KEYS.WORDS]: map });
        return { ok: true, deleted: true, total: Object.keys(map).length };
      });
    }

    /**
     * 保存句型。模板去重：同一条模板只保留一条记录，例子上限 5 条。
     */
    async function savePattern(payload) {
      const template = PM.text.collapseSpace(payload && payload.template);
      if (!template) return { ok: false, error: 'empty-template' };

      return enqueue(async () => {
        const data = await read(PM.KEYS.PATTERNS);
        const map = data[PM.KEYS.PATTERNS] || {};
        const now = Date.now();
        const templateKey = template.toLowerCase();
        const existingId = Object.keys(map).find(
          (id) => (map[id].template || '').toLowerCase() === templateKey
        );

        const example = {
          sentence: PM.text.truncate((payload.sentence || '').trim(), PM.LIMITS.maxSentenceLength),
          translation: (payload.translation || '').slice(0, 1000),
          url: payload.url || '',
          title: payload.title || '',
          ts: now
        };

        if (existingId) {
          const rec = map[existingId];
          rec.updatedAt = now;
          rec.examples = [example, ...(rec.examples || [])].slice(0, 5);
          if (payload.tip) rec.tip = payload.tip;
          await write({ [PM.KEYS.PATTERNS]: map });
          return { ok: true, id: existingId, deduped: true, pattern: rec };
        }

        if (Object.keys(map).length >= PM.LIMITS.maxPatterns) {
          return { ok: false, error: 'pattern-limit-reached' };
        }

        const id = (payload.key || hashId(templateKey)) + '-' + now.toString(36);
        const rec = {
          id,
          template,
          name: payload.name || '',
          tip: payload.tip || '',
          src: payload.src || '',
          flags: payload.flags || '',
          confidence: typeof payload.confidence === 'number' ? payload.confidence : 0.5,
          provider: payload.provider || 'mock',
          createdAt: now,
          updatedAt: now,
          edited: false,
          examples: example.sentence ? [example] : []
        };
        map[id] = rec;
        await write({ [PM.KEYS.PATTERNS]: map });
        return { ok: true, id, deduped: false, pattern: rec };
      });
    }

    async function updatePattern(id, patch) {
      return enqueue(async () => {
        const data = await read(PM.KEYS.PATTERNS);
        const map = data[PM.KEYS.PATTERNS] || {};
        const rec = map[id];
        if (!rec) return { ok: false, error: 'not-found' };
        if (typeof patch.template === 'string' && patch.template.trim()) {
          rec.template = PM.text.collapseSpace(patch.template);
          rec.edited = true;
        }
        if (typeof patch.name === 'string') rec.name = patch.name;
        if (typeof patch.tip === 'string') rec.tip = patch.tip;
        rec.updatedAt = Date.now();
        await write({ [PM.KEYS.PATTERNS]: map });
        return { ok: true, pattern: rec };
      });
    }

    async function deletePattern(id) {
      return enqueue(async () => {
        const data = await read(PM.KEYS.PATTERNS);
        const map = data[PM.KEYS.PATTERNS] || {};
        if (!map[id]) return { ok: true, deleted: false };
        delete map[id];
        await write({ [PM.KEYS.PATTERNS]: map });
        return { ok: true, deleted: true };
      });
    }

    // --------------------------------------------------------------
    // 兜底队列：content script 在「消息发不出去」时直接写这里，
    // service worker 下次醒来 / 收到下一条消息时补写。
    // 每条记录独立 key，天然避免并发覆盖。
    // --------------------------------------------------------------
    async function addPending(record) {
      const key = PM.KEYS.PENDING_PREFIX + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      await write({ [key]: Object.assign({ ts: Date.now() }, record) });
      return key;
    }

    async function drainPending(handlers) {
      let keys = [];
      if (typeof local.getKeys === 'function') {
        keys = await local.getKeys();
      } else {
        const all = await read(null);
        keys = Object.keys(all);
      }
      const pendingKeys = keys.filter((k) => k.startsWith(PM.KEYS.PENDING_PREFIX));
      if (!pendingKeys.length) return { ok: true, drained: 0 };

      const data = await read(pendingKeys);
      let drained = 0;
      const remove = {};
      for (const key of pendingKeys) {
        const item = data[key];
        if (!item) continue;
        try {
          if (item.type === 'word') await handlers.word(item.payload);
          else if (item.type === 'pattern') await handlers.pattern(item.payload);
          drained += 1;
        } catch (_err) {
          // 处理失败就留在队列里，下次再试
          continue;
        }
        remove[key] = undefined;
      }
      if (Object.keys(remove).length) await local.remove(Object.keys(remove));
      return { ok: true, drained };
    }

    async function exportAll() {
      const data = await read([PM.KEYS.WORDS, PM.KEYS.PATTERNS, PM.KEYS.SETTINGS, PM.KEYS.META]);
      return {
        app: 'PatternMark',
        version: PM.VERSION,
        exportedAt: new Date().toISOString(),
        words: data[PM.KEYS.WORDS] || {},
        patterns: data[PM.KEYS.PATTERNS] || {},
        settings: data[PM.KEYS.SETTINGS] || {},
        meta: data[PM.KEYS.META] || {}
      };
    }

    async function importAll(json, mode) {
      if (!json || json.app !== 'PatternMark') throw new Error('不是 PatternMark 的导出文件');
      return enqueue(async () => {
        const current = await read([PM.KEYS.WORDS, PM.KEYS.PATTERNS]);
        const words = mode === 'replace' ? {} : current[PM.KEYS.WORDS] || {};
        const patterns = mode === 'replace' ? {} : current[PM.KEYS.PATTERNS] || {};
        Object.assign(words, json.words || {});
        Object.assign(patterns, json.patterns || {});
        await write({ [PM.KEYS.WORDS]: words, [PM.KEYS.PATTERNS]: patterns });
        return { ok: true, words: Object.keys(words).length, patterns: Object.keys(patterns).length };
      });
    }

    async function diag(entry) {
      try {
        return await enqueue(async () => {
          const data = await read(PM.KEYS.DIAG);
          const list = Array.isArray(data[PM.KEYS.DIAG]) ? data[PM.KEYS.DIAG] : [];
          list.unshift(Object.assign({ ts: Date.now() }, entry));
          await write({ [PM.KEYS.DIAG]: list.slice(0, PM.LIMITS.maxDiagEntries) });
          return { ok: true };
        });
      } catch (_err) {
        return { ok: false };
      }
    }

    async function listDiag() {
      const data = await read(PM.KEYS.DIAG);
      return Array.isArray(data[PM.KEYS.DIAG]) ? data[PM.KEYS.DIAG] : [];
    }

    async function clearAll() {
      return enqueue(async () => {
        await local.remove([PM.KEYS.WORDS, PM.KEYS.PATTERNS, PM.KEYS.DIAG, PM.KEYS.CACHE]);
        return { ok: true };
      });
    }

    // --------------------------------------------------------------
    // 翻译缓存：同一句子（同 provider/model/目标语言）只调用一次模型。
    // 存在本地，30 天过期，最多 400 条，按最近使用淘汰。
    // --------------------------------------------------------------
    async function getCached(key) {
      if (!key) return null;
      const data = await read(PM.KEYS.CACHE);
      const map = data[PM.KEYS.CACHE] || {};
      const item = map[key];
      if (!item || !item.value) return null;
      if (Date.now() - (item.ts || 0) > PM.LIMITS.cacheTtlMs) return null;
      return item.value;
    }

    async function putCached(key, value) {
      if (!key || !value) return false;
      return enqueue(async () => {
        const data = await read(PM.KEYS.CACHE);
        const map = data[PM.KEYS.CACHE] || {};
        map[key] = { ts: Date.now(), value };
        const kept = Object.entries(map)
          .sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0))
          .slice(0, PM.LIMITS.maxCacheEntries);
        await write({ [PM.KEYS.CACHE]: Object.fromEntries(kept) });
        return true;
      });
    }

    async function cacheCount() {
      const data = await read(PM.KEYS.CACHE);
      return Object.keys(data[PM.KEYS.CACHE] || {}).length;
    }

    async function clearCache() {
      return enqueue(async () => {
        await local.remove(PM.KEYS.CACHE);
        return { ok: true };
      });
    }

    async function ensureMeta() {
      const data = await read(PM.KEYS.META);
      if (data[PM.KEYS.META] && data[PM.KEYS.META].version) return data[PM.KEYS.META];
      const meta = { version: PM.VERSION, installedAt: Date.now() };
      await write({ [PM.KEYS.META]: meta });
      return meta;
    }

    return {
      getSettings,
      setSettings,
      listWords,
      getWord,
      updateWordMeaning,
      listPatterns,
      countWords,
      saveWord,
      deleteWord,
      savePattern,
      updatePattern,
      deletePattern,
      addPending,
      drainPending,
      exportAll,
      importAll,
      diag,
      listDiag,
      clearAll,
      getCached,
      putCached,
      cacheCount,
      clearCache,
      ensureMeta,
      _hashId: hashId
    };
  }

  PM.createStore = createStore;
  if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local) {
    PM.store = createStore(chrome);
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
