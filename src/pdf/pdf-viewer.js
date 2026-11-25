/**
 * PatternMark · PDF 阅读器（PDF.js）
 *
 * 说明：
 *   - 这是扩展自己的页面（chrome-extension://），所以 content script 的正常能力都在：
 *     双击取词、选中翻译、storage 读写、消息通信；
 *   - pdfjs-dist 的 build/pdf.mjs 先挂到 globalThis.pdfjsLib，
 *     web/pdf_viewer.mjs 在初始化时会从这个全局变量取核心库，因此必须先 import 核心再动态 import viewer；
 *   - 关闭 isEvalSupported（MV3 的 CSP 不允许 eval/new Function 解析字体）。
 */
import * as pdfjsLib from '../../vendor/pdfjs/build/pdf.mjs';

globalThis.pdfjsLib = pdfjsLib;

const { EventBus, PDFViewer, PDFLinkService, GenericL10n } = await import(
  '../../vendor/pdfjs/web/pdf_viewer.mjs'
);

const els = {
  fileName: document.getElementById('file-name'),
  pageInfo: document.getElementById('page-info'),
  zoomIn: document.getElementById('zoom-in'),
  zoomOut: document.getElementById('zoom-out'),
  fit: document.getElementById('fit'),
  openRaw: document.getElementById('open-raw'),
  loading: document.getElementById('pm-loading'),
  loadingText: document.getElementById('pm-loading-text')
};

main().catch((err) => fail('初始化失败：' + describe(err)));

function describe(err) {
  return String((err && err.message) || err || '未知错误');
}

function fail(message) {
  els.loading.classList.remove('hidden');
  els.loading.classList.add('error');
  els.loadingText.textContent = message;
}

function hideLoading() {
  els.loading.classList.add('hidden');
}

async function main() {
  const params = new URLSearchParams(location.search);
  const file = params.get('file') || '';
  if (!file) {
    fail('缺少 file 参数。请从 PatternMark 打开 PDF，或在地址栏手动加 ?file=<PDF 地址>。');
    return;
  }
  if (!/^https?:|^file:/i.test(file)) {
    fail('只支持 http(s) 或 file:// 的 PDF 地址：' + file);
    return;
  }

  const name = safeFileName(file);
  document.title = name + ' · PatternMark';
  els.fileName.textContent = name;
  els.fileName.title = file;
  els.openRaw.addEventListener('click', () => {
    chrome.tabs.create({ url: file });
  });

  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/build/pdf.worker.mjs');

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });

  let l10n;
  try {
    l10n = new GenericL10n(null);
  } catch (_err) {
    l10n = { get: async (id) => id };
  }

  const container = document.getElementById('viewerContainer');
  const viewerEl = document.getElementById('viewer');

  const viewer = new PDFViewer({
    container,
    viewer: viewerEl,
    eventBus,
    linkService,
    l10n,
    textLayerMode: 1,
    annotationMode: 1,
    imageResourcesPath: chrome.runtime.getURL('vendor/pdfjs/web/images/'),
    removePageBorders: true
  });
  linkService.setViewer(viewer);

  bindToolbar(viewer);

  eventBus.on('pagechanging', (event) => {
    els.pageInfo.textContent = event.pageNumber + ' / ' + (viewer.pagesCount || '–');
  });

  eventBus.on('pagesinit', () => {
    viewer.currentScaleValue = 'page-width';
    els.pageInfo.textContent = (viewer.currentPageNumber || 1) + ' / ' + (viewer.pagesCount || '–');
    hideLoading();
  });

  eventBus.on('documentloaded', () => {
    els.pageInfo.textContent = (viewer.currentPageNumber || 1) + ' / ' + (viewer.pagesCount || '–');
  });

  let loadingTask;
  try {
    loadingTask = pdfjsLib.getDocument({
      url: file,
      cMapUrl: chrome.runtime.getURL('vendor/pdfjs/cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: chrome.runtime.getURL('vendor/pdfjs/standard_fonts/'),
      isEvalSupported: false,
      enableXfa: false
    });
    const pdf = await loadingTask.promise;
    viewer.setDocument(pdf);
    linkService.setDocument(pdf, null);
    if (window.PM && window.PM.pdf) {
      window.PM.pdf.attach({ viewer, eventBus, pdf });
    }
    setTimeout(hideLoading, 4000);
  } catch (err) {
    const msg = describe(err);
    if (/file:\/\//i.test(file)) {
      fail(
        '无法读取本地 PDF：' + msg + '\n如果这是 file:// 地址，请到 chrome://extensions 打开 PatternMark 的「允许访问文件网址」。'
      );
    } else {
      fail(
        'PDF 加载失败：' + msg + '\n可能是该地址需要登录、禁止跨域，或不是有效的 PDF。可以点右上角「原生打开」改用 Chrome 内置查看器。'
      );
    }
  }
}

function bindToolbar(viewer) {
  els.zoomIn.addEventListener('click', () => {
    viewer.currentScale = Math.min(6, (viewer.currentScale || 1) * 1.15);
  });
  els.zoomOut.addEventListener('click', () => {
    viewer.currentScale = Math.max(0.2, (viewer.currentScale || 1) / 1.15);
  });
  els.fit.addEventListener('click', () => {
    viewer.currentScaleValue = 'page-width';
  });
}

function safeFileName(url) {
  try {
    const clean = url.split('#')[0].split('?')[0];
    const last = clean.split('/').pop() || 'document.pdf';
    return decodeURIComponent(last).slice(0, 120);
  } catch (_err) {
    return 'document.pdf';
  }
}
