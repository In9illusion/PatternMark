// content.js - more reliable auto-save on double-click
console.log('[PatternMark] content script injected');

function getWordFromSelection() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return '';
  const text = sel.toString().trim();
  if (!text || /\s/.test(text) || text.length < 2 || text.length > 50) return '';
  return text;
}

function getContext(word) {
  try {
    const bodyText = document.body.innerText || '';
    const idx = bodyText.toLowerCase().indexOf(word.toLowerCase());
    if (idx === -1) return word;
    const start = Math.max(0, bodyText.lastIndexOf('\n', idx) || bodyText.lastIndexOf('.', idx) + 1);
    const end = bodyText.indexOf('\n', idx) > 0 ? bodyText.indexOf('\n', idx) : bodyText.indexOf('.', idx + word.length);
    return bodyText.slice(start, end > 0 ? end : idx + 100).trim().slice(0, 300);
  } catch {
    return word;
  }
}

function toast(msg) {
  let el = document.getElementById('pm-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pm-toast';
    el.style.cssText = `
      position:fixed;bottom:24px;right:24px;z-index:2147483647;
      background:#111;color:#fff;padding:10px 16px;border-radius:8px;
      font:14px/1.4 system-ui,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.4);
      pointer-events:none;opacity:0;transition:opacity .15s;
    `;
    document.documentElement.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = '1';
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.style.opacity = '0'; }, 1800);
}

document.addEventListener('dblclick', (e) => {
  // Delay slightly so browser finishes selecting the word
  setTimeout(() => {
    const word = getWordFromSelection();
    if (!word) {
      console.log('[PatternMark] dblclick but no valid word selected');
      return;
    }

    const sentence = getContext(word);
    console.log('[PatternMark] attempting to save:', word);

    chrome.runtime.sendMessage({
      type: 'SAVE_WORD',
      word,
      sentence,
      url: location.href,
      title: document.title || ''
    }, (response) => {
      if (chrome.runtime.lastError) {
        console.error('[PatternMark] message error:', chrome.runtime.lastError.message);
        toast('保存失败（消息错误）');
        return;
      }
      if (response && response.ok) {
        toast(`已保存：${word}`);
        console.log('[PatternMark] saved successfully:', word);
      } else {
        toast('保存失败');
        console.warn('[PatternMark] unexpected response', response);
      }
    });
  }, 50);
}, true);
