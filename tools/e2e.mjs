/**
 * PatternMark 端到端冒烟测试（真实 Chrome + 真实扩展 + CDP）
 *
 * 覆盖：
 *   1. 扩展能被 Chrome 加载（service worker 起来）
 *   2. 双击网页上的单词 -> chrome.storage.local 里出现记录（含所在句子）
 *   3. 双击后页面出现已学单词高亮
 *   4. 选中句子 -> 弹出翻译/句型卡片 -> 点保存 -> 句型库出现记录
 *   5. 内置 PDF.js 阅读器：打开 PDF、渲染文字层、双击取词保存
 *
 * 运行： node tools/e2e.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, '..');
const tmpDir = path.join(extDir, '_e2e');
const PORT = 9311;
const HTTP_PORT = 9312;

/**
 * 注意：Chrome 137+ 的正式版（Branded Chrome）已经禁止用 --load-extension 加载未打包扩展，
 * 会打印 "--disable-extensions-except is not allowed in Google Chrome, ignoring."。
 * 想自动化跑这个脚本，请用 Chrome for Testing / Chromium：
 *   https://googlechromelabs.github.io/chrome-for-testing/
 * 或者用 CHROME_PATH 环境变量指向 chrome.exe。
 */
const CANDIDATES = [
  process.env.CHROME_PATH,
  path.join(extDir, '..', '_tmp', 'cft', 'chrome-win64', 'chrome.exe'),
  'C:\\Program Files\\Google\\Chrome for Testing\\Application\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].filter(Boolean);
const CHROME = CANDIDATES.find((p) => fs.existsSync(p)) || CANDIDATES[CANDIDATES.length - 1];

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  ->  ' + detail : ''));
  return ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout = 8000, interval = 150) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (_err) {
      /* keep polling */
    }
    await sleep(interval);
  }
  return last;
}

// ----------------------------------------------------------------------
// 极简 CDP 客户端
// ----------------------------------------------------------------------
class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 10000);
      this.ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.addEventListener('error', (event) => {
        clearTimeout(timer);
        reject(new Error('CDP 连接失败: ' + (event.message || 'error')));
      });
    });
    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch (_err) {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message + ' (' + msg.error.code + ')'));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const key = msg.method + '|' + (msg.sessionId || '');
        const list = this.handlers.get(key) || [];
        list.forEach((fn) => fn(msg.params || {}));
      }
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, handler, sessionId = undefined) {
    const key = method + '|' + (sessionId || '');
    const list = this.handlers.get(key) || [];
    list.push(handler);
    this.handlers.set(key, list);
  }

  close() {
    try {
      this.ws.close();
    } catch (_err) {
      /* ignore */
    }
  }
}

// ----------------------------------------------------------------------
// 本地静态服务器 + 测试页面 + 测试 PDF
// ----------------------------------------------------------------------
const TEST_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>PatternMark E2E</title>
<style>body{font:18px/1.8 Georgia,serif;max-width:760px;margin:40px auto;padding:0 20px;color:#111}</style>
</head><body>
<h1>Reading test page</h1>
<p id="p1">The scientist explained that resilience is built through repeated small failures, and that Not until we accept this can we improve.</p>
<p id="p2">Resilience matters when the work gets hard.</p>
<p id="p3">Ordinary filler sentence without any saved vocabulary in it.</p>
</body></html>`;

const PDF_SOURCE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"></head><body style="font:16px/1.9 Georgia,serif;padding:48px">
<h1>PatternMark PDF test</h1>
<p>The committee concluded that resilience and patience matter more than raw talent.</p>
<p>Not until the final report was published did the public understand the scale of the problem.</p>
</body></html>`;

let server;
function startServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(TEST_HTML);
        return;
      }
      if (url.pathname === '/pdf-source.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(PDF_SOURCE_HTML);
        return;
      }
      if (url.pathname === '/test.pdf') {
        const file = path.join(tmpDir, 'test.pdf');
        if (!fs.existsSync(file)) {
          res.writeHead(404);
          res.end('no pdf');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.end(fs.readFileSync(file));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    server.listen(HTTP_PORT, '127.0.0.1', () => resolve());
  });
}

// ----------------------------------------------------------------------
// 主流程
// ----------------------------------------------------------------------
async function main() {
  fs.mkdirSync(tmpDir, { recursive: true });
  const profile = path.join(tmpDir, 'profile');
  fs.rmSync(profile, { recursive: true, force: true });

  await startServer();
  const pageUrl = `http://127.0.0.1:${HTTP_PORT}/`;

  console.log('启动 Chrome…', CHROME);
  if (/Google\\Chrome\\Application/i.test(CHROME)) {
    console.log('提示：正式版 Chrome 137+ 不允许 --load-extension，若下面找不到 service worker，请改用 Chrome for Testing。');
  }
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--remote-debugging-port=' + PORT,
      '--remote-allow-origins=*',
      '--user-data-dir=' + profile,
      '--disable-extensions-except=' + extDir,
      '--load-extension=' + extDir,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=DialMediaRouteProvider',
      '--window-size=1280,900',
      'about:blank'
    ],
    { stdio: 'ignore', windowsHide: true }
  );

  let cdp;
  try {
    const version = await waitFor(async () => {
      const resp = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      return resp.ok ? resp.json() : null;
    }, 20000, 300);
    if (!version) throw new Error('Chrome 的调试端口没有起来');
    cdp = new CDP(version.webSocketDebuggerUrl);
    await cdp.connect();

    // 1. 扩展是否加载：service worker target 的 URL 里带扩展 id
    const extId = await waitFor(async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const sw = targetInfos.find(
        (t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://') && t.url.includes('service-worker.js')
      );
      return sw ? new URL(sw.url).host : null;
    }, 15000, 300);

    check('扩展被 Chrome 加载（service worker 运行中）', !!extId, extId || '未找到 service worker');
    if (!extId) throw new Error('扩展没有加载，后续测试无法继续');
    const extBase = `chrome-extension://${extId}`;

    // 打开测试页
    const { targetId } = await cdp.send('Target.createTarget', { url: pageUrl });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);

    const evaluate = async (expression) => {
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true, userGesture: true },
        sessionId
      );
      if (res.exceptionDetails) {
        throw new Error('页面执行出错: ' + JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
      }
      return res.result ? res.result.value : undefined;
    };

    await waitFor(() => evaluate("document.readyState === 'complete'"), 15000);
    const ready = await waitFor(() => evaluate("document.documentElement.getAttribute('data-pm-ready')"), 10000);
    check('content script 注入成功（data-pm-ready）', !!ready, ready || '');

    // 2. 双击 "resilience"
    const point = await evaluate(`(() => {
      const p = document.getElementById('p1');
      const node = p.firstChild;
      const idx = p.textContent.indexOf('resilience');
      const r = document.createRange();
      r.setStart(node, idx); r.setEnd(node, idx + 'resilience'.length);
      const box = r.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`);

    const dblclick = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 }, sessionId);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 }, sessionId);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 2, buttons: 1 }, sessionId);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 2, buttons: 0 }, sessionId);
    };
    await dblclick(point.x, point.y);
    await sleep(900);

    // 3. 读 storage 验证
    const storageProbe = async (expr) => {
      const { targetId: probeId } = await cdp.send('Target.createTarget', { url: extBase + '/src/ui/popup.html' });
      const { sessionId: probeSession } = await cdp.send('Target.attachToTarget', { targetId: probeId, flatten: true });
      await cdp.send('Runtime.enable', {}, probeSession);
      await waitFor(async () => {
        const r = await cdp.send('Runtime.evaluate', { expression: 'typeof chrome !== "undefined" && !!chrome.storage', returnByValue: true }, probeSession);
        return r.result && r.result.value;
      }, 8000);
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression: expr, awaitPromise: true, returnByValue: true },
        probeSession
      );
      await cdp.send('Target.closeTarget', { targetId: probeId });
      if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
      return res.result ? res.result.value : undefined;
    };

    const words = await storageProbe('chrome.storage.local.get("pm:words").then(d => d["pm:words"] || {})');
    const saved = words && words.resilience;
    check('双击单词已写入 chrome.storage.local', !!saved, saved ? 'count=' + saved.count : '没有记录');
    if (saved) {
      const ctx = saved.contexts && saved.contexts[0];
      check('记录了所在句子（包含目标词且是整句）', !!ctx && /resilience/.test(ctx.sentence) && ctx.sentence.length > 30, ctx ? ctx.sentence.slice(0, 80) : '');
      check('记录了来源 URL 和页面标题', ctx.url === pageUrl && ctx.title === 'PatternMark E2E', (ctx.url || '') + ' | ' + (ctx.title || ''));
    }

    // 4. 高亮
    const highlight = await waitFor(async () => {
      const info = await evaluate(`(() => {
        const spans = [...document.querySelectorAll('.pm-hl-word')];
        return { count: spans.length, text: spans.map(s => s.textContent).join(','), key: spans[0] && spans[0].getAttribute('data-pm-key') };
      })()`);
      return info && info.count > 0 ? info : null;
    }, 6000);
    check('已学单词在页面上被高亮', !!highlight, highlight ? highlight.count + ' 处: ' + highlight.text : '没有高亮');

    // 5. 选中句子 -> 翻译卡片（注意：高亮已经拆分了文本节点，不能假设 p.firstChild）
    await evaluate(`(() => {
      const p = document.getElementById('p1');
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const start = p.textContent.indexOf('Not until');
      const end = p.textContent.indexOf('improve') + 'improve'.length;
      let acc = 0, startNode = null, startOff = 0, endNode = null, endOff = 0, n;
      while ((n = walker.nextNode())) {
        const len = n.data.length;
        if (!startNode && start >= acc && start <= acc + len) { startNode = n; startOff = start - acc; }
        if (startNode && end <= acc + len) { endNode = n; endOff = end - acc; break; }
        acc += len;
      }
      const r = document.createRange();
      r.setStart(startNode, startOff);
      r.setEnd(endNode, endOff);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
      return { start, end };
    })()`);

    const card = await waitFor(async () => {
      const info = await evaluate(`(() => {
        const host = document.getElementById('pm-root');
        const root = host && host.shadowRoot;
        const card = root && root.querySelector('.pm-card');
        if (!card) return null;
        return {
          translation: (card.querySelector('.pm-translation') || {}).textContent || '',
          template: (card.querySelector('.pm-template') || {}).value || '',
          title: (card.querySelector('.pm-title') || {}).textContent || '',
          loading: !!card.querySelector('.pm-translation.loading')
        };
      })()`);
      return info && !info.loading && info.translation ? info : null;
    }, 12000);

    check('选中句子后弹出翻译/句型卡片', !!card, card ? card.title : '没有卡片');
    if (card) {
      check('译文非空（模拟数据亦可）', card.translation.length > 5, card.translation.slice(0, 50));
      check('句型模板非空', card.template.length > 5, card.template);
    }

    // 保存句型
    await evaluate(`(() => {
      const host = document.getElementById('pm-root');
      const btn = host.shadowRoot.querySelector('.pm-btn.primary');
      if (btn) btn.click();
      return true;
    })()`);
    await sleep(800);
    const patterns = await storageProbe('chrome.storage.local.get("pm:patterns").then(d => d["pm:patterns"] || {})');
    const patternList = Object.values(patterns || {});
    check('句型已写入句型库', patternList.length > 0, patternList.length ? patternList[0].template : '');
    if (patternList[0]) {
      check('句型记录了例句与译文', !!(patternList[0].examples && patternList[0].examples[0] && patternList[0].examples[0].translation), '');
    }

    // 4.5 已学句型 -> 页面上标记相似结构
    const patternMarks = await waitFor(async () => {
      const info = await evaluate(`(() => {
        const spans = [...document.querySelectorAll('.pm-hl-pattern')];
        return { count: spans.length, text: spans.map(s => s.textContent.trim()).join(' | ') };
      })()`);
      return info && info.count > 0 ? info : null;
    }, 8000);
    check('已学句型在页面上标记出相似结构', !!patternMarks, patternMarks ? patternMarks.count + ' 处: ' + patternMarks.text : '没有标记');

    // 4.6 popup 页面能正常渲染
    const { targetId: popupId } = await cdp.send('Target.createTarget', { url: extBase + '/src/ui/popup.html' });
    const { sessionId: popupSession } = await cdp.send('Target.attachToTarget', { targetId: popupId, flatten: true });
    await cdp.send('Runtime.enable', {}, popupSession);
    const popupErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      popupErrors.push(params.exceptionDetails && params.exceptionDetails.exception
        ? params.exceptionDetails.exception.description : 'unknown');
    }, popupSession);
    const popupState = await waitFor(async () => {
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression: `(() => ({
          stats: document.getElementById('stats').textContent,
          words: document.querySelectorAll('#word-list .item').length,
          firstWord: (document.querySelector('#word-list .item-word') || {}).textContent || '',
          tabs: document.querySelectorAll('.tab').length
        }))()`, returnByValue: true
      }, popupSession);
      const value = res.result && res.result.value;
      return value && /个单词/.test(value.stats) ? value : null;
    }, 10000);
    check('popup 正常渲染单词本', !!popupState, popupState ? popupState.stats + ', 列表 ' + popupState.words + ' 条, 首个: ' + popupState.firstWord : '渲染失败');
    check('popup 无未捕获异常', popupErrors.length === 0, popupErrors.join(' | ') || '干净');
    await cdp.send('Target.closeTarget', { targetId: popupId });

    // 6. 生成 PDF 并测试内置阅读器
    const printTarget = await cdp.send('Target.createTarget', { url: `http://127.0.0.1:${HTTP_PORT}/pdf-source.html` });
    const printSession = (await cdp.send('Target.attachToTarget', { targetId: printTarget.targetId, flatten: true })).sessionId;
    await cdp.send('Page.enable', {}, printSession);
    await waitFor(async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: "document.readyState === 'complete'", returnByValue: true }, printSession);
      return r.result && r.result.value;
    }, 10000);
    const pdfData = await cdp.send('Page.printToPDF', { printBackground: true, format: 'A4' }, printSession);
    fs.writeFileSync(path.join(tmpDir, 'test.pdf'), Buffer.from(pdfData.data, 'base64'));
    await cdp.send('Target.closeTarget', { targetId: printTarget.targetId });
    check('测试 PDF 已生成', fs.existsSync(path.join(tmpDir, 'test.pdf')), path.join(tmpDir, 'test.pdf'));

    const pdfUrl = `http://127.0.0.1:${HTTP_PORT}/test.pdf`;
    const viewerUrl = extBase + '/src/pdf/pdf-viewer.html?file=' + encodeURIComponent(pdfUrl);
    const { targetId: vId } = await cdp.send('Target.createTarget', { url: viewerUrl });
    const { sessionId: vSession } = await cdp.send('Target.attachToTarget', { targetId: vId, flatten: true });
    await cdp.send('Page.enable', {}, vSession);
    await cdp.send('Runtime.enable', {}, vSession);

    const veval = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, vSession);
      if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
      return res.result ? res.result.value : undefined;
    };
    const pageErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageErrors.push(params.exceptionDetails && params.exceptionDetails.exception
        ? params.exceptionDetails.exception.description : 'unknown');
    }, vSession);

    const viewerReady = await waitFor(async () => {
      const state = await veval(`(() => {
        const errorText = document.getElementById('pm-loading').classList.contains('error')
          ? document.getElementById('pm-loading-text').textContent : '';
        return {
          error: errorText,
          pages: document.querySelectorAll('.page').length,
          spans: document.querySelectorAll('.textLayer span').length,
          text: (document.querySelector('.textLayer') || {}).textContent || ''
        };
      })()`);
      if (state && state.error) throw new Error('PDF 阅读器报错: ' + state.error);
      return state && state.pages > 0 && state.spans > 3 ? state : null;
    }, 25000);

    check('PDF.js 阅读器渲染出页面与文字层', !!viewerReady, viewerReady ? 'pages=' + viewerReady.pages + ' spans=' + viewerReady.spans : '渲染失败');

    if (viewerReady) {
      const indexProbe = await veval(`(() => {
        const page = document.querySelector('.page');
        const idx = window.PM.pdf.buildIndex(page);
        const spans = [...page.querySelectorAll('.textLayer span')].slice(0, 6).map(s => ({
          t: s.textContent.slice(0, 24),
          ot: s.offsetTop, ol: s.offsetLeft,
          parent: s.parentElement && s.parentElement.className,
          op: s.offsetParent && s.offsetParent.className
        }));
        return { text: idx ? idx.text.slice(0, 160) : null, spans };
      })()`);
      console.log('    [pdf index]', JSON.stringify(indexProbe));
      // 等文字层完成布局（字体加载前 span 的 rect 可能是 0），再用 Range 取「单词」的精确矩形
      const wordPoint = await waitFor(async () => {
        const point = await veval(`(() => {
          const spans = [...document.querySelectorAll('.textLayer span')];
          const target = spans.find(s => /resilience/.test(s.textContent) && s.getBoundingClientRect().width > 2);
          if (!target || !target.firstChild) return null;
          const i = target.textContent.indexOf('resilience');
          const range = document.createRange();
          range.setStart(target.firstChild, i);
          range.setEnd(target.firstChild, i + 'resilience'.length);
          const box = range.getBoundingClientRect();
          if (!box || box.width < 2 || box.height < 2) return null;
          return { x: box.left + box.width / 2, y: box.top + box.height / 2, text: target.textContent };
        })()`);
        return point;
      }, 15000, 300);
      check('PDF 文字层能找到目标词', !!wordPoint, wordPoint ? wordPoint.text : '没找到');
      if (!wordPoint) {
        const dump = await veval(`(() => {
          const spans = [...document.querySelectorAll('.textLayer span')];
          return { count: spans.length, items: spans.slice(0, 10).map(s => {
            const r = s.getBoundingClientRect();
            const parent = s.parentElement;
            return { t: s.textContent.slice(0, 40), w: Math.round(r.width), h: Math.round(r.height),
              parent: parent ? parent.tagName + '.' + (parent.className || '') : null,
              layer: parent && parent.parentElement ? parent.parentElement.className : null };
          }) };
        })()`);
        console.log('    [pdf spans dump]', JSON.stringify(dump));
      }

      if (wordPoint) {
        const probe = await veval(`(() => {
          const x = ${wordPoint.x}, y = ${wordPoint.y};
          const el = document.elementFromPoint(x, y);
          const caret = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
          let caretText = null;
          if (caret && caret.offsetNode) {
            caretText = caret.offsetNode.nodeType === 3
              ? caret.offsetNode.data.slice(Math.max(0, caret.offset - 12), caret.offset + 12)
              : caret.offsetNode.nodeName;
          }
          return {
            ready: document.documentElement.getAttribute('data-pm-ready'),
            hasContent: !!(window.PM && window.PM.content),
            el: el ? el.tagName + '.' + (el.className || '') : null,
            caretText
          };
        })()`);
        console.log('    [pdf probe]', JSON.stringify(probe));
        console.log('    [pdf point]', JSON.stringify({ x: wordPoint.x, y: wordPoint.y }));

        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: wordPoint.x, y: wordPoint.y, button: 'left', clickCount: 1, buttons: 1 }, vSession);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: wordPoint.x, y: wordPoint.y, button: 'left', clickCount: 1, buttons: 0 }, vSession);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: wordPoint.x, y: wordPoint.y, button: 'left', clickCount: 2, buttons: 1 }, vSession);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: wordPoint.x, y: wordPoint.y, button: 'left', clickCount: 2, buttons: 0 }, vSession);
        await sleep(1200);

        const after = await veval(`(() => {
          const host = document.getElementById('pm-root');
          return {
            selection: String(window.getSelection()),
            toasts: host && host.shadowRoot ? host.shadowRoot.querySelectorAll('.pm-toast').length : -1,
            stats: window.PM && window.PM.content ? window.PM.content.state.stats : null
          };
        })()`);
        console.log('    [pdf after dblclick]', JSON.stringify(after));
        if (pageErrors.length) console.log('    [pdf page errors]', pageErrors.join(' | '));

        const words2 = await storageProbe('chrome.storage.local.get("pm:words").then(d => d["pm:words"] || {})');
        const pdfWord = words2 && words2.resilience;
        check('PDF 里双击也能存词（count 增加）', !!pdfWord && pdfWord.count >= 2, pdfWord ? 'count=' + pdfWord.count : '没有记录');
        if (pdfWord && pdfWord.contexts && pdfWord.contexts[0]) {
          check('PDF 例句来自页面文字层', /resilience/.test(pdfWord.contexts[0].sentence), pdfWord.contexts[0].sentence.slice(0, 90));
        }
        const overlays = await veval("document.querySelectorAll('.pm-pdf-hl').length");
        check('PDF 已学单词有高亮覆盖层', overlays > 0, overlays + ' 个色块');
      }
    }

    // 7. 诊断日志（没有 handler 崩溃）
    const diag = await storageProbe('chrome.storage.local.get("pm:diag").then(d => d["pm:diag"] || [])');
    const errors = (diag || []).filter((d) => d && /error|fail/i.test(d.kind || ''));
    check('诊断日志里没有写入/处理失败', errors.length === 0, errors.map((e) => e.kind + ':' + (e.error || '')).join(' | ') || '干净');

    await cdp.send('Target.closeTarget', { targetId });
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    if (server) server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n通过 ' + (results.length - failed.length) + ' / ' + results.length);
  if (failed.length) {
    console.log('失败项：');
    failed.forEach((f) => console.log(' - ' + f.name + (f.detail ? ' -> ' + f.detail : '')));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('E2E 运行出错:', err);
  process.exitCode = 1;
});
