/**
 * PatternMark · DOM 冒烟测试（jsdom，无需真实浏览器）
 *
 * 目的：在没有浏览器/无法加载 unpacked 扩展的环境里，仍然把「content script ->
 * 消息 -> storage」这条链路真实跑一遍，验证：
 *   1. 双击取词（真实 DOM 选区 + dblclick 事件）能写入单词本，并带上所在句子
 *   2. 单词入库后页面自动高亮
 *   3. 选中句子弹出翻译/句型卡片，点保存后进入句型库
 *   4. service worker 消息失败时，记录仍然落到 pm:pending 兜底队列
 *
 * 依赖 jsdom（可选）：在扩展目录执行 `npm i jsdom` 后运行 `node tools/dom-smoke.mjs`。
 * 也可以用 PM_JSDOM_DIR 指向已经安装 jsdom 的目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, '..');

function loadJsdom() {
  const candidates = [process.env.PM_JSDOM_DIR, extDir, here].filter(Boolean);
  for (const dir of candidates) {
    try {
      const req = createRequire(path.join(dir, '__pm_resolver__.js'));
      return req('jsdom');
    } catch (_err) {
      /* try next */
    }
  }
  return null;
}

const jsdomPkg = loadJsdom();
if (!jsdomPkg) {
  console.log('跳过 dom-smoke：没有找到 jsdom。安装方式: cd patternmark-extension && npm i jsdom');
  process.exit(0);
}
const { JSDOM } = jsdomPkg;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  ->  ' + detail : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = `<!doctype html><html><head><title>PatternMark DOM test</title></head><body>
<h1>Reading test</h1>
<p id="p1">The scientist explained that resilience is built through repeated small failures, and that Not until we accept this can we improve.</p>
<p id="p2">Resilience matters when the work gets hard.</p>
<p id="p3">Ordinary filler sentence without any saved vocabulary in it.</p>
</body></html>`;

// ----------------------------------------------------------------------
// 假的 chrome API（storage + runtime 消息 + onChanged 广播）
// ----------------------------------------------------------------------
function makeChrome(win) {
  const data = Object.create(null);
  const changeListeners = [];
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          if (keys === null || keys === undefined) return Object.assign({}, data);
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) if (k in data) out[k] = data[k];
          return out;
        },
        async set(obj) {
          Object.assign(data, obj);
          const changes = {};
          for (const k of Object.keys(obj)) changes[k] = { newValue: obj[k] };
          setTimeout(() => changeListeners.forEach((fn) => fn(changes, 'local')), 0);
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) delete data[k];
        },
        async getKeys() {
          return Object.keys(data);
        }
      },
      onChanged: { addListener: (fn) => changeListeners.push(fn) }
    },
    runtime: {
      id: 'pm-test-extension',
      lastError: undefined,
      sendMessage: null // 稍后注入
    }
  };
  return { chrome, data };
}

function loadScript(win, rel) {
  const code = fs.readFileSync(path.join(extDir, rel), 'utf8');
  win.eval(code);
}

async function main() {
  const dom = new JSDOM(PAGE, {
    url: 'https://example.com/article',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const win = dom.window;
  const doc = win.document;

  // jsdom 没有布局：给 Range 造一个假的矩形，让浮层定位逻辑可以跑
  win.Range.prototype.getClientRects = function () {
    return [{ left: 40, top: 120, right: 320, bottom: 142, width: 280, height: 22 }];
  };
  win.Range.prototype.getBoundingClientRect = function () {
    return { left: 40, top: 120, right: 320, bottom: 142, width: 280, height: 22 };
  };

  const { chrome, data } = makeChrome(win);
  win.chrome = chrome;

  loadScript(win, 'src/lib/constants.js');
  loadScript(win, 'src/lib/text.js');
  loadScript(win, 'src/lib/patterns.js');
  loadScript(win, 'src/lib/translate.js');
  loadScript(win, 'src/lib/messaging.js');
  loadScript(win, 'src/lib/store.js');
  loadScript(win, 'src/content/highlight.js');
  loadScript(win, 'src/content/content.js');

  const PM = win.PM;
  const store = PM.createStore(chrome);

  // 模拟 service worker 的消息处理
  let messageMode = 'normal';
  const handle = async (msg) => {
    if (!msg || !msg.type) return { ok: false, error: 'no-type' };
    switch (msg.type) {
      case 'PING':
        return { ok: true, version: PM.VERSION };
      case 'WORD_SAVE':
        return store.saveWord(msg.payload);
      case 'WORD_DELETE':
        return store.deleteWord(msg.key);
      case 'PATTERN_SAVE':
        return store.savePattern(msg.payload);
      case 'ANALYZE': {
        const settings = await store.getSettings();
        const out = await PM.translate.analyze({ sentence: msg.sentence, settings });
        return Object.assign({ ok: true }, out);
      }
      default:
        return { ok: true };
    }
  };
  chrome.runtime.sendMessage = (msg, callback) => {
    if (messageMode === 'dead') {
      chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
      setTimeout(() => {
        callback(undefined);
        delete chrome.runtime.lastError;
      }, 0);
      return;
    }
    handle(msg).then((res) => setTimeout(() => callback(res), 0));
  };

  await sleep(200);

  // ----------------------------------------------------------------
  // 1. 双击取词
  // ----------------------------------------------------------------
  /** 在元素的可视文本里按全局偏移建 Range（高亮会把文本节点拆开，不能假设只有一个 text node） */
  const rangeInElement = (el, startOffset, endOffset) => {
    const walker = doc.createTreeWalker(el, win.NodeFilter.SHOW_TEXT);
    let acc = 0;
    let startNode = null;
    let startOff = 0;
    let endNode = null;
    let endOff = 0;
    let n;
    while ((n = walker.nextNode())) {
      const len = n.data.length;
      if (!startNode && startOffset >= acc && startOffset <= acc + len) {
        startNode = n;
        startOff = startOffset - acc;
      }
      if (startNode && endOffset <= acc + len) {
        endNode = n;
        endOff = endOffset - acc;
        break;
      }
      acc += len;
    }
    const r = doc.createRange();
    r.setStart(startNode, startOff);
    r.setEnd(endNode, endOff);
    return r;
  };

  const selectWord = (word) => {
    const p = doc.getElementById('p1');
    const text = p.textContent;
    const idx = text.indexOf(word);
    const range = rangeInElement(p, idx, idx + word.length);
    const sel = win.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return idx;
  };

  selectWord('resilience');
  doc.getElementById('p1').dispatchEvent(
    new win.MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 60, clientY: 130, button: 0 })
  );
  await sleep(400);

  let words = await store.listWords();
  const rec = words.find((w) => w.key === 'resilience');
  check('双击单词写入单词本', !!rec, rec ? 'count=' + rec.count : '无记录');
  if (rec) {
    const ctx = rec.contexts[0] || {};
    check('记录了所在句子', /resilience/.test(ctx.sentence || '') && ctx.sentence.length > 40, (ctx.sentence || '').slice(0, 80));
    check('记录了来源 URL / 标题', ctx.url === 'https://example.com/article' && ctx.title === 'PatternMark DOM test', (ctx.url || '') + ' | ' + (ctx.title || ''));
  }

  // ----------------------------------------------------------------
  // 2. 自动高亮
  // ----------------------------------------------------------------
  await win.PM.highlighter.refresh();
  await sleep(200);
  const marks = [...doc.querySelectorAll('.pm-hl-word')];
  check('单词入库后页面自动高亮', marks.length >= 2, marks.length + ' 处: ' + marks.map((m) => m.textContent).join(','));

  // ----------------------------------------------------------------
  // 3. 选中句子 -> 卡片 -> 保存句型
  // ----------------------------------------------------------------
  const p1 = doc.getElementById('p1');
  const p1Text = p1.textContent;
  const start = p1Text.indexOf('Not until');
  const end = p1Text.indexOf('improve') + 'improve'.length;
  const range = rangeInElement(p1, start, end);
  const sel = win.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  doc.dispatchEvent(new win.Event('selectionchange', { bubbles: true }));
  await sleep(700);

  const host = doc.getElementById('pm-root');
  const shadow = host && host.shadowRoot;
  const card = shadow && shadow.querySelector('.pm-card');
  check('选中句子后弹出翻译/句型卡片', !!card, card ? card.querySelector('.pm-title').textContent : '没有卡片');

  if (card) {
    const translation = card.querySelector('.pm-translation').textContent;
    const template = card.querySelector('.pm-template').value;
    check('译文非空（模拟数据）', translation.length > 5, translation.slice(0, 40));
    check('句型模板非空', template.length > 5, template);
    card.querySelector('.pm-btn.primary').click();
    await sleep(300);
    const patterns = await store.listPatterns();
    check('句型写入句型库', patterns.length === 1, patterns[0] ? patterns[0].template : '无');
    const example = patterns[0] && patterns[0].examples && patterns[0].examples[0];
    check('句型带例句与译文', !!example && !!example.sentence && !!example.translation, example ? example.sentence.slice(0, 50) : '');
  }

  // ----------------------------------------------------------------
  // 4. service worker 失联时的兜底队列
  // ----------------------------------------------------------------
  messageMode = 'dead';
  const idx = selectWord('failures');
  doc.getElementById('p1').dispatchEvent(
    new win.MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 300, clientY: 130, button: 0 })
  );
  await sleep(400);
  const pendingKeys = Object.keys(data).filter((k) => k.startsWith('pm:pending:'));
  check('消息失败时落入 pm:pending 兜底队列', pendingKeys.length === 1, pendingKeys.join(',') || '没有兜底记录');
  if (pendingKeys.length) {
    check('兜底记录内容完整', data[pendingKeys[0]].payload.word === 'failures', JSON.stringify(data[pendingKeys[0]].payload).slice(0, 90));
  }

  // 恢复消息 -> 补写
  messageMode = 'normal';
  const drained = await store.drainPending({
    word: (payload) => store.saveWord(payload),
    pattern: (payload) => store.savePattern(payload)
  });
  check('SW 恢复后补写兜底队列', drained.drained === 1, 'drained=' + drained.drained);
  words = await store.listWords();
  check('补写后单词出现在单词本里', words.some((w) => w.key === 'failures'), '共 ' + words.length + ' 个词');

  const failed = results.filter((r) => !r.ok);
  console.log('\n通过 ' + (results.length - failed.length) + ' / ' + results.length);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error('dom-smoke 运行出错:', err && (err.stack || err.message || String(err)), err);
  process.exitCode = 1;
});
