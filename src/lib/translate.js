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
          '{"translation": "地道中文翻译", "pattern": {"name": "句型名称", "template": "句型模板，用 S+V+O / adj. / that-clause 这类占位符", "tip": "一句中文说明，40字以内"}}\n' +
          '句型模板要抽象到可以复用的程度，例如 "Not until + 时间状语 + did + S + V"。'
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
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) return null;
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
          tip: String(p.tip || '')
        }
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
    const base = {
      translation: mockTranslate(s, settings && settings.targetLang),
      pattern: local,
      provider: 'mock',
      degraded: false
    };

    const provider = (settings && settings.provider) || 'mock';
    if (provider === 'mock') return base;

    try {
      const llm = await callLLM({ sentence: s, settings });
      const merged = {
        translation: llm.translation || base.translation,
        pattern: Object.assign({}, local, {
          name: llm.pattern.name || local.name,
          template: llm.pattern.template || local.template,
          tip: llm.pattern.tip || local.tip,
          // 规则命中时仍然用规则去匹配页面上的相似结构
          src: local.src,
          flags: local.flags,
          confidence: llm.pattern.template ? 0.95 : local.confidence,
          fromLLM: true
        }),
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

  PM.translate = { analyze, mockTranslate, extractJson };
})(typeof globalThis !== 'undefined' ? globalThis : self);
