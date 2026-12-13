/**
 * PatternMark · 翻译 & 句型抽取（默认模拟数据，可一键切到 DeepSeek / OpenAI / Ollama）
 *
 * 对外只有一个入口：
 *   PM.translate.analyze({ sentence, settings, url, title }) ->
 *     { translation, pattern:{...}, provider, degraded?, error? }
 *
 * 流程：
 *   1. 规则先跑（本地、零延迟）→ 立刻能显示句型；
 *   2. 如果配置了真实模型（provider !== 'mock'），再调 LLM 拿译文 + 更准的模板；
 *   3. LLM 失败不影响主流程：降级为模拟译文，并标记 degraded。
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  const DEFAULT_BASE = {
    deepseek: 'https://api.deepseek.com/v1',
    openai: 'https://api.openai.com/v1',
    ollama: 'http://127.0.0.1:11434/v1'
  };

  const DEFAULT_MODEL = {
    deepseek: 'deepseek-chat',
    openai: 'gpt-4o-mini',
    ollama: 'qwen2.5:7b'
  };

  /** 模拟译文：不联网也能把流程跑通（一眼能看出这是占位内容） */
  function mockTranslate(sentence, targetLang) {
    const s = PM.text.collapseSpace(sentence);
    const head = s.split(/\s+/).slice(0, 6).join(' ');
    return '【模拟译文·' + (targetLang || 'zh-CN') + '】' + head + '…（接入模型后这里显示真实翻译）';
  }

  function buildPrompt(sentence, targetLang) {
    return [
      {
        role: 'system',
        content:
          '你是一位英语教学助手。请分析用户给出的英文句子，输出严格 JSON（不要 markdown 代码块），格式：\n' +
          '{"translation": "地道中文翻译", "pattern": {"name": "句型名称", "template": "句型模板，用 S+V+O / adj. / that-clause 这类占位符", "tip": "一句中文说明，40字以内", "tipEn": "one-sentence English explanation, at most 30 words"}, ' +
          '"segments": [{"text": "Not until", "role": "Conj"}, {"text": "we", "role": "S"}]}\n' +
          'segments 的规则：\n' +
          '1. 按原文顺序切分原句，只切分、不翻译、不增删词；把所有 text 用空格连起来必须能还原原句。\n' +
          '2. role 只能取：S（主语）、V（谓语）、O（宾语）、C（表语/补语）、Adj（定语/形容词）、Adv（状语/副词）、Prep（介词短语）、Conj（连词/引导词）、Other（其他）。\n' +
          '3. 每个词只能出现在一个 segment 里；短语（如介词短语、不定式短语）要合成一个 segment。\n' +
          '4. 从句引导词和它引导的整段分开标：引导词用 Conj，从句内部再按 S/V/O 标。\n' +
          '5. 判断不了就用 Other，不要硬猜。\n' +
          'pattern 的模板要抽象到可以复用的程度，例如 "Not until + 时间状语 + did + S + V"。'
      },
      {
        role: 'user',
        content: '目标语言：' + (targetLang || 'zh-CN') + '\n句子：' + sentence
      }
    ];
  }

  function extractJson(text) {
    if (!text) return null;
    let s = String(text).trim();
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try {
      return JSON.parse(s);
    } catch (_err) {
      /* 继续尝试截取 */
    }
    const objStart = s.indexOf('{');
    const arrStart = s.indexOf('[');
    let start = -1;
    let end = -1;
    if (arrStart !== -1 && (objStart === -1 || arrStart < objStart)) {
      start = arrStart;
      end = s.lastIndexOf(']');
    } else if (objStart !== -1) {
      start = objStart;
      end = s.lastIndexOf('}');
    }
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(s.slice(start, end + 1));
    } catch (_err) {
      return null;
    }
  }

  async function callLLM({ sentence, settings }) {
    const provider = settings.provider || 'mock';
    const baseUrl = (settings.apiBaseUrl || DEFAULT_BASE[provider] || '').replace(/\/+$/, '');
    const model = settings.apiModel || DEFAULT_MODEL[provider] || '';
    if (!baseUrl) throw new Error('未配置 API Base URL');
    if (!model) throw new Error('未配置模型名称');
    if (provider !== 'ollama' && !settings.apiKey) throw new Error('未配置 API Key');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const resp = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { Authorization: 'Bearer ' + settings.apiKey } : {})
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: buildPrompt(sentence, settings.targetLang)
        }),
        signal: controller.signal
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error('模型接口 ' + resp.status + ' ' + body.slice(0, 200));
      }
      const data = await resp.json();
      const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : '';
      const parsed = extractJson(content);
      if (!parsed || !parsed.translation) throw new Error('模型返回内容无法解析');
      const p = parsed.pattern || {};
      return {
        translation: String(parsed.translation),
        pattern: {
          name: String(p.name || ''),
          template: String(p.template || ''),
          tip: String(p.tip || ''),
          tipEn: String(p.tipEn || p.tip_en || '')
        },
        segmentResult: PM.segments ? PM.segments.normalizeSegments(parsed.segments, sentence) : null
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 主入口：本地规则 + 可选 LLM
   */
  async function analyze({ sentence, settings, url, title }) {
    const s = String(sentence || '').trim();
    if (!s) return { translation: '', pattern: null, provider: 'mock' };

    const local = PM.patterns.extract(s);
    const basic = PM.segments ? PM.segments.basicSegments(s) : [];
    const base = {
      translation: mockTranslate(s, settings && settings.targetLang),
      pattern: local,
      provider: 'mock',
      degraded: false,
      segments: basic,
      segmentsSource: 'basic',
      segmentsVerified: true
    };

    const provider = (settings && settings.provider) || 'mock';
    if (provider === 'mock') return base;

    try {
      const llm = await callLLM({ sentence: s, settings });
      const seg = llm.segmentResult;
      const merged = {
        translation: llm.translation || base.translation,
        pattern: Object.assign({}, local, {
          name: llm.pattern.name || local.name,
          template: llm.pattern.template || local.template,
          tip: llm.pattern.tip || local.tip,
          tipEn: llm.pattern.tipEn || local.tipEn || '',
          // 规则命中时仍然用规则去匹配页面上的相似结构
          src: local.src,
          flags: local.flags,
          confidence: llm.pattern.template ? 0.95 : local.confidence,
          fromLLM: true
        }),
        segments: seg && seg.segments.length ? seg.segments : basic,
        segmentsSource: seg && seg.segments.length ? 'llm' : 'basic',
        segmentsVerified: seg ? seg.verified : false,
        provider,
        degraded: false
      };
      return merged;
    } catch (err) {
      return Object.assign({}, base, {
        provider,
        degraded: true,
        error: String((err && err.message) || err)
      });
    }
  }

  /**
   * 单个单词的释义（存进单词本，供导出练习册使用）。
   * 默认 mock 不联网，返回 null。
   */
  async function translateWord({ word, sentence, settings }) {
    const provider = (settings && settings.provider) || 'mock';
    if (provider === 'mock') return null;
    const baseUrl = (settings.apiBaseUrl || DEFAULT_BASE[provider] || '').replace(/\/+$/, '');
    const model = settings.apiModel || DEFAULT_MODEL[provider] || '';
    if (!baseUrl) throw new Error('未配置 API Base URL');
    if (!model) throw new Error('未配置模型名称');
    if (provider !== 'ollama' && !settings.apiKey) throw new Error('未配置 API Key');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const resp = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { Authorization: 'Bearer ' + settings.apiKey } : {})
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          messages: [
            {
              role: 'system',
              content:
                '你是一部英汉词典。输出严格 JSON（不要 markdown 代码块）：' +
                '{"zh":"中文释义，含词性，20字以内","en":"short English definition, at most 20 words"}'
            },
            { role: 'user', content: 'word: ' + word + '\nsentence: ' + (sentence || '') }
          ]
        }),
        signal: controller.signal
      });
      if (!resp.ok) throw new Error('释义接口 ' + resp.status);
      const data = await resp.json();
      const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : '';
      const parsed = extractJson(content);
      if (!parsed) throw new Error('释义返回无法解析');
      return { zh: String(parsed.zh || ''), en: String(parsed.en || '') };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 批量释义：一次请求给多个单词（每个单词带它所在的句子做上下文）。
   * @param {{words: Array<{word:string, sentence?:string}>, settings: object}} args
   * @returns {Promise<Array<{word:string, zh:string, en:string}>>}
   */
  async function translateWords({ words, settings }) {
    const list = (Array.isArray(words) ? words : []).filter((w) => w && w.word);
    if (!list.length) return [];
    const provider = (settings && settings.provider) || 'mock';
    if (provider === 'mock') return [];

    const baseUrl = (settings.apiBaseUrl || DEFAULT_BASE[provider] || '').replace(/\/+$/, '');
    const model = settings.apiModel || DEFAULT_MODEL[provider] || '';
    if (!baseUrl) throw new Error('未配置 API Base URL');
    if (!model) throw new Error('未配置模型名称');
    if (provider !== 'ollama' && !settings.apiKey) throw new Error('未配置 API Key');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const resp = await fetch(baseUrl + '/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { Authorization: 'Bearer ' + settings.apiKey } : {})
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          messages: [
            {
              role: 'system',
              content:
                '你是一部英汉词典。输入是 {"words":[{"word":"...","sentence":"..."}]}，' +
                '请为每一个单词给出释义，sentence 只作语境参考。输出严格 JSON（不要 markdown 代码块）：' +
                '{"meanings":[{"word":"原词","zh":"中文释义，含词性，20字以内","en":"short English definition, at most 20 words"}]}。' +
                '必须覆盖输入里的每一个单词，不要遗漏，也不要加解释性文字。'
            },
            {
              role: 'user',
              content: JSON.stringify({
                words: list.map((w) => ({ word: w.word, sentence: w.sentence || '' }))
              })
            }
          ]
        }),
        signal: controller.signal
      });
      if (!resp.ok) throw new Error('释义接口 ' + resp.status);
      const data = await resp.json();
      const content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : '';
      const parsed = extractJson(content);
      if (!parsed) throw new Error('批量释义无法解析');
      return Array.isArray(parsed) ? parsed : parsed.meanings || parsed.words || [];
    } finally {
      clearTimeout(timer);
    }
  }

  PM.translate = {
    analyze,
    mockTranslate,
    extractJson,
    buildPrompt,
    translateWord,
    translateWords
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
