# PatternMark · Chrome 英语学习扩展（Manifest V3）

[官网](https://in9illusion.github.io/PatternMark/) · [隐私政策](https://in9illusion.github.io/PatternMark/privacy.html) · [帮助](https://in9illusion.github.io/PatternMark/support.html) · [最新版本](https://github.com/In9illusion/PatternMark/releases/latest)

![tests](https://github.com/In9illusion/PatternMark/actions/workflows/tests.yml/badge.svg)
![release](https://img.shields.io/github/v/release/In9illusion/PatternMark)

PatternMark 是为「在浏览器里读英文」做的 Chrome 扩展。双击任意英文单词，它立刻被收录进单词本，同时记下所在的句子、来源网址和页面标题，不需要点任何确认；选中一句难句，立刻给出译文，并用 33 条本地规则提取句型模板（`Not until… did`、`It is + adj. + that…` 等），模板可编辑、可去重，慢慢累积成你自己的句型库。之后在任何网页上，已学单词会被高亮，已学句型会把相似结构标出来。PDF 也能用：内置基于 PDF.js 的阅读器，双击取词、选中翻译、已学词高亮全部照常。

所有数据只存在浏览器本地（`chrome.storage.local`），不经过任何服务器；翻译默认离线模拟，想接 DeepSeek / OpenAI / Ollama 时填自己的 Key 即可。

| | |
|---|---|
| **记词** | 双击 → 单词 + 所在句子 + 来源，无确认弹窗 |
| **句型** | 选中句子 → 译文 + 可编辑模板 → 句型库 |
| **结构** | 原句按成分着色（S/V/O/C/Adj/Adv/Prep/Conj），附成分清单 |
| **导出** | 生成单词练习册 → 浏览器打印成 PDF：只要单词 / 只要解释 / 单词+解释，中英可选 |
| **复习** | 任意网页自动高亮已学单词、标记相似句型 |
| **PDF** | 内置 PDF.js 阅读器；Chrome 原生查看器另有剪贴板兜底 |
| **隐私** | 全部本地存储，无账号、无上传、无追踪 |

> 111 条单元测试 + jsdom 全链路测试 + 真实 Chrome 端到端测试（21 项）。

## 截图

**网页阅读**：已学单词自动高亮，选中句子立刻给出译文和句型模板（模板可直接改）。

![网页阅读：已学单词高亮 + 翻译与句型卡片](docs/screenshots/reading.png)

**单词本与句型库**（点扩展图标打开）：

<img src="docs/screenshots/popup.png" width="340" alt="单词本与句型库">

**导出练习册**（可选只要单词 / 只要解释 / 中英，直接打印成 PDF）：

![导出练习册](docs/screenshots/export.png)

**内置 PDF 阅读器**：PDF 里同样双击取词、选中翻译、已学词高亮。

![PDF 阅读器](docs/screenshots/pdf.png)

---

## 1. 快速开始

1. 打开 `chrome://extensions/`
2. 右上角开启 **开发者模式**
3. **加载已解压的扩展程序** → 选择本仓库根目录（含 `manifest.json` 的那一层）
4. 打开任意英文网页
5. 双击一个英文单词 → 右下角出现「已收录 xxx」
6. 选中一句英文 → 自动弹出卡片：译文 + 句型模板（可直接编辑）→「保存句型」
7. 点扩展图标 → 单词本 / 句型库 / 设置

> PDF：默认会把 `.pdf` 链接接管到内置阅读器（设置里可关）。若想先在 Chrome 原生查看器里用，见 [第 6 节](#6-pdf-支持chrome-原生查看器与-pdfjs-阅读器)。

---

## 2. 目录结构

```
PatternMark/
├── manifest.json                 MV3 清单
├── icons/                        16/32/48/128 图标
├── src/
│   ├── lib/                      可复用的纯逻辑（经典脚本，挂到 globalThis.PM）
│   │   ├── constants.js          存储键 / 默认设置 / 站点开关
│   │   ├── text.js               单词判定、句子切分、Range→句子（有单元测试）
│   │   ├── patterns.js           33 条句型规则 + 兜底模板（有单元测试）
│   │   ├── translate.js          模拟翻译 + OpenAI 兼容接口（DeepSeek/OpenAI/Ollama）
│   │   ├── store.js              串行化存储层、去重、兜底队列补写（有单元测试）
│   │   └── messaging.js          消息超时/lastError/同步异常三重保护 + pending 兜底写
│   ├── content/
│   │   ├── content.js            双击存词、选区翻译卡片、Shadow DOM UI
│   │   ├── highlight.js          已学单词高亮 + 已学句型结构标记
│   │   └── content.css           高亮样式（注入页面，其余样式都在 Shadow DOM 内）
│   ├── background/
│   │   └── service-worker.js     唯一写入通道、右键菜单、PDF 接管、角标、诊断
│   ├── ui/
│   │   ├── popup.html/.css/.js   单词本 / 句型库 / 设置 / 剪贴板导入 / 导入导出
│   └── pdf/
│       ├── pdf-viewer.html/.css  阅读器外壳
│       ├── pdf-viewer.js         PDF.js 初始化（模块脚本）
│       └── pdf-bridge.js         取句 + 高亮覆盖层（不改 textLayer 结构）
├── vendor/pdfjs/                 pdfjs-dist 4.10.38（Apache-2.0）：build/web/cmaps/standard_fonts
├── tests/                        Node 单元测试（70 条）
└── tools/
    ├── dom-smoke.mjs             jsdom 冒烟测试（content script 全链路，13 项）
    ├── e2e.mjs                   真实 Chrome + CDP 端到端（需要 Chrome for Testing）
    └── make-icons.py             图标生成器（浅蓝方糖 + 几何 P，可复现 16/32/48/128）
```

**为什么全是经典脚本而不是 ES module？** MV3 的 content script 不支持 ES module，而 service worker、popup、PDF 页面又必须复用同一份逻辑。统一用 `globalThis.PM` 命名空间后：content script 直接列进 `manifest.content_scripts`，SW 用 `importScripts()`，popup / PDF 页面用 `<script>`，Node 测试用 `require()`，一份代码四处跑。

---

## 3. 双击存词：这次为什么稳定

### 3.1 旧版为什么经常失败（`docs/original-code/content.js`）

| # | 旧代码 | 后果 |
|---|---|---|
| 1 | `dblclick` → `setTimeout(…, 50)` 再读 `getSelection()` | 50ms 是猜的。页面若在冒泡阶段 `preventDefault`、或在 `mouseup` 里清空选区，读到的就是空；反之页面晚于 50ms 才设置选区，也会读空 |
| 2 | 只监听 `document` 冒泡阶段 | 页面 `stopPropagation()` 就收不到事件 |
| 3 | 没有坐标兜底 | `user-select:none` 的页面永远取不到词 |
| 4 | `document.body.innerText.indexOf(word)` 取上下文 | 取到的是**全页第一个**同名单词的上下文，不是双击的那个（长文里几乎必错） |
| 5 | `chrome.runtime.sendMessage` 只处理 `lastError` | 扩展重载后旧页面里的脚本是「孤儿」，`sendMessage` 会**同步抛异常**（Extension context invalidated），直接冒泡成未捕获错误；MV3 SW 被回收时还可能既不回调也不报错 |
| 6 | background 里 `get → push → set` | 连续双击两个词时两个异步任务交叉执行，后写覆盖先写 → 丢词 |
| 7 | 去重只比对 `word` | 已存在的词永远不再更新例句，也永远不会「重新保存」 |

### 3.2 现在的 7 层加固（`src/content/content.js`）

1. `window.addEventListener('dblclick', handler, true)` —— **捕获阶段**，页面拦不住。
2. 事件里**同步**读选区（`readSelection()`），不再等 50ms。
3. 同一事件里立刻用坐标兜底：`caretPositionFromPoint` / `caretRangeFromPoint` → 取所在文本节点的单词。页面禁用选择、自定义选择、清空选区都能救回来。
4. 仍有异步选区晚到的页面：按 `40 / 120 / 260ms` 重试，命中即停。
5. `lib/messaging.js`：8s 超时 + `chrome.runtime.lastError` + `try/catch` 同步异常，`sendMessage` **永不抛错、永不挂死**；先检查 `chrome.runtime.id` 判断扩展上下文是否还有效。
6. 消息失败 → 直接写 `chrome.storage.local` 的 `pm:pending:<uuid>`（每条独立 key，天然并发安全），SW 下次醒来（`onStartup` / 任意消息 / `PENDING_FLUSH`）自动补写。UI 会提示「已收录（暂存，稍后自动同步）」。
7. SW 端所有写操作走**同一条 Promise 队列**（`store.js` 的 `enqueue`），彻底消除读-改-写竞态；同一单词 350ms 内重复触发只处理一次，同一例句 8s 内重复不计次数但会提示「已在单词本中」。

另外：句子上下文改为「从选区 Range 出发，向上找最近的 `p/li/td/blockquote/h*`，在该块内按字符偏移切句」，并且句子切分处理了 `Mr. / e.g. / 9 a.m. / 引号句` 等边界（见 `text.js` 的 `sentenceAt`，有 15 条单测）。

---

## 4. 句子翻译 + 句型库

- **触发**：`selectionchange` 去抖 350ms（可设）→ 选区 ≥3 个英文词才处理。自动模式下直接弹卡片；关掉自动模式则显示一个「译 / 句型」小按钮，或按 `Alt+S`。**按 `Ctrl/Cmd+C` 复制时会自动取消这次翻译**（不打扰复制、也不消耗额度）。
- **本地规则先行**（`patterns.js`，33 条规则，按「具体→一般」排序，命中第一条）：
  `Not until…did`、`It was not until…that`、`Only when…did`、`Hardly/Scarcely…when`、`No sooner…than`、否定副词倒装、`Not only…but also`、`so/such…that`、`too…to`、`enough to`、`the more…the more`、`as…as`、`It takes…to`、`It is said that`、`It seems that`、虚拟语气 `It is necessary that`、形式主语 `It is + adj. + that`、`be + adj. + that`、`There is/are…that`、`There is no doubt that`、`whether…or`、`What` 从句、`with` 复合结构、非谓语完成式、`If only / I wish`、`would rather`、定语从句、`so do I`、`so that`、让步、条件……
  每条规则都带 `name / template / tip / confidence / test(RegExp)`，`test` 的 `source` 会存进句型记录，供后续页面标记「相似结构」复用。
- **卡片**：原文、译文、**句子成分着色**（S/V/O/C/Adj/Adv/Prep/Conj + 成分清单）、**可编辑的句型模板**、说明、`保存句型`（Ctrl/Cmd+Enter）、`复制译文`。模板按字符串去重，同一条句型反复保存只追加例句（最多 5 条）。
- **成分标注的来源**：配置了模型时，让模型在同一个 JSON 里返回 `segments`（每个成分的文本 + 角色），并校验「拼接后必须还原原句」；离线或模型失败时退回本地基础标注（只标高置信度的连词、介词、-ly 副词），UI 上会标「模型标注 / 基础标注」。
- **省钱**：同一句子（同 provider / 模型 / 目标语言）的结果会缓存 30 天，最多 400 条，命中缓存时卡片标「缓存结果 · 未消耗额度」；「清空全部数据」时缓存一起清掉。
- **单词释义**：配了模型时，双击存词会在后台补一条中英释义（不阻塞保存，失败静默）；popup 里显示在单词下方，导出练习册直接使用。1.2.1 起可在设置里「补全缺失释义」批量补齐旧词（每批 20 个，已补的自动跳过）。
- **双语解析**：句型说明中文 + 模型给的英文一句（`tipEn`），成分清单也同时给中英名称（如「主语 Subject」）。
- **导出练习册**：popup 底部「PDF」→ 打开导出页，可选「只要单词」（留虚线默写）/「只要解释」（看释义猜词）/「单词 + 解释」，解释语言可选中文或 English，可关例句；点「打印 / 保存为 PDF」走浏览器原生打印，中文排版零依赖。
- **LLM 阶段**：设置里把 provider 从 `mock` 换成 `deepseek` / `openai` / `ollama` / `custom`，填 Base URL、模型名、API Key 即生效。SW 里发 `chat/completions`，要求模型返回严格 JSON（译文 + name/template/tip），失败自动降级为模拟结果并标记「离线兜底结果」。规则匹配始终保留，用于页面上的结构标记。

---

## 5. 阅读时自动标记

- **已学单词**：`highlight.js` 从 storage 读出全部单词，用一条合并正则（`(?<!\p{L})(word1|word2)(?!\p{L})`，按长度降序、上限 4000 个）扫描文本节点，包成 `<span class="pm-hl-word" data-pm-key>`. 悬停显示原词与收录次数，`Alt+点击` 弹出单词卡（朗读 / 从单词本删除）。
- **已学句型**：以「块级容器」为单位拼接文本，用每条句型保存的 regex 匹配，再把字符区间映射回 DOM 包 `<span class="pm-hl-pattern">`（虚线标注 + 悬停显示句型名）。
- **性能/安全**：跳过 `script/style/textarea/input/code/pre/svg/canvas/iframe` 与自身节点；分批 + `requestIdleCallback`；单页上限 2000 处；处理期间 mute `MutationObserver` 防止自触发死循环；`storage.onChanged` 触发增量刷新，删词会 unwrap 掉旧高亮。
- **站点/总开关**：popup 设置里可暂停当前站点（`disabledSites`）、关闭高亮或整体停用。

---

## 6. PDF 支持：Chrome 原生查看器与 PDF.js 阅读器

### 6.1 为什么「注入 Chrome 内置 PDF 查看器」必然失败

```
chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html?file=...
                            ↑ Chrome PDF Viewer（组件扩展）
```

- `content_scripts.matches` / `chrome.scripting.executeScript` 的 **match pattern 只接受 `http`、`https`、`file`、`ftp`**（MV3 里 `file` 还需要用户授权）。`chrome-extension://` 不是合法 scheme，所以报 **Invalid scheme** —— 这不是写法问题，是设计上的硬限制。
- 该页面属于**另一个扩展**（组件扩展）。Chrome 的扩展隔离模型规定：任何扩展都不能向别的扩展页面注入脚本、读取其 DOM。
- 因此：**不存在**「往原生 PDF 查看器里塞 content script」的可行方案。所有声称做到的方案，本质都是换一个 PDF 渲染器。

### 6.2 三种可行方案（本项目把 1 和 2 都做了）

| 方案 | 双击取词 | 选中翻译 | 成本 | 说明 |
|---|---|---|---|---|
| **A. 内置 PDF.js 阅读器（推荐，已实现）** | ✅ | ✅ | 已内置 | 把 `.pdf` 链接接管到 `src/pdf/pdf-viewer.html`，阅读器是扩展自己的页面，content script 能力全部可用 |
| **B. 剪贴板兜底（已实现）** | ⚠️ 需 Ctrl+C | ⚠️ 需 Ctrl+C | 极低 | 原生查看器里选中 → `Ctrl+C` → 点扩展图标 →「剪贴板」按钮自动分流：单词进单词本，句子进句型库（`clipboardRead` 权限） |
| **C. 右键菜单兜底（已实现）** | 视版本 | 视版本 | 极低 | 选中文字右键 →「把「xxx」加入 PatternMark 单词本」。浏览器会把 `selectionText` 交给扩展，不依赖注入；在原生查看器里能否出现取决于 Chrome 版本，属于「有就用，没有也无害」 |

> 结论：**不要试图注入 `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai`**；要完整体验就用 PDF.js 阅读器；只想偶尔存 PDF 里的词，用剪贴板入口。

### 6.3 内置阅读器是怎么工作的

- `service-worker.js` 用 `chrome.webNavigation.onCommitted` 监听主框架导航，URL 以 `.pdf` 结尾就 `chrome.tabs.update` 到
  `chrome-extension://<id>/src/pdf/pdf-viewer.html?file=<原 PDF 地址>`（3 秒内同一 tab 只接管一次，防止来回跳）。设置里可关闭。
- 阅读器用 **pdfjs-dist 4.10.38**（已内置在 `vendor/pdfjs/`，不联网、不违反 MV3 远程代码限制）：
  - `build/pdf.mjs` 先挂到 `globalThis.pdfjsLib`，再动态 `import` `web/pdf_viewer.mjs`（官方 viewer 组件依赖这个全局变量）；
  - `GlobalWorkerOptions.workerSrc` 指向本地 `pdf.worker.mjs`；`isEvalSupported: false`，避免 MV3 CSP 禁止 `eval/new Function` 解析字体的问题；
  - `cMapUrl` / `standardFontDataUrl` 指向本地，中日韩文字和内嵌标准字体都能正常显示。
- **取句**：textLayer 是绝对定位的一堆 `span`，不能像网页那样随便包标签。`pdf-bridge.js` 按 `offsetTop/offsetLeft` 把 span 还原成「行 → 文本」，得到「页面纯文本 + 每个 span 的字符区间」，再用 Range 的起点算出点击位置在页面文本里的偏移，最后复用网页端同一个 `sentenceAt()` 切句。
- **高亮**：用 `Range.getClientRects()` 算出每个已学单词的屏幕矩形，在页面上盖一层 `pointer-events:none` 的色块（`.pm-pdf-hl`），**完全不改动 textLayer**，缩放/重排/选区都不受影响；`pagerendered` 事件里重新计算。
- 双击、选中翻译、翻译卡片、句型保存全部复用 content script 的同一套逻辑（`data-pm-pdf` 标记会让它跳过网页版高亮，改用覆盖层）。

### 6.4 PDF 相关的已知限制

- 需要 **「允许访问文件网址」** 才能打开 `file://` 的 PDF（`chrome://extensions` → 本扩展 → 详情）。
- 需要登录/Cookie 的 PDF 地址可能 403；可点阅读器右上角「原生打开」回退。
- 扫描版（纯图片）PDF 没有文字层，取词/翻译无从做起（需要 OCR，未实现）。
- `.pdf` 接管靠 URL 后缀判断；没有后缀的 PDF（如 `?id=123`）不会被接管，仍走原生查看器 + 剪贴板方案。

---

## 7. 数据模型

```js
// chrome.storage.local
"pm:settings"  = { enabled, autoSaveWord, showToast, minWordLength, maxWordLength,
                   highlightWords, highlightPatterns, autoTranslateSelection, selectionDelayMs,
                   targetLang, provider, apiKey, apiBaseUrl, apiModel,
                   pdfTakeover, disabledSites: [], contextMenu }
"pm:words"     = { "<小写单词>": { key, word, count, createdAt, updatedAt, lastUrl, lastTitle,
                                   contexts: [{ sentence, url, title, ts, source }] } }
"pm:patterns"  = { "<id>": { id, template, name, tip, src, flags, confidence, provider,
                             createdAt, updatedAt, edited,
                             examples: [{ sentence, translation, url, title, ts }] } }
"pm:meta"      = { version, installedAt }
"pm:diag"      = [ { kind, ... } ]                    // 最近 40 条诊断事件
"pm:pending:<id>" = { type: "word"|"pattern", payload, ts }   // 兜底队列
```

用「对象 map + 小写 key」而不是数组：去重是 O(1)、并发写不会互相覆盖、popup 直接 `Object.values`。

---

## 8. 接入真实模型

设置 → 翻译 / 句型模型：

| provider | Base URL | 模型示例 | 需要 Key |
|---|---|---|---|
| `mock`（默认） | — | — | 否 |
| `deepseek` | `https://api.deepseek.com/v1` | `deepseek-chat` | 是 |
| `openai` | `https://api.openai.com/v1` | `gpt-4o-mini` | 是 |
| `ollama` | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` | 否 |
| `custom` | 任意 OpenAI 兼容地址 | — | 视服务而定 |

Key 只存在本机 `chrome.storage.local`，请求由 service worker 发出（不受页面 CORS 影响）。想换成别的模型只需改 `src/lib/translate.js` 里的 `callLLM()`。

---

## 9. 权限说明

| 权限 | 用途 |
|---|---|
| `storage` | 全部数据本地保存 |
| `contextMenus` | 右键存词 / 存句型（PDF 兜底入口） |
| `webNavigation` | 识别 `.pdf` 导航并接管到内置阅读器 |
| `clipboardRead` | 原生 PDF 查看器的剪贴板兜底 |
| `host_permissions: http/https/file` | 在网页里注入 content script、读取 PDF 字节 |

---

## 10. 测试

```bash
# 1) 纯逻辑 + 清单完整性（111 条）
node tests/text.test.mjs        # 16 条：单词判定 / 句子切分 / PDF 换行
node tests/patterns.test.mjs    # 39 条：33 条句型规则 + 兜底 + 正则可重建
node tests/segments.test.mjs    # 11 条：句子成分标注（角色别名 / 校验 / 离线基础标注）
node tests/meanings.test.mjs    #  8 条：批量补释义（缺词筛选 / 结果对齐 / JSON 兼容）
node tests/exporting.test.mjs   #  9 条：导出练习册的数据整形（模式 / 语言 / 降级）
node tests/store.test.mjs       # 20 条：并发写入不丢词 / 去重 / 兜底队列 / 翻译缓存 / 导入导出
node tests/manifest.test.mjs    #  8 条：manifest 合法性、引用文件、权限、依赖顺序

# 2) content script 全链路（jsdom，13 项：双击→存词→高亮→卡片→句型→兜底队列）
npm i jsdom
node tools/dom-smoke.mjs

# 3) 真实 Chrome 端到端（需要 Chrome for Testing，见脚本头部说明）
CHROME_PATH="C:\path\to\chrome.exe" node tools/e2e.mjs
```

### 已实际跑通的结果（Chrome for Testing 158 / Windows）

`node tools/e2e.mjs` → **21 / 21 通过**，覆盖：

| 检查项 | 结果 |
|---|---|
| 扩展被 Chrome 加载（service worker 运行中） | ✅ |
| content script 注入（`data-pm-ready`） | ✅ |
| 双击网页单词写入 `chrome.storage.local` | ✅ count=1 |
| 记录所在句子（不是全页第一个同名词） | ✅ |
| 记录来源 URL / 页面标题 | ✅ |
| 已学单词在页面上高亮 | ✅ 2 处 |
| 选中句子弹出翻译 / 句型卡片 | ✅ 命中「Not until … did」规则 |
| 译文非空、模板非空 | ✅ |
| 句型写入句型库（含例句与译文） | ✅ |
| 已学句型在页面上标记相似结构 | ✅ 1 处 |
| popup 正常渲染 | ✅「1 个单词 · 1 条句型」 |
| popup 无未捕获异常 | ✅ |
| PDF 阅读器渲染页面与文字层 | ✅ pages=1, spans=16 |
| PDF 文字层能定位目标词 | ✅ |
| **PDF 里双击也能存词** | ✅ count 1 → 2 |
| PDF 例句来自页面文字层（而不是网页） | ✅ |
| PDF 已学单词高亮覆盖层 | ✅ |
| 诊断日志无写入失败 | ✅ |

> `node --test` 在部分受限环境会因 `spawn EPERM`（沙箱禁止管道）失败，直接 `node 文件` 运行即可，测试框架是 Node 内置 `node:test`。
> 正式版 Chrome（Branded Chrome）137+ 已禁止 `--load-extension`，自动化 E2E 请用 Chrome for Testing；手动「加载已解压的扩展程序」不受影响。

---

## 11. 已知限制 / 后续可做

- 扫描版 PDF 无文字层（需 OCR）。
- 句子切分是规则式的，极长/无标点的意识流文本会切得粗；接 LLM 后可让模型直接返回句子边界。
- 句型规则是启发式的（33 条 + 兜底），可继续补充；LLM 返回的模板虽然更准，但「结构标记」仍依赖本地 regex，若模型模板没有对应 regex 则不会标注。
- 高亮对超长页面（>6000 文本节点）只扫描前一部分，避免卡顿。
- 未做「按遗忘曲线复习」「发音音频缓存」「同步到云端」——数据结构已经预留了 `count/updatedAt/contexts`，直接加即可。

## 12. 许可

本项目采用 **[PolyForm Noncommercial 1.0.0](LICENSE)**：允许个人学习、研究、教学、慈善/公共机构等**非商业**用途，**禁止任何商业使用**；如需商业授权，请通过仓库 Issues 联系。

内置的 pdf.js（`vendor/pdfjs/`）为 Apache-2.0，详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

你的 API Key 只存在本机 `chrome.storage.local`，不会进入仓库。

