/**
 * PatternMark · 句型识别（纯规则，本地运行，不联网）
 *
 * 设计目标：
 *   1. 立刻可用：不依赖任何模型，选中句子马上给出「句型模板 + 名称 + 一句话说明」；
 *   2. 可积累：每条句型都带着自己的匹配规则（regex source），存进句型库后，
 *      阅读其它网页时可以用同一条规则去找「相似结构」并标记；
 *   3. 可被 LLM 覆盖：接入 DeepSeek/OpenAI 后，模型返回的模板优先，规则作为兜底和校验。
 *
 * 规则按「从具体到一般」排序，命中第一条即返回。
 * 每条规则：{ id, name, template, tip, confidence, test: RegExp, anchors: string[] }
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  const RULES = [
    {
      id: 'it-was-not-until',
      name: 'It was not until … that …（强调 + 倒装）',
      template: 'It was not until + 时间/事件 + that + S + V（过去式）',
      tip: '把「直到…才…」的时间状语提到 it was … that 中间进行强调，that 后面用陈述语序。',
      confidence: 0.95,
      test: /\bit\s+(?:is|was)\s+not\s+until\b[^.!?]{0,90}?\bthat\b/i,
      anchors: ['it was not until', 'not until', 'that']
    },
    {
      id: 'not-until-inversion',
      name: 'Not until … did + S + V（部分倒装）',
      template: 'Not until + 时间/条件 + 助动词(did/does/do) + S + V',
      tip: '否定词 Not until 置于句首，主句要用部分倒装：把助动词提到主语前。',
      confidence: 0.95,
      test: /\bnot\s+until\b[^.!?]{0,90}?\b(?:did|do|does|had|has|have|will|would|can|could|should|shall|may|might|is|was|were|are)\b\s+[A-Za-z]/i,
      anchors: ['not until']
    },
    {
      id: 'only-inversion',
      name: 'Only + 状语 置于句首引起的倒装',
      template: 'Only + when/after/by/if + 从句 + 助动词 + S + V',
      tip: 'only 修饰的状语放句首时，主句部分倒装；如果 only 修饰主语则不倒装。',
      confidence: 0.9,
      test: /\bonly\s+(?:when|after|by|if|then|in\s+this\s+way|with|once|because)\b[^.;!?]{0,80}?(?:,\s*)?(?:did|do|does|can|could|will|would|shall|should|had|have|has|is|was|were|are)\s+[A-Za-z]/i,
      anchors: ['only when', 'only after', 'only by', 'only if']
    },
    {
      id: 'hardly-when',
      name: 'Hardly/Scarcely … when …（一…就…）',
      template: 'Hardly/Scarcely + had + S + done + when + S + V（过去式）',
      tip: 'hardly/scarcely 置于句首，前半句用过去完成时并倒装，后半句用 when + 一般过去时。',
      confidence: 0.9,
      test: /\b(?:hardly|scarcely|barely)\b[^.!?]{0,80}?\bwhen\b/i,
      anchors: ['hardly', 'scarcely', 'when']
    },
    {
      id: 'no-sooner-than',
      name: 'No sooner … than …（一…就…）',
      template: 'No sooner + had + S + done + than + S + V（过去式）',
      tip: 'no sooner 置于句首时前半句倒装，固定搭配是 than 而不是 when。',
      confidence: 0.9,
      test: /\bno\s+sooner\b[^.!?]{0,80}?\bthan\b/i,
      anchors: ['no sooner', 'than']
    },
    {
      id: 'negative-adverb-inversion',
      name: '否定副词置于句首的倒装',
      template: 'Never/Seldom/Rarely/Little + 助动词 + S + V',
      tip: 'never / seldom / rarely / little / nowhere 放句首，主句部分倒装。',
      confidence: 0.9,
      test: /\b(?:never|seldom|rarely|little|nowhere)\s+(?:did|do|does|have|has|had|was|were|am|is|are|can|could|will|would|should|shall|may|might)\b\s+[A-Za-z]/i,
      anchors: ['never did', 'seldom', 'rarely', 'little did']
    },
    {
      id: 'not-only-but-also',
      name: 'Not only … but also …（不仅…而且…）',
      template: 'S + not only + V + but also + V（Not only 置首时前半句倒装）',
      tip: '连接并列成分时前后要对称；Not only 放句首时前半句倒装（Not only did he…）。',
      confidence: 0.92,
      test: /\bnot\s+only\b[^.!?]{0,120}?\bbut\s+also\b/i,
      anchors: ['not only', 'but also']
    },
    {
      id: 'so-adj-that',
      name: 'so + adj./adv. + that 从句（如此…以至于…）',
      template: 'S + be/V + so + adj./adv. + that + 结果从句',
      tip: 'so 修饰形容词/副词；若要修饰名词用 such (+a/an) + n. + that。',
      confidence: 0.85,
      test: /\bso\s+[a-z][a-z-]*(?:\s+[a-z][a-z-]*)?\s+that\b/i,
      anchors: ['so that']
    },
    {
      id: 'such-that',
      name: 'such (+a/an) + n. + that 从句',
      template: 'S + V + such (a/an) + adj. + n. + that + 结果从句',
      tip: 'such 修饰名词短语，so 修饰形容词/副词。',
      confidence: 0.85,
      test: /\bsuch\s+(?:a\s+|an\s+)?(?:[a-z][a-z-]*\s+){1,3}that\b/i,
      anchors: ['such', 'that']
    },
    {
      id: 'too-to',
      name: 'too + adj./adv. + to do（太…而不能…）',
      template: 'S + be + too + adj./adv. + (for sb.) + to do',
      tip: 'too…to 本身已含否定意义，不要再加 not。',
      confidence: 0.85,
      test: /\btoo\s+[a-z][a-z-]*\s+(?:for\s+[a-z]+\s+)?to\s+[a-z]/i,
      anchors: ['too', 'to']
    },
    {
      id: 'enough-to',
      name: 'adj./adv. + enough + to do',
      template: 'S + be + adj./adv. + enough + (for sb.) + to do',
      tip: 'enough 修饰形容词/副词时必须后置。',
      confidence: 0.8,
      test: /\b[a-z][a-z-]*\s+enough\s+(?:for\s+[a-z]+\s+)?to\s+[a-z]/i,
      anchors: ['enough']
    },
    {
      id: 'the-more-the-more',
      name: 'The + 比较级 …, the + 比较级 …（越…越…）',
      template: 'The + 比较级 + S + V, the + 比较级 + S + V',
      tip: '两个 the 都不能省略；前半句相当于条件状语从句。',
      confidence: 0.9,
      test: /\bthe\s+(?:more|[a-z]+er)\b[^,.;!?]{0,60},\s*the\s+(?:more|[a-z]+er)\b/i,
      anchors: ['the more', 'the less', 'the better']
    },
    {
      id: 'not-until',
      name: 'not … until …（直到…才…）',
      template: 'S + do/be + not + V + until + 时间/条件',
      tip: 'until 前的谓语要是否定式；「直到…才…」不要写成 till。',
      confidence: 0.85,
      test: /\bnot\b[^.!?]{0,60}?\buntil\b/i,
      anchors: ['until']
    },
    {
      id: 'as-as',
      name: 'as + adj./adv. + as（原级比较）',
      template: 'as + adj./adv. + as + 比较对象 / not as(so) + adj./adv. + as',
      tip: '肯定用 as…as，否定可用 not as/so…as；中间用原级。',
      confidence: 0.75,
      test: /\b(?:not\s+)?(?:as|so)\s+[a-z][a-z-]*\s+as\b/i,
      anchors: ['as as']
    },
    {
      id: 'it-takes',
      name: 'It takes sb. + 时间/精力 + to do',
      template: 'It takes/took + sb. + 时间 + to do sth.',
      tip: 'it 是形式主语，真正主语是后面的不定式。',
      confidence: 0.9,
      test: /\bit\s+(?:takes|took|will\s+take|has\s+taken)\b[^.!?]{0,50}?\bto\s+[a-z]/i,
      anchors: ['it takes', 'it took']
    },
    {
      id: 'it-is-said',
      name: 'It is said/reported/believed that …（据说/据报道）',
      template: 'It is said/reported/believed/thought that + 从句',
      tip: '被动语态 + that 从句，it 作形式主语；也可改写为 S is said to do。',
      confidence: 0.9,
      test: /\bit\s+(?:is|was|has\s+been)\s+(?:said|reported|believed|thought|known|estimated|claimed|suggested|announced)\s+that\b/i,
      anchors: ['it is said', 'it is reported', 'it is believed']
    },
    {
      id: 'it-seems-that',
      name: 'It seems/appears that …（似乎…）',
      template: 'It seems/appears that + 从句 / S + seems to do',
      tip: 'seem/appear 后接 that 从句或不定式，不能直接接名词。',
      confidence: 0.85,
      test: /\bit\s+(?:seems|seemed|appears|appeared)\s+(?:that|to)\b/i,
      anchors: ['it seems', 'it appears']
    },
    {
      id: 'subjunctive-that',
      name: 'It is + adj. + that + S + (should) + V（虚拟语气）',
      template: 'It is necessary/important/essential + that + S + (should) + 动词原形',
      tip: '表示建议、要求、必要性时，that 从句用 (should) + 动词原形。',
      confidence: 0.9,
      test: /\bit\s+(?:is|was)\s+(?:necessary|important|essential|vital|urgent|desirable|natural|strange|required|imperative)\s+that\b/i,
      anchors: ['it is important that', 'it is necessary that']
    },
    {
      id: 'it-is-adj-that',
      name: 'It is + adj./n. + that 从句（形式主语）',
      template: 'It is + adj./n. + that + 从句',
      tip: 'it 作形式主语，真正主语是 that 从句。注意和强调句 It is … that … 区分：去掉 it is / that 后句子仍完整的是强调句。',
      confidence: 0.8,
      test: /\bit\s+(?:is|was)\s+(?:[a-z][a-z-]*\s+){1,3}that\s+(?:i|you|he|she|it|we|they|there|the|this|that|a|an)\b/i,
      anchors: ['it is', 'it was', 'that']
    },
    {
      id: 'be-adj-that',
      name: 'be + adj. + that 从句（情感/判断形容词）',
      template: 'S + be + glad/sorry/sure/afraid/aware/confident + that + 从句',
      tip: '这类形容词后接 that 从句说明原因或内容，that 可省略。',
      confidence: 0.8,
      test: /\b(?:am|is|are|was|were|be)\s+(?:very\s+|so\s+|really\s+)?(?:glad|happy|sorry|sure|afraid|aware|surprised|disappointed|convinced|certain|confident|proud|pleased|angry|sad|shocked|delighted)\s+that\b/i,
      anchors: ['that']
    },
    {
      id: 'there-is-that',
      name: 'There is/are + n. + 定语从句',
      template: 'There is/are + n. + who/which/that + V',
      tip: 'there be 句型中，修饰主语的定语从句用 who/which/that 引导。',
      confidence: 0.75,
      test: /\bthere\s+(?:is|are|was|were)\b(?!\s+no\s+doubt)[^.!?]{0,60}?\b(?:that|which|who)\b/i,
      anchors: ['there is', 'there are']
    },
    {
      id: 'there-is-no-doubt',
      name: 'There is no doubt that …（毫无疑问）',
      template: 'There is no doubt that + 从句',
      tip: '写作常用句型，that 从句用陈述语序。',
      confidence: 0.95,
      test: /\bthere\s+is\s+no\s+doubt\s+that\b/i,
      anchors: ['there is no doubt']
    },
    {
      id: 'whether-or',
      name: 'whether … or …（是否/无论）',
      template: 'whether + 从句 + or (not) / whether A or B',
      tip: 'whether 可引导宾语从句、主语从句和让步状语从句；介词后只能用 whether。',
      confidence: 0.7,
      test: /\bwhether\b[^.!?]{0,80}?\bor\b/i,
      anchors: ['whether', 'or not']
    },
    {
      id: 'what-clause',
      name: 'What 引导的主语/表语从句',
      template: 'What + S + V + is/was + 表语',
      tip: 'what 在从句中充当成分（主语/宾语），这是它和 that 的关键区别。',
      confidence: 0.7,
      test: /\bwhat\s+(?:[a-z][a-z-]*\s+){1,5}(?:is|was|are|were|means|matters|counts)\b/i,
      anchors: ['what']
    },
    {
      id: 'with-compound',
      name: 'with 复合结构（with + n. + doing/done/adj.）',
      template: 'with + 宾语 + doing/done/adj./介词短语（作状语）',
      tip: 'with 短语作伴随状语，宾语和后面的补足语有主谓/动宾关系。',
      confidence: 0.8,
      test: /\bwith\s+(?:[a-z][a-z-]*\s+){1,4}(?:[a-z][a-z-]*(?:ing|ed|en))\b/i,
      anchors: ['with']
    },
    {
      id: 'nonfinite-perfect',
      name: '非谓语完成式（having done / to have done）',
      template: 'Having done …, S + V / S + seem to have done',
      tip: '完成式表示动作发生在谓语之前。',
      confidence: 0.85,
      test: /\b(?:having\s+(?:done|been|seen|finished|worked|read|made|taken|learned)|to\s+have\s+(?:done|been|seen))\b/i,
      anchors: ['having', 'to have']
    },
    {
      id: 'if-only-wish',
      name: 'If only / I wish / as if（虚拟语气）',
      template: 'If only + S + 过去式/had done；I wish + S + 过去式/had done',
      tip: '与现在事实相反用过去式，与过去事实相反用 had done。',
      confidence: 0.8,
      test: /\b(?:if\s+only|i\s+wish|as\s+if|as\s+though)\b/i,
      anchors: ['if only', 'i wish', 'as if', 'as though']
    },
    {
      id: 'would-rather',
      name: 'would rather … (than) …（宁愿…）',
      template: 'would rather + do + than + do',
      tip: 'would rather 后接动词原形，比较部分用 than。',
      confidence: 0.8,
      test: /\bwould\s+rather\b/i,
      anchors: ['would rather']
    },
    {
      id: 'relative-clause',
      name: '定语从句（who/which/that/whose）',
      template: 'n. + who/which/that/whose + 从句',
      tip: '先行词指人用 who/that，指物用 which/that，whose 表示所属。',
      confidence: 0.6,
      test: /\b[a-z][a-z-]*\s+(?:who|which|whose)\s+[a-z]/i,
      anchors: ['who', 'which', 'whose']
    },
    {
      id: 'so-do-i',
      name: 'So/Neither + 助动词 + 主语（倒装省略）',
      template: 'So + do/be/have + S（…也是）/ Neither/Nor + 助动词 + S（…也不是）',
      tip: '用于回应前句，助动词与时态要和前句一致。',
      confidence: 0.85,
      test: /\b(?:so|neither|nor)\s+(?:do|does|did|am|is|are|was|were|have|has|had|can|could|will|would)\s+(?:i|we|he|she|they|you|it)\b/i,
      anchors: ['so do i', 'neither', 'nor']
    },
    {
      id: 'purpose-so-that',
      name: 'so that / in order that（目的状语从句）',
      template: 'S + V + so that/in order that + S + can/could/may + V',
      tip: '目的状语从句常带情态动词；so that 也可表结果（不加情态动词）。',
      confidence: 0.6,
      test: /\b(?:so\s+that|in\s+order\s+that)\b/i,
      anchors: ['so that', 'in order that']
    },
    {
      id: 'concession',
      name: '让步状语从句（although / even though / while）',
      template: 'Although/Even though + 从句, 主句（不能再加 but）',
      tip: 'although 与 but 不能同时出现在一个句子里。',
      confidence: 0.55,
      test: /\b(?:although|though|even\s+though|whereas)\b/i,
      anchors: ['although', 'even though', 'though']
    },
    {
      id: 'condition',
      name: '条件状语从句（unless / as long as / in case）',
      template: 'Unless/As long as/In case + 从句, 主句',
      tip: '条件状语从句用一般现在时表示将来（主将从现）。',
      confidence: 0.55,
      test: /\b(?:unless|as\s+long\s+as|provided\s+that|in\s+case)\b/i,
      anchors: ['unless', 'as long as', 'in case']
    }
  ];

  /** 通用兜底：给不出具体句型时，至少给出结构骨架 */
  function fallbackPattern(sentence) {
    const s = String(sentence || '');
    const hasThat = /\bthat\b/i.test(s);
    const hasTo = /\bto\s+[a-z]+\b/i.test(s);
    const hasIng = /\b[a-z]+ing\b/i.test(s);
    let template = 'S + V + O';
    let tip = '未匹配到特定句型，先按基本语序记录，可手动编辑成你自己的模板。';
    if (hasThat) {
      template = 'S + V + that 从句';
      tip = '含 that 从句，可判断是宾语从句、同位语从句还是定语从句。';
    } else if (hasTo) {
      template = 'S + V + to do';
      tip = '含不定式，注意它在句中是宾语、定语还是目的状语。';
    } else if (hasIng) {
      template = 'S + V + doing';
      tip = '含 -ing 形式，注意是进行时还是动名词/现在分词。';
    }
    return {
      ruleId: 'fallback',
      name: '基本句式',
      template,
      tip,
      confidence: 0.3,
      src: '',
      flags: ''
    };
  }

  /**
   * 识别句型（规则优先，命中第一条即返回）
   * @param {string} sentence
   * @returns {{ruleId:string,name:string,template:string,tip:string,confidence:number,src:string,flags:string}}
   */
  function extract(sentence) {
    const raw = PM.text ? PM.text.collapseSpace(sentence) : String(sentence || '');
    if (!raw) return fallbackPattern('');
    for (const rule of RULES) {
      if (rule.test.test(raw)) {
        return {
          ruleId: rule.id,
          name: rule.name,
          template: rule.template,
          tip: rule.tip,
          confidence: rule.confidence,
          src: rule.test.source,
          flags: rule.test.flags
        };
      }
    }
    return fallbackPattern(raw);
  }

  /** 一条句型记录自带的匹配器（用于页面高亮「相似结构」） */
  function makeMatcher(record) {
    if (!record || !record.src) return null;
    try {
      return new RegExp(record.src, record.flags || 'i');
    } catch (_err) {
      return null;
    }
  }

  PM.patterns = {
    RULES,
    extract,
    fallbackPattern,
    makeMatcher,
    list: () => RULES.map((r) => ({ id: r.id, name: r.name, template: r.template }))
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
