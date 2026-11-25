// popup.js
const content = document.getElementById('content');
const tabs = document.querySelectorAll('.tab');

tabs.forEach(tab => {
  tab.addEventListener('click', () => {
    tabs.forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    load(tab.dataset.tab);
  });
});

async function load(type) {
  const data = await chrome.runtime.sendMessage({ type: 'GET_DATA' });
  const list = type === 'words' ? (data.words || []) : (data.patterns || []);
  if (!list.length) {
    content.innerHTML = `<div class="empty">暂无${type === 'words' ? '单词' : '句型'}</div>`;
    return;
  }
  content.innerHTML = list.slice().reverse().map(item => {
    if (type === 'words') {
      return `<div class="item"><strong>${item.word}</strong><br><small>${item.sentence || ''}</small></div>`;
    } else {
      return `<div class="item"><strong>${item.pattern}</strong><br>${item.sentence.slice(0, 80)}...<br><small>${item.translation || ''}</small></div>`;
    }
  }).join('');
}

document.getElementById('export').addEventListener('click', async () => {
  const data = await chrome.runtime.sendMessage({ type: 'GET_DATA' });
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'patternmark-export.json';
  a.click();
});

load('words');
