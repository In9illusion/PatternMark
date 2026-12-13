/**
 * PatternMark · 截图脚本（用于 README / Chrome Web Store 素材）
 *
 * 做的事情：
 *   1. 起一个本地 HTTP 服务：演示文章页 + 一个假的 OpenAI 兼容接口（让卡片显示真实译文）
 *   2. 用 Chrome for Testing 加载扩展，预置一些单词/句型（不靠模拟双击，截图更稳定）
 *   3. 依次截三张图：网页阅读（高亮 + 翻译卡片）、popup、PDF 阅读器
 *
 * 用法：
 *   CHROME_PATH="C:\path\to\chrome.exe" node tools/screenshots.mjs
 * 输出：docs/screenshots/*.png（2x 分辨率）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, '..');
const tmpDir = path.join(extDir, '_shots');
const outDir = path.join(extDir, 'docs', 'screenshots');
const CDP_PORT = 9411;
const HTTP_PORT = 9412;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  path.join(extDir, '..', '_tmp', 'cft', 'chrome-win64', 'chrome.exe'),
  'C:\\Program Files\\Google\\Chrome for Testing\\Application\\chrome.exe'
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => fs.existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 15000, interval = 200) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (_e) {
      /* retry */
    }
    await sleep(interval);
  }
  return last;
}

// ----------------------------------------------------------------------
// 演示内容
// ----------------------------------------------------------------------
const ARTICLE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>The Reading Room — Slow Reading</title>
<style>
  :root { color-scheme: light; }
  body { margin:0; background:#fbfaf7; color:#1f2328;
         font: 19px/1.85 "Iowan Old Style", "Palatino Linotype", Georgia, serif; }
  .wrap { max-width: 720px; margin: 0 auto; padding: 56px 24px 120px; }
  .kicker { font: 600 12px/1 system-ui, sans-serif; letter-spacing:.14em;
            text-transform: uppercase; color:#8a6d3b; }
  h1 { font-size: 40px; line-height: 1.2; margin: 14px 0 10px; letter-spacing: -0.01em; }
  .byline { font: 14px/1.6 system-ui, sans-serif; color:#6b7280; margin-bottom: 34px; }
  p { margin: 0 0 22px; }
  blockquote { margin: 30px 0; padding: 4px 0 4px 20px; border-left: 3px solid #d9c7a6;
               color:#4b5563; font-style: italic; }
  .foot { margin-top: 44px; font: 13px/1.6 system-ui, sans-serif; color:#9ca3af; }
</style></head>
<body><div class="wrap">
  <div class="kicker">Essays · Reading</div>
  <h1>Slow Reading in a Fast Feed</h1>
  <div class="byline">By A. Morgan · 6 min read</div>

  <p>The committee concluded that resilience is built through repeated small failures, and that
  patience matters more than raw speed when a text is genuinely difficult.</p>

  <p>Most of us were trained to read for volume: more articles, more tabs, more highlights.
  The habit feels productive, yet it leaves little behind. A page can be finished in four minutes
  and forgotten in forty.</p>

  <p>Not until we slow down do we notice how much of a sentence we were skipping.</p>

  <blockquote>Reading is not the act of moving your eyes across a page. It is the act of
  letting a sentence change the shape of your attention.</blockquote>

  <p>A useful practice is to keep a small record of what stopped you: a word you could not
  pronounce, a construction you had to reread, a perspective you had not considered before.
  The record does not need to be tidy. It needs to be yours.</p>

  <p>Over time, those fragments become a portrait of your reading. The vocabulary you collected,
  the patterns you noticed, the sentences you kept — they are a better archive of your thinking
  than any reading list.</p>

  <div class="foot">The Reading Room · a demo page for PatternMark screenshots</div>
</div></body></html>`;

const TRANSLATION_JSON = {
  translation: '直到我们放慢速度，才会发现自己在阅读一句话时跳过了多少内容。',
  pattern: {
    name: 'Not until … did 倒装',
    template: 'Not until + 时间/条件 + 助动词(did/does/do) + S + V',
    tip: '否定词 Not until 置于句首，主句要用部分倒装，把助动词提到主语前。'
  },
  segments: [
    { text: 'Not until', role: 'Conj' },
    { text: 'we', role: 'S' },
    { text: 'slow down', role: 'V' },
    { text: 'do', role: 'V' },
    { text: 'we', role: 'S' },
    { text: 'notice', role: 'V' },
    { text: 'how much of a sentence', role: 'O' },
    { text: 'we', role: 'S' },
    { text: 'were skipping.', role: 'V' }
  ]
};

const WORDS = [
  ['resilience', 'The committee concluded that resilience is built through repeated small failures.', 3, 'n. 韧性；恢复力', 'the ability to recover quickly'],
  ['patience', 'The committee concluded that resilience is built through repeated small failures.', 2, 'n. 耐心；忍耐力', 'the ability to wait calmly'],
  ['committee', 'The committee concluded that resilience is built through repeated small failures.', 1, 'n. 委员会', 'a group appointed to decide'],
  ['perspective', 'A perspective you had not considered before is worth writing down.', 1, 'n. 视角；观点', 'a way of viewing things'],
  ['pronounce', 'A word you could not pronounce, a construction you had to reread.', 1, 'v. 发音', 'to make the sound of a word']
];

// ----------------------------------------------------------------------
let server;
function startServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(ARTICLE);
        return;
      }
      if (url.pathname === '/pdf-source.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(ARTICLE);
        return;
      }
      if (url.pathname === '/demo.pdf') {
        const file = path.join(tmpDir, 'demo.pdf');
        if (!fs.existsSync(file)) {
          res.writeHead(404);
          res.end('no pdf');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.end(fs.readFileSync(file));
        return;
      }
      if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          let payload = {};
          try {
            payload = JSON.parse(body);
          } catch (_err) {
            payload = {};
          }
          const userMsg = ((payload.messages || []).find((m) => m.role === 'user') || {}).content || '';

          // 批量补释义请求：user 里是 {"words":[...]}
          if (userMsg.includes('"words"')) {
            let words = [];
            try {
              words = (JSON.parse(userMsg).words || []);
            } catch (_err) {
              words = [];
            }
            const meanings = words.map((w) => ({
              word: w.word,
              zh: 'n. 示例释义',
              en: 'demo definition'
            }));
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                choices: [{ message: { role: 'assistant', content: JSON.stringify({ meanings }) } }]
              })
            );
            return;
          }

          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'demo',
              object: 'chat.completion',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: JSON.stringify(TRANSLATION_JSON) }
                }
              ]
            })
          );
        });
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    server.listen(HTTP_PORT, '127.0.0.1', resolve);
  });
}

// ----------------------------------------------------------------------
class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP timeout')), 10000);
      this.ws.addEventListener('open', () => {
        clearTimeout(t);
        res();
      });
      this.ws.addEventListener('error', () => {
        clearTimeout(t);
        rej(new Error('CDP error'));
      });
    });
    this.ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
}

// ----------------------------------------------------------------------
async function main() {
  if (!CHROME) {
    console.error('找不到 Chrome for Testing，请设置 CHROME_PATH');
    process.exit(1);
  }
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  const profile = path.join(tmpDir, 'profile');
  fs.rmSync(profile, { recursive: true, force: true });

  await startServer();

  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--remote-debugging-port=' + CDP_PORT,
      '--remote-allow-origins=*',
      '--user-data-dir=' + profile,
      '--disable-extensions-except=' + extDir,
      '--load-extension=' + extDir,
      '--no-first-run',
      '--no-default-browser-check',
      '--force-device-scale-factor=2',
      '--window-size=1520,940',
      'about:blank'
    ],
    { stdio: 'ignore', windowsHide: true }
  );

  const wsUrl = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    return r.ok ? (await r.json()).webSocketDebuggerUrl : null;
  }, 20000);
  const cdp = new CDP(wsUrl);
  await cdp.connect();

  const extId = await waitFor(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes('service-worker.js'));
    return sw ? new URL(sw.url).host : null;
  }, 15000);
  if (!extId) throw new Error('扩展未加载');
  const extBase = `chrome-extension://${extId}`;

  async function open(url, width, height) {
    const { targetId } = await cdp.send('Target.createTarget', { url });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false }, sessionId);
    return { targetId, sessionId };
  }

  const evaluate = async (sessionId, expression) => {
    const res = await cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      sessionId
    );
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails.exception || res.exceptionDetails));
    return res.result ? res.result.value : undefined;
  };

  const shoot = async (sessionId, name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId);
    const file = path.join(outDir, name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log('shot ->', file);
  };

  // ---- 1. 预置数据（用 popup 页面里的 PM API 计算句型正则）----------
  const seed = await open(extBase + '/src/ui/popup.html', 400, 620);
  await waitFor(async () => evaluate(seed.sessionId, 'typeof PM !== "undefined" && !!PM.patterns'), 8000);

  const baseTime = Date.now();
  const wordsMap = {};
  WORDS.forEach(([word, sentence, count, zh, en], index) => {
    const key = word.toLowerCase();
    wordsMap[key] = {
      key,
      word,
      count,
      meaning: { zh, en, ts: baseTime },
      createdAt: baseTime - index * 1000,
      updatedAt: baseTime - index * 1000,
      lastUrl: `http://127.0.0.1:${HTTP_PORT}/`,
      lastTitle: 'The Reading Room — Slow Reading',
      contexts: [
        {
          sentence,
          url: `http://127.0.0.1:${HTTP_PORT}/`,
          title: 'The Reading Room — Slow Reading',
          ts: baseTime - index * 1000,
          source: 'block'
        }
      ]
    };
  });

  const patternSrc = await evaluate(
    seed.sessionId,
    `(() => {
      const p = PM.patterns.extract('Not until we slow down do we notice how much we skip.');
      return { src: p.src, flags: p.flags };
    })()`
  );

  const patternsMap = {
    'demo-not-until': {
      id: 'demo-not-until',
      template: 'Not until + 时间/条件 + 助动词(did/does/do) + S + V',
      name: 'Not until … did 倒装',
      tip: '否定词 Not until 置于句首，主句要用部分倒装，把助动词提到主语前。',
      src: patternSrc.src,
      flags: patternSrc.flags,
      confidence: 0.95,
      provider: 'custom',
      createdAt: baseTime,
      updatedAt: baseTime,
      edited: false,
      examples: [
        {
          sentence: 'Not until we slow down do we notice how much of a sentence we were skipping.',
          translation: '直到我们放慢速度，才会发现自己在阅读一句话时跳过了多少内容。',
          url: `http://127.0.0.1:${HTTP_PORT}/`,
          title: 'The Reading Room — Slow Reading',
          ts: baseTime
        }
      ]
    }
  };

  const settings = {
    provider: 'custom',
    apiBaseUrl: `http://127.0.0.1:${HTTP_PORT}/v1`,
    apiModel: 'demo',
    apiKey: 'demo',
    autoTranslateSelection: true,
    highlightWords: true,
    highlightPatterns: true
  };

  await evaluate(
    seed.sessionId,
    `chrome.storage.local.set(${JSON.stringify({
      'pm:words': wordsMap,
      'pm:patterns': patternsMap,
      'pm:settings': settings
    })}).then(() => true)`
  );
  await cdp.send('Target.closeTarget', { targetId: seed.targetId });
  await sleep(400);

  // ---- 2. 网页阅读：高亮 + 翻译卡片 ---------------------------------
  const page = await open(`http://127.0.0.1:${HTTP_PORT}/`, 1700, 1062);
  await waitFor(async () => evaluate(page.sessionId, "document.documentElement.getAttribute('data-pm-ready')"), 12000);
  await waitFor(async () => evaluate(page.sessionId, "document.querySelectorAll('.pm-hl-word').length >= 4"), 12000);
  await sleep(600);

  // 选中 Not until 那一句（高亮会拆分文本节点，用 TreeWalker 定位）
  await evaluate(
    page.sessionId,
    `(() => {
      const p = [...document.querySelectorAll('p')].find((el) => el.textContent.includes('Not until'));
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const start = p.textContent.indexOf('Not until');
      const end = p.textContent.indexOf('skipping') + 'skipping'.length;
      let acc = 0, sn = null, so = 0, en = null, eo = 0, n;
      while ((n = walker.nextNode())) {
        const len = n.data.length;
        if (!sn && start >= acc && start <= acc + len) { sn = n; so = start - acc; }
        if (sn && end <= acc + len) { en = n; eo = end - acc; break; }
        acc += len;
      }
      const r = document.createRange();
      r.setStart(sn, so);
      r.setEnd(en, eo);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));
      return true;
    })()`
  );

  await waitFor(
    async () =>
      evaluate(
        page.sessionId,
        `(() => {
          const root = document.getElementById('pm-root');
          const card = root && root.shadowRoot && root.shadowRoot.querySelector('.pm-card');
          if (!card) return false;
          const t = card.querySelector('.pm-translation');
          return !!(t && !t.classList.contains('loading') && t.textContent.length > 10);
        })()`
      ),
    20000
  );

  // 截图时把卡片固定到右侧留白区，避免盖住正文
  await evaluate(
    page.sessionId,
    `(() => {
      const card = document.getElementById('pm-root').shadowRoot.querySelector('.pm-card');
      const w = card.offsetWidth || 372;
      card.style.transition = 'none';
      card.style.left = (window.innerWidth - w - 44) + 'px';
      card.style.top = '190px';
      return true;
    })()`
  );
  await sleep(900);
  await shoot(page.sessionId, 'reading.png');

  // ---- 3. popup ------------------------------------------------------
  const popup = await open(extBase + '/src/ui/popup.html', 400, 620);
  await waitFor(async () => evaluate(popup.sessionId, "document.querySelectorAll('#word-list .item').length >= 5"), 12000);
  await sleep(700);
  await shoot(popup.sessionId, 'popup.png');

  // ---- 3.5 导出练习册页面 -------------------------------------------
  const exporter = await open(extBase + '/src/ui/export.html', 900, 1200);
  await waitFor(async () => evaluate(exporter.sessionId, "document.querySelectorAll('#rows .row').length >= 5"), 12000);
  await sleep(600);
  await shoot(exporter.sessionId, 'export.png');

  // ---- 3.6 验证弹窗列表真的能滚动（塞 20 个词后检查 scrollHeight）----
  const bulk = {};
  for (let i = 0; i < 20; i += 1) {
    bulk['demo' + i] = {
      key: 'demo' + i,
      word: 'demo' + i,
      count: 1,
      createdAt: baseTime,
      updatedAt: baseTime,
      contexts: [{ sentence: 'demo sentence ' + i, url: 'https://example.com', title: 'demo', ts: baseTime }]
    };
  }
  await evaluate(
    popup.sessionId,
    `chrome.storage.local.get('pm:words').then((d) => chrome.storage.local.set({
      'pm:words': Object.assign({}, d['pm:words'] || {}, ${JSON.stringify(bulk)})
    })).then(() => true)`
  );
  await cdp.send('Page.reload', {}, popup.sessionId);
  await sleep(1000);
  const scrollInfo = await evaluate(
    popup.sessionId,
    `(() => {
      const list = document.querySelector('.list');
      if (!list) return null;
      const style = getComputedStyle(list);
      return {
        clientHeight: list.clientHeight,
        scrollHeight: list.scrollHeight,
        overflowY: style.overflowY,
        canScroll: list.scrollHeight > list.clientHeight
      };
    })()`
  );
  console.log('popup list scroll:', JSON.stringify(scrollInfo));

  // ---- 3.7 验证设置页的「批量补释义」入口 ---------------------------
  const settingsProbe = await evaluate(
    popup.sessionId,
    `(() => {
      const tab = document.querySelector('.tab[data-tab="settings"]');
      if (tab) tab.click();
      const hint = document.getElementById('meaning-hint');
      const btn = document.getElementById('s-backfill');
      return { hint: hint && hint.textContent, disabled: btn && btn.disabled };
    })()`
  );
  console.log('settings meaning:', JSON.stringify(settingsProbe));

  // 点一下「补全缺失释义」，验证批量补全链路
  if (settingsProbe && settingsProbe.disabled === false) {
    await evaluate(popup.sessionId, `(document.getElementById('s-backfill').click(), true)`);
    const after = await waitFor(async () => {
      const text = await evaluate(
        popup.sessionId,
        `(document.getElementById('meaning-hint') || {}).textContent || ''`
      );
      return /全部|完成/.test(text) ? text : null;
    }, 30000, 500);
    console.log('backfill result:', JSON.stringify(after));
  }

  // ---- 4. PDF 阅读器 -------------------------------------------------
  const printTarget = await open(`http://127.0.0.1:${HTTP_PORT}/pdf-source.html`, 900, 1200);
  const pdfData = await cdp.send('Page.printToPDF', { printBackground: true, format: 'A4' }, printTarget.sessionId);
  fs.writeFileSync(path.join(tmpDir, 'demo.pdf'), Buffer.from(pdfData.data, 'base64'));
  await cdp.send('Target.closeTarget', { targetId: printTarget.targetId });

  const pdfUrl = `http://127.0.0.1:${HTTP_PORT}/demo.pdf`;
  const viewer = await open(extBase + '/src/pdf/pdf-viewer.html?file=' + encodeURIComponent(pdfUrl), 1160, 820);
  await waitFor(async () => evaluate(viewer.sessionId, "document.querySelectorAll('.textLayer span').length > 10"), 25000);
  await waitFor(async () => evaluate(viewer.sessionId, "document.querySelectorAll('.pm-pdf-hl').length > 0"), 15000);
  await sleep(900);
  await shoot(viewer.sessionId, 'pdf.png');

  cdp.ws.close();
  chrome.kill();
  server.close();
  console.log('\n完成：docs/screenshots/{reading,popup,pdf}.png');
}

main().catch((err) => {
  console.error('截图失败:', err);
  process.exitCode = 1;
});
