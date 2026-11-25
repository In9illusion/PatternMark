# 为什么旧版「双击保存」经常失败

这份文档逐条对照旧代码（`docs/original-code/`，即你上传的 `patternmark-extension` 原样副本）和新实现，说明失败的具体原因与对应修法。所有结论都能在 `tests/` 和 `tools/dom-smoke.mjs` 里复现。

---

## 问题 1：用 `setTimeout(…, 50)` 等选区

```js
// 旧 content.js
document.addEventListener('dblclick', (e) => {
  setTimeout(() => {                       // ← 50ms 是猜的
    const word = getWordFromSelection();
    ...
  }, 50);
}, true);
```

`dblclick` 触发时，浏览器通常**已经**把双击的词选中了，不需要等。这个 50ms 带来三种失败：

1. 页面在 `mouseup` / `click` 里执行 `getSelection().removeAllRanges()`（编辑器、阅读器、地图类应用很常见），50ms 后selection 已经是空的；
2. 页面在 `dblclick` 上 `preventDefault()` 并自己处理选择，50ms 后仍然没有原生选区；
3. 少数页面（Web Components、虚拟列表）在 `requestAnimationFrame` 之后才写 selection，50ms 又太早。

**新做法**（`content.js`）：事件里同步读一次 → 立刻用坐标兜底 → 再按 `40/120/260ms` 重试，谁先成功用谁。

```js
function onDblClick(event) {
  if (trySaveFromSelection(readSelection())) return;   // 同步
  if (trySaveFromPoint(event.clientX, event.clientY)) return; // 坐标兜底
  retrySelection([40, 120, 260], 0);                    // 异步晚到
}
```

---

## 问题 2：只监听冒泡阶段，且只监听 `document`

```js
document.addEventListener('dblclick', handler, true); // 旧代码其实用了捕获
```

旧代码这里是对的（用了 `true`），但换成 `window` 更稳：某些 SPA 会替换 `document` 下的节点、或在 `document` 上 `stopPropagation`。新代码：

```js
window.addEventListener('dblclick', onDblClick, true);
```

用 `window` 捕获阶段，事件一定先经过我们，页面的 `preventDefault/stopPropagation` 影响不到「读」这个动作。

---

## 问题 3：没有坐标兜底，取不到词就静默失败

旧代码只从 `window.getSelection()` 取词，取不到就 `console.log` 结束。很多页面（`user-select: none`、canvas 渲染、PDF 阅读器、部分在线文档）根本没有原生选区。

**新做法**：用 `document.caretPositionFromPoint(x, y)`（旧浏览器回退 `caretRangeFromPoint`）拿到鼠标下的文本节点和偏移，再用正则取出所在单词，还能顺手造一个 `Range` 用来取句子。

```js
function wordAtPoint(x, y) {
  const pos = caretAtPoint(x, y);           // caretPositionFromPoint / caretRangeFromPoint
  const found = extractWordAt(pos.node.data, pos.offset);
  const range = document.createRange();      // 用于后面切句子
  range.setStart(pos.node, found.start);
  range.setEnd(pos.node, found.end);
  return { word: found.word, key: found.key, range };
}
```

---

## 问题 4：上下文取的是「全页第一个同名单词」

```js
// 旧 background/content：先取 body.innerText，再 indexOf
const idx = bodyText.toLowerCase().indexOf(word.toLowerCase());
```

长文里同一个词出现多次时（the / of / 甚至 resilience），保存下来的例句几乎永远是第一处，和用户双击的位置无关。

**新做法**：从选区的 `Range` 出发，向上找最近的语义块（`p/li/td/blockquote/h1..h6/pre`），用 TreeWalker 算出「选区起点在该块 `textContent` 中的字符偏移」，再切句：

```js
function contextFromRange(range) {
  const block = closestBlock(range.startContainer.parentElement);
  const off = offsetWithin(block, range.startContainer, range.startOffset);
  return sentenceAt(block.textContent, off, { maxLen: 500 });
}
```

三级兜底：块级元素 → 文本节点本身 → `range.toString()`。

---

## 问题 5：消息层只处理 `lastError`，漏掉同步异常和「无响应」

```js
chrome.runtime.sendMessage({...}, (response) => {
  if (chrome.runtime.lastError) { ... }
});
```

漏了三种情况：

1. **扩展上下文已失效**（开发时点了「重新加载」、扩展更新）：旧页面里的 content script 变成孤儿，`chrome.runtime.sendMessage` 会**同步抛** `Extension context invalidated`，旧代码不会捕获，错误直接冒到控制台，用户看到的是「没反应」。
2. **service worker 正在冷启动**：消息可能收到 `Could not establish connection. Receiving end does not exist`，此时 `lastError` 会被读到，但如果页面同时导航/关闭，回调可能根本不执行。
3. **回调永不触发**：既没有 `lastError` 也没有响应，旧代码的 UI 永远停在「保存中」。

**新做法**（`lib/messaging.js`）：统一封装，永不抛错、永不挂死。

```js
function send(message, timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (!chrome.runtime?.id) return resolve({ ok: false, error: 'extension-context-invalidated' });
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve({ ok: false, error: 'timeout' }); } }, timeoutMs);
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        const err = chrome.runtime.lastError;
        if (err) resolve({ ok: false, error: err.message });
        else resolve(response || { ok: false, error: 'empty-response' });
      });
    } catch (err) {           // ← 同步异常也要兜住
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolve({ ok: false, error: String(err.message || err) });
    }
  });
}
```

---

## 问题 6：`get → push → set` 的读-改-写竞态（真的会丢词）

```js
// 旧 background.js
async function saveWord({ word, ... }) {
  const data = await chrome.storage.local.get('words');
  const words = data.words || [];
  ...
  await chrome.storage.local.set({ words });
}
```

连续双击两个词时：A 读到 `[x]`，B 也读到 `[x]`，A 写回 `[x,a]`，B 写回 `[x,b]` —— **a 丢了**。旧版「双击经常保存失败」很大程度上是这个原因，而且它不报错，用户只会觉得「有时候没存上」。

**新做法**（`lib/store.js`）：所有写操作进同一条 Promise 队列，SW 是单实例，队列天然串行。

```js
let chain = Promise.resolve();
function enqueue(task) {
  const run = chain.then(task, task);
  chain = run.then(() => undefined, () => undefined);
  return run;
}
```

另外把数据从「数组」改成「以单词小写为 key 的对象 map」：去重 O(1)，也不会因为数组顺序/重建而互相覆盖。

并发写入有单测覆盖：`tests/store.test.mjs` →「并发写入不丢词（串行队列）」（25 个词同时写入，全部保留）。

---

## 问题 7：消息彻底失败时没有兜底落盘

即使消息层修好了，SW 仍可能崩溃/被杀/被用户禁用。这时数据不能丢。

**新做法**：消息失败 → content script 直接把记录写进 `chrome.storage.local`：

```js
const key = 'pm:pending:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
await chrome.storage.local.set({ [key]: { type: 'word', payload, ts: Date.now() } });
```

- 每条 pending 是**独立 key**，多标签页并发写也不会互相覆盖；
- SW 每次冷启动（`ensureInstalled()`）、收到任意消息、以及 `PENDING_FLUSH` 时都会 `drainPending()` 补写；
- 补写成功才删除 pending；失败就留着下次再试（单测：「处理失败的记录会保留」）。

`tools/dom-smoke.mjs` 会真的把消息层打断，验证这条链路：

```
PASS  消息失败时落入 pm:pending 兜底队列
PASS  兜底记录内容完整
PASS  SW 恢复后补写兜底队列
PASS  补写后单词出现在单词本里
```

---

## 问题 8：重复双击 = 重复记录 / 永远不更新

旧逻辑：`words.some(w => w.word.toLowerCase() === lower)` → 已存在就直接 return，既不累加次数也不更新例句。

**新做法**：
- 同一个小写 key 累加 `count`，追加例句（最多 8 条），记录 `lastUrl/lastTitle`；
- 同一条例句在 8 秒内重复（误触双击、双击后又点了一下）→ 只回「已在单词本中」，不重复计数；
- content script 侧还有 350ms 的 `lastWordSave` 去抖，防止 `dblclick` 和重试逻辑双重触发。

---

## 问题 9：popup 用 `innerHTML` 拼用户数据

```js
content.innerHTML = list.map(item => `<div>...${item.word}...</div>`).join('');
```

网页内容会原样拼进扩展页面，属于扩展上下文里的 XSS（虽然 MV3 默认 CSP 会挡掉大部分内联脚本，但没有必要冒这个险）。新版全部用 `document.createElement` + `textContent`。

---

## 一句话总结

旧版失败不是「Chrome 的 bug」，而是四个工程问题叠加：**时序靠猜、取词只有一条路、消息错误只处理了一半、存储读改写没有串行化**。新版分别用「同步+坐标+重试」「捕获阶段 + caret 兜底」「超时/lastError/异常三重保护 + pending 落盘」「单队列 + map 结构」逐一解决，并且每一条都有自动化测试。
