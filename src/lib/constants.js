/**
 * PatternMark · 常量与设置
 *
 * 所有 lib 文件都是「经典脚本」（非 ES module），原因：
 *   1. MV3 的 content script 不支持 ES module（只能通过动态 import + web_accessible_resources 绕）；
 *   2. service worker 用 importScripts() 加载同一份代码；
 *   3. popup / PDF 阅读器页面用 <script> 直接引用。
 * 约定：每个文件把自己挂到 globalThis.PM 命名空间上。
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  PM.VERSION = '1.1.0';

  /** chrome.storage.local 的键名（全部集中在这里，避免拼写错误） */
  PM.KEYS = {
    SETTINGS: 'pm:settings',
    WORDS: 'pm:words',
    PATTERNS: 'pm:patterns',
    META: 'pm:meta',
    DIAG: 'pm:diag',
    // 翻译结果缓存：同一句子不重复调用模型（省钱）
    CACHE: 'pm:cache',
    // 写入失败的兜底队列，每条记录一个独立 key：pm:pending:<uuid>
    PENDING_PREFIX: 'pm:pending:'
  };

  PM.DEFAULT_SETTINGS = {
    enabled: true,               // 总开关（暂停全部功能）
    autoSaveWord: true,          // 双击自动存词
    showToast: true,             // 保存后的轻提示
    minWordLength: 2,            // 少于 2 个字母不收录（过滤 a / I 这类噪声）
    maxWordLength: 45,
    highlightWords: true,        // 高亮已学单词
    highlightPatterns: true,     // 标记已学句型结构
    autoTranslateSelection: true,// 选中句子后自动翻译（否则只显示一个小按钮）
    selectionDelayMs: 350,       // 选区稳定多久后触发，避免选中过程中反复请求
    targetLang: 'zh-CN',
    provider: 'mock',            // mock | openai | deepseek | ollama | custom
    apiKey: '',
    apiBaseUrl: '',
    apiModel: '',
    pdfTakeover: true,           // 拦截 .pdf 链接，用内置 PDF.js 阅读器打开
    disabledSites: [],           // 暂停的站点 host（如 ["mail.google.com"]）
    contextMenu: true            // 右键菜单（Chrome 内置 PDF 查看器的主要兜底入口）
  };

  PM.LIMITS = {
    maxContextsPerWord: 8,       // 每个单词最多保存多少条例句
    maxSentenceLength: 500,
    maxWords: 20000,
    maxPatterns: 2000,
    maxPending: 200,
    maxHighlightPerPage: 2000,
    maxDiagEntries: 40,
    maxCacheEntries: 400,        // 翻译缓存最多存多少条
    cacheTtlMs: 30 * 24 * 3600 * 1000  // 缓存有效期 30 天
  };

  /** 模型服务商预设：baseUrl 可留空使用默认值 */
  PM.PROVIDERS = {
    mock: { label: '模拟数据（不联网）', baseUrl: '', model: '' },
    deepseek: {
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    },
    openai: {
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini'
    },
    ollama: {
      label: 'Ollama（本地）',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b'
    },
    custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '' }
  };

  PM.mergeSettings = function mergeSettings(stored) {
    const out = Object.assign({}, PM.DEFAULT_SETTINGS, stored || {});
    // 保证数组类型，防止用户手改 storage 后炸掉
    if (!Array.isArray(out.disabledSites)) out.disabledSites = [];
    out.disabledSites = out.disabledSites.filter((s) => typeof s === 'string' && s);
    return out;
  };

  /** 站点是否被用户暂停 */
  PM.isSiteDisabled = function isSiteDisabled(settings, hostname) {
    if (!settings || !settings.enabled) return true;
    const host = String(hostname || '').toLowerCase();
    if (!host) return false;
    return (settings.disabledSites || []).some(
      (s) => host === s.toLowerCase() || host.endsWith('.' + s.toLowerCase())
    );
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
