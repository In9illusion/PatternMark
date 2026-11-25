# PDF 方案说明：Chrome 原生查看器 vs 内置 PDF.js 阅读器

## 1. 硬结论

**无法向 Chrome 内置 PDF 查看器注入 content script。** 报 `Invalid scheme` 是预期行为，不是写法问题。

原因有三层，任何一层都足以否掉这条路：

1. **Match pattern 的 scheme 白名单**：`content_scripts.matches`、`chrome.scripting.executeScript({target:{url}})`、`tabs.query({url})` 都只接受 `http:`、`https:`、`file:`（MV3 的 `file:` 还需用户勾选「允许访问文件网址」）、`ftp:`。`chrome-extension://` 不在其中，所以直接抛 `Invalid scheme`。
2. **扩展隔离模型**：内置查看器的页面地址是
   `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html?file=<PDF>`，
   它属于 Chrome 的**组件扩展**。Chrome 不允许一个扩展向另一个扩展的页面注入脚本或读取 DOM（否则任何扩展都能偷别的扩展的密码库页面）。
3. **渲染方式**：即使能注入，PDF 内容在 `<embed>`/`<pdf-viewer>` 的 Shadow DOM 里由 PDFium 渲染，选中文本的事件也不走普通 DOM 事件流。

网上一些「注入 PDF 查看器」的代码，通常是：

- 匹配 `*://*/*.pdf`（**PDF 的实际地址**，不是查看器地址）—— 这只能命中用户直接下载/内嵌的 PDF 场景，Chrome 一旦用内置查看器打开，页面就是 `chrome-extension://…`，仍然注入不了；
- 或者是老版本 Chrome（PDF 插件还在用 NPAPI/PPAPI 插件的年代）的遗物；
- 或者是用 `chrome.debugger` 之类的重手段（需要用户看到「正在调试此浏览器」的警告条，不适合日常使用）。

---

## 2. 三种可行路线

### A. 内置 PDF.js 阅读器（本项目默认方案，完整体验）

把 `.pdf` 导航接管到扩展自己的页面，阅读器是**扩展页面**，于是 content script 的全部能力（双击取词、选区、翻译卡片、storage、消息）都能直接用。

实现要点：

1. **接管**（`src/background/service-worker.js`）：
   ```js
   chrome.webNavigation.onCommitted.addListener(async (details) => {
     if (details.frameId !== 0) return;
     if (!/^https?:|^file:/i.test(details.url)) return;
     if (!/\.pdf(?:[?#]|$)/i.test(details.url)) return;
     const settings = await getSettings();
     if (!settings.pdfTakeover) return;
     await chrome.tabs.update(details.tabId, {
       url: chrome.runtime.getURL('src/pdf/pdf-viewer.html') + '?file=' + encodeURIComponent(details.url)
     });
   });
   ```
   用 `Map<tabId, ts>` 做 3 秒冷却，防止和用户手动返回形成来回跳转。设置里可关闭；`.pdf` 后缀判断不到的情况（如 `?id=123`）仍走原生查看器。

2. **加载 PDF**（`src/pdf/pdf-viewer.js`）：pdfjs-dist 4.10.38 已内置在 `vendor/pdfjs/`（不联网、不违反 MV3 远程代码限制）。
   ```js
   import * as pdfjsLib from '../../vendor/pdfjs/build/pdf.mjs';
   globalThis.pdfjsLib = pdfjsLib;              // 官方 viewer 组件从这个全局变量取核心库
   const { EventBus, PDFViewer, PDFLinkService } = await import('../../vendor/pdfjs/web/pdf_viewer.mjs');

   pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/build/pdf.worker.mjs');
   const pdf = await pdfjsLib.getDocument({
     url: file,
     cMapUrl: chrome.runtime.getURL('vendor/pdfjs/cmaps/'),
     cMapPacked: true,
     standardFontDataUrl: chrome.runtime.getURL('vendor/pdfjs/standard_fonts/'),
     isEvalSupported: false       // ← MV3 CSP 不允许 eval，必须关掉
   }).promise;
   ```

3. **取句**（`src/pdf/pdf-bridge.js`）：PDF.js 的 textLayer 是「一个 span 一段文字 + 绝对定位」，**不能**像网页那样随便包标签（会破坏缩放和选区）。所以按 `offsetTop/offsetLeft` 把 span 还原成「行 → 文本」，得到页面纯文本和每个 span 的字符区间：
   ```js
   const spans = [...textLayer.querySelectorAll('span')].map(s => ({ span: s, top: s.offsetTop, left: s.offsetLeft }));
   spans.sort((a, b) => a.top - b.top || a.left - b.left);
   // 同一行拼接，换行补空格，同时记录每个 span 的 [start, end)
   ```
   然后：
   - 选区起点所在 span + span 内偏移 → 页面文本的全局偏移；
   - 复用网页端同一套 `sentenceAt()` 切句（`src/lib/text.js`）；
   - 偏移不准时退化成「在页面文本里找目标词，再取它所在的句子」。

4. **高亮**：不碰 textLayer，用 `Range.getClientRects()` 算屏幕矩形，在页面上盖一层 `pointer-events:none` 的色块：
   ```js
   const pageRect = pageEl.getBoundingClientRect();
   for (const r of range.getClientRects()) {
     div.style.left = (r.left - pageRect.left) + 'px';
     div.style.top  = (r.top  - pageRect.top)  + 'px';
   }
   ```
   在 `pagerendered`（缩放/滚动渲染）里重算，`chrome.storage.onChanged` 时刷新。

5. **双击/翻译复用**：阅读器页面直接 `<script>` 引入 `content.js` 依赖的那套 lib，`<html data-pm-pdf="1">` 让 content script 跳过网页版高亮（改用覆盖层）。

### B. 剪贴板兜底（已实现，适合偶尔在原生查看器里存词）

原生查看器里选中文字 → `Ctrl+C` → 点扩展图标 →「剪贴板」：

```js
const text = await navigator.clipboard.readText();   // 需要 clipboardRead 权限
if (cleaned && !/\s/.test(text)) → 存单词
else                              → 翻译 + 存句型
```
popup 识别到当前标签是内置查看器时，会直接显示这条提示和一个「用 PatternMark 阅读器打开」按钮（从查看器 URL 的 `file=` 参数还原真实 PDF 地址）。

### C. 右键菜单（已实现，视版本可用）

`chrome.contextMenus` 的 `selection` 菜单项会让浏览器把 `info.selectionText` 交给扩展，不需要注入。菜单能否出现在内置查看器上取决于 Chrome 版本，所以只当「有就用」的补充；PDF 查看器 URL 里拿不到真实地址时，用 `file=` 参数或 `frameUrl` 还原。

---

## 3. 建议

| 你的使用方式 | 建议 |
|---|---|
| 经常读 PDF、希望双击存词 + 选句翻译 | 开启「用 PatternMark 阅读器打开 PDF」（默认开），接受阅读器 UI 比原生简单一些 |
| 只偶尔在 PDF 里存几个词 | 关掉接管，用「剪贴板」入口，少一次点击换原生阅读器的手感 |
| 扫描版 PDF（图片） | 都不行，需要 OCR（未实现） |
| 需要登录才能下载的 PDF | 阅读器可能 403，点「原生打开」回退 |

---

## 4. 实现时踩过的坑（供你改代码时参考）

1. **`pdf.mjs` 与 `pdf_viewer.mjs` 的加载顺序**：`web/pdf_viewer.mjs` 里有一句
   `const { TextLayer, ... } = globalThis.pdfjsLib;`，必须在 import 它之前先把核心库挂到 `globalThis`。所以用「先静态 import 核心 → 赋值 → 动态 import viewer」。
2. **`isEvalSupported: false`**：pdf.js 在没有这个开关时会用 `new Function` 编译字体相关的代码，MV3 的 CSP 会直接拒绝。
3. **`cMapUrl` 结尾要有 `/`**：否则 pdf.js 拼出来的 URL 是 `...cmapsUniGB-UCS2-H`，字体加载静默失败，中文 PDF 显示空白。
4. **不要修改 textLayer 的 DOM 结构**：一旦包了额外标签，pdf.js 计算 `--scale-factor` 和文本定位就会错位，选中区域和视觉文字会偏移。
5. **`chrome.tabs.update` 接管会有一次闪烁**：`onCommitted` 时原生查看器已经开始加载。想完全无闪需要 `declarativeNetRequest` 重定向，但 DNR 的 `redirect.extensionPath` 不能带查询参数，无法把原 PDF 地址传给阅读器，权衡后选择现在的方案。
