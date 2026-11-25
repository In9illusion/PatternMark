// background.js
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SAVE_WORD') {
    saveWord(msg).then(() => {
      console.log('[PatternMark bg] saved word:', msg.word);
      sendResponse({ ok: true });
    }).catch(err => {
      console.error('[PatternMark bg] save failed', err);
      sendResponse({ ok: false, error: String(err) });
    });
    return true; // keep channel open for async
  }

  if (msg.type === 'GET_DATA') {
    chrome.storage.local.get(['words', 'patterns']).then(data => {
      sendResponse(data || {});
    });
    return true;
  }

  if (msg.type === 'PROCESS_SENTENCE') {
    processSentence(msg).then(result => sendResponse(result));
    return true;
  }
});

async function saveWord({ word, sentence, url, title }) {
  const data = await chrome.storage.local.get('words');
  const words = data.words || [];
  const lower = word.toLowerCase();
  if (words.some(w => w.word.toLowerCase() === lower)) {
    // already exists, still report ok
    return;
  }
  words.push({
    word,
    sentence: sentence || '',
    url: url || '',
    title: title || '',
    created: Date.now()
  });
  await chrome.storage.local.set({ words });
}

async function processSentence({ sentence, url, title }) {
  const translation = `[模拟] ${sentence.slice(0, 80)}`;
  const pattern = 'S + V + O (简单规则)';
  const data = await chrome.storage.local.get('patterns');
  const patterns = data.patterns || [];
  patterns.push({ sentence, translation, pattern, url, title, created: Date.now() });
  await chrome.storage.local.set({ patterns });
  return { translation, pattern };
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('[PatternMark] installed / updated');
});
