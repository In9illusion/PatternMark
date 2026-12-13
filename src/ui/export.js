/**
 * PatternMark · 导出练习册页面
 *
 * 读 chrome.storage.local 里的单词，按「内容 / 解释语言 / 是否带例句」渲染成
 * A4 打印样式，点「打印 / 保存为 PDF」走浏览器原生打印（中文排版最稳、零依赖）。
 */
(function () {
  'use strict';

  const PM = globalThis.PM;
  const $ = (id) => document.getElementById(id);
  const state = { words: [] };

  init();

  async function init() {
    try {
      const data = await chrome.storage.local.get(PM.KEYS.WORDS);
      state.words = Object.values(data[PM.KEYS.WORDS] || {}).sort(
        (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
      );
    } catch (_err) {
      state.words = [];
    }
    bind();
    render();
  }

  function bind() {
    ['mode', 'lang', 'sentence'].forEach((id) => {
      $(id).addEventListener('change', render);
    });
    $('print').addEventListener('click', () => {
      window.print();
    });
  }

  function render() {
    const opts = {
      mode: $('mode').value,
      lang: $('lang').value,
      sentence: $('sentence').checked
    };
    const rows = PM.exporting.buildRows(state.words, opts);
    const langLabel = PM.exporting.LANGS[opts.lang];
    const modeLabel = PM.exporting.MODES[opts.mode];

    $('meta').textContent =
      rows.length + ' 个单词 · ' + modeLabel + ' · ' + langLabel + ' · ' + PM.exporting.stamp(new Date());

    const list = $('rows');
    list.textContent = '';
    $('empty').hidden = rows.length > 0;

    let missing = 0;
    for (const row of rows) {
      if (row.showMeaning && !row.hasMeaning) missing += 1;

      const li = document.createElement('li');
      li.className = 'row' + (opts.mode === 'word' ? ' write-line' : '');

      if (row.showWord) {
        const w = document.createElement('div');
        w.className = 'w';
        w.textContent = row.word;
        if (row.count > 1) {
          const cnt = document.createElement('span');
          cnt.className = 'cnt';
          cnt.textContent = '×' + row.count;
          w.appendChild(cnt);
        }
        li.appendChild(w);
      }

      if (row.showMeaning) {
        const m = document.createElement('div');
        m.className = 'm' + (row.hasMeaning ? '' : ' empty');
        m.textContent = row.hasMeaning ? row.meaning : '（还没有' + langLabel + '释义）';
        li.appendChild(m);
      }

      if (row.sentence) {
        const s = document.createElement('div');
        s.className = 's';
        s.textContent = row.sentence;
        li.appendChild(s);
      }

      list.appendChild(li);
    }

    $('hint').textContent = missing
      ? missing + ' 个单词缺' + langLabel + '释义：配置模型后存词会自动补，或稍后重新导出。'
      : '';
  }
})();
